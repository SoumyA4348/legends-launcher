const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeInstance, enabledMods } = require("../src/renderer/instances");

const defaults = { version: "26.4.1" };

test("mods saved before they could be turned off stay on", () => {
  const instance = normalizeInstance({ id: "default", extraMods: [{ slug: "zoomify" }, { slug: "iris", enabled: true }] }, defaults);
  assert.deepEqual(enabledMods(instance).map((mod) => mod.slug), ["zoomify", "iris"]);
});

test("a mod that is off stays in the list but out of the launch, also after a restart", () => {
  const saved = JSON.parse(JSON.stringify(normalizeInstance({ id: "default", extraMods: [{ slug: "zoomify", enabled: false }, { slug: "iris" }] }, defaults)));
  const instance = normalizeInstance(saved, defaults);
  assert.deepEqual(instance.extraMods.map((mod) => mod.slug), ["zoomify", "iris"]);
  assert.deepEqual(enabledMods(instance).map((mod) => mod.slug), ["iris"]);
});
