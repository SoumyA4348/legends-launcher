const fs = require("fs");
const path = require("path");
const AdmZip = require("adm-zip");
const { isRefused } = require("./retry");

// minecraft-launcher-core (MCLC) knows which files a version needs, but it writes each download straight into its
// final place, checks nothing and goes on after an error. A first start that was cut short left half a file there,
// and that one counted as downloaded from then on. So MCLC still picks the files, and this gets them.

const CONNECTIONS = 16;
// The game runs without a few sounds, and the next start gets them. This many in a row: the connection is gone.
const MISSED_IN_A_ROW = 16;

// The downloads of one launch.
function createGameDownloads({ cache, downloadFile, isJarCorrupted, onStatus }) {
  const running = new Map(); // file -> its download: two sounds can be the same file, and so can two natives
  const waiting = [];
  const cancel = new AbortController();
  let free = CONNECTIONS;
  let missed = 0;

  const downloads = {
    cache,
    problem: null, // why the game can't start
    get(url, file, options) {
      if (!running.has(file)) running.set(file, download(url, file, options).finally(() => running.delete(file)));
      return running.get(file);
    },
    // Resolves when nothing is running any more: the player's next try writes to the same files.
    stop(reason) {
      downloads.problem ??= reason;
      cancel.abort();
      return Promise.allSettled(running.values());
    }
  };

  async function download(url, file, { sha1, needed, onProgress }) {
    if (free > 0) free -= 1;
    else await new Promise((resolve) => waiting.push(resolve));
    try {
      if (downloads.problem) throw downloads.problem;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const isDamaged = file.endsWith(".jar") && !sha1 ? isJarCorrupted : null; // Fabric's come without a hash
      await downloadFile(url, file, { retries: 4, signal: cancel.signal, sha1, isDamaged, onProgress });
      if (sha1) cache.add(file, sha1);
      missed = 0;
    } catch (error) {
      if (!needed && !downloads.problem) {
        onStatus(`Skipped ${url}: ${error.message}`);
        if (isRefused(error) || ++missed < MISSED_IN_A_ROW) return;
      }
      downloads.stop(error);
      throw downloads.problem;
    } finally {
      if (waiting.length > 0) waiting.shift()();
      else free += 1;
    }
  }

  return downloads;
}

// Mojang puts a file's SHA-1 in its address. Libraries have it in the version's own list instead.
function expectedSha1(url, version) {
  const inAddress = /\/([0-9a-f]{40})(?:\/|$)/.exec(url)?.[1];
  return inAddress ?? version.libraries.find((lib) => lib.downloads?.artifact?.url === url)?.downloads.artifact.sha1;
}

async function downloadAsync(url, directory, name, _retry, type) {
  const file = path.join(directory, name);
  const sha1 = expectedSha1(url, this.version);
  // MCLC asks for the log settings on every start. They protect 1.7 to 1.16 from the Log4Shell attack.
  if (sha1 && fs.existsSync(file) && (await this.checkSum(sha1, file))) return;
  const { gameDownloads, onGameJarProgress } = this.client;
  await gameDownloads.get(url, file, {
    sha1,
    // Old versions get a copy of every asset, which fails when one is missing.
    needed: type !== "assets" || this.isLegacy(),
    onProgress: type === "version-jar" ? onGameJarProgress : null
  });
}

// Unpacks what isn't there yet. The jars are kept, so a native library that goes missing comes back without internet.
async function unpackNatives(handler, natives) {
  const { root } = handler.options;
  const folder = path.join(root, "natives", handler.version.id);
  fs.mkdirSync(folder, { recursive: true });
  // Versions installed by an older launcher have no jars yet, and still have to start offline.
  const needed = fs.readdirSync(folder).length === 0;
  let done = 0;
  await Promise.all(
    natives.map(async (native) => {
      const jar = path.join(root, "libraries", native.path);
      if (!fs.existsSync(jar)) await handler.client.gameDownloads.get(native.url, jar, { sha1: native.sha1, needed });
      if (!fs.existsSync(jar)) return;
      const zip = new AdmZip(jar);
      for (const entry of zip.getEntries()) {
        if (entry.isDirectory || entry.entryName.startsWith("META-INF/")) continue;
        const size = fs.statSync(path.join(folder, entry.entryName), { throwIfNoEntry: false })?.size;
        if (size !== entry.header.size) zip.extractEntryTo(entry, folder, true, true);
      }
      handler.client.emit("progress", { type: "natives", task: ++done, total: natives.length });
    })
  );
  return folder;
}

// From here on, MCLC's downloads and checks for this launch go through `downloads`.
function useGameDownloads(launcher, downloads) {
  launcher.gameDownloads = downloads;
  const { prototype } = require("minecraft-launcher-core/components/handler");
  if (prototype.downloadAsync === downloadAsync) return;
  const { checkSum, getNatives } = prototype;
  prototype.downloadAsync = downloadAsync;

  // MCLC hashes every asset (~800 MB) on every launch, and every library without looking at the result. Here only
  // new and changed assets are hashed; the launcher checks the jars itself.
  prototype.checkSum = async function (hash, file) {
    const { cache } = this.client.gameDownloads;
    if (file.endsWith(".jar") || cache.has(file, hash)) return true;
    const ok = await checkSum.call(this, hash, file);
    if (ok) cache.add(file, hash);
    return ok;
  };

  // MCLC takes a natives folder with anything in it for finished.
  prototype.getNatives = async function () {
    const natives = this.version.libraries
      .filter((lib) => !this.parseRule(lib))
      .map((lib) => lib.downloads?.classifiers?.[`natives-${this.getOS()}`])
      .filter(Boolean);
    // 1.19 and newer load theirs from the libraries.
    return natives.length === 0 ? getNatives.call(this) : unpackNatives(this, natives);
  };
}

module.exports = { createGameDownloads, useGameDownloads };
