import { createHash } from "node:crypto";
import { lstat, mkdir, open, writeFile } from "node:fs/promises";
import path from "node:path";
import { verifyDesktopPluginManifest } from "./desktopPluginPackage.mjs";

export const juggleGamePluginId = "jugglegame";
const publisher = "jugglework";
const proofDirectory = ".runtime-proof";
export const juggleGameReleaseFiles = Object.freeze(["manifest.json", "service.mjs", "LICENSE", "NOTICE.txt", "SKILL.md"]);
const maxFileBytes = 4 * 1024 * 1024;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

function inventory(manifest) {
  const { files } = manifest;
  if (!Array.isArray(files) || files.length !== juggleGameReleaseFiles.length ||
      !juggleGameReleaseFiles.every(name => files.some(file => file?.path === name)) ||
      files.some(file => !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > maxFileBytes ||
        typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256))) {
    throw new Error("JUGGLEGAME_PLUGIN_INVALID_INVENTORY");
  }
  return files;
}

async function readBounded(file, max) {
  if (!(await lstat(file)).isFile()) throw new Error("JUGGLEGAME_PLUGIN_INVALID_FILE");
  const handle = await open(file, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > max) throw new Error("JUGGLEGAME_PLUGIN_INVALID_FILE");
    const buffer = Buffer.alloc(info.size + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== info.size) throw new Error("JUGGLEGAME_PLUGIN_INVALID_FILE");
    return buffer.subarray(0, bytesRead);
  } finally { await handle.close(); }
}

function verifyResourcesManifest(bytes, files) {
  const resources = JSON.parse(bytes.toString("utf8"));
  const bundled = ["service.mjs", "LICENSE", "NOTICE.txt"];
  if (resources?.version !== 3 || resources.entry !== "service.mjs" ||
      !Array.isArray(resources.templates) || resources.templates.length !== 0 ||
      Object.keys(resources.files ?? {}).length !== bundled.length ||
      !bundled.every(name => resources.files[name] === files.find(file => file.path === name).sha256)) {
    throw new Error("JUGGLEGAME_PLUGIN_INVALID_RESOURCES");
  }
}

/** Register only for the downloaded runtime; packaged desktop retains its bundled service. */
export async function prepareJuggleGameInstallation(directory, { expected, manifestBytes, signature, trustedPublicKey }) {
  if (expected.publisher !== publisher || expected.id !== juggleGamePluginId) return false;
  const files = inventory(verifyDesktopPluginManifest({ expected, manifestBytes, signature, trustedPublicKey }));
  verifyResourcesManifest(await readBounded(path.join(directory, "manifest.json"), maxFileBytes), files);
  const proof = path.join(directory, proofDirectory);
  await mkdir(proof, { mode: 0o700 });
  await writeFile(path.join(proof, "release.json"), manifestBytes, { flag: "wx", mode: 0o600 });
  await writeFile(path.join(proof, "release.sig"), signature, { flag: "wx", mode: 0o600 });
  return true;
}

/** Resolve only from the host-owned local registry; no renderer paths or bundled fallback. */
export async function resolveInstalledJuggleGame({ registry, target, trustedPublicKey }) {
  const entry = await registry.resolve(publisher, juggleGamePluginId);
  if (entry?.runtimeReady !== true) throw Object.assign(new Error("Install Game Workshop in Extensions first."), {
    code: "GAME_PLUGIN_NOT_INSTALLED",
  });
  if (![target, "universal"].includes(entry.target)) throw new Error("JUGGLEGAME_PLUGIN_RELEASE_MISMATCH");
  const proof = path.join(entry.directory, proofDirectory);
  if (!(await lstat(proof)).isDirectory()) throw new Error("JUGGLEGAME_PLUGIN_INVALID_PROOF");
  const [manifestBytes, signature] = await Promise.all([
    readBounded(path.join(proof, "release.json"), 2 * 1024 * 1024),
    readBounded(path.join(proof, "release.sig"), 64),
  ]);
  const manifest = verifyDesktopPluginManifest({ expected: entry, manifestBytes, signature, trustedPublicKey });
  if (manifest.sha256 !== entry.sha256) throw new Error("JUGGLEGAME_PLUGIN_RELEASE_MISMATCH");
  const files = inventory(manifest);
  for (const file of files) {
    const bytes = await readBounded(path.join(entry.directory, file.path), maxFileBytes);
    if (bytes.length !== file.bytes || digest(bytes) !== file.sha256) throw new Error("JUGGLEGAME_PLUGIN_ASSET_MISMATCH");
    if (file.path === "manifest.json") verifyResourcesManifest(bytes, files);
  }
  return { ...entry, servicePath: path.join(entry.directory, "service.mjs") };
}

/** The callback is supplied by main and resolves from the host-owned signed registry. */
export async function requireInstalledJuggleGameService(resolveInstalledService) {
  if (typeof resolveInstalledService !== "function") {
    throw Object.assign(new Error("The downloaded Game Workshop runtime is not configured."), { code: "GAME_BRIDGE_UNAVAILABLE" });
  }
  try {
    const installed = await resolveInstalledService();
    if (typeof installed?.servicePath !== "string" || !path.isAbsolute(installed.servicePath)) {
      throw new Error("JUGGLEGAME_PLUGIN_INVALID_ENTRY");
    }
    return installed.servicePath;
  } catch (error) {
    if (error?.code === "GAME_PLUGIN_NOT_INSTALLED") throw error;
    throw Object.assign(new Error("The downloaded Game Workshop package could not be verified.", { cause: error }), {
      code: "GAME_PLUGIN_INVALID_PACKAGE",
    });
  }
}
