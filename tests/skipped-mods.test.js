const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");
const { EventEmitter } = require("events");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const https = require("https");
const AdmZip = require("adm-zip");
const java = require("../src/java");

// The real launcher.js against a local stand-in for Modrinth and Fabric, with a fake game.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "legends-skipped-"));
process.env.LEGENDS_DATA_DIR = dataDir;
let gameOptions = null; // what the last launch gave the fake game
let gameScaling; // Windows' scaling switch it was started with
const stubs = {
  electron: { app: { getPath: () => dataDir } },
  "./java": {
    ...java,
    getRequiredJavaMajor: async () => 25,
    findJava: () => "java.exe",
    fetchVersionInfo: async () => ({ libraries: [] })
  },
  "minecraft-launcher-core": {
    Client: class extends EventEmitter {
      async launch(options) {
        gameOptions = options;
        gameScaling = process.env.__COMPAT_LAYER;
        return new EventEmitter();
      }
    }
  }
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return Object.hasOwn(stubs, request) ? stubs[request] : originalLoad.call(this, request, ...rest);
};
const launcher = require("../src/launcher");

const JAR = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04, ...new Array(26).fill(0)]),
  Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)])
]);
let builds = {}; // slug -> [type, file name], newest first like Modrinth; anything else has no build
let libraries = {}; // slug or file name -> the project those builds require
let contents = {}; // file name -> the jar it downloads as; anything else is an empty one
let fabricSupported = true;
let online = true;
let requests = 0;
let downloads = [];

const server = http.createServer((req, res) => {
  requests += 1;
  if (!online) return req.socket.destroy();
  const { pathname } = new URL(req.url, "http://localhost");
  const json = (value) => res.end(JSON.stringify(value));
  const slug = /^\/v2\/project\/([^/]+)\/version$/.exec(pathname)?.[1];
  if (slug) {
    return json(
      (builds[slug] || []).map(([type, filename]) => ({
        project_id: slug,
        version_type: type,
        files: [{ primary: true, filename, url: `https://cdn.modrinth.com/${filename}` }],
        dependencies: [libraries[slug], libraries[filename]].filter(Boolean).map((id) => ({ project_id: id, dependency_type: "required" }))
      }))
    );
  }
  if (pathname.endsWith("/profile/json")) return json({ id: "fabric", libraries: [] });
  if (pathname.startsWith("/v2/versions/loader/")) return json(fabricSupported ? [{ loader: { version: "0.20.1", stable: true } }] : []);
  downloads.push(path.posix.basename(pathname));
  return res.end(contents[path.posix.basename(pathname)] || JAR);
});

