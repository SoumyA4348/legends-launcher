const AdmZip = require("adm-zip");

// Finds mods that can't start together, before the game does. Each jar says which versions of
// other mods it needs ("depends") or can't run with ("breaks"). The version rules here are Fabric
// Loader's own (SemanticVersionImpl and VersionPredicateParser).

// "0.6.13-beta.1+mc1.21" -> numbers [0, 6, 13], tag ["beta", "1"]. Null for any other kind of version.
function parseVersion(text) {
  const [, numbers, tag] =
    /^(\d+(?:\.\d+)*)(?:-((?:[-\dA-Za-z]+(?:\.[-\dA-Za-z]+)*)?))?(?:\+.*)?$/.exec(text) || [];
  if (!numbers) return null;
  return {
    numbers: numbers.split(".").map(Number),
    // Padded, so that text order puts 9 before 10, and numbers before words.
    tag: tag?.split(".").filter(Boolean).map((part) => (/^(0|[1-9]\d*)$/.test(part) ? `!${part.padStart(20, "0")}` : part))
  };
}

function compareLists(a, b, missing) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? missing;
    const y = b[i] ?? missing;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

// Where a version stands against one rule like ">=0.5.9", "~1.21", "6.x" or "0.9.4":
// 0 = it fits, -1 = it is too old, 1 = it is too new.
function checkRule(text, rule) {
  const [, operator, target] = /^(>=|<=|[><=~^]?)(.*)$/.exec(rule);
  const [, start] = /^(\d+(?:\.\d+)*)(?:\.[xX*])+(?:\+.*)?$/.exec(target) || [];
  const version = parseVersion(text);
  const wanted = parseVersion(start || target);
  if (!wanted) return operator === "<" || operator === ">" || text === target ? 0 : -1;
  if (!version) return -1;

  const firstNumbers = (count) => compareLists(version.numbers.slice(0, count), wanted.numbers.slice(0, count), 0);
  if (start) return firstNumbers(wanted.numbers.length);
  // A version with a tag (1.0-beta) comes before the same version without one.
  const order =
    compareLists(version.numbers, wanted.numbers, 0) ||
    (version.tag && wanted.tag ? compareLists(version.tag, wanted.tag, "") : Number(!version.tag) - Number(!wanted.tag));
  switch (operator) {
    case ">=": return Math.min(order, 0);
    case "<=": return Math.max(order, 0);
    case ">": return order > 0 ? 0 : -1;
    case "<": return order < 0 ? 0 : 1;
    case "~": return order < 0 ? -1 : firstNumbers(2);
    case "^": return order < 0 ? -1 : firstNumbers(1);
    default: return order;
  }
}

// The same for a whole range: every rule in a text must hold, and one text of a list is enough.
function checkRange(version, range) {
  const results = [].concat(range).map((text) => {
    const rules = String(text).split(" ").filter((rule) => rule && rule !== "*");
    const each = rules.map((rule) => checkRule(version, rule));
    return each.includes(-1) ? -1 : Math.max(0, ...each);
  });
  return results.includes(0) ? 0 : Math.max(-1, ...results);
}

// The mods in a jar: its own first, then the ones packed inside it. Empty when it can't be read.
function readMods(jar) {
  const read = (buffer) => {
    const zip = new AdmZip(buffer);
    const text = zip.readAsText("fabric.mod.json");
    if (!text) return [];
    // Some mods have line breaks inside their texts. Fabric allows that, JSON.parse doesn't.
    const mod = JSON.parse(text.replace(/[\r\n\t\ufeff]+/g, " "));
    if (typeof mod.id !== "string") throw new Error("Not a Fabric mod");
    return [mod, ...(mod.jars || []).flatMap(({ file }) => read(zip.readFile(file)))];
  };
  try {
    return read(jar);
  } catch (_error) {
    return [];
  }
}

