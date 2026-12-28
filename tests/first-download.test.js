// Whole starts, most of them first ones that go wrong, with the real download code and a pretend Mojang: no internet,
// no Java, no game.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { EventEmitter, errorMonitor } = require("events");
const fs = require("fs");
const http = require("http");
const https = require("https");
const os = require("os");
const path = require("path");
const { Writable } = require("stream");
const AdmZip = require("adm-zip");
const { Client } = require("minecraft-launcher-core");
const Handler = require("minecraft-launcher-core/components/handler");
const launcher = require("../src/launcher");
const { VerifiedCache } = require("../src/verified-cache");

const sha1 = (data) => crypto.createHash("sha1").update(data).digest("hex");
const half = (data) => data.subarray(0, data.length >> 1);
function zip(name, text) {
  const archive = new AdmZip();
  archive.addFile(name, Buffer.from(text));
  return archive.toBuffer();
}

// An old version in small: the game, one library, Fabric's (which has no hash), one native library (listed twice,
// like up to 1.5.2) and 60 sounds, two of them the same file.
const files = new Map();
const serve = (url, body) => {
  files.set(url, Buffer.from(body));
  return { url, sha1: sha1(body), size: body.length, path: new URL(url).pathname.slice(1) };
};
const JAR = zip("Main.class", "the whole game");
const LIBRARY = zip("Library.class", "a library");
const SOUNDS = Array.from({ length: 60 }, (_, i) => `sound ${i}`);
const objects = {};
for (const sound of SOUNDS) {
  const hash = sha1(sound);
  const { size } = serve(`https://resources.download.minecraft.net/${hash.slice(0, 2)}/${hash}`, sound);
  objects[`minecraft/${sound}.ogg`] = { hash, size };
}
objects["minecraft/again.ogg"] = objects["minecraft/sound 0.ogg"];
const LIST = Buffer.from(JSON.stringify({ objects }));
const NATIVES_URL = "https://libraries.minecraft.net/org/lwjgl/platform-natives.jar";
const native = serve(NATIVES_URL, zip("lwjgl64.dll", "native code"));
const nativeLibrary = (file, rules) => ({
  name: "org.lwjgl:lwjgl-platform:2.9.4",
  rules,
  downloads: { classifiers: { "natives-windows": file, "natives-linux": file, "natives-osx": file } }
});
const OTHER_SYSTEM_URL = "https://libraries.minecraft.net/org/lwjgl/other-natives.jar";
const otherSystem = serve(OTHER_SYSTEM_URL, zip("lwjgl64.dll", "code for another system"));
const LIBRARY_URL = "https://libraries.minecraft.net/org/lwjgl/lwjgl.jar";
const FABRIC = zip("Fabric.class", "the mod loader");
serve("https://maven.fabricmc.net/net/fabricmc/fabric-loader/0.1/fabric-loader-0.1.jar", FABRIC);
const versions = ["1.5.2", "1.6.4", "1.8.9"].map((id) => {
  const info = {
    id,
    assets: id === "1.5.2" ? "pre-1.6" : "1.8",
    mainClass: "net.minecraft.client.main.Main",
    minecraftArguments: "--username ${auth_player_name}",
    downloads: { client: serve(`https://piston-data.mojang.com/v1/objects/${sha1(JAR)}/client.jar`, JAR) },
    assetIndex: { id: "1.8", ...serve(`https://piston-meta.mojang.com/v1/packages/${sha1(LIST)}/1.8.json`, LIST) },
    libraries: [
      { name: "org.lwjgl:lwjgl:2.9.4", downloads: { artifact: serve(LIBRARY_URL, LIBRARY) } },
      { name: "net.fabricmc:fabric-loader:0.1", url: "https://maven.fabricmc.net/", downloads: { artifact: {} } },
      nativeLibrary(native),
      nativeLibrary(native),
      nativeLibrary(otherSystem, [{ action: "allow", os: { name: "another" } }])
    ]
  };
  return { id, type: "release", url: serve(`https://piston-meta.mojang.com/v1/packages/abc/${id}.json`, JSON.stringify(info)).url };
});
serve("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json", JSON.stringify({ latest: {}, versions }));

