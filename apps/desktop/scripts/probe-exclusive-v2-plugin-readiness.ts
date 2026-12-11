// macOS arm64; run from the repository root with the local pinned executable:
// env -i HOME=/var/empty PATH=/opt/homebrew/bin:/usr/bin:/bin bun --no-env-file --config=/dev/null --no-install apps/desktop/scripts/probe-exclusive-v2-plugin-readiness.ts /absolute/opencode
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Subprocess } from "bun";
import { createExclusiveV2Prepare } from "../../server/src/native-actions/exclusive-v2-prepare.ts";
import { NativeActionProposals } from "../../server/src/native-actions/proposals.ts";

const host = "127.0.0.1", version = "2.5.0";
const sha256 = "52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815";
const tool = "jugglework_prepare_im", pluginId = "jugglework.exclusive-readiness-probe";
const modes = ["ready", "missing", "broken", "unattested"] as const;
const binary = process.argv[2];
assert.ok(process.argv.length === 3 && binary && isAbsolute(binary), "Pass the local pinned executable by absolute path");
assert.ok(process.platform === "darwin" && process.arch === "arm64", "Requires macOS arm64 Seatbelt; no fallback");
const root = await mkdtemp(join(await realpath(tmpdir()), "jw-exclusive-readiness-"));
const executable = join(root, "opencode");
try {
  await copyFile(binary, executable);
  assert.equal(Bun.CryptoHasher.hash("sha256", await Bun.file(executable).arrayBuffer(), "hex"), sha256);
  for (const mode of modes) await run(mode);
} finally {
  await rm(root, { recursive: true, force: true });
}

