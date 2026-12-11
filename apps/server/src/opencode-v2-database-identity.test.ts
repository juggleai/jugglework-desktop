import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  advanceOpencodeV2DatabaseGeneration as advance,
  initializeEngineFirstOpencodeV2DatabaseIdentity as markBootstrapped,
  initializeFreshOpencodeV2DatabaseIdentity as initialize,
  verifyOpencodeV2DatabaseIdentity as verify,
  type OpencodeV2DatabaseAnchor,
} from "./opencode-v2-database-identity.js";

function fixture(run: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "opencode-v2-database-identity-"));
  try { run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

function withDb<T>(path: string, run: (db: Database) => T, options?: { readonly: true }): T {
  const db = options ? new Database(path, options) : new Database(path);
  try { return run(db); } finally { db.close(); }
}

function check(path: string, expected: OpencodeV2DatabaseAnchor | null) {
  return withDb(path, (db) => verify(db, expected).status, { readonly: true });
}

test("a host-provisioned marker survives reopen and a move, but not a new DB at the same path", () => fixture((dir) => {
  const path = join(dir, "candidate.sqlite");
  const moved = join(dir, "moved.sqlite");
  const original = withDb(path, (db) => {
    const anchor = initialize(db);
    expect(() => initialize(db)).toThrow("empty database");
    expect(verify(db, anchor).status).toBe("verified");
    return anchor;
  });
  expect(check(path, original)).toBe("verified");
  renameSync(path, moved);
  const replacement = withDb(path, initialize);
  expect(check(path, original)).toBe("different_database");
  expect(check(path, replacement)).toBe("verified");
  expect(check(moved, original)).toBe("verified");
}));

test("an existing unmarked DB is neither adopted nor blanketed with a new identity", () => fixture((dir) => {
  const path = join(dir, "candidate.sqlite");
  const anchor = withDb(join(dir, "other.sqlite"), initialize);
  withDb(path, (db) => db.exec("CREATE TABLE fixture_data (value TEXT); INSERT INTO fixture_data VALUES ('keep')"));

  expect(check(path, anchor)).toBe("missing_identity");
  withDb(path, (db) => {
    expect(() => initialize(db)).toThrow("empty database");
    expect(() => advance(db, anchor)).toThrow("missing_identity");
    expect(verify(db, anchor).status).toBe("missing_identity");
    expect(db.query("SELECT value FROM fixture_data").get()).toEqual({ value: "keep" });
  });
}));

test("engine-first marking requires the stopped bootstrap schema and does not restamp", () => fixture((dir) => {
  withDb(join(dir, "candidate.sqlite"), (db) => {
    expect(() => markBootstrapped(db)).toThrow("newly bootstrapped engine schema");
    db.exec("CREATE TABLE session_v2 (id TEXT, title TEXT); INSERT INTO session_v2 VALUES ('ses_old', 'existing')");
    expect(() => markBootstrapped(db)).toThrow("without sessions");
    db.exec("DELETE FROM session_v2");
    expect(() => initialize(db)).toThrow("empty database");
    const binding = markBootstrapped(db);
    expect(binding.generation).toBe(1);
    expect(() => markBootstrapped(db)).toThrow("without sessions or a marker");
    expect(verify(db, binding).status).toBe("verified");
  });
}));

test("the independent host checkpoint rejects a same-ID older snapshot and an unpublished advance", () => fixture((dir) => {
  const path = join(dir, "candidate.sqlite");
  const snapshot = join(dir, "before-checkpoint.sqlite");
  const hostPath = join(dir, "host-anchor.json"); // Test-owned; never part of the candidate restore.
  const loadAnchor = (): OpencodeV2DatabaseAnchor => JSON.parse(readFileSync(hostPath, "utf8"));
  const first = withDb(path, (db) => {
    const anchor = initialize(db);
    db.exec("CREATE TABLE fixture_data (value TEXT); INSERT INTO fixture_data VALUES ('before')");
    return anchor;
  });
  writeFileSync(hostPath, JSON.stringify(first));
  copyFileSync(path, snapshot); // All DB handles are closed.
  const next = withDb(path, (db) => {
    db.exec("INSERT INTO fixture_data VALUES ('after')");
    return advance(db, loadAnchor());
  });

  expect(next.databaseId).toBe(first.databaseId);
  expect(next.generation).toBe(first.generation + 1);
  expect(check(path, loadAnchor())).toBe("newer_generation"); // DB committed, host not yet published.
  writeFileSync(hostPath, JSON.stringify(next));
  expect(check(path, loadAnchor())).toBe("verified");

  renameSync(snapshot, path);
  expect(check(path, loadAnchor())).toBe("older_generation");
  withDb(path, (db) => {
    expect(() => advance(db, loadAnchor())).toThrow("older_generation");
    expect(verify(db, first).status).toBe("verified");
  });
  // Rolling back the host anchor too defeats this comparison.
  writeFileSync(hostPath, JSON.stringify(first));
  expect(check(path, loadAnchor())).toBe("verified");
}));

test("a WAL-aware snapshot sees committed identity, but an older snapshot from the same generation can match", () => fixture((dir) => {
  const path = join(dir, "candidate.sqlite");
  const snapshot = join(dir, "same-generation.sqlite");
  const anchor = withDb(path, (db) => {
    expect(db.query("PRAGMA journal_mode = WAL").get()).toEqual({ journal_mode: "wal" });
    db.exec("PRAGMA wal_autocheckpoint = 0");
    const anchor = initialize(db);
    db.exec("CREATE TABLE fixture_data (value TEXT); INSERT INTO fixture_data VALUES ('before')");
    expect(check(path, anchor)).toBe("verified"); // Independent reader before close/checkpoint.
    db.run("VACUUM main INTO ?", [snapshot]);
    db.exec("INSERT INTO fixture_data VALUES ('after')");
    expect(db.query("SELECT value FROM fixture_data ORDER BY rowid").all()).toEqual([{ value: "before" }, { value: "after" }]);
    return anchor;
  });

  renameSync(snapshot, path);
  withDb(path, (db) => {
    expect(verify(db, anchor).status).toBe("verified");
    expect(db.query("SELECT value FROM fixture_data ORDER BY rowid").all()).toEqual([{ value: "before" }]);
  }, { readonly: true });
}));

test("equal generation numbers on separately advanced copies do not match", () => fixture((dir) => {
  const path = join(dir, "candidate.sqlite");
  const copy = join(dir, "copy.sqlite");
  const first = withDb(path, initialize);
  copyFileSync(path, copy);
  const next = withDb(path, (db) => advance(db, first));
  const fork = withDb(copy, (db) => advance(db, first));
  expect(fork.generation).toBe(next.generation);
  expect(check(copy, next)).toBe("different_generation");
}));

test("missing or malformed anchors, malformed markers, and caller transactions fail closed", () => fixture((dir) => {
  const path = join(dir, "candidate.sqlite");
  withDb(path, (db) => {
    expect(() => db.transaction(() => initialize(db))()).toThrow("top-level transaction");
    const anchor = initialize(db);
    expect(verify(db, null).status).toBe("missing_anchor");
    expect(verify(db, { ...anchor, generation: 0 }).status).toBe("invalid_anchor");
    db.transaction(() => {
      expect(verify(db, anchor).status).toBe("unavailable");
      expect(() => advance(db, anchor)).toThrow("top-level transaction");
    })();
    db.exec("UPDATE jugglework_v2_candidate_identity SET generation_id = 'malformed'");
    expect(verify(db, anchor).status).toBe("invalid_identity");
  });
}));

test("an in-memory DB cannot be provisioned as a persistent candidate", () => {
  withDb(":memory:", (db) => {
    expect(() => initialize(db)).toThrow("on-disk main database");
    expect(db.query("SELECT name FROM main.sqlite_schema").all()).toEqual([]);
  });
});
