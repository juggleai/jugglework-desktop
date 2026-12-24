import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, realpath, readFile, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { automationSqliteAdapter } from "../automation/sqlite.js";
import { openRuntimeSqliteDatabase } from "../runtime-db.js";
import { HyperFramesProjectStore } from "./project-store.js";

const scope = { workspaceId: "workspace-1", sessionId: "session-1" };
const source = (text: string) => [{ path: "index.html", bytes: Buffer.from(text) }];

test('workspace revisions migrate once, verify on disk and refuse redirected writes', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hf-files-')));
  const db = automationSqliteAdapter(await openRuntimeSqliteDatabase(join(root,'state.sqlite')));
  try {
    const legacy = new HyperFramesProjectStore(db);
    legacy.claimSubmission(scope,'first');
    const {projectId} = legacy.createForSubmission(scope,'first',source('original'));
    const store = new HyperFramesProjectStore(db,root);
    const dir = join(root,'HyperFrames',projectId);
    const file = join(dir,'index.html');
    expect(store.readSubmission(scope,'first')?.revision).toBe(1);
    expect(await readFile(file,'utf8')).toBe('original');
    store.claimSubmission(scope,'second');
    store.createForSubmission(scope,'second',source('新版'));
    expect(await readFile(file,'utf8')).toBe('新版');
    expect(await readdir(dir)).toEqual(['index.html']);
    expect(store.readSubmission(scope,'first')).toBeNull();
    expect(()=>store.read(scope,projectId,1)).toThrow('revision_not_found');
    expect(db.get<{n:number}>('SELECT count(*) AS n FROM hyperframes_source_blobs')?.n).toBe(1);
    await writeFile(file,'篡改');
    expect(()=>store.readSubmission(scope,'second')).toThrow('manifest mismatch');
    expect(()=>store.restoreSubmission(scope,null)).toThrow();
    expect(()=>store.write(scope,projectId,2,source('replacement'))).toThrow();
    expect(await readFile(file,'utf8')).toBe('篡改');
    await rm(file);
    await writeFile(join(root,'outside'),'新版');
    await symlink(join(root,'outside'),file);
    expect(()=>store.write(scope,projectId,2,source('redirected'))).toThrow();
    expect(()=>store.restoreSubmission(scope,{turnId:'first',html:'original'})).toThrow();
    expect(store.currentSubmission(scope)?.revision).toBe(2);
    expect(await readFile(join(root,'outside'),'utf8')).toBe('新版');
  } finally { db.close(); await rm(root,{recursive:true,force:true}); }
});

test('undo, redo and branch use scoped manifests without saving historical source', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hf-undo-')));
  const db = automationSqliteAdapter(await openRuntimeSqliteDatabase(':memory:'));
  try {
    const store = new HyperFramesProjectStore(db, root);
    const submit = (id: string) => {
      store.claimSubmission(scope, id);
      return store.createForSubmission(scope, id, source(id));
    };
    const { projectId } = submit('one');
    const file = join(root, 'HyperFrames', projectId, 'index.html');
    submit('two');
    const first = { turnId: 'one', html: 'one' };
    const other = { ...scope, sessionId: 'other' };
    expect(store.submissionTarget(other, 'one')).toBeNull();
    expect(store.submissionTarget(scope, 'one')).toEqual({ projectId, revision: 1, turnId: 'one' });
    expect(() => store.restoreSubmission(other, first)).toThrow();
    expect(() => store.restoreSubmission(scope, { ...first, html: 'two' })).toThrow('manifest mismatch');
    expect(await readFile(file, 'utf8')).toBe('two');
    store.restoreSubmission(scope, first);
    expect(store.currentSubmission(scope)).toEqual(store.submissionTarget(scope, 'one'));
    expect(await readFile(file, 'utf8')).toBe('one');
    expect(submit('three')).toMatchObject({ projectId, revision: 3 });
    store.restoreSubmission(scope, null);
    expect(store.currentSubmission(scope)).toBeNull();
    expect(store.list(scope).projects).toEqual([]);
    await expect(readFile(file)).rejects.toThrow();
    const reopened = new HyperFramesProjectStore(db, root);
    reopened.restoreSubmission(scope, { turnId: 'two', html: 'two' });
    expect(await readFile(file, 'utf8')).toBe('two');
    reopened.restoreSubmission(scope, null);
    expect(submit('four')).toMatchObject({ projectId, revision: 4 });
    expect(db.all('SELECT * FROM hyperframes_source_blobs')).toHaveLength(0);
    expect(db.all('SELECT * FROM hyperframes_revisions')).toHaveLength(4);
  } finally { db.close(); await rm(root, { recursive: true, force: true }); }
});

