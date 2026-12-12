import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { createProjectStore } from "./projectStore.mjs";

const run = promisify(execFile);
/** Windows junctions point at a directory without needing elevation, so the row still runs here. */
const junction = (link, target) => run("cmd", ["/c", "mklink", "/J", link, target]);

/**
 * One file per row of the security matrix, so a refusal that regresses has a
 * name. Each row asserts the refusal *and* that nothing was written: a rejected
 * request that still left a file behind is not a refusal.
 */
async function seeded() {
  const root = await mkdtemp(path.join(tmpdir(), "jugglegame-security-"));
  const store = await createProjectStore(root);
  const { project } = await store({ kind: "create", brief: "做一个躲障碍的小游戏" });
  return { root, store, project, dir: path.join(root, "JuggleGame/games", project.id) };
}

const write = (store, project, files, extra = {}) =>
  store({ kind: "write", id: project.id, revision: project.revision, files, ...extra });

test("a project from one workspace does not exist in another", async () => {
  const a = await seeded();
  const otherRoot = await mkdtemp(path.join(tmpdir(), "jugglegame-security-b-"));
  const b = await createProjectStore(otherRoot);
  await assert.rejects(() => b({ kind: "open", id: a.project.id }), error => error.code === "GAME_NOT_FOUND");
  await assert.rejects(() => b({ kind: "write", id: a.project.id, revision: a.project.revision, files: [{ name: "x.js", content: "x" }] }), error => error.code === "GAME_NOT_FOUND");
  await assert.rejects(() => b({ kind: "export", id: a.project.id, revision: a.project.revision }), error => error.code === "GAME_NOT_FOUND");
  assert.deepEqual((await b({ kind: "list" })).projects, []);
  await rm(a.root, { recursive: true, force: true });
  await rm(otherRoot, { recursive: true, force: true });
});

test("a guessed conversation id binds nothing and answers nothing", async () => {
  const { root, store, project } = await seeded();
  for (const sessionId of ["", "short", "../escape", "has space", "x".repeat(129)]) {
    await assert.rejects(
      () => store({ kind: "bind", id: project.id, revision: project.revision, sessionId }),
      error => error.code === "GAME_SESSION_INVALID",
    );
  }
  assert.equal((await store({ kind: "bound", sessionId: "another-session" })).projectId, undefined);
  // Another project's conversation is not this project's.
  const second = await store({ kind: "create", brief: "做一个翻牌游戏" });
  await store({ kind: "bind", id: second.project.id, revision: second.project.revision, sessionId: "session-other-1234" });
  assert.equal((await store({ kind: "bound", sessionId: "session-other-1234" })).projectId, second.project.id);
  assert.notEqual((await store({ kind: "bound", sessionId: "session-other-1234" })).projectId, project.id);
  await rm(root, { recursive: true, force: true });
});

test("path traversal is refused in every spelling a URL or a shell could produce", async () => {
  const { root, store, project, dir } = await seeded();
  const names = [
    "../escape.js", "..\\escape.js", "/etc/passwd", "C:/Windows/win.ini", "\\\\server\\share\\x.js",
    "a/../../b.js", "a\\..\\..\\b.js", ".hidden.js",
    "dir/.hidden/x.js", "", " ", "game.json", ".jugglework-evidence.json", "design/plan.md",
  ];
  for (const name of names) {
    await assert.rejects(() => write(store, project, [{ name, content: "x" }]), undefined, name);
  }
  await assert.rejects(() => store({ kind: "file", id: project.id, path: "../game.json" }));
  await assert.rejects(() => store({ kind: "file", id: project.id, path: "C:/Windows/win.ini" }));
  await assert.rejects(() => write(store, project, [], { deletePaths: ["../game.json"] }));
  await assert.rejects(() => write(store, project, [], { deletePaths: ["game.json"] }), /元数据/);
  // Nothing escaped the project directory.
  await assert.rejects(() => readFile(path.join(root, "escape.js")), /ENOENT/);
  await assert.rejects(() => readFile(path.join(root, "JuggleGame/escape.js")), /ENOENT/);
  assert.ok(dir);
  await rm(root, { recursive: true, force: true });
});

