import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { hyperFramesEntry, hyperFramesRuntimeId as id, verifyDesktopPluginManifest } from "./desktopPluginPackage.mjs";

const publisher = "jugglework";
const proof = ".runtime-proof";

function check(ok) {
  if (!ok) throw new Error("HYPERFRAMES_RUNTIME_INVALID_PACKAGE");
}

async function regular(file, limit, inspect) {
  const before = await lstat(file);
  check(before.isFile() && before.nlink === 1 && before.size <= limit);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    check(info.isFile() && info.nlink === 1 && info.ino === before.ino && info.dev === before.dev && info.size === before.size);
    return await inspect(handle, info);
  } finally { await handle.close(); }
}

async function readProof(file, limit) {
  return regular(file, limit, async (handle, info) => {
    const bytes = Buffer.alloc(info.size + 1);
    check((await handle.read(bytes)).bytesRead === info.size);
    return bytes.subarray(0, info.size);
  });
}

// Reject unlisted siblings as well: native loaders can discover libraries next to the entry.
async function verifyTree(root, manifest, staged) {
  const entry = hyperFramesEntry(manifest.target);
  const files = new Map(manifest.files.map(file => [file.path, file]));
  const directories = new Set();
  for (const name of files.keys()) {
    for (let dir = path.posix.dirname(name); dir !== "."; dir = path.posix.dirname(dir)) directories.add(dir);
  }
  async function visit(dir) {
    const directory = path.join(root, dir);
    check((await lstat(directory)).isDirectory());
    for (const name of await readdir(directory)) {
      const key = dir ? `${dir}/${name}` : name;
      if (!staged && key === proof) continue;
      if (directories.has(key)) {
        await visit(key);
        continue;
      }
      const file = files.get(key);
      check(file);
      await regular(path.join(root, key), file.bytes, async (handle, info) => {
        check(info.size === file.bytes);
        const hash = createHash("sha256");
        let size = 0;
        for await (const chunk of handle.createReadStream({ autoClose: false })) {
          size += chunk.length;
          check(size <= file.bytes);
          hash.update(chunk);
        }
        check(size === file.bytes && hash.digest("hex") === file.sha256);
        if (process.platform !== "win32") {
          if (staged && key === entry) await handle.chmod(0o700);
          else check((info.mode & 0o7777) === (key === entry ? 0o700 : 0o600));
        }
      });
      files.delete(key);
    }
  }
  await visit("");
  check(files.size === 0);
  return path.join(root, entry);
}

export async function prepareHyperFramesRuntimeInstallation(directory, input) {
  check(input.expected.id === id);
  const manifest = verifyDesktopPluginManifest(input);
  await verifyTree(directory, manifest, true);
  const dir = path.join(directory, proof);
  await mkdir(dir, { mode: 0o700 });
  await writeFile(path.join(dir, "release.json"), input.manifestBytes, { flag: "wx", mode: 0o600 });
  await writeFile(path.join(dir, "release.sig"), input.signature, { flag: "wx", mode: 0o600 });
  return true;
}

export async function resolveInstalledHyperFramesRuntime({ registry, target, trustedPublicKey }) {
  hyperFramesEntry(target);
  check(trustedPublicKey);
  const entry = await registry.resolve(publisher, id);
  if (!entry) {
    // A dangling registration is corruption, not a first install.
    check(!(await registry.list()).some(item => item.publisher === publisher && item.id === id));
    return null;
  }
  check(entry.runtimeReady === true && entry.publisher === publisher && entry.id === id && entry.target === target &&
    path.isAbsolute(entry.directory) && (await lstat(entry.directory)).isDirectory());
  const dir = path.join(entry.directory, proof);
  check((await lstat(dir)).isDirectory());
  const names = await readdir(dir);
  check(names.length === 2 && names.includes("release.json") && names.includes("release.sig"));
  const manifest = verifyDesktopPluginManifest({ expected: entry, trustedPublicKey,
    manifestBytes: await readProof(path.join(dir, "release.json"), 2 * 1024 * 1024),
    signature: await readProof(path.join(dir, "release.sig"), 64) });
  check(manifest.sha256 === entry.sha256);
  const executable = await verifyTree(entry.directory, manifest, false);
  const current = await registry.resolve(publisher, id);
  check(current?.directory === entry.directory && current.runtimeReady === true && current.sha256 === entry.sha256 &&
    current.target === target && current.version === entry.version);
  return { executable, version: entry.version };
}

/** One main-process instance. Only in-flight work is shared, never a verified path. */
export function createHyperFramesRuntimeInstaller({ catalog, authorize }) {
  async function guard() {
    if (await authorize() === false) throw new Error("HYPERFRAMES_RUNTIME_DENIED");
  }
  async function ensureRuntime() {
    await guard();
    const installed = await catalog.resolveHyperFramesRuntime();
    if (installed) return installed;
    const { configured, entries } = await catalog.list();
    const release = entries.find(item => item.id === id);
    if (!configured || !release) throw new Error("HYPERFRAMES_RUNTIME_UNAVAILABLE");
    await catalog.install(id, release.version, guard);
    const result = await catalog.resolveHyperFramesRuntime();
    check(result?.version === release.version);
    return result;
  }
  let pending;
  return {
    ensure() {
      return pending ??= ensureRuntime().finally(() => { pending = undefined; });
    },
  };
}
