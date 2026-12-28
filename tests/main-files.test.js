const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { loadMain } = require("./helpers/main");

const { handlers } = loadMain();
const { getInstanceDir } = require("../src/launcher");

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
