/**
 * JuggleWork JuggleGame Tool Bridge
 *
 * The workshop service runs inside the desktop app, but an agent runs inside the
 * OpenCode engine. Desktop dev sends operations to the authenticated loopback
 * host, which verifies and launches the installed service. Release tools keep
 * the bundled JSON-lines service path.
 *
 * Everything the bridge exposes is authoring work. Publishing, uploading,
 * community and audit capabilities are deliberately absent: a tool that cannot
 * be called cannot be tricked into calling it.
 */

import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, parse, resolve } from "node:path";
import { z } from "zod";

type ToolArgs = Record<string, unknown>;

type OpenCodeContext = {
  directory?: string;
  worktree?: string;
  sessionId?: string;
};

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type Bridge = {
  child: ChildProcessWithoutNullStreams;
  buffer: string;
  pending: Map<number, Pending>;
  idle: ReturnType<typeof setTimeout> | undefined;
  root: string;
};

const REQUEST_TIMEOUT_MS = 30_000;
const IDLE_MS = 5 * 60_000;
const MAX_TEXT_BYTES = 256 * 1024;
const MAX_BINARY_BYTES = 1024 * 1024;
const bridges = new Map<string, Bridge>();
let sequence = 0;

const metadata = z.object({ id: z.string().trim().min(1) });

const templateId = z.string().trim().min(1).max(128).regex(/^[a-z0-9-]+$/);
const templateVersion = z.string().trim().min(1).max(64).regex(/^[\w.+-]+$/);
const searchTemplatesArgs = z.object({
  query: z.string().trim().min(1).max(200).describe("Describe the core gameplay, controls and objective."),
  limit: z.number().int().min(1).max(20).default(5),
});
const templateSummary = z.object({
  id: templateId,
  title: z.string().min(1).max(200),
  description: z.string().max(1000),
  genre: z.string().max(100),
  version: templateVersion.optional(),
  orientation: z.enum(["landscape", "portrait"]),
});

const initializeArgs = z.object({
  brief: z.string().trim().min(1).max(4000).describe("Summarize the user's explicit game creation or editing request."),
  templateId: templateId.optional().describe("Omit for automatic matching, use a matching search result id, or 'blank' to force a blank start."),
  version: templateVersion.optional().describe("Required for cloud templates: copy the exact version from search. Omit for built-in templates, blank and automatic matching."),
});
const initializeResult = metadata.extend({
  revision: z.string().min(1),
  workspaceId: z.string().min(1),
  created: z.boolean(),
  starterTitle: z.string().max(200).optional(),
  templateId: templateId.optional(),
  fallbackReason: z.string().max(1000).optional(),
});

const playtestArgs = metadata.extend({
  actions: z.array(z.record(z.string(), z.unknown())).max(40).optional()
    .describe("Scripted input, in order: {type:'wait',ms}, {type:'mouse',x,y}, {type:'key',key,durationMs}, {type:'screenshot',label}, {type:'frames',count}, {type:'dispatch',event}."),
  selfTests: z.boolean().optional().describe("Run window.__omGame.runSelfTests() first. Defaults to true; only false skips it."),
  waitForReadyMs: z.number().int().min(0).max(30_000).optional(),
});

const simulateArgs = metadata.extend({
  scripts: z.union([z.enum(["idle", "reference"]), z.array(z.record(z.string(), z.unknown())).max(400)]).optional()
    .describe("'reference' plays the module's own route, 'idle' lets the game run untouched, or give steps like {fromTick,toTick,action}."),
  players: z.number().int().min(1).max(4).optional(),
  maxTicks: z.number().int().min(1).max(20_000).optional(),
});

const coverArgs = metadata.extend({
  orientation: z.enum(["landscape", "portrait"]).optional().describe("landscape is 16:9, portrait is 9:16. Defaults to landscape."),
  width: z.number().int().min(240).max(2160).optional(),
  height: z.number().int().min(240).max(2160).optional(),
});

const readFileArgs = metadata.extend({
  path: z.string().trim().min(1).describe("Path relative to the game project root, for example index.html."),
});

