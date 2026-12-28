const api = window.launcherApi;
const $ = (id) => document.getElementById(id);

// ---------- Elements ----------
const playBtn = $("playBtn");
const playLabel = $("playLabel");
const playSub = $("playSub");
const statusEl = $("status");
const progressEl = $("progress");
const progressFill = $("progressFill");
const progressLabel = $("progressLabel");
const progressValue = $("progressValue");
const scene = window.NightScene;

const versionInput = $("version");
const versionList = $("versionList");
const versionHint = $("versionHint");
const profileInputs = [...document.querySelectorAll('input[name="profile"]')];
const profileHint = $("profileHint");
const serverHostInput = $("serverHost");
const serverPortInput = $("serverPort");
const serverHint = $("serverHint");
const memoryInput = $("maxMemoryMb");
const memoryValue = $("memoryValue");
const memoryHint = $("memoryHint");
const fpsHudInput = $("installFpsHud");
const gameWidthInput = $("gameWidth");
const gameHeightInput = $("gameHeight");
const gameFullscreenInput = $("gameFullscreen");
const behaviorInputs = [...document.querySelectorAll('input[name="launcherBehavior"]')];
const crashBtn = $("crashBtn");
const instanceSelect = $("instanceSelect");
const homeInstanceSelect = $("homeInstanceSelect");
const newInstanceRow = $("newInstanceRow");
const newInstanceName = $("newInstanceName");

const myModsEl = $("myMods");
const modResultsEl = $("modResults");
const modSearchInput = $("modSearch");
const modSearchHint = $("modSearchHint");

const logsEl = $("logs");
const logFilter = $("logFilter");
const hideDebug = $("hideDebug");
const autoScroll = $("autoScroll");

// ---------- State ----------
let currentAuth = null;
let authChecked = false;
let phase = "idle"; // idle | preparing | running | error
let isAuthenticating = false;
let knownVersions = null;
let activeView = "home";
let instances = [];
let selectedInstanceId = "default";
// Playtime is credited to the instance that was launched, even if the player switches away.
let runningInstanceId = null;
let runningSince = 0;

const STAGES = ["java", "loader", "mods", "game", "launching"];
const STAGE_WEIGHTS = { java: 15, loader: 5, mods: 15, game: 60, launching: 5 };
let overallProgress = 0;

// What each Mods-page tab adds. Resource packs work on every version; shaders need Fabric.
const CONTENT_INFO = {
  mod: { plural: "mods", title: "mods", empty: "Nothing added yet. Find a mod on the right and press Add.", search: "Fabric mods" },
  resourcepack: { plural: "resource packs", title: "resource packs", empty: "No resource packs yet. They turn on automatically after install.", search: "Resource packs" },
  shader: { plural: "shaders", title: "shaders", empty: "No shaders yet. Iris is installed for you when you add one.", search: "Shaders" }
};

const PROFILE_INFO = {
  competitive: { label: "Competitive", hint: "Performance mods only: Sodium, Lithium, FerriteCore, Entity Culling, ImmediatelyFast." },
  full: { label: "Full", hint: "Performance mods plus utilities: Mod Menu, Zoomify, Sodium Extra, Reese's Sodium Options." }
};

// ---------- Utilities ----------
let toastTimer = null;
function toast(message, isError = false) {
  const el = $("toast");
  el.textContent = message;
  el.classList.toggle("error", isError);
  el.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("visible"), 3500);
}

function setStatus(message, tone = "") {
  statusEl.textContent = message;
  statusEl.className = `status-line ${tone}`;
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function formatMemory(mb) {
  return `${(mb / 1024).toFixed(1)} GB`;
}

function debounce(fn, ms) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

function avatarUrl(profile, size) {
  return `https://mc-heads.net/avatar/${encodeURIComponent(profile.uuid || profile.name)}/${size}`;
}

// ---------- Navigation ----------
function showView(name, focusId) {
  activeView = name;
  document.querySelectorAll(".view").forEach((view) => view.classList.toggle("active", view.id === `view-${name}`));
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    if (btn.dataset.view === name) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });
  $("stage").classList.toggle("dimmed", name !== "home");
  updateSceneActivity();
  if (name === "console") renderLogs();
  if (name === "mods") searchModsIfStale();
  if (focusId) $(focusId)?.focus();
}

// The scene only animates on the Play page, and never while Minecraft is running.
function updateSceneActivity() {
  scene.setActive(activeView === "home" && phase !== "running");
}

document.querySelectorAll(".nav-btn").forEach((btn) => btn.addEventListener("click", () => showView(btn.dataset.view)));

// ---------- Settings ----------
const SETTINGS_KEY = "legends_launcher_settings";
const LAUNCHED_KEY = "legends_launcher_launched_versions";
// No saved settings yet: the version and memory start from what suits this PC.
let firstRun = false;

function getProfile() {
  return profileInputs.find((input) => input.checked)?.value || "competitive";
}

function getLauncherBehavior() {
  return behaviorInputs.find((input) => input.checked)?.value || "keep";
}

function isLegacyVersion(version) {
  const match = /^1\.(\d+)/.exec(version);
  return Boolean(match) && Number(match[1]) <= 13;
}

function skippedItems(instance) {
  const { version, launchProfile, items } = instance.skipped;
  return version === instance.version && launchProfile === instance.launchProfile ? items : [];
}

// A mod that clashes with another one comes with its own reason.
const skippedReason = (instance, item) => item.reason || `no ${instance.version} build`;

function skippedNote(instance, type) {
  const items = skippedItems(instance).filter((item) => !type || item.type === type);
  const notes = [...Map.groupBy(items, (item) => skippedReason(instance, item))].map(([reason, group]) => {
    const names = group.slice(0, 3).map((item) => item.name).join(", ");
    const more = group.length > 3 ? ` and ${group.length - 3} more` : "";
    return `Left out (${reason}): ${names}${more}.`;
  });
  return notes.join(" ");
}

function currentInstance() {
  return instances.find((instance) => instance.id === selectedInstanceId) || instances[0];
}

// ---------- Theme ----------
const THEMES = ["light", "dark", "system"];
const themeInputs = [...document.querySelectorAll('input[name="theme"]')];
const systemDark = matchMedia("(prefers-color-scheme: dark)");

const getTheme = () => themeInputs.find((input) => input.checked)?.value || "light";

