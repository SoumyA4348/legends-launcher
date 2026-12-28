// Copies a player's own files (worlds, options, server list) between game folders.
// Nothing here ever changes the original or replaces a file that is already there.
const fs = require("fs");
const path = require("path");

// Controls, video and sound settings, and the server list.
const OPTION_FILES = ["options.txt", "servers.dat"];

// Copies a file or folder, unless the target already exists. It is copied under a temporary
// folder first, so a copy that stops halfway never looks like a finished one.
async function copyNew(from, to) {
  if (!fs.existsSync(from) || fs.existsSync(to)) return false;
  const staging = path.join(path.dirname(to), ".copying");
  const partial = path.join(staging, path.basename(to));
  try {
    await fs.promises.rm(staging, { recursive: true, force: true });
    await fs.promises.mkdir(staging, { recursive: true });
    await fs.promises.cp(from, partial, { recursive: true, dereference: true, preserveTimestamps: true });
    await fs.promises.rename(partial, to);
  } finally {
    await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => {});
  }
  return true;
}

// Returns the names of the files it copied.
async function copyOptions(fromDir, toDir) {
  const copied = [];
  for (const name of OPTION_FILES) {
    if (await copyNew(path.join(fromDir, name), path.join(toDir, name))) copied.push(name);
  }
  return copied;
}

// Folder names of the worlds in a game folder.
function listWorlds(gameDir) {
  const saves = path.join(gameDir, "saves");
  try {
    return fs.readdirSync(saves).filter((name) => fs.existsSync(path.join(saves, name, "level.dat")));
  } catch (_error) {
    return []; // no saves folder yet
  }
}

// Minecraft locks a file in the world it has open, so copying that world fails.
async function copyWorld(name, fromDir, toDir) {
  try {
    return await copyNew(path.join(fromDir, name), path.join(toDir, name));
  } catch (error) {
    if (error.code === "EBUSY") throw new Error(`"${name}" is open in Minecraft. Close the world and try again.`);
    if (error.code === "ENOSPC") throw new Error(`There isn't enough disk space to copy "${name}".`);
    throw new Error(`Could not copy "${name}": ${error.message}`);
  }
}

// Brings worlds, options and the server list over from another game folder. What the target
// already has is kept as it is.
async function importGame(fromDir, toDir) {
  const worlds = [];
  for (const name of listWorlds(fromDir)) {
    if (await copyWorld(name, path.join(fromDir, "saves"), path.join(toDir, "saves"))) worlds.push(name);
  }
  return { worlds, options: await copyOptions(fromDir, toDir) };
}

// Copies every world to a new folder named after the time. Older backups are never touched.
async function backUpWorlds(gameDir, now = new Date()) {
  const worlds = listWorlds(gameDir);
  if (worlds.length === 0) return { worlds, dir: null };
  const two = (n) => String(n).padStart(2, "0");
  const day = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join("-");
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join(".");
  const backups = path.join(gameDir, "backups");
  const dir = path.join(backups, `worlds ${day} ${time}`);
  fs.mkdirSync(backups, { recursive: true });
  // Closing the launcher halfway must not leave something that looks like a full backup.
  const unfinished = `${dir} (unfinished)`;
  fs.mkdirSync(unfinished); // fails if it exists, so the clean-up below only ever removes this backup
  try {
    for (const name of worlds) await copyWorld(name, path.join(gameDir, "saves"), unfinished);
    fs.renameSync(unfinished, dir);
  } catch (error) {
    fs.rmSync(unfinished, { recursive: true, force: true });
    throw error;
  }
  return { worlds, dir };
}

module.exports = { copyNew, copyOptions, listWorlds, importGame, backUpWorlds };
