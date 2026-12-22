import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createProjectStore } from "./projectStore.mjs";

const entry = {
  id: "synthetic-unlisted", title: "Fixture", description: "Test", genre: "puzzle",
  orientation: "portrait", kind: "template", license: "MIT", logic: false,
  version: "2.1.0", sha256: "a".repeat(64), bytes: 512,
};
const file = (name, text) => ({ name, data: new TextEncoder().encode(text) });
function action(kind = "remix") {
  return { kind, title: "Copy", brief: "New game!", templateId: entry.id, verifiedTemplate: {
    entry, files: [file("index.html", '<script src="assets/test.js"></script>'),
      file("assets/test.js", "void 0"), file("game.json", '{"sessionId":"foreign-session"}'),
      file("NOTICE.txt", "Synthetic copyright"), file("LICENSE", "Synthetic terms")],
  } };
}

async function workspace(t) {
  const root = await mkdtemp(path.join(tmpdir(), "verified-game-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

for (const kind of ["create", "remix"]) test(kind + " persists an independent licensed copy", async t => {
  const root = await workspace(t);
  const { project } = await (await createProjectStore(root))(action(kind));
  const { id, revision } = project;
  assert.equal(project.title, kind === "create" ? "New game" : "Copy");
  assert.equal(project.sessionId, undefined);
  assert.equal(project.remixOf, entry.id);
  assert.equal(project.starterTitle, entry.title);
  assert.equal(project.starterUnchanged, true);
  const store = await createProjectStore(root);
  assert.equal((await store({ kind: "open", id })).project.revision, revision);
  assert.equal((await store({ kind: "validate", id })).ok, true);
  await assert.rejects(store({ kind: "write", id, revision, deletePaths: ["NOTICE.txt"] }), /许可/);
  await store({ kind: "write", id, revision, replaceAll: true, files: [{ name: "index.html", content: "<canvas></canvas>" }] });
  const edited = (await store({ kind: "open", id })).project;
  assert.notEqual(edited.revision, revision);
  assert.equal(edited.starterUnchanged, undefined);
  assert.equal(edited.starterTitle, entry.title);
  for (const format of ["zip", "playable"]) {
    const { payload } = await store({ kind: "export", id, revision: edited.revision, format });
    assert.ok(payload.includes("Synthetic copyright"));
    assert.ok(payload.includes("Synthetic terms"));
    if (format === "zip") assert.equal(payload.toString().split("NOTICE.txt").length, 3);
  }
  const card = JSON.parse(await readFile(path.join(root, "JuggleGame", "games", id, "game.json")));
  assert.equal(card.templateVersion, entry.version);
  assert.equal(card.templateSha256, entry.sha256);
  assert.equal(card.templateLicense, entry.license);
  await assert.rejects(store({ kind: "remix", title: "Unknown", templateId: entry.id }), /模板不存在/);
  assert.equal((await store({ kind: "list" })).projects.length, 1);
});

test("invalid verified copies leave no project or staging directory", async t => {
  const root = await workspace(t);
  const store = await createProjectStore(root);
  for (const name of ["../escaped.js", "a\\..\\escape.js", "C:/drive.js", "/absolute.js", "a:b.js", "AUX.txt", ".hidden.js", "run.exe", "RUN.cmd", "INDEX.HTML"]) {
    const input = action();
    input.verifiedTemplate.files.push(file(name, "bad"));
    await assert.rejects(store(input), /无效的文件名/);
  }
  for (const mutate of [
    input => { input.templateId = "other"; }, input => { input.title = ""; },
    input => { input.kind = "create"; input.brief = ""; },
    input => { input.verifiedTemplate.files.splice(3, 1); },
    input => { input.verifiedTemplate.files[2] = file("game.json", "[]"); },
    input => { input.verifiedTemplate.files[0].data = [1]; },
  ]) {
    const input = action();
    mutate(input);
    await assert.rejects(store(input));
  }
  assert.deepEqual(await readdir(path.join(root, "JuggleGame", "games")), []);
});
