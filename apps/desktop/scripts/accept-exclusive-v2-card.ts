// Run with Bun on macOS arm64, passing the pinned v2.5.0 executable as argv[2].
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createOpencodeV2HistoryTransport } from "../../server/src/opencode-v2-history.js";
import { groupRef, prepareIm } from "../../app/src/react-app/domains/native-actions/native-writes";
import { runNativeProposalCard } from "./native-proposal-card-harness";

const binary = process.argv[2];
assert.ok(binary && isAbsolute(binary) && process.platform === "darwin" && process.arch === "arm64");
const mode = process.argv[3] ?? "confirm";
assert.ok(["confirm", "changed-organization", "missing-plugin", "broken-plugin", "unattested-plugin"].includes(mode));
const negative = mode.endsWith("-plugin");
const root = await mkdtemp(join(await realpath(tmpdir()), "jw-prepare-http-"));
const workspace = join(root, "ws"), plugin = join(root, "plugin"), executable = join(root, "candidate-bin");
const token = randomUUID(), hostToken = randomUUID(), password = randomUUID();
const name = "jugglework_prepare_im", callId = "call_prepare", pluginId = "jugglework.exclusive-readiness-probe";
const scope = { baseUrl: "https://probe.invalid", userId: "probe", organizationId: "org" };
const group = { id: "fixture-group", name: "Synthetic review group", groupType: "normal" };
const args = { to: groupRef(scope, group.id), text: "Synthetic message" };
// Standalone test process: keep server state, file discovery and desktop bridges
// away from any user account. No live IM adapter is bundled in the test renderer.
for (const key of Object.keys(process.env)) if (/^(JUGGLEWORK_|OPENCODE_)/.test(key)) delete process.env[key];
Object.assign(process.env, { HOME: root, XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"),
  XDG_STATE_HOME: join(root, "state"), XDG_CACHE_HOME: join(root, "cache"), JUGGLEWORK_RUNTIME_DB: join(root,"runtime.sqlite") });
