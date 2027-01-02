import { createHash } from "node:crypto";
import { isUtf8 } from "node:buffer";

export const juggle3DPluginId = "juggle3d";
export const juggle3DVersion = "2.0.0";
export const soundPluginId = "workshop-sound";
export const soundVersion = "2.0.0";
export const soundGrants = Object.freeze(["media:audio", "voice:enroll"]);
export const musicPluginId = "workshop-music";
export const musicVersion = "2.2.1";
export const juggle3DDeclarationFile = "juggle3d.json";
export const workshopModules = Object.freeze(["studio.mjs", "parser.mjs"]);
export const workshopMaxManifest = 16 * 1024;
export const workshopMaxModule = 8 * 1024 * 1024;
export const workshopMaxArchive = 17 * 1024 * 1024;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

export const isWorkshopId = id => id === juggle3DPluginId ||
  (typeof id === "string" && /^workshop-[a-z][a-z0-9-]{0,47}$/.test(id));
export const isWorkshopVersion = value => typeof value === "string" && /^2\.(0|[1-9]\d{0,19})\.(0|[1-9]\d{0,19})$/.test(value);

export function newerWorkshopVersion(candidate, current) {
  if (!isWorkshopVersion(candidate) || !isWorkshopVersion(current)) return false;
  const [, minor, patch] = candidate.split(".").map(BigInt);
  const [, oldMinor, oldPatch] = current.split(".").map(BigInt);
  return minor > oldMinor || (minor === oldMinor && patch > oldPatch);
}

export function workshopDeclarationFile(id) {
  if (!isWorkshopId(id)) throw new Error("WORKSHOP_INVALID_DECLARATION");
  return id === juggle3DPluginId ? juggle3DDeclarationFile : "workshop.json";
}

// Issuing an official signature over these bytes is a capability grant. Neither
// catalog fields nor renderer-provided claims participate in the decision.
const standardGrants = Object.freeze(["directory:list", "game:assets", "media:model3d"]);
export function supportedWorkshopGrants(id, version) {
  if (id === musicPluginId) return [];
  if (id === soundPluginId) return version === soundVersion ? soundGrants : [];
  return standardGrants;
}
function encodeDeclaration(id, version, capabilities) {
  if (!isWorkshopId(id) || !isWorkshopVersion(version)) throw new Error("WORKSHOP_INVALID_DECLARATION");
  return Buffer.from(JSON.stringify({ id, version, schemaVersion: 2, abi: 1,
    modules: workshopModules, capabilities }));
}

export function workshopDeclaration(id, version, grants = []) {
  if (!Array.isArray(grants)) throw new Error("WORKSHOP_INVALID_DECLARATION");
  const ordered = supportedWorkshopGrants(id, version).filter(name => grants.includes(name));
  if (ordered.length !== grants.length) throw new Error("WORKSHOP_INVALID_DECLARATION");
  return encodeDeclaration(id, version, ordered);
}

// The signed grant list must exactly reproduce the declaration digest before
// downloading the ZIP. Existing grantless manifests need no new field.
function approvedDeclaration({ id, version, workshopGrants }, file) {
  const matches = bytes => file.bytes === bytes.length && file.sha256 === digest(bytes);
  if (id === juggle3DPluginId && workshopGrants === undefined) {
    const bytes = juggle3DDeclaration(version);
    if (matches(bytes)) return { bytes, grants: [...standardGrants] };
  }
  const bytes = workshopDeclaration(id, version, workshopGrants);
  if (!matches(bytes)) throw new Error("WORKSHOP_INVALID_DECLARATION");
  return { bytes, grants: workshopGrants ?? [] };
}

// Check the pinned declaration inventory before fetching the archive.
export function assertWorkshopManifest(manifest) {
  if (manifest.publisher !== "jugglework" || !isWorkshopId(manifest.id) ||
      !isWorkshopVersion(manifest.version) || manifest.target !== "universal" ||
      !Number.isSafeInteger(manifest.bytes) || manifest.bytes < 1 || manifest.bytes > workshopMaxArchive ||
      !Array.isArray(manifest.files) || manifest.files.length !== 3) {
    throw new Error("WORKSHOP_INVALID_DECLARATION");
  }
  const declarationFile = workshopDeclarationFile(manifest.id);
  const remaining = new Set([declarationFile, ...workshopModules]);
  let total = 0;
  for (const file of manifest.files) {
    if (!remaining.delete(file?.path) || !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > workshopMaxModule ||
        typeof file.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(file.sha256)) {
      throw new Error("WORKSHOP_INVALID_DECLARATION");
    }
    total += file.bytes;
  }
  if (manifest.unpackedBytes !== total) throw new Error("WORKSHOP_INVALID_DECLARATION");
  return approvedDeclaration(manifest, manifest.files.find(file => file.path === declarationFile));
}

export function assertWorkshopFiles(manifest, files) {
  const declaration = assertWorkshopManifest(manifest);
  if (files.size !== manifest.files.length) throw new Error("WORKSHOP_INVALID_FILE");
  for (const file of manifest.files) {
    const bytes = files.get(file.path);
    if (!bytes || bytes.length !== file.bytes || digest(bytes) !== file.sha256) throw new Error("WORKSHOP_INVALID_FILE");
    if (file.path === workshopDeclarationFile(manifest.id)) {
      if (!declaration.bytes.equals(bytes)) throw new Error("WORKSHOP_INVALID_DECLARATION");
    } else if (!isUtf8(bytes) || bytes.includes(0)) throw new Error("WORKSHOP_INVALID_MODULE");
  }
  return declaration.grants;
}

export const juggle3DDeclaration = (version = juggle3DVersion) => encodeDeclaration(juggle3DPluginId, version, ["text-to-3d", "image-to-3d"]);
export { workshopModules as juggle3DModules, workshopMaxModule as juggle3DMaxModule, workshopMaxArchive as juggle3DMaxArchive,
  workshopMaxManifest as juggle3DMaxManifest, isWorkshopVersion as isJuggle3DVersion, newerWorkshopVersion as newerJuggle3DVersion };
