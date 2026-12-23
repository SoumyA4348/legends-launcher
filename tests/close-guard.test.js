const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("events");
const { guardClose } = require("../src/close-guard");

const settle = () => new Promise((resolve) => setImmediate(resolve));

// A window that closes unless a "close" listener prevents it, like Electron's.
function fakeWindow({ running, ask }) {
  const window = new EventEmitter();
  window.closed = false;
  window.questions = 0;
  window.close = () => {
    let prevented = false;
    window.emit("close", { preventDefault: () => (prevented = true) });
    if (!prevented) window.closed = true;
  };
  guardClose(window, {
    isGameRunning: () => running,
    ask: () => {
      window.questions += 1;
      return ask();
    }
  });
  return window;
}

test("with no game running the launcher closes without a question", () => {
  const window = fakeWindow({ running: false, ask: async () => false });
  window.close();
  assert.equal(window.closed, true);
  assert.equal(window.questions, 0);
});

test("Keep playing keeps the launcher open, and the next close asks again", async () => {
  const window = fakeWindow({ running: true, ask: async () => false });
  for (const asked of [1, 2]) {
    window.close();
    await settle();
    assert.equal(window.closed, false);
    assert.equal(window.questions, asked);
  }
});

test("Close both closes the launcher", async () => {
  const window = fakeWindow({ running: true, ask: async () => true });
  window.close();
  assert.equal(window.closed, false, "not before the player answers");
  await settle();
  assert.equal(window.closed, true);
  assert.equal(window.questions, 1);
});

test("closing again while the question is up doesn't stack a second one", async () => {
  let answer;
  const window = fakeWindow({ running: true, ask: () => new Promise((resolve) => (answer = resolve)) });
  window.close();
  window.close();
  window.close();
  assert.equal(window.questions, 1);
  assert.equal(window.closed, false);
  answer(true);
  await settle();
  assert.equal(window.closed, true);
});

test("a question that can't be shown never traps the player", async () => {
  const window = fakeWindow({ running: true, ask: async () => { throw new Error("no dialog"); } });
  window.close();
  await settle();
  assert.equal(window.closed, true);
});
