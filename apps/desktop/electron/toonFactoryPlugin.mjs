import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, open, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { verifyDesktopPluginManifest } from "./desktopPluginPackage.mjs";
import { trustedBunForTarget, verifyToonFactoryBundle } from "./toonFactoryBundle.mjs";

export const toonFactoryPluginId = "toon-factory";
const publisher = "jugglework";
const proofDirectory = ".runtime-proof";
const maxManifestBytes = 2 * 1024 * 1024;
const maxOutputBytes = 256 * 1024 * 1024;

function invalid(reason) {
  return Object.assign(new Error(`Toon Factory package verification failed: ${reason}`), {
    code: "TOON_FACTORY_PLUGIN_INVALID_PACKAGE",
  });
}

async function readProof(file, max, platform) {
  if (!(await lstat(file)).isFile()) throw invalid("invalid release proof file");
  const handle = await open(file, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > max || (platform !== "win32" && (info.mode & 0o7111))) {
      throw invalid("invalid release proof metadata");
    }
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== info.size) throw invalid("release proof changed while reading");
    return bytes.subarray(0, bytesRead);
  } finally { await handle.close(); }
}

function targetDetails(target) {
  const match = /^(darwin|linux|win32)-(arm64|x64)$/.exec(target);
  if (!match) throw invalid("expected an exact host platform and architecture");
  const [, platform, arch] = match;
  return { platform, arch, bunName: platform === "win32" ? "bun.exe" : "bun" };
}

async function verifyInventory(directory, manifest, { platform, arch, bunName }, installed) {
  const entries = manifest.files;
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 8192) throw invalid("invalid file count");
  const files = new Map();
  const directories = new Set();
  let total = 0;
  for (const file of entries) {
    const name = file?.path;
    if (typeof name !== "string" || name.length > 240 || files.has(name) ||
        !name.split("/").every(part => /^[a-z0-9_@.-]+$/i.test(part) && !part.endsWith(".")) ||
        name.split("/")[0].toLowerCase() === proofDirectory || !Number.isSafeInteger(file.bytes) || file.bytes < 0 ||
        typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256)) throw invalid("invalid file inventory");
    files.set(name, file);
    const parts = name.split("/");
    while (parts.length > 1) { parts.pop(); directories.add(parts.join("/")); }
    total += file.bytes;
    if (total > maxOutputBytes) throw invalid("inventory too large");
  }
  if (total !== manifest.unpackedBytes || !files.has("build-manifest.json") || !files.has("server/jugglework.js")) {
    throw invalid("incomplete file inventory");
  }
  // The release signature alone cannot authorize a new native interpreter.
  if (files.get(bunName)?.sha256 !== trustedBunForTarget(platform, arch).binarySha256) {
    throw invalid("Bun does not match the pinned upstream release");
  }

  const seen = new Set();
  async function visit(relative = "") {
    const current = path.join(directory, relative);
    if (!(await lstat(current)).isDirectory()) throw invalid("invalid package directory");
    for (const name of await readdir(current)) {
      const key = relative ? `${relative}/${name}` : name;
      if (installed && key === proofDirectory) continue; // Verified separately; it is not package payload.
      if (directories.has(key)) { await visit(key); continue; }
      const file = files.get(key);
      if (!file) throw invalid(`unexpected file or directory: ${key}`);
      const filePath = path.join(current, name);
      if (!(await lstat(filePath)).isFile()) throw invalid(`invalid file type: ${key}`);
      const handle = await open(filePath, "r");
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.nlink !== 1 || info.size !== file.bytes) throw invalid(`file metadata mismatch: ${key}`);
        if (platform !== "win32" && (info.mode & 0o7111) !== (installed && key === bunName ? 0o100 : 0)) {
          throw invalid(`unexpected executable permissions: ${key}`);
        }
        const hash = createHash("sha256");
        let size = 0;
        for await (const bytes of handle.createReadStream({ autoClose: false })) {
          size += bytes.length;
          if (size > file.bytes) throw invalid(`file size mismatch: ${key}`);
          hash.update(bytes);
        }
        if (size !== file.bytes || hash.digest("hex") !== file.sha256) throw invalid(`file digest mismatch: ${key}`);
        seen.add(key);
      } finally { await handle.close(); }
    }
  }
  await visit();
  if (seen.size !== files.size) throw invalid("missing inventory files");
}

/** Prepare a staged Toon release before the registry promotes it. Other plugin IDs are not handled here. */
export async function prepareToonFactoryInstallation(directory, { expected, manifestBytes, signature, trustedPublicKey }) {
  if (expected?.publisher !== publisher || expected.id !== toonFactoryPluginId) return false;
  const target = targetDetails(expected.target);
  const manifest = verifyDesktopPluginManifest({ expected, manifestBytes, signature, trustedPublicKey });
  await verifyInventory(directory, manifest, target, false);
  // ZIP mode bits are ignored by staging. Only the now-verified upstream Bun may execute.
  if (target.platform !== "win32") await chmod(path.join(directory, target.bunName), 0o700);
  verifyToonFactoryBundle(directory, target);
  const proof = path.join(directory, proofDirectory);
  await mkdir(proof, { mode: 0o700 });
  await writeFile(path.join(proof, "release.json"), manifestBytes, { flag: "wx", mode: 0o600 });
  await writeFile(path.join(proof, "release.sig"), signature, { flag: "wx", mode: 0o600 });
  return true;
}

/** Resolve from the host-owned registry and reverify signed payload bytes on every sidecar launch. */
export async function resolveInstalledToonFactory({ registry, target, trustedPublicKey }) {
  const entry = await registry.resolve(publisher, toonFactoryPluginId);
  if (entry?.runtimeReady !== true) throw Object.assign(new Error("请先在扩展页面安装漫剧工厂。"), {
    code: "TOON_FACTORY_PLUGIN_NOT_INSTALLED",
  });
  try {
    const details = targetDetails(target);
    if (entry.publisher !== publisher || entry.id !== toonFactoryPluginId || entry.target !== target || !path.isAbsolute(entry.directory)) {
      throw invalid("registry release identity mismatch");
    }
    const proof = path.join(entry.directory, proofDirectory);
    if (!(await lstat(entry.directory)).isDirectory() || !(await lstat(proof)).isDirectory()) throw invalid("invalid proof directory");
    const proofFiles = await readdir(proof);
    if (proofFiles.length !== 2 || !proofFiles.includes("release.json") || !proofFiles.includes("release.sig")) {
      throw invalid("unexpected release proof contents");
    }
    const [manifestBytes, signature] = await Promise.all([
      readProof(path.join(proof, "release.json"), maxManifestBytes, details.platform),
      readProof(path.join(proof, "release.sig"), 64, details.platform),
    ]);
    const manifest = verifyDesktopPluginManifest({ expected: entry, manifestBytes, signature, trustedPublicKey });
    if (manifest.sha256 !== entry.sha256) throw invalid("registry archive digest mismatch");
    // The signed inventory binds the same build manifest and assets checked at promotion.
    await verifyInventory(entry.directory, manifest, details, true);
    return { root: entry.directory, executablePath: path.join(entry.directory, details.bunName) };
  } catch (error) {
    throw Object.assign(new Error("无法验证已安装的漫剧工厂，请在扩展页面重新安装。", { cause: error }), {
      code: "TOON_FACTORY_PLUGIN_INVALID_PACKAGE",
    });
  }
}
