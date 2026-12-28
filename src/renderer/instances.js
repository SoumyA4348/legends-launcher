// Reads the saved instances. Kept apart from the page, so tests can load it without a window.
const CONTENT_TYPES = ["mod", "resourcepack", "shader"];

function normalizeInstance(raw, defaults) {
  const extraMods = Array.isArray(raw.extraMods) ? raw.extraMods : [];
  return {
    id: String(raw.id),
    name: String(raw.name || "Instance").slice(0, 32),
    version: String(raw.version || defaults.version),
    launchProfile: raw.launchProfile === "full" ? "full" : "competitive",
    serverHost: String(raw.serverHost ?? defaults.serverHost ?? ""),
    serverPort: String(raw.serverPort || defaults.serverPort || 25565),
    maxMemoryMb: Number(raw.maxMemoryMb) || Number(defaults.maxMemoryMb) || 4096,
    installFpsHud: typeof raw.installFpsHud === "boolean" ? raw.installFpsHud : true,
    playtimeMs: Number.isFinite(raw.playtimeMs) && raw.playtimeMs > 0 ? raw.playtimeMs : 0,
    lastPlayed: Number.isFinite(raw.lastPlayed) ? raw.lastPlayed : 0,
    extraMods: extraMods
      .filter((mod) => mod && typeof mod.slug === "string")
      .map((mod) => ({
        slug: mod.slug,
        name: String(mod.name || mod.slug),
        type: CONTENT_TYPES.includes(mod.type) ? mod.type : "mod",
        iconUrl: String(mod.iconUrl || "").startsWith("https://cdn.modrinth.com/") ? mod.iconUrl : "",
        enabled: mod.enabled !== false
      })),
    // What the last launch left out, and the version and profile it was launched with.
    skipped: {
      version: raw.skipped?.version,
      launchProfile: raw.skipped?.launchProfile,
      items: (Array.isArray(raw.skipped?.items) ? raw.skipped.items : []).filter((item) => item && typeof item.slug === "string")
    }
  };
}

// `defaults` fills what an instance has no value for. Server and memory were one setting for all
// instances at first: every instance takes over that value.
function readInstances(saved, defaults) {
  const { serverHost, serverPort, maxMemoryMb } = saved;
  const raw = Array.isArray(saved.instances) ? saved.instances.filter((i) => i && typeof i.id === "string") : [];
  // Settings saved before instances existed kept version/profile at the top level:
  // they become the "Default" instance.
  if (!raw.some((instance) => instance.id === "default")) {
    raw.unshift({ ...saved, id: "default", name: "Default" });
  }
  return raw.map((instance) => normalizeInstance(instance, { ...defaults, serverHost, serverPort, maxMemoryMb }));
}

// The added mods and packs that go into the next launch.
const enabledMods = (instance) => instance.extraMods.filter((mod) => mod.enabled);

if (typeof module !== "undefined") module.exports = { normalizeInstance, readInstances, enabledMods };
