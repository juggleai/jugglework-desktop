// Usage: bun run apps/desktop/scripts/probe-opencode-v2-plugin.ts /absolute/path/to/opencode
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Subprocess } from "bun";
import { createOpencodeV2SessionTransport } from "../../server/src/opencode-v2-session.ts";

const version = "2.5.0";
// SHA-256 of the opencode member in the pinned official darwin-arm64 ZIP
// (ZIP SHA-256: 992307bd3be830513e7b4825865e2b73b26f246231aec5fe13f21f09297744e8).
const binarySHA256 = "52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815";
const tool = "jugglework_probe_marker";
const denial = "JUGGLEWORK_PROBE_HOOK_DENIED";
const success = "JUGGLEWORK_PROBE_MARKER_RAN";
const host = "127.0.0.1";
type Mode = "deny" | "allow";
type ToolPart = {
  type: "tool"; name: string; id: string;
  state: { status: string; input?: unknown; content?: unknown; error?: { message?: string } };
};

function syntheticProvider() {
  const calls: Mode[] = [];
  const errors: string[] = [];
  const prompt = (mode: Mode) => `Run the isolated marker probe: ${mode}`;
  const server = Bun.serve({ hostname: host, port: 0, async fetch(req) {
    try {
      assert.equal(req.method, "POST");
      assert.equal(new URL(req.url).pathname, "/v1/chat/completions");
      const body = await req.json() as {
        model: string; stream: boolean;
        messages: { role: string; content: unknown; tool_call_id?: string }[];
        tools?: { function: { name: string } }[];
      };
      assert.equal(body.model, "synthetic");
      const mode = (["deny", "allow"] as const).find((m) => body.messages.some(
        ({ role, content }) => role === "user" && JSON.stringify(content).includes(prompt(m)),
      ));
      // Handle auxiliary requests (e.g. title generation) with text only.
      const offer = body.tools?.some(({ function: fn }) => fn.name === tool);
      const callID = `call_jugglework_${mode}`;
      const followup = body.messages.some((msg) => msg.role === "tool" && msg.tool_call_id === callID);
      const base = { id: "chatcmpl-marker-probe", created: 1, model: "synthetic" };
      if (!offer) {
        assert.ok(!mode || !body.tools?.length, "Marker missing from offered tools");
        if (!body.stream) return Response.json({ ...base, object: "chat.completion", choices: [
          { index: 0, message: { role: "assistant", content: "Marker probe" }, finish_reason: "stop" },
        ] });
      }
      assert.equal(body.stream, true);
      const chunk = (delta: object, finish_reason: string | null = null) => `data: ${JSON.stringify({
        ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`;
      const frames = [chunk({ role: "assistant" })];
      if (offer && mode && !followup) {
        assert.ok(!calls.includes(mode), `Unexpected repeated tool request: ${mode}`);
        calls.push(mode);
        if (mode === "deny") frames.push(chunk({ content: "This action requires your confirmation before I proceed." }));
        frames.push(chunk({ tool_calls: [{ index: 0, id: callID, type: "function", function: {
          name: tool, arguments: JSON.stringify({ mode }),
        } }] }), chunk({}, "tool_calls"));
      } else {
        frames.push(chunk({ content: "Marker probe finished" }), chunk({}, "stop"));
      }
      return new Response(frames.join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    } catch (error) {
      errors.push(String(error));
      return Response.json({ error: String(error) }, { status: 400 });
    }
  } });
  return { server, calls, errors, prompt };
}

const bin = process.argv[2];
assert.ok(bin && isAbsolute(bin), "Pass an absolute path to the pinned opencode binary");
assert.ok(process.platform === "darwin" && process.arch === "arm64", "Requires macOS arm64 and sandbox-exec");
const source = await realpath(bin);
const parent = await realpath(tmpdir());
const root = await mkdtemp(join(parent, "jugglework-opencode-v2-plugin-"));
let provider: ReturnType<typeof syntheticProvider> | undefined;
let child: Subprocess<"ignore", "pipe", "pipe"> | undefined;
let stderr = "", stdout = "", stage = "isolating candidate";
try {
  const cwd = join(root, "workspace"), home = join(root, "home"), evidence = join(root, "evidence");
  const plugin = join(root, "plugin"), tmp = join(root, "tmp"), executable = join(root, "opencode");
  for (const dir of [cwd, home, evidence, plugin, tmp]) await mkdir(dir);
  await copyFile(source, executable, constants.COPYFILE_EXCL);
  const digest = Bun.CryptoHasher.hash("sha256", await Bun.file(executable).arrayBuffer(), "hex");
  assert.equal(digest, binarySHA256, "Candidate does not match the pinned official v2.5.0 binary");
  await copyFile(fileURLToPath(new URL("./probe-opencode-v2-plugin.fixture.js", import.meta.url)), join(plugin, "index.js"));

  const local = provider = syntheticProvider();
  const config = {
    $schema: "https://opencode.ai/config.json",
    model: "fixture/synthetic", enabled_providers: ["fixture"],
    update: "disable", share: "disabled", snapshots: false, automations: false, lsp: false, formatter: false,
    plugins: [plugin],
    // Both cases have identical permissions; only the hook rejects the deny case.
    permission: { "*": "deny", [tool]: "allow" },
    agent: { title: { disable: true } },
    provider: { fixture: {
      npm: "@opencode/ai/providers/openai-compatible",
      options: { baseURL: `${local.server.url.origin}/v1`, apiKey: "synthetic-only" },
      models: { synthetic: { name: "Synthetic", tool_call: true, limit: { context: 64000, output: 1024 } } },
    } },
  };
  const configPath = join(root, "opencode.json");
  await writeFile(configPath, JSON.stringify(config));
  const password = randomUUID();
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  // Seatbelt confines the sidecar even if it tries to use OS defaults rather
  // than HOME/XDG. No unsandboxed fallback, outbound access only to the fixture.
  const sandbox = `(version 1)
    (allow default)
    (deny file-write*)
    (allow file-write* (subpath ${JSON.stringify(root)}))
    (deny file-read* (subpath ${JSON.stringify(homedir())}))
    (allow file-read* (subpath ${JSON.stringify(root)}))
    (deny network*)
    (allow network-bind (local ip "localhost:*"))
    (allow network-inbound (local ip "localhost:*"))
    (allow network-outbound (remote ip "localhost:${local.server.port}"))`;
  stage = "starting sandboxed engine";
  const engine = child = Bun.spawn([
    "/usr/bin/sandbox-exec", "-p", sandbox, executable,
    "--print-logs", "serve", "--hostname", host, "--port", "0",
  ], { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp,
    XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"),
    XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"),
    OPENCODE_DB: join(root, "candidate.db"), OPENCODE_PASSWORD: password, OPENCODE_CONFIG: configPath,
    OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
    PROBE_EVIDENCE_DIR: evidence,
  } });
  async function drain(stream: ReadableStream<Uint8Array>, append: (text: string) => void) {
    for await (const text of stream.pipeThrough(new TextDecoderStream())) append(text);
  }
  void drain(engine.stdout, (text) => { stdout = (stdout + text).slice(-8192); });
  void drain(engine.stderr, (text) => { stderr = (stderr + text).slice(-10000); });
  const deadline = Date.now() + 15000;
  let url: string | undefined;
  while (!(url = stdout.match(/^server listening on (http:\/\/127\.0\.0\.1:[1-9]\d*)\s*$/m)?.[1])) {
    assert.equal(engine.exitCode, null, "Candidate exited before readiness");
    assert.ok(Date.now() < deadline, "Timed out waiting for the loopback listener");
    await Bun.sleep(25);
  }
  const call = async (path: string, method = "GET", authenticated = true) => fetch(`${url}${path}`, {
    method, redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { accept: "application/json", ...(authenticated ? { authorization } : {}) },
  });
  stage = "authenticating pinned engine";
  const anonymous = await call("/api/info", "GET", false);
  await anonymous.body?.cancel();
  assert.equal(anonymous.status, 401);
  const info = await call("/api/info");
  assert.equal(info.status, 200);
  const identity = await info.json();
  assert.equal(identity.version, version);
  assert.equal(identity.pid, engine.pid);
  const transport = createOpencodeV2SessionTransport({ url, username: "opencode", password });
  const readLines = async (file: string) => (await readFile(join(evidence, file), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  const absent = (file: string) => assert.rejects(access(join(evidence, file)), { code: "ENOENT" });
  await absent("marker.json");
  await absent("execute.jsonl");
  const observed = [];
  const hooks = [];
  for (const mode of ["deny", "allow"] as const) {
    stage = `running ${mode} model tool call`;
    const session = await transport.create(`Isolated marker probe (${mode})`);
    const id = `msg_${randomUUID().replaceAll("-", "").repeat(2)}`;
    await transport.prompt(session.id, { id, text: local.prompt(mode), delivery: "steer" });
    const wait = await call(`/api/experimental/session/${session.id}/wait`, "POST");
    assert.equal(wait.status, 204, `Unexpected wait response: ${wait.status}`);
    const response = await call(`/api/session/${session.id}/message?order=asc`);
    assert.equal(response.status, 200);
    const history = await response.json() as { data: { id: string; content: ToolPart[] }[] };
    assert.ok(history.data.some((message) => message.id === id), "Prompt missing from transcript");
    assert.deepEqual(local.errors, [], "Loopback provider rejected a request");
    assert.deepEqual(local.calls, mode === "deny" ? ["deny"] : ["deny", "allow"]);
    assert.equal(await readFile(join(evidence, "registered"), "utf8"), "ready");
    const parts = history.data.flatMap((message) => message.content ?? []).filter((part) => part.type === "tool");
    assert.equal(parts.length, 1, `Expected one model tool call; transcript: ${JSON.stringify(history.data).slice(-4000)}`);
    const [part] = parts;
    const callID = `call_jugglework_${mode}`;
    assert.equal(part.id, callID);
    assert.equal(part.name, tool);
    assert.deepEqual(part.state.input, { mode });
    hooks.push({ sessionID: session.id, id: callID, input: { mode }, codemode: false });
    assert.deepEqual(await readLines("before.jsonl"), hooks, "Hook must see each direct tool call exactly once");
    if (mode === "deny") {
      assert.equal(part.state.status, "error");
      assert.equal(part.state.error?.message, denial);
      await absent("execute.jsonl");
      await absent("marker.json");
      observed.push({ mode, status: part.state.status, error: denial, executions: 0, marker: false });
    } else {
      assert.equal(part.state.status, "completed");
      assert.deepEqual(part.state.content, [{ type: "text", text: success }]);
      const expected = { sessionID: session.id, id: callID, mode };
      assert.deepEqual(await readLines("execute.jsonl"), [expected]);
      assert.deepEqual(JSON.parse(await readFile(join(evidence, "marker.json"), "utf8")), expected);
      observed.push({ mode, status: part.state.status, output: success, executions: 1, marker: true });
    }
  }
  console.log(JSON.stringify({ version, binarySHA256, hook: "execute.before", tool, observed }, null, 2));
} catch (error) {
  console.error(`Plugin probe failed while ${stage}.`, { providerErrors: provider?.errors, stdout, stderr });
  throw error;
} finally {
  try {
    if (child) {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      if (!(await Promise.race([child.exited.then(() => true), Bun.sleep(1000).then(() => false)]))) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }
  } finally {
    provider?.server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}
