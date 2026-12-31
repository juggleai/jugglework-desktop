import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { zipSync } from "fflate";
import { videoWorkshopDeclaration, videoWorkshopDeclarationFile } from "../electron/videoWorkshopPlugin.mjs";

export function buildVideoWorkshopPluginArchive() {
  return Buffer.from(zipSync({ [videoWorkshopDeclarationFile]: videoWorkshopDeclaration() }, { mtime: new Date(2000, 0, 1) }));
}

async function main() {
  const { values: { out } } = parseArgs({ options: { out: { type: "string" } } });
  if (!out) throw new Error("Required: --out <new package.zip>; recommended signing target: universal");
  await writeFile(out, buildVideoWorkshopPluginArchive(), { flag: "wx", mode: 0o600 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
