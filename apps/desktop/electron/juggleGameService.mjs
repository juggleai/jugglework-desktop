import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { requireInstalledJuggleGameService } from "./juggleGamePlugin.mjs";

const run = promisify(execFile);
const toolKinds = new Set(["list", "bound", "open", "file", "write", "meta", "validate", "status"]);

export async function requestJuggleGameService(service, root, input) {
  const verified = input.verifiedTemplate;
  const wire = verified ? { ...input, verifiedTemplate: { entry: verified.entry,
    files: verified.files.map(({ name, data }) => ({ name, base64: Buffer.from(data).toString("base64") })) } } : input;
  const message = JSON.stringify({ id: 1, input: wire }) + "\n";
  const task = run(process.execPath, [service, root], {
    env: { ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true, timeout: 30_000, maxBuffer: 48 * 1024 * 1024,
  });
  task.child.stdin.on("error", () => {}); // Early service exit is reported by execFile.
  // Older signed services exit as soon as stdin closes. Wait for the entire
  // reply line before closing, so a large reply is never cut off at exit.
  task.child.stdout.on("data", chunk => { if (chunk.includes("\n")) task.child.stdin.end(); });
  task.child.stdin.write(message);
  let reply;
  try { reply = JSON.parse((await task).stdout); }
  catch { throw Object.assign(new Error("The Game Workshop service did not respond."), { code: "GAME_BRIDGE_UNAVAILABLE" }); }
  if (reply?.error) throw Object.assign(new Error(reply.error), { code: reply.code });
  return reply.result;
}

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

/** Main calls this from its authenticated loopback route, never from renderer IPC. */
export function createJuggleGameToolRequest({ resolveInstalledService, resolveWorkspace }) {
  const pending = new Map();
  const children = new Set();
  let generation = 0;

  async function request(request = undefined) {
    const { root, input } = request ?? {};
    const startedIn = generation;
    const operation = input?.operation;
    const kind = operation?.kind;
    if (!toolKinds.has(kind)) fail("GAME_UNKNOWN_ACTION", "Unknown Game Workshop service operation.");
    // Main supplies the canonical path from its local-workspace registry, including hidden game workspaces.
    const workspace = await resolveWorkspace(root);
    if (typeof workspace !== "string" || !path.isAbsolute(workspace)) {
      fail("GAME_WORKSPACE_UNAVAILABLE", "The game workspace is not registered locally.");
    }
    const job = (pending.get(workspace) ?? Promise.resolve()).then(async () => {
      const service = await requireInstalledJuggleGameService(resolveInstalledService);
      const workshop = await lstat(path.join(workspace, "JuggleGame")).catch(() => null);
      if (!workshop?.isDirectory()) fail("GAME_WORKSPACE_UNAVAILABLE", "The workspace has no game workshop.");
      const call = async (data, recheck = false) => {
        if (recheck && await requireInstalledJuggleGameService(resolveInstalledService) !== service) {
          fail("GAME_PLUGIN_CHANGED", "The Game Workshop package changed; retry the request.");
        }
        if (startedIn !== generation) fail("GAME_PLUGIN_CHANGED", "The Game Workshop package changed; retry the request.");
        const child = requestJuggleGameService(service, workspace, data);
        children.add(child);
        return child.finally(() => children.delete(child));
      };
      if (kind === "list") return await call({ kind });
      const { sessionId } = input;
      if (typeof sessionId !== "string" || !/^[\w-]{8,128}$/.test(sessionId)) {
        fail("GAME_SESSION_UNAVAILABLE", "A valid game session is required.");
      }
      const binding = await call({ kind: "bound", sessionId });
      if (kind === "bound") return binding;
      if (!binding.projectId) fail("GAME_PROJECT_NOT_BOUND", "This conversation has no bound game.");
      if (binding.projectId !== operation.id) fail("GAME_PROJECT_MISMATCH", "That game belongs to another conversation.");
      return await call(operation, true);
    });
    const settled = job.then(() => {}, () => {});
    pending.set(workspace, settled);
    try { return await job; }
    finally { if (pending.get(workspace) === settled) pending.delete(workspace); }
  }

  async function drain() {
    generation++;
    await Promise.allSettled(children);
  }

  return { request, drain };
}
