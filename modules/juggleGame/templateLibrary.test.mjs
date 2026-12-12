import assert from "node:assert/strict";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { readTemplateManifest, resolveTemplate, verifyTemplates } from "./templateLibrary.mjs";

const source = path.join(path.dirname(fileURLToPath(import.meta.url)), "templates");

async function copy() {
  const root = await mkdtemp(path.join(tmpdir(), "jugglegame-templates-"));
  await cp(source, root, { recursive: true });
  return root;
}

test("the shipped template manifest verifies", async () => {
  const manifest = await readTemplateManifest(source);
  assert.equal(await verifyTemplates(source, manifest), true);
  assert.deepEqual(manifest.templates.map(entry => entry.id).sort(), ["arcade-2d", "arkanoid-blocks", "tidebreaker", "tilt-temple"]);
  assert.equal(manifest.templates.find(entry => entry.id === "arcade-2d").kind, "kit");
  assert.equal(manifest.templates.find(entry => entry.id === "tidebreaker").kind, "template");
});

test("a modified template file fails verification", async () => {
  const root = await copy();
  try {
    const manifest = await readTemplateManifest(root);
    await writeFile(path.join(root, "tilt-temple", "logic.js"), "export const hacked = true;\n");
    await assert.rejects(() => verifyTemplates(root, manifest), /哈希不符/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("an unrecorded file fails verification", async () => {
  const root = await copy();
  try {
    const manifest = await readTemplateManifest(root);
    await writeFile(path.join(root, "tilt-temple", "extra.js"), "1\n");
    await assert.rejects(() => verifyTemplates(root, manifest), /未登记文件/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("template ids are resolved only through the manifest", async () => {
  const manifest = await readTemplateManifest(source);
  const { entry, directory } = await resolveTemplate(source, manifest, "tilt-temple");
  assert.equal(entry.id, "tilt-temple");
  assert.equal(directory, path.join(source, "tilt-temple"));
  await assert.rejects(() => resolveTemplate(source, manifest, "../games/tidebreaker"), /模板不存在/);
});
