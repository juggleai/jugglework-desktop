import { z } from "zod";
import { ApiError } from "./errors.js";
import { openOpencodeV2Admission, V2AdmissionError, v2AdmissionId } from "./opencode-v2-admission.js";
import { isOpencodeV2DatabaseAnchor } from "./opencode-v2-database-identity.js";
import { V2HistoryProtocolError, type createOpencodeV2HistoryTransport } from "./opencode-v2-history.js";
import { candidateBindingChanged, databaseBindingKey, mainWindowFingerprint, openV2MainWindowRunJournal } from "./opencode-v2-main-window-journal.js";
import type { VerifiedOpencodeV2Candidate } from "./opencode-v2-managed-candidate.js";
import { V2SessionProtocolError, type createOpencodeV2SessionTransport } from "./opencode-v2-session.js";

const requestId = z.string().min(1).max(256).refine(value => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value));
const startBody = z.strictObject({
  origin: z.literal("local-renderer"),
  startCommandCorrelationId: requestId,
  whenBusy: z.literal("reject").optional(),
  prompt: z.strictObject({ parts: z.tuple([z.strictObject({
    type: z.literal("text"),
    text: z.string().refine(value => !!value.trim() && Buffer.byteLength(value, "utf8") <= 200_000),
  })]) }),
});
const immediate = (text: string) => ({ text, delivery: "queue" as const, resume: true });
const outcomes = { succeeded: "completed", failed: "failed", interrupted: "aborted" } as const;
type History = Pick<ReturnType<typeof createOpencodeV2HistoryTransport>, "list" | "lookupMessage">;
type Transport = Pick<ReturnType<typeof createOpencodeV2SessionTransport>, "prompt" | "inbox" | "status">;
type Terminal = typeof outcomes[keyof typeof outcomes];
const isTerminal = (state: string | undefined): state is Terminal => state === "completed" || state === "failed" || state === "aborted";

function parseStart(body: unknown) {
  const parsed = startBody.safeParse(body);
  if (!parsed.success) throw new ApiError(400, "invalid_payload", "Candidate start requires an immutable ID and one immediate text input");
  return { id: parsed.data.startCommandCorrelationId, text: parsed.data.prompt.parts[0].text };
}

function matchesReceipt(receipt: Awaited<ReturnType<Transport["prompt"]>>, sessionId: string, messageId: string, text: string) {
  return receipt.sessionID === sessionId && receipt.id === messageId && receipt.type === "user" &&
    receipt.delivery === "queue" && receipt.payload?.text === text;
}

/** Internal only: one instance per live candidate, for freshly created roots
 * fenced from other prompt writers. The SQLite journal deduplicates admission;
 * it does not give a new engine or another process ownership of those roots. */