const exportArgs = metadata.extend({
  artifact: z.enum(["runtime", "backup"]).optional()
    .describe("runtime is the package a player runs; backup keeps the card and design files for migrating. Defaults to runtime."),
  format: z.enum(["zip", "playable"]).optional()
    .describe("zip for a folder of files, playable for one self-contained HTML under 5 MiB. Defaults to zip."),
});

const writeFilesArgs = metadata.extend({
  expectedRevision: z.string().trim().min(1).describe("The revision returned by a previous call; writes are rejected when the game changed since."),
  files: z.array(z.object({
    name: z.string().trim().min(1),
    content: z.string().optional().describe("UTF-8 text; omit when sending base64."),
    base64: z.string().optional().describe("Binary payload; omit when sending text."),
  })).default([]),
  deletePaths: z.array(z.string().trim().min(1)).default([]),
  replaceAll: z.boolean().optional().describe("Treat the provided files as the complete playable tree."),
});

const updateMetaArgs = metadata.extend({
  expectedRevision: z.string().trim().min(1),
  title: z.string().trim().min(1).max(100).optional(),
  brief: z.string().max(4000).optional(),
});

const setStatusArgs = metadata.extend({
  status: z.enum(["draft", "building", "ready", "failed"]),
});

function contextFrom(value: unknown): OpenCodeContext {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const nested = record.context && typeof record.context === "object" && !Array.isArray(record.context)
    ? record.context as Record<string, unknown>
    : {};
  const pick = (...names: string[]) => names
    .map((name) => record[name] ?? nested[name])
    .find((candidate): candidate is string => typeof candidate === "string" && candidate.trim().length > 0);
  return { directory: pick("directory"), worktree: pick("worktree"), sessionId: pick("sessionID", "sessionId") };
}

function failure(code: string, message: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ ok: false, code, message, ...extra }, null, 2);
}

function report(bridgeError: unknown): string {
  const record = bridgeError as { message?: unknown; code?: unknown };
  const message = typeof record?.message === "string" ? record.message : "The game service failed.";
  const code = typeof record?.code === "string" ? record.code : "GAME_FAILED";
  return failure(code, message);
}

/**
 * One service process per workspace. Keeping it alive is what makes concurrent
 * tool calls and UI writes land in the same queue instead of racing.
 */
function bridgeFor(root: string): Bridge {
  const existing = bridges.get(root);
  if (existing) return existing;
  const runtime = process.env.JUGGLEWORK_NODE_RUNTIME?.trim() || process.execPath;
  const service = process.env.JUGGLEWORK_JUGGLEGAME_SERVICE?.trim();
  if (!service) throw Object.assign(new Error("The game service is not available in this build."), { code: "GAME_BRIDGE_UNAVAILABLE" });
  if (!existsSync(service)) throw Object.assign(new Error("The game service is missing from this build."), { code: "GAME_BRIDGE_UNAVAILABLE" });

  const child = spawn(runtime, [service, root], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    windowsHide: true,
  });
  const bridge: Bridge = { child, buffer: "", pending: new Map(), idle: undefined, root };
  bridges.set(root, bridge);

  const settleAll = (error: Error) => {
    for (const pending of bridge.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    bridge.pending.clear();
    bridges.delete(root);
  };

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    bridge.buffer += chunk;
    let index = bridge.buffer.indexOf("\n");
    while (index >= 0) {
      const line = bridge.buffer.slice(0, index).trim();
      bridge.buffer = bridge.buffer.slice(index + 1);
      index = bridge.buffer.indexOf("\n");
      if (!line) continue;
      let message: { id?: unknown; result?: unknown; error?: unknown; code?: unknown };
      try { message = JSON.parse(line); } catch { continue; }
      const pending = typeof message.id === "number" ? bridge.pending.get(message.id) : undefined;
      if (!pending) continue;
      bridge.pending.delete(message.id as number);
      clearTimeout(pending.timer);
      if (typeof message.error === "string") {
        pending.reject(Object.assign(new Error(message.error), { code: typeof message.code === "string" ? message.code : "GAME_FAILED" }));
      } else {
        pending.resolve(message.result);
      }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", () => { /* diagnostics only; never forwarded into the transcript */ });
  child.on("error", () => settleAll(Object.assign(new Error("The game service could not start."), { code: "GAME_BRIDGE_UNAVAILABLE" })));
  child.on("exit", (code) => settleAll(Object.assign(new Error(`The game service exited (${code ?? "unknown"}).`), { code: "GAME_BRIDGE_UNAVAILABLE" })));
  child.stdin.on("error", () => settleAll(Object.assign(new Error("The game service closed its input."), { code: "GAME_BRIDGE_UNAVAILABLE" })));
  return bridge;
}

function touch(bridge: Bridge) {
  if (bridge.idle) clearTimeout(bridge.idle);
  bridge.idle = setTimeout(() => {
    bridges.delete(bridge.root);
    bridge.child.stdin.end();
  }, IDLE_MS);
  bridge.idle.unref?.();
}

function requestBundled(root: string, input: Record<string, unknown>): Promise<unknown> {
  const bridge = bridgeFor(root);
  touch(bridge);
  const id = ++sequence;
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      bridge.pending.delete(id);
      rejectPromise(Object.assign(new Error("The game service did not answer in time."), { code: "GAME_TIMEOUT" }));
    }, REQUEST_TIMEOUT_MS);
    timer.unref?.();
    bridge.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
    bridge.child.stdin.write(JSON.stringify({ id, input }) + "\n");
  });
}