// Every request of the launcher and of the library ends here. `answer(url, res, body)` can do something else
// with one and return true.
const mojang = { requests: [], running: new Set(), answer: null };
const server = http.createServer((req, res) => {
  const url = `https:/${req.url}`;
  const body = files.get(url);
  if (mojang.answer?.(url, res, body)) return;
  res.writeHead(body ? 200 : 404, { "Content-Length": body?.length ?? 0 }).end(body);
});
const offline = (_url, res) => Boolean(res.socket.destroy());
const cut = (part) => (url, res, body) => {
  if (!url.includes(part)) return false;
  res.writeHead(200, { "Content-Length": body.length });
  res.write(half(body), () => setImmediate(() => res.socket?.destroy()));
  return true;
};
const status = (code, part, text) => (url, res) => url.includes(part) && Boolean(res.writeHead(code).end(text));

const real = { get: https.get, request: https.request };
const { setTimeout: wait } = global;
test.before(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  https.request = (target, ...rest) => {
    const url = target instanceof URL || typeof target === "string" ? new URL(target) : target;
    const { signal } = rest.find((item) => typeof item === "object") || {};
    const to = { host: "127.0.0.1", port: server.address().port, path: `/${url.hostname || url.host}${url.pathname || url.path}`, signal };
    const request = http.request(to, rest.find((item) => typeof item === "function"));
    mojang.requests.push(`https:/${to.path}`); // not in the server: a cancelled one can get there during the next start
    mojang.running.add(request);
    for (const end of [errorMonitor, "close"]) request.on(end, () => mojang.running.delete(request));
    return request;
  };
  https.get = (...args) => https.request(...args).end();
  global.setTimeout = (run, ms, ...args) => wait(run, ms / 100, ...args); // the pauses between tries
  Handler.prototype.checkJava = async () => ({ run: true });
  process.env.LEGENDS_JAVA_PATH = process.execPath;
});
test.after(() => {
  Object.assign(https, real);
  global.setTimeout = wait;
  server.closeAllConnections();
  server.close();
});

