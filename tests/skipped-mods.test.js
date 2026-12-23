const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");
const { EventEmitter } = require("events");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const https = require("https");
const java = require("../src/java");

// The real launcher.js against a local stand-in for Modrinth and Fabric, with a fake game.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "legends-skipped-"));
process.env.LEGENDS_DATA_DIR = dataDir;
let gameOptions = null; // what the last launch gave the fake game
const stubs = {
  electron: { app: { getPath: () => dataDir } },
  "./java": { ...java, getRequiredJavaMajor: async () => 25, findJava: () => "java.exe" },
  "minecraft-launcher-core": {
    Client: class extends EventEmitter {
      async launch(options) {
        gameOptions = options;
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
let libraries = {}; // slug -> the project its builds require
let fabricSupported = true;
let online = true;
let requests = 0;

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
        dependencies: libraries[slug] ? [{ project_id: libraries[slug], dependency_type: "required" }] : []
      }))
    );
  }
  if (pathname.endsWith("/profile/json")) return json({ id: "fabric", libraries: [] });
  if (pathname.startsWith("/v2/versions/loader/")) return json(fabricSupported ? [{ loader: { version: "0.20.1", stable: true } }] : []);
  return res.end(JAR);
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