function applyTheme() {
  const dark = getTheme() === "dark" || (getTheme() === "system" && systemDark.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  scene.setNight(dark);
  api.setTheme(dark); // the window buttons are drawn by Windows, outside the page
}

systemDark.addEventListener("change", applyTheme);
themeInputs.forEach((input) =>
  input.addEventListener("change", () => {
    applyTheme();
    saveSettings();
  })
);

function loadSettings() {
  let saved = {};
  try {
    const stored = localStorage.getItem(SETTINGS_KEY);
    firstRun = stored === null;
    saved = JSON.parse(stored || "{}");
  } catch (_error) {
    // corrupted storage: keep defaults
  }
  if (saved.gameWidth) gameWidthInput.value = saved.gameWidth;
  if (saved.gameHeight) gameHeightInput.value = saved.gameHeight;
  gameFullscreenInput.checked = saved.gameFullscreen === true;
  behaviorInputs.forEach((input) => (input.checked = input.value === (saved.launcherBehavior === "minimize" ? "minimize" : "keep")));

  themeInputs.forEach((input) => (input.checked = input.value === (THEMES.includes(saved.theme) ? saved.theme : "light")));
  applyTheme();

  instances = readInstances(saved, { version: versionInput.defaultValue });
  selectedInstanceId = instances.some((i) => i.id === saved.selectedInstance) ? saved.selectedInstance : "default";
  applyInstance();
}

// Copies the selected instance into the form.
function applyInstance() {
  const instance = currentInstance();
  versionInput.value = instance.version;
  profileInputs.forEach((input) => (input.checked = input.value === instance.launchProfile));
  fpsHudInput.checked = instance.installFpsHud;
  serverHostInput.value = instance.serverHost;
  serverPortInput.value = instance.serverPort;
  memoryInput.value = instance.maxMemoryMb;
  for (const select of [instanceSelect, homeInstanceSelect]) {
    select.replaceChildren(...instances.map((i) => new Option(i.name, i.id, false, i.id === selectedInstanceId)));
  }
  $("deleteInstanceBtn").disabled = instance.id === "default";
  // With a single instance there is nothing to pick on the Play page.
  homeInstanceSelect.hidden = instances.length < 2;
  scene.setSeed(instance.id);
  renderMyMods();
  renderModResults();
  refreshServerStatus();
}

const flashSaved = debounce(() => {
  const flag = $("savedFlag");
  flag.classList.add("visible");
  setTimeout(() => flag.classList.remove("visible"), 1200);
}, 250);

function saveSettings() {
  const instance = currentInstance();
  instance.version = versionInput.value.trim();
  instance.launchProfile = getProfile();
  instance.installFpsHud = fpsHudInput.checked;
  instance.serverHost = serverHostInput.value.trim();
  instance.serverPort = serverPortInput.value;
  instance.maxMemoryMb = Number(memoryInput.value);
  const settings = {
    gameWidth: gameWidthInput.value,
    gameHeight: gameHeightInput.value,
    gameFullscreen: gameFullscreenInput.checked,
    launcherBehavior: getLauncherBehavior(),
    theme: getTheme(),
    selectedInstance: selectedInstanceId,
    instances
  };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch (_error) {
    // storage unavailable: settings still apply for this session
  }
  flashSaved();
}

function getLaunchedVersions() {
  try {
    return new Set(JSON.parse(localStorage.getItem(LAUNCHED_KEY) || "[]"));
  } catch (_error) {
    return new Set();
  }
}

function markVersionLaunched(version) {
  const versions = getLaunchedVersions();
  versions.add(version);
  try {
    localStorage.setItem(LAUNCHED_KEY, JSON.stringify([...versions]));
  } catch (_error) {
    // ignore
  }
}

// Returns an error message per invalid field, or null when everything is valid.
function validateSettings() {
  const errors = {};
  const version = versionInput.value.trim();
  if (!version) errors.version = "Enter a Minecraft version.";
  else if (knownVersions && !knownVersions.has(version)) errors.version = `"${version}" is not a Minecraft release.`;

  const port = Number(serverPortInput.value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.serverPort = "Port must be 1–65535.";

  const host = serverHostInput.value.trim();
  if (/\s/.test(host)) errors.serverHost = "Server address can't contain spaces.";

  const width = gameWidthInput.value.trim();
  const height = gameHeightInput.value.trim();
  if (width || height) {
    const w = Number(width);
    const h = Number(height);
    if (!Number.isInteger(w) || w < 640 || w > 7680 || !Number.isInteger(h) || h < 480 || h > 4320) {
      errors.gameWindow = "Enter both: width 640–7680 and height 480–4320.";
    }
  }
  return Object.keys(errors).length ? errors : null;
}

function renderValidation() {
  const errors = validateSettings() || {};
  versionInput.classList.toggle("invalid", Boolean(errors.version));
  serverPortInput.classList.toggle("invalid", Boolean(errors.serverPort));
  serverHostInput.classList.toggle("invalid", Boolean(errors.serverHost));

  versionHint.textContent = errors.version || versionHintText();
  versionHint.classList.toggle("error", Boolean(errors.version));
  const serverError = errors.serverHost || errors.serverPort;
  serverHint.textContent = serverError || (serverHostInput.value.trim()
    ? "The game joins this server automatically after loading."
    : "No server set: the game opens to the main menu.");
  serverHint.classList.toggle("error", Boolean(serverError));
  gameWidthInput.classList.toggle("invalid", Boolean(errors.gameWindow));
  gameHeightInput.classList.toggle("invalid", Boolean(errors.gameWindow));
  $("gameWindowHint").textContent = errors.gameWindow || "Leave empty for Minecraft's default size.";
  $("gameWindowHint").classList.toggle("error", Boolean(errors.gameWindow));
  return errors;
}

function versionHintText() {
  const latest = versionList.dataset.latest;
  return latest ? `Latest release: ${latest}. Fabric mods apply to 1.14 and newer.` : "Fabric mods apply to 1.14 and newer.";
}

// One plain sentence says what Play will do.
function describeLaunch() {
  const instance = currentInstance();
  const version = versionInput.value.trim() || "?";
  const host = serverHostInput.value.trim();
  const added = enabledMods(instance);
  const ownMods = added.filter((mod) => mod.type === "mod").length;
  const ownPacks = added.length - ownMods;
  const mods = isLegacyVersion(version)
    ? "Without mods"
    : `With ${PROFILE_INFO[getProfile()].label} mods${ownMods ? ` and ${ownMods} of your own` : ""}`;
  const packsNote = ownPacks ? `, ${ownPacks} pack${ownPacks === 1 ? "" : "s"}` : "";
  const sentence = `${mods}${packsNote}, ${host ? `joining ${host}` : "opening to the main menu"}.`;
  return instance.playtimeMs >= 60000
    ? `${sentence} Played ${formatPlaytime(instance.playtimeMs)}, last on ${new Date(instance.lastPlayed).toLocaleDateString()}.`
    : sentence;
}

function formatPlaytime(ms) {
  const minutes = Math.floor(ms / 60000);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

function creditPlaytime() {
  if (!runningInstanceId) return;
  const instance = instances.find((i) => i.id === runningInstanceId);
  if (instance) {
    instance.playtimeMs += Date.now() - runningSince;
    instance.lastPlayed = Date.now();
    saveSettings();
    renderSummary();
  }
  runningInstanceId = null;
}

// The headline is what Play starts. The instance name only matters once there are several.
function renderSummary() {
  $("heroTitle").textContent = `Minecraft ${versionInput.value.trim() || "?"}`;
  $("heroLabel").textContent = `Instance: ${currentInstance().name}`;
  $("heroLabel").hidden = instances.length < 2;
  $("heroSub").textContent = describeLaunch();
  profileHint.textContent = PROFILE_INFO[getProfile()].hint;
  memoryValue.textContent = formatMemory(Number(memoryInput.value));
}

function onSettingsChanged() {
  saveSettings();
  renderValidation();
  renderSummary();
  renderPlayButton();
  renderMyMods();
  renderModResults();
}

// ---------- Instances ----------
for (const select of [instanceSelect, homeInstanceSelect]) {
  select.addEventListener("change", () => {
    saveSettings();
    selectedInstanceId = select.value;
    toggleNewInstanceRow(false);
    applyInstance();
    onSettingsChanged();
  });
}

// One name field serves both New and Rename.
let renamingInstance = null;

function toggleNewInstanceRow(show, instanceToRename = null) {
  renamingInstance = instanceToRename;
  newInstanceRow.hidden = !show;
  newInstanceName.value = renamingInstance?.name || "";
  newInstanceName.classList.remove("invalid");
  $("copyOptionsRow").hidden = !show || Boolean(renamingInstance);
  $("copyOptionsText").textContent = `Copy controls, options and server list from "${currentInstance().name}"`;
  $("createInstanceBtn").textContent = renamingInstance ? "Rename" : "Create";
  if (show) newInstanceName.select();
}

function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "instance";
}

async function submitInstanceName() {
  const name = newInstanceName.value.trim();
  if (!name) {
    newInstanceName.classList.add("invalid");
    return;
  }
  saveSettings();
  if (renamingInstance) {
    renamingInstance.name = name; // the folder keeps its name, so worlds stay where they are
    toggleNewInstanceRow(false);
    applyInstance();
    onSettingsChanged();
    return;
  }
  const base = currentInstance();
  // Random suffix keeps folder names unique even when two instances share a name.
  const id = `${slugify(name)}-${Math.random().toString(36).slice(2, 7)}`;
  // Same setup as the current one, without its mods and playtime.
  const { version, launchProfile, installFpsHud, serverHost, serverPort, maxMemoryMb } = base;
  instances.push(normalizeInstance({ id, name, version, launchProfile, installFpsHud, serverHost, serverPort, maxMemoryMb }, {}));
  selectedInstanceId = id;
  toggleNewInstanceRow(false);
  applyInstance();
  onSettingsChanged();
  const result = $("copyOptions").checked ? await api.copyOptions(base.id, id).catch(() => null) : { ok: true };
  if (result?.ok) toast(`Created instance "${name}".`);
  else toast(`Created instance "${name}", but its options could not be copied.`, true);
  api.track("instance_created", { instances: instances.length }).catch(() => {});
}

$("newInstanceBtn").addEventListener("click", () => toggleNewInstanceRow(true));
$("renameInstanceBtn").addEventListener("click", () => toggleNewInstanceRow(true, currentInstance()));
$("cancelInstanceBtn").addEventListener("click", () => toggleNewInstanceRow(false));
$("createInstanceBtn").addEventListener("click", submitInstanceName);
newInstanceName.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.isComposing) submitInstanceName();
  if (event.key === "Escape") toggleNewInstanceRow(false);
});

