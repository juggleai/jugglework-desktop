import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { createProjectStore } from "./projectStore.mjs";
import { readTemplateManifest, verifyTemplates } from "./templateLibrary.mjs";

async function workspace() {
  return await mkdtemp(path.join(tmpdir(), "jugglegame-test-"));
}

/** Names inside a zip, read from the local file headers: enough to assert what a package holds. */
function zipNames(archive) {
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

async function seeded() {
  const root = await workspace();
  const store = await createProjectStore(root);
  const { project } = await store({ kind: "remix", title: "测试游戏" });
  return { root, store, project };
}

test("creates the project root with a marker and an empty list", async () => {
  const root = await workspace();
  const store = await createProjectStore(root);
  const result = await store({ kind: "list" });
  assert.deepEqual(result.projects, []);
  assert.equal(await readFile(path.join(root, "JuggleGame", ".jugglework-jugglegame-v1"), "utf8"), "1\n");
});

test("remix copies the template and reports a draft project", async () => {
  const { project } = await seeded();
  assert.equal(project.status, "draft");
  assert.equal(project.remixOf, "tidebreaker");
  assert.match(project.revision, /^[\da-f]{64}$/);
});

test("the playable snapshot includes files added after creation", async () => {
  const { store, project } = await seeded();
  const written = await store({
    kind: "write", id: project.id, revision: project.revision,
    files: [{ name: "game.js", content: "window.started = true;\n" }, { name: "styles/main.css", content: "body{margin:0}" }],
  });
  const { files } = await store({ kind: "open", id: project.id });
  const names = files.map(file => file.name);
  assert.ok(names.includes("game.js"));
  assert.ok(names.includes("styles/main.css"));
  assert.ok(!names.includes("game.json"));
  assert.notEqual(written.project.revision, project.revision);
});

test("writing against a stale revision is rejected without touching files", async () => {
  const { store, project } = await seeded();
  await store({ kind: "write", id: project.id, revision: project.revision, files: [{ name: "a.js", content: "1" }] });
  await assert.rejects(
    () => store({ kind: "write", id: project.id, revision: project.revision, files: [{ name: "b.js", content: "2" }] }),
    /工程已被修改/,
  );
  const { files } = await store({ kind: "open", id: project.id });
  assert.ok(!files.map(file => file.name).includes("b.js"));
});

test("path traversal, hidden paths and metadata writes are rejected", async () => {
  const { store, project } = await seeded();
  for (const name of ["../escape.js", "/etc/passwd", ".hidden.js", "a/../b.js", ""]) {
    await assert.rejects(() => store({ kind: "write", id: project.id, revision: project.revision, files: [{ name, content: "x" }] }));
  }
  await assert.rejects(() => store({
    kind: "write", id: project.id, revision: project.revision, files: [{ name: "game.json", content: "{}" }],
  }), /元数据/);
});

test("a project cannot become ready without matching evidence", async () => {
  const { store, project } = await seeded();
  await store({ kind: "write", id: project.id, revision: project.revision, files: [{ name: "a.js", content: "1" }] });
  await assert.rejects(() => store({ kind: "status", id: project.id, status: "ready" }), /尚未校验/);
  await store({ kind: "validate", id: project.id });
  const ready = await store({ kind: "status", id: project.id, status: "ready" });
  assert.equal(ready.project.status, "ready");
});

test("editing a ready project returns it to building", async () => {
  const { store, project } = await seeded();
  await store({ kind: "validate", id: project.id });
  const ready = await store({ kind: "status", id: project.id, status: "ready" });
  const written = await store({ kind: "write", id: project.id, revision: ready.project.revision, files: [{ name: "game.js", content: "1" }] });
  assert.equal(written.project.status, "building");
});

test("validation reports a missing referenced asset", async () => {
  const { store, project } = await seeded();
  await store({
    kind: "write", id: project.id, revision: project.revision,
    files: [{ name: "index.html", content: '<!doctype html><script src="missing.js"></script>' }],
  });
  const result = await store({ kind: "validate", id: project.id });
  assert.equal(result.ok, false);
  assert.ok(result.issues.some(issue => issue.code === "GAME_ASSET_MISSING" && issue.file === "missing.js"));
});

test("export is blocked by validation errors and succeeds otherwise", async () => {
  const { store, project } = await seeded();
  const broken = await store({
    kind: "write", id: project.id, revision: project.revision,
    files: [{ name: "index.html", content: '<!doctype html><script src="missing.js"></script>' }],
  });
  await assert.rejects(() => store({ kind: "export", id: project.id, revision: broken.project.revision }), /校验失败/);
  const fixed = await store({
    kind: "write", id: project.id, revision: broken.project.revision,
    files: [{ name: "missing.js", content: "1" }],
  });
  const { payload: archive, revision } = await store({ kind: "export", id: project.id, revision: fixed.project.revision });
  assert.equal(revision, fixed.project.revision);
  const bytes = Buffer.from(archive);
  assert.ok(bytes.length > 0);
  assert.equal(bytes.subarray(0, 2).toString(), "PK");
});

test("playtest captures land in diagnostics, outside the project and outside the package", async () => {
  const { root, store, project } = await seeded();
  // One-pixel PNGs are enough: the store moves bytes and never interprets them.
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const recorded = await store({
    kind: "playtest", id: project.id, revision: project.revision, ok: true, ms: 42,
    selfTests: { total: 3, failed: [] },
    screenshots: [{ label: "first", data: png }, { label: "second", data: png }],
    sheet: png,
  });
  assert.equal(recorded.playtest.screenshots.length, 2);
  assert.deepEqual(recorded.playtest.selfTests, { total: 3, failed: [] });
  assert.ok(recorded.playtest.sheet, "two captures must come back with a sheet path");
  for (const file of [...recorded.playtest.screenshots, recorded.playtest.sheet]) {
    assert.ok(await stat(file), "missing diagnostic file " + file);
    assert.ok(!file.includes(path.join("games", project.id)), "diagnostics must not live inside the project");
  }
  const pixel = await readFile(recorded.playtest.screenshots[0]);
  assert.equal(pixel.length, Buffer.from(png, "base64").length);

  // Evidence, not content: the revision is unchanged and the archive has no screenshots.
  const after = (await store({ kind: "open", id: project.id })).project;
  assert.equal(after.revision, project.revision);
  assert.equal(after.checks.playtest.stale, false);
  const { payload: archive } = await store({ kind: "export", id: project.id, revision: project.revision });
  assert.ok(!Buffer.from(archive).includes(Buffer.from("contact-sheet")), "a screenshot must never ship in the package");
  assert.ok(!Buffer.from(archive).includes(Buffer.from("shot-1.png")));

  // One image is not a contact sheet, even if a caller asks for one.
  const single = await store({
    kind: "playtest", id: project.id, revision: project.revision, ok: true,
    screenshots: [{ label: "only", data: png }], sheet: png,
  });
  assert.equal(single.playtest.screenshots.length, 1);
  assert.equal(single.playtest.sheet, null);
  await rm(root, { recursive: true, force: true });
});

test("an unverified run is stored as unverified, not as a failed game", async () => {
  const { root, store, project } = await seeded();
  const recorded = await store({
    kind: "playtest", id: project.id, revision: project.revision,
    ok: false, verified: false, ms: 12,
    failures: [{ code: "GAME_PLAYTEST_UNVERIFIED", message: "渲染器没有产生可读的帧" }],
    environment: { platform: "win32", runner: "hidden-window", gpu: { compositing: "unavailable_software" } },
  });
  assert.equal(recorded.playtest.ok, false);
  assert.equal(recorded.playtest.verified, false);
  assert.equal(recorded.project.checks.playtest.verified, false);
  assert.equal(recorded.project.checks.playtest.stale, false);
  // The reason survives, so a person can tell an environment failure from a broken game.
  assert.equal(recorded.playtest.environment.gpu.compositing, "unavailable_software");
  assert.match(recorded.playtest.failures[0].message, /可读的帧/);

  // A normal run reports verified, and older evidence without the field still reads as verified.
  const passing = await store({ kind: "playtest", id: project.id, revision: project.revision, ok: true });
  assert.equal(passing.project.checks.playtest.verified, true);
  await rm(root, { recursive: true, force: true });
});

test("export refuses a stale revision", async () => {
  const { store, project } = await seeded();
  await store({ kind: "write", id: project.id, revision: project.revision, files: [{ name: "a.js", content: "1" }] });
  await assert.rejects(() => store({ kind: "export", id: project.id, revision: project.revision }), /工程已被修改/);
});

test("a pre-rename project root is deleted without carrying projects over", async () => {
  const root = await workspace();
  const legacy = path.join(root, "OpenGame");
  const id = randomUUID();
  await mkdir(path.join(legacy, "games", id), { recursive: true });
  await writeFile(path.join(legacy, ".jugglework-opengame-v1"), "1\n");
  await writeFile(path.join(legacy, "games", id, "game.json"), JSON.stringify({ id, title: "旧工程", status: "draft" }));
  await writeFile(path.join(legacy, "games", id, "index.html"), "<!doctype html><script>1</script>");

  const store = await createProjectStore(root);
  const result = await store({ kind: "list" });
  assert.deepEqual(result.projects, []);
  assert.equal(result.legacyDirectory, false);
  await assert.rejects(() => stat(legacy));
  assert.equal(await readFile(path.join(root, "JuggleGame", ".jugglework-jugglegame-v1"), "utf8"), "1\n");
  await rm(root, { recursive: true, force: true });
});

test("an unmarked pre-rename directory is left untouched", async () => {
  const root = await workspace();
  const foreign = path.join(root, "OpenGame");
  await mkdir(path.join(foreign, "games"), { recursive: true });
  await writeFile(path.join(foreign, "games", "notes.txt"), "not ours\n");

  const store = await createProjectStore(root);
  const result = await store({ kind: "list" });
  assert.deepEqual(result.projects, []);
  assert.equal(result.legacyDirectory, true);
  assert.equal(await readFile(path.join(foreign, "games", "notes.txt"), "utf8"), "not ours\n");
  await rm(root, { recursive: true, force: true });
});

test("an existing root deletes the marked legacy directory instead of merging", async () => {
  const root = await workspace();
  await mkdir(path.join(root, "JuggleGame", "games"), { recursive: true });
  await writeFile(path.join(root, "JuggleGame", ".jugglework-jugglegame-v1"), "1\n");
  await mkdir(path.join(root, "OpenGame", "games"), { recursive: true });
  await writeFile(path.join(root, "OpenGame", ".jugglework-opengame-v1"), "1\n");
  const store = await createProjectStore(root);
  const result = await store({ kind: "list" });
  assert.deepEqual(result.projects, []);
  assert.equal(result.legacyDirectory, false);
  await assert.rejects(() => stat(path.join(root, "OpenGame")));
  await rm(root, { recursive: true, force: true });
});

test("lists the curated template library", async () => {
  const root = await workspace();
  const store = await createProjectStore(root);
  const { templates } = await store({ kind: "templates" });
  assert.deepEqual(templates.map(entry => entry.id).sort(), ["arcade-2d", "arkanoid-blocks", "tidebreaker", "tilt-temple"]);
  const tilt = templates.find(entry => entry.id === "tilt-temple");
  assert.equal(tilt.logic, true);
  assert.equal(tilt.license, "Apache-2.0");
  assert.equal(tilt.orientation, "portrait");
  assert.equal(templates.find(entry => entry.id === "tidebreaker").logic, false);
  await rm(root, { recursive: true, force: true });
});

test("every curated template copies, validates and exports", async () => {
  const root = await workspace();
  const store = await createProjectStore(root);
  for (const id of ["tidebreaker", "arkanoid-blocks", "tilt-temple", "arcade-2d"]) {
    const { project } = await store({ kind: "remix", title: id, templateId: id });
    assert.equal(project.remixOf, id);
    const validation = await store({ kind: "validate", id: project.id });
    assert.equal(validation.ok, true, id + " validation: " + JSON.stringify(validation.issues));
    const exported = await store({ kind: "export", id: project.id, revision: project.revision });
    assert.ok(exported.payload.length > 0, id + " export was empty");
    assert.equal(exported.revision, project.revision);
  }
  await rm(root, { recursive: true, force: true });
});

test("a template id outside the manifest is rejected", async () => {
  const root = await workspace();
  const store = await createProjectStore(root);
  await assert.rejects(() => store({ kind: "remix", title: "bad", templateId: "../games" }), /模板不存在/);
  await assert.rejects(() => store({ kind: "remix", title: "bad", templateId: "nope" }), /模板不存在/);
  await rm(root, { recursive: true, force: true });
});

test("editing a copy never touches the template or the next copy", async () => {
  const templates = path.join(path.dirname(fileURLToPath(import.meta.url)), "templates");
  const manifest = await readTemplateManifest(templates);
  const before = await readFile(path.join(templates, "tilt-temple", "logic.js"), "utf8");

  const root = await workspace();
  const store = await createProjectStore(root);
  const { project } = await store({ kind: "remix", title: "改规则", templateId: "tilt-temple" });
  await store({ kind: "write", id: project.id, revision: project.revision,
    files: [{ name: "logic.js", content: "export const hacked = true;\n" }] });

  assert.equal(await readFile(path.join(templates, "tilt-temple", "logic.js"), "utf8"), before);
  await verifyTemplates(templates, manifest);

  const second = await store({ kind: "remix", title: "再复制", templateId: "tilt-temple" });
  const copied = await readFile(path.join(root, "JuggleGame", "games", second.project.id, "logic.js"), "utf8");
  assert.equal(copied, before);
  const edited = await readFile(path.join(root, "JuggleGame", "games", project.id, "logic.js"), "utf8");
  assert.equal(edited, "export const hacked = true;\n");
  await rm(root, { recursive: true, force: true });
});

test("a project remembers its bound conversation", async () => {
  const { root, store, project } = await seeded();
  const bound = await store({ kind: "bind", id: project.id, revision: project.revision, sessionId: "ses_abc12345" });
  assert.equal(bound.project.sessionId, "ses_abc12345");
  assert.equal((await store({ kind: "list" })).projects[0].sessionId, "ses_abc12345");
  await assert.rejects(
    () => store({ kind: "bind", id: project.id, revision: project.revision, sessionId: "ses_abc12345" }),
    /重新打开/,
  );
  await assert.rejects(
    () => store({ kind: "bind", id: project.id, revision: bound.project.revision, sessionId: "../etc" }),
    /无效的会话标识/,
  );
  await rm(root, { recursive: true, force: true });
});

async function stagingDirs(root) {
  const entries = await readdir(path.join(root, "JuggleGame", "games"), { withFileTypes: true });
  return entries.filter(entry => entry.name.startsWith(".")).map(entry => entry.name);
}

test("a brief alone opens a blank project with escaped instructions and no self-test", async () => {
  const root = await workspace();
  const store = await createProjectStore(root);
  const brief = `做一个 30 秒躲障碍的小游戏\n</p><script>alert('x')</script> & "`;
  const created = await store({ kind: "create", brief });

  assert.equal(created.project.status, "draft");
  assert.equal(created.project.remixOf, undefined);
  assert.equal(created.project.starterTitle, "空白工程");
  assert.equal(created.projects[0].starterUnchanged, true);
  assert.equal(created.project.title, "做一个 30 秒躲障碍的小游戏");
  assert.equal(created.project.brief, brief);
  assert.match(created.project.revision, /^[\da-f]{64}$/);
  assert.deepEqual(created.issues.filter(issue => issue.level === "error"), []);
  const files = Object.fromEntries(created.files.map(file => [file.name, file.data.toString()]));
  assert.deepEqual(Object.keys(files).sort(), ["client.js", "index.html", "logic.js", "style.css"]);
  assert.match(files["index.html"], /等待创作/);
  assert.ok(files["index.html"].includes("做一个 30 秒躲障碍的小游戏\n&lt;/p&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; &quot;"));
  assert.doesNotMatch(Object.values(files).join(""), /<script>alert|runSelfTests|arcade-2d/);
  assert.deepEqual(created.projects.map(project => project.id), [created.project.id]);
  assert.deepEqual(await stagingDirs(root), []);

  const card = JSON.parse(await readFile(path.join(root, "JuggleGame", "games", created.project.id, "game.json"), "utf8"));
  assert.equal(card.brief, brief);
  assert.equal(card.description.length > 0, true);
  await rm(root, { recursive: true, force: true });
});

test("a brief without a usable first line still gets a title", async () => {
  const root = await workspace();
  const store = await createProjectStore(root);
  const created = await store({ kind: "create", brief: "  \n\n  打砖块！  \n" });
  assert.equal(created.project.title, "打砖块");
  const fallback = await store({ kind: "create", brief: "……" });
  assert.equal(fallback.project.title, "……");
  await rm(root, { recursive: true, force: true });
});

test("failed creates leave neither a directory nor a list entry", async () => {
  const root = await workspace();
  const store = await createProjectStore(root);
  await assert.rejects(() => store({ kind: "create", brief: "   " }), /请先写下想做的游戏/);
  await assert.rejects(() => store({ kind: "create", brief: "x".repeat(4001) }), /不得超过 4000 字/);
  await assert.rejects(() => store({ kind: "create", brief: "做游戏", templateId: "../games" }), /模板不存在/);
  await assert.rejects(() => store({ kind: "create", brief: "做游戏", templateId: "coop-3d" }), /模板不存在/);
  assert.deepEqual((await store({ kind: "list" })).projects, []);
  assert.deepEqual(await stagingDirs(root), []);

  const kept = (await store({ kind: "create", brief: "做一个打字练习" })).project;
  await assert.rejects(() => store({ kind: "create", brief: "再来一个", templateId: "nope" }), /模板不存在/);
  assert.deepEqual((await store({ kind: "list" })).projects.map(project => project.id), [kept.id]);
  await rm(root, { recursive: true, force: true });
});

test("a 3D brief only warns about the 2D chassis when explicitly selected", async () => {
  const root = await workspace();
  const store = await createProjectStore(root);
  const brief = "做一个第一人称迷宫";
  const blank = await store({ kind: "create", brief });
  assert.ok(!blank.issues.some(issue => issue.code === "GAME_3D_SKELETON_UNAVAILABLE"));
  const created = await store({ kind: "create", brief, templateId: "arcade-2d" });
  assert.ok(created.project.starterTitle);
  assert.equal(created.project.starterUnchanged, true);
  const warning = created.issues.find(issue => issue.code === "GAME_3D_SKELETON_UNAVAILABLE");
  assert.equal(warning?.level, "warning");
  assert.equal(created.project.remixOf, "arcade-2d");
  assert.equal(created.issues.filter(issue => issue.level === "error").length, 0);
  const flat = await store({ kind: "create", brief: "做一个跑酷" });
  assert.equal(flat.issues.find(issue => issue.code === "GAME_3D_SKELETON_UNAVAILABLE"), undefined);
  await rm(root, { recursive: true, force: true });
});

test("a starter project is immediately editable and exportable", async () => {
  const root = await workspace();
  const store = await createProjectStore(root);
  const { project } = await store({ kind: "create", brief: "做一个接球游戏" });
  const bound = await store({ kind: "bind", id: project.id, revision: project.revision, sessionId: "test-blank" });
  assert.equal(bound.project.starterUnchanged, true);
  const written = await store({
    kind: "write", id: project.id, revision: bound.project.revision,
    files: [{ name: "logic.js", content: "export const speed = 2;\n" }],
  });
  assert.equal(written.project.status, "draft");
  assert.equal(written.project.starterUnchanged, undefined);
  assert.equal((await store({ kind: "list" })).projects[0].starterUnchanged, undefined);
  assert.notEqual(written.project.revision, project.revision);
  const card = JSON.parse(await readFile(path.join(root, "JuggleGame", "games", project.id, "game.json"), "utf8"));
  assert.equal(card.brief, "做一个接球游戏");
  const exported = await store({ kind: "export", id: project.id, revision: written.project.revision });
  assert.ok(exported.payload.length > 0);
  await rm(root, { recursive: true, force: true });
});

test("validation results reach the project and survive a later validate", async () => {
  const root = await workspace();
  const store = await createProjectStore(root);
  const { project } = await store({ kind: "create", brief: "做一个消消乐" });
  // create validates what it wrote, so the badge is real before the user clicks anything.
  assert.deepEqual(project.checks.validate, { ok: true, errors: 0, warnings: 0, stale: false });
  assert.equal(project.checks.playtest, undefined);

  const checked = await store({ kind: "validate", id: project.id });
  assert.equal(checked.ok, true);
  const afterCheck = (await store({ kind: "list" })).projects[0].checks.validate;
  assert.deepEqual(afterCheck, { ok: true, errors: 0, warnings: 0, stale: false });

  // A playtest conclusion written by a later stage must not be erased by validation.
  const evidencePath = path.join(root, "JuggleGame", "games", project.id, ".jugglework-evidence.json");
  const evidence = JSON.parse(await readFile(evidencePath, "utf8"));
  await writeFile(evidencePath, JSON.stringify({ ...evidence, playtest: { ok: true, revision: project.revision, at: new Date().toISOString() } }));
  await store({ kind: "validate", id: project.id });
  const merged = JSON.parse(await readFile(evidencePath, "utf8"));
  assert.equal(merged.playtest.ok, true);
  assert.equal(merged.validate.ok, true);

  // Editing the project makes both conclusions stale instead of silently passing.
  const written = await store({ kind: "write", id: project.id, revision: project.revision, files: [{ name: "logic.js", content: "export const level = 2;\n" }] });
  const stale = (await store({ kind: "list" })).projects[0].checks;
  assert.equal(stale.validate.stale, true);
  assert.equal(stale.playtest.stale, true);
  assert.notEqual(written.project.revision, project.revision);

  // Re-validating clears only the validation staleness; the playtest stays old on purpose.
  await store({ kind: "validate", id: project.id });
  const rechecked = (await store({ kind: "list" })).projects[0].checks;
  assert.equal(rechecked.validate.stale, false);
  assert.equal(rechecked.playtest.stale, true);
  await rm(root, { recursive: true, force: true });
});

test("a project written only by the service is never flagged as externally edited", async () => {
  const root = await workspace();
  const store = await createProjectStore(root);
  const { project } = await store({ kind: "create", brief: "做一个下落方块" });
  assert.equal(project.externalEdit, false);
  const bound = await store({ kind: "bind", id: project.id, revision: project.revision, sessionId: "ses_abc12345" });
  assert.equal(bound.project.externalEdit, false);
  const written = await store({ kind: "write", id: project.id, revision: bound.project.revision, files: [{ name: "logic.js", content: "export const level = 3;\n" }] });
  assert.equal(written.project.externalEdit, false);
  await rm(root, { recursive: true, force: true });
});

test("an edit made outside the service is flagged and blocks export until confirmed", async () => {
  const root = await workspace();
  const store = await createProjectStore(root);
  const { project } = await store({ kind: "create", brief: "做一个弹球" });
  // Simulate a native file tool or an external editor writing into the project.
  await writeFile(path.join(root, "JuggleGame", "games", project.id, "logic.js"), "export const tampered = true;\n");

  const opened = (await store({ kind: "open", id: project.id })).project;
  assert.equal(opened.externalEdit, true);
  assert.notEqual(opened.revision, project.revision);

  await assert.rejects(
    () => store({ kind: "export", id: project.id, revision: opened.revision }),
    /服务之外被修改/,
  );
  const exported = await store({ kind: "export", id: project.id, revision: opened.revision, confirmExternal: true });
  assert.ok(exported.payload.length > 0);

  // A service write records a fresh witness, so the flag clears.
  const rewritten = await store({
    kind: "write", id: project.id, revision: opened.revision,
    files: [{ name: "logic.js", content: "export const tampered = false;\n" }],
  });
  assert.equal(rewritten.project.externalEdit, false);
  await store({ kind: "export", id: project.id, revision: rewritten.project.revision });
  await rm(root, { recursive: true, force: true });
});

test("a stale revision is still a conflict, not an external-edit confirmation", async () => {
  const root = await workspace();
  const store = await createProjectStore(root);
  const { project } = await store({ kind: "create", brief: "做一个转盘" });
  await writeFile(path.join(root, "JuggleGame", "games", project.id, "extra.js"), "export const x = 1;\n");
  await assert.rejects(
    () => store({ kind: "export", id: project.id, revision: project.revision, confirmExternal: true }),
    /工程已被修改/,
  );
  await rm(root, { recursive: true, force: true });
});

test("large assets are hashed in chunks and cached between revisions", async () => {
  const root = await workspace();
  const store = await createProjectStore(root);
  const { project } = await store({ kind: "create", brief: "做一个大素材游戏" });

  // 3 MiB pushes the file past the streaming threshold.
  const big = Buffer.alloc(3 * 1024 * 1024 + 7, 0x5a);
  await store({
    kind: "write", id: project.id, revision: project.revision,
    files: [{ name: "assets/big.bin", base64: big.toString("base64") }],
  });

  const first = (await store({ kind: "list" })).projects[0];
  const second = (await store({ kind: "list" })).projects[0];
  assert.equal(first.revision, second.revision);

  const metrics = store.metrics();
  assert.ok(metrics.revisions >= 3, "revisions should be counted");
  assert.ok(metrics.files >= 5, "every playable file counts toward the tree");
  assert.ok(metrics.hashed >= 1);
  assert.ok(metrics.cached >= 1, "unchanged files must hit the digest cache");
  assert.ok(Number.isFinite(metrics.lastMs) && metrics.lastMs >= 0);

  // A single byte inside the large file must still change the revision.
  const changed = Buffer.from(big);
  changed[changed.length - 1] = 0x5b;
  const written = await store({
    kind: "write", id: project.id, revision: first.revision,
    files: [{ name: "assets/big.bin", base64: changed.toString("base64") }],
  });
  assert.notEqual(written.project.revision, first.revision);
  await rm(root, { recursive: true, force: true });
});

test("a bound conversation survives a restart and never leaks across workspaces", async () => {
  const first = await workspace();
  const second = await workspace();
  const storeA = await createProjectStore(first);
  const { project } = await storeA({ kind: "create", brief: "做一个接苹果" });
  await storeA({ kind: "bind", id: project.id, revision: project.revision, sessionId: "ses_continue_1" });

  // Re-opening the workspace (new process) reuses the binding instead of losing it.
  const reopened = await createProjectStore(first);
  const listed = (await reopened({ kind: "list" })).projects;
  assert.equal(listed[0].sessionId, "ses_continue_1");

  // A different workspace has its own root and knows nothing about that project.
  const storeB = await createProjectStore(second);
  assert.deepEqual((await storeB({ kind: "list" })).projects, []);
  await assert.rejects(
    () => storeB({ kind: "open", id: project.id }),
    /无效的游戏项目|ENOENT/,
  );
  await rm(first, { recursive: true, force: true });
  await rm(second, { recursive: true, force: true });
});

test("meta edits reuse the card, bump the revision and refresh the witness", async () => {
  const { root, store, project } = await seeded();
  const { project: renamed } = await store({
    kind: "meta", id: project.id, revision: project.revision,
    title: "  改名后的游戏  ", brief: "改一下创意",
  });
  assert.equal(renamed.title, "改名后的游戏");
  assert.equal(renamed.brief, "改一下创意");
  assert.notEqual(renamed.revision, project.revision);
  assert.ok(!renamed.externalEdit);

  const reopened = (await store({ kind: "open", id: project.id })).project;
  assert.equal(reopened.title, "改名后的游戏");
  assert.ok(!reopened.externalEdit);

  await assert.rejects(
    () => store({ kind: "meta", id: project.id, revision: project.revision, title: "旧修订" }),
    error => error.code === "GAME_REVISION_CONFLICT",
  );
  await assert.rejects(
    () => store({ kind: "meta", id: project.id, revision: renamed.revision }),
    error => error.code === "GAME_INPUT_INVALID",
  );
  await rm(root, { recursive: true, force: true });
});

test("the binding lookup answers only for its own conversation", async () => {
  const { root, store, project } = await seeded();
  await store({ kind: "bind", id: project.id, revision: project.revision, sessionId: "ses_bound_0001" });

  assert.deepEqual(await store({ kind: "bound", sessionId: "ses_bound_0001" }), { projectId: project.id });
  assert.deepEqual(await store({ kind: "bound", sessionId: "ses_unknown_0002" }), {});
  await assert.rejects(
    () => store({ kind: "bound", sessionId: "bad id" }),
    error => error.code === "GAME_SESSION_INVALID",
  );
  await rm(root, { recursive: true, force: true });
});

test("a project reports whether it ships a rules module", async () => {
  const { root, store } = await seeded();
  const templates = (await store({ kind: "templates" })).templates;
  const withLogic = templates.find(entry => entry.logic === true)?.id;
  const withoutLogic = templates.find(entry => entry.logic === false)?.id;
  assert.ok(withLogic, "the template library must keep at least one rules-driven template");
  assert.ok(withoutLogic, "and at least one page-only template");

  // The starter chassis carries both halves, so a brief always starts rules-driven.
  const plain = (await store({ kind: "create", brief: "做一个接苹果的小游戏" })).project;
  assert.equal(plain.logic, true);

  const pageOnly = (await store({ kind: "remix", title: "纯页面模板", templateId: withoutLogic })).project;
  assert.equal(pageOnly.logic, false);

  const rules = (await store({ kind: "remix", title: "规则模板", templateId: withLogic })).project;
  assert.equal(rules.logic, true);
  await rm(root, { recursive: true, force: true });
});

test("a playtest conclusion is pinned to its revision and goes stale after an edit", async () => {
  const { root, store, project } = await seeded();
  await store({ kind: "validate", id: project.id });

  const recorded = await store({
    kind: "playtest", id: project.id, revision: project.revision,
    ok: false, ms: 1234,
    failures: [{ code: "GAME_BLANK_SCREEN", message: "纯色" }],
    warnings: [],
    environment: { platform: "win32", runner: "hidden-window" },
  });
  assert.equal(recorded.playtest.ok, false);
  assert.equal(recorded.playtest.revision, project.revision);
  assert.equal(recorded.playtest.current, true);
  assert.equal(recorded.project.checks.playtest.ok, false);
  assert.equal(recorded.project.checks.playtest.stale, false);
  assert.equal(recorded.project.checks.playtest.failures, 1);
  assert.equal(recorded.project.checks.playtest.ms, 1234);
  // Recording an observation must not erase the validation evidence.
  assert.equal(recorded.project.checks.validate.stale, false);

  // Any later edit makes the old conclusion stale, never "verified".
  const edited = await store({
    kind: "write", id: project.id, revision: project.revision,
    files: [{ name: "src/tweak.js", content: "export const x = 1;\n" }],
  });
  assert.equal(edited.project.checks.playtest.stale, true);
  assert.equal(edited.project.checks.playtest.ok, false);

  // A conclusion for an older revision is stored, but never counted as current.
  const older = await store({
    kind: "playtest", id: project.id, revision: project.revision, ok: true, ms: 10,
  });
  assert.equal(older.playtest.current, false);
  assert.equal(older.project.checks.playtest.stale, true);

  await assert.rejects(
    () => store({ kind: "playtest", id: project.id, revision: "not-a-revision", ok: true }),
    error => error.code === "GAME_INPUT_INVALID" || /修订/.test(error.message),
  );
  await rm(root, { recursive: true, force: true });
});

test("every refusal carries a stable GAME_ code", async () => {
  const { root, store, project } = await seeded();
  const cases = [
    [{ kind: "open", id: randomUUID() }, "GAME_NOT_FOUND"],
    [{ kind: "open", id: "not-an-id" }, "GAME_NOT_FOUND"],
    [{ kind: "remix", title: "标题", templateId: "no-such-template" }, "GAME_TEMPLATE_NOT_FOUND"],
    [{ kind: "create", brief: "   " }, "GAME_BRIEF_INVALID"],
    [{ kind: "status", id: project.id, status: "published" }, "GAME_STATUS_INVALID"],
    [{ kind: "write", id: project.id, revision: project.revision, files: [{ name: "../escape.js", content: "x" }] }, "GAME_FILE_REJECTED"],
    [{ kind: "write", id: project.id, revision: project.revision, files: [{ name: "game.json", content: "{}" }] }, "GAME_FILE_REJECTED"],
    [{ kind: "write", id: project.id, revision: project.revision, files: [] }, "GAME_FILE_REJECTED"],
    [{ kind: "bind", id: project.id, revision: project.revision, sessionId: "bad id" }, "GAME_SESSION_INVALID"],
    [{ kind: "publish" }, "GAME_UNKNOWN_ACTION"],
  ];
  for (const [input, code] of cases) {
    await assert.rejects(
      () => store(input),
      error => {
        assert.equal(error.code, code, input.kind + " -> " + error.message);
        return true;
      },
    );
  }
  await rm(root, { recursive: true, force: true });
});

const coverPixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function seededCover() {
  const root = await mkdtemp(path.join(tmpdir(), "jugglegame-cover-"));
  const store = await createProjectStore(root);
  const { project } = await store({ kind: "remix", title: "封面游戏" });
  return { root, store, project };
}

const refuses = async (store, input, pattern) => {
  await assert.rejects(() => store({ kind: "cover", ...input }), pattern);
};

test("a cover is written beside the projects and pinned to its revision", async () => {
  const { root, store, project } = await seededCover();
  const recorded = await store({
    kind: "cover", id: project.id, revision: project.revision,
    orientation: "landscape", width: 1280, height: 720,
    environment: { platform: "win32", runner: "hidden-window" }, png: coverPixel,
  });
  assert.equal(recorded.cover.width, 1280);
  assert.equal(recorded.cover.current, true);
  assert.match(recorded.cover.file, /covers[\\/].*landscape-1280x720\.png$/);
  assert.ok(await stat(recorded.cover.file), "the cover must actually exist on disk");
  assert.equal((await readFile(recorded.cover.file)).length, Buffer.from(coverPixel, "base64").length);
  assert.ok(!recorded.cover.file.includes(path.join("games", project.id)), "a cover must not live inside the project tree");

  // Naming is by ratio, so a re-shoot replaces the same deliverable instead of piling up files.
  const again = await store({
    kind: "cover", id: project.id, revision: project.revision,
    orientation: "landscape", width: 1280, height: 720, png: coverPixel,
  });
  assert.equal(again.cover.file, recorded.cover.file);

  const portrait = await store({
    kind: "cover", id: project.id, revision: project.revision,
    orientation: "portrait", width: 720, height: 1280, png: coverPixel,
  });
  assert.match(portrait.cover.file, /portrait-720x1280\.png$/);

  // Evidence is merged, so a cover never erases the playtest conclusion it sits beside.
  const ready = await store({ kind: "playtest", id: project.id, revision: project.revision, ok: true });
  assert.equal(ready.project.checks.playtest.ok, true);
  const after = await store({ kind: "open", id: project.id });
  assert.equal(after.project.checks.playtest.ok, true);
  assert.equal(after.project.revision, project.revision, "a cover must not change the game's revision");
  await rm(root, { recursive: true, force: true });
});

test("a cover that is not a cover is refused before anything is written", async () => {
  const { root, store, project } = await seededCover();
  const base = { id: project.id, revision: project.revision, png: coverPixel };
  await refuses(store, { ...base, orientation: "square", width: 1000, height: 1000 }, /封面方向/);
  await refuses(store, { ...base, orientation: "landscape", width: 1000, height: 1000 }, /比例/);
  await refuses(store, { ...base, orientation: "landscape", width: 1280, height: 720.5 }, /尺寸/);
  await refuses(store, { ...base, orientation: "landscape", width: 100, height: 56 }, /尺寸/);
  // Bytes are only accepted if they are a PNG: a JPEG or a text file is not a cover.
  await refuses(store, { ...base, orientation: "landscape", width: 1280, height: 720, png: Buffer.from("not a png").toString("base64") }, /PNG/);
  await refuses(store, { ...base, orientation: "landscape", width: 1280, height: 720, png: "" }, /图像数据/);
  // No revision means no cover: an unpinned image could belong to any version of the game.
  await refuses(store, { ...base, revision: undefined, orientation: "landscape", width: 1280, height: 720 }, /绑定修订/);
  const pending = await stat(path.join(root, "JuggleGame", "covers")).catch(() => null);
  assert.equal(pending, null, "a refused cover must not create a directory");
  await rm(root, { recursive: true, force: true });
});

test("rules simulation is stored as rules evidence, apart from any playtest", async () => {
  const { root, store, project } = await seededCover();
  const recorded = await store({
    kind: "simulate", id: project.id, revision: project.revision,
    ok: true, over: true, winners: ["p1"], tick: 4, scripts: "reference", ms: 12,
    environment: { platform: "win32", runner: "hidden-window" },
  });
  assert.equal(recorded.simulate.over, true);
  assert.equal(recorded.simulate.scope, "rule-observations", "the record says what kind of evidence it is");
  assert.deepEqual(recorded.project.checks.simulate.winners, ["p1"]);
  assert.equal(recorded.project.checks.simulate.stale, false);
  // Rules evidence never fills in for a playtest: nothing was rendered, so nothing is claimed.
  assert.equal(recorded.project.checks.playtest, undefined);

  // The two kinds coexist without overwriting each other, and each goes stale on its own evidence.
  const withPlaytest = await store({ kind: "playtest", id: project.id, revision: project.revision, ok: true, via: "human" });
  assert.equal(withPlaytest.project.checks.playtest.via, "human");
  assert.equal(withPlaytest.project.checks.simulate.over, true);

  const edited = await store({
    kind: "write", id: project.id, revision: project.revision,
    files: [{ name: "logic.js", content: "export function setup(){return {}}\nexport function applyAction(s){return s}\nexport function isGameOver(){return {over:false,winners:[]}}\n" }],
  });
  assert.equal(edited.project.checks.simulate.stale, true);
  assert.equal(edited.project.checks.playtest.stale, true);

  // Unpinned conclusions are refused: a tick count belongs to one revision of the rules.
  await assert.rejects(
    () => store({ kind: "simulate", id: project.id, ok: true, over: true, winners: [], tick: 1 }),
    /绑定修订/,
  );
});

test("a runtime package ships what runs, never the card or the plan", async () => {
  const { root, store, project } = await seeded();
  // The template ships DESIGN.md, so the project has a plan without a write of its own.
  const opened = (await store({ kind: "open", id: project.id })).project;
  const exported = await store({ kind: "export", id: project.id, revision: opened.revision });
  const archive = Buffer.from(exported.payload);
  assert.equal(exported.artifact, "runtime");
  assert.equal(exported.format, "zip");
  const names = zipNames(archive);
  assert.ok(names.includes("index.html"), "the entry page must be inside");
  assert.ok(names.includes("NOTICE.txt"), "provenance travels with the package");
  assert.ok(!names.includes("game.json"), "a card is not a runtime file");
  assert.ok(!names.includes("DESIGN.md"), "the plan stays in the workshop");
  assert.ok(!names.includes(".jugglework-evidence.json"), "evidence is not content");
  assert.ok(exported.files >= 2 && exported.bytes > 0);
  // The summary is what the界面 shows: revision, file count, size, and the conclusions behind it.
  assert.equal(exported.revision, opened.revision);
  assert.ok(exported.issues.every(issue => issue.level === "warning" || issue.level === "error"));
  await rm(root, { recursive: true, force: true });
});

test("a backup carries the card and the plan, and says it is not a release", async () => {
  const { root, store, project } = await seeded();
  const opened = (await store({ kind: "open", id: project.id })).project;
  const exported = await store({ kind: "export", id: project.id, revision: opened.revision, artifact: "backup" });
  const archive = Buffer.from(exported.payload);
  assert.equal(exported.artifact, "backup");
  const names = zipNames(archive);
  assert.ok(names.includes("game.json"), "a backup must restore the card");
  assert.ok(names.includes("DESIGN.md"));
  assert.ok(names.includes("PROJECT-BACKUP.txt"), "the backup declares itself");
  assert.ok(!names.includes(".jugglework-evidence.json"));
  // Neither artifact implies the other: a backup alone produces no runnable entry marker.
  assert.ok(!names.includes("NOTICE.txt"), "licences belong to the runtime package");
  await rm(root, { recursive: true, force: true });
});

test("a backup does not need the external-edit confirmation the package needs", async () => {
  const { root, store, project } = await seeded();
  await writeFile(path.join(root, "JuggleGame", "games", project.id, "logic.js"), "export const tampered = true;\n");
  const opened = (await store({ kind: "open", id: project.id })).project;
  assert.equal(opened.externalEdit, true);
  await assert.rejects(() => store({ kind: "export", id: project.id, revision: opened.revision }), /服务之外被修改/);
  const backup = await store({ kind: "export", id: project.id, revision: opened.revision, artifact: "backup" });
  assert.ok(Buffer.from(backup.payload).includes(Buffer.from("logic.js")));
  await rm(root, { recursive: true, force: true });
});

test("a playable export inlines scripts, styles and images into one file", async () => {
  const { root, store, project } = await seeded();
  const written = await store({
    kind: "write", id: project.id, revision: project.revision,
    files: [
      { name: "index.html", content: '<!doctype html><link rel="stylesheet" href="style.css"><canvas id="game"></canvas><script src="game.js"></script>' },
      { name: "style.css", content: "body{margin:0;background:url(pixel.png)}" },
      { name: "game.js", content: "window.__omGame = { runSelfTests: () => ({ ready: true }) };" },
      { name: "pixel.png", content: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64"), encoding: "base64" },
    ],
  });
  const exported = await store({ kind: "export", id: project.id, revision: written.project.revision, format: "playable" });
  assert.equal(exported.format, "playable");
  assert.equal(exported.files, 3, "entry plus licences, nothing else");
  const html = exported.payload;
  assert.ok(!/src="game\.js"/.test(html), "the script must be inlined");
  assert.ok(!/href="style\.css"/.test(html), "the stylesheet must be inlined");
  assert.match(html, /<script>window\.__omGame/);
  assert.match(html, /url\(data:image\/png;base64,/);
  assert.equal(exported.bytes, Buffer.byteLength(html, "utf8"));
  await rm(root, { recursive: true, force: true });
});

test("a playable over the size limit fails with the measured size and no partial file", async () => {
  const { root, store, project } = await seeded();
  // 4 MiB of bytes becomes 5.6 MB of base64: past the 5 MiB single-file ceiling.
  const big = Buffer.alloc(4 * 1024 * 1024, 7).toString("base64");
  const written = await store({
    kind: "write", id: project.id, revision: project.revision,
    files: [
      { name: "index.html", content: '<canvas id="game"></canvas><img src="big.png">' },
      { name: "big.png", content: big, encoding: "base64" },
    ],
  });
  await assert.rejects(
    () => store({ kind: "export", id: project.id, revision: written.project.revision, format: "playable" }),
    error => {
      assert.equal(error.code, "GAME_EXPORT_BLOCKED");
      const issue = error.issues.find(item => item.code === "GAME_PLAYABLE_TOO_LARGE");
      assert.ok(issue, "the failure must name the size limit");
      assert.match(issue.message, /\d{7,}/);
      return true;
    },
  );
  await rm(root, { recursive: true, force: true });
});

test("a playable refuses CDN references instead of shipping a broken ad", async () => {
  const { root, store, project } = await seeded();
  const written = await store({
    kind: "write", id: project.id, revision: project.revision,
    files: [{ name: "index.html", content: '<canvas></canvas><script src="https://cdn.example.com/engine.js"></script>' }],
  });
  await assert.rejects(
    () => store({ kind: "export", id: project.id, revision: written.project.revision, format: "playable" }),
    error => error.code === "GAME_EXPORT_BLOCKED" && error.issues.some(issue => issue.code === "GAME_PLAYABLE_CDN"),
  );
  // The same project is a perfectly usable zip: the rule is about the single-file format.
  const zipped = await store({ kind: "export", id: project.id, revision: written.project.revision });
  assert.ok(zipped.bytes > 0);
  assert.ok(zipped.issues.some(issue => issue.code === "GAME_EXTERNAL_REFERENCE"));
  await rm(root, { recursive: true, force: true });
});

test("an unknown artifact or format is refused before any work", async () => {
  const { root, store, project } = await seeded();
  await assert.rejects(() => store({ kind: "export", id: project.id, revision: project.revision, artifact: "release" }), /无效的导出产物/);
  await assert.rejects(() => store({ kind: "export", id: project.id, revision: project.revision, format: "apk" }), /无效的导出格式/);
  await assert.rejects(
    () => store({ kind: "export", id: project.id, revision: project.revision, artifact: "backup", format: "playable" }),
    /工程备份不能导出/,
  );
  await rm(root, { recursive: true, force: true });
});

test("an export without a starting revision is refused, and a stale one is a conflict", async () => {
  const { root, store, project } = await seeded();
  await assert.rejects(
    () => store({ kind: "export", id: project.id }),
    /导出需要以当前修订为起点/,
    "a missing revision must not look like a stale one",
  );
  await assert.rejects(() => store({ kind: "export", id: project.id, revision: "nope" }), /工程已被修改/);
  const planned = await store({ kind: "export", id: project.id, revision: project.revision });
  assert.equal(planned.revision, project.revision);
  await rm(root, { recursive: true, force: true });
});
