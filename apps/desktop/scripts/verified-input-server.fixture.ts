// Disposable trusted host. No direct DB access: only the real engine produces history.
import assert from "node:assert/strict";
import { mkdir, readFile, rename, writeFile, realpath } from "node:fs/promises";
import path from "node:path";
import type { ServerConfig } from "../../server/src/types.js";

const [bin, action] = process.argv.slice(2);
const root = process.cwd();
assert.ok(root.startsWith("/private/var/folders/") && path.basename(root).startsWith("jw-iso-read-"));
assert.equal(root, await realpath(root));
assert.equal(root, process.env.JW_ISOLATED_READ_ROOT);
assert.equal(process.env.HOME, path.join(root, "home"));
assert.ok(action === "provision" || action === "reopen");
const { startServer } = await import("../../server/src/server.js");
const { TokenService } = await import("../../server/src/tokens.js");
const writing = action === "provision", workspaceId = "verified-input";
const hostStateDir = path.join(root, "host-state"), directory = path.join(hostStateDir, "opencode-v2-managed/runtime/workspace");
if (writing) await mkdir(hostStateDir, { mode: 0o700 });
const config: ServerConfig = { host: "127.0.0.1", port: 0, token: crypto.randomUUID(), hostToken: crypto.randomUUID(),
  configPath: path.join(hostStateDir, "server.json"), readOnly: !writing, authorizedRoots: [directory],
  workspaces: [{ id: workspaceId, name: "Synthetic", preset: "starter", workspaceType: "local", path: directory }],
  approval: { mode: "manual", timeoutMs: 1000 }, corsOrigins: [], startedAt: Date.now(),
  tokenSource: "cli", hostTokenSource: "cli", logRequests: false, logFormat: "pretty" };
let calls = 0;
const model = writing ? Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
  if (req.method !== "POST" || new URL(req.url).pathname !== "/v1/chat/completions" || ++calls !== 1 ||
      !(await req.text()).includes("Synthetic isolated input")) return new Response(null, { status: 400 });
  const frame = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: "chatcmpl-fixture", created: 1,
    object: "chat.completion.chunk", model: "synthetic", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  return new Response(frame({ role: "assistant", content: "Synthetic isolated answer" }, null) + frame({}, "stop") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } });
} }) : null;
try {
  const server = await startServer(config, { verifiedWorkspace: { action, workspaceId, hostStateDir, bin, ...(model ? { localModelPort: model.port } : {}) } });
  try {
    const { token } = await new TokenService(config).create(writing ? "collaborator" : "viewer");
    const confirmed = path.join(root, "confirmed-id");
    let sessionId;
    if (writing) {
      const created = await fetch(`http://127.0.0.1:${server.port}/workspace/${workspaceId}/sessions`, { proxy: "", redirect: "error",
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ title: "Single input" }), signal: AbortSignal.timeout(12000) });
      assert.equal(created.status, 201);
      sessionId = (await created.json()).item.id;
      assert.match(sessionId, /^ses_[A-Za-z0-9_-]+$/);
      await writeFile(confirmed, sessionId, { flag: "wx", mode: 0o600 });
    } else sessionId = await readFile(confirmed, "utf8");
    const file = path.join(hostStateDir, writing ? "verified-input-handoff.json" : "verified-handoff.json");
    await writeFile(file + ".new", JSON.stringify({ port: server.port, [writing ? "collaboratorToken" : "viewerToken"]: token, workspaceId, sessionId }), { flag: "wx", mode: 0o600 });
    await rename(file + ".new", file);
    for await (const _ of process.stdin) {}
    if (writing) assert.equal(calls, 1, "Expected exactly one model request");
  } finally { await server.stop(); }
} finally { model?.stop(true); }