const realGet = https.get;
test.before(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  https.get = (url, ...rest) => http.get(String(url).replace(/^https:\/\/[^/]+/, base), ...rest);
});
test.after(() => {
  https.get = realGet;
  server.closeAllConnections();
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const VERSION = "26.4.1";
const mod = (slug, name) => ({ projects: [slug], name });
const release = (slug) => [["release", `${slug}.jar`]];
const ZOOMIFY = { slug: "zoomify", name: "Zoomify", type: "mod" };

function newProfile(name) {
  const root = path.join(dataDir, name, "root");
  const gameDir = path.join(dataDir, name, "game");
  fs.mkdirSync(gameDir, { recursive: true });
  const statePath = path.join(gameDir, ".launcher-managed-mods.json");
  return {
    gameDir,
    // Returns what this launch reported as left out.
    async prepare(mods) {
      const skipped = [];
      const hooks = { onStatus: () => {}, onSkip: (entry) => skipped.push(entry) };
      assert.equal(await launcher.prepareModdedProfile(VERSION, root, gameDir, mods, hooks), `fabric-loader-0.20.1-${VERSION}`);
      return skipped;
    },
    jars: () => fs.readdirSync(path.join(gameDir, "mods")).sort(),
    editState(change) {
      fs.writeFileSync(statePath, JSON.stringify({ ...JSON.parse(fs.readFileSync(statePath, "utf8")), ...change }));
    }
  };
}

test("a stable build wins over a newer beta or alpha", async () => {
  builds = {
    sodium: [["beta", "sodium-3-beta.jar"], ["alpha", "sodium-2-alpha.jar"], ["release", "sodium-1.jar"], ["release", "sodium-0.jar"]],
    modmenu: [["alpha", "modmenu-3-alpha.jar"], ["beta", "modmenu-2-beta.jar"], ["beta", "modmenu-1-beta.jar"]],
    zoomify: [["alpha", "zoomify-1-alpha.jar"]]
  };
  const { gameDir } = newProfile("stable");
  const files = await launcher.ensureMods(VERSION, gameDir, { onStatus: () => {} }, Object.keys(builds).map((slug) => mod(slug, slug)));
  assert.deepEqual(files.sort(), ["modmenu-2-beta.jar", "sodium-1.jar", "zoomify-1-alpha.jar"]);
});

test("mods with no build are reported on a fresh launch, a cached one and an offline one", async () => {
  builds = { sodium: release("sodium") };
  online = true;
  const profile = newProfile("reported");
  const mods = [mod("sodium", "Sodium"), mod("zoomify", "Zoomify")];
  assert.deepEqual(await profile.prepare(mods), [ZOOMIFY]);

  const before = requests;
  assert.deepEqual(await profile.prepare(mods), [ZOOMIFY]);
  assert.equal(requests, before, "the cached launch stays off the network");

  profile.editState({ resolvedAt: 0 }); // due for a re-check, but there is no connection
  online = false;
  assert.deepEqual(await profile.prepare(mods), [ZOOMIFY]);
  online = true;

  builds.zoomify = release("zoomify");
  assert.deepEqual(await profile.prepare(mods), [], "no longer reported once a build exists");
});

test("a Fabric profile that was only written halfway is downloaded again", async () => {
  builds = { sodium: release("sodium") };
  const profile = newProfile("half");
  await profile.prepare([mod("sodium", "Sodium")]);
  const id = `fabric-loader-0.20.1-${VERSION}`;
  const file = path.join(dataDir, "half", "root", "versions", id, `${id}.json`);
  fs.writeFileSync(file, '{"id": "fab');
  await profile.prepare([mod("sodium", "Sodium")]);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).id, "fabric");
});

test("a library with no Fabric build is not reported: Zoomify lists one that is only for Forge", async () => {
  builds = { zoomify: release("zoomify") };
  libraries = { zoomify: "kotlin-lang-forge" };
  assert.deepEqual(await newProfile("library").prepare([mod("zoomify", "Zoomify")]), []);
  libraries = {};
});

test("a damaged skipped list never blocks a launch", async () => {
  builds = { sodium: release("sodium") };
  const profile = newProfile("damaged");
  const mods = [mod("sodium", "Sodium")];
  await profile.prepare(mods);
  for (const skipped of ["zoomify", { zoomify: true }, [null, 5, { name: 7 }]]) {
    profile.editState({ skipped });
    assert.deepEqual(await profile.prepare(mods), []);
  }
});

// Launches with the Competitive profile and returns every onSkipped call.
async function launch(config) {
  const calls = [];
  await launcher.launchMinecraft(
    {
      auth: { access_token: "token", name: "Steve", uuid: "steve" },
      version: VERSION,
      launchProfile: "competitive",
      installFpsHud: false,
      ...config
    },
    { onStatus: () => {}, onExit: () => {}, onSkipped: (mods) => calls.push(mods) }
  );
  return calls;
}

test("a launch reports everything it left out, once", async () => {
  builds = Object.fromEntries(launcher.getProfileSlugs().competitive.map((slug) => [slug, release(slug)]));
  const pack = { slug: "faithful", name: "Faithful", type: "resourcepack" };
  assert.deepEqual(await launch({ instanceId: "extras", extraMods: [ZOOMIFY, pack] }), [[ZOOMIFY, pack]]);
  assert.deepEqual(await launch({ instanceId: "plain" }), [[]], "an empty list clears an old note");
});