export function createV2MainWindowAdmission(options: {
  path: string;
  workspaceId: string;
  transport: Transport;
  history: History;
}) {
  const checking = new Set<string>();
  const outstanding = new Map<string, string>();
  const terminals = new Map<string, Terminal>();
  const identity = (sessionId: string, id: string) => ({ workspaceId: options.workspaceId, sessionId, id, source: "main-window" as const });
  type Journal = Awaited<ReturnType<typeof openOpencodeV2Admission>>;

  async function withJournal<T>(command: (journal: Journal) => Promise<T>) {
    const journal = await openOpencodeV2Admission({ path: options.path, transport: {
      async cancelPending() { throw new Error("Main-window admission does not support inbox cancellation"); },
      async prompt(sessionId, input, signal) {
        const receipt = await options.transport.prompt(sessionId, input, signal);
        if (!matchesReceipt(receipt, sessionId, input.id, input.text))
          throw new V2SessionProtocolError("admit prompt");
        return receipt;
      },
    }, evidence: {
      async inbox(sessionId, signal) {
        return (await options.transport.inbox(sessionId, signal)).filter(item => item.delivery === "queue");
      },
      async lookupMessage(sessionId, messageId, signal) {
        const row = await options.history.lookupMessage(sessionId, messageId, signal);
        if (row?.sessionID !== undefined && row.sessionID !== sessionId) throw new V2SessionProtocolError("reconcile prompt");
        return row;
      },
    } });
    try { return await command(journal); }
    finally { journal.close(); }
  }

  return {
    async start(sessionId: string, body: unknown, signal: AbortSignal, authorize: () => Promise<void>) {
      const { id, text } = parseStart(body);
      const key = identity(sessionId, id), prompt = immediate(text);
      return withJournal(async journal => {
        if (signal.aborted) throw new ApiError(499, "request_cancelled", "Candidate start was cancelled");
        if (!journal.state(key)) {
          if (checking.has(sessionId) || outstanding.has(sessionId))
            throw new ApiError(409, "session_busy", "Previous candidate turn has no confirmed outcome");
          checking.add(sessionId);
          try {
            const status = await options.transport.status(sessionId, signal);
            if (status.type !== "idle" || (await options.transport.inbox(sessionId, signal)).length)
              throw new ApiError(409, "session_busy", "Candidate session has active or pending work");
            await authorize();
            signal.throwIfAborted();
            outstanding.set(sessionId, id);
          } catch (err) {
            if (signal.aborted) throw new ApiError(499, "request_cancelled", "Candidate start was cancelled");
            if (err instanceof V2SessionProtocolError)
              throw new ApiError(502, "candidate_run_read_unavailable", "Could not verify candidate session is ready");
            throw err;
          } finally { checking.delete(sessionId); }
        }
        try {
          const receipt = await journal.admit(key, prompt, signal);
          return { requestId: id, messageId: receipt.id, state: "admitted" as const };
        } catch (err) {
          if (err instanceof V2AdmissionError || err instanceof V2SessionProtocolError || err instanceof V2HistoryProtocolError) {
            if (err instanceof V2AdmissionError && err.code === "request_conflict")
              throw new ApiError(409, err.code, "Request ID already identifies different input");
            throw new ApiError(409, "outcome_unconfirmed", "Admission unconfirmed; retain the original request ID");
          }
          throw err;
        }
      });
    },

    async observe(sessionId: string, id: string, signal: AbortSignal) {
      if (!requestId.safeParse(id).success) throw new ApiError(400, "invalid_payload", "Invalid candidate request ID");
      const key = identity(sessionId, id), messageId = v2AdmissionId(key);
      return withJournal(async journal => {
        if (signal.aborted) throw new ApiError(499, "request_cancelled", "Candidate observation was cancelled");
        const admission = journal.state(key);
        if (!admission || admission === "cancelled") throw missingRequest();
        const terminal = terminals.get(messageId);
        if (terminal) return { requestId: id, messageId, state: terminal };
        const observed = await readTurn(options.history, sessionId, messageId, text => journal.matches(key, immediate(text)), signal);
        if (isTerminal(observed)) {
          terminals.set(messageId, observed);
          if (outstanding.get(sessionId) === id) outstanding.delete(sessionId);
        }
        return { requestId: id, messageId, state: terminals.get(messageId) ?? observed ?? admission };
      });
    },
  };
}

const missingRequest = () => new ApiError(404, "request_not_found", "Candidate request not found");
const unconfirmed = (runId: string) => new ApiError(409, "outcome_unconfirmed", "Admission unconfirmed; retain the original request ID", { runId });

async function readEvidence<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  try { return await read(); } catch (err) {
    if (signal.aborted) throw new ApiError(499, "request_cancelled", "Candidate observation was cancelled");
    if (err instanceof V2SessionProtocolError || err instanceof V2HistoryProtocolError || (err instanceof Error && err.name === "TimeoutError"))
      throw new ApiError(502, "candidate_run_read_unavailable", "Candidate turn evidence unavailable");
    throw err;
  }
}

/** v2.5.0's persisted idle message closes the turn since the previous idle
 * message. Walk server order, not timestamps/IDs. A turn can contain multiple
 * users upstream; do not claim an outcome unless it contains just our exact
 * delivered input and both boundaries are known (the first turn starts at EOF). */
function readTurn(history: Pick<History, "list">, sessionId: string, messageId: string, matchesText: (text: string) => boolean, signal: AbortSignal, currentOnly = false) {
  return readEvidence(signal, async () => {
    let cursor: string | undefined, terminal: Terminal | undefined;
    let inputs = 0, delivered = false;
    const seen = new Set<string>(), cursors = new Set<string>();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
    const result = () => currentOnly && (terminal || inputs !== 1) ? undefined : delivered ? (inputs === 1 && terminal ? terminal : "delivered") : undefined;
    for (let i = 0; i < 8; i++) {
      const limit = 50;
      const page = await history.list(sessionId, cursor ? { cursor, limit } : { order: "desc", limit }, deadline);
      deadline.throwIfAborted();
      const next = page.cursor.next;
      if (!page.data.length && !next && !page.cursor.previous) return result();
      if (!page.data.length || page.data.length > limit || !next || cursors.has(next)) break;
      for (const row of page.data) {
        if (seen.has(row.id) || (row.sessionID !== undefined && row.sessionID !== sessionId))
          throw new ApiError(502, "candidate_run_read_unavailable", "Inconsistent candidate turn history");
        seen.add(row.id);
      }
      for (const row of page.data) {
        if (row.type === "idle") {
          const outcome = row.outcome;
          if (typeof outcome !== "string" || !Object.hasOwn(outcomes, outcome))
            throw new ApiError(502, "candidate_run_read_unavailable", "Unsupported candidate turn outcome");
          if (delivered) return result();
          terminal = outcomes[outcome as keyof typeof outcomes];
          inputs = 0;
        } else if (row.type === "user") {
          inputs++;
          if (row.id === messageId) {
            if (!matchesText(row.text)) throw new ApiError(502, "candidate_run_read_unavailable", "Conflicting candidate input evidence");
            delivered = true;
          }
        } else if (row.type === "synthetic" || row.type === "shell") inputs++;
      }
      cursors.add(next);
      cursor = next;
    }
    return !currentOnly && delivered ? "delivered" : undefined;
  });
}

