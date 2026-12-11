// Acceptance worker only. Never imported by Electron or Server production entries.
import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import { mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ServerConfig } from "../../server/src/types.js";

const root = process.cwd();
const [bin, action] = process.argv.slice(2);
assert.ok(bin && (action === "provision" || action === "reopen"));
assert.ok(root.startsWith("/private/var/folders/") && path.basename(root).startsWith("jw-iso-read-"));
assert.equal(root, await realpath(root));
assert.equal(process.env.JW_ISOLATED_READ_ROOT, root);
assert.equal(process.env.HOME, path.join(root, "home"));
const { startServer } = await import("../../server/src/server.js");
const { TokenService } = await import("../../server/src/tokens.js");
const hostStateDir = path.join(root, "host-state"), workspaceId = "verified-fixture";
if (action === "provision") await mkdir(hostStateDir, { mode: 0o700 });
const directory = path.join(hostStateDir, "opencode-v2-managed/runtime/workspace");
const config: ServerConfig = { host: "127.0.0.1", port: 0, token: crypto.randomUUID(), hostToken: crypto.randomUUID(),
  configPath: path.join(hostStateDir, "server.json"), readOnly: action === "reopen", authorizedRoots: [directory],
  workspaces: [{ id: workspaceId, name: "Synthetic", preset: "starter", workspaceType: "local", path: directory }],
  approval: { mode: "manual", timeoutMs: 1000 }, corsOrigins: [], startedAt: Date.now(),
  tokenSource: "cli", hostTokenSource: "cli", logRequests: false, logFormat: "pretty" };
const server = await startServer(config, { verifiedWorkspace: { action, workspaceId, hostStateDir, bin } });
const confirmed = path.join(root, "confirmed-id");
if (action === "provision") {
  let id: string;
  try {
    const receipt = await fetch(`http://127.0.0.1:${server.port}/workspace/${workspaceId}/sessions`, { method: "POST",
      headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" }, proxy: "", redirect: "error",
      body: JSON.stringify({ title: "Title alone is not history" }), signal: AbortSignal.timeout(10000) });
    assert.equal(receipt.status, 201);
    id = (await receipt.json()).item.id;
    assert.match(id, /^ses_[A-Za-z0-9_-]+$/);
  } finally { await server.stop(); }
  // Explicit offline fixture: the pinned engine cannot dial even a local model.
  // Only add transcript rows; never fabricate root receipts or host anchors.
  const db = new Database(path.join(hostStateDir, "opencode-v2-managed/runtime/db/candidate.db"), { readwrite: true, create: false });
  try { db.transaction(() => {
    const insert = db.query("INSERT INTO session_message(id,session_id,type,seq,time_created,time_updated,data) VALUES (?,?,?,?,?,?,?)");
    const user = { id: "msg_verifieduser", type: "user", time: { created: 1000 }, text: "Synthetic isolated input" };
    const assistant = { id: "msg_verifiedassistant", type: "assistant", time: { created: 1001, completed: 1002 },
      agent: "build", model: { providerID: "fixture", id: "synthetic" }, finish: "stop", content: [{ type: "text", text: "Synthetic isolated answer" }] };
    insert.run(user.id, id, user.type, 100, 1000, 1000, JSON.stringify(user));
    insert.run(assistant.id, id, assistant.type, 101, 1001, 1002, JSON.stringify(assistant));
  })(); } finally { db.close(); }
  await writeFile(confirmed, id, { flag: "wx", mode: 0o600 });
} else {
  try {
    const { token: viewerToken } = await new TokenService(config).create("viewer");
    const sessionId = await readFile(confirmed, "utf8");
    const check = await fetch(`http://127.0.0.1:${server.port}/workspace/${workspaceId}/sessions/${sessionId}/snapshot?limit=100`, {
      proxy: "", redirect: "error", headers: { authorization: `Bearer ${viewerToken}` }, signal: AbortSignal.timeout(12000) });
    assert.equal(check.status, 200, "Real Server could not project stopped-engine history fixture");
    const { item } = await check.json();
    assert.equal(item.session.id, sessionId);
    assert.deepEqual(item.messages.map((m: any) => [m.info.id, m.parts.map((p: any) => p.text)]), [
      ["msg_verifieduser", ["Synthetic isolated input"]], ["msg_verifiedassistant", ["Synthetic isolated answer"]],
    ]);
    const file = path.join(hostStateDir, "verified-handoff.json");
    await writeFile(file + ".new", JSON.stringify({ port: server.port, viewerToken, workspaceId, sessionId }), { mode: 0o600, flag: "wx" });
    await rename(file + ".new", file);
    for await (const _ of process.stdin) {} // Parent closes pipe on success or failure.
  } finally { await server.stop(); }
}
