// Reads the saved instances. Apart from the page, so tests can load it without a window.
const CONTENT_TYPES = ["mod", "resourcepack", "shader"];

function normalizeInstance(raw, defaults) {
  const extraMods = Array.isArray(raw.extraMods) ? raw.extraMods : [];
  return {
    id: String(raw.id),
    name: String(raw.name || "Instance").slice(0, 32),
    version: String(raw.version || defaults.version),
    launchProfile: raw.launchProfile === "full" ? "full" : "competitive",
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

// The added mods and packs that go into the next launch.
const enabledMods = (instance) => instance.extraMods.filter((mod) => mod.enabled);

if (typeof module !== "undefined") module.exports = { normalizeInstance, enabledMods };
