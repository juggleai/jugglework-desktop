// From the repository root: bun run apps/desktop/scripts/probe-opencode-v2-native-proposal.ts /absolute/path/to/opencode
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Subprocess } from "bun";
import { createOpencodeV2HistoryTransport } from "../../server/src/opencode-v2-history.ts";
import { createOpencodeV2SessionTransport } from "../../server/src/opencode-v2-session.ts";
import { createOpencodeV2ProposalTools } from "../../server/src/native-actions/opencode-v2-proposals.ts";
import { NativeActionsService } from "../../server/src/native-actions/service.ts";
import { NativeActionTurns } from "../../server/src/native-actions/turns.ts";
import { createExclusiveV2ProposalTurn } from "../../server/src/native-actions/opencode-v2-turn.ts";

const host = "127.0.0.1", version = "2.5.0";
const sha256 = "52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815";
const name = "jugglework_prepare_im", callID = "call_probe_prepare_im";
const prompt = "Prepare a synthetic IM for review in this isolated session.";
const notice = "Please review the IM before it is sent.";
const args = { to: "group:abc:probe", text: "Synthetic probe message" };

function modelSimulator() {
  let offered = 0, followups = 0;
  const errors: string[] = [];
  const server = Bun.serve({ hostname: host, port: 0, async fetch(req) {
    try {
      assert.equal(new URL(req.url).pathname, "/v1/chat/completions");
      assert.equal(req.method, "POST");
      const body = await req.json() as {
        model: string; stream: boolean; tools?: { function: { name: string } }[];
        messages: { role: string; content: unknown; tool_call_id?: string }[];
      };
      assert.equal(body.model, "synthetic");
      const base = { id: "chatcmpl-probe", created: 1, model: "synthetic" };
      const isTurn = body.tools?.some((t) => t.function.name === name);
      if (!isTurn && !body.stream) return Response.json({ ...base, object: "chat.completion", choices: [
        { index: 0, message: { role: "assistant", content: "Proposal probe" }, finish_reason: "stop" },
      ] });
      assert.equal(body.stream, true);
      const chunk = (delta: object, finish_reason: string | null = null) => `data: ${JSON.stringify({
        ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`;
      const frames = [chunk({ role: "assistant" })];
      const result = body.messages.find((m) => m.role === "tool" && m.tool_call_id === callID);
      if (isTurn && !result) {
        assert.equal(++offered, 1, "Unexpected repeated tool request");
        assert.ok(body.messages.some((m) => m.role === "user" && JSON.stringify(m.content).includes(prompt)));
        // Text and function call in a single SSE completion, not two prompts.
        frames.push(chunk({ content: notice }), chunk({ tool_calls: [{ index: 0, id: callID, type: "function",
          function: { name, arguments: JSON.stringify(args) } }] }), chunk({}, "tool_calls"));
      } else {
        if (result) followups++;
        frames.push(chunk({ content: "Probe finished." }), chunk({}, "stop"));
      }
      return new Response(frames.join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    } catch (err) {
      errors.push(String(err));
      return new Response("Invalid fixture request", { status: 400 });
    }
  } });
  return { server, verify() { assert.deepEqual(errors, []); assert.equal(offered, 1); assert.equal(followups, 1); } };
}

type ImTool = ReturnType<typeof createOpencodeV2ProposalTools>[number];
type Context = Parameters<ImTool["execute"]>[1];
function prepareRpc(im: ImTool) {
  const token = randomUUID();
  const calls: Context[] = [];
  let content: string | undefined, failure: unknown;
  const path = "/probe/prepare-im";
  const server = Bun.serve({ hostname: host, port: 0, maxRequestBodySize: 8192, async fetch(req, srv) {
    if (req.url !== `${srv.url.origin}${path}` || req.method !== "POST") return new Response(null, { status: 404 });
    if (req.headers.get("authorization") !== `Bearer ${token}`) return new Response(null, { status: 401 });
    if (req.headers.get("content-type") !== "application/json") return new Response(null, { status: 415 });
    try {
      const body = await req.json();
      assert.deepEqual(Object.keys(body).sort(), ["context", "input"]);
      assert.deepEqual(Object.keys(body.context).sort(), ["id", "messageID", "sessionID"]);
      assert.deepEqual(body.input, args);
      assert.equal(calls.length, 0, "Only one prepare is permitted");
      calls.push(body.context);
      const result = await im.execute(body.input, body.context);
      content = result.content;
      return Response.json(result);
    } catch (err) {
      failure = err;
      return new Response(null, { status: 409 });
    }
  } });
  return { server, token, url: `${server.url.origin}${path}`, calls, result() {
    if (failure) throw failure;
    assert.ok(content, "No successful prepare RPC");
    return content;
  } };
}

const bin = process.argv[2];
assert.ok(bin && isAbsolute(bin), "Pass an absolute path to the pinned opencode binary");
assert.ok(process.platform === "darwin" && process.arch === "arm64", "Requires macOS arm64 Seatbelt");
const root = await mkdtemp(join(await realpath(tmpdir()), "jugglework-v2-native-proposal-"));
let provider: ReturnType<typeof modelSimulator> | undefined, rpc: ReturnType<typeof prepareRpc> | undefined;
let child: Subprocess<"ignore", "pipe", "pipe"> | undefined;
let closeTurn: (() => void) | undefined;
let stage = "isolating candidate", stdout = "", stderr = "";
try {
  const executable = join(root, "opencode"), config = join(root, "opencode.json");
  const cwd = join(root, "workspace"), home = join(root, "home"), plugin = join(root, "plugin"), tmp = join(root, "tmp");
  for (const dir of [cwd, home, plugin, tmp]) await mkdir(dir);
  await copyFile(bin, executable, constants.COPYFILE_EXCL);
  assert.equal(Bun.CryptoHasher.hash("sha256", await Bun.file(executable).arrayBuffer(), "hex"), sha256);
  await copyFile(fileURLToPath(new URL("./probe-opencode-v2-native-proposal.fixture.js", import.meta.url)), join(plugin, "index.js"));

  const workspaceId = `ws_${randomUUID()}`, turns = new NativeActionTurns();
  const scope = { baseUrl: "https://probe.invalid", userId: "probe-user", organizationId: "probe-org" };
  const execution = { hostOnly: randomUUID(), payload: args }, preview = { label: "Synthetic IM", ...args };
  const prepares: unknown[] = [], writes: unknown[] = [];
  const service = new NativeActionsService(turns, async (request) => {
    prepares.push(request);
    assert.deepEqual(request, { op: "im.prepare", scope, params: args });
    return { preview, execution };
  });
  type Resolve = Parameters<typeof createOpencodeV2ProposalTools>[0]["resolveOwner"];
  let resolve: Resolve | undefined;
  const im = createOpencodeV2ProposalTools({ workspaceId, service, resolveOwner: (call) => {
    assert.ok(resolve, "No exclusive turn");
    return resolve(call);
  } }).find((tool) => tool.name === name)!;
  const local = provider = modelSimulator(), bridge = rpc = prepareRpc(im);
  await writeFile(config, JSON.stringify({
    model: "fixture/synthetic", enabled_providers: ["fixture"], plugins: [plugin],
    update: "disable", share: "disabled", snapshots: false, automations: false, lsp: false, formatter: false,
    permission: { "*": "deny", [name]: "allow" }, agent: { title: { disable: true } },
    provider: { fixture: { npm: "@opencode/ai/providers/openai-compatible",
      options: { baseURL: `${local.server.url.origin}/v1`, apiKey: "synthetic-only" },
      models: { synthetic: { name: "Synthetic", tool_call: true, limit: { context: 64000, output: 1024 } } },
    } },
  }));
  const password = randomUUID(), authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  const sandbox = `(version 1) (allow default)
    (deny file-write*) (allow file-write* (subpath ${JSON.stringify(root)}))
    (deny file-read* (subpath ${JSON.stringify(homedir())})) (allow file-read* (subpath ${JSON.stringify(root)}))
    (deny network*) (allow network-bind (local ip "localhost:*")) (allow network-inbound (local ip "localhost:*"))
    (allow network-outbound (remote ip "localhost:${local.server.port}") (remote ip "localhost:${bridge.server.port}"))`;
  stage = "starting sandboxed engine";
  const engine = child = Bun.spawn(["/usr/bin/sandbox-exec", "-p", sandbox, executable,
    "--print-logs", "serve", "--hostname", host, "--port", "0"], { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp,
    XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"),
    XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"),
    OPENCODE_DB: join(root, "candidate.db"), OPENCODE_PASSWORD: password, OPENCODE_CONFIG: config,
    OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
    PROBE_IM_DEFINITION: JSON.stringify({ name, description: im.description, input: im.input, options: im.options }),
    PROBE_PREPARE_URL: bridge.url, PROBE_PREPARE_TOKEN: bridge.token,
  } });
  async function drain(s: ReadableStream<Uint8Array>, append: (text: string) => void) {
    const decoder = new TextDecoder();
    for await (const bytes of s) append(decoder.decode(bytes, { stream: true }));
    append(decoder.decode());
  }
  void drain(engine.stdout, (text) => { stdout = (stdout + text).slice(-8192); });
  void drain(engine.stderr, (text) => { stderr = (stderr + text).slice(-8192); });
  let url: string | undefined;
  const deadline = Date.now() + 15000;
  while (!(url = stdout.match(/^server listening on (http:\/\/127\.0\.0\.1:[1-9]\d*)\s*$/m)?.[1])) {
    assert.equal(engine.exitCode, null, "Candidate exited before readiness");
    assert.ok(Date.now() < deadline, "Timed out waiting for the loopback listener");
    await Bun.sleep(25);
  }
  const call = (path: string, method = "GET", auth = true) => fetch(`${url}${path}`, {
    method, redirect: "error", signal: AbortSignal.timeout(20000), headers: auth ? { authorization } : {},
  });
  const anonymous = await call("/api/info", "GET", false);
  assert.equal(anonymous.status, 401);
  await anonymous.body?.cancel();
  const info = await (await call("/api/info")).json();
  assert.equal(info.version, version); assert.equal(info.pid, engine.pid);
  const credentials = { url, username: "opencode", password };
  const sessions = createOpencodeV2SessionTransport(credentials), history = createOpencodeV2HistoryTransport(credentials);
  stage = "opening fresh exclusive session";
  const turn = await createExclusiveV2ProposalTurn({ workspaceId, sessions, lookupMessage: history.lookupMessage });
  const { sessionId, userMessageId } = turn;
  closeTurn = turn.close;
  assert.deepEqual((await history.list(sessionId, { type: "user" })).data, []);
  assert.deepEqual(await sessions.inbox(sessionId), []);
  turns.register(workspaceId, sessionId, userMessageId, scope);
  // This host owns the only submission path and fixes S/U before admission.
  // Initialize the real owner resolver once, for that binding only. Failure
  // to load it rejects the RPC; there is no transcript heuristic or stub.
  resolve = turn.resolveOwner;
  stage = "running single prompt and real prepare call";
  await turn.submit(prompt);
  assert.equal((await call(`/api/experimental/session/${encodeURIComponent(sessionId)}/wait`, "POST")).status, 204);
  closeTurn?.(); closeTurn = undefined; resolve = undefined;
  local.verify();
  const page = await history.list(sessionId, { order: "asc", limit: 200 });
  // v2.5.0 may return a continuation cursor even on a short last page.
  if (page.cursor.next) assert.deepEqual((await history.list(sessionId, { cursor: page.cursor.next })).data, []);
  assert.deepEqual(page.data.filter((m) => m.type === "user").map((m) => [m.id, m.text]), [[userMessageId, prompt]]);
  const toolMessages = page.data.filter((m) => m.type === "assistant" && Array.isArray(m.content) && m.content.some((p) => p.type === "tool"));
  assert.equal(toolMessages.length, 1);
  const assistant = toolMessages[0]!;
  assert.ok(Array.isArray(assistant.content));
  assert.ok(assistant.content.some((p) => p.type === "text" && p.text === notice), "Missing confirmation text in tool-call message");
  const parts = assistant.content.filter((p) => p.type === "tool");
  assert.equal(parts.length, 1);
  const [part] = parts;
  assert.equal(part.name, name); assert.equal(part.id, callID);
  assert.deepEqual(part.state.input, args);
  assert.deepEqual(bridge.calls, [{ sessionID: sessionId, messageID: assistant.id, id: callID }]);
  stage = "checking host prepare result";
  const receipt = bridge.result();
  assert.equal(part.state.status, "completed");
  assert.deepEqual(part.state.content, [{ type: "text", text: receipt }]);

  stage = "verifying pending proposal and host-only single claim";
  assert.equal(prepares.length, 1);
  const items = service.list(workspaceId, sessionId).items;
  assert.equal(items.length, 1);
  const pending = items[0]!;
  assert.equal(pending.action, "im.send"); assert.equal(pending.turnId, userMessageId); assert.equal(pending.state, "pending");
  assert.deepEqual(pending.preview, preview);
  const { note, ...publicReceipt } = JSON.parse(receipt);
  assert.equal(typeof note, "string"); assert.deepEqual(publicReceipt, pending);
  assert.ok(!JSON.stringify(page.data).includes(execution.hostOnly));
  assert.equal(writes.length, 0);
  // Simulate a confirmation click; this in-memory sink is the only writer.
  const confirm = () => {
    const claimed = service.claim(workspaceId, sessionId, pending.id);
    assert.deepEqual(claimed.scope, scope);
    writes.push(claimed.execution);
  };
  confirm();
  assert.throws(confirm, { code: "native_action_proposal_used" });
  assert.deepEqual(writes, [execution]);
  console.log(JSON.stringify({ version, sha256, sessionId, userMessageId, assistantMessageId: assistant.id, callID,
    tool: name, proposalId: pending.id, stateBeforeClaim: pending.state, prepares: prepares.length,
    writesBeforeClaim: 0, testSinkWrites: writes.length, duplicateClaim: "rejected" }, null, 2));
} catch (error) {
  console.error(`Proposal probe failed while ${stage}.`, { prepareCalls: rpc?.calls, ...(rpc?.calls.length ? {} : { stderr }) });
  throw error;
} finally {
  try {
    closeTurn?.();
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      if (!(await Promise.race([child.exited.then(() => true), Bun.sleep(1000).then(() => false)]))) {
        child.kill("SIGKILL"); await child.exited;
      }
    }
  } finally {
    rpc?.server.stop(true); provider?.server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}
