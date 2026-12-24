import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { automationSqliteAdapter } from "../automation/sqlite.js";
import { openRuntimeSqliteDatabase } from "../runtime-db.js";
import { HyperFramesProjectStore } from "./project-store.js";

const scope = { workspaceId: "workspace-1", sessionId: "session-1" };
const source = (text: string) => [{ path: "index.html", bytes: Buffer.from(text) }];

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
