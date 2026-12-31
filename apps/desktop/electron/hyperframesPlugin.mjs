import { createHash } from "node:crypto";
import { prepareDeclaration, readDeclarationState } from "./desktopDeclarationPlugin.mjs";

export const hyperFramesPluginId = "hyperframes";
const declaration = '{"id":"hyperframes","protocol":1,"tool":"jugglework_hyperframes_render"}';
export const hyperFramesDeclaration = () => Buffer.from(declaration);

// Match canonical UTF-8 exactly, including rejection of duplicate keys.
export function assertHyperFramesDeclaration(manifest, bytes) {
  const file = manifest.files?.[0];
  if (manifest.publisher !== "jugglework" || manifest.id !== hyperFramesPluginId || manifest.target !== "universal" ||
      typeof manifest.version !== "string" || !/^\d{1,20}\.\d{1,20}\.\d{1,20}$/.test(manifest.version) ||
      !Array.isArray(manifest.files) || manifest.files.length !== 1 || file?.path !== "capability.json" ||
      !bytes || !hyperFramesDeclaration().equals(bytes) ||
      file.bytes !== bytes.length || manifest.unpackedBytes !== bytes.length ||
      file.sha256 !== createHash("sha256").update(bytes).digest("hex")) {
    throw new Error("HYPERFRAMES_PLUGIN_INVALID_DECLARATION");
  }
}

const spec = { id: hyperFramesPluginId, prefix: "HYPERFRAMES_PLUGIN", maxBytes: declaration.length, validate: assertHyperFramesDeclaration };
export const prepareHyperFramesInstallation = (directory, input) => prepareDeclaration(spec, directory, input);
export const readHyperFramesVerifiedState = options => readDeclarationState(spec, options);

// The embedded server captures this adapter once. Never cache installation rights.
export function gateHyperFramesRenderer(renderer, available) {
  let generation = new AbortController();
  async function invoke(method, args, caller) {
    const signal = AbortSignal.any([caller, generation.signal]);
    signal.throwIfAborted();
    if (!await available()) {
      if (method === "preflight") return false;
      throw new Error("DESKTOP_PLUGIN_NOT_INSTALLED");
    }
    signal.throwIfAborted();
    const result = await renderer[method](...args, signal);
    signal.throwIfAborted();
    return result;
  }
  return {
    available,
    invalidate() { generation.abort(); generation = new AbortController(); },
    preflight: signal => invoke("preflight", [], signal),
    previewVerified: (revision, signal) => invoke("previewVerified", [revision], signal),
    renderVerified: (revision, signal) => invoke("renderVerified", [revision], signal),
  };
}