$("deleteInstanceBtn").addEventListener("click", async () => {
  const instance = currentInstance();
  if (instance.id === "default") return;
  const result = await api.deleteInstance(instance.id, instance.name).catch(() => null);
  if (result?.ok) {
    instances = instances.filter((i) => i.id !== instance.id);
    selectedInstanceId = "default";
    toggleNewInstanceRow(false);
    applyInstance();
    onSettingsChanged();
    toast(`Deleted "${instance.name}".`);
  } else if (!result?.cancelled) {
    toast(result?.message || "Could not delete the instance.", true);
  }
});

// Copying worlds can take a while: the button waits and says so.
async function runWorldCopy(button, copy) {
  const label = button.textContent;
  const instance = currentInstance();
  button.disabled = true;
  button.textContent = "Copying…";
  const result = await copy(instance.id, instance.name).catch(() => null);
  button.disabled = false;
  button.textContent = label;
  if (!result?.cancelled) toast(result?.message || "Could not copy your worlds.", !result?.ok);
}

$("importBtn").addEventListener("click", (event) => runWorldCopy(event.currentTarget, api.importGame));
$("backupBtn").addEventListener("click", (event) => runWorldCopy(event.currentTarget, api.backUpWorlds));

// ---------- Mods ----------
const MAX_EXTRA_MODS = 100;
const contentTypeInputs = [...document.querySelectorAll('input[name="contentType"]')];
let contentType = "mod";
let modHits = [];
let modSearchId = 0;
let profileSlugs = { competitive: [], full: [], fpsHud: [] };
let lastModSearchKey = null;

function makeButton(label, onClick, extraClass = "") {
  const button = document.createElement("button");
  button.className = `btn ${extraClass}`.trim();
  button.textContent = label;
  button.addEventListener("click", onClick);
  return button;
}

// Builds a mod list row with textContent only: Modrinth data is untrusted.
function modRow({ name, description, iconUrl, meta }, ...controls) {
  const row = document.createElement("li");
  row.className = "mod-row";
  const icon = document.createElement("img");
  icon.className = "mod-icon";
  icon.alt = "";
  if (iconUrl) icon.src = iconUrl;
  const info = document.createElement("div");
  info.className = "mod-info";
  const title = document.createElement("div");
  title.className = "mod-name";
  title.textContent = name;
  info.append(title);
  for (const [text, className] of [[description, "mod-desc"], [meta, "mod-meta"]]) {
    if (!text) continue;
    const line = document.createElement("div");
    line.className = className;
    line.textContent = text;
    info.append(line);
  }
  row.append(icon, info, ...controls);
  return row;
}

function formatCount(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  return String(n);
}

function onModsChanged() {
  saveSettings();
  renderSummary();
  renderMyMods();
  renderModResults();
}

