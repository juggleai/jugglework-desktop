import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { automationSqliteAdapter } from "../automation/sqlite.js";
import { openRuntimeSqliteDatabase } from "../runtime-db.js";
import { HyperFramesProjectStore } from "./project-store.js";
import {
  createHyperFramesSourceToolService, hyperFramesSourceToolSchemas as schemas,
  type HyperFramesSourceToolAuthority, type HyperFramesSourceToolResult,
} from "./source-tools.js";
import { sourceSnapshotLimits } from "./snapshot.js";

const scope = { workspaceId: "workspace-one", sessionId: "session-one" };
const project = "0fe50dc8-8f77-4b55-a0b8-b4af9c9e0d50";
const tree = (content = "<p>草稿</p>") => [{ path: "index.html", content }];
const auth = { resolveAuthenticatedScope: () => scope, allow: () => true };
const value = (result: HyperFramesSourceToolResult) => {
  if (!result.ok) throw new Error(result.error);
  return result;
};

test("schemas are strict, serializable and accept only bounded inline source and portable paths", () => {
  for (const schema of Object.values(schemas)) expect(z.toJSONSchema(schema).additionalProperties).toBe(false);
  expect(schemas.hf_read.safeParse({ projectId: project, revision: 1, path: "scenes/one.html" }).success).toBe(true);
  for (const path of ["/tmp/a", "C:/a", "C:\\a", "\\\\host\\a", "../a", "a/../../b", "a//b", "a/", "./a",
    "a%2fb", "a\n", "a/NUL.txt", "a/ending.", `a/${"b".repeat(81)}`]) {
    expect(schemas.hf_read.safeParse({ projectId: project, path }).success).toBe(false);
    expect(schemas.hf_create.safeParse({ files: [{ path, content: "text" }] }).success).toBe(false);
  }
  for (const revision of ["1", 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(schemas.hf_read.safeParse({ projectId: project, revision }).success).toBe(false);
    expect(schemas.hf_write_files.safeParse({ projectId: project, expectedRevision: revision, files: tree() }).success).toBe(false);
  }
  expect(schemas.hf_create.safeParse({ files: [] }).success).toBe(false);
  expect(schemas.hf_create.safeParse({ files: Array.from({ length: sourceSnapshotLimits.files + 1 }, () => tree()[0]) }).success).toBe(false);
  for (const files of [null, "index.html", [null], [{ path: "index.html", content: 123 }], [{ path: "index.html" }]]) {
    expect(schemas.hf_create.safeParse({ files }).success).toBe(false);
  }
  expect(schemas.hf_create.safeParse({ files: tree("\ud800") }).success).toBe(false);
  expect(schemas.hf_create.safeParse({ files: tree("界".repeat(Math.floor(sourceSnapshotLimits.fileBytes / 3) + 1)) }).success).toBe(false);
  const largeText = "a".repeat(sourceSnapshotLimits.fileBytes);
  const largeTree = Array.from({ length: 5 }, (_, i) => ({ path: `file-${i}.js`, content: largeText }));
  expect(schemas.hf_create.safeParse({ files: largeTree }).success).toBe(false);
  expect(schemas.hf_create.safeParse({ files: [{ ...tree()[0], scope }] }).success).toBe(false);
  expect(schemas.hf_read.safeParse({ projectId: "/tmp/a" }).success).toBe(false);
});

test("dispatch denies absent, malformed, revoked, or failed authority before store access", async () => {
  let hits = 0;
  const unexpected = () => { hits++; throw new Error("unexpected store access"); };
  const store = { create: unexpected, read: unexpected, write: unexpected };
  const authorities: HyperFramesSourceToolAuthority[] = [
    {}, { allow: auth.allow }, { resolveAuthenticatedScope: auth.resolveAuthenticatedScope },
    { ...auth, resolveAuthenticatedScope: () => null },
    { ...auth, resolveAuthenticatedScope: () => ({ ...scope, sessionId: " " }) },
    { ...auth, resolveAuthenticatedScope: async () => { throw new Error("private scope failure"); } },
    { ...auth, allow: () => false },
    { ...auth, allow: () => "true" as unknown as boolean },
    { ...auth, allow: async () => { throw new Error("private gate failure"); } },
  ];
  for (const authority of authorities) {
    const service = createHyperFramesSourceToolService(store, authority);
    expect(await service.execute("hf_create", { files: tree() })).toEqual({ ok: false, error: "denied" });
    expect(await service.execute("hf_read", { projectId: project })).toEqual({ ok: false, error: "denied" });
    expect(await service.execute("hf_write_files", { projectId: project, expectedRevision: 1, files: tree() }))
      .toEqual({ ok: false, error: "denied" });
  }
  const allowed = createHyperFramesSourceToolService(store, auth);
  for (const tool of ["constructor", "__proto__", "hf_validate", "hf_proof", "hf_export_status", null]) {
    expect(await allowed.execute(tool, {})).toEqual({ ok: false, error: "unknown-tool" });
  }
  for (const injected of [{ scope }, scope, { absolutePath: "/tmp/index.html" }, { directory: "/tmp" }]) {
    expect(await allowed.execute("hf_create", { files: tree(), ...injected })).toEqual({ ok: false, error: "invalid-arguments" });
    expect(await allowed.execute("hf_read", { projectId: project, ...injected })).toEqual({ ok: false, error: "invalid-arguments" });
    expect(await allowed.execute("hf_write_files", { projectId: project, expectedRevision: 1, files: tree(), ...injected }))
      .toEqual({ ok: false, error: "invalid-arguments" });
  }
  expect(hits).toBe(0);
  expect(await allowed.execute("hf_read", { projectId: project })).toEqual({ ok: false, error: "storage-failure" });
  expect(hits).toBe(1);
});

test("store adapter reloads the scoped head and historical UTF-8 without evaluating source", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-tools-"));
  const dbPath = join(root, "state.sqlite");
  const original = "\uFEFF<p>原稿 🐱</p>\r\n";
  const updated = "<p>第二版</p>";
  try {
    const firstDb = await openRuntimeSqliteDatabase(dbPath);
    let projectId: string;
    let first: ReturnType<typeof value>;
    let second: ReturnType<typeof value>;
    try {
      const service = createHyperFramesSourceToolService(new HyperFramesProjectStore(automationSqliteAdapter(firstDb)), auth);
      first = value(await service.execute("hf_create", { files: [...tree(original), { path: "styles/site.css", content: "p{}" }] }));
      projectId = first.projectId;
      expect(first.revision).toBe(1);
      expect(first.manifest.files.map(file => file.path)).toEqual(["index.html", "styles/site.css"]);
      expect(first.manifest.files[0]?.size).toBe(Buffer.byteLength(original));
      for (const files of [[{ path: "other.html", content: "text" }], [...tree(), { path: "INDEX.html", content: "text" }]]) {
        expect(await service.execute("hf_write_files", { projectId, expectedRevision: 1, files }))
          .toEqual({ ok: false, error: "invalid-source" });
      }
      second = value(await service.execute("hf_write_files", { projectId, expectedRevision: 1, files: tree(updated) }));
      expect(second.revision).toBe(2);
      expect(second.manifest.id).not.toBe(first.manifest.id);
      expect(await service.execute("hf_write_files", { projectId, expectedRevision: 1, files: tree() }))
        .toEqual({ ok: false, error: "revision-conflict" });
    } finally { firstDb.close(); }

    const secondDb = await openRuntimeSqliteDatabase(dbPath);
    try {
      const store = new HyperFramesProjectStore(automationSqliteAdapter(secondDb));
      let session = scope;
      let enabled = true;
      const service = createHyperFramesSourceToolService(store, {
        resolveAuthenticatedScope: async () => session,
        allow: async (resolved, tool) => enabled && Object.isFrozen(resolved) && tool !== "hf_create",
      });
      for (const other of [{ ...scope, sessionId: "session-two" }, { ...scope, workspaceId: "workspace-two" }]) {
        session = other;
        expect(await service.execute("hf_read", { projectId })).toEqual({ ok: false, error: "project-not-found" });
        expect(await service.execute("hf_write_files", { projectId, expectedRevision: 2, files: tree() }))
          .toEqual({ ok: false, error: "project-not-found" });
      }
      session = scope;
      expect(await service.execute("hf_read", { projectId })).toEqual(second);
      expect(await service.execute("hf_read", { projectId, path: "index.html" }))
        .toEqual({ ...second, file: { path: "index.html", content: updated } });
      expect(await service.execute("hf_read", { projectId, revision: 1, path: "index.html" }))
        .toEqual({ ...first, file: { path: "index.html", content: original } });
      expect(await service.execute("hf_read", { projectId, path: "styles/site.css" })).toEqual({ ok: false, error: "file-not-found" });
      expect(await service.execute("hf_read", { projectId, revision: 3 })).toEqual({ ok: false, error: "revision-not-found" });
      const binary = store.create(scope, [{ path: "index.html", bytes: new Uint8Array([0xff]) }]);
      expect(await service.execute("hf_read", { projectId: binary.projectId, path: "index.html" }))
        .toEqual({ ok: false, error: "file-not-utf8" });
      expect(await service.execute("hf_create", { files: tree() })).toEqual({ ok: false, error: "denied" });
      enabled = false;
      expect(await service.execute("hf_read", { projectId })).toEqual({ ok: false, error: "denied" });
    } finally { secondDb.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});
