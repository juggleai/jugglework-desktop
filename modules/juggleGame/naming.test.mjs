import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Pre-rename identifiers may only survive where they are attribution or a
// compatibility mapping. Everything else must use the jugglegame naming.
const allowed = [
  "apps/app/src/app/legacy-names.ts",
  "apps/desktop/electron/jugglegame-legacy-names.mjs",
  "modules/juggleGame/NOTICE.txt",
  "modules/juggleGame/LICENSE",
  "docs/jugglegame-desktop-plugin.md",
  "docs/jugglegame-integration-gap.md",
  "modules/juggleGame/templates/manifest.json",
  "apps/desktop/scripts/juggleGameTemplateManifest.mjs",
  "openspec/changes/add-jugglegame-ai-studio/",
  "openspec/specs/desktop-opengame/",
];

const scanned = [
  "apps/app/src",
  "apps/app/tests",
  "apps/desktop/electron",
  "apps/desktop/scripts",
  "modules",
  "packages/types/src",
];

const skipDirectory = name => ["node_modules", "dist", "build", "resources", ".git"].includes(name);
const pattern = /opengame|openGame|OpenGame/;

async function* files(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (skipDirectory(entry.name)) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (entry.isFile()) yield full;
  }
}

test("no pre-rename identifier survives outside the allowlist", async () => {
  const offenders = [];
  for (const relative of scanned) {
    for await (const file of files(path.join(repo, relative))) {
      const name = path.relative(repo, file).split(path.sep).join("/");
      if (allowed.some(prefix => name === prefix || name.startsWith(prefix))) continue;
      // Test files assert the migration itself, so they name the legacy values.
      if (/\.test\./.test(name)) continue;
      if (!/\.(?:m?[jt]sx?|json|yml|yaml|css|html)$/.test(name)) continue;
      const text = await readFile(file, "utf8");
      const hit = pattern.exec(text);
      if (hit) offenders.push(`${name}: ${hit[0]}`);
    }
  }
  assert.deepEqual(offenders, []);
});