function renderMyMods() {
  const instance = currentInstance();
  const info = CONTENT_INFO[contentType];
  $("myModsTitle").textContent = `Your ${info.title}`;
  $("findModsTitle").textContent = `Find ${info.title}`;
  $("myModsEmpty").textContent = info.empty;
  const skipped = new Map(skippedItems(instance).map((item) => [item.slug, `Left out: ${skippedReason(instance, item)}`]));
  const forgetSkipped = (mod) => {
    instance.skipped.items = instance.skipped.items.filter((item) => item.slug !== mod.slug);
  };
  const rows = instance.extraMods.filter((mod) => mod.type === contentType).map((mod) => {
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.className = "switch";
    toggle.checked = mod.enabled;
    toggle.setAttribute("aria-label", `Use ${mod.name}`);
    toggle.addEventListener("change", () => {
      mod.enabled = toggle.checked;
      forgetSkipped(mod);
      onModsChanged();
      // The list was drawn again: keep the keyboard on the same switch.
      myModsEl.querySelector(`[data-slug="${CSS.escape(mod.slug)}"] .switch`)?.focus();
    });
    const remove = makeButton("Remove", () => {
      instance.extraMods = instance.extraMods.filter((m) => m.slug !== mod.slug);
      forgetSkipped(mod);
      onModsChanged();
    });
    const meta = mod.enabled ? skipped.get(mod.slug) || mod.slug : "Turned off";
    const row = modRow({ name: mod.name, iconUrl: mod.iconUrl, meta }, toggle, remove);
    row.dataset.slug = mod.slug;
    row.classList.toggle("off", !mod.enabled);
    return row;
  });
  myModsEl.replaceChildren(...rows);
  $("myModsEmpty").hidden = rows.length > 0;
  // Name the instance only once there are several to tell apart.
  const where = instances.length > 1 ? ` for the "${instance.name}" instance` : "";
  $("modsSub").textContent = contentType === "mod"
    ? `Extra Modrinth mods${where}. They install on top of the ${PROFILE_INFO[instance.launchProfile].label} profile on your next launch.`
    : `Modrinth ${info.plural}${where}. They install on your next launch${contentType === "shader" ? ", along with Iris" : ""}.`;
  const notice = $("modsNotice");
  if (contentType === "resourcepack" || !isLegacyVersion(instance.version)) {
    notice.textContent = skippedNote(instance, contentType);
  } else {
    notice.textContent = contentType === "shader"
      ? `Shaders need Fabric. Switch this instance to 1.16.5 or newer to use them.`
      : `Minecraft ${instance.version} has no Fabric mods. Switch this instance to 1.14 or newer to use them.`;
  }
  notice.hidden = !notice.textContent;
}

function renderModResults() {
  const instance = currentInstance();
  const added = new Set(instance.extraMods.map((mod) => mod.slug));
  const included = new Set(contentType === "mod" ? [
    ...profileSlugs[instance.launchProfile],
    ...(instance.installFpsHud ? profileSlugs.fpsHud : [])
  ] : []);
  modResultsEl.replaceChildren(
    ...modHits.map((hit) => {
      const isIncluded = included.has(hit.slug);
      const isAdded = isIncluded || added.has(hit.slug);
      const button = makeButton(isIncluded ? "In profile" : isAdded ? "Added" : "Add", () => {
        if (instance.extraMods.length >= MAX_EXTRA_MODS) {
          toast(`An instance can hold up to ${MAX_EXTRA_MODS} extra mods.`, true);
          return;
        }
        instance.extraMods.push({ slug: hit.slug, name: hit.name, iconUrl: hit.iconUrl, type: contentType });
        api.track("content_added", { type: contentType }).catch(() => {});
        onModsChanged();
        toast(`${hit.name} will install on your next launch.`);
      });
      button.disabled = isAdded;
      return modRow({ name: hit.name, description: hit.description, iconUrl: hit.iconUrl, meta: `${formatCount(hit.downloads)} downloads` }, button);
    })
  );
}

async function searchMods() {
  const query = modSearchInput.value.trim();
  const version = versionInput.value.trim();
  const requestId = ++modSearchId;
  const label = CONTENT_INFO[contentType].search;
  lastModSearchKey = `${query}|${version}|${contentType}`;
  modSearchHint.textContent = "Searching…";
  const result = await api.searchMods(query, version, contentType).catch(() => null);
  if (requestId !== modSearchId) return; // a newer search superseded this one
  modHits = result?.ok ? result.hits : [];
  if (!result?.ok) modSearchHint.textContent = result?.message || "Search failed.";
  else if (!modHits.length) modSearchHint.textContent = `No ${label.toLowerCase()} for ${version} match "${query}".`;
  else modSearchHint.textContent = query ? `${label} for Minecraft ${version}` : `Popular ${label.toLowerCase()} for Minecraft ${version}`;
  renderModResults();
}

function searchModsIfStale() {
  if (lastModSearchKey !== `${modSearchInput.value.trim()}|${versionInput.value.trim()}|${contentType}`) searchMods();
}

contentTypeInputs.forEach((input) =>
  input.addEventListener("change", () => {
    contentType = input.value;
    modSearchInput.placeholder = `Search Modrinth ${CONTENT_INFO[contentType].plural}`;
    modHits = [];
    renderMyMods();
    renderModResults();
    searchModsIfStale();
  })
);

modSearchInput.addEventListener("input", debounce(searchMods, 400));

[versionInput, serverHostInput, serverPortInput, memoryInput, gameWidthInput, gameHeightInput].forEach((el) => el.addEventListener("input", onSettingsChanged));
[fpsHudInput, gameFullscreenInput, ...profileInputs, ...behaviorInputs].forEach((el) => el.addEventListener("change", onSettingsChanged));
const refreshServerSoon = debounce(() => refreshServerStatus(), 600);
serverHostInput.addEventListener("input", refreshServerSoon);
serverPortInput.addEventListener("input", refreshServerSoon);

const VERSIONS_KEY = "legends_launcher_versions";

// Shows the last known version list immediately (and offline), then refreshes it.
async function loadVersions() {
  try {
    const cached = JSON.parse(localStorage.getItem(VERSIONS_KEY) || "null");
    if (cached?.ok) applyVersions(cached);
  } catch (_error) {
    // no cache yet
  }
  const result = await api.getVersions().catch(() => null);
  if (!result?.ok) return;
  try {
    localStorage.setItem(VERSIONS_KEY, JSON.stringify(result));
  } catch (_error) {
    // storage unavailable
  }
  applyVersions(result);
}

function applyVersions(result) {
  knownVersions = new Set(result.releases);
  versionList.dataset.latest = result.latest || "";
  const fragment = document.createDocumentFragment();
  for (const id of result.releases) {
    const option = document.createElement("option");
    option.value = id;
    fragment.appendChild(option);
  }
  versionList.replaceChildren(fragment);
  // Not saved here: until the player changes a setting or presses Play, every start picks the newest.
  if (firstRun && result.latest && versionInput.value === versionInput.defaultValue) {
    versionInput.defaultValue = versionInput.value = result.latest;
    currentInstance().version = result.latest;
    renderSummary();
  }
  renderValidation();
}

