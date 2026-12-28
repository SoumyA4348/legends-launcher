const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { copyNew, copyOptions } = require("../src/game-files");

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