const { startServer } = await import("../../server/src/server.js");
let product: Awaited<ReturnType<typeof startServer>> | undefined, model: ReturnType<typeof Bun.serve> | undefined;
let child: ReturnType<typeof Bun.spawn> | undefined, prepares = 0, followups = 0;
let modelRequests = 0, streamedRequests = 0, registrations = 0, allowModel = false;
try {
  await Promise.all([mkdir(workspace), mkdir(plugin), copyFile(binary, executable)]);
  if (mode !== "missing-plugin") await copyFile(fileURLToPath(new URL("./probe-exclusive-v2-plugin-readiness.fixture.js", import.meta.url)), join(plugin, "index.js"));
  assert.equal(Bun.CryptoHasher.hash("sha256", await Bun.file(executable).arrayBuffer(), "hex"), "52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815");
  product = await startServer({ host: "127.0.0.1", port: 0, token, hostToken, configPath: join(root, "server.json"),
    workspaces: [{ id: "probe", name: "probe", workspaceType: "local", path: workspace, preset: "starter" }], authorizedRoots: [workspace],
    readOnly: true, approval: { mode: "manual", timeoutMs: 1000 }, corsOrigins: [], tokenSource: "cli", hostTokenSource: "cli",
    startedAt: Date.now(), logFormat: "pretty", logRequests: false }, { fileAssistantRoot: join(root, "files"),
    exclusiveV2Prepare: { workspaceId: "probe", requiredPlugin: { pluginId, tools: [name], timeoutMs: 25_000 }, async requestPrepare(request) {
      assert.deepEqual(request, { op: "im.prepare", scope, params: args }); prepares++;
      return prepareIm(args, { scope, groups: [group], selfUserId: scope.userId, members: [] });
    } } });
  const binding = product.exclusiveV2Prepare!, base = `http://127.0.0.1:${product.port}/workspace/probe/native-actions`;
  // Fixture-only callback on the same isolated listener as the synthetic model.
  // The product server has no HTTP endpoint for setup evidence or binding.
  model = Bun.serve({ hostname: "127.0.0.1", port: 0, maxRequestBodySize: 1024 * 1024, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (request.method !== "POST") return new Response(null, { status: 405 });
    if (path === "/registration") {
      const credential = request.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1] ?? null;
      const accepted = binding.registration.accept(credential, await request.json());
      if (accepted) registrations++;
      return new Response(null, { status: accepted ? 204 : 409 });
    }
    if (path !== "/v1/chat/completions") return new Response(null, { status: 404 });
    modelRequests++;
    assert.ok(allowModel && registrations === 1, "Model reached before qualified admission");
    const body = await request.json();
    const completion = { id: "chatcmpl-fixture", model: "synthetic", created: 1 };
    if (!body.stream) return Response.json({ ...completion, object: "chat.completion", choices: [
      { index: 0, message: { role: "assistant", content: "Probe" }, finish_reason: "stop" } ] });
    const frame = (delta: object, finish_reason: string | null = null) => `data: ${JSON.stringify({ ...completion,
      object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    const result = body.messages.some((m: { role: string; tool_call_id?: string }) => m.role === "tool" && m.tool_call_id === callId);
    streamedRequests++;
    assert.deepEqual(body.tools?.map((t: { function: { name: string } }) => t.function.name), [name]);
    if (result) followups++;
    const frames = !result
      ? frame({ content: "Please review." }) + frame({ tool_calls: [{ index: 0, id: callId, type: "function", function: { name, arguments: JSON.stringify(args) } }] }) + frame({}, "tool_calls")
      : frame({ content: "Finished." }) + frame({}, "stop");
    return new Response(frame({ role: "assistant" }) + frames + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  } });
  const cfg = join(root, "opencode.json");
  await writeFile(cfg, JSON.stringify({ model: "fixture/synthetic", enabled_providers: ["fixture"], plugins: mode === "missing-plugin" ? [] : [plugin],
    update: "disable", share: "disabled", snapshots: false, automations: false, lsp: false, formatter: false,
    permission: { "*": "deny", ...(!negative ? { [name]: "allow" } : {}) }, agent: { title: { disable: true } }, provider: { fixture: {
      npm: "@opencode/ai/providers/openai-compatible", options: { baseURL: `${model.url.origin}/v1`, apiKey: "probe" },
      models: { synthetic: { name: "Synthetic", tool_call: true, limit: { context: 64000, output: 1024 } } } } } }));
  const sandbox = `(version 1)(allow default)(deny file-write*)(deny file-read* (regex #"^/"))
    (allow file-write* (subpath ${JSON.stringify(root)}) (literal "/dev/null"))
    (allow file-read* (literal "/") (subpath ${JSON.stringify(root)})
      (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share/icu")
      (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
    (deny process-exec)(allow process-exec (literal ${JSON.stringify(executable)}))
    (deny network*)(allow network-bind (local ip "localhost:*"))(allow network-inbound (local ip "localhost:*"))
    (allow network-outbound (remote ip "localhost:${product.port}")(remote ip "localhost:${model.port}"))`;
  const proc = child = Bun.spawn(["/usr/bin/sandbox-exec", "-p", sandbox, executable, "--print-logs", "serve", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: workspace, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { PATH: "/usr/bin:/bin", HOME: root, TMPDIR: root, TMP: root, TEMP: root,
      XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_CONFIG_HOME: join(root, "config"), XDG_STATE_HOME: join(root, "state"),
      OPENCODE_DB: join(root, "candidate.db"), OPENCODE_PASSWORD: password, OPENCODE_CONFIG: cfg, OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_TEST_HOME: root,
      OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
      OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DISABLE_FILEWATCHER: "1",
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CEILING_DIRECTORIES: root,
      PROBE_ORIGIN: model.url.origin, PROBE_SETUP: join(root, "setup"),
      PROBE_MODE: mode === "broken-plugin" ? "broken" : mode === "unattested-plugin" ? "unattested" : "ready",
      PROBE_REGISTRATION: binding.registration.credential, PROBE_PREPARE: binding.capability,
      PROBE_CLIENT_TOKEN: token, PROBE_PRODUCT_PREPARE_URL: `${base}/v2/prepare/im` } });
  let stdout = "", stderr = "";
  void (async () => { for await (const bytes of proc.stdout) stdout = (stdout + new TextDecoder().decode(bytes)).slice(-8192); })();
  void (async () => { for await (const bytes of proc.stderr) stderr = (stderr + new TextDecoder().decode(bytes)).slice(-2048); })();
  let url: string | undefined;
  const deadline = Date.now() + 8000;
  while (!(url = stdout.match(/^server listening on (http:\/\/127\.0\.0\.1:\d+)\s*$/m)?.[1])) {
    if (Date.now() >= deadline || proc.exitCode !== null || proc.signalCode !== null) {
      const safe = [token, password, Buffer.from(`opencode:${password}`).toString("base64"), binding.capability, binding.registration.credential]
        .reduce((text, secret) => text.replaceAll(secret, "[redacted]"), stderr);
      throw new Error("Candidate did not start: " + safe);
    }
    await Bun.sleep(25);
  }
  const credentials = { url, username: "opencode", password };
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  const call = (path: string, method = "GET", authenticated = true) => fetch(`${url}${path}`, {
    method, redirect: "error", signal: AbortSignal.timeout(8000), headers: authenticated ? { authorization } : {},
  });
  const anonymous = await call("/api/info", "GET", false);
  assert.equal(anonymous.status, 401); await anonymous.body?.cancel();
  const info = await call("/api/info");
  assert.equal(info.status, 200);
  const identity = await info.json();
  assert.equal(identity.pid, proc.pid); assert.equal(identity.version, "2.5.0");
  const engine = { ...credentials, pid: proc.pid, isAlive: () => proc.exitCode === null && proc.signalCode === null };
  // The authenticated catalog read triggers lazy plugin setup; the catalog
  // alone is never accepted in lieu of the private registration callback.
  let catalogState: string | undefined;
  const setupDeadline = performance.now() + 5000;
  do {
    const catalog = await call("/api/plugin");
    assert.equal(catalog.status, 200);
    const { data, location } = await catalog.json();
    assert.equal(location.directory, workspace);
    catalogState = data.find((entry: { id?: string; state: { ref?: string } }) =>
      entry.id === pluginId || entry.state.ref === plugin)?.state.status;
    if (catalogState || mode === "missing-plugin") break;
    await Bun.sleep(25);
  } while (engine.isAlive() && performance.now() < setupDeadline);
  assert.equal(catalogState, mode === "missing-plugin" ? undefined : mode === "broken-plugin" ? "failed" : "active");
  assert.equal(modelRequests, 0);
  if (negative) {
    assert.equal(registrations, 0);
    await assert.rejects(binding.bind(engine, scope), { code: "native_action_plugin_not_ready" });
    const sessions = await call("/api/session");
    assert.equal(sessions.status, 200); assert.deepEqual((await sessions.json()).data, []);
    const denied = await fetch(`${base}/v2/prepare/im`, { method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { authorization: `Bearer ${token}`, "x-jugglework-prepare-capability": binding.capability, "content-type": "application/json" },
      body: JSON.stringify({}) });
    assert.equal(denied.status, 409); assert.equal((await denied.json()).code, "native_action_plugin_not_ready");
    assert.equal(modelRequests, 0); assert.equal(prepares, 0);
    console.log(JSON.stringify({ mode, engine: "2.5.0", catalog: catalogState ?? "absent", registrations, sessions: 0, modelRequests, prepares }));
  } else {
    assert.equal(registrations, 1);
    const turn = await binding.bind(engine, scope);
    assert.equal(modelRequests, 0);
    allowModel = true;
    await turn.submit("Prepare the synthetic IM for review.");
    const wait = await fetch(`${url}/api/experimental/session/${turn.sessionId}/wait`, { method: "POST", signal: AbortSignal.timeout(20000),
      redirect: "error", headers: { authorization } });
    assert.equal(wait.status, 204); turn.close();
    const history = await createOpencodeV2HistoryTransport(credentials).list(turn.sessionId, { order: "asc" });
    const parts = history.data.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(p => p.type === "tool");
    assert.equal(streamedRequests, 2);
    assert.equal(prepares, 1); assert.equal(followups, 1);
    assert.equal(parts.length, 1); assert.equal(parts[0].name, name); assert.equal(parts[0].state.status, "completed");
    const receipt = JSON.parse(parts[0].state.content[0].text); assert.equal(receipt.turnId, turn.userMessageId); assert.equal(receipt.state, "pending");
    assert.ok(!Object.hasOwn(receipt, "execution"));
    const evidence = await runNativeProposalCard({ baseUrl: `http://127.0.0.1:${product.port}`, token, hostToken,
      workspaceId: "probe", sessionId: turn.sessionId, proposal: receipt, frozenScope: scope,
      changedOrganizationId: mode === "changed-organization" ? "other-org" : undefined });
    console.log(JSON.stringify({ mode, engine: "2.5.0", tool: name, registrations, streamedRequests, prepares, ...evidence }));
  }
} finally {
  product?.exclusiveV2Prepare?.close();
  if (child) { child.kill("SIGKILL"); await child.exited; }
  model?.stop(true); await product?.stop(); await rm(root, { recursive: true, force: true });
}
