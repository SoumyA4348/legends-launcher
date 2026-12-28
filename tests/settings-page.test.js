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

// The page, the scene's edges and the window buttons sit side by side: one shade off shows a seam.
test("both themes use the same paper colour in the page, the scene and the window", () => {
  const read = (...file) => fs.readFileSync(path.join(...file), "utf8");
  const papers = [...read(renderer, "styles.css").matchAll(/--paper: (#\w{6})/g)].map((match) => match[1]);
  const scene = /PAPER = { day: "(#\w{6})", night: "(#\w{6})" }/.exec(read(renderer, "scene.js")).slice(1);
  const windowColors = [...read(renderer, "..", "..", "main.js").matchAll(/{ color: "(#\w{6})", symbolColor/g)].map((match) => match[1]);
  assert.equal(papers.length, 2);
  assert.deepEqual(scene, papers);
  assert.deepEqual(windowColors, papers);
});