test("with no Fabric for a version, every mod and shader counts as left out", async () => {
  fabricSupported = false;
  const shader = { slug: "complementary", name: "Complementary", type: "shader" };
  const [skipped, ...more] = await launch({ instanceId: "too-new", version: "26.5", extraMods: [ZOOMIFY, shader] });
  fabricSupported = true;
  assert.equal(more.length, 0);
  const slugs = skipped.map((entry) => entry.slug);
  for (const slug of ["fabric-api", "sodium", "zoomify", "complementary"]) assert.ok(slugs.includes(slug), slug);
  assert.equal(new Set(slugs).size, slugs.length, "each one is listed once");
});

test("Minecraft starts with little memory and grows to the player's limit", async () => {
  builds = {};
  await launch({ instanceId: "memory", maxMemoryMb: 8192 });
  assert.deepEqual(gameOptions.memory, { min: "1024M", max: "8192M" });
  await launch({ instanceId: "memory", maxMemoryMb: 1024 });
  assert.deepEqual(gameOptions.memory, { min: "1024M", max: "1024M" }, "never above the limit");
});

test("1.12.2 and older start with Windows' scaling off, and only the game does", { skip: process.platform !== "win32" }, async (t) => {
  t.after(() => delete process.env.__COMPAT_LAYER);
  for (const own of [undefined, "Installer"]) { // the launcher can have a setting of its own
    if (own) process.env.__COMPAT_LAYER = own;
    for (const version of ["1.8.9", "1.12.2"]) {
      await launch({ instanceId: "scaling", version });
      assert.equal(gameScaling, "HighDpiAware", version);
      assert.equal(process.env.__COMPAT_LAYER, own, "the launcher keeps its own setting");
    }
    for (const version of ["1.13.2", VERSION]) {
      await launch({ instanceId: "scaling", version });
      assert.equal(gameScaling, own, `${version} handles scaling itself`);
    }
  }
});

test("the account's properties reach the game as text", async () => {
  const auth = { access_token: "token", name: "Steve", uuid: "steve", user_properties: {} }; // like a real sign-in
  await launch({ instanceId: "properties", version: "1.7.10", auth });
  assert.deepEqual(gameOptions.authorization, { ...auth, user_properties: "{}" });
  assert.deepEqual(auth.user_properties, {}, "the saved account stays as it is");
});

// A Fabric mod jar with its own rules, and any jars packed inside it.
function modJar(id, version, rules = {}, inside = []) {
  const zip = new AdmZip();
  const jars = inside.map((_jar, index) => ({ file: `inside-${index}.jar` }));
  zip.addFile("fabric.mod.json", Buffer.from(JSON.stringify({ schemaVersion: 1, id, version, ...rules, jars })));
  inside.forEach((jar, index) => zip.addFile(jars[index].file, jar));
  return zip.toBuffer();
}

// Puts one build of a mod on the stand-in Modrinth. Newest first, like the real one.
function publish(slug, version, rules, inside) {
  const filename = `${slug}-${version}.jar`;
  (builds[slug] ||= []).push(["release", filename]);
  contents[filename] = modJar(slug, version, rules, inside);
}

function emptyModrinth() {
  builds = {};
  libraries = {};
  contents = {};
  downloads = [];
}

test("a mod that is too new for another one gets an older build", async () => {
  emptyModrinth();
  publish("fabric-api", "0.102.0+1.21");
  publish("yacl", "3.8.2", { depends: { "fabric-api": ">=0.104.0+1.21.1", minecraft: "26.4.x" } });
  publish("yacl", "3.7.0", { depends: { "fabric-api": ">=0.103.0" } });
  publish("yacl", "3.5.0", { depends: { "fabric-api": "*", java: ">=21" } });
  publish("yacl", "3.4.0");
  publish("zoomify", "2.15.2", { depends: { yacl: ">=3.6.6" } }); // too new only once YACL has gone back
  publish("zoomify", "2.14.0", { depends: { yacl: ">=3.4.0", fabricloader: ">=0.16.0" } });
  const profile = newProfile("older");
  assert.deepEqual(await profile.prepare([mod("fabric-api", "Fabric API"), mod("yacl", "YACL"), mod("zoomify", "Zoomify")]), []);
  assert.deepEqual(profile.jars(), ["fabric-api-0.102.0+1.21.jar", "yacl-3.5.0.jar", "zoomify-2.14.0.jar"], "nothing else stays");
});

