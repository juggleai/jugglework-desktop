import { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { ApiError } from "./errors.js";
import { createV2MainWindowRunAdmission } from "./opencode-v2-main-window.js";
import { candidateBindingChanged, openV2MainWindowRunJournal } from "./opencode-v2-main-window-journal.js";
import { hasTestCloudSlot, parseTestCloudRelay, startVerifiedOpencodeV2Candidate, type TestCloudRelay,
  verifiedOpencodeV2WorkspacePath, verifiedWorkspaceScope } from "./opencode-v2-managed-candidate.js";
import { createOpencodeV2SessionTransport, V2SessionProtocolError } from "./opencode-v2-session.js";
import { createOpencodeV2HistoryTransport, V2HistoryProtocolError } from "./opencode-v2-history.js";
import { productHistory } from "./opencode-v2-product-history.js";
import type { ServerConfig } from "./types.js";

export type VerifiedWorkspaceOptions = Readonly<{
  workspaceId: string;
  hostStateDir: string;
  bin: string;
}> & (Readonly<{
  action: "provision" | "reopen";
  localModelPort?: number;
  /** Host-only, provision with a loopback fixture; reopen for observation only. */
  mainWindowRuns?: Readonly<{ localModelPort?: number }>;
  /** Host-only experiment: writable reopen of a fixture slot with provision-time continuity evidence. */
  reopenMainWindowRuns?: Readonly<{ loopbackFixturePort: number }>;
  testCloudRelay?: never;
  observeTestCloudRuns?: never;
}> | Readonly<{
  /** Host-only. The caller owns a live 127.0.0.1 relay with a fresh 64-hex bearer. */
  testCloudRelay: TestCloudRelay;
  observeTestCloudRuns?: never;
  localModelPort?: never;
  mainWindowRuns?: never;
  reopenMainWindowRuns?: never;
} & ({ action: "provision" } | { action: "reopen"; resumeCloud: true })> | Readonly<{
  action: "reopen";
  /** Requires registry.readOnly=true; no relay or outbound model access. */
  observeTestCloudRuns: true;
  testCloudRelay?: never;
  localModelPort?: never;
  mainWindowRuns?: never;
  reopenMainWindowRuns?: never;
}>);
type WorkspaceRegistry = Pick<ServerConfig, "host" | "workspaces" | "authorizedRoots" | "readOnly">;
class VerifiedWorkspaceDenied extends Error {
  constructor() { super("Verified candidate workspace binding denied"); }
}
const denied = () => new VerifiedWorkspaceDenied();
const canonicalShape = (path: string) => isAbsolute(path) && resolve(path) === path;
const validPort = (value: number | undefined) => value !== undefined && Number.isInteger(value) && value >= 1 && value <= 65535;

export async function provisionVerifiedOpencodeV2Workspace(options: VerifiedWorkspaceOptions & { action: "provision" }, registry: WorkspaceRegistry) {
  if (options.action !== "provision") throw denied();
  return openVerifiedOpencodeV2Workspace(options, registry);
}

export async function openVerifiedOpencodeV2Workspace(options: VerifiedWorkspaceOptions, registry: WorkspaceRegistry) {
  const { action, workspaceId, hostStateDir, bin, localModelPort, mainWindowRuns, reopenMainWindowRuns } = options;
  const fixture = localModelPort !== undefined;
  const reopenRuns = reopenMainWindowRuns !== undefined;
  const wantsRelay = "testCloudRelay" in options;
  const observeCloud = "observeTestCloudRuns" in options;
  const testCloudRelay = wantsRelay && parseTestCloudRelay(Object.getOwnPropertyDescriptor(options, "testCloudRelay")?.value);
  const resumeCloud = action === "reopen" && wantsRelay && Object.getOwnPropertyDescriptor(options, "resumeCloud")?.value === true;
  if ("resumeCloud" in options && !resumeCloud) throw denied();
  const cloudMode = wantsRelay || observeCloud;
  const runs = mainWindowRuns !== undefined || reopenRuns || cloudMode;
  const reopenPort: unknown = reopenRuns && reopenMainWindowRuns && Object.getOwnPropertyDescriptor(reopenMainWindowRuns, "loopbackFixturePort")?.value;
  if (cloudMode && ("localModelPort" in options || "mainWindowRuns" in options || "reopenMainWindowRuns" in options
    || (wantsRelay && ((action !== "provision" && !resumeCloud) || !testCloudRelay || observeCloud || registry.readOnly !== false))
    || (observeCloud && (action !== "reopen" || registry.readOnly !== true
      || Object.getOwnPropertyDescriptor(options, "observeTestCloudRuns")?.value !== true)))) throw denied();
  if (fixture && (runs || action !== "provision" || !validPort(localModelPort))) throw denied();
  if (mainWindowRuns !== undefined && (!mainWindowRuns || Object.getPrototypeOf(mainWindowRuns) !== Object.prototype
    || Reflect.ownKeys(mainWindowRuns).some(key => key !== "localModelPort")
    || (action === "provision" ? !validPort(mainWindowRuns.localModelPort) : mainWindowRuns.localModelPort !== undefined || !registry.readOnly))) throw denied();
  if (reopenRuns && (action !== "reopen" || registry.readOnly !== false || mainWindowRuns !== undefined
    || !Object.hasOwn(options, "reopenMainWindowRuns") || !reopenMainWindowRuns
    || Object.getPrototypeOf(reopenMainWindowRuns) !== Object.prototype
    || Reflect.ownKeys(reopenMainWindowRuns).length !== 1
    || typeof reopenPort !== "number" || !validPort(reopenPort))) throw denied();
  if ((action !== "provision" && action !== "reopen") || !/^[A-Za-z0-9_-]{1,128}$/.test(workspaceId) || !canonicalShape(hostStateDir)
    || Reflect.ownKeys(options).some(key => !["action", "workspaceId", "hostStateDir", "bin", "localModelPort", "mainWindowRuns", "reopenMainWindowRuns",
      "resumeCloud", "testCloudRelay", "observeTestCloudRuns"].some(allowed => key === allowed))) throw denied();
  const directory = verifiedOpencodeV2WorkspacePath(hostStateDir);
  const readOnlyRuns = runs && action === "reopen" && !reopenRuns && !resumeCloud;

  function checkRegistration(id: string, write: boolean) {
    const entries = registry.workspaces.filter(workspace => workspace.id === workspaceId);
    if ((fixture || runs) && (registry.workspaces.length !== 1 || registry.authorizedRoots.length !== 1 || registry.authorizedRoots[0] !== directory
      || !entries[0] || Object.keys(entries[0]).some(key => !["id", "name", "path", "preset", "workspaceType"].includes(key)))) throw denied();
    if (registry.host !== "127.0.0.1" || id !== workspaceId || entries.length !== 1 || entries[0].workspaceType !== "local"
      || entries[0].path !== directory || (write && (registry.readOnly || readOnlyRuns))) throw denied();
    // Once the sandbox path is verified canonical, every literal ancestor
    // is canonical too. Do not grant authority through an alias or sibling.
    if (!registry.authorizedRoots.some(allowed => {
      if (!canonicalShape(allowed)) return false;
      const rel = relative(allowed, directory);
      return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
    })) throw denied();
  }
  async function sandboxDirectory(path: string) {
    if (path !== directory || await realpath(path).catch(() => undefined) !== path) throw denied();
    const info = await lstat(path).catch(() => undefined);
    if (!info?.isDirectory()) throw denied();
    return info;
  }

  const write = action === "provision" || reopenRuns || resumeCloud;
  checkRegistration(workspaceId, write);
  const port = typeof reopenPort === "number" ? reopenPort : mainWindowRuns?.localModelPort;
  const engine = await startVerifiedOpencodeV2Candidate(testCloudRelay && resumeCloud
    ? { action: "reopen", hostStateDir, bin, testCloudRelay, resumeCloudWorkspaceId: workspaceId }
    : testCloudRelay ? { action: "provision", hostStateDir, bin, testCloudRelay }
    : observeCloud ? { action: "reopen", hostStateDir, bin, observeTestCloudWorkspaceId: workspaceId }
    : { action, hostStateDir, bin, localModelPort, ...(port === undefined ? {} : { mainWindowRunFixture: { workspaceId, port } }) });
  const lifetime = new AbortController();
  let ledger: Database | undefined;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    lifetime.abort();
    try { ledger?.close(); } finally { await engine.close(); }
  })();

  try {
    const bound = await sandboxDirectory(engine.workspacePath);
    // Separate host authority in the private anchor DB, never in the engine's
    // restore domain. No initialization, restamping or list adoption on reopen.
    const anchorPath = join(hostStateDir, "opencode-v2-managed", "host", "anchor.db");
    const db = ledger = new Database(anchorPath,
      registry.readOnly ? { readonly: true } : { readwrite: true, create: false });
    const scope = verifiedWorkspaceScope(engine.binding, workspaceId, directory, bound);
    db.exec("PRAGMA synchronous=EXTRA");
    if (action === "provision") db.transaction(() => {
      db.exec(`CREATE TABLE verified_workspace(slot INTEGER PRIMARY KEY CHECK(slot=1), scope TEXT NOT NULL) STRICT;
        CREATE TABLE verified_roots(id TEXT PRIMARY KEY, scope TEXT NOT NULL, created REAL NOT NULL, title TEXT NOT NULL,
          revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1))) STRICT`);
      db.query("INSERT INTO verified_workspace VALUES (1,?)").run(scope);
      if (fixture) db.exec(`CREATE TABLE verified_prompts(request TEXT PRIMARY KEY, fingerprint TEXT NOT NULL,
        confirmed INTEGER NOT NULL DEFAULT 0 CHECK(confirmed IN (0,1))) STRICT`);
      if (runs) {
        db.exec("CREATE TABLE verified_main_window_runs(slot INTEGER PRIMARY KEY CHECK(slot=1), scope TEXT NOT NULL) STRICT");
        db.query("INSERT INTO verified_main_window_runs VALUES (1,?)").run(scope);
      }
    }).immediate();
    // The slot opt-in is host evidence. An ordinary or single-prompt slot
    // cannot upgrade to multi-run mode just by changing its launch options.
    const hasTable = (name: string) => !!db.query("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name);
    function checkMode() {
      if (hasTestCloudSlot(db) !== cloudMode || (cloudMode && (hasTable("verified_main_window_fixture") ||
        !db.query("SELECT 1 FROM main.verified_test_cloud_slot WHERE slot=1").get())) ||
        hasTable("verified_main_window_runs") !== runs || (runs && (hasTable("verified_prompts") ||
        !db.query("SELECT 1 FROM verified_main_window_runs WHERE slot=1 AND scope=?").get(scope)))) throw denied();
    }
    const evidence = db.query<{ created: number; title: string }, [string,string]>(
      "SELECT created,title FROM verified_roots WHERE id=? AND scope=? AND revoked=0");
    const checkLive = () => {
      if (lifetime.signal.aborted || !engine.isAlive()) throw denied();
    };
    async function authorize(id: string, write: boolean) {
      checkLive();
      checkRegistration(id, write);
      try { await engine.verify(); } catch (error) { throw runs ? candidateBindingChanged() : error; }
      const current = await sandboxDirectory(directory);
      if (current.dev !== bound.dev || current.ino !== bound.ino) throw denied();
      checkRegistration(id, write);
      checkLive();
      if (!db.query("SELECT 1 FROM verified_workspace WHERE slot=1 AND scope=?").get(scope)) throw denied();
      checkMode();
    }
    await authorize(workspaceId, write);
    const connection: Parameters<typeof createOpencodeV2SessionTransport>[0] = {
      url: engine.url, username: engine.username, password: engine.password,
      fetch: (input, init) => {
        checkLive();
        return fetch(input, { ...init, proxy: "", keepalive: false, redirect: "error" });
      },
    };
    const transport = createOpencodeV2SessionTransport(connection);
    const historyTransport = createOpencodeV2HistoryTransport(connection);
    const scopedSignal = (signal?: AbortSignal) => signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    function hasRootEvidence(root: Awaited<ReturnType<typeof transport.detail>>) {
      const proof = evidence.get(root.id, scope);
      return !!proof && proof.created === root.time.created && proof.title === root.title && !root.time.archived;
    }
    async function readRoot(id: string, sessionId: string, signal?: AbortSignal) {
      await authorize(id, false);
      if (!evidence.get(sessionId,scope)) throw denied();
      const active = scopedSignal(signal);
      active.throwIfAborted();
      const root = await transport.detail(sessionId, directory, active);
      await authorize(id, false);
      active.throwIfAborted();
      if (!hasRootEvidence(root)) throw denied();
      return root;
    }
    let runAdmission: ReturnType<typeof createV2MainWindowRunAdmission> | undefined;
    if (runs) {
      const journal = await openV2MainWindowRunJournal({ path: anchorPath, workspaceId, binding: engine.binding,
        readOnly: readOnlyRuns, initialize: action === "provision" });
      journal.close();
      runAdmission = createV2MainWindowRunAdmission({ path: anchorPath, workspaceId, candidate: engine,
        transport, history: historyTransport, readOnly: () => readOnlyRuns || registry.readOnly,
        initializeJournal: false,
        async authorizeRoot(sessionId, access, signal) {
          if (access === "write" && (registry.readOnly || readOnlyRuns)) throw new ApiError(403, "read_only", "Server is read-only");
          try {
            await readRoot(workspaceId, sessionId, signal);
            checkRegistration(workspaceId, access === "write");
          } catch (error) {
            if (error instanceof VerifiedWorkspaceDenied) throw new ApiError(404, "session_not_found", "Session not found");
            throw error;
          }
        },
      });
    }
    const history = productHistory(historyTransport);
    function isolatedReader() {
      return Object.freeze({
        authorize: () => authorize(workspaceId, false),
        async snapshot(sessionId: string, signal: AbortSignal) {
          const active = scopedSignal(signal);
          await readRoot(workspaceId, sessionId, active);
          const status = await transport.status(sessionId, active);
          const { items, page } = await history.read(sessionId, 100, undefined, active);
          const session = await readRoot(workspaceId, sessionId, active);
          return { session, status, messages: items, messagePage: page, todos: [] };
        },
      });
    }
    function mainWindowReader() {
      const ownedRoots = db.query<{ id: string }, [string]>("SELECT id FROM verified_roots WHERE scope=? AND revoked=0");
      return Object.freeze({
        async list({ start, search, limit }: { start?: number; search?: string; limit?: number }, signal: AbortSignal) {
          const active = scopedSignal(signal);
          await authorize(workspaceId, false);
          active.throwIfAborted();
          const owned = new Set(ownedRoots.all(scope).map(row => row.id));
          if (!owned.size) return [];
          const titleQuery = search?.toLowerCase();
          try {
            // The engine list can corroborate only the IDs already in the host ledger.
            const roots = await transport.visibleRoots(directory, owned, owned.size, active);
            if (!roots.complete) throw new ApiError(502, "session_read_unavailable", "Session list evidence incomplete");
            const eligible = roots.items.filter(root => hasRootEvidence(root)
              && (start === undefined || root.time.updated >= start)
              && (!titleQuery || root.title.toLowerCase().includes(titleQuery)));
            const statuses = await transport.rootStatuses(eligible.map(root => root.id), active);
            await authorize(workspaceId, false);
            active.throwIfAborted();
            return eligible.filter(hasRootEvidence)
              .sort((a, b) => b.time.updated - a.time.updated || b.id.localeCompare(a.id))
              .slice(0, limit)
              .map(root => ({ ...root, status: statuses[root.id] ?? { type: "idle" as const } }));
          } catch (error) {
            if (error instanceof V2SessionProtocolError && !active.aborted)
              throw new ApiError(502, "session_read_unavailable", "Session list evidence unavailable");
            throw error;
          }
        },
        async messages(sessionId: string, limit: number, before: string | null, signal: AbortSignal) {
          const active = scopedSignal(signal);
          await readRoot(workspaceId, sessionId, active);
          const cursor = history.decodeBefore(sessionId, before);
          const page = await history.read(sessionId, limit, cursor, active).catch(error => {
            if (error instanceof V2HistoryProtocolError && !active.aborted)
              throw new ApiError(502, "history_unavailable", "Session history unavailable");
            throw error;
          });
          // History may take several upstream pages; withhold it if root authority was lost.
          await readRoot(workspaceId, sessionId, active);
          return page;
        },
      });
    }
    return Object.freeze({
      workspaceId, directory, close,
      async createRoot(id: string, title: string, signal?: AbortSignal) {
        await authorize(id, true);
        const active = scopedSignal(signal);
        active.throwIfAborted();
        const session = await transport.create(title, active);
        if (!/^ses_[a-zA-Z0-9_-]{1,252}$/.test(session.id)) throw denied();
        const root = await transport.detail(session.id, directory, active);
        await authorize(id, true);
        active.throwIfAborted();
        if (root.title !== title || root.time.archived) throw denied();
        db.query("INSERT INTO verified_roots(id,scope,created,title) VALUES (?,?,?,?)").run(root.id,scope,root.time.created,title);
        return root;
      },
      readRoot,
      ...(runs ? { mainWindowRead: mainWindowReader() } : {}),
      ...(runAdmission ? { runs: Object.freeze({
        start: (sessionId: string, body: unknown, signal: AbortSignal) => runAdmission.start(sessionId, body, scopedSignal(signal)),
        stop: (sessionId: string, runId: string, signal: AbortSignal) => runAdmission.stop(sessionId, runId, scopedSignal(signal)),
        observe: (sessionId: string, runId: string, signal: AbortSignal) =>
          runAdmission.observeByRunId(sessionId, runId, scopedSignal(signal), false),
      }) } : {}),
      ...(fixture ? { async prompt(sessionId: string, requestId: string, text: string, signal: AbortSignal) {
        await readRoot(workspaceId, sessionId, signal);
        checkRegistration(workspaceId, true);
        signal.throwIfAborted();
        const fingerprint = createHash("sha256").update(JSON.stringify([scope, sessionId, text])).digest("hex");
        // Commit before the only send. An interrupted/unknown outcome permanently consumes the ID.
        const inserted = db.query("INSERT INTO verified_prompts(request,fingerprint) VALUES (?,?) ON CONFLICT(request) DO NOTHING").run(requestId, fingerprint);
        if (!inserted.changes) {
          if (!db.query("SELECT 1 FROM verified_prompts WHERE request=? AND fingerprint=? AND confirmed=1").get(requestId, fingerprint)) throw denied();
          return;
        }
        const receipt = await transport.prompt(sessionId, { id: `msg_${randomUUID().replaceAll("-", "")}`, text, delivery: "queue", resume: true }, scopedSignal(signal));
        if (receipt.delivery !== "queue" || receipt.payload?.text !== text) throw denied();
        await readRoot(workspaceId, sessionId, signal);
        checkRegistration(workspaceId, true);
        db.query("UPDATE verified_prompts SET confirmed=1 WHERE request=?").run(requestId);
      } } : {}),
      ...(fixture || runs || (action === "reopen" && registry.readOnly) ? { isolated: isolatedReader() } : {}),
    });
  } catch (error) {
    try { await close(); } catch (cleanup) { throw new AggregateError([error, cleanup], "Verified candidate binding and shutdown failed"); }
    throw error;
  }
}
