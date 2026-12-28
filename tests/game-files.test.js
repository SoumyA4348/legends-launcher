const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { backUpWorlds, copyNew, copyOptions, importGame, listWorlds } = require("../src/game-files");

const base = fs.mkdtempSync(path.join(os.tmpdir(), "legends-files-"));
let count = 0;
// A game folder with the given files: { "saves/World/level.dat": "text" }.
function gameFolder(files = {}) {
  const dir = path.join(base, `Spieler Müller ${++count}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}
const read = (dir, name) => fs.readFileSync(path.join(dir, name), "utf8");

test("options and the server list are copied, and nothing else", async () => {
  const from = gameFolder({ "options.txt": "key_key.jump:key.keyboard.space", "servers.dat": "servers", "usercache.json": "[]" });
  const to = path.join(base, "not-made-yet");
  assert.deepEqual(await copyOptions(from, to), ["options.txt", "servers.dat"]);
  assert.equal(read(to, "options.txt"), "key_key.jump:key.keyboard.space");
  assert.deepEqual(fs.readdirSync(to).sort(), ["options.txt", "servers.dat"]);
});

test("options that are already there are never replaced", async () => {
  const from = gameFolder({ "options.txt": "theirs", "servers.dat": "servers" });
  const to = gameFolder({ "options.txt": "mine" });
  assert.deepEqual(await copyOptions(from, to), ["servers.dat"]);
  assert.equal(read(to, "options.txt"), "mine");
});

test("a folder without options copies nothing", async () => {
  assert.deepEqual(await copyOptions(gameFolder(), gameFolder()), []);
});

test("a copy that fails leaves nothing behind", async (t) => {
  const from = gameFolder({ "saves/World/level.dat": "world" });
  const to = gameFolder({ "saves/Other/level.dat": "other" });
  t.mock.method(fs.promises, "rename", async () => {
    throw new Error("disk full");
  });
  await assert.rejects(copyNew(path.join(from, "saves", "World"), path.join(to, "saves", "World")), /disk full/);
  assert.deepEqual(fs.readdirSync(path.join(to, "saves")), ["Other"]);
});

test("import copies worlds, options and servers, and leaves the originals alone", async () => {
  const from = gameFolder({
    "saves/Neue Welt/level.dat": "world",
    "saves/Neue Welt/region/r.0.0.mca": "chunks",
    "saves/not a world/readme.txt": "hello",
    "options.txt": "options"
  });
  const to = gameFolder();
  assert.deepEqual(await importGame(from, to), { worlds: ["Neue Welt"], options: ["options.txt"] });
  assert.equal(read(to, "saves/Neue Welt/region/r.0.0.mca"), "chunks");
  assert.equal(read(from, "saves/Neue Welt/level.dat"), "world");
  assert.deepEqual(fs.readdirSync(path.join(to, "saves")), ["Neue Welt"]);
});

test("import keeps a world that has the same name", async () => {
  const from = gameFolder({ "saves/World/level.dat": "official", "saves/Second/level.dat": "second" });
  const to = gameFolder({ "saves/World/level.dat": "mine" });
  assert.deepEqual((await importGame(from, to)).worlds, ["Second"]);
  assert.equal(read(to, "saves/World/level.dat"), "mine");
});

test("a world that is open in Minecraft says so", async (t) => {
  const from = gameFolder({ "saves/World/level.dat": "world" });
  const to = gameFolder();
  t.mock.method(fs.promises, "cp", async () => {
    throw Object.assign(new Error("resource busy or locked"), { code: "EBUSY" });
  });
  await assert.rejects(importGame(from, to), /"World" is open in Minecraft/);
  assert.deepEqual(listWorlds(to), []);
});

test("a backup copies every world and keeps the older backups", async () => {
  const dir = gameFolder({ "saves/One/level.dat": "1", "saves/Two/level.dat": "2" });
  const first = await backUpWorlds(dir, new Date(2026, 0, 5, 9, 7, 3));
  fs.writeFileSync(path.join(dir, "saves", "One", "level.dat"), "1 changed");
  await backUpWorlds(dir, new Date(2026, 0, 5, 9, 8, 0));
  assert.deepEqual(first.worlds, ["One", "Two"]);
  assert.deepEqual(fs.readdirSync(path.join(dir, "backups")), ["worlds 2026-01-05 09.07.03", "worlds 2026-01-05 09.08.00"]);
  assert.equal(read(first.dir, "One/level.dat"), "1");
});

test("a backup that fails removes only itself", async (t) => {
  const dir = gameFolder({ "saves/One/level.dat": "1", "saves/Two/level.dat": "2" });
  await backUpWorlds(dir, new Date(2026, 0, 5, 9, 7, 3));
  const copy = fs.promises.cp;
  t.mock.method(fs.promises, "cp", async (from, ...rest) => {
    if (from.endsWith("Two")) throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
    return copy(from, ...rest);
  });
  await assert.rejects(backUpWorlds(dir, new Date(2026, 0, 6)), /enough disk space to copy "Two"/);
  assert.deepEqual(fs.readdirSync(path.join(dir, "backups")), ["worlds 2026-01-05 09.07.03"]);
  assert.equal(read(dir, "backups/worlds 2026-01-05 09.07.03/Two/level.dat"), "2");
});

test("without worlds there is nothing to back up", async () => {
  const dir = gameFolder();
  assert.deepEqual(await backUpWorlds(dir), { worlds: [], dir: null });
  assert.deepEqual(fs.readdirSync(dir), []);
});