/** Persistent variant for a verified host lease with exclusive root ownership.
 * `authorizeRoot` must independently attest that root on this lease; journal
 * rows never confer ownership. Only fresh reservations can dispatch. */
export function createV2MainWindowRunAdmission(options: {
  path: string;
  workspaceId: string;
  candidate: Pick<VerifiedOpencodeV2Candidate, "binding" | "verify">;
  authorizeRoot(sessionId: string, access: "read" | "write", signal: AbortSignal): Promise<void>;
  transport: Transport & Partial<Pick<ReturnType<typeof createOpencodeV2SessionTransport>, "interrupt">>;
  history: Pick<History, "list">;
  readOnly?: () => boolean;
  initializeJournal?: boolean;
}) {
  if (!isOpencodeV2DatabaseAnchor(options.candidate?.binding) || typeof options.candidate.verify !== "function")
    throw new TypeError("Main-window run admission requires a verified candidate database binding");
  const binding = Object.freeze({ ...options.candidate.binding });
  const scope = databaseBindingKey(binding);
  const { transport, history } = options;
  const readOnly = () => options.readOnly?.() === true;
  type Journal = Awaited<ReturnType<typeof openV2MainWindowRunJournal>>;
  type Row = NonNullable<ReturnType<Journal["read"]>>;

  async function check(sessionId: string, access: "read" | "write", signal: AbortSignal) {
    signal.throwIfAborted();
    await options.authorizeRoot(sessionId, access, signal);
    try { await options.candidate.verify(); } catch { throw candidateBindingChanged(); }
    if (!isOpencodeV2DatabaseAnchor(options.candidate.binding) || databaseBindingKey(options.candidate.binding) !== scope)
      throw candidateBindingChanged();
    signal.throwIfAborted();
  }

  async function withJournal<T>(call: (journal: Journal) => Promise<T>, persist = true) {
    const journal = await openV2MainWindowRunJournal({ path: options.path, workspaceId: options.workspaceId, binding,
      readOnly: !persist || readOnly(), initialize: options.initializeJournal });
    try { return await call(journal); }
    finally { journal.close(); }
  }

  function result(row: Row, observed?: Terminal | "delivered" | "admitted") {
    const { requestId, messageId, runId, generation, startedAt, updatedAt } = row;
    return { requestId, messageId, runId, generation, startedAt, updatedAt, revision: row.terminal ? 3 : row.admitted ? 2 : 1,
      state: row.terminal ?? observed ?? (row.admitted ? "admitted" as const : "unconfirmed" as const) };
  }

  const matchesRunText = (run: Row, text: string) => mainWindowFingerprint(text) === run.fingerprint;
  const readRunTurn = (run: Row, signal: AbortSignal) =>
    readTurn(history, run.sessionId, run.messageId, text => matchesRunText(run, text), signal);

  async function reconcile(journal: Journal, run: Row, signal: AbortSignal, persist = true) {
    if (run.terminal) return result(run);
    const observed = await readRunTurn(run, signal);
    // A receipt lost before delivery can be confirmed by the exact inbox row.
    const pending = !observed && !run.admitted && await readEvidence(signal, async () =>
      (await transport.inbox(run.sessionId, signal)).some(item => item.id === run.messageId && item.sessionID === run.sessionId &&
        item.type === "user" && item.delivery === "queue" && typeof item.payload?.text === "string" && matchesRunText(run, item.payload.text)));
    await check(run.sessionId, "read", signal);
    // Viewer and read-only leases can report evidence without advancing the host journal.
    if (!persist || readOnly()) return result(run, observed ?? (pending ? "admitted" : undefined));
    if (isTerminal(observed)) return result(journal.finish(run, observed));
    if (observed === "delivered" || pending) return result(journal.acknowledge(run), observed);
    return result(journal.read(run) ?? run);
  }

  async function observeRun(sessionId: string, signal: AbortSignal, find: (journal: Journal) => Row | undefined, missing = missingRequest, persist = true) {
    await check(sessionId, "read", signal);
    return withJournal(async journal => {
      const run = find(journal);
      if (!run) throw missing();
      if (run.terminal) await check(sessionId, "read", signal);
      return reconcile(journal, run, signal, persist);
    }, persist);
  }

  // This worker owns the only writable lease for this engine. While the engine's
  // session-wide interrupt is in flight no later run can be admitted. A lost
  // interrupt receipt quarantines that session for the rest of this lease.
  const writing = new Set<string>();
  const uncertain = new Set<string>();
  async function exclusive<T>(id: string, task: () => Promise<T>) {
    if (writing.has(id) || uncertain.has(id)) throw new ApiError(409, "session_busy", "Session write in progress or unresolved");
    writing.add(id);
    try { return await task(); } finally { writing.delete(id); }
  }

  async function start(sessionId: string, body: unknown, signal: AbortSignal) {
    if (readOnly()) throw new ApiError(403, "read_only", "Server is read-only");
    const { id, text } = parseStart(body);
    const key = { sessionId, requestId: id }, fingerprint = mainWindowFingerprint(text);
    await check(sessionId, "write", signal);
    return withJournal(async journal => {
      if (!journal.read(key)) {
        const active = journal.readActive(sessionId);
        if (active) {
          // A snapshot-only client need not poll the run endpoint. Only the
          // exact persisted turn outcome can release the journal fence.
          const terminal = await readRunTurn(active, signal);
          if (!isTerminal(terminal)) throw new ApiError(409, "session_busy", "Previous candidate turn has no confirmed outcome");
          await check(sessionId, "write", signal);
          journal.finish(active, terminal);
        }
        if (await readEvidence(signal, async () =>
          (await transport.status(sessionId, signal)).type !== "idle" || (await transport.inbox(sessionId, signal)).length !== 0))
          throw new ApiError(409, "session_busy", "Candidate session has active or pending work");
      }
      await check(sessionId, "write", signal);
      const { fresh, run } = journal.reserve(key, fingerprint);
      if (!fresh) {
        const prior = await reconcile(journal, run, signal);
        if (prior.state === "unconfirmed") throw unconfirmed(run.runId);
        return prior;
      }
      try {
        const receipt = await transport.prompt(sessionId, { id: run.messageId, ...immediate(text) }, signal);
        if (!matchesReceipt(receipt, sessionId, run.messageId, text)) throw unconfirmed(run.runId);
      } catch { throw unconfirmed(run.runId); }
      await check(sessionId, "write", signal);
      // If this autocommit fails, the reservation still blocks replay.
      return result(journal.acknowledge(run));
    });
  }

  return {
    start: (id: string, body: unknown, signal: AbortSignal) => exclusive(id, () => start(id, body, signal)),
    stop: (sessionId: string, runId: string, signal: AbortSignal) => exclusive(sessionId, async () => {
      if (readOnly() || !transport.interrupt) throw new ApiError(403, "read_only", "Stop unavailable");
      const interrupt = transport.interrupt.bind(transport);
      await check(sessionId, "write", signal);
      return withJournal(async journal => {
        const active = journal.readActive(sessionId);
        const stale = () => new ApiError(409, "run_not_active", "Cannot verify exclusive active turn");
        if (!active?.admitted || active.runId !== runId || active.terminal) throw stale();
        if ((await transport.inbox(sessionId, signal)).length || (await transport.status(sessionId, signal)).type !== "busy") throw stale();
        // Require a complete current turn with one matching input and no newer idle.
        if (await readTurn(history, sessionId, active.messageId, text => matchesRunText(active, text), signal, true) !== "delivered") throw stale();
        await check(sessionId, "write", signal);
        if (journal.readActive(sessionId)?.runId !== runId) throw stale();
        let interrupted;
        try { interrupted = await interrupt(sessionId, AbortSignal.timeout(8_000)); }
        catch {
          uncertain.add(sessionId);
          throw new ApiError(409, "stop_unconfirmed", "Stop outcome unavailable");
        }
        if (!interrupted) throw stale();
        // Only engine history can establish a terminal outcome.
        return { runId, requested: true };
      });
    }),
    async observe(sessionId: string, id: string, signal: AbortSignal) {
      if (!requestId.safeParse(id).success) throw new ApiError(400, "invalid_payload", "Invalid candidate request ID");
      return observeRun(sessionId, signal, journal => journal.read({ sessionId, requestId: id }));
    },
    async observeByRunId(sessionId: string, runId: string, signal: AbortSignal, persist = true) {
      return observeRun(sessionId, signal, journal => journal.readByRun(sessionId, runId),
        () => new ApiError(404, "run_not_found", "Candidate run not found"), persist);
    },
  };
}
