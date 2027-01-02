import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { verifyDesktopPluginManifest } from "./desktopPluginPackage.mjs";
import { assertWorkshopFiles, isWorkshopId, isWorkshopVersion, workshopDeclarationFile, workshopMaxManifest,
  workshopModules, juggle3DPluginId, supportedWorkshopGrants } from "./juggle3DDeclaration.mjs";

export { juggle3DDeclaration, juggle3DPluginId, juggle3DVersion, workshopDeclaration, isWorkshopId } from "./juggle3DDeclaration.mjs";

const publisher = "jugglework";
const proof = ".runtime-proof";
const contents = id => [workshopDeclarationFile(id), ...workshopModules];

async function checkDirectory(directory, names) {
  if (!(await lstat(directory)).isDirectory()) throw new Error("WORKSHOP_INVALID_DIRECTORY");
  const actual = await readdir(directory);
  if (actual.length !== names.length || !names.every(name => actual.includes(name))) {
    throw new Error("WORKSHOP_INVALID_DIRECTORY");
  }
}

async function readBounded(file, limit) {
  const before = await lstat(file);
  const matches = info => info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= limit &&
    info.size === before.size && info.ino === before.ino && info.dev === before.dev;
  if (!matches(before)) throw new Error("WORKSHOP_INVALID_FILE");
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (!matches(await handle.stat())) throw new Error("WORKSHOP_INVALID_FILE");
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error("WORKSHOP_INVALID_FILE");
      offset += bytesRead;
    }
    if (!matches(await lstat(file))) throw new Error("WORKSHOP_INVALID_FILE");
    return bytes;
  } finally { await handle.close(); }
}

async function readFiles(directory, manifest) {
  const files = new Map();
  for (const file of manifest.files) {
    files.set(file.path, await readBounded(path.join(directory, file.path), file.bytes));
  }
  return { files, capabilities: assertWorkshopFiles(manifest, files) };
}

export async function prepareWorkshopInstallation(directory, input) {
  const manifest = verifyDesktopPluginManifest(input);
  await checkDirectory(directory, contents(manifest.id));
  await readFiles(directory, manifest);
  const proofDir = path.join(directory, proof);
  await mkdir(proofDir, { mode: 0o700 });
  await writeFile(path.join(proofDir, "release.json"), input.manifestBytes, { flag: "wx", mode: 0o600 });
  await writeFile(path.join(proofDir, "release.sig"), input.signature, { flag: "wx", mode: 0o600 });
  return true;
}

async function readInstallation(entry, trustedPublicKey) {
  if (!trustedPublicKey || entry?.publisher !== publisher || !isWorkshopId(entry.id) || entry.runtimeReady !== true ||
      !isWorkshopVersion(entry.version) || entry.target !== "universal") throw new Error("DESKTOP_PLUGIN_NOT_INSTALLED");
  const directory = entry.directory;
  const proofDir = path.join(directory, proof);
  await checkDirectory(directory, [...contents(entry.id), proof]);
  await checkDirectory(proofDir, ["release.json", "release.sig"]);
  const manifestBytes = await readBounded(path.join(proofDir, "release.json"), workshopMaxManifest);
  const signature = await readBounded(path.join(proofDir, "release.sig"), 64);
  const manifest = verifyDesktopPluginManifest({ expected: entry, manifestBytes, signature, trustedPublicKey });
  if (manifest.sha256 !== entry.sha256) throw new Error("WORKSHOP_INVALID_DIGEST");
  return readFiles(directory, manifest);
}

// Installation holds the registry's single-writer queue. Verify the final
// destination without resolving it or exposing the inactive package's bytes.
export async function verifyWorkshopInstallation(entry, trustedPublicKey) {
  await readInstallation(entry, trustedPublicKey);
}