test("when the other mod is the one that is too new, that one goes back", async () => {
  emptyModrinth();
  publish("sodium", "0.10.0");
  publish("sodium", "0.9.4", { breaks: { iris: "<=1.11.4" } });
  publish("sodium", "0.9.3");
  publish("iris", "1.11.4", { depends: { sodium: ["0.9.x"] } });
  publish("iris", "1.11.3", { depends: { sodium: ["0.8.x"] } });
  const profile = newProfile("other");
  assert.deepEqual(await profile.prepare([mod("sodium", "Sodium"), mod("iris", "Iris Shaders")]), []);
  assert.deepEqual(profile.jars(), ["iris-1.11.4.jar", "sodium-0.9.3.jar"]);
  assert.ok(!downloads.includes("iris-1.11.3.jar"), "an older Iris needs an even older Sodium, so it isn't tried");
});

test("a mod with no build that fits is left out with its own reason, and the others stay new", async () => {
  emptyModrinth();
  publish("sodium", "0.6.13", { name: "Sodium" });
  publish("sodium", "0.6.12", { name: "Sodium" });
  publish("zoomify", "2.15.2", { depends: { sodium: "0.5.x" } });
  publish("lithium", "0.15.0");
  const profile = newProfile("clash");
  const mods = [mod("sodium", "Sodium"), mod("zoomify", "Zoomify"), mod("lithium", "Lithium")];
  const clash = [{ ...ZOOMIFY, reason: "clashes with Sodium" }];
  assert.deepEqual(await profile.prepare(mods), clash);
  assert.deepEqual(profile.jars(), ["lithium-0.15.0.jar", "sodium-0.6.13.jar"]);
  assert.deepEqual(await profile.prepare(mods), clash, "a launch from disk still says why");
});

test("a mod that can't run with Sodium at all is left out, not Sodium", async () => {
  emptyModrinth();
  publish("sodium", "0.6.13", { breaks: { vulkanmod: "*" } });
  publish("sodium", "0.6.12");
  publish("vulkanmod", "0.5.5");
  const profile = newProfile("never");
  assert.deepEqual(await profile.prepare([mod("sodium", "Sodium"), mod("vulkanmod", "VulkanMod")]), [
    { slug: "vulkanmod", name: "VulkanMod", type: "mod", reason: "clashes with sodium" }
  ]);
  assert.deepEqual(profile.jars(), ["sodium-0.6.13.jar"]);
  assert.ok(!downloads.includes("sodium-0.6.12.jar"));
});

test("a mod that is only built for another Minecraft counts as having no build", async () => {
  emptyModrinth();
  publish("zoomify", "2.15.2", { depends: { minecraft: "~1.21.4" } });
  assert.deepEqual(await newProfile("mislabelled").prepare([mod("zoomify", "Zoomify")]), [ZOOMIFY]);
});

test("a mod another one already includes is not a clash: Sodium includes Indium", async () => {
  emptyModrinth();
  publish("sodium", "0.6.13", { provides: ["indium"] });
  publish("sodium", "0.5.11");
  publish("indium", "1.0.35", { depends: { sodium: "0.5.11" } });
  const profile = newProfile("included");
  assert.deepEqual(await profile.prepare([mod("sodium", "Sodium"), mod("indium", "Indium")]), []);
  assert.deepEqual(profile.jars(), ["indium-1.0.35.jar", "sodium-0.6.13.jar"]);
});

