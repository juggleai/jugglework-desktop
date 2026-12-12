import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createProjectStore } from "./projectStore.mjs";

/**
 * The workshop's file panel needs to name the files the preview ships without shipping the bytes:
 * a project can hold 32 MiB of art, and a listing that reads all of it would stall the panel.
 */
async function seeded() {
  const root = await mkdtemp(path.join(tmpdir(), "jugglegame-files-"));
  const store = await createProjectStore(root);
  const { project } = await store({ kind: "create", brief: "做一个躲障碍的小游戏" });
  return { root, store, project };
}

test("the listing names what the preview ships, with sizes and no bytes", async () => {
  const { root, store, project } = await seeded();
  const written = await store({
    kind: "write",
    id: project.id,
    revision: project.revision,
    files: [
      { name: "logic.js", content: "export const speed = 3;\n" },
      { name: "assets/logo.svg", content: "<svg xmlns=\"http://www.w3.org/2000/svg\"/>\n" },
      { name: "zzz.css", content: "body { margin: 0 }\n" },
    ],
  });

  const { listing } = await store({ kind: "files", id: written.project.id });
  const names = listing.map(entry => entry.name);

  // The entry page comes from the template, so it is listed beside what was just written.
  assert.ok(names.includes("index.html"));
  for (const name of ["logic.js", "assets/logo.svg", "zzz.css"]) assert.ok(names.includes(name), name);
  // Metadata, prose and dotfiles are not part of the preview, so they are not part of its listing.
  assert.ok(!names.includes("game.json"));
  assert.ok(!names.some(name => name.startsWith(".") || name.includes("/.")));

  const logic = listing.find(entry => entry.name === "logic.js");
  assert.deepEqual(Object.keys(logic).sort(), ["bytes", "name"]);
  assert.equal(logic.bytes, Buffer.byteLength("export const speed = 3;\n"));

  // One order, so the same project always renders the same tree.
  assert.deepEqual(names, [...names].sort());
  const again = await store({ kind: "files", id: written.project.id });
  assert.deepEqual(again.listing, listing);
  await rm(root, { recursive: true, force: true });
});

test("a listing follows the project, not the moment it was first read", async () => {
  const { root, store, project } = await seeded();
  const first = await store({ kind: "files", id: project.id });
  assert.ok(!first.listing.some(entry => entry.name === "added.js"));
  const written = await store({
    kind: "write",
    id: project.id,
    revision: project.revision,
    files: [{ name: "added.js", content: "console.log(1);\n" }],
  });
  const second = await store({ kind: "files", id: written.project.id });
  assert.ok(second.listing.some(entry => entry.name === "added.js"));
  await rm(root, { recursive: true, force: true });
});

test("a project that does not exist has no listing to leak", async () => {
  const { root, store } = await seeded();
  await assert.rejects(() => store({ kind: "files", id: "no-such-project" }), error => error.code === "GAME_NOT_FOUND");
  await assert.rejects(() => store({ kind: "files", id: "../../etc" }), error => error.code === "GAME_NOT_FOUND");
  await rm(root, { recursive: true, force: true });
});