async function verified({ registry, trustedPublicKey }, id, version = undefined) {
  if (!isWorkshopId(id)) throw new Error("DESKTOP_PLUGIN_INVALID_ARGUMENT");
  const entry = { ...await registry.resolve(publisher, id) };
  if (entry.id !== id || (version !== undefined && (entry.version !== version || entry.enabled !== true))) {
    throw new Error("DESKTOP_PLUGIN_NOT_INSTALLED");
  }
  const verifiedFiles = await readInstallation(entry, trustedPublicKey);
  const current = await registry.resolve(publisher, id);
  if (!current || ["publisher", "id", "directory", "sha256", "version", "target", "runtimeReady", "enabled"].some(
    field => entry[field] !== current[field])) throw new Error("DESKTOP_PLUGIN_NOT_INSTALLED");
  return { entry, ...verifiedFiles };
}

export async function readWorkshopVerifiedState(options, id) {
  try {
    const { entry, capabilities } = await verified(options, id);
    return { id, verifiedInstalled: true, installedVersion: entry.version, enabled: entry.enabled === true,
      ...(entry.enabled === true && capabilities.length ? { capabilities } : {}) };
  } catch {
    return { id, verifiedInstalled: false, installedVersion: null, enabled: false };
  }
}

/** @returns {Promise<Buffer>} Only return the very bytes checked in this call. */
export async function readWorkshopModule(options, id, version, name) {
  if (!isWorkshopId(id) || !isWorkshopVersion(version) || !workshopModules.includes(name)) throw new Error("DESKTOP_PLUGIN_INVALID_ARGUMENT");
  const { files } = await verified(options, id, version).catch(() => { throw new Error("DESKTOP_PLUGIN_NOT_INSTALLED"); });
  return files.get(name);
}

export function createWorkshopSetEnabledHandler({ authorize, getOptions }) {
  return async (event, pluginId, enabled) => {
    if (!isWorkshopId(pluginId) || typeof enabled !== "boolean") throw new Error("DESKTOP_PLUGIN_INVALID_ARGUMENT");
    const check = async () => {
      if (await authorize(event, true) === false) throw new Error("DESKTOP_PLUGIN_POLICY_DENIED");
    };
    await check();
    const options = getOptions(pluginId);
    const status = await verified(options, pluginId).catch(() => null);
    if (!status) throw new Error("DESKTOP_PLUGIN_NOT_INSTALLED");
    await options.registry.setWorkshopEnabled(status.entry, enabled, check);
  };
}

// Legacy callers have no ID parameter. Never infer a 3D grant from another workshop.
export async function prepareJuggle3DInstallation(directory, input) {
  if (input.expected?.id !== juggle3DPluginId) throw new Error("WORKSHOP_INVALID_DECLARATION");
  return prepareWorkshopInstallation(directory, input);
}
export async function verifyJuggle3DInstallation(entry, trustedPublicKey) {
  if (entry?.id !== juggle3DPluginId) throw new Error("DESKTOP_PLUGIN_NOT_INSTALLED");
  return verifyWorkshopInstallation(entry, trustedPublicKey);
}
export async function readJuggle3DVerifiedState(options) {
  const { verifiedInstalled, installedVersion, enabled } = await readWorkshopVerifiedState(options, juggle3DPluginId);
  return { verifiedInstalled, installedVersion, enabled };
}
export const readJuggle3DModule = (options, version, name) => readWorkshopModule(options, juggle3DPluginId, version, name);
export function createJuggle3DSetEnabledHandler(options) {
  const toggle = createWorkshopSetEnabledHandler(options);
  return async (event, id, enabled) => {
    if (id !== juggle3DPluginId) throw new Error("DESKTOP_PLUGIN_INVALID_ARGUMENT");
    return toggle(event, id, enabled);
  };
}

export async function workshopCapabilityAllowed(readPolicy, readStatus, id, version, capability) {
  try {
    if (!isWorkshopId(id) || !isWorkshopVersion(version) || !supportedWorkshopGrants(id, version).includes(capability)) return false;
    const policy = await readPolicy();
    if (!policy || policy.allowBuiltInExtensions === false) return false;
    const status = await readStatus(id);
    return status?.verifiedInstalled === true && status.id === id && status.enabled === true &&
      status.installedVersion === version && Array.isArray(status.capabilities) && status.capabilities.includes(capability);
  } catch {
    return false;
  }
}