function emptyFolder(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "legends-first-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

// A player's folder: play() presses Play and says what came of it.
function player(t) {
  const data = emptyFolder(t);
  const root = path.join(data, "PrivateCustomMinecraftLauncher", ".minecraft");
  const at = (...parts) => path.join(root, ...parts);
  const play = async (answer = null, version = "1.6.4") => {
    process.env.LEGENDS_DATA_DIR = data;
    Object.assign(mojang, { requests: [], answer });
    const result = { game: null, error: null, progress: [], exit: null };
    Client.prototype.startMinecraft = () => (result.game = Object.assign(new EventEmitter(), { pid: 0, exitCode: null }));
    const hooks = {
      onStatus() {},
      onExit: (exit) => (result.exit = exit),
      onProgress: (event) => result.progress.push(event)
    };
    const auth = { name: "Player", access_token: "token", uuid: "1", meta: { type: "msa" } };
    const started = await launcher.launchMinecraft({ version, auth }, hooks).catch((error) => (result.error = error.message));
    return Object.assign(result, { requests: mojang.requests, launcher: started.launcher });
  };
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const paths = {
    version: at("versions", "1.6.4", "1.6.4.json"),
    jar: at("versions", "1.6.4", "1.6.4.jar"),
    list: at("assets", "indexes", "1.6.4.json"),
    library: at("libraries", "org", "lwjgl", "lwjgl.jar"),
    fabric: at("libraries", "net", "fabricmc", "fabric-loader", "0.1", "fabric-loader-0.1.jar"),
    native: at("natives", "1.6.4", "lwjgl64.dll")
  };
  const sound = (i) => at("assets", "objects", sha1(SOUNDS[i]).slice(0, 2), sha1(SOUNDS[i]));
  // The game started, and everything it needs is the right thing.
  const assertPlays = ({ game, error }) => {
    assert.equal(error, null);
    assert.ok(game);
    assert.deepEqual(fs.readFileSync(paths.jar), JAR, "the game");
    assert.deepEqual(fs.readFileSync(paths.list), LIST, "the list of sounds");
    assert.deepEqual(fs.readFileSync(paths.library), LIBRARY, "the library");
    assert.deepEqual(fs.readFileSync(paths.fabric), FABRIC, "Fabric");
    assert.equal(fs.readFileSync(paths.native, "utf8"), "native code", "the native library");
    SOUNDS.forEach((text, i) => assert.equal(fs.readFileSync(sound(i), "utf8"), text));
  };
  return { play, write, root, paths, sound, assertPlays };
}

const CANT_REACH = /^Can't reach \S+\.(mojang\.com|minecraft\.net|fabricmc\.net) \(.+\)\. Check your internet connection\.$/;

for (const [what, part] of [
  ["the game", "client.jar"],
  ["the list of sounds", "/1.8.json"],
  ["a library", "lwjgl.jar"],
  ["a native library", "platform-natives.jar"],
  ["the version", "/1.6.4.json"]
]) {
  test(`a first download that loses ${what} says so, and the next start finishes it`, async (t) => {
    const { play, assertPlays } = player(t);
    const first = await play(cut(part));
    assert.equal(first.game, null, "half a game must not start");
    assert.match(first.error, CANT_REACH);
    assertPlays(await play());
  });
}

test("what an older launcher left half downloaded is downloaded again", async (t) => {
  const { play, write, paths, sound, assertPlays } = player(t);
  write(paths.version, half(files.get(versions[0].url)));
  write(paths.jar, half(JAR));
  write(paths.list, half(LIST));
  write(paths.library, "<html>Not found</html>");
  write(paths.native, "nat");
  write(sound(1), "sou");
  assertPlays(await play());
});

test("what a power cut wiped right after the download is downloaded again", async (t) => {
  const { play, paths, assertPlays } = player(t);
  await play();
  for (const file of [paths.jar, paths.library, paths.fabric]) {
    const { size, mtimeMs } = fs.statSync(file);
    const sameTime = (Math.floor(mtimeMs) + 0.5) / 1000; // the middle of that millisecond, safe from rounding
    fs.writeFileSync(file, Buffer.alloc(size));
    fs.utimesSync(file, sameTime, sameTime);
  }
  assertPlays(await play());
});

test("the second start downloads nothing and doesn't check the sounds again", async (t) => {
  const { play, root, sound, assertPlays } = player(t);
  const first = await play();
  assertPlays(first);
  const total = JAR.length;
  const game = { stage: "game", label: "Downloading Minecraft", current: total, total, unit: "bytes" };
  assert.deepEqual(first.progress.filter(({ unit }) => unit).at(-1), game);
  assert.equal(first.requests.filter((url) => url.includes("resources.")).length, SOUNDS.length, "no sound twice");
  assert.ok(!first.requests.includes(OTHER_SYSTEM_URL));
  const saved = new VerifiedCache(root);
  SOUNDS.forEach((text, i) => assert.ok(saved.has(sound(i), sha1(text))));
  const second = await play(offline);
  assertPlays(second);
  assert.deepEqual(second.requests, []);
});

test("a native library that went missing comes back without internet", async (t) => {
  const { play, paths, assertPlays } = player(t);
  await play();
  fs.rmSync(paths.native);
  assertPlays(await play(offline));
});

test("a version installed by an older launcher still starts without internet", async (t) => {
  const { play, assertPlays, root } = player(t);
  await play();
  fs.rmSync(path.join(root, "libraries", native.path));
  assertPlays(await play(offline));
});

test("a connection lost among the sounds says so at once, and the next start gets only the rest", { timeout: 20000 }, async (t) => {
  const { play, sound, assertPlays } = player(t);
  const saved = () => SOUNDS.filter((_, i) => fs.existsSync(sound(i))).length;
  let sounds = 0;
  const first = await play((url, res) => {
    if (!url.includes("resources.") || ++sounds < 30) return false;
    if (sounds === 30) return true; // never answered: the others are gone first
    // The connection goes once the first 29 are on the disk, however slow that is.
    const timer = setInterval(() => saved() === 29 && res.socket?.destroy(), 5);
    res.on("close", () => clearInterval(timer));
    return true;
  });
  assert.equal(mojang.running.size, 0, "the message comes when the other downloads have stopped");
  assert.equal(first.game, null);
  assert.match(first.error, CANT_REACH);
  const second = await play();
  assertPlays(second);
  assert.equal(second.requests.length, 31);
  assert.ok(second.progress.every(({ current, total }) => current <= total), "counts from the start again");
});

test("a download that was cut is done with its file before the next try", async (t) => {
  const folder = emptyFolder(t);
  const { write } = fs;
  const tries = [];
  let written = 0;
  let loseConnection;
  t.mock.method(fs, "write", (...args) => {
    loseConnection(); // while the slow disk is still writing the first piece
    wait(() => {
      written += 1;
      write(...args);
    }, 100);
  });
  mojang.answer = (_url, res, body) => {
    tries.push(written);
    loseConnection = () => res.socket?.destroy();
    res.writeHead(200, { "Content-Length": body.length }).write(half(body));
    return true;
  };
  await assert.rejects(launcher.downloadFile(LIBRARY_URL, path.join(folder, "mod.jar"), { retries: 1 }), { message: CANT_REACH });
  assert.deepEqual(tries, [0, 1], "pieces written when each try starts");
  assert.deepEqual(fs.readdirSync(folder), []);
});

// The launcher's Node can't reopen a file that was removed before it was closed. Java comes from GitHub, which redirects.
test("a redirected download opens its file only once", async (t) => {
  const file = path.join(emptyFolder(t), "java.zip");
  const opened = t.mock.method(fs, "createWriteStream").mock;
  mojang.answer = (url, res) => url.includes("github.com") && Boolean(res.writeHead(302, { Location: LIBRARY_URL }).end());
  await launcher.downloadFile("https://github.com/java.zip", file, { retries: 0 });
  assert.deepEqual(fs.readFileSync(file), LIBRARY);
  assert.equal(opened.callCount(), 1);
});

test("sounds Mojang doesn't have don't stop the game, and 16 downloads run at once", async (t) => {
  const { play, sound, assertPlays } = player(t);
  const waiting = [];
  let most = 0;
  let timer;
  const first = await play((url, res, body) => {
    if (SOUNDS.slice(0, 20).some((text) => url.endsWith(sha1(text)))) return status(404, "", "")(url, res);
    if (url.endsWith(sha1(SOUNDS[59]))) return status(500, "", "")(url, res);
    most = Math.max(most, waiting.push(() => res.end(body)));
    clearTimeout(timer);
    timer = wait(() => waiting.splice(0).forEach((send) => send()), 100); // answered when no more are coming
    return true;
  });
  assert.ok(first.game);
  assert.ok(!fs.existsSync(sound(3)) && !fs.existsSync(sound(59)));
  assert.equal(most, 16);
  assertPlays(await play());
});

test("a version that needs every sound names the one it couldn't get", async (t) => {
  const { play } = player(t);
  const first = await play(status(404, sha1(SOUNDS[3]), ""), "1.5.2");
  assert.equal(first.game, null);
  assert.ok(first.error.startsWith("Download failed (404)") && first.error.endsWith(sha1(SOUNDS[3])), first.error);
  assert.ok((await play(null, "1.5.2")).game);
});

test("a web page or a wrong file in place of a download is never kept", async (t) => {
  for (const [part, file] of [
    ["lwjgl.jar", "library"],
    ["fabric-loader", "fabric"],
    ["client.jar", "jar"],
    ["/1.8.json", "list"],
    ["/1.6.4.json", "version"]
  ]) {
    const { play, paths, assertPlays } = player(t);
    const { game, error } = await play(status(200, part, "<html>Sign in to the Wi-Fi</html>"));
    assert.equal(game, null, part);
    assert.match(error, CANT_REACH);
    assert.ok(!fs.existsSync(paths[file]), part);
    assertPlays(await play());
  }
});

test("1.7 to 1.16 don't start without their protection against Log4Shell", async (t) => {
  const { play, write, root } = player(t);
  const settings = path.join(root, "log4j2_17-111.xml");
  write(settings, "");
  const { game, error } = await play(null, "1.8.9");
  assert.equal(game, null);
  assert.match(error, /^Download failed \(404\) for \S+log4j2_17-111\.xml$/);
  // Once it is right, it isn't downloaded again on every start.
  write(settings, "right");
  const checked = new VerifiedCache(root);
  checked.add(settings, "dd2b723346a8dcd48e7f4d245f6bf09e98db9696");
  checked.save();
  assert.ok((await play(null, "1.8.9")).game);
  assert.equal(fs.readFileSync(settings, "utf8"), "right");
});

test("a full disk and a version that doesn't exist are named", async (t) => {
  const { play } = player(t);
  assert.equal((await play(null, "1.6.5")).error, '"1.6.5" is not a Minecraft version.');
  const full = Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
  t.mock.method(fs, "createWriteStream", () => new Writable({ write: (_chunk, _encoding, done) => done(full) }));
  assert.equal((await play()).error, "Your disk is full. Free up some space and try again.");
});

test("closing the window of a version before 1.6 isn't a crash", async (t) => {
  const { play } = player(t);
  const codeAfter = async (lastWords) => {
    const run = await play(null, "1.5.2");
    run.launcher.emit("data", lastWords);
    run.launcher.emit("close", 1);
    return run.exit.code;
  };
  assert.equal(await codeAfter("Someone is closing me!\r\n"), 0);
  assert.equal(await codeAfter("[CHAT] <Steve> Someone is closing me!\r\n"), 1, "a player who writes that changes nothing");
});
