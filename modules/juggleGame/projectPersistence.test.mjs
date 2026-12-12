import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createProjectStore } from "./projectStore.mjs";

// Disabling the extension, revoking a folder grant, upgrading or rolling back all
// end the same way for the data: a new process opens the same workspace root and
// finds the projects where they were. Nothing lives in a global store.
const workspace = () => mkdtemp(path.join(tmpdir(), "jugglegame-persist-"));

test("a project survives the app that made it: new store, same root, same evidence", async () => {
  const root = await workspace();
  const first = await createProjectStore(root);
  const created = await first({ kind: "create", brief: "做一个弹跳的小球" });
  await first({ kind: "validate", id: created.project.id });
  await first({ kind: "bind", id: created.project.id, sessionId: "session-abcdefgh", revision: (await first({ kind: "open", id: created.project.id })).project.revision });
  const before = (await first({ kind: "open", id: created.project.id })).project;

  // A different process: the store is rebuilt from the directory alone.
  const second = await createProjectStore(root);
  const after = (await second({ kind: "open", id: created.project.id })).project;
  assert.equal(after.id, before.id);
  assert.equal(after.title, before.title);
  assert.equal(after.sessionId, "session-abcdefgh", "the bound conversation survives");
  assert.equal(after.revision, before.revision, "the tree is untouched by merely reopening it");
  assert.equal(after.checks?.validate?.ok, true, "evidence survives as evidence");
  assert.equal((await second({ kind: "list" })).projects.length, 1);
  await rm(root, { recursive: true, force: true });
});

test("state is per workspace, so a second workspace starts empty", async () => {
  const root = await workspace();
  const other = await workspace();
  const first = await createProjectStore(root);
  await first({ kind: "create", brief: "做一个翻牌游戏" });
  const second = await createProjectStore(other);
  assert.deepEqual((await second({ kind: "list" })).projects, []);
  assert.equal((await first({ kind: "list" })).projects.length, 1);
  await rm(root, { recursive: true, force: true });
  await rm(other, { recursive: true, force: true });
});

test("a card written by an older build still opens and edits after an upgrade", async () => {
  const root = await workspace();
  const store = await createProjectStore(root);
  const { project } = await store({ kind: "remix", title: "回滚测试" });
  const card = path.join(root, "JuggleGame/games", project.id, "game.json");
  const parsed = JSON.parse(await readFile(card, "utf8"));
  delete parsed.schemaVersion;
  await writeFile(card, JSON.stringify(parsed, null, 2));

  const opened = (await store({ kind: "open", id: project.id })).project;
  assert.equal(opened.readOnly, undefined, "no version means the current format, not a future one");
  const written = await store({
    kind: "write", id: project.id, revision: opened.revision,
    files: [{ name: "logic.js", content: "export const rolledBack = true;\n" }],
  });
  assert.ok(written.project.revision);
  assert.equal(JSON.parse(await readFile(card, "utf8")).schemaVersion, undefined, "editing does not add fields the card never had");
  await rm(root, { recursive: true, force: true });
});
