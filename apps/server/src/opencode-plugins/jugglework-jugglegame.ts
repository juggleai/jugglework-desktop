/**
 * JuggleWork JuggleGame Tool Bridge
 *
 * The workshop service runs inside the desktop app, but an agent runs inside the
 * OpenCode engine. This plugin is the only path between them: it speaks JSON
 * lines over stdio to the same service module the UI uses, so both sides share
 * one revision model, one witness record and one write queue.
 *
 * Everything the bridge exposes is authoring work. Publishing, uploading,
 * community and audit capabilities are deliberately absent: a tool that cannot
 * be called cannot be tricked into calling it.
 */

import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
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

const readFileArgs = metadata.extend({
  path: z.string().trim().min(1).describe("Path relative to the game project root, for example index.html."),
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

function request(root: string, input: Record<string, unknown>): Promise<unknown> {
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

/** Resolves the workspace the call belongs to and refuses before reading anything. */
async function workspaceRoot(context: OpenCodeContext): Promise<string> {
  const base = context.worktree?.trim() || context.directory?.trim();
  if (!base) throw Object.assign(new Error("The workspace for this call could not be resolved."), { code: "GAME_WORKSPACE_UNAVAILABLE" });
  let root: string;
  try { root = await realpath(base); } catch {
    throw Object.assign(new Error("The workspace directory is not readable."), { code: "GAME_WORKSPACE_UNAVAILABLE" });
  }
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

/**
 * A call may only touch the project this conversation owns. The check reads cards only, and it
 * runs before any project file is opened, so a guessed id from another conversation or another
 * workspace gets a refusal instead of a read.
 */
async function assertBound(root: string, context: OpenCodeContext, id: string): Promise<void> {
  const sessionId = context.sessionId?.trim();
  if (!sessionId) {
    throw Object.assign(new Error("This call has no session identity, so it cannot touch a game project."), { code: "GAME_SESSION_UNAVAILABLE" });
  }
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
  const factoryContext = contextFrom(factoryInput);

  const run = async <T>(executeContext: unknown, work: (root: string) => Promise<T>) => {
    try {
      const root = await workspaceRoot({ ...factoryContext, ...contextFrom(executeContext) });
      return await work(root);
    } catch (error) {
      return report(error);
    }
  };

  /** Same as run, but the call is bound to this conversation's project before anything is read. */
  const runBound = async <T>(executeContext: unknown, id: string, work: (root: string) => Promise<T>) => {
    const context = { ...factoryContext, ...contextFrom(executeContext) };
    try {
      const root = await workspaceRoot(context);
      await assertBound(root, context, id);
      return await work(root);
    } catch (error) {
      return report(error);
    }
  };

  return {
    tool: {
      jugglegame_list_games: {
        description: "List the games in this workspace's game workshop, newest metadata first by title. Use it to find the id to work on; it never reads game sources.",
        args: z.object({}).shape,
        async execute(rawArgs: unknown, executeContext?: unknown) {
          return run(executeContext, async (root) => {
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
          return runBound(executeContext, args.id, async (root) => {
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
          return runBound(executeContext, args.id, async (root) => {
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
          return runBound(executeContext, args.id, async (root) => {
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
          return runBound(executeContext, args.id, async (root) => {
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
          return runBound(executeContext, args.id, async (root) => {
            const result = await request(root, { kind: "validate", id: args.id }) as { ok?: unknown; issues?: unknown; revision?: unknown };
            return JSON.stringify({ ok: result.ok === true, revision: result.revision, issues: result.issues ?? [] }, null, 2);
          });
        },
      },

      jugglegame_set_status: {
        description: "Move a game between draft, building, ready and failed. Setting ready requires a passing validation of the current revision.",
        args: setStatusArgs.shape,
        async execute(rawArgs: unknown, executeContext?: unknown) {
          const args = setStatusArgs.parse(rawArgs);
          return runBound(executeContext, args.id, async (root) => {
            const result = await request(root, { kind: "status", id: args.id, status: args.status }) as { project?: unknown };
            return payload(result, { game: summarize(result.project) });
          });
        },
      },
    },
  };
};
