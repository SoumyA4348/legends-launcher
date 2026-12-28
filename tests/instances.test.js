const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeInstance, readInstances, enabledMods } = require("../src/renderer/instances");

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

test("one server and memory for all instances becomes each instance's own", () => {
  const saved = { serverHost: "play.example.net", serverPort: "25570", maxMemoryMb: "8192", instances: [{ id: "default" }, { id: "pvp" }] };
  for (const instance of readInstances(saved, defaults)) {
    assert.deepEqual([instance.serverHost, instance.serverPort, instance.maxMemoryMb], ["play.example.net", "25570", 8192]);
  }
});

test("an instance's own server and memory win, and an empty server stays empty", () => {
  const instances = [{ id: "default", serverHost: "", serverPort: "25565", maxMemoryMb: 2048 }, { id: "pvp", serverHost: "pvp.example.net", maxMemoryMb: 6144 }];
  const [first, second] = readInstances({ serverHost: "old.example.net", maxMemoryMb: "8192", instances }, defaults);
  assert.deepEqual([first.serverHost, first.maxMemoryMb], ["", 2048]);
  assert.deepEqual([second.serverHost, second.serverPort, second.maxMemoryMb], ["pvp.example.net", "25565", 6144]);
});

test("settings from before instances existed become the default instance", () => {
  const [instance, ...rest] = readInstances({ version: "1.20.1", launchProfile: "full", serverHost: "a.example.net" }, defaults);
  assert.deepEqual([instance.id, instance.name, instance.version, instance.launchProfile, instance.serverHost], ["default", "Default", "1.20.1", "full", "a.example.net"]);
  assert.equal(rest.length, 0);
});

test("a first start gets the default instance", () => {
  const [instance] = readInstances({}, defaults);
  assert.deepEqual([instance.id, instance.version, instance.serverHost, instance.serverPort, instance.maxMemoryMb], ["default", "26.4.1", "", "25565", 4096]);
});
