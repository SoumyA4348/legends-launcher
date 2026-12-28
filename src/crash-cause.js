// Reads a Minecraft crash report and names the mod it points to, when the report is clear about it.

// Loader, library and crash-screen ids that show up without being at fault, and package words that are not a mod.
const NOT_A_CAUSE = /^(java|minecraft|fabric.*|mixinextras|mixinsquared|notenoughcrashes)$/;
const PLAIN_WORDS = new Set("net com org io me dev mod mods api client common impl util core main server render gui mixin".split(" "));

// Further down is the game's main loop, where mods show up whatever went wrong.
const MAX_FRAMES = 20;

const clean = (id) => id.toLowerCase().replace(/[^a-z0-9]/g, "");

// "Fabric Mods:" lists one mod per line as "id: Name version". A mod packed inside another one is
// indented below it: the player only knows the outer one.
function readModTable(report) {
  const mods = new Map();
  let outer = null;
  const table = report.split("Fabric Mods:")[1] || "";
  for (const line of table.split(/[\r\n]+/)) {
    const match = /^(\t{2,})([a-z][a-z0-9_-]{1,63}): (.+)$/.exec(line);
    if (!match) {
      if (line.trim() && mods.size) break; // the next section
      continue;
    }
    const [, indent, id, label] = match;
    if (indent.length === 2 || !outer) {
      outer = { id, name: label.slice(0, 200).trim().replace(/\s*\S+$/, "").slice(0, 60) || id };
    }
    mods.set(clean(id), outer);
  }
  return mods;
}

function findCrashCause(report) {
  const [trace] = report.split(/A detailed walkthrough of the error|-- System Details --/);
  // A crash the player asked for (F3 + C), or a game that hung while closing.
  if (/Manually triggered debug crash|Client shutdown/.test(trace)) return null;
  if (/OutOfMemoryError: (Java heap space|GC overhead)/.test(trace)) return { outOfMemory: true };

  const mods = readModTable(report);
  const lookUp = (id) => {
    const mod = id && mods.get(clean(id));
    return mod && !NOT_A_CAUSE.test(mod.id) ? { mod } : null;
  };

  // The loader's own words first: which mod's change to the game failed, or which mod failed to start.
  const named = lookUp(/ from mod ([\w-]+)/.exec(trace)?.[1]) || lookUp(/provided by '([\w-]+)'/.exec(trace)?.[1]);
  if (named) return named;

  // Then the first line that runs a mod's code near the top of the trace, starting at the root cause (the last "Caused by").
  for (const section of trace.split(/^Caused by: /m).reverse()) {
    for (const [, frame] of [...section.matchAll(/^\s*at (?:\S*\/\/)?([^\s(]+)/gm)].slice(0, MAX_FRAMES)) {
      // Code a mod adds to the game's classes is named like handler$abc000$modid$method.
      const added = lookUp(/\$[a-z]{3}[0-9a-z]{3}\$([\w-]+)\$/.exec(frame)?.[1]);
      if (added) return added;
      for (const word of frame.split(".").slice(0, -2)) {
        const own = !PLAIN_WORDS.has(word) && lookUp(word);
        if (own) return own;
      }
    }
  }
  return null;
}

// `extraMods` are the player's own mods, the ones with a switch on the Mods page.
function describeCrash(report, extraMods = []) {
  const cause = findCrashCause(report);
  if (cause?.outOfMemory) return "Minecraft ran out of memory. Give it more in Settings.";
  if (!cause) return "Minecraft crashed. Open the crash report to see why.";
  const { id, name } = cause.mod;
  const isExtra = extraMods.some((mod) => [mod?.slug, mod?.name].some((own) => own && [clean(id), clean(name)].includes(clean(String(own)))));
  return `Minecraft crashed. The crash report points to ${name}.${isExtra ? " Try turning it off in Mods." : ""}`;
}

module.exports = { describeCrash, findCrashCause };
