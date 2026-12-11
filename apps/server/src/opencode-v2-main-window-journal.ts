import { createHash, randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { ApiError } from "./errors.js";
import { isOpencodeV2DatabaseAnchor, type OpencodeV2DatabaseAnchor } from "./opencode-v2-database-identity.js";
import { openRuntimeSqliteDatabase } from "./runtime-db.js";
import type { SessionMutationTerminalStatus } from "./session-mutation-coordinator.js";
import { incrementSessionRunGeneration, initializeSessionRunGeneration } from "./session-run-journal.js";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const mainWindowFingerprint = (text: string) => hash(["v2-main-window-text", text]);
export const databaseBindingKey = ({ databaseId, generation, generationId }: OpencodeV2DatabaseAnchor) =>
  JSON.stringify([databaseId, generation, generationId]);

type Scope = { sessionId: string; requestId: string };
type Run = Scope & { runId: string; generation: number; messageId: string };
type Row = Run & { fingerprint: string; admitted: number; terminal: SessionMutationTerminalStatus | null; startedAt: number; updatedAt: number };
export const candidateBindingChanged = () => new ApiError(409, "candidate_binding_changed", "Candidate database binding is no longer authorized");
const conflict = () => new ApiError(409, "candidate_run_conflict", "Candidate run no longer matches the journal");

/** Host-owned on-disk ledger, outside the engine restore domain. The caller
 * independently verifies the live binding and exclusive root ownership; this
 * file grants neither. Keep these rows out of the legacy coordinator/feed. */
export async function openV2MainWindowRunJournal(options: {
  path: string; workspaceId: string; binding: OpencodeV2DatabaseAnchor; readOnly?: boolean; initialize?: boolean;
}) {
  const { path, workspaceId, binding } = options;
  if (!isAbsolute(path) || path.includes("\0") || !isOpencodeV2DatabaseAnchor(binding))
    throw new TypeError("Candidate run journal requires an on-disk path and trusted database binding");
  const scope = databaseBindingKey(binding);
  const db = await openRuntimeSqliteDatabase(path, { readOnly: options.readOnly });
  const sql = (statement: string) => db.kind === "bun" ? db.sqlite.query(statement) : db.sqlite.prepare(statement);
  function transaction<T>(run: () => T): T {
    db.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      db.sqlite.exec("COMMIT");
      return result;
    } catch (err) {
      db.sqlite.exec("ROLLBACK");
      throw err;
    }
  }
  try {
    db.sqlite.exec("PRAGMA busy_timeout = 5000");
    if (!options.readOnly) {
      db.sqlite.exec("PRAGMA synchronous = EXTRA");
    }
    if (!options.readOnly && options.initialize !== false) {
      transaction(() => {
        initializeSessionRunGeneration(db.sqlite);
        db.sqlite.exec(`CREATE TABLE IF NOT EXISTS opencode_v2_main_window_runs (
          workspace_id TEXT NOT NULL, session_id TEXT NOT NULL, request_id TEXT NOT NULL,
          binding TEXT NOT NULL, run_id TEXT NOT NULL UNIQUE, generation INTEGER NOT NULL,
          message_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
          admitted INTEGER NOT NULL DEFAULT 0 CHECK(admitted IN (0,1)),
          terminal TEXT CHECK(terminal IN ('completed','failed','aborted')),
          started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
          PRIMARY KEY (workspace_id, session_id, request_id)
        ) STRICT;
        CREATE UNIQUE INDEX IF NOT EXISTS opencode_v2_main_window_one_active
          ON opencode_v2_main_window_runs(binding, workspace_id, session_id) WHERE terminal IS NULL;`);
      });
    }
    const projection = `SELECT session_id AS sessionId, request_id AS requestId, run_id AS runId, generation,
      message_id AS messageId, fingerprint, admitted, terminal, binding, started_at AS startedAt, updated_at AS updatedAt
      FROM opencode_v2_main_window_runs WHERE workspace_id=? AND session_id=?`;
    const get = sql(`${projection} AND request_id=?`);
    const getByRun = sql(`${projection} AND run_id=?`);
    function scoped(value: unknown): Row | undefined {
      const row = value as (Row & { binding: string }) | null | undefined;
      if (!row) return;
      const { binding: owner, ...run } = row;
      if (owner !== scope) throw candidateBindingChanged(); // Includes same-ID retries against a replacement DB.
      return run;
    }
    const read = ({ sessionId, requestId }: Scope) => scoped(get.get(workspaceId, sessionId, requestId));
    // The partial unique index allows at most one active row for this binding and root.
    const getActive = sql(`${projection} AND binding=? AND terminal IS NULL`);
    const readActive = (sessionId: string) => scoped(getActive.get(workspaceId, sessionId, scope));
    const insert = sql(`INSERT INTO opencode_v2_main_window_runs
      (workspace_id,session_id,request_id,binding,run_id,generation,message_id,fingerprint,started_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    const exact = "workspace_id=? AND session_id=? AND request_id=? AND binding=? AND run_id=? AND generation=? AND message_id=?";
    const keys = (run: Run) => [workspaceId, run.sessionId, run.requestId, scope, run.runId, run.generation, run.messageId] as const;
    const confirm = sql(`UPDATE opencode_v2_main_window_runs SET admitted=1, updated_at=MAX(updated_at,?) WHERE ${exact} AND admitted=0 AND terminal IS NULL`);
    const finish = sql(`UPDATE opencode_v2_main_window_runs SET terminal=?, admitted=1, updated_at=MAX(updated_at,?) WHERE ${exact} AND terminal IS NULL`);
    const exactRow = (run: Run) => {
      const current = read(run);
      if (!current || current.runId !== run.runId || current.generation !== run.generation || current.messageId !== run.messageId) throw conflict();
      return current;
    };
    return {
      close: db.close,
      read,
      readByRun: (sessionId: string, runId: string) => scoped(getByRun.get(workspaceId, sessionId, runId)),
      readActive,
      reserve(key: Scope, fingerprint: string) {
        return transaction(() => {
          const existing = read(key);
          if (existing) {
            if (existing.fingerprint !== fingerprint) throw new ApiError(409, "request_conflict", "Request ID already identifies different input");
            return { fresh: false, run: existing };
          }
          if (readActive(key.sessionId)) throw new ApiError(409, "session_busy", "Previous candidate turn has no confirmed outcome");
          const runId = randomUUID(), generation = incrementSessionRunGeneration(db.sqlite);
          const messageId = `msg_${hash(["v2-main-window-run", scope, workspaceId, key.sessionId, key.requestId])}`;
          const startedAt = Date.now();
          insert.run(workspaceId, key.sessionId, key.requestId, scope, runId, generation, messageId, fingerprint, startedAt, startedAt);
          // A fresh committed reservation is the sole send permit. Reopening
          // an unconfirmed reservation can never issue a replacement permit.
          return { fresh: true, run: { ...key, runId, generation, messageId, fingerprint, admitted: 0, terminal: null, startedAt, updatedAt: startedAt } };
        });
      },
      acknowledge(run: Run) {
        confirm.run(Date.now(), ...keys(run));
        return exactRow(run);
      },
      finish(run: Run, status: SessionMutationTerminalStatus) {
        if (status !== "completed" && status !== "failed" && status !== "aborted") throw conflict();
        finish.run(status, Date.now(), ...keys(run));
        const current = exactRow(run);
        if (current.terminal !== status) throw conflict();
        return current;
      },
    };
  } catch (err) {
    db.close();
    throw err;
  }
}