async function loadSystemInfo() {
  const info = await api.getSystemInfo().catch(() => null);
  if (!info) return;
  systemInfo = info;
  $("appVersion").textContent = `v${info.appVersion}`;
  profileSlugs = info.profileSlugs || profileSlugs;
  renderModResults();

  // Leave at least 2 GB for Windows; cap at 16 GB (more only adds GC pauses).
  const total = info.totalMemoryMb;
  const max = Math.max(2048, Math.min(16384, Math.floor((total - 2048) / 512) * 512));
  const recommended = total >= 16000 ? 6144 : total >= 8000 ? 4096 : 3072;
  memoryInput.max = String(max);
  if (firstRun && memoryInput.value === memoryInput.defaultValue) memoryInput.value = String(recommended);
  if (Number(memoryInput.value) > max) memoryInput.value = String(max);
  memoryHint.textContent = `This PC has ${formatMemory(total)}. Recommended: ${formatMemory(Math.min(recommended, max))}.`;
  renderSummary();
}

// ---------- Account ----------
function renderAccount() {
  const signedIn = Boolean(currentAuth);
  const sidebarAvatar = $("accountAvatar");
  const settingsAvatar = $("settingsAvatar");
  $("accountDot").classList.toggle("on", signedIn);
  // SVG elements have no .hidden property; toggle the attribute instead.
  $("accountIcon").toggleAttribute("hidden", signedIn);
  sidebarAvatar.hidden = !signedIn;
  settingsAvatar.hidden = !signedIn;
  $("settingsAvatarFallback").hidden = signedIn;

  if (signedIn) {
    sidebarAvatar.src = avatarUrl(currentAuth, 64);
    settingsAvatar.src = avatarUrl(currentAuth, 88);
    $("accountName").textContent = currentAuth.name;
    $("accountMeta").textContent = "Microsoft account · Minecraft: Java Edition";
    $("authBtnText").textContent = "Sign out";
    $("accountBtn").setAttribute("aria-label", `Signed in as ${currentAuth.name}`);
    $("accountLabel").textContent = currentAuth.name;
  } else {
    $("accountName").textContent = "Not signed in";
    $("accountMeta").textContent = "A Microsoft account that owns Minecraft is required.";
    $("authBtnText").textContent = "Sign in";
    $("accountBtn").setAttribute("aria-label", "Sign in with Microsoft");
    $("accountLabel").textContent = "Sign in";
  }
  $("addAccountBtn").hidden = !signedIn;
  renderAccountList();
  loadSkin();
}

// ---------- Skin ----------
// Applies the game's own skin clean-up so the preview matches what other players see: base
// layers are fully opaque, and an old 64x32 skin whose hat layer has no transparency at all
// gets that layer hidden (Minecraft's "Notch transparency hack").
function prepareSkinTexture(image) {
  const texture = document.createElement("canvas");
  texture.width = 64;
  texture.height = 64;
  const ctx = texture.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  const legacy = image.height === 32;
  try {
    const pixels = ctx.getImageData(0, 0, 64, 64);
    const alpha = pixels.data;
    const region = (x0, y0, x1, y1, apply) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) apply((y * 64 + x) * 4 + 3);
    };
    const opaque = (i) => (alpha[i] = 255);
    region(0, 0, 32, 16, opaque);
    if (legacy) {
      let seeThrough = false;
      region(32, 0, 64, 32, (i) => (seeThrough ||= alpha[i] < 128));
      if (!seeThrough) region(32, 0, 64, 32, (i) => (alpha[i] = 0));
    }
    region(0, 16, 64, 32, opaque);
    region(16, 48, 48, 64, opaque);
    ctx.putImageData(pixels, 0, 0);
  } catch (_error) {
    // pixels unreadable: draw the skin as it came
  }
  return { texture, legacy };
}

// Front view of the player's skin, drawn at the texture's own 16x32 size and scaled up crisp by
// CSS. Texture regions follow the standard skin layout; slim (Alex) arms are 3 pixels wide.
function drawSkin(canvas, { texture: image, legacy }, slim) {
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const arm = slim ? 3 : 4;
  const parts = [
    { dx: 4, dy: 0, w: 8, h: 8, base: [8, 8], overlay: [40, 8] }, // head + hat
    { dx: 4, dy: 8, w: 8, h: 12, base: [20, 20], overlay: [20, 36] }, // body + jacket
    { dx: 4 - arm, dy: 8, w: arm, h: 12, base: [44, 20], overlay: [44, 36] }, // right arm
    { dx: 12, dy: 8, w: arm, h: 12, base: [36, 52], overlay: [52, 52], mirrorOf: [44, 20] }, // left arm
    { dx: 4, dy: 20, w: 4, h: 12, base: [4, 20], overlay: [4, 36] }, // right leg
    { dx: 8, dy: 20, w: 4, h: 12, base: [20, 52], overlay: [4, 52], mirrorOf: [4, 20] } // left leg
  ];
  for (const part of parts) {
    if (legacy && part.mirrorOf) {
      // Old 64x32 skins have no left limbs: Minecraft mirrors the right ones.
      ctx.save();
      ctx.translate(part.dx + part.w, part.dy);
      ctx.scale(-1, 1);
      ctx.drawImage(image, part.mirrorOf[0], part.mirrorOf[1], part.w, part.h, 0, 0, part.w, part.h);
      ctx.restore();
      continue;
    }
    ctx.drawImage(image, part.base[0], part.base[1], part.w, part.h, part.dx, part.dy, part.w, part.h);
    // Old skins only have the hat layer (top half); the rest of the overlay doesn't exist.
    if (!legacy || part.overlay[1] < 32) {
      ctx.drawImage(image, part.overlay[0], part.overlay[1], part.w, part.h, part.dx, part.dy, part.w, part.h);
    }
  }
}

let skinRequestId = 0;
async function loadSkin() {
  const requestId = ++skinRequestId;
  const player = $("player");
  if (!currentAuth) {
    player.hidden = true;
    return;
  }
  const skin = await api.getSkin().catch(() => null);
  if (requestId !== skinRequestId || !skin?.url) return;
  const image = new Image();
  // Both skin hosts allow CORS, which lets prepareSkinTexture read the pixels.
  image.crossOrigin = "anonymous";
  image.onload = () => {
    if (requestId !== skinRequestId) return;
    drawSkin($("playerSkin"), prepareSkinTexture(image), skin.slim);
    $("playerName").textContent = currentAuth.name;
    player.hidden = false;
  };
  image.src = skin.url;
}

// Other saved accounts, one click to switch. Names come from Mojang: textContent only.
async function renderAccountList() {
  const list = await api.listAccounts().catch(() => []);
  const rows = list.filter((account) => !account.active).map((account) => {
    const row = document.createElement("li");
    row.className = "account-list-row";
    const avatar = document.createElement("img");
    avatar.alt = "";
    avatar.src = avatarUrl(account, 32);
    const name = document.createElement("span");
    name.className = "account-list-name";
    name.textContent = account.name;
    row.append(
      avatar,
      name,
      makeButton("Switch", () => switchAccount(account.uuid), "compact"),
      makeButton("Remove", () => removeAccount(account), "compact")
    );
    return row;
  });
  $("accountList").replaceChildren(...rows);
}

