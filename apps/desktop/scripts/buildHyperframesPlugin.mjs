import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { zipSync } from "fflate";

export const hyperframesId = "hyperframes";
const declaration = Buffer.from(JSON.stringify({ id: hyperframesId, protocol: 1, tool: "jugglework_hyperframes_render" }));

export function buildHyperframesPluginArchive() {
  return Buffer.from(zipSync({ "capability.json": declaration }, { mtime: new Date(2000, 0, 1) }));
}

export function assertHyperframesDeclaration(manifest, bytes) {
  if (manifest.publisher !== "jugglework" || manifest.id !== hyperframesId || manifest.target !== "universal" ||
      manifest.files.length !== 1 || manifest.files[0].path !== "capability.json" || !bytes || !declaration.equals(bytes)) {
    throw new Error("Invalid universal hyperframes declaration");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values: { out } } = parseArgs({ options: { out: { type: "string" } } });
  if (!out) throw new Error("Required: --out <new package.zip>; signing target: universal");
  await writeFile(out, buildHyperframesPluginArchive(), { flag: "wx", mode: 0o600 });
}
