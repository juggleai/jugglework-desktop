/**
 * Regenerates templates/manifest.json from the templates on disk.
 *
 * Usage: node apps/desktop/scripts/juggleGameTemplateManifest.mjs
 *
 * Each template records where it came from so attribution and hash checks stay
 * reproducible. Bump the revision here when a template is re-copied upstream.
 */
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const templatesRoot = path.resolve(desktop, "../../modules/juggleGame/templates");

const provenance = {
  tidebreaker: { upstreamRevision: "bf90065fb7687a0f9a325a515c012502a5f17ba0", license: "Apache-2.0", orientation: "landscape", logic: false },
  "arkanoid-blocks": { upstreamRevision: "bf4e9e422c66", license: "MIT", orientation: "portrait", logic: false },
  "tilt-temple": { upstreamRevision: "bf4e9e422c66", license: "Apache-2.0", orientation: "portrait", logic: true },
  // Upstream kits ship without a card, so the copied scaffold carries one that
  // matches the JuggleWork project contract.
  "arcade-2d": { upstreamRevision: "bf4e9e422c66", upstreamPath: "templates/game-kits/arcade-2d", license: "Apache-2.0", kind: "kit", orientation: "portrait", logic: true },
};

async function walk(directory, prefix = "") {
  const names = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = prefix ? prefix + "/" + entry.name : entry.name;
    if (entry.isDirectory()) names.push(...await walk(path.join(directory, entry.name), name));
    else if (entry.isFile()) names.push(name);
  }
  return names.sort((a, b) => a.localeCompare(b));
}

const templates = [];
for (const entry of (await readdir(templatesRoot, { withFileTypes: true })).filter(item => item.isDirectory())) {
  const meta = provenance[entry.name];
  if (!meta) throw new Error("No provenance recorded for template " + entry.name);
  const card = JSON.parse(await readFile(path.join(templatesRoot, entry.name, "game.json"), "utf8"));
  const files = {};
  for (const name of await walk(path.join(templatesRoot, entry.name))) {
    files[name] = createHash("sha256").update(await readFile(path.join(templatesRoot, entry.name, name))).digest("hex");
  }
  templates.push({
    id: entry.name,
    title: typeof card.title === "string" ? card.title : entry.name,
    description: typeof card.description === "string" ? card.description : "",
    orientation: typeof card.orientation === "string" ? card.orientation : meta.orientation,
    kind: meta.kind ?? "template",
    logic: files["logic.js"] !== undefined,
    upstreamPath: meta.upstreamPath ?? "templates/games/" + entry.name,
    upstreamRevision: meta.upstreamRevision,
    license: meta.license,
    files,
  });
}

const manifest = {
  schemaVersion: 1,
  upstream: { repository: "https://github.com/nexu-io/opengame", license: "Apache-2.0" },
  templates,
};
await writeFile(path.join(templatesRoot, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log("Wrote " + templates.length + " templates to templates/manifest.json");
