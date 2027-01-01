import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { zipSync } from "fflate";
import { assertWorkshopFiles, workshopDeclaration, workshopDeclarationFile, workshopModules } from "../electron/juggle3DDeclaration.mjs";
import { createHash } from "node:crypto";

// Inputs are already bundled browser modules. Packaging never executes them.
export function buildWorkshopArchive(id, version, studio, parser = "export {};", capabilities = []) {
  const declaration = workshopDeclaration(id, version, capabilities);
  const files = { [workshopDeclarationFile(id)]: declaration, "studio.mjs": Buffer.from(studio), "parser.mjs": Buffer.from(parser) };
  const archive = Buffer.from(zipSync(files, { mtime: new Date(2000, 0, 1) }));
  const entries = Object.entries(files);
  assertWorkshopFiles({ publisher: "jugglework", id, version, target: "universal", bytes: archive.length,
    workshopGrants: capabilities,
    unpackedBytes: entries.reduce((total, [, data]) => total + data.length, 0),
    files: entries.map(([path, data]) => ({ path, bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") })) }, new Map(entries));
  return archive;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values: { id, version, dir, out, grant } } = parseArgs({ options: {
    grant: { type: "string", multiple: true },
    id: { type: "string" }, version: { type: "string" }, dir: { type: "string" }, out: { type: "string" },
  } });
  if (!id || !version || !dir || !out) throw Error("Required: --id <workshop-id> --version <2.x.y> --dir <modules> --out <new zip>");
  const [studio, parser] = await Promise.all(workshopModules.map(name => readFile(join(dir, name)).catch(error => {
    if (name === "parser.mjs" && error.code === "ENOENT") return undefined;
    throw error;
  })));
  await writeFile(out, buildWorkshopArchive(id, version, studio, parser, grant), { flag: "wx", mode: 0o600 });
}
