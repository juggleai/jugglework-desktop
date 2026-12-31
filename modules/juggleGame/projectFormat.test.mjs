import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createProjectStore, gameErrorCode, projectFormatVersion } from "./projectStore.mjs";

// The card on disk is the one thing an older build could damage: it knows how to
// read the current shape but not the fields a newer build added.
async function seeded() {
  const root = await mkdtemp(path.join(tmpdir(), "jugglegame-format-"));
  const store = await createProjectStore(root);
  const { project } = await store({ kind: "remix", title: "格式测试" });
  return { root, store, project, card: path.join(root, "JuggleGame/games", project.id, "game.json") };
}

async function setFormat(card, version) {
  const parsed = JSON.parse(await readFile(card, "utf8"));
  parsed.schemaVersion = version;
  await writeFile(card, JSON.stringify(parsed));
}

// Touching the card from outside changes the revision, so every attempt below
// starts from a fresh open, the way the app would.
async function reopenedFromNewerApp(root, store, id) {
  const card = path.join(root, "JuggleGame/games", id, "game.json");
  await setFormat(card, projectFormatVersion + 1);
  return { card, project: (await store({ kind: "open", id })).project };
}

test("a card from the current format carries no version, and that means current", async () => {
  const { root, store, project, card } = await seeded();
  const parsed = JSON.parse(await readFile(card, "utf8"));
  assert.equal(parsed.schemaVersion, undefined, "a card only gets a version when a build changes the shape");
  assert.equal((await store({ kind: "open", id: project.id })).project.readOnly, undefined);
  await rm(root, { recursive: true, force: true });
});

test("a card from a newer app opens read-only instead of being refused outright", async () => {
  const { root, store, project, card } = await seeded();
  await setFormat(card, projectFormatVersion + 1);
  const before = await readFile(card, "utf8");

  const { project: opened } = await store({ kind: "open", id: project.id });
  assert.equal(opened.readOnly, true);
  assert.equal(opened.formatVersion, projectFormatVersion + 1);
  assert.equal(opened.title, project.title, "the card is still readable");
  assert.equal(await readFile(card, "utf8"), before, "opening writes nothing");
  await rm(root, { recursive: true, force: true });
});

test("a newer format is refused by every write, with a code to branch on", async () => {
  const { root, store, project } = await seeded();
  const { card, project: opened } = await reopenedFromNewerApp(root, store, project.id);
  const before = await readFile(card, "utf8");

  const attempts = [
    () => store({ kind: "write", id: project.id, revision: opened.revision, files: [{ name: "logic.js", content: "// x" }] }),
    () => store({ kind: "meta", id: project.id, revision: opened.revision, title: "改个名" }),
    () => store({ kind: "tune", id: project.id, revision: opened.revision, speed: 1.4 }),
    () => store({ kind: "bind", id: project.id, revision: opened.revision, sessionId: "session-12345678" }),
    () => store({ kind: "status", id: project.id, revision: opened.revision, status: "ready" }),
  ];
  for (const attempt of attempts) {
    await assert.rejects(attempt, /工程由更高版本写入/);
    await assert.rejects(attempt, error => error.code === "GAME_FORMAT_TOO_NEW");
  }
  assert.equal(await readFile(card, "utf8"), before, "a refusal leaves the card exactly as it was");
  await rm(root, { recursive: true, force: true });
});

test("a newer format still exports, because reading it is safe", async () => {
  const { root, store, project } = await seeded();
  const { project: opened } = await reopenedFromNewerApp(root, store, project.id);
  await store({ kind: "validate", id: project.id });
  const current = (await store({ kind: "open", id: project.id })).project;
  const exported = await store({ kind: "export", id: project.id, revision: current.revision, confirmExternal: true });
  assert.ok(exported.payload.length > 0, "a project we can read is a project a person can still play");
  assert.equal((await store({ kind: "open", id: project.id })).project.readOnly, true);
  await rm(root, { recursive: true, force: true });
});

test("a card from the current format stays writable and keeps its revision contract", async () => {
  const { root, store, project } = await seeded();
  const written = await store({
    kind: "write", id: project.id, revision: project.revision,
    files: [{ name: "logic.js", content: "export const ok = true;\n" }],
  });
  assert.equal(written.project.readOnly, undefined);
  assert.equal(written.project.formatVersion, undefined);
  assert.equal(JSON.parse(await readFile(path.join(root, "JuggleGame/games", project.id, "game.json"), "utf8")).schemaVersion, undefined);
  await rm(root, { recursive: true, force: true });
});

test("the refusal is a stable code, not prose the caller has to match", () => {
  assert.equal(gameErrorCode("工程由更高版本写入（格式 v9），当前应用只能读取，不能覆盖"), "GAME_FORMAT_TOO_NEW");
  assert.equal(gameErrorCode("工程已被修改，请重新打开"), "GAME_REVISION_CONFLICT");
});