// Returns the first rule of the launcher's jars that Fabric would refuse to start with, or null:
//   older:  the jar to try an older build of; not set when that can't help
//   out:    the jar to leave out when no build fits
//   reason: what to tell the player; not set when there is simply no build for this Minecraft
// Every jar is { mods: readMods(...) }. The player's own jars count, but are never picked to change.
function findClash(jars, playerJars, { minecraft, fabric }) {
  // Not in any jar. Without a version, everything fits.
  const builtIn = [{ id: "minecraft", version: minecraft }, { id: "fabricloader", version: fabric }, { id: "java" }, { id: "mixinextras" }];
  const everything = [...jars, ...playerJars, ...builtIn.map((mod) => ({ mods: [mod], builtIn: true }))];
  const found = new Map(); // id -> every copy of that mod, a jar's own mod before packed ones
  for (const packed of [false, true]) {
    for (const jar of everything) {
      for (const mod of packed ? jar.mods.slice(1) : jar.mods.slice(0, 1)) {
        for (const id of [].concat(mod.id, mod.provides || [])) found.set(id, [...(found.get(id) || []), { jar, mod, packed }]);
      }
    }
  }
  const unreadable = everything.some((jar) => jar.mods.length === 0);
  const check = ({ mod }, range) => (mod.version === undefined ? 0 : checkRange(mod.version, range));

  // The first rule of a mod that doesn't hold, and the copy it doesn't hold for.
  const brokenRule = (mod) => {
    if (mod.environment === "server") return null; // doesn't load here
    for (const [id, range] of Object.entries(mod.depends || {})) {
      const copies = found.get(id) || [];
      if (copies.length === 0 && unreadable) continue;
      if (!copies.some((copy) => check(copy, range) === 0)) return { kind: "depends", id, range, copy: copies[0] };
    }
    for (const [id, range] of Object.entries(mod.breaks || {})) {
      const copies = found.get(id) || [];
      if (copies.length === 0 || copies[0].packed) continue; // Fabric just doesn't load a packed one
      if (copies.every((copy) => copy.mod.version !== undefined && check(copy, range) === 0)) return { kind: "breaks", id, range, copy: copies[0] };
    }
    return null;
  };

  // A packed mod only loads when its own rules hold, and then others may miss it.
  for (let changed = true; changed; ) {
    changed = false;
    for (const [id, copies] of found) {
      const loading = copies.filter(({ mod, packed }) => !packed || !brokenRule(mod));
      if (loading.length === copies.length) continue;
      found.set(id, loading);
      changed = true;
    }
  }

  const clashesWith = (jar) => (jar.builtIn ? undefined : `clashes with ${jar.mods[0].name || jar.mods[0].id}`);
  for (const jar of jars) {
    const [mod] = jar.mods;
    // When another jar has the same mod, Fabric uses the one that fits.
    if (!mod || found.get(mod.id).some((copy) => !copy.packed && copy.jar !== jar)) continue;
    const { kind, id, range, copy } = brokenRule(mod) || {};
    if (!kind) continue;
    if (!copy) return { older: jar, out: jar, reason: `needs ${id}` };
    if (kind === "depends") {
      const tooNew = check(copy, range) > 0 && !copy.jar.builtIn;
      return { older: tooNew ? copy.jar : jar, out: jar, reason: clashesWith(copy.jar) };
    }
    const always = [].concat(range).some((text) => /^[ *]*$/.test(text));
    const tooNew = checkRange("0", range) !== 0 && !copy.jar.builtIn; // an older one is out of the range
    // Whichever is lower on the list goes: Sodium stays, an add-on doesn't.
    const [stays, out] = jars.indexOf(copy.jar) > jars.indexOf(jar) ? [jar, copy.jar] : [copy.jar, jar];
    return { older: always ? undefined : tooNew ? copy.jar : jar, out, reason: clashesWith(stays) };
  }
  return null;
}

module.exports = { checkRange, readMods, findClash };