function applyAccountResult(result, successMessage) {
  if (!result?.ok) {
    toast(result?.message || "Something went wrong with that account.", true);
    return;
  }
  currentAuth = result.profile || null;
  if (successMessage) toast(successMessage);
  setStatus(currentAuth ? `Playing as ${currentAuth.name}.` : "Signed out. Sign in with Microsoft to play.", currentAuth ? "ok" : "");
  renderAccount();
  renderPlayButton();
}

async function switchAccount(uuid) {
  const result = await api.switchAccount(uuid).catch(() => null);
  applyAccountResult(result, result?.profile ? `Switched to ${result.profile.name}.` : "");
}

async function removeAccount(account) {
  const result = await api.removeAccount(account.uuid).catch(() => null);
  applyAccountResult(result, `Removed ${account.name}.`);
}

async function handleLogin() {
  if (isAuthenticating) return;
  isAuthenticating = true;
  renderPlayButton();
  setStatus("Complete sign-in in the Microsoft window…");
  pushLog("Opening Microsoft sign-in window...");
  try {
    const result = await api.login();
    if (result?.ok && result.profile) {
      currentAuth = result.profile;
      pushLog(`Signed in as ${result.profile.name}`);
      setStatus(`Signed in as ${result.profile.name}. You're ready to play.`, "ok");
    } else {
      const message = result?.message || "Sign-in was cancelled.";
      setStatus(message, "error");
      pushLog(`Auth: ${message}`);
    }
  } catch (error) {
    setStatus(error?.message || "Sign-in failed.", "error");
  } finally {
    isAuthenticating = false;
    renderAccount();
    renderPlayButton();
  }
}

async function handleLogout() {
  const signedOutName = currentAuth?.name;
  const result = await api.logout().catch(() => null);
  pushLog(`Signed out ${signedOutName || ""}.`.replace(" .", "."));
  applyAccountResult(result || { ok: true, profile: null }, "");
}

// The saved session is shown at once; if Microsoft refuses its refresh, that account is signed
// out and the next saved one (if any) takes over.
api.onSignedOut(({ message, profile }) => {
  currentAuth = profile || null;
  setStatus(message || "Session expired. Sign in again to play.", "error");
  renderAccount();
  renderPlayButton();
});

$("authBtn").addEventListener("click", () => (currentAuth ? handleLogout() : handleLogin()));
$("addAccountBtn").addEventListener("click", handleLogin);
$("accountBtn").addEventListener("click", () => (currentAuth ? showView("settings") : handleLogin()));

async function checkInitialAuth() {
  try {
    const res = await api.getAuth();
    if (res?.authenticated && res.profile) {
      currentAuth = res.profile;
      pushLog(`Active Microsoft session: ${res.profile.name}`);
    }
  } catch (_error) {
    // treat as signed out
  }
  authChecked = true;
  renderAccount();
  renderPlayButton();
  setStatus(currentAuth ? "Ready to play." : "Sign in with your Microsoft account to play.", currentAuth ? "ok" : "");
}

// ---------- Play button: single source of truth ----------
function renderPlayButton() {
  playBtn.classList.remove("secondary", "running", "busy");
  const version = versionInput.value.trim();
  playSub.textContent = "";

  if (!authChecked) {
    playBtn.disabled = true;
    playLabel.textContent = "Loading";
    return;
  }
  if (isAuthenticating) {
    playBtn.disabled = true;
    playLabel.textContent = "Signing in";
    return;
  }
  if (!currentAuth) {
    playBtn.disabled = false;
    playBtn.classList.add("secondary");
    playLabel.innerHTML =
      '<svg class="ms-logo" viewBox="0 0 23 23" aria-hidden="true"><path fill="#f25022" d="M0 0h11v11H0z"/><path fill="#7fba00" d="M12 0h11v11H12z"/><path fill="#00a4ef" d="M0 12h11v11H0z"/><path fill="#ffb900" d="M12 12h11v11H12z"/></svg>Sign in';
    playSub.textContent = "Microsoft account required";
    return;
  }
  if (phase === "preparing") {
    playBtn.disabled = true;
    playBtn.classList.add("busy");
    playLabel.textContent = `${Math.round(overallProgress)}%`;
    playSub.textContent = "Setting up…";
    return;
  }
  if (phase === "running") {
    playBtn.disabled = false;
    playBtn.classList.add("running");
    playLabel.textContent = "Stop";
    playSub.textContent = `Minecraft ${version} is running`;
    return;
  }

  const errors = validateSettings();
  playBtn.disabled = Boolean(errors);
  playLabel.textContent = phase === "error" ? "Retry" : "Play";
  playSub.textContent = errors
    ? "Fix settings to play"
    : getLaunchedVersions().has(version)
      ? `Minecraft ${version}`
      : `First launch sets up ${version}`;
}

// ---------- Progress ----------
function resetProgress() {
  overallProgress = 0;
  progressFill.style.width = "0%";
  progressFill.classList.remove("indeterminate");
  progressLabel.textContent = "Preparing…";
  progressValue.textContent = "";
  playBtn.style.setProperty("--pct", "0%");
}

function renderProgress({ stage, label, current, total, unit }) {
  const index = STAGES.indexOf(stage);
  if (index === -1) return;
  const fraction = total > 0 ? Math.min(current / total, 1) : 0;
  const before = STAGES.slice(0, index).reduce((sum, s) => sum + STAGE_WEIGHTS[s], 0);
  // Never move backwards: game files arrive in several groups that each restart at 0.
  overallProgress = Math.max(overallProgress, before + STAGE_WEIGHTS[stage] * fraction);

  if (total > 0) {
    progressValue.textContent = unit === "bytes"
      ? `${formatBytes(current)} / ${formatBytes(total)}`
      : `${current.toLocaleString()} / ${total.toLocaleString()}`;
  } else {
    progressValue.textContent = "";
  }
  progressFill.classList.toggle("indeterminate", total === 0 && stage !== "launching");
  progressFill.style.width = `${overallProgress}%`;
  playBtn.style.setProperty("--pct", `${overallProgress}%`);
  progressLabel.textContent = `Step ${index + 1} of ${STAGES.length}: ${label}`;
  renderPlayButton();
}

function setPhase(next, message, crashReport = false) {
  if (phase === "running" && next !== "running") creditPlaytime();
  if (next === "running" && phase !== "running") {
    runningInstanceId = selectedInstanceId;
    runningSince = Date.now();
  }
  phase = next;
  crashBtn.hidden = !(next === "error" && crashReport);
  const showProgress = next === "preparing";
  progressEl.classList.toggle("visible", showProgress);
  progressEl.setAttribute("aria-hidden", String(!showProgress));
  if (next === "preparing") resetProgress();
  if (next === "running") {
    markVersionLaunched(versionInput.value.trim());
    setStatus(`${message || "Minecraft is running. Have fun!"} ${skippedNote(currentInstance())}`.trim(), "ok");
  } else if (next === "error") {
    setStatus(message || "Launch failed. Open the console for details.", "error");
    toast(message || "Launch failed.", true);
  } else if (next === "idle" && message) {
    setStatus(message);
  }
  renderPlayButton();
  updateSceneActivity();
}

