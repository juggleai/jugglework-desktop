import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { prepareOpencodeV2BlueprintImport, type V2BlueprintImportResult, type V2BlueprintRequest } from "./opencode-v2-blueprint.js";
import { openRuntimeSqliteDatabase } from "./runtime-db.js";

type JournalResult = Exclude<V2BlueprintImportResult, { status: "conflict" }>
  | { status: "conflict"; reason: "fingerprint_mismatch" | "engine_conflict" }
  | { status: "unknown"; reason: "attempt_unconfirmed" };
type Outcome = "attempt_unconfirmed" | "confirmed" | "engine_conflict" | "id_occupied"
  | "preflight_unconfirmed" | "receipt_unconfirmed" | "readback_unconfirmed";
type Row = { fingerprint: string; session_id: string; outcome: Outcome };
const opaqueId = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,256}$/.test(value);
const unconfirmed = () => ({ status: "unknown", reason: "attempt_unconfirmed" } as const);

function readOutcome(outcome: Outcome, sessionId: string, templateId: string): JournalResult {
  switch (outcome) {
    case "confirmed": return { status: "confirmed", sessionId, templateId };
    case "engine_conflict": return { status: "conflict", reason: outcome };
    case "id_occupied":
    case "preflight_unconfirmed": return { status: "not_sent", reason: outcome };
    case "attempt_unconfirmed":
    case "receipt_unconfirmed":
    case "readback_unconfirmed": return { status: "unknown", reason: outcome };
  }
}

/** Qualification only. The host must supply one durable, JuggleWork-owned
 * journal file shared by all writers, and a verified, no-retry transport pinned
 * to the given candidate database. IDs are host-issued, non-secret and stable across restart; a DB
 * replacement must not inherit the old identity. PID/URL/version/path alone
 * cannot prove DB continuity. A journal receipt is not session authorization. */
export async function openOpencodeV2BlueprintJournal(options: {
  path: string;
  candidate: { engineId: string; databaseId: string; request: V2BlueprintRequest };
}) {
  const { path, candidate } = options;
  if (!isAbsolute(path) || path.includes("\0") || !opaqueId(candidate?.engineId) || !opaqueId(candidate?.databaseId)
    || typeof candidate?.request !== "function") {
    throw new TypeError("Blueprint journal requires an on-disk path and a host-bound candidate database identity");
  }
  const { engineId, databaseId, request } = candidate;
  const db = await openRuntimeSqliteDatabase(path);
  try {
    db.sqlite.exec("PRAGMA busy_timeout = 5000");
    db.sqlite.exec("PRAGMA synchronous = FULL");
    db.sqlite.exec(`CREATE TABLE IF NOT EXISTS opencode_v2_blueprint_imports (
      import_key TEXT PRIMARY KEY NOT NULL,
      fingerprint TEXT NOT NULL,
      session_id TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN (
        'attempt_unconfirmed', 'confirmed', 'engine_conflict', 'id_occupied',
        'preflight_unconfirmed', 'receipt_unconfirmed', 'readback_unconfirmed'
      ))
    )`);
    const prepare = (sql: string) => db.kind === "bun" ? db.sqlite.query(sql) : db.sqlite.prepare(sql);
    const reserve = prepare(`INSERT INTO opencode_v2_blueprint_imports (import_key, fingerprint, session_id, outcome)
      VALUES (?, ?, ?, 'attempt_unconfirmed') ON CONFLICT(import_key) DO NOTHING`);
    const read = prepare("SELECT fingerprint, session_id, outcome FROM opencode_v2_blueprint_imports WHERE import_key = ?");
    const finish = prepare(`UPDATE opencode_v2_blueprint_imports SET outcome = ?
      WHERE import_key = ? AND session_id = ? AND outcome = 'attempt_unconfirmed'`);

    return {
      close: db.close,
      // workspaceId and the canonical project/directory must come from the same
      // host-authorized workspace, not from a template or discovered session.
      async importStarter(input: Parameters<typeof prepareOpencodeV2BlueprintImport>[0] & { workspaceId: string }): Promise<JournalResult> {
        const { workspaceId } = input;
        if (!opaqueId(workspaceId)) throw new TypeError("Blueprint journal requires a host workspace identity");
        const attempt = prepareOpencodeV2BlueprintImport(input);
        const { templateId, fingerprint, sessionId } = attempt;
        // Payload and generated IDs are not part of the deduplication key.
        const key = createHash("sha256").update(JSON.stringify([engineId, databaseId, workspaceId, templateId])).digest("hex");
        if (Number(reserve.run(key, fingerprint, sessionId).changes) === 0) {
          const row = read.get(key) as Row | null | undefined;
          if (!row) return unconfirmed();
          if (row.fingerprint !== fingerprint) return { status: "conflict", reason: "fingerprint_mismatch" };
          // A confirmed repeat returns the recorded receipt, not a live session
          // lookup. Exact snapshots alone cannot promote ambiguous writes.
          return readOutcome(row.outcome, row.session_id, templateId);
        }

        // This single autocommitted reservation wins across connections. No
        // transaction spans the network, and even a crash before POST consumes it.
        const result = await attempt.submit(request);
        const outcome = result.status === "confirmed" ? "confirmed" : result.status === "conflict" ? "engine_conflict" : result.reason;
        if (outcome === "attempt_consumed") return unconfirmed();
        try {
          if (Number(finish.run(outcome, key, sessionId).changes) === 1) return readOutcome(outcome, sessionId, templateId);
        } catch {
          // Never report a durable confirmation if writing the outcome failed.
        }
        return unconfirmed();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
