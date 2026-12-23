const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { loadMain } = require("./helpers/main");

const { electron, handlers } = loadMain();
const { getInstanceDir } = require("../src/launcher");

let answers = []; // the button pressed in each question, in order
let questions = [];
let trashed = [];
let trashError = null;
electron.dialog.showMessageBox = async (_window, options) => {
  questions.push(options);
  return { response: answers.shift() };
};
electron.shell.trashItem = async (dir) => {
  if (trashError) throw trashError;
  trashed.push(dir);
  fs.rmSync(dir, { recursive: true });
};

// Presses the buttons named in `presses` and returns the handler's answer.
async function deleteInstance(id, presses) {
  answers = presses;
  questions = [];
  trashed = [];
  return handlers["launcher:instance-delete"]({}, id, "PvP");
}

function makeInstance(id) {
  const dir = getInstanceDir(id);
  fs.mkdirSync(path.join(dir, "saves", "World"), { recursive: true });
  fs.writeFileSync(path.join(dir, "saves", "World", "level.dat"), "world");
  return dir;
}

test("a deleted instance goes to the Recycle Bin", async () => {
  const dir = makeInstance("pvp");
  assert.deepEqual(await deleteInstance("pvp", [0]), { ok: true });
  assert.deepEqual(trashed, [dir]);
  assert.equal(questions.length, 1);
  assert.match(questions[0].detail, /Recycle Bin/);
  assert.doesNotMatch(questions[0].detail, /can't be undone/);
});

test("cancelling keeps the instance", async () => {
  const dir = makeInstance("pvp");
  assert.equal((await deleteInstance("pvp", [1])).cancelled, true);
  assert.deepEqual(trashed, []);
  assert.ok(fs.existsSync(dir));
});

test("when the Recycle Bin can't take it, only a second yes deletes for good", async () => {
  const dir = makeInstance("pvp");
  trashError = new Error("Failed to move item to trash");
  assert.equal((await deleteInstance("pvp", [0, 1])).cancelled, true);
  assert.ok(fs.existsSync(path.join(dir, "saves", "World", "level.dat")));
  assert.match(questions[1].detail, /can't be undone/);
  assert.equal(questions[1].defaultId, questions[1].cancelId, "Enter keeps the instance");

  assert.deepEqual(await deleteInstance("pvp", [0, 0]), { ok: true });
  assert.ok(!fs.existsSync(dir));
  trashError = null;
});

test("an instance that was never played has no folder to move", async () => {
  assert.deepEqual(await deleteInstance("never-played", [0]), { ok: true });
  assert.deepEqual(trashed, []);
});
