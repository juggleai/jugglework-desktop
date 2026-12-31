import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createProjectStore } from "./projectStore.mjs";

// Not a benchmark: a guard that the counters exist, move, and stay inside a
// budget loose enough to survive a slow CI runner. Real numbers are recorded in
// openspec/changes/add-jugglegame-ai-studio/performance.md.
const budgets = {
  revisionMs: 4000,
  cachedRevisionMs: 4000,
  listMs: 8000,
  exportMs: 20000,
  packageBytes: 8 * 1024 * 1024,
};

async function timed(fn) {
  const started = process.hrtime.bigint();
  const value = await fn();
  return { value, ms: Number(process.hrtime.bigint() - started) / 1e6 };
}

test("a revision is measured, and an unchanged tree is served from the cache", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "jugglegame-perf-"));
  const store = await createProjectStore(root);
  const { project } = await store({ kind: "create", brief: "做一个三十秒躲障碍的小游戏" });

  const first = await timed(() => store({ kind: "open", id: project.id }));
  assert.ok(first.ms < budgets.revisionMs, `first revision took ${first.ms.toFixed(0)}ms`);
  const firstMetrics = store.metrics();
  assert.ok(firstMetrics.revisions > 0, "the counter tracks revisions");
  assert.ok(firstMetrics.files > 0, "the counter tracks files");
  assert.ok(firstMetrics.lastMs >= 0);

  const second = await timed(() => store({ kind: "open", id: project.id }));
  assert.ok(second.ms < budgets.cachedRevisionMs, `cached revision took ${second.ms.toFixed(0)}ms`);
  const secondMetrics = store.metrics();
  assert.ok(secondMetrics.cached > firstMetrics.cached, "an unchanged tree hits the per-file cache");
  assert.equal(secondMetrics.hashed, firstMetrics.hashed, "nothing was re-hashed");
  assert.equal(second.value.project.revision, first.value.project.revision);

  const listed = await timed(() => store({ kind: "list" }));
  assert.ok(listed.ms < budgets.listMs, `listing took ${listed.ms.toFixed(0)}ms`);
  assert.equal(listed.value.projects.length, 1);
  await rm(root, { recursive: true, force: true });
});

test("a large asset is hashed without breaking the revision budget", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "jugglegame-perf-large-"));
  const store = await createProjectStore(root);
  const { project } = await store({ kind: "create", brief: "做一个大素材游戏" });
  // 6 MiB cross the streaming threshold, so the chunked path is the one measured.
  const big = Buffer.alloc(6 * 1024 * 1024, 7).toString("base64");
  const written = await timed(() => store({
    kind: "write", id: project.id, revision: project.revision,
    files: [{ name: "assets/big.bin", base64: big }],
  }));
  assert.ok(written.ms < budgets.revisionMs * 3, `large write took ${written.ms.toFixed(0)}ms`);
  const reopened = await timed(() => store({ kind: "open", id: project.id }));
  assert.ok(reopened.ms < budgets.revisionMs * 2, `large revision took ${reopened.ms.toFixed(0)}ms`);
  await rm(root, { recursive: true, force: true });
});

test("an export measures its own time and size", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "jugglegame-perf-export-"));
  const store = await createProjectStore(root);
  const { project } = await store({ kind: "create", brief: "做一个导出性能测试" });
  await store({ kind: "validate", id: project.id });
  const opened = (await store({ kind: "open", id: project.id })).project;

  const runtime = await timed(() => store({ kind: "export", id: project.id, revision: opened.revision, confirmExternal: true }));
  assert.ok(runtime.ms < budgets.exportMs, `runtime export took ${runtime.ms.toFixed(0)}ms`);
  assert.ok(runtime.value.bytes < budgets.packageBytes, `runtime package was ${runtime.value.bytes} bytes`);

  const backup = await timed(() => store({ kind: "export", id: project.id, revision: opened.revision, artifact: "backup", confirmExternal: true }));
  assert.ok(backup.ms < budgets.exportMs, `backup export took ${backup.ms.toFixed(0)}ms`);
  assert.ok(backup.value.bytes < budgets.packageBytes, `backup was ${backup.value.bytes} bytes`);
  await rm(root, { recursive: true, force: true });
});

test("the bundled resource package stays small enough to install", async () => {
  // 48 files: the service bundle, four templates, two licence files.
  const manifest = JSON.parse(await readFile(new URL("../../apps/desktop/resources/juggleGame/manifest.json", import.meta.url), "utf8").catch(() => "null"));
  if (!manifest) return; // the package is generated; the build test covers it when it is absent.
  assert.ok(Object.keys(manifest.files).length < 200, "the package is a handful of files, not a tree");
  const root = new URL("../../apps/desktop/resources/juggleGame/", import.meta.url);
  let total = 0;
  for (const name of Object.keys(manifest.files)) total += (await stat(new URL(name, root))).size;
  assert.ok(total < budgets.packageBytes, `package was ${total} bytes`);
});
