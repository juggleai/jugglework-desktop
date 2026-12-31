import { createHash } from "node:crypto";
import { prepareDeclaration, readDeclarationState } from "./desktopDeclarationPlugin.mjs";

export const videoWorkshopPluginId = "jugglemotion";
export const videoWorkshopPluginName = "视频动效工坊";
export const videoWorkshopDeclarationFile = "capability.json";
const publisher = "jugglework";
const legacy = Buffer.from('{"schemaVersion":1,"capability":"jugglemotion"}\n');
const declaration = Buffer.from('{"schemaVersion":2,"capabilities":["jugglemotion","hyperframes"]}\n');
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

export const videoWorkshopDeclaration = () => Buffer.from(declaration);

// Each schema has one canonical declaration, no entry points, permissions, extra fields or files.
export function assertVideoWorkshopDeclaration(manifest, bytes) {
  const file = manifest.files?.[0];
  if (manifest.publisher !== publisher || manifest.id !== videoWorkshopPluginId ||
      typeof manifest.target !== "string" || manifest.target !== manifest.target.trim() ||
      !/^(?:universal|(?:darwin|win32|linux)-(?:arm64|x64))$/.test(manifest.target) ||
      typeof manifest.version !== "string" || manifest.version !== manifest.version.trim() ||
      !/^\d{1,20}\.\d{1,20}\.\d{1,20}$/.test(manifest.version) ||
      !Array.isArray(manifest.files) || manifest.files.length !== 1 || file?.path !== videoWorkshopDeclarationFile ||
      file.bytes !== bytes?.length || manifest.unpackedBytes !== bytes?.length ||
      !bytes || (!declaration.equals(bytes) && !legacy.equals(bytes)) || file.sha256 !== sha256(bytes)) {
    throw new Error("VIDEO_WORKSHOP_PLUGIN_INVALID_DECLARATION");
  }
  return declaration.equals(bytes) ? { includesHyperFrames: true } : {};
}

const spec = { id: videoWorkshopPluginId, prefix: "VIDEO_WORKSHOP_PLUGIN", maxBytes: declaration.length, validate: assertVideoWorkshopDeclaration };
export const prepareVideoWorkshopInstallation = (directory, input) => prepareDeclaration(spec, directory, input);
export const readVideoWorkshopVerifiedState = options => readDeclarationState(spec, options);
