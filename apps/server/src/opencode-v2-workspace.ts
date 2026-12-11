import { realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { ApiError } from "./errors.js";
import { createManagedOpencodeServer, OPENCODE_V2_CANDIDATE_VERSION } from "./managed-opencode.js";
import { openOpencodeV2Admission, V2AdmissionError } from "./opencode-v2-admission.js";
import { createOpencodeV2HistoryTransport, V2HistoryProtocolError } from "./opencode-v2-history.js";
import { productHistory } from "./opencode-v2-product-history.js";
import { createOpencodeV2InteractionTransport } from "./opencode-v2-interactions.js";
import { createOpencodeV2InteractionAdapter } from "./opencode-v2-interactions-adapter.js";
import { createV2MainWindowAdmission } from "./opencode-v2-main-window.js";
import { createOpencodeV2SessionTransport, V2SessionProtocolError, type V2Delivery } from "./opencode-v2-session.js";
import type { WorkspaceInfo } from "./types.js";

export interface V2WorkspaceOptions {
  workspaceId: string;
  version: typeof OPENCODE_V2_CANDIDATE_VERSION;
  bin: string;
  config?: Record<string, unknown>;
}

const unavailable = () => new ApiError(409, "candidate_unavailable", "Workspace candidate is unavailable");
const sessionNotFound = () => new ApiError(404, "session_not_found", "Session not found");

/** Never attach to an existing process (in particular the proposal plugin's
 * private engine). No URL, credentials or session-adoption capability escapes.
 * Only a successful create on this engine grants authority over a session. */
export async function bindV2Workspace(options: V2WorkspaceOptions, workspace: WorkspaceInfo, dbPath: string, authorizedRoots: () => string[],
  interactionPolicy: Pick<Parameters<typeof createOpencodeV2InteractionAdapter>[0], "resolutions" | "evaluatePermissionCeiling">) {
  const { workspaceId, version, bin } = options;
  if (!isAbsolute(bin) || version !== OPENCODE_V2_CANDIDATE_VERSION || workspaceId !== workspace.id || workspace.workspaceType !== "local") throw unavailable();
  const root = await realpath(workspace.path);
  // Legacy workspace resolution uses lexical paths. A candidate must not run
  // with a cwd reached through a symlink out of the authorized tree.
  async function checkRoot() {
    for (const allowed of authorizedRoots()) {
      const canonical = await realpath(allowed).catch(() => null);
      if (!canonical) continue;
      const rel = relative(canonical, root);
      if (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) return;
    }
    throw new ApiError(403, "workspace_unauthorized", "Workspace root is not authorized");
  }
  await checkRoot();
  const candidate = { version, config: structuredClone(options.config) };
  let closed = false;
  const owned = new Set<string>();
  const mainWindowRoots = new Set<string>();
  // Negative fence for other workspace routes. Never used to authorize a
  // candidate command: a descendant needs live ancestry on every interaction.
  const observedChildren = new Set<string>();
  async function start() {
    const engine = await createManagedOpencodeServer({ bin, cwd: root, candidate });
    const transport = createOpencodeV2SessionTransport(engine);
    const history = createOpencodeV2HistoryTransport(engine);
    const wire = createOpencodeV2InteractionTransport(engine);
    const interactions = createOpencodeV2InteractionAdapter({ workspaceId, directory: root, ...interactionPolicy,
      ownsRoot: id => !closed && owned.has(id), transport: { ...wire, async readWorkspaceAncestry(directory, signal) {
        const tree = await wire.readWorkspaceAncestry(directory, signal);
        for (const id of owned) for (const child of tree.descendantsOf(id)) if (child !== id) observedChildren.add(child);
        return tree;
      } },
    });
    return { engine, transport, interactions, productHistory: productHistory(history), evidence: { inbox: transport.inbox, lookupMessage: history.lookupMessage },
      mainWindow: createV2MainWindowAdmission({ path: dbPath, workspaceId, transport, history }) };
  }
  let started: ReturnType<typeof start> | undefined;
  function requireOwnedRoot(sessionId: string) {
    if (closed || !owned.has(sessionId)) throw sessionNotFound();
  }
  async function runtime(sessionId?: string) {
    if (closed) throw unavailable();
    if (sessionId !== undefined) requireOwnedRoot(sessionId);
    const current = await (started ??= start()).catch(() => { throw unavailable(); });
    if (closed || !current.engine.isAlive()) throw unavailable();
    return current;
  }
  type Journal = Awaited<ReturnType<typeof openOpencodeV2Admission>>;
  type Runtime = Awaited<ReturnType<typeof start>>;
  async function withRead<T>(sessionId: string | undefined, signal: AbortSignal, read: (r: Runtime) => Promise<T>) {
    try {
      signal.throwIfAborted();
      const current = await runtime(sessionId);
      const result = await read(current);
      signal.throwIfAborted();
      if (closed || !current.engine.isAlive()) throw unavailable();
      return result;
    } catch (error) {
      if (signal.aborted) throw new ApiError(499, "request_cancelled", "Session read was cancelled");
      if (error instanceof V2SessionProtocolError || error instanceof V2HistoryProtocolError)
        throw new ApiError(502, "session_read_unavailable", "Session read unavailable");
      throw error;
    }
  }
  async function readVisibleRoot(r: Runtime, id: string, signal: AbortSignal) {
    const session = await r.transport.detail(id, root, signal);
    if ((session.time.archived ?? 0) > 0) throw sessionNotFound();
    return session;
  }
  async function readVisibleRoots(r: Runtime, limit: number, signal: AbortSignal) {
    const result = await r.transport.visibleRoots(root, new Set(owned), limit, signal);
    if (!result.complete) throw new ApiError(409, "session_list_incomplete", "Workspace session list exceeds the requested limit");
    return result.items;
  }
  async function withJournal<T>(sessionId: string, command: (journal: Journal) => Promise<T>) {
    rejectMainWindowWrite(sessionId);
    const { transport, evidence } = await runtime(sessionId);
    const journal = await openOpencodeV2Admission({ path: dbPath, transport, evidence });
    try {
      return await command(journal);
    } catch (error) {
      if (error instanceof V2AdmissionError) throw new ApiError(error.code === "request_not_found" ? 404 : 409, error.code, error.message);
      if (error instanceof V2SessionProtocolError || error instanceof V2HistoryProtocolError)
        throw new ApiError(409, "outcome_unconfirmed", "Outcome unknown; retain the original request ID");
      throw error;
    } finally { journal.close(); }
  }
  function rejectMainWindowWrite(sessionId: string) {
    if (mainWindowRoots.has(sessionId)) throw new ApiError(409, "candidate_input_exclusive", "This session uses a separate input admission");
  }
  async function authorize(id: string, current: WorkspaceInfo) {
    if (closed || id !== workspaceId || current.id !== id || current.workspaceType !== "local" || await realpath(current.path).catch(() => null) !== root)
      throw new ApiError(403, "workspace_unauthorized", "Workspace does not own this binding");
    await checkRoot();
  }
  async function create(title: string, signal: AbortSignal, mainWindow = false) {
    const { transport } = await runtime();
    const item = await transport.create(title, signal).catch(() => { throw new ApiError(409, "create_outcome_unknown", "Session creation outcome unknown"); });
    if (!/^ses_[a-zA-Z0-9_-]+$/.test(item.id) || owned.has(item.id) || closed) throw unavailable();
    owned.add(item.id);
    if (mainWindow) mainWindowRoots.add(item.id);
    return { item: { id: item.id, title }, started: false };
  }
  return {
    workspaceId,
    requireOwnedRoot,
    async listRoots(limit: number, signal: AbortSignal) {
      // Before the first successful create, no root can belong to this binding.
      if (owned.size === 0) return [];
      return withRead(undefined, signal, r => readVisibleRoots(r, limit, signal));
    },
    async rootStatuses(signal: AbortSignal) {
      if (owned.size === 0) return {};
      return withRead(undefined, signal, async r => {
        const items = await readVisibleRoots(r, 10_000, signal);
        return r.transport.rootStatuses(items.map(({ id }) => id), signal);
      });
    },
    detail(id: string, signal: AbortSignal) {
      return withRead(id, signal, r => readVisibleRoot(r, id, signal));
    },
    messages(id: string, limit: number, before: string | null, signal: AbortSignal) {
      return withRead(id, signal, async r => {
        const cursor = r.productHistory.decodeBefore(id, before);
        await readVisibleRoot(r, id, signal);
        return r.productHistory.read(id, limit, cursor, signal);
      });
    },
    snapshot(id: string, limit: number, signal: AbortSignal) {
      return withRead(id, signal, async r => {
        // Sample activity before details/history so an idle sample doesn't
        // accompany an earlier transcript. This is not a run terminal signal.
        const status = await r.transport.status(id, signal);
        const session = await readVisibleRoot(r, id, signal);
        const { items, page } = await r.productHistory.read(id, limit, undefined, signal);
        // Required product response field. This tool-denied candidate has no
        // qualified Todo API; do not infer a task list from transcript prose.
        return { session, status, messages: items, messagePage: page, todos: [] };
      });
    },
    owns(sessionId: string) { return owned.has(sessionId) || observedChildren.has(sessionId); },
    async interactions() {
      // A read or guessed session id must never launch an engine or adopt a root.
      if (!owned.size) throw new ApiError(404, "session_not_found", "Session not found");
      return (await runtime()).interactions;
    },
    authorize,
    create: (title: string, signal: AbortSignal) => create(title, signal),
    // Host-only qualification seam. Never retrofit it onto roots that may
    // already have a writer or a queued input from another command path.
    async createMainWindowRoot(title: string, current: WorkspaceInfo, signal: AbortSignal) {
      await authorize(current.id, current);
      signal.throwIfAborted();
      return create(title, signal, true);
    },
    async startMainWindow(sessionId: string, current: WorkspaceInfo, body: unknown, signal: AbortSignal) {
      await authorize(current.id, current);
      if (!mainWindowRoots.has(sessionId)) throw sessionNotFound();
      const r = await runtime(sessionId);
      await readVisibleRoot(r, sessionId, signal);
      const result = await r.mainWindow.start(sessionId, body, signal, () => authorize(current.id, current));
      await authorize(current.id, current);
      if (!r.engine.isAlive()) throw unavailable();
      return result;
    },
    async observeMainWindow(sessionId: string, current: WorkspaceInfo, requestId: string, signal: AbortSignal) {
      await authorize(current.id, current);
      if (!mainWindowRoots.has(sessionId)) throw sessionNotFound();
      const r = await runtime(sessionId);
      await readVisibleRoot(r, sessionId, signal);
      const result = await r.mainWindow.observe(sessionId, requestId, signal);
      await authorize(current.id, current);
      if (!r.engine.isAlive()) throw unavailable();
      return result;
    },
    admit(sessionId: string, id: string, prompt: { text: string; delivery: V2Delivery; resume?: boolean }, signal: AbortSignal) {
      return withJournal(sessionId, journal => journal.admit({ workspaceId, sessionId, source: "workspace-inbox", id }, prompt, signal));
    },
    cancelPending(sessionId: string, id: string, signal: AbortSignal) {
      return withJournal(sessionId, journal => journal.cancelPending({ workspaceId, sessionId, source: "workspace-inbox", id }, signal));
    },
    async inbox(sessionId: string, signal: AbortSignal) {
      const { transport } = await runtime(sessionId);
      const items = await transport.inbox(sessionId, signal).catch(() => { throw new ApiError(502, "inbox_unavailable", "Inbox unavailable"); });
      return { items: items.map(({ id, delivery, type }) => ({ messageId: id, delivery, type })) };
    },
    async interrupt(sessionId: string, signal: AbortSignal) {
      rejectMainWindowWrite(sessionId);
      const { transport } = await runtime(sessionId);
      return { interrupted: await transport.interrupt(sessionId, signal).catch(() => { throw new ApiError(409, "outcome_unconfirmed", "Interruption outcome unknown"); }) };
    },
    async close() {
      closed = true;
      owned.clear();
      mainWindowRoots.clear();
      observedChildren.clear();
      await (await started?.catch(() => undefined))?.engine.close();
    },
  };
}

export type V2Workspace = Awaited<ReturnType<typeof bindV2Workspace>>;
