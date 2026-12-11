import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";

/** The host's expected tuple, kept outside the candidate DB's restore domain. */
export type OpencodeV2DatabaseAnchor = Readonly<{
  databaseId: string;
  generation: number;
  generationId: string;
}>;

type IdentityRead = { status: "found"; anchor: OpencodeV2DatabaseAnchor }
  | { status: "missing_identity" | "invalid_identity" };
type Comparison = { status: "verified" | "missing_identity" | "invalid_identity" | "different_database"
  | "older_generation" | "newer_generation" | "different_generation" };
type Verification = Comparison | { status: "missing_anchor" | "invalid_anchor" | "unavailable" };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isId = (id: unknown): id is string => typeof id === "string" && id.length === 36 && uuid.test(id);

export function isOpencodeV2DatabaseAnchor(value: unknown): value is OpencodeV2DatabaseAnchor {
  if (!value || typeof value !== "object") return false;
  const { databaseId, generation, generationId } = value as Partial<OpencodeV2DatabaseAnchor>;
  return isId(databaseId) && isId(generationId)
    && typeof generation === "number" && Number.isSafeInteger(generation) && generation >= 1;
}

function readIdentity(candidateDb: Database): IdentityRead {
  const schema = candidateDb.query<{ type: string }, []>(`SELECT type FROM main.sqlite_schema
    WHERE name = 'jugglework_v2_candidate_identity'`).get();
  if (!schema) return { status: "missing_identity" };
  if (schema.type !== "table") return { status: "invalid_identity" };
  const rows = candidateDb.query<OpencodeV2DatabaseAnchor & { slot: number }, []>(`SELECT slot,
    database_id AS databaseId, generation, generation_id AS generationId
    FROM main.jugglework_v2_candidate_identity LIMIT 2`).all();
  const row = rows[0];
  if (rows.length !== 1 || row.slot !== 1 || !isOpencodeV2DatabaseAnchor(row)) return { status: "invalid_identity" };
  const { databaseId, generation, generationId } = row;
  return { status: "found", anchor: { databaseId, generation, generationId } };
}

function compare(identity: IdentityRead, expected: OpencodeV2DatabaseAnchor): Comparison {
  if (identity.status !== "found") return identity;
  const actual = identity.anchor;
  if (actual.databaseId !== expected.databaseId) return { status: "different_database" };
  if (actual.generation < expected.generation) return { status: "older_generation" };
  if (actual.generation > expected.generation) return { status: "newer_generation" };
  if (actual.generationId !== expected.generationId) return { status: "different_generation" };
  return { status: "verified" };
}

function requireCandidateHandle(candidateDb: Database): void {
  if (candidateDb.inTransaction) throw new Error("Candidate identity requires a top-level transaction");
  const main = candidateDb.query<{ name: string; file: string }, []>("PRAGMA database_list")
    .all().find(({ name }) => name === "main");
  if (!main?.file) throw new Error("Candidate identity requires an on-disk main database");
}

/**
 * Provision once, on an already-open, newly allocated, empty on-disk SQLite DB
 * explicitly owned by the host for this candidate. Call before engine schema
 * creation. No path is accepted, and restart/restore must never bootstrap an anchor.
 * The host supplies SQLite durability settings and persists the returned tuple
 * independently before publishing the new binding.
 */
export function initializeFreshOpencodeV2DatabaseIdentity(candidateDb: Database): OpencodeV2DatabaseAnchor {
  requireCandidateHandle(candidateDb);
  return candidateDb.transaction(() => {
    if (candidateDb.query("SELECT 1 FROM main.sqlite_schema LIMIT 1").get()) {
      throw new Error("Candidate identity can only be initialized on an empty database");
    }
    return writeFirstIdentity(candidateDb);
  }).immediate();
}

/**
 * Only for a host's exclusive, just-allocated DB after its private first boot
 * has cleanly exited. The schema/emptiness checks are sanity checks, not proof
 * of that provenance. Never call on reopen, on imported data, or with a live engine.
 */
