import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { verifyDesktopPluginManifest } from "./desktopPluginPackage.mjs";

export const videoWorkshopPluginId = "jugglemotion";
export const videoWorkshopPluginName = "视频工坊";
export const videoWorkshopDeclarationFile = "capability.json";
const publisher = "jugglework";
const proofDirectory = ".runtime-proof";
const declaration = Buffer.from('{"schemaVersion":1,"capability":"jugglemotion"}\n');
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

export const videoWorkshopDeclaration = () => Buffer.from(declaration);

// Schema 1 has one canonical declaration, no entry points, permissions, extra fields or files.
export function assertVideoWorkshopDeclaration(manifest, bytes) {
  const file = manifest.files?.[0];
  if (manifest.publisher !== publisher || manifest.id !== videoWorkshopPluginId ||
      typeof manifest.target !== "string" || manifest.target !== manifest.target.trim() ||
      !/^(?:universal|(?:darwin|win32|linux)-(?:arm64|x64))$/.test(manifest.target) ||
      typeof manifest.version !== "string" || manifest.version !== manifest.version.trim() ||
      !/^\d{1,20}\.\d{1,20}\.\d{1,20}$/.test(manifest.version) ||
      !Array.isArray(manifest.files) || manifest.files.length !== 1 || file?.path !== videoWorkshopDeclarationFile ||
      file.bytes !== declaration.length || manifest.unpackedBytes !== declaration.length ||
      !bytes || !declaration.equals(bytes) || file.sha256 !== sha256(bytes)) {
    throw new Error("VIDEO_WORKSHOP_PLUGIN_INVALID_DECLARATION");
  }
}

async function readBounded(file, maxBytes) {
  const before = await lstat(file);
  if (!before.isFile() || before.size > maxBytes) throw new Error("VIDEO_WORKSHOP_PLUGIN_INVALID_FILE");
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes || info.ino !== before.ino || info.dev !== before.dev) {
      throw new Error("VIDEO_WORKSHOP_PLUGIN_INVALID_FILE");
    }
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== info.size) throw new Error("VIDEO_WORKSHOP_PLUGIN_INVALID_FILE");
    return bytes.subarray(0, bytesRead);
  } finally { await handle.close(); }
}

async function assertDirectoryContents(directory, names) {
  if (!(await lstat(directory)).isDirectory()) throw new Error("VIDEO_WORKSHOP_PLUGIN_INVALID_DIRECTORY");
  const entries = await readdir(directory);
  if (entries.length !== names.length || !names.every(name => entries.includes(name))) {
    throw new Error("VIDEO_WORKSHOP_PLUGIN_INVALID_DIRECTORY");
  }
}

// The generic staging step has already verified the signature, ZIP and inventory.
export async function prepareVideoWorkshopInstallation(directory, { expected, manifestBytes, signature, trustedPublicKey }) {
  const manifest = verifyDesktopPluginManifest({ expected, manifestBytes, signature, trustedPublicKey });
  await assertDirectoryContents(directory, [videoWorkshopDeclarationFile]);
  assertVideoWorkshopDeclaration(manifest, await readBounded(path.join(directory, videoWorkshopDeclarationFile), declaration.length));
  const proof = path.join(directory, proofDirectory);
  await mkdir(proof, { mode: 0o700 });
  await writeFile(path.join(proof, "release.json"), manifestBytes, { flag: "wx", mode: 0o600 });
  await writeFile(path.join(proof, "release.sig"), signature, { flag: "wx", mode: 0o600 });
  return true;
}

/** Main-process only. Revalidate the active local installation per call, including offline. */
export async function readVideoWorkshopVerifiedState({ registry, target, trustedPublicKey }) {
  const unavailable = { verifiedInstalled: false, installedVersion: null };
  try {
    const entry = await registry.resolve(publisher, videoWorkshopPluginId);
    if (!trustedPublicKey || entry?.runtimeReady !== true || ![target, "universal"].includes(entry.target)) return unavailable;
    const proof = path.join(entry.directory, proofDirectory);
    await assertDirectoryContents(entry.directory, [videoWorkshopDeclarationFile, proofDirectory]);
    await assertDirectoryContents(proof, ["release.json", "release.sig"]);
    const [manifestBytes, signature, bytes] = await Promise.all([
      readBounded(path.join(proof, "release.json"), 2 * 1024 * 1024),
      readBounded(path.join(proof, "release.sig"), 64),
      readBounded(path.join(entry.directory, videoWorkshopDeclarationFile), declaration.length),
    ]);
    const manifest = verifyDesktopPluginManifest({ manifestBytes, signature, trustedPublicKey, expected: entry });
    if (manifest.sha256 !== entry.sha256) return unavailable;
    assertVideoWorkshopDeclaration(manifest, bytes);
    // A replacement or uninstall may have committed while the files were being checked.
    const current = await registry.resolve(publisher, videoWorkshopPluginId);
    if (current?.directory !== entry.directory || current.runtimeReady !== true || current.sha256 !== entry.sha256 ||
        current.target !== entry.target || current.version !== entry.version) return unavailable;
    return { verifiedInstalled: true, installedVersion: entry.version };
  } catch {
    return unavailable;
  }
}
