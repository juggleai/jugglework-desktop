import { openRuntimeSqliteDatabase, runtimeDbPath } from "./runtime-db.js";
import type { ServerConfig } from "./types.js";

/** A pinned session in one workspace. `pinnedAt` is epoch milliseconds. */
export type SessionPin = {
  sessionId: string;
  pinnedAt: number;
};

/** Pins are returned newest first so every client shows the same order. */
export type SessionPinState = {
  pins: SessionPin[];
};

export const MAX_SESSION_PINS_PER_WORKSPACE = 200;
const MAX_SESSION_ID_LENGTH = 256;

const CREATE_TABLE_SQL =
  "CREATE TABLE IF NOT EXISTS session_pins (workspace_id TEXT NOT NULL, session_id TEXT NOT NULL, pinned_at INTEGER NOT NULL, PRIMARY KEY (workspace_id, session_id))";
const LIST_SQL =
  "SELECT session_id AS sessionId, pinned_at AS pinnedAt FROM session_pins WHERE workspace_id = ? ORDER BY pinned_at DESC, session_id ASC";
// Re-pinning keeps the original time so an idempotent retry never reorders.
const INSERT_SQL =
  "INSERT INTO session_pins (workspace_id, session_id, pinned_at) VALUES (?, ?, ?) ON CONFLICT(workspace_id, session_id) DO NOTHING";
const DELETE_SQL = "DELETE FROM session_pins WHERE workspace_id = ? AND session_id = ?";
const DELETE_WORKSPACE_SQL = "DELETE FROM session_pins WHERE workspace_id = ?";

type SessionPinDb = {
  list: (workspaceId: string) => SessionPin[];
  insert: (workspaceId: string, sessionId: string, pinnedAt: number) => void;
  remove: (workspaceId: string, sessionId: string) => void;
  removeWorkspace: (workspaceId: string) => void;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toPins(rows: unknown[]): SessionPin[] {
  const pins: SessionPin[] = [];
  for (const row of rows) {
    if (!isRecord(row) || typeof row.sessionId !== "string" || typeof row.pinnedAt !== "number") continue;
    pins.push({ sessionId: row.sessionId, pinnedAt: row.pinnedAt });
  }
  return pins;
}

/** Returns the trimmed session ID, or "" when it is not a usable identifier. */
export function normalizeSessionPinId(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_SESSION_ID_LENGTH || /[\u0000-\u001f\u007f]/.test(trimmed)) return "";
  return trimmed;
}

async function openSessionPinDb(path: string): Promise<SessionPinDb> {
  const runtimeDb = await openRuntimeSqliteDatabase(path);
  if (runtimeDb.kind === "bun") {
    const sqlite = runtimeDb.sqlite;
    sqlite.run(CREATE_TABLE_SQL);
    const list = sqlite.query(LIST_SQL);
    const insert = sqlite.query(INSERT_SQL);
    const remove = sqlite.query(DELETE_SQL);
    const removeWorkspace = sqlite.query(DELETE_WORKSPACE_SQL);
    return {
      list: (workspaceId) => toPins(list.all(workspaceId) as unknown[]),
      insert: (workspaceId, sessionId, pinnedAt) => { insert.run(workspaceId, sessionId, pinnedAt); },
      remove: (workspaceId, sessionId) => { remove.run(workspaceId, sessionId); },
      removeWorkspace: (workspaceId) => { removeWorkspace.run(workspaceId); },
    };
  }

  const sqlite = runtimeDb.sqlite;
  sqlite.exec(CREATE_TABLE_SQL);
  const list = sqlite.prepare(LIST_SQL);
  const insert = sqlite.prepare(INSERT_SQL);
  const remove = sqlite.prepare(DELETE_SQL);
  const removeWorkspace = sqlite.prepare(DELETE_WORKSPACE_SQL);
  return {
    list: (workspaceId) => toPins(list.all(workspaceId) as unknown[]),
    insert: (workspaceId, sessionId, pinnedAt) => { insert.run(workspaceId, sessionId, pinnedAt); },
    remove: (workspaceId, sessionId) => { remove.run(workspaceId, sessionId); },
    removeWorkspace: (workspaceId) => { removeWorkspace.run(workspaceId); },
  };
}

const dbByPath = new Map<string, Promise<SessionPinDb>>();

async function sessionPinDb(config: ServerConfig): Promise<SessionPinDb> {
  const path = runtimeDbPath(config);
  const existing = dbByPath.get(path);
  if (existing) return existing;
  const db = openSessionPinDb(path);
  dbByPath.set(path, db);
  // A failed open must not poison later requests for the same path.
  db.catch(() => { if (dbByPath.get(path) === db) dbByPath.delete(path); });
  return db;
}

export async function readSessionPins(config: ServerConfig, workspaceId: string): Promise<SessionPinState> {
  const db = await sessionPinDb(config);
  return { pins: db.list(workspaceId) };
}

export class SessionPinLimitError extends Error {
  constructor() {
    super(`A workspace can pin at most ${MAX_SESSION_PINS_PER_WORKSPACE} sessions.`);
    this.name = "SessionPinLimitError";
  }
}

/**
 * Pin or unpin one session. Both directions are idempotent: pinning an already
 * pinned session keeps its original time, unpinning a missing pin is a no-op.
 */
export async function setSessionPinned(
  config: ServerConfig,
  workspaceId: string,
  sessionId: string,
  pinned: boolean,
  now: number = Date.now(),
): Promise<SessionPinState> {
  const db = await sessionPinDb(config);
  if (pinned) {
    const current = db.list(workspaceId);
    if (!current.some((pin) => pin.sessionId === sessionId)) {
      if (current.length >= MAX_SESSION_PINS_PER_WORKSPACE) throw new SessionPinLimitError();
      db.insert(workspaceId, sessionId, now);
    }
  } else {
    db.remove(workspaceId, sessionId);
  }
  return { pins: db.list(workspaceId) };
}

/**
 * Import pins in bulk (used once to migrate the desktop's old localStorage
 * pins). Existing pins are kept; only missing ones are added, oldest first so
 * the original pin order is preserved.
 */
export async function importSessionPins(
  config: ServerConfig,
  workspaceId: string,
  sessionIds: readonly string[],
  now: number = Date.now(),
): Promise<SessionPinState> {
  const db = await sessionPinDb(config);
  const existing = new Set(db.list(workspaceId).map((pin) => pin.sessionId));
  let count = existing.size;
  let offset = 0;
  for (const sessionId of sessionIds) {
    if (existing.has(sessionId)) continue;
    if (count >= MAX_SESSION_PINS_PER_WORKSPACE) break;
    // Later entries in the old array were pinned later, so give them later times.
    db.insert(workspaceId, sessionId, now + offset);
    existing.add(sessionId);
    count += 1;
    offset += 1;
  }
  return { pins: db.list(workspaceId) };
}

/** Drop a deleted session's pin. Never throws: cleanup must not fail deletion. */
export async function forgetSessionPin(config: ServerConfig, workspaceId: string, sessionId: string): Promise<void> {
  try {
    const db = await sessionPinDb(config);
    db.remove(workspaceId, sessionId);
  } catch {
    // Best effort.
  }
}

export async function forgetWorkspaceSessionPins(config: ServerConfig, workspaceId: string): Promise<void> {
  try {
    const db = await sessionPinDb(config);
    db.removeWorkspace(workspaceId);
  } catch {
    // Best effort.
  }
}