type DesktopAction = "initialize" | "search-templates" | "playtest" | "simulate" | "cover" | "export" | "service";
type ServiceRequest = (root: string, input: Record<string, unknown>) => Promise<unknown>;

const DESKTOP_TIMEOUT_MS = 120_000;

/**
 * Rendering lives in the desktop app, not in this process: a playtest, a rules simulation and a
 * cover all need the sandboxed renderer. The call travels over the loopback control channel the
 * app already exposes, keyed by the workspace path this session is bound to.
 */
async function observe(root: string, action: DesktopAction, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const discovery = process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY?.trim();
  if (!discovery) {
    throw Object.assign(new Error("当前会话未连接桌面端控制通道，请从 JuggleWork 桌面端发起游戏观测"), { code: "GAME_BRIDGE_UNAVAILABLE" });
  }
  let bridge: { baseUrl?: unknown; token?: unknown };
  let endpoint: URL;
  try {
    bridge = JSON.parse(await readFile(discovery, "utf8"));
    if (typeof bridge?.baseUrl !== "string" || typeof bridge.token !== "string" || !bridge.token) throw new Error();
    const base = new URL(bridge.baseUrl);
    if (base.protocol !== "http:" || base.hostname !== "127.0.0.1" || base.username || base.password) throw new Error();
    endpoint = new URL("/jugglegame/request", base);
  } catch {
    throw Object.assign(new Error("桌面端控制通道的发现文件不可读"), { code: "GAME_BRIDGE_UNAVAILABLE" });
  }
  let response: Response;
  const message = JSON.stringify({ root, action, input });
  if (action === "service" && message.length > 128_000) {
    throw Object.assign(new Error("The desktop bridge request is too large. Send fewer or smaller files."), { code: "GAME_REQUEST_TOO_LARGE" });
  }
  try {
    response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${bridge.token}`, "Content-Type": "application/json" },
      body: message,
      signal: AbortSignal.timeout(DESKTOP_TIMEOUT_MS),
    });
  } catch {
    throw Object.assign(new Error("桌面端没有回答这次观测请求"), { code: "GAME_TIMEOUT" });
  }
  const body = await response.json().catch(() => ({})) as { ok?: boolean; error?: string; code?: string; result?: Record<string, unknown> };
  if (!response.ok || body.ok !== true) {
    throw Object.assign(new Error(body.error ?? "桌面端拒绝了这次观测请求"), { code: body.code ?? "GAME_FAILED" });
  }
  return body.result ?? {};
}

/** Screenshot bytes are for the UI; a tool result keeps the labels and paths, not the pixels. */
function compactObservation(result: Record<string, unknown>): Record<string, unknown> {
  const shots = Array.isArray(result.screenshots) ? result.screenshots : [];
  const timeline = Array.isArray(result.timeline) ? result.timeline : undefined;
  return {
    ok: result.ok !== false,
    ...(result.verified === false ? { verified: false } : {}),
    ...(result.reason ? { reason: result.reason } : {}),
    revision: result.revision,
    ...(result.recorded === false ? { recorded: false } : {}),
    ...(typeof result.ms === "number" ? { ms: result.ms } : {}),
    ...(result.orientation ? { orientation: result.orientation } : {}),
    ...(result.size ? { size: result.size } : {}),
    ...(result.file ? { file: result.file } : {}),
    ...(typeof result.tick === "number" ? { tick: result.tick } : {}),
    ...(typeof result.over === "boolean" ? { over: result.over } : {}),
    ...(Array.isArray(result.winners) ? { winners: result.winners } : {}),
    ...(timeline ? { timeline: timeline.slice(0, 20), timelineTruncated: timeline.length > 20 } : {}),
    ...(result.selfTests ? { selfTests: result.selfTests } : {}),
    ...(Array.isArray(result.failures) && result.failures.length ? { failures: result.failures } : {}),
    ...(Array.isArray(result.warnings) && result.warnings.length ? { warnings: result.warnings } : {}),
    ...(shots.length ? { screenshots: shots.map(shot => ({ label: (shot as { label?: unknown }).label, size: (shot as { size?: unknown }).size })) } : {}),
    ...(result.files ? { files: result.files } : {}),
    ...(result.sheetFile ? { sheetFile: result.sheetFile } : {}),
  };
}

/** Initialization needs a real workspace, but only the desktop may create its workshop. */
async function resolveWorkspace(context: OpenCodeContext): Promise<string> {
  // OpenCode uses "/" as the global project's worktree for non-Git directories.
  const base = context.directory?.trim() || context.worktree?.trim();
  if (!base || !isAbsolute(base)) throw Object.assign(new Error("The workspace for this call could not be resolved."), { code: "GAME_WORKSPACE_UNAVAILABLE" });
  try {
    const root = await realpath(base);
    if (root !== parse(root).root && (await stat(root)).isDirectory()) return root;
  } catch {
    throw Object.assign(new Error("The workspace directory is not readable."), { code: "GAME_WORKSPACE_UNAVAILABLE" });
  }
  throw Object.assign(new Error("A non-root workspace directory is required."), { code: "GAME_WORKSPACE_UNAVAILABLE" });
}

async function workspaceRoot(context: OpenCodeContext): Promise<string> {
  const root = await resolveWorkspace(context);
  if (!existsSync(join(root, "JuggleGame"))) {
    throw Object.assign(new Error("This workspace has no game workshop yet."), { code: "GAME_WORKSPACE_UNAVAILABLE" });
  }
  return root;
}

function payload(result: unknown, extra: Record<string, unknown> = {}): string {
  const record = (result ?? {}) as Record<string, unknown>;
  const { files: _files, ...rest } = record;
  return JSON.stringify({ ok: true, ...rest, ...extra }, null, 2);
}

function requireSession(context: OpenCodeContext): string {
  const sessionId = context.sessionId?.trim();
  if (!sessionId) {
    throw Object.assign(new Error("This call has no session identity, so it cannot touch a game project."), { code: "GAME_SESSION_UNAVAILABLE" });
  }
  return sessionId;
}

/**
 * A call may only touch the project this conversation owns. The check reads cards only, and it
 * runs before any project file is opened, so a guessed id from another conversation or another
 * workspace gets a refusal instead of a read.
 */
async function assertBound(request: ServiceRequest, root: string, sessionId: string, id: string): Promise<void> {
  const binding = await request(root, { kind: "bound", sessionId }) as { projectId?: unknown };
  const boundId = typeof binding.projectId === "string" ? binding.projectId : undefined;
  if (!boundId) {
    throw Object.assign(new Error("This conversation has no game yet. Create or open one in the game workshop first."), { code: "GAME_PROJECT_NOT_BOUND" });
  }
  if (boundId !== id) {
    throw Object.assign(new Error("That game belongs to another conversation. Work on the bound project instead."), { code: "GAME_PROJECT_MISMATCH" });
  }
}

const summarize = (project: unknown) => {
  const record = (project ?? {}) as Record<string, unknown>;
  return {
    id: record.id,
    title: record.title,
    status: record.status,
    revision: record.revision,
    brief: record.brief,
    sessionId: record.sessionId,
    externalEdit: record.externalEdit === true,
    checks: record.checks,
  };
};

export const JuggleWorkJuggleGame = async (factoryInput?: unknown) => {
  const mode = process.env.JUGGLEWORK_GAME_RUNTIME;
  const downloadedOnly = mode === "downloaded" || (mode !== "bundled" && process.env.JUGGLEWORK_DEV_MODE === "1");
  const serviceRequest = (sessionId?: string): ServiceRequest => downloadedOnly
    ? (root, operation) => observe(root, "service", { operation, sessionId })
    : requestBundled;
  const factoryContext = contextFrom(factoryInput);
  const callContext = (input: unknown): OpenCodeContext => {
    const call = contextFrom(input);
    return {
      directory: call.directory ?? factoryContext.directory,
      worktree: call.worktree ?? factoryContext.worktree,
      sessionId: call.sessionId ?? factoryContext.sessionId,
    };
  };

  const run = async <T>(executeContext: unknown, work: (root: string, request: ServiceRequest) => Promise<T>) => {
    try {
      const root = await workspaceRoot(callContext(executeContext));
      return await work(root, serviceRequest());
    } catch (error) {
      return report(error);
    }
  };

  /** Same as run, but the call is bound to this conversation's project before anything is read. */
  const runBound = async <T>(executeContext: unknown, id: string, work: (root: string, request: ServiceRequest) => Promise<T>, desktopAction = false) => {
    const context = callContext(executeContext);
    try {
      const root = await workspaceRoot(context);
      const sessionId = requireSession(context);
      const request = serviceRequest(sessionId);
      if (!downloadedOnly || desktopAction) await assertBound(request, root, sessionId, id);
      return await work(root, request);
    } catch (error) {
      return report(error);
    }
  };

  // Both calls can precede workshop creation. Only runtime context supplies identity.
  const runInSession = async (executeContext: unknown, work: (root: string, sessionId: string) => Promise<string>) => {
    const context = callContext(executeContext);
    try {
      const root = await resolveWorkspace(context);
      const sessionId = requireSession(context);
      if (!/^[\w-]{8,128}$/.test(sessionId)) return failure("GAME_SESSION_UNAVAILABLE", "Invalid session identity.");
      return await work(root, sessionId);
    } catch (error) {
      return report(error);
    }
  };

  return {
    tool: {
      jugglegame_search_templates: {
        description: "Search starters before initializing a new game only for an explicit creation request. Match core gameplay, not just theme or title. Avoid unrelated templates; use 'blank' if none fits. Search does not create or change a project.",
        args: searchTemplatesArgs.shape,
        async execute(rawArgs: unknown, executeContext?: unknown) {
          const { query, limit } = searchTemplatesArgs.parse(rawArgs);
          return runInSession(executeContext, async (root, sessionId) => {
            const { templates } = await observe(root, "search-templates", { query, limit, sessionId });
            if (!Array.isArray(templates)) return failure("GAME_FAILED", "Invalid template search response.");
            const summaries = z.array(templateSummary).safeParse(templates.slice(0, limit));
            if (!summaries.success) return failure("GAME_FAILED", "Invalid template summary.");
            return payload({ templates: summaries.data });
          });
        },
      },

      jugglegame_initialize: {
        description: "Call ONLY when the user explicitly asks to create or edit a game. Never call for questions, advice, plugin selection alone, or ordinary chat. For new games omit templateId and version to auto-match, or use jugglegame_search_templates and select only a core gameplay match (cloud: id and exact version; built-in: id only). Use templateId='blank' rather than an unrelated starter. Existing projects are reused unchanged; omit template options for edits. Use the returned id with jugglegame_get_game before writing.",
        args: initializeArgs.shape,
        async execute(rawArgs: unknown, executeContext?: unknown) {
          const args = initializeArgs.parse(rawArgs);
          if (args.version && (!args.templateId || args.templateId === "blank")) {
            return failure("GAME_INVALID_TEMPLATE", "A version requires a cloud template id.");
          }
          return runInSession(executeContext, async (root, sessionId) => {
            const result = await observe(root, "initialize", { ...args, sessionId });
            return payload(initializeResult.parse(result));
          });
        },
      },

      jugglegame_list_games: {
        description: "List the games in this workspace's game workshop, newest metadata first by title. Use it to find the id to work on; it never reads game sources.",
        args: z.object({}).shape,
        async execute(rawArgs: unknown, executeContext?: unknown) {
          return run(executeContext, async (root, request) => {
            const result = await request(root, { kind: "list" }) as { projects?: unknown[] };
            return JSON.stringify({ ok: true, games: (result.projects ?? []).map(summarize) }, null, 2);
          });
        },
      },

      jugglegame_get_game: {
        description: "Read one game's card: title, status, brief, current revision and the last validation or playtest conclusions. Always call this before writing, because the revision it returns is required for updates.",
        args: metadata.shape,
        async execute(rawArgs: unknown, executeContext?: unknown) {
          const args = metadata.parse(rawArgs);
          return runBound(executeContext, args.id, async (root, request) => {
            const result = await request(root, { kind: "open", id: args.id }) as { project?: unknown; issues?: unknown };
            return payload(result, { game: summarize(result.project), issues: result.issues ?? [] });
          });
        },
      },

      jugglegame_read_file: {
        description: "Read one file from a game project as UTF-8 text, or as base64 when it is binary. Metadata files are refused; large files come back truncated with truncated=true.",
        args: readFileArgs.shape,
        async execute(rawArgs: unknown, executeContext?: unknown) {
          const args = readFileArgs.parse(rawArgs);
          return runBound(executeContext, args.id, async (root, request) => {
            const result = await request(root, { kind: "file", id: args.id, path: args.path }) as Record<string, unknown>;
            if (result.binary === true) {
              const base64 = String(result.base64 ?? "");
              if (base64.length > MAX_BINARY_BYTES) {
                return failure("GAME_FILE_TOO_LARGE", "This binary file is too large to return in a tool result.", { bytes: result.bytes });
              }
              return JSON.stringify({ ok: true, name: result.name, bytes: result.bytes, binary: true, base64 }, null, 2);
            }
            const text = String(result.text ?? "");
            if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) {
              return JSON.stringify({
                ok: true, name: result.name, bytes: result.bytes, binary: false, truncated: true,
                text: text.slice(0, MAX_TEXT_BYTES),
              }, null, 2);
            }
            return JSON.stringify({ ok: true, name: result.name, bytes: result.bytes, binary: false, text }, null, 2);
          });
        },
      },

      jugglegame_write_files: {
        description: "Write or delete playable files in a game project. Requires the revision from jugglegame_get_game; a stale revision returns GAME_REVISION_CONFLICT instead of overwriting. game.json is edited only through jugglegame_update_meta.",
        args: writeFilesArgs.shape,
        async execute(rawArgs: unknown, executeContext?: unknown) {
          const args = writeFilesArgs.parse(rawArgs);
          return runBound(executeContext, args.id, async (root, request) => {
            const result = await request(root, {
              kind: "write", id: args.id, revision: args.expectedRevision,
              files: args.files, deletePaths: args.deletePaths, replaceAll: args.replaceAll === true,
            }) as { project?: unknown };
            return payload(result, { game: summarize(result.project) });
          });
        },
      },

      jugglegame_update_meta: {
        description: "Change a game's title or creative brief. Requires the revision from a previous call; the revision changes after every edit.",
        args: updateMetaArgs.shape,
        async execute(rawArgs: unknown, executeContext?: unknown) {
          const args = updateMetaArgs.parse(rawArgs);
          return runBound(executeContext, args.id, async (root, request) => {
            const result = await request(root, {
              kind: "meta", id: args.id, revision: args.expectedRevision, title: args.title, brief: args.brief,
            }) as { project?: unknown };
            return payload(result, { game: summarize(result.project) });
          });
        },
      },

      jugglegame_validate: {
        description: "Run the workshop's static checks on the current revision: entry page, referenced assets, card presence. Returns issues with level and code; errors block export and the ready status.",
        args: metadata.shape,
        async execute(rawArgs: unknown, executeContext?: unknown) {
          const args = metadata.parse(rawArgs);
          return runBound(executeContext, args.id, async (root, request) => {
            const result = await request(root, { kind: "validate", id: args.id }) as { ok?: unknown; issues?: unknown; revision?: unknown };
            return JSON.stringify({ ok: result.ok === true, revision: result.revision, issues: result.issues ?? [] }, null, 2);
          });
        },
      },

      jugglegame_playtest: {
        description: "Play the current revision in the workshop's sandbox and report what was observed: self-tests, screenshots, warnings and failures. A blank screen, missing asset, dead input or a missing self-test hook fails the run by name. Use it after changing how the game plays; it never proves the rules are correct, only that the page renders and responds.",
        args: playtestArgs.shape,
        async execute(rawArgs: unknown, executeContext?: unknown) {
          const args = playtestArgs.parse(rawArgs);
          return runBound(executeContext, args.id, async (root) => {
            const result = await observe(root, "playtest", {
              projectId: args.id,
              ...(args.actions ? { actions: args.actions } : {}),
              ...(args.selfTests === false ? { selfTests: false } : {}),
              ...(args.waitForReadyMs !== undefined ? { waitForReadyMs: args.waitForReadyMs } : {}),
            });
            return JSON.stringify(compactObservation(result), null, 2);
          }, true);
        },
      },

      jugglegame_simulate: {
        description: "Simulate logic.js in the sandbox and report whether the rules reach an ending, who wins and at which tick. This is rules evidence only: it says nothing about rendering or input, so pair it with jugglegame_playtest. Projects without logic.js are refused with GAME_LOGIC_UNAVAILABLE.",
        args: simulateArgs.shape,
        async execute(rawArgs: unknown, executeContext?: unknown) {
          const args = simulateArgs.parse(rawArgs);
          return runBound(executeContext, args.id, async (root) => {
            const result = await observe(root, "simulate", {
              projectId: args.id,
              ...(args.scripts !== undefined ? { scripts: args.scripts } : {}),
              ...(args.players !== undefined ? { players: args.players } : {}),
              ...(args.maxTicks !== undefined ? { maxTicks: args.maxTicks } : {}),
            });
            return JSON.stringify(compactObservation(result), null, 2);
          }, true);
        },
      },

      jugglegame_capture_cover: {
        description: "Capture the current revision's frame as storefront cover art: 16:9 landscape or 9:16 portrait. A flat colour or a page that never finished loading is refused, so a cover always shows something. The image is written outside the project and registered on the card.",
        args: coverArgs.shape,
        async execute(rawArgs: unknown, executeContext?: unknown) {
          const args = coverArgs.parse(rawArgs);
          return runBound(executeContext, args.id, async (root) => {
            const result = await observe(root, "cover", {
              projectId: args.id,
              ...(args.orientation ? { orientation: args.orientation } : {}),
              ...(args.width !== undefined ? { width: args.width } : {}),
              ...(args.height !== undefined ? { height: args.height } : {}),
            });
            return JSON.stringify(compactObservation(result), null, 2);
          }, true);
        },
      },

      jugglegame_export: {
        description: "Write the current revision out as an artifact and report where it landed. runtime/zip is the package a player runs; format playable produces one self-contained HTML capped at 5 MiB and fails with the measured size when it does not fit; artifact backup keeps game.json and the design files for migrating, and is explicitly not a release. Exporting never changes the project, and a blocked export leaves no file behind.",
        args: exportArgs.shape,
        async execute(rawArgs: unknown, executeContext?: unknown) {
          const args = exportArgs.parse(rawArgs);
          return runBound(executeContext, args.id, async (root) => {
            const result = await observe(root, "export", {
              projectId: args.id,
              save: "workspace",
              ...(args.artifact ? { artifact: args.artifact } : {}),
              ...(args.format ? { format: args.format } : {}),
            });
            return JSON.stringify({
              ok: result.exported === true,
              artifact: result.artifact,
              format: result.format,
              path: result.path,
              revision: result.revision,
              files: result.files,
              bytes: result.bytes,
              revisionChanged: result.revisionChanged === true,
              issues: Array.isArray(result.issues) ? result.issues : [],
            }, null, 2);
          }, true);
        },
      },

      jugglegame_set_status: {
        description: "Move a game between draft, building, ready and failed. Setting ready requires a passing validation of the current revision.",
        args: setStatusArgs.shape,
        async execute(rawArgs: unknown, executeContext?: unknown) {
          const args = setStatusArgs.parse(rawArgs);
          return runBound(executeContext, args.id, async (root, request) => {
            const result = await request(root, { kind: "status", id: args.id, status: args.status }) as { project?: unknown };
            return payload(result, { game: summarize(result.project) });
          });
        },
      },
    },
  };
};
