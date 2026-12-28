const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const renderer = path.join(__dirname, "..", "src", "renderer");

// The slider cuts a saved value to its own max before the PC's memory is known.
test("the memory slider starts with room for the most the launcher allows", () => {
  const html = fs.readFileSync(path.join(renderer, "index.html"), "utf8");
  const code = fs.readFileSync(path.join(renderer, "renderer.js"), "utf8");
  const sliderMax = Number(/id="maxMemoryMb"[^>]* max="(\d+)"/.exec(html)[1]);
  const launcherMax = Number(/Math\.max\(2048, Math\.min\((\d+)/.exec(code)[1]);
  assert.equal(sliderMax, launcherMax);
});
