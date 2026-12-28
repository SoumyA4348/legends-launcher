const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { loadMain } = require("./helpers/main");

const { electron, handlers } = loadMain();
const { getInstanceDir, getOfficialGameDir } = require("../src/launcher");

function write(dir, name, text) {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
}

test("a new instance can start with another one's options", async () => {
  write(getInstanceDir("default"), "options.txt", "fov:0.5");
  assert.deepEqual(await handlers["launcher:instance-copy-options"]({}, "default", "pvp-abc12"), { ok: true, copied: ["options.txt"] });
  assert.equal(fs.readFileSync(path.join(getInstanceDir("pvp-abc12"), "options.txt"), "utf8"), "fov:0.5");
});

test("an instance id can't point outside the launcher's folders", async () => {
  const result = await handlers["launcher:instance-copy-options"]({}, "../../secret", "pvp-abc12");
  assert.equal(result.ok, false);
});

test("import says when the official launcher has nothing", async () => {
  electron.dialog.showMessageBox = async () => assert.fail("nothing to ask");
  const result = await handlers["launcher:import-game"]({}, "default", "Default");
  assert.equal(result.ok, false);
  assert.match(result.message, /No worlds or settings/);
});

test("import asks first, and blocks a second copy, a launch and a delete until it is done", async () => {
  write(getOfficialGameDir(), "saves/Home/level.dat", "world");
  let answer;
  let question;
  electron.dialog.showMessageBox = (_window, options) => {
    question = options;
    return new Promise((resolve) => (answer = (response) => resolve({ response })));
  };
  const importing = handlers["launcher:import-game"]({}, "pvp-abc12", "PvP");
  assert.match(question.message, /1 world,.* into "PvP"/);
  for (const [name, ...args] of [["import-game", "default"], ["instance-delete", "pvp-abc12"], ["start", {}]]) {
    assert.match((await handlers[`launcher:${name}`]({}, ...args)).message, /finish copying/, name);
  }
  answer(0);
  assert.deepEqual(await importing, { ok: true, message: "Imported 1 world." });
  assert.ok(fs.existsSync(path.join(getInstanceDir("pvp-abc12"), "saves", "Home", "level.dat")));

  const again = handlers["launcher:import-game"]({}, "pvp-abc12", "PvP");
  answer(0);
  assert.match((await again).message, /already has everything/);
});

test("cancelling the import copies nothing", async () => {
  electron.dialog.showMessageBox = async () => ({ response: 1 });
  assert.equal((await handlers["launcher:import-game"]({}, "other-abc12", "Other")).cancelled, true);
  assert.ok(!fs.existsSync(getInstanceDir("other-abc12")));
});

test("worlds are backed up inside their instance", async () => {
  assert.match((await handlers["launcher:backup-worlds"]({}, "empty-abc12")).message, /no worlds yet/);
  write(getInstanceDir("survival"), "saves/Base/level.dat", "world");
  assert.deepEqual(await handlers["launcher:backup-worlds"]({}, "survival"), {
    ok: true,
    message: "Backed up 1 world to \"backups\" in the instance's folder."
  });
  assert.equal(fs.readdirSync(path.join(getInstanceDir("survival"), "backups")).length, 1);
});
