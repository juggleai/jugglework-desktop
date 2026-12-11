import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canResumeOpencodeV2DatabaseBinding as canResume,
  initializeOpencodeV2DatabaseAnchor as initializeAnchor,
  publishOpencodeV2DatabaseAnchorAfterRestore as publish,
  revokeOpencodeV2DatabaseAnchorForRestore as revoke,
} from "./opencode-v2-database-anchor.js";
import {
  advanceOpencodeV2DatabaseGeneration as advance,
  initializeFreshOpencodeV2DatabaseIdentity as initializeIdentity,
  verifyOpencodeV2DatabaseIdentity as verify,
} from "./opencode-v2-database-identity.js";

function fixture(run: (paths: { host: string; candidate: string; snapshot: string; hostSnapshot: string }) => void) {
  const dir = mkdtempSync(join(tmpdir(), "opencode-v2-database-anchor-"));
  try {
    const hostDir = join(dir, "host");
    const candidateDir = join(dir, "candidate");
    mkdirSync(hostDir);
    mkdirSync(candidateDir);
    run({
      host: join(hostDir, "anchor.sqlite"), candidate: join(candidateDir, "candidate.sqlite"),
      snapshot: join(dir, "candidate-backup.sqlite"), hostSnapshot: join(dir, "host-backup.sqlite"),
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function withDb<T>(path: string, run: (db: Database) => T, options?: { readonly: true }): T {
  const db = new Database(path, options);
  try { return run(db); } finally { db.close(); }
}

function provision(host: string, candidate: string) {
  return withDb(host, (hostDb) => withDb(candidate, (candidateDb) => {
    const first = initializeIdentity(candidateDb);
    initializeAnchor(hostDb, candidateDb, first);
    candidateDb.exec("CREATE TABLE fixture_data (value TEXT); INSERT INTO fixture_data VALUES ('before')");
    return first;
  }));
}

test("committed revocation survives reopen before and after replacement, including an identical marker", () => fixture(({ host, candidate, snapshot }) => {
  const first = provision(host, candidate);
  copyFileSync(candidate, snapshot);
  withDb(candidate, (db) => db.exec("INSERT INTO fixture_data VALUES ('after')"));

  withDb(host, (hostDb) => withDb(candidate, (candidateDb) => {
    expect(canResume(hostDb, candidateDb, first)).toBe(true);
    expect(revoke(hostDb, { ...first, generationId: randomUUID() })).toBeNull();
    expect(revoke(hostDb, first)).not.toBeNull(); // Discard the receipt as if interrupted.
  }));
  withDb(host, (hostDb) => withDb(candidate, (candidateDb) => {
    expect(canResume(hostDb, candidateDb, first)).toBe(false);
    expect(revoke(hostDb, first)).toBeNull();
  }));

  copyFileSync(snapshot, candidate);
  withDb(host, (hostDb) => withDb(candidate, (candidateDb) => {
    expect(verify(candidateDb, first).status).toBe("verified");
    expect(canResume(hostDb, candidateDb, first)).toBe(false);
    expect(() => initializeAnchor(hostDb, candidateDb, first)).toThrow("empty database");
  }));
  const next = withDb(candidate, (candidateDb) => advance(candidateDb, first));
  // Interruption after the candidate commit does not automatically publish its marker.
  withDb(host, (hostDb) => withDb(candidate, (candidateDb) => {
    expect(canResume(hostDb, candidateDb, first)).toBe(false);
    expect(canResume(hostDb, candidateDb, next)).toBe(false);
  }, { readonly: true }), { readonly: true });
}));

test("only the current receipt can publish a verified successor; publication does not revive the old binding", () => fixture(({ host, candidate, snapshot }) => {
  const first = provision(host, candidate);
  copyFileSync(candidate, snapshot);
  const receipt = withDb(host, (hostDb) => {
    expect(hostDb.query("PRAGMA main.journal_mode = WAL").get()).toEqual({ journal_mode: "wal" });
    return revoke(hostDb, first)!;
  });
  copyFileSync(snapshot, candidate);

  withDb(host, (hostDb) => withDb(candidate, (candidateDb) => {
    expect(publish(hostDb, candidateDb, receipt, first)).toBe(false);
    expect(publish(hostDb, candidateDb, receipt, { ...first, generation: 2, generationId: randomUUID() })).toBe(false);
    expect(canResume(hostDb, candidateDb, first)).toBe(false);
    const next = advance(candidateDb, first);
    expect(publish(hostDb, candidateDb, { ...receipt, token: randomUUID() }, next)).toBe(false);
    expect(publish(hostDb, candidateDb, { ...receipt, previous: next }, next)).toBe(false);
    candidateDb.transaction(() => {
      expect(publish(hostDb, candidateDb, receipt, next)).toBe(false);
    })();
    expect(canResume(hostDb, candidateDb, next)).toBe(false);
    expect(publish(hostDb, candidateDb, receipt, next)).toBe(true);

    // An independent connection sees the committed CAS and cannot reuse the receipt.
    withDb(host, (otherHostDb) => {
      expect(canResume(otherHostDb, candidateDb, next)).toBe(true);
      expect(canResume(otherHostDb, candidateDb, first)).toBe(false);
      expect(publish(otherHostDb, candidateDb, receipt, next)).toBe(false);
      expect(revoke(otherHostDb, first)).toBeNull();
      expect(revoke(otherHostDb, next)).not.toBeNull();
    });
    const third = advance(candidateDb, next);
    expect(publish(hostDb, candidateDb, receipt, third)).toBe(false);
    expect(canResume(hostDb, candidateDb, third)).toBe(false);
  }));
}));

test("a failed publication rolls back the host write without clearing the persisted revocation", () => fixture(({ host, candidate }) => {
  const first = provision(host, candidate);
  const receipt = withDb(host, (hostDb) => revoke(hostDb, first)!);
  const next = withDb(candidate, (candidateDb) => advance(candidateDb, first));
  withDb(host, (hostDb) => withDb(candidate, (candidateDb) => {
    // FAIL leaves the earlier row change in the transaction; the host transaction must roll it back.
    hostDb.exec(`CREATE TRIGGER fixture_fail_publish AFTER UPDATE ON jugglework_v2_host_anchor
      BEGIN SELECT RAISE(FAIL, 'fixture write failure'); END`);
    expect(() => publish(hostDb, candidateDb, receipt, next)).toThrow("fixture write failure");
  }));
  withDb(host, (hostDb) => withDb(candidate, (candidateDb) => {
    expect(canResume(hostDb, candidateDb, next)).toBe(false);
    expect(revoke(hostDb, first)).toBeNull();
    hostDb.exec("DROP TRIGGER fixture_fail_publish");
    expect(publish(hostDb, candidateDb, receipt, next)).toBe(true);
  }));
}));

test("missing or unreadable state denies, and revocation cannot be acknowledged in an outer or unsafe transaction", () => fixture(({ host, candidate }) => {
  const first = withDb(candidate, initializeIdentity);
  withDb(host, (hostDb) => withDb(candidate, (candidateDb) => {
    expect(canResume(hostDb, candidateDb, first)).toBe(false);
    expect(revoke(hostDb, first)).toBeNull();
    expect(hostDb.query("SELECT name FROM main.sqlite_schema").all()).toEqual([]);
    initializeAnchor(hostDb, candidateDb, first);
    hostDb.transaction(() => {
      expect(canResume(hostDb, candidateDb, first)).toBe(false);
      expect(() => revoke(hostDb, first)).toThrow("top-level transaction");
    })();
    expect(hostDb.query("PRAGMA main.journal_mode = MEMORY").get()).toEqual({ journal_mode: "memory" });
    expect(() => revoke(hostDb, first)).toThrow("DELETE or WAL journaling");
    expect(canResume(hostDb, candidateDb, first)).toBe(true);
    candidateDb.exec("DROP TABLE jugglework_v2_candidate_identity");
    expect(canResume(hostDb, candidateDb, first)).toBe(false);
  }));
}));

test("limits: an unmarked same-generation restore and a coordinated rollback of both stores can match", () => fixture(({ host, candidate, snapshot, hostSnapshot }) => {
  const first = provision(host, candidate);
  copyFileSync(candidate, snapshot);
  copyFileSync(host, hostSnapshot);
  withDb(candidate, (db) => db.exec("INSERT INTO fixture_data VALUES ('after')"));

  copyFileSync(snapshot, candidate); // No host-side revocation was recorded.
  withDb(host, (hostDb) => withDb(candidate, (candidateDb) => {
    expect(canResume(hostDb, candidateDb, first)).toBe(true);
    expect(candidateDb.query("SELECT value FROM fixture_data").all()).toEqual([{ value: "before" }]);
    const receipt = revoke(hostDb, first)!;
    expect(publish(hostDb, candidateDb, receipt, advance(candidateDb, first))).toBe(true);
  }));

  copyFileSync(snapshot, candidate);
  withDb(host, (hostDb) => withDb(candidate, (candidateDb) => {
    expect(canResume(hostDb, candidateDb, first)).toBe(false);
  }));
  copyFileSync(hostSnapshot, host);
  withDb(host, (hostDb) => withDb(candidate, (candidateDb) => {
    expect(canResume(hostDb, candidateDb, first)).toBe(true);
  }));
}));