api.onProgress(renderProgress);
api.onPhase(({ phase: next, message, crashReport }) => {
  // "preparing" is set locally the moment Play is clicked.
  if (next !== "preparing") setPhase(next, message, crashReport);
});

// Mods and packs with no build that fits are left out of the launch: say which.
api.onSkipped(({ instanceId, ...skipped }) => {
  const instance = instances.find((i) => i.id === instanceId);
  if (!instance) return;
  instance.skipped = skipped;
  saveSettings();
  renderMyMods();
});

// Closing the launcher mid-game ends the session: count its playtime first.
window.addEventListener("pagehide", creditPlaytime);

crashBtn.addEventListener("click", async () => {
  const result = await api.openCrashReport().catch(() => null);
  if (!result?.ok) toast(result?.message || "Could not open the crash report.", true);
});

async function stopGame() {
  playBtn.disabled = true;
  setStatus("Stopping Minecraft…");
  const result = await api.stop().catch(() => null);
  if (!result?.ok) {
    toast(result?.message || "Could not stop Minecraft.", true);
    renderPlayButton();
  }
}

async function launch() {
  if (phase === "running") {
    await stopGame();
    return;
  }
  if (!currentAuth) {
    await handleLogin();
    return;
  }
  const errors = renderValidation();
  if (Object.keys(errors).length) {
    showView("settings");
    toast("Fix the highlighted settings first.", true);
    return;
  }

  saveSettings();
  setPhase("preparing");
  setStatus("Preparing your game…");

  const profile = getProfile();
  const config = {
    version: versionInput.value.trim(),
    launchProfile: profile,
    installParkourPack: profile === "full",
    installFpsHud: fpsHudInput.checked,
    serverHost: serverHostInput.value.trim(),
    serverPort: serverPortInput.value,
    maxMemoryMb: memoryInput.value,
    instanceId: selectedInstanceId,
    gameWindow: {
      width: gameWidthInput.value,
      height: gameHeightInput.value,
      fullscreen: gameFullscreenInput.checked
    },
    launcherBehavior: getLauncherBehavior(),
    extraMods: enabledMods(currentInstance()).map(({ slug, name, type }) => ({ slug, name, type }))
  };

  let result;
  try {
    result = await api.start(config);
  } catch (error) {
    result = { ok: false, message: error?.message || "Launch failed unexpectedly." };
  }
  if (!result.ok) {
    pushLog(`ERROR: ${result.message}`);
    setPhase("error", result.message);
  }
}

playBtn.addEventListener("click", launch);

// ---------- Server status ----------
let serverRequestId = 0;

async function refreshServerStatus() {
  const host = serverHostInput.value.trim();
  const port = serverPortInput.value;
  const requestId = ++serverRequestId;
  const refreshBtn = $("serverRefresh");
  $("serverHostLabel").textContent = host || "No server set";

  // No server: the readout has nothing to show, and the hero sentence already says "main menu".
  $("serverCard").hidden = !host;
  if (!host) return;

  refreshBtn.classList.add("spinning");
  $("serverStateText").textContent = "Checking";
  const status = await api.getServerStatus(host, port).catch(() => ({ online: false, error: "Unavailable" }));
  if (requestId !== serverRequestId) return; // a newer request superseded this one
  refreshBtn.classList.remove("spinning");

  $("serverDot").className = `dot ${status.online ? "online" : "offline"}`;
  $("serverStats").hidden = !status.online;
  if (status.online) {
    $("serverStateText").textContent = "Online";
    $("serverPlayers").textContent =
      status.playersOnline != null && status.playersMax != null
        ? `${status.playersOnline.toLocaleString()} / ${status.playersMax.toLocaleString()}`
        : "—";
    $("serverPing").textContent = `${status.latencyMs} ms`;
    if (status.favicon) $("serverIcon").src = status.favicon;
    else $("serverIcon").removeAttribute("src");
  } else {
    $("serverStateText").textContent = status.error ? `Offline: ${status.error}` : "Offline";
    $("serverIcon").removeAttribute("src");
  }
}

$("serverRefresh").addEventListener("click", refreshServerStatus);
setInterval(() => {
  if (activeView === "home" && document.visibilityState === "visible" && phase !== "running") {
    refreshServerStatus();
  }
}, 60000);

// ---------- Quick actions ----------
$("openFolderBtn").addEventListener("click", async () => {
  const result = await api.openGameFolder(selectedInstanceId);
  if (!result?.ok) toast(result?.message || "Could not open the game folder.", true);
});

// ---------- Console ----------
// MCLC emits thousands of lines per launch: keep a bounded buffer and only render while
// the console is visible, at most once per frame.
const MAX_LOG_LINES = 2000;
const logLines = [];
let renderPending = false;

// One timestamp and one trim per batch: a chatty game prints thousands of lines a second.
function pushLogs(messages) {
  const timestamp = new Date().toLocaleTimeString();
  for (const message of messages) {
    logLines.push({ text: `[${timestamp}] ${message}`, debug: message.startsWith("DEBUG:") });
  }
  if (logLines.length > MAX_LOG_LINES) logLines.splice(0, logLines.length - MAX_LOG_LINES);
  scheduleLogRender();
}

function pushLog(message) {
  pushLogs([message]);
}

function scheduleLogRender() {
  if (renderPending || activeView !== "console") return;
  renderPending = true;
  requestAnimationFrame(() => {
    renderPending = false;
    renderLogs();
  });
}

function visibleLogLines() {
  const query = logFilter.value.trim().toLowerCase();
  return logLines.filter(
    (line) => !(hideDebug.checked && line.debug) && (!query || line.text.toLowerCase().includes(query))
  );
}

function renderLogs() {
  logsEl.textContent = visibleLogLines().map((line) => line.text).join("\n");
  if (autoScroll.checked) logsEl.scrollTop = logsEl.scrollHeight;
}

api.onLog(pushLogs);
logFilter.addEventListener("input", debounce(renderLogs, 120));
hideDebug.addEventListener("change", renderLogs);
$("clearLogs").addEventListener("click", () => {
  logLines.length = 0;
  renderLogs();
});
$("copyLogs").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(visibleLogLines().map((line) => line.text).join("\n"));
    toast("Console copied to clipboard.");
  } catch (_error) {
    toast("Could not copy the console.", true);
  }
});

// ---------- Updates ----------
api.onUpdate(({ state, version, percent }) => {
  const banner = $("updateBanner");
  // A failed download is retried in the background; hide the banner until it comes back.
  banner.classList.toggle("visible", state !== "failed");
  if (state === "ready") {
    $("updateText").textContent = `Legends Launcher ${version} is ready to install.`;
    $("updateBtn").hidden = false;
  } else {
    $("updateText").textContent = `Downloading update ${version}${percent ? ` (${percent}%)` : ""}…`;
  }
});
$("updateBtn").addEventListener("click", async () => {
  const result = await api.installUpdate().catch(() => null);
  if (result && !result.ok) toast(result.message, true);
});