test("an encoded traversal spelling is a plain filename, never a decoded path", async () => {
  const { root, store, project, dir } = await seeded();
  // The store never decodes names, so these land inside the project as literally
  // named files. The assertion that matters is that nothing appears outside it.
  await write(store, project, [{ name: "%2e%2e%2fescape.js", content: "x" }]);
  assert.equal(await readFile(path.join(dir, "%2e%2e%2fescape.js"), "utf8"), "x");
  await assert.rejects(() => readFile(path.join(root, "escape.js")), /ENOENT/);
  await assert.rejects(() => readFile(path.join(root, "JuggleGame/%2e%2e%2fescape.js")), /ENOENT/);
  await rm(root, { recursive: true, force: true });
});

test("a template id cannot address anything but a manifest entry", async () => {
  const { root, store } = await seeded();
  for (const templateId of ["../templates", "../../etc", "arcade-2d/../tidebreaker", "arcade-2d/", "unknown-kit", ""]) {
    await assert.rejects(() => store({ kind: "remix", title: "x", templateId }), undefined, templateId);
  }
  await rm(root, { recursive: true, force: true });
});

test("a symlinked file or project directory is read as a link, not followed", async t => {
  const { root, store, project, dir } = await seeded();
  const outside = await mkdtemp(path.join(tmpdir(), "jugglegame-outside-"));
  const secret = path.join(outside, "secret.js");
  await writeFile(secret, "export const secret = true;\n");

  let linked = "";
  try {
    await symlink(secret, path.join(dir, "linked.js"), "file");
    linked = "linked.js";
  } catch {
    // Windows without developer mode cannot create symlinks; a junction needs no elevation.
    try {
      await junction(path.join(dir, "linked-dir"), outside);
      linked = "linked-dir/secret.js";
    } catch {
      t.skip("this machine can create neither a symlink nor a junction");
    }
  }
  if (!linked) {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
    return;
  }

  await assert.rejects(
    () => store({ kind: "file", id: project.id, path: linked }),
    error => error.code === "GAME_PROJECT_UNREADABLE",
  );
  // The link is refused at the tree walk too, so no revision can ever be computed
  // over content that lives outside the project.
  await assert.rejects(
    () => store({ kind: "open", id: project.id }),
    /项目包含链接文件/,
  );
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

test("oversized writes are refused by count, by batch and by single file", async () => {
  const { root, store, project } = await seeded();
  const many = Array.from({ length: 201 }, (_, index) => ({ name: "f" + index + ".js", content: "x" }));
  await assert.rejects(() => write(store, project, many), error => error.code === "GAME_FILE_REJECTED");
  await assert.rejects(
    () => write(store, project, [{ name: "big.js", base64: Buffer.alloc(16 * 1024 * 1024 + 1).toString("base64") }]),
    /单个文件不得超过/,
  );
  const chunk = "x".repeat(1024 * 1024);
  await assert.rejects(
    () => write(store, project, Array.from({ length: 9 }, (_, index) => ({ name: "b" + index + ".js", content: chunk }))),
    /单次写入不得超过/,
  );
  await assert.rejects(() => store({ kind: "create", brief: "字".repeat(4001) }), /创意描述不得超过/);
  await rm(root, { recursive: true, force: true });
});

test("an export never carries the store's own bookkeeping", async () => {
  const { root, store, project } = await seeded();
  await store({ kind: "validate", id: project.id });
  const opened = (await store({ kind: "open", id: project.id })).project;
  for (const artifact of ["runtime", "backup"]) {
    const exported = await store({ kind: "export", id: project.id, revision: opened.revision, artifact, confirmExternal: true });
    const names = zipEntryNames(exported.payload);
    assert.ok(!names.includes(".jugglework-evidence.json"), artifact + " must not leak evidence");
    assert.ok(!names.some(name => name.startsWith(".evidence-")), artifact + " must not leak temp files");
    assert.ok(!names.some(name => name.includes("..")), artifact + " must not carry traversing names");
    assert.ok(!names.some(name => name.startsWith("diagnostics/")), artifact + " must not carry screenshots");
  }
  await rm(root, { recursive: true, force: true });
});

/** Local file headers hold the name: enough to assert what a package contains. */
function zipEntryNames(archive) {
  const bytes = Buffer.from(archive);
  const names = [];
  for (let offset = 0; offset + 30 <= bytes.length; offset++) {
    if (bytes[offset] !== 0x50 || bytes[offset + 1] !== 0x4b || bytes[offset + 2] !== 0x03 || bytes[offset + 3] !== 0x04) continue;
    const length = bytes.readUInt16LE(offset + 26);
    const extra = bytes.readUInt16LE(offset + 28);
    names.push(bytes.slice(offset + 30, offset + 30 + length).toString());
    offset += 29 + length + extra;
  }
  return names;
}
