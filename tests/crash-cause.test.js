const test = require("node:test");
const assert = require("node:assert/strict");
const { describeCrash, findCrashCause } = require("../src/crash-cause");

const TABLE = [
  "\tFabric Mods: ",
  "\t\tfabric-api: Fabric API 0.92.2+1.20.1",
  "\t\t\tfabric-lifecycle-events-v1: Fabric Lifecycle Events (v1) 2.2.22",
  "\t\tiris: Iris 1.7.2+mc1.20.1",
  "\t\t\tglsl-transformer: glsl-transformer 2.0.1",
  "\t\tphysicsmod: Physics Mod 3.0.14",
  "\t\tsodium: Sodium 0.5.11",
  "\t\tcom_example: Example 1.0",
  "\tLaunched Version: fabric-loader"
].join("\n");

const report = (trace, table = TABLE) =>
  `---- Minecraft Crash Report ----\nDescription: Unexpected error\n\n${trace}\n\nA detailed walkthrough of the error, its code path and all known details is as follows:\n\n-- System Details --\n${table}`;
const cause = (trace, table) => findCrashCause(report(trace, table))?.mod?.id;

test("the mod whose own code failed is named", () => {
  assert.equal(
    cause("java.lang.NullPointerException: x\n\tat java.base/java.util.List.get(List.java:1)\n\tat knot//net.coderbot.iris.gl.GlResource.assertValid(GlResource.java:21)\n\tat knot//net.minecraft.class_310.method_1523(class_310.java:1354)"),
    "iris"
  );
});

test("the mod that added failing code to a game class is named, not the library under it", () => {
  assert.equal(
    cause("java.lang.NoClassDefFoundError: x\n\tat knot//net.minecraft.class_1.handler$daa000$fabric-lifecycle-events-v1$tick(class_1.java:3)\n\tat net.minecraft.class_761.handler$bao000$physicsmod$renderMain(class_761.java:9453)"),
    "physicsmod"
  );
});

test("the loader's own words win over the trace, and so does the root cause", () => {
  const frames = "\n\tat knot//net.caffeinemc.mods.sodium.client.Renderer.draw(Renderer.java:9)";
  assert.equal(cause(`java.lang.RuntimeException: Mixin transformation failed${frames}\nCaused by: MixinApplyError: Mixin [mixins.iris.json:MixinCloud from mod iris] from phase [DEFAULT]`), "iris");
  assert.equal(cause(`java.lang.RuntimeException: Could not execute entrypoint stage 'client' due to errors, provided by 'physicsmod'!${frames}`), "physicsmod");
  assert.equal(cause(`java.lang.RuntimeException: x${frames}\nCaused by: java.lang.Error: y\n\tat knot//net.coderbot.iris.Iris.load(Iris.java:1)`), "iris");
});

test("a part packed inside a mod is reported under the mod the player knows", () => {
  assert.equal(cause("java.lang.Error: x\n\tat knot//io.example.glsl_transformer.Parser.run(Parser.java:4)"), "iris");
});

test("no mod is blamed when the report does not point to one", () => {
  const vanilla = "\n\tat knot//net.minecraft.class_310.method_1523(class_310.java:1354)";
  assert.equal(findCrashCause(report(`java.lang.NullPointerException: x${vanilla}`)), null);
  assert.equal(cause(`java.lang.Error: x${"\n\tat knot//com.example.Tool.run(Tool.java:1)"}`), undefined, "package words are not mods");
  assert.equal(cause(`java.lang.Error: x${vanilla.repeat(25)}\n\tat knot//net.coderbot.iris.Iris.tick(Iris.java:1)`), undefined, "the game's main loop");
  assert.equal(cause(`java.lang.Throwable: Manually triggered debug crash\n\tat knot//net.coderbot.iris.Iris.tick(Iris.java:1)`), undefined);
  assert.equal(cause("java.lang.Error: x\n\tat knot//net.coderbot.iris.Iris.tick(Iris.java:1)", ""), undefined, "a mod that was not loaded");
  for (const text of ["", "Fabric Mods:", "\0\0", "at at at ("]) assert.equal(findCrashCause(text), null);
});

test("the message tells the player what to do next", () => {
  const iris = report("java.lang.Error: x\n\tat knot//net.coderbot.iris.Iris.tick(Iris.java:1)");
  assert.equal(describeCrash(iris), "Minecraft crashed. The crash report points to Iris.");
  assert.equal(describeCrash(iris, [{ slug: "iris", name: "Iris Shaders" }]), "Minecraft crashed. The crash report points to Iris. Try turning it off in Mods.");
  assert.equal(describeCrash(iris, [null, { slug: "sodium" }]), "Minecraft crashed. The crash report points to Iris.");
  assert.match(describeCrash(report("java.lang.OutOfMemoryError: Java heap space")), /ran out of memory.*Settings/);
  assert.match(describeCrash(""), /Open the crash report to see why/);
});
