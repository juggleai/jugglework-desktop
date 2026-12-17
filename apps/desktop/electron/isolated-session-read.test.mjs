import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { readIsolatedSessionHandoff, singlePrompt } from "./isolated-session-read.mjs";

test("lost prompt acknowledgement cannot be replayed by duplicate clicks or another window", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "jw-input-"));
  const observed = [];
  const server = createServer(async (req) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    observed.push([req.method, req.url, req.headers.authorization, JSON.parse(Buffer.concat(chunks).toString("utf8"))]);
    req.socket.destroy(); // applied but no receipt
  });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const target = { configPath: path.join(root, "server.json"), port: address.port,
      workspaceId: "fixture", sessionId: "ses_one", collaboratorToken: "synthetic" };
    const signal = AbortSignal.timeout(5000), send = singlePrompt(target, signal);
    await Promise.all([assert.rejects(send("first")), assert.rejects(send("second"))]);
    await assert.rejects(singlePrompt(target, signal)("replay"));
    const requestId = readFileSync(path.join(root, "verified-input.claim"), "utf8");
    assert.match(requestId, /^[a-f0-9-]{36}$/);
    assert.deepEqual(observed, [["POST", "/workspace/fixture/sessions/ses_one/prompt", "Bearer synthetic", { requestId, text: "first" }]]);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test("verified handoff derives only the managed slot; neither launch contract adopts the other layout", { skip: process.platform !== "darwin" || process.arch !== "arm64" }, () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jw-verified-handoff-")));
  const slot = path.join(root, "opencode-v2-managed"), workspace = path.join(slot, "runtime/workspace");
  const file = path.join(root, "verified-handoff.json"), ordinary = path.join(root, "handoff.json");
  const input = { port: 43210, viewerToken: "synthetic", workspaceId: "verified", sessionId: "ses_fixture" };
  try {
    writeFileSync(file, JSON.stringify(input), { mode: 0o600 });
    mkdirSync(path.join(root, "workspace"), { mode: 0o700 });
    assert.throws(() => readIsolatedSessionHandoff(file));
    mkdirSync(workspace, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(workspace, "synthetic"), "fixture");
    assert.equal(readIsolatedSessionHandoff(file).workspace, workspace);
    renameSync(file, ordinary);
    assert.throws(() => readIsolatedSessionHandoff(ordinary, path.join(root, "workspace")));
    renameSync(ordinary, file);
    chmodSync(path.join(slot, "runtime"), 0o755);
    assert.throws(() => readIsolatedSessionHandoff(file));
    chmodSync(path.join(slot, "runtime"), 0o700);
    renameSync(slot, slot + "-other");
    symlinkSync(slot + "-other", slot);
    assert.throws(() => readIsolatedSessionHandoff(file));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("isolated handoff only accepts a private, empty local workspace", { skip: process.platform === "win32" }, () => {
  const root = mkdtempSync(path.join(tmpdir(), "jw-session-handoff-"));
  const file = path.join(root, "handoff.json"), workspace = path.join(root, "workspace");
  const input = { port: 43210, viewerToken: "synthetic", workspaceId: "candidate", sessionId: null };
  const write = (value) => writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  try {
    mkdirSync(workspace, { mode: 0o700 });
    write(input);
    assert.equal(readIsolatedSessionHandoff(file).workspaceId, "candidate");
    assert.throws(() => readIsolatedSessionHandoff(file, root));
    chmodSync(file, 0o644);
    assert.throws(() => readIsolatedSessionHandoff(file));
    chmodSync(file, 0o600);
    for (const value of [{ ...input, workspaceId: "rem_remote" }, { ...input, sessionId: ".." }, { ...input, port: 0 },
      { ...input, baseUrl: "https://invalid.test" }, { ...input, workspacePath: "/ordinary" }]) {
      write(value);
      assert.throws(() => readIsolatedSessionHandoff(file));
    }
    write(input);
    const content = path.join(workspace, ".opencode");
    mkdirSync(content);
    assert.throws(() => readIsolatedSessionHandoff(file));
    rmSync(content, { recursive: true });
    renameSync(workspace, workspace + "-real");
    symlinkSync(workspace + "-real", workspace);
    assert.throws(() => readIsolatedSessionHandoff(file));
    rmSync(workspace);
    renameSync(workspace + "-real", workspace);
    renameSync(file, file + "-real");
    symlinkSync(file + "-real", file);
    assert.throws(() => readIsolatedSessionHandoff(file));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