// ---------- News ----------
const NEWS_KIND = { launcher: "Launcher update", release: "Java release", news: "News" };

// Feed text is untrusted: textContent only. Links open in the browser through the main process.
function newsRow(item) {
  const link = document.createElement("a");
  link.className = "news-item";
  link.href = item.url;
  link.target = "_blank";
  link.rel = "noreferrer";
  link.title = item.text;
  link.addEventListener("click", () => api.track("news_opened", { kind: item.kind }).catch(() => {}));
  if (item.image) {
    const image = document.createElement("img");
    image.className = "news-image";
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    image.src = item.image;
    link.append(image);
  }
  const body = document.createElement("div");
  body.className = "news-body";
  const meta = document.createElement("div");
  meta.className = "news-meta";
  // UTC: the feeds give calendar dates, which local time would shift back a day in the Americas.
  const date = new Date(item.date).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  meta.textContent = `${NEWS_KIND[item.kind] || "News"} · ${date}`;
  const title = document.createElement("div");
  title.className = "news-title";
  title.textContent = item.title;
  body.append(meta, title);
  link.append(body);
  const row = document.createElement("li");
  row.append(link);
  return row;
}

async function loadNews() {
  const result = await api.getNews().catch(() => null);
  const rows = (Array.isArray(result?.items) ? result.items : []).map(newsRow);
  $("newsList").replaceChildren(...rows);
  $("news").hidden = rows.length === 0;
}

// ---------- Support ----------
const supportBtn = $("supportBtn");
const supportMenu = $("supportMenu");
let systemInfo = null;

function toggleSupportMenu(open = supportMenu.hidden) {
  supportMenu.hidden = !open;
  supportBtn.setAttribute("aria-expanded", String(open));
}

supportBtn.addEventListener("click", async (event) => {
  event.stopPropagation();
  toggleSupportMenu();
  if (!supportMenu.hidden) {
    const status = await api.getReviewStatus().catch(() => null);
    $("rateBtn").hidden = !status?.canReview;
  }
});
document.addEventListener("click", (event) => {
  if (!supportMenu.hidden && !supportMenu.contains(event.target)) toggleSupportMenu(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !supportMenu.hidden) toggleSupportMenu(false);
});
supportMenu.querySelectorAll("[data-support]").forEach((item) =>
  item.addEventListener("click", () => {
    toggleSupportMenu(false);
    api.openSupport(item.dataset.support).catch(() => {});
  })
);

// What a bug report needs, without the console's full log: versions, setup and the last status.
$("copyDiagnostics").addEventListener("click", async () => {
  toggleSupportMenu(false);
  const instance = currentInstance();
  const text = [
    `Legends Launcher v${systemInfo?.appVersion || "?"}`,
    `OS: ${systemInfo?.osVersion || "?"}, ${formatMemory(systemInfo?.totalMemoryMb || 0)} RAM, ${formatMemory(Number(memoryInput.value))} for Minecraft`,
    `Minecraft ${versionInput.value.trim() || "?"}, ${PROFILE_INFO[getProfile()].label} profile, ${enabledMods(instance).length} of ${instance.extraMods.length} added mods/packs on`,
    `Instances: ${instances.length}, signed in: ${currentAuth ? "yes" : "no"}`,
    `Status: ${statusEl.textContent}`
  ].join("\n");
  try {
    await navigator.clipboard.writeText(text);
    toast("Diagnostic info copied. Paste it into your bug report.");
  } catch (_error) {
    toast("Could not copy the diagnostic info.", true);
  }
});

// ---------- Reviews ----------
// The main process asks after the second real play session; "Rate Legends" opens it any time.
const reviewModal = $("reviewModal");
const starButtons = [...document.querySelectorAll("#reviewStars [data-stars]")];
let reviewRating = 0;

function setReviewRating(value) {
  reviewRating = value;
  starButtons.forEach((star) => {
    const on = Number(star.dataset.stars) <= value;
    star.classList.toggle("on", on);
    star.setAttribute("aria-checked", String(Number(star.dataset.stars) === value));
  });
  $("reviewSubmit").disabled = value === 0;
}

function openReview() {
  if (!reviewModal.hidden || !currentAuth) return;
  setReviewRating(0);
  $("reviewComment").value = "";
  $("reviewError").hidden = true;
  reviewModal.hidden = false;
  starButtons[4].focus();
}

function closeReview() {
  reviewModal.hidden = true;
}

starButtons.forEach((star) => star.addEventListener("click", () => setReviewRating(Number(star.dataset.stars))));
$("reviewLater").addEventListener("click", closeReview);
reviewModal.addEventListener("click", (event) => {
  if (event.target === reviewModal) closeReview();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !reviewModal.hidden) closeReview();
});
$("rateBtn").addEventListener("click", () => {
  toggleSupportMenu(false);
  openReview();
});

$("reviewSubmit").addEventListener("click", async () => {
  const submit = $("reviewSubmit");
  submit.disabled = true;
  submit.textContent = "Sending…";
  const result = await api.submitReview(reviewRating, $("reviewComment").value.trim()).catch(() => null);
  submit.textContent = "Submit review";
  if (result?.ok || result?.already) {
    closeReview();
    toast(result.ok ? "Thanks for your review!" : "You've already reviewed Legends Launcher. Thanks!");
    return;
  }
  submit.disabled = false;
  $("reviewError").textContent = result?.message || "Couldn't send your review. Try again later.";
  $("reviewError").hidden = false;
});

// The prompt arrives as the game closes, a moment before the "closed" phase: wait for it,
// and never interrupt a new launch.
api.onReviewPrompt(() => {
  setTimeout(() => {
    if (phase !== "running" && phase !== "preparing") openReview();
  }, 1500);
});

// ---------- Privacy ----------
// The toggle only shows in builds that have an analytics key.
async function loadAnalyticsSetting() {
  const state = await api.getAnalytics().catch(() => null);
  if (!state?.configured) return;
  $("privacyPanel").hidden = false;
  $("analyticsToggle").checked = state.enabled;
}

$("analyticsToggle").addEventListener("change", async (event) => {
  const result = await api.setAnalytics(event.target.checked).catch(() => null);
  if (result?.ok) flashSaved();
  else toast("Could not save that setting.", true);
});

// ---------- Boot ----------
scene.mount($("scene"));
loadSettings();
renderSummary();
renderValidation();
renderPlayButton();
checkInitialAuth();
loadSystemInfo();
loadVersions();
loadAnalyticsSetting();
// News isn't needed for the first frame.
setTimeout(loadNews, 1200);
