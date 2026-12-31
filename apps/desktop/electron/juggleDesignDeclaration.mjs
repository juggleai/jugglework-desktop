import { createHash } from "node:crypto";

export const juggleDesignPluginId = "juggledesign";
export const juggleDesignVersion = "1.0.0";
export const juggleDesignDeclarationFile = "design.json";
const declaration = Buffer.from(JSON.stringify({ id: juggleDesignPluginId, version: juggleDesignVersion,
  schemaVersion: 1, capabilities: ["poster", "batch"] }));
const digest = createHash("sha256").update(declaration).digest("hex");
export const juggleDesignDeclaration = () => Buffer.from(declaration);

// Pin the inventory before downloading the ZIP, and check the actual bytes on disk.
export function assertJuggleDesignManifest(manifest) {
  const file = manifest.files?.[0];
  if (manifest.publisher !== "jugglework" || manifest.id !== juggleDesignPluginId ||
      manifest.version !== juggleDesignVersion || manifest.target !== "universal" ||
      !Array.isArray(manifest.files) || manifest.files.length !== 1 || file?.path !== juggleDesignDeclarationFile ||
      manifest.unpackedBytes !== declaration.length || file.bytes !== declaration.length || file.sha256 !== digest) {
    throw new Error("JUGGLE_DESIGN_PLUGIN_INVALID_DECLARATION");
  }
}

export function assertJuggleDesignDeclaration(manifest, bytes) {
  assertJuggleDesignManifest(manifest);
  if (!bytes || !declaration.equals(bytes)) throw new Error("JUGGLE_DESIGN_PLUGIN_INVALID_DECLARATION");
}