test('legacy vN migration reads only the head and leaves both versions intact', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hf-legacy-')));
  const db = automationSqliteAdapter(await openRuntimeSqliteDatabase(':memory:'));
  try {
    const legacy = new HyperFramesProjectStore(db);
    for (const turn of ['one', 'two']) {
      legacy.claimSubmission(scope, turn);
      const { projectId, revision, manifest } = legacy.createForSubmission(scope, turn, source(turn));
      const dir = join(root, 'HyperFrames', projectId, `v${revision}`);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'index.html'), turn);
      db.run('UPDATE hyperframes_revisions SET manifest = ? WHERE revision = ?',
        [JSON.stringify({ storage: 'workspace-v1', manifest }), revision]);
    }
    const store = new HyperFramesProjectStore(db, root);
    const { projectId } = store.currentSubmission(scope)!;
    const dir = join(root, 'HyperFrames', projectId);
    expect(store.readSubmission(scope, 'one')).toBeNull();
    expect(store.readSubmission(scope, 'two')?.revision).toBe(2);
    expect(await readFile(join(dir, 'index.html'), 'utf8')).toBe('two');
    store.write(scope, projectId, 2, source('three'));
    expect((await readdir(dir)).sort()).toEqual(['index.html', 'v1', 'v2']);
    expect(await readFile(join(dir, 'v1', 'index.html'), 'utf8')).toBe('one');
    expect(await readFile(join(dir, 'v2', 'index.html'), 'utf8')).toBe('two');
  } finally { db.close(); await rm(root, { recursive: true, force: true }); }
});

test("scoped revisions persist across connections and preserve exact historical bytes", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-store-"));
  const path = join(root, "state.sqlite");
  try {
    const firstDb = await openRuntimeSqliteDatabase(path);
    const first = new HyperFramesProjectStore(automationSqliteAdapter(firstDb));
    expect(first.claimSubmission(scope, "turn-1")).toBe(true);
    const linked = first.createForSubmission(scope, "turn-1", source("<p>submitted</p>"));
    first.write(scope, linked.projectId, 1, source("<p>new head</p>"));
    expect(first.claimSubmission(scope, "unresolved-turn")).toBe(true);
    const { projectId } = first.create(scope, source("<p>日本語\r\n</p>"));
    first.write(scope, projectId, 1, source("<p>second</p>"));
    firstDb.close();
    const secondDb = await openRuntimeSqliteDatabase(path);
    try {
      const second = new HyperFramesProjectStore(automationSqliteAdapter(secondDb));
      expect(second.read(scope, projectId).revision).toBe(2);
      expect(second.list(scope)).toEqual({ projects: [projectId, linked.projectId].sort().map(projectId => ({ projectId, revision: 2 })), nextCursor: null });
      expect(second.claimSubmission(scope, "turn-1")).toBe(false);
      expect(second.claimSubmission(scope, "unresolved-turn")).toBe(false);
      expect(second.readSubmission(scope, "turn-1")?.revision).toBe(1);
      expect(second.readSubmission(scope, "unresolved-turn")).toBeNull();
      expect(Buffer.from(second.read(scope, projectId, 1).files[0]!.bytes).toString()).toBe("<p>日本語\r\n</p>");
      expect(() => second.write(scope, projectId, 1, source("<p>stale</p>"))).toThrow("hyperframes_revision_conflict");
      for (const other of [{ ...scope, sessionId: "other" }, { ...scope, workspaceId: "other" }]) {
        expect(second.list(other)).toEqual({ projects: [], nextCursor: null });
        expect(() => second.read(other, projectId)).toThrow("hyperframes_project_not_found");
        expect(() => second.write(other, projectId, 2, source("<p>other</p>"))).toThrow("hyperframes_project_not_found");
      }
      expect(second.read(scope, projectId).revision).toBe(2);
    } finally { secondDb.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("project lookup is bounded and cursor paging neither repeats nor skips entries", async () => {
  const runtime = await openRuntimeSqliteDatabase(":memory:");
  try {
    const store = new HyperFramesProjectStore(automationSqliteAdapter(runtime));
    const ids = Array.from({ length: 51 }, () => store.create(scope, source("<p>source</p>")).projectId).sort();
    const first = store.list(scope);
    expect(first.projects.map(row => row.projectId)).toEqual(ids.slice(0, 50));
    expect(first.nextCursor).toBe(ids[49]!);
    const second = store.list(scope, first.nextCursor!);
    expect(second.projects.map(row => row.projectId)).toEqual(ids.slice(50));
    expect(second.nextCursor).toBeNull();
  } finally { runtime.close(); }
});

test("deduplicates project blobs and rejects corrupted bytes", async () => {
  const runtime = await openRuntimeSqliteDatabase(":memory:");
  try {
    const db = automationSqliteAdapter(runtime);
    const store = new HyperFramesProjectStore(db);
    const { projectId } = store.create(scope, source("<p>source</p>"));
    store.write(scope, projectId, 1, source("<p>source</p>"));
    expect(db.get<{ n: number }>("SELECT count(*) AS n FROM hyperframes_source_blobs")?.n).toBe(1);
    db.run("UPDATE hyperframes_source_blobs SET bytes = ?", [Buffer.from("unexpected")]);
    expect(() => store.read(scope, projectId)).toThrow("manifest mismatch");
  } finally { runtime.close(); }
});
