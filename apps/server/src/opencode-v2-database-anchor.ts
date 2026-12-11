import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
  isOpencodeV2DatabaseAnchor,
  verifyOpencodeV2DatabaseIdentity,
  type OpencodeV2DatabaseAnchor,
} from "./opencode-v2-database-identity.js";

export type OpencodeV2DatabaseRevocation = Readonly<{
  previous: OpencodeV2DatabaseAnchor;
  token: string;
}>;

// The caller supplies a dedicated host-owned DB outside the candidate's restore
// domain, quiesces candidate use before revoking, and holds exclusive ownership
// through replacement, verification, publication and use.
const table = "main.jugglework_v2_host_anchor";

function requireHostHandle(hostDb: Database): void {
  if (hostDb.inTransaction) throw new Error("Host anchor requires a top-level transaction");
  const main = hostDb.query<{ name: string; file: string }, []>("PRAGMA database_list")
    .all().find(({ name }) => name === "main");
  if (!main?.file) throw new Error("Host anchor requires an on-disk main database");
}

function writeHost<T>(hostDb: Database, write: () => T): T {
  requireHostHandle(hostDb);
  // Per-connection, including for subsequent writes on a reopened handle.
  hostDb.exec("PRAGMA main.synchronous = EXTRA");
  return hostDb.transaction(() => {
    const mode = hostDb.query<{ journal_mode: string }, []>("PRAGMA main.journal_mode").get()?.journal_mode;
    if (mode !== "delete" && mode !== "wal") throw new Error("Host anchor requires DELETE or WAL journaling");
    return write();
  }).immediate();
}

function readHost(hostDb: Database) {
  const schema = hostDb.query<{ type: string }, []>(`SELECT type FROM main.sqlite_schema
    WHERE name = 'jugglework_v2_host_anchor'`).get();
  if (schema?.type !== "table") return null;
  const rows = hostDb.query<OpencodeV2DatabaseAnchor & { slot: number; token: string | null }, []>(`SELECT
    slot, database_id AS databaseId, generation, generation_id AS generationId, restore_token AS token
    FROM ${table} LIMIT 2`).all();
  const row = rows[0];
  if (rows.length !== 1 || row.slot !== 1 || !isOpencodeV2DatabaseAnchor(row)) return null;
  const { databaseId, generation, generationId, token } = row;
  return token === null || typeof token === "string" ? { anchor: { databaseId, generation, generationId }, token } : null;
}

function matches(actual: OpencodeV2DatabaseAnchor, expected: OpencodeV2DatabaseAnchor): boolean {
  return actual.databaseId === expected.databaseId && actual.generation === expected.generation
    && actual.generationId === expected.generationId;
}

/** Provision once for a newly provisioned candidate and empty host DB. Never bootstrap on restart or restore. */
export function initializeOpencodeV2DatabaseAnchor(
  hostDb: Database, candidateDb: Database, initial: OpencodeV2DatabaseAnchor,
): void {
  writeHost(hostDb, () => {
    if (hostDb.query("SELECT 1 FROM main.sqlite_schema LIMIT 1").get()) {
      throw new Error("Host anchor can only be initialized on an empty database");
    }
    if (!isOpencodeV2DatabaseAnchor(initial) || initial.generation !== 1
      || verifyOpencodeV2DatabaseIdentity(candidateDb, initial).status !== "verified") {
      throw new Error("Initial host anchor requires a matching first-generation candidate");
    }
    hostDb.exec(`CREATE TABLE ${table} (
      slot INTEGER PRIMARY KEY CHECK (slot = 1),
      database_id TEXT NOT NULL,
      generation INTEGER NOT NULL CHECK (generation BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}),
      generation_id TEXT NOT NULL,
      restore_token TEXT
    ) STRICT`);
    hostDb.query(`INSERT INTO ${table} VALUES (1, ?, ?, ?, NULL)`)
      .run(initial.databaseId, initial.generation, initial.generationId);
  });
}

/** A CAS against the active tuple. Replace candidate files only after this returns a committed receipt. */
export function revokeOpencodeV2DatabaseAnchorForRestore(
  hostDb: Database, expected: OpencodeV2DatabaseAnchor,
): OpencodeV2DatabaseRevocation | null {
  if (!isOpencodeV2DatabaseAnchor(expected)) return null;
  return writeHost(hostDb, () => {
    const current = readHost(hostDb);
    if (!current || current.token !== null || !matches(current.anchor, expected)) return null;
    const token = randomUUID();
    const { changes } = hostDb.query(`UPDATE ${table} SET restore_token = ? WHERE slot = 1`).run(token);
    if (changes !== 1) throw new Error("Host anchor revocation was not recorded");
    return { previous: current.anchor, token };
  });
}

/**
 * Publish a verified successor in the same lineage, never the revoked binding.
 * The caller must finish the restore and durably commit the candidate marker
 * first (e.g. advance a restored copy that matches `revocation.previous`).
 * This is not a rebind for a different database or an older checkpoint.
 * The receipt is one-shot; a lost receipt leaves adoption blocked.
 * The IMMEDIATE transaction makes the comparison and host update one CAS.
 */
export function publishOpencodeV2DatabaseAnchorAfterRestore(
  hostDb: Database, candidateDb: Database, revocation: OpencodeV2DatabaseRevocation, next: OpencodeV2DatabaseAnchor,
): boolean {
  if (!revocation || !isOpencodeV2DatabaseAnchor(revocation.previous) || typeof revocation.token !== "string"
    || !isOpencodeV2DatabaseAnchor(next)) return false;
  return writeHost(hostDb, () => {
    const current = readHost(hostDb);
    if (!current || current.token !== revocation.token || !matches(current.anchor, revocation.previous)
      || next.databaseId !== current.anchor.databaseId || next.generation !== current.anchor.generation + 1
      || next.generationId === current.anchor.generationId
      || verifyOpencodeV2DatabaseIdentity(candidateDb, next).status !== "verified") return false;
    const { changes } = hostDb.query(`UPDATE ${table} SET generation = ?, generation_id = ?, restore_token = NULL
      WHERE slot = 1`).run(next.generation, next.generationId);
    if (changes !== 1) throw new Error("Host anchor successor was not published");
    return true;
  });
}

/**
 * Read-only eligibility for records stamped with exactly `expected`, not a lease
 * or session authorization. Missing, invalid, revoked and unavailable all deny.
 * Rolling back both stores, or restoring a same-generation snapshot without
 * recording host revocation, is indistinguishable from continuity.
 */
export function canResumeOpencodeV2DatabaseBinding(
  hostDb: Database, candidateDb: Database, expected: OpencodeV2DatabaseAnchor,
): boolean {
  if (!isOpencodeV2DatabaseAnchor(expected)) return false;
  try {
    requireHostHandle(hostDb);
    return hostDb.transaction(() => {
      const current = readHost(hostDb);
      return !!current && current.token === null && matches(current.anchor, expected)
        && verifyOpencodeV2DatabaseIdentity(candidateDb, expected).status === "verified";
    })();
  } catch {
    return false;
  }
}

/** Read the startup tuple from the independent host store, never from the candidate. */
export function readActiveOpencodeV2DatabaseAnchor(hostDb: Database): OpencodeV2DatabaseAnchor | null {
  requireHostHandle(hostDb);
  const current = hostDb.transaction(() => readHost(hostDb))();
  return current?.token === null ? current.anchor : null;
}
