import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { verifyDesktopPluginManifest } from "./desktopPluginPackage.mjs";

const defaultDeclarationFile = "capability.json";
const proofDirectory = ".runtime-proof";
const publisher = "jugglework";

async function readBounded(file, maxBytes, prefix = "PLUGIN") {
  const before = await lstat(file);
  if (!before.isFile() || before.size > maxBytes) throw new Error(`${prefix}_INVALID_FILE`);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes || info.ino !== before.ino || info.dev !== before.dev) {
      throw new Error(`${prefix}_INVALID_FILE`);
    }
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== info.size) throw new Error(`${prefix}_INVALID_FILE`);
    return bytes.subarray(0, bytesRead);
  } finally { await handle.close(); }
}

async function assertDirectoryContents(directory, names, prefix = "PLUGIN") {
  if (!(await lstat(directory)).isDirectory()) throw new Error(`${prefix}_INVALID_DIRECTORY`);
  const entries = await readdir(directory);
  if (entries.length !== names.length || !names.every(name => entries.includes(name))) {
    throw new Error(`${prefix}_INVALID_DIRECTORY`);
  }
}

// The generic staging step has already verified the signature, ZIP and inventory.
export async function prepareDeclaration({ validate, maxBytes, prefix, declarationFile = defaultDeclarationFile }, directory, { expected, manifestBytes, signature, trustedPublicKey }) {
  const manifest = verifyDesktopPluginManifest({ expected, manifestBytes, signature, trustedPublicKey });
  await assertDirectoryContents(directory, [declarationFile], prefix);
  validate(manifest, await readBounded(path.join(directory, declarationFile), maxBytes, prefix));
  const proof = path.join(directory, proofDirectory);
  await mkdir(proof, { mode: 0o700 });
  await writeFile(path.join(proof, "release.json"), manifestBytes, { flag: "wx", mode: 0o600 });
  await writeFile(path.join(proof, "release.sig"), signature, { flag: "wx", mode: 0o600 });
  return true;
}

/** Main-process only. Revalidate the active local installation per call, including offline. */
export async function readDeclarationState({ id, validate, maxBytes, declarationFile = defaultDeclarationFile }, { registry, target, trustedPublicKey }, localState = (_entry) => ({})) {
  const unavailable = { verifiedInstalled: false, installedVersion: null };
  try {
    const entry = await registry.resolve(publisher, id);
    if (!trustedPublicKey || entry?.runtimeReady !== true || ![target, "universal"].includes(entry.target)) return unavailable;
    const proof = path.join(entry.directory, proofDirectory);
    await assertDirectoryContents(entry.directory, [declarationFile, proofDirectory]);
    await assertDirectoryContents(proof, ["release.json", "release.sig"]);
    const [manifestBytes, signature, bytes] = await Promise.all([
      readBounded(path.join(proof, "release.json"), 2 * 1024 * 1024),
      readBounded(path.join(proof, "release.sig"), 64),
      readBounded(path.join(entry.directory, declarationFile), maxBytes),
    ]);
    const manifest = verifyDesktopPluginManifest({ manifestBytes, signature, trustedPublicKey, expected: entry });
    if (manifest.sha256 !== entry.sha256) return unavailable;
    const capabilities = validate(manifest, bytes);
    // A replacement or uninstall may have committed while the files were being checked.
    const current = await registry.resolve(publisher, id);
    if (current?.directory !== entry.directory || current.runtimeReady !== true || current.sha256 !== entry.sha256 ||
        current.target !== entry.target || current.version !== entry.version) return unavailable;
    return { ...localState(current), verifiedInstalled: true, installedVersion: entry.version, ...capabilities };
  } catch {
    return unavailable;
  }
}
