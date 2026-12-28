// Copies a player's own files (options, server list) between game folders.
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
    await fs.promises.cp(from, partial, { recursive: true, preserveTimestamps: true });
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

module.exports = { copyNew, copyOptions };