async function run(mode: typeof modes[number]) {
  const dir = join(root, mode), directory = join(dir, "workspace"), home = join(dir, "home"), tmp = join(dir, "tmp");
  const plugin = join(dir, "plugin"), setup = join(dir, "setup");
  for (const path of [directory, home, tmp, plugin]) await mkdir(path, { recursive: true });
  if (mode !== "missing") await copyFile(fileURLToPath(new URL("./probe-exclusive-v2-plugin-readiness.fixture.js", import.meta.url)), join(plugin, "index.js"));

  const workspaceId = `isolated-${mode}`, proposals = new NativeActionProposals();
  const scope = { baseUrl: "https://probe.invalid", userId: "synthetic-user", organizationId: "synthetic-org" };
  const args = { to: "group:abc:fixture", text: "Synthetic message" }, preview = { label: "Synthetic IM" };
  const ordinary = "Prepare this synthetic IM for review.", callID = "call_synthetic_proposal";
  let registrations = 0, prepares = 0, modelCalls = 0, toolCalls = 0, preparedSession: string | undefined;
  let ordinaryAdmitted = false, allowModel = false;
  const errors: string[] = [];
  const gate = createExclusiveV2Prepare({ workspaceId, requiredPlugin: { pluginId, tools: [tool], timeoutMs: 20_000 }, async requestPrepare(request) {
    prepares++;
    assert.deepEqual(request, { op: "im.prepare", scope, params: args });
    return { preview, execution: { synthetic: true } };
  } }, proposals, directory);
  const prepare = async (body: unknown, token: string | null) => {
    gate.authorize(workspaceId, token);
    return gate.prepare("im", body);
  };
  const server = Bun.serve({ hostname: host, port: 0, maxRequestBodySize: 1024 * 1024, async fetch(req) {
    try {
      assert.equal(req.method, "POST");
      const path = new URL(req.url).pathname;
      const token = req.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1] ?? null;
      if (path === "/registration") {
        const accepted = gate.host.registration.accept(token, await req.json());
        if (accepted) registrations++;
        return new Response(null, { status: accepted ? 204 : 409 });
      }
      if (path === "/prepare") {
        const body = await req.json();
        const result = await prepare(body, token);
        preparedSession = body.context.sessionID;
        return Response.json(result);
      }
      assert.equal(path, "/v1/chat/completions");
      assert.ok(allowModel && mode === "ready" && registrations === 1, "Model reached before qualified admission");
      modelCalls++;
      const { model, stream, messages, tools } = await req.json();
      assert.equal(model, "synthetic");
      assert.equal(stream, true);
      assert.ok(messages.some((m: { role: string; content: unknown }) => m.role === "user" && JSON.stringify(m.content).includes(ordinary)));
      assert.deepEqual(tools.map((t: { function: { name: string } }) => t.function.name), [tool]);
      const result = messages.some((m: { role: string; tool_call_id?: string }) => m.role === "tool" && m.tool_call_id === callID);
      const frame = (delta: object, finish_reason: string | null = null) => `data: ${JSON.stringify({ id: "chatcmpl-readiness",
        model, created: 1, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      let body = frame({ role: "assistant" });
      if (!result) {
        assert.equal(++toolCalls, 1);
        body += frame({ content: "Please review." }) + frame({ tool_calls: [{ index: 0, id: callID, type: "function",
          function: { name: tool, arguments: JSON.stringify(args) } }] }) + frame({}, "tool_calls");
      } else body += frame({ content: "Finished." }) + frame({}, "stop");
      return new Response(body + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      return new Response(null, { status: 400 });
    }
  } });

  let child: Subprocess<"ignore", "pipe", "pipe"> | undefined;
  let stdout = "", stderr = "", catalogState: string | undefined, stage = "launch";
  const password = randomUUID(), authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  try {
    const config = join(dir, "opencode.json");
    await writeFile(config, JSON.stringify({ model: "fixture/synthetic", enabled_providers: ["fixture"],
      plugins: mode === "missing" ? [] : [plugin],
      permission: { "*": "deny", ...(mode === "ready" ? { [tool]: "allow" } : {}) },
      update: "disable", share: "disabled", snapshots: false, automations: false, lsp: false, formatter: false,
      agent: { title: { disable: true } }, provider: { fixture: { npm: "@opencode/ai/providers/openai-compatible",
        options: { baseURL: `${server.url.origin}/v1`, apiKey: "synthetic-only" },
        models: { synthetic: { name: "Synthetic", tool_call: true, limit: { context: 64000, output: 1024 } } },
      } },
    }));
    // Explicit filesystem allowlist; child can reach only the fixture listener.
    const quote = JSON.stringify;
    const profile = `(version 1) (allow default)
      (deny file-read* (regex #"^/")) (deny file-write*)
      (allow file-read* (literal "/") (literal ${quote(executable)}) (subpath ${quote(dir)})
        (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share/icu")
        (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
      (allow file-write* (subpath ${quote(dir)}) (literal "/dev/null"))
      (deny process-exec) (allow process-exec (literal ${quote(executable)}))
      (deny network*) (allow network-bind network-inbound (local ip "localhost:*"))
      (allow network-outbound (remote ip "localhost:${server.port}"))`;
    const proc = child = Bun.spawn(["/usr/bin/sandbox-exec", "-p", profile, executable, "--print-logs", "serve", "--hostname", host, "--port", "0"], {
      cwd: directory, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: {
        PATH: "/usr/bin:/bin", HOME: home, OPENCODE_TEST_HOME: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp,
        XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"),
        XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"),
        OPENCODE_DB: join(dir, "candidate.db"), OPENCODE_CONFIG: config, OPENCODE_PASSWORD: password,
        OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_AUTOUPDATE: "1",
        OPENCODE_DISABLE_EXTERNAL_SKILLS: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DISABLE_FILEWATCHER: "1",
        GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CEILING_DIRECTORIES: dir,
        PROBE_MODE: mode, PROBE_SETUP: setup, PROBE_ORIGIN: server.url.origin,
        PROBE_REGISTRATION: gate.host.registration.credential, PROBE_PREPARE: gate.host.capability,
      },
    });
    const drain = async (stream: ReadableStream<Uint8Array>, append: (text: string) => void) => {
      for await (const text of stream.pipeThrough(new TextDecoderStream())) append(text);
    };
    void drain(proc.stdout, text => { stdout = (stdout + text).slice(-4096); });
    void drain(proc.stderr, text => { stderr = (stderr + text).slice(-4096); });
    const isAlive = () => proc.exitCode === null && proc.signalCode === null;
    const deadline = performance.now() + 8_000;
    let url: string | undefined;
    while (!(url = stdout.match(/^server listening on (http:\/\/127\.0\.0\.1:[1-9]\d*)\s*$/m)?.[1])) {
      assert.ok(isAlive() && performance.now() < deadline, "Candidate did not announce its listener");
      await Bun.sleep(25);
    }
    const call = (path: string, method = "GET", auth = authorization) => fetch(url + path, {
      method, redirect: "error", headers: { authorization: auth }, signal: AbortSignal.timeout(8000),
    });
    const engine = { url, pid: proc.pid, username: "opencode", password, isAlive };
    stage = "authenticate candidate and trigger setup";
    const anonymous = await call("/api/info", "GET", "");
    assert.equal(anonymous.status, 401);
    await anonymous.body?.cancel();
    const info = await call("/api/info");
    assert.equal(info.status, 200);
    const identity = await info.json();
    assert.equal(identity.pid, proc.pid); assert.equal(identity.version, version);
    await assert.rejects(prepare({}, gate.host.capability), { code: "native_action_plugin_not_ready" });
    // Trigger lazy setup through an authenticated read; no prompt or tool is
    // used to satisfy readiness. HTTP 200 and the catalog body are not proof.
    const catalogDeadline = performance.now() + 5000;
    do {
      const catalog = await call("/api/plugin");
      assert.equal(catalog.status, 200);
      const { data, location } = await catalog.json();
      assert.equal(location.directory, directory);
      catalogState = data.find((entry: { id?: string; state: { ref?: string } }) =>
        entry.id === pluginId || entry.state.ref === plugin)?.state.status;
      if (catalogState || mode === "missing") break;
      await Bun.sleep(25);
    } while (isAlive() && performance.now() < catalogDeadline);
    assert.equal(catalogState, mode === "missing" ? undefined : mode === "broken" ? "failed" : "active");
    assert.equal(modelCalls, 0);

    stage = "bind private exclusive proposal turn";
    if (mode === "ready") {
      assert.equal(registrations, 1);
      assert.equal(await readFile(setup, "utf8"), "entered");
      const turn = await gate.host.bind(engine, scope);
      allowModel = true;
      await turn.submit(ordinary);
      ordinaryAdmitted = true;
      assert.equal((await call(`/api/experimental/session/${turn.sessionId}/wait`, "POST")).status, 204);
      turn.close();
      assert.equal(preparedSession, turn.sessionId);
      assert.deepEqual(proposals.listForSession(workspaceId, turn.sessionId).map(p => [p.state, p.turnId, p.preview]),
        [["pending", turn.userMessageId, preview]]);
      assert.equal(modelCalls, 2); assert.equal(toolCalls, 1); assert.equal(prepares, 1);
    } else {
      assert.equal(registrations, 0);
      if (mode === "missing") await assert.rejects(readFile(setup), { code: "ENOENT" });
      else assert.equal(await readFile(setup, "utf8"), "entered");
      await assert.rejects(gate.host.bind(engine, scope), { code: "native_action_plugin_not_ready" });
      await assert.rejects(prepare({}, gate.host.capability), { code: "native_action_plugin_not_ready" });
      const sessions = await call("/api/session");
      assert.equal(sessions.status, 200);
      assert.deepEqual((await sessions.json()).data, []);
      assert.equal(modelCalls, 0); assert.equal(prepares, 0);
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ mode, version, sha256, info: 200, catalog: catalogState ?? "absent", registrations, ordinaryAdmitted, modelCalls, toolCalls, prepares,
      pendingProposals: prepares, writes: 0 }));
  } catch (error) {
    const redact = (text: string) => [password, authorization, gate.host.registration.credential, gate.host.capability]
      .reduce((safe, secret) => safe.replaceAll(secret, "[redacted]"), text);
    throw new Error(`${mode}/${stage}: ${redact(`${String(error)}\n${stderr}`)}`);
  } finally {
    gate.host.close();
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await child?.exited;
    server.stop(true);
  }
}