export function initializeEngineFirstOpencodeV2DatabaseIdentity(candidateDb: Database): OpencodeV2DatabaseAnchor {
  requireCandidateHandle(candidateDb);
  candidateDb.exec("PRAGMA main.synchronous = EXTRA");
  return candidateDb.transaction(() => {
    const mode = candidateDb.query<{ journal_mode: string }, []>("PRAGMA main.journal_mode").get()?.journal_mode;
    if (mode !== "delete" && mode !== "wal") throw new Error("Candidate marker requires DELETE or WAL journaling");
    if (readIdentity(candidateDb).status !== "missing_identity"
      || !candidateDb.query("SELECT type FROM main.sqlite_schema WHERE name = 'session_v2' AND type = 'table'").get()
      || candidateDb.query("SELECT id, title FROM main.session_v2 LIMIT 1").get()) {
      throw new Error("Candidate marker requires a newly bootstrapped engine schema without sessions or a marker");
    }
    return writeFirstIdentity(candidateDb);
  }).immediate();
}

function writeFirstIdentity(candidateDb: Database): OpencodeV2DatabaseAnchor {
  candidateDb.exec(`CREATE TABLE main.jugglework_v2_candidate_identity (
    slot INTEGER PRIMARY KEY CHECK (slot = 1),
    database_id TEXT NOT NULL,
    generation INTEGER NOT NULL CHECK (generation BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}),
    generation_id TEXT NOT NULL
  ) STRICT`);
  const anchor = { databaseId: randomUUID(), generation: 1, generationId: randomUUID() };
  candidateDb.query(`INSERT INTO main.jugglework_v2_candidate_identity VALUES (1, ?, ?, ?)`)
    .run(anchor.databaseId, anchor.generation, anchor.generationId);
  return anchor;
}

/**
 * Compare one SQLite snapshot against the host's independently retained tuple.
 * Only "verified" is a match. A match proves the lifecycle marker, not freshness
 * of all rows: a clone or snapshot with the same tuple is indistinguishable, as
 * is a rollback of both the DB and the host anchor. This is not tamper detection
 * or proof of which DB an engine opened. The host must prevent replacement
 * between opening/checking/using the DB and must not check a stale transaction.
 */
export function verifyOpencodeV2DatabaseIdentity(
  candidateDb: Database,
  expected: OpencodeV2DatabaseAnchor | null | undefined,
): Verification {
  if (expected == null) return { status: "missing_anchor" };
  if (!isOpencodeV2DatabaseAnchor(expected)) return { status: "invalid_anchor" };
  try {
    requireCandidateHandle(candidateDb);
    return candidateDb.transaction(() => compare(readIdentity(candidateDb), expected))();
  } catch {
    return { status: "unavailable" };
  }
}

/**
 * Advance a checkpoint only on a DB matching the current external anchor. The
 * host serializes this with use and persists the new tuple before resuming; a
 * crash between DB commit and anchor publication leaves a mismatch, not adoption.
 * For a managed restore the host must durably revoke the old binding before
 * replacing any files, even within the same generation. Leave adoption blocked
 * on interruption. This function is not a restore/rebind operation and never
 * repairs a mismatch. No automatic retry or migration of host ownership is implied.
 */
export function advanceOpencodeV2DatabaseGeneration(
  candidateDb: Database,
  expected: OpencodeV2DatabaseAnchor,
): OpencodeV2DatabaseAnchor {
  if (!isOpencodeV2DatabaseAnchor(expected) || expected.generation === Number.MAX_SAFE_INTEGER) {
    throw new Error("Candidate identity requires a valid, advanceable host anchor");
  }
  requireCandidateHandle(candidateDb);
  return candidateDb.transaction(() => {
    const result = compare(readIdentity(candidateDb), expected);
    if (result.status !== "verified") throw new Error(`Candidate identity cannot advance: ${result.status}`);
    const next = { databaseId: expected.databaseId, generation: expected.generation + 1, generationId: randomUUID() };
    const { changes } = candidateDb.query(`UPDATE main.jugglework_v2_candidate_identity
      SET generation = ?, generation_id = ? WHERE slot = 1`).run(next.generation, next.generationId);
    if (changes !== 1) throw new Error("Candidate identity generation was not advanced");
    return next;
  }).immediate();
}