test("an older build brings the library it needs, and mods packed inside others count", async () => {
  emptyModrinth();
  publish("fabric-api", "0.102.0", {}, [modJar("fabric-screen-api-v1", "2.0.0")]);
  publish("zoomify", "2.15.2", { depends: { "fabric-screen-api-v1": ">=3" } });
  publish("zoomify", "2.9.0", { depends: { "fabric-screen-api-v1": "^2.0", "cloth-config": "6.x.x" } });
  publish("cloth-config", "6.5.102");
  libraries = { "zoomify-2.9.0.jar": "cloth-config" };
  const profile = newProfile("brings");
  assert.deepEqual(await profile.prepare([mod("fabric-api", "Fabric API"), mod("zoomify", "Zoomify")]), []);
  assert.deepEqual(profile.jars(), ["cloth-config-6.5.102.jar", "fabric-api-0.102.0.jar", "zoomify-2.9.0.jar"]);
});

test("a mod packed inside another one only counts when it can load itself", async () => {
  emptyModrinth();
  const packed = modJar("yacl", "3.7.1", { depends: { "fabric-api": ">=0.104.0" } });
  publish("fabric-api", "0.102.0");
  publish("yacl", "3.6.2");
  publish("zoomify", "2.14.6", { depends: { yacl: ">=3.6.6" } }, [packed]);
  publish("zoomify", "2.14.0", { depends: { yacl: ">=3.4.0" } }, [packed]);
  const profile = newProfile("packed");
  assert.deepEqual(await profile.prepare([mod("fabric-api", "Fabric API"), mod("yacl", "YACL"), mod("zoomify", "Zoomify")]), []);
  assert.deepEqual(profile.jars(), ["fabric-api-0.102.0.jar", "yacl-3.6.2.jar", "zoomify-2.14.0.jar"]);
});

test("the player's own jars count, and are never changed", async () => {
  emptyModrinth();
  publish("sodium", "0.6.13", { breaks: { iris: "<1.8.7" } });
  publish("sodium", "0.6.5");
  publish("zoomify", "2.15.2", { depends: { "my-library": ">=2" } });
  const profile = newProfile("own");
  const own = {
    "my-iris.jar": modJar("iris", "1.8.1", { depends: { sodium: "0.6.x" } }),
    "my-library.jar": modJar("my-library", "2.1"),
    "for-old-minecraft.jar": modJar("old", "1.0", { depends: { minecraft: "1.8.9" } })
  };
  fs.mkdirSync(path.join(profile.gameDir, "mods"));
  for (const [name, jar] of Object.entries(own)) fs.writeFileSync(path.join(profile.gameDir, "mods", name), jar);
  assert.deepEqual(await profile.prepare([mod("sodium", "Sodium"), mod("zoomify", "Zoomify")]), []);
  assert.deepEqual(profile.jars(), ["for-old-minecraft.jar", "my-iris.jar", "my-library.jar", "sodium-0.6.5.jar", "zoomify-2.15.2.jar"]);
  for (const [name, jar] of Object.entries(own)) assert.ok(fs.readFileSync(path.join(profile.gameDir, "mods", name)).equals(jar), name);
});

test("a jar with unreadable rules never stops a launch", async () => {
  for (const [index, rules] of ["{ not json", "null", '{"id":[]}'].entries()) {
    emptyModrinth();
    publish("sodium", "0.6.13");
    publish("zoomify", "2.15.2", { depends: { "maybe-in-the-broken-one": "*" } });
    const broken = new AdmZip();
    broken.addFile("fabric.mod.json", Buffer.from(rules));
    contents["sodium-0.6.13.jar"] = broken.toBuffer();
    const profile = newProfile(`unreadable-${index}`);
    assert.deepEqual(await profile.prepare([mod("sodium", "Sodium"), mod("zoomify", "Zoomify")]), [], rules);
    assert.deepEqual(profile.jars(), ["sodium-0.6.13.jar", "zoomify-2.15.2.jar"]);
  }
});

test("mods installed by an older launcher, which didn't check for clashes, are checked at once", async () => {
  emptyModrinth();
  publish("sodium", "0.6.13");
  const profile = newProfile("updated");
  await profile.prepare([mod("sodium", "Sodium")]);
  profile.editState({ skipped: undefined }); // 1.1.6 never saved this
  const before = requests;
  await profile.prepare([mod("sodium", "Sodium")]);
  assert.ok(requests > before);
});
