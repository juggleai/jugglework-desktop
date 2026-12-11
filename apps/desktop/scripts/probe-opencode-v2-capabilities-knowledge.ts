// Run on macOS arm64 with Bun --no-env-file --config=/dev/null --no-install
// and pass the absolute path to the existing pinned v2.5.0 executable.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const version = "2.5.0";
// SHA-256 of the executable in the pinned official darwin-arm64 archive.
const sha256 = "52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815";
const pluginID = "jugglework.capabilities-knowledge.v2.5.0";
const pluginSource = fileURLToPath(new URL(
  `../../server/src/opencode-plugins/v${version}/jugglework-capabilities-knowledge.js`, import.meta.url,
));
const host = "127.0.0.1";
const prompt = (turn: number) => `Synthetic product question: where are authorized folders reviewed? (${turn})`;
const reply = "Synthetic text-only reply.";
const heading = "## JuggleWork product guidance";
const modes = ["loaded", "missing", "broken"] as const;
type Mode = typeof modes[number];

const input = process.argv[2];
assert.ok(process.argv.length === 3 && input && isAbsolute(input), "Pass the local pinned executable by absolute path");
assert.ok(process.platform === "darwin" && process.arch === "arm64", "Requires macOS arm64 Seatbelt; no fallback");
const tmpBase = await realpath(tmpdir());
assert.ok(tmpBase === "/private/tmp" || tmpBase.startsWith("/private/var/folders/"), "Expected a macOS temporary tree");
const root = await mkdtemp(join(tmpBase, "jw-v2-capabilities-knowledge-"));
const executable = join(root, "opencode");
try {
  await copyFile(await realpath(input), executable);
  const hash = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(executable).stream()) hash.update(chunk);
  assert.equal(hash.digest("hex"), sha256, "Unexpected v2.5.0 executable SHA-256");
  for (const mode of modes) await run(mode);
} finally {
  await rm(root, { recursive: true, force: true });
}

async function run(mode: Mode) {
  const dir = join(root, mode), workspace = join(dir, "workspace"), home = join(dir, "home"), tmp = join(dir, "tmp");
  const plugin = join(dir, "plugin"), config = join(dir, "opencode.json");
  for (const path of [workspace, home, tmp, plugin]) await mkdir(path, { recursive: true });
  if (mode === "loaded") {
    await copyFile(pluginSource, join(plugin, "index.js"));
  } else if (mode === "broken") {
    await writeFile(join(plugin, "index.js"), `export default { id: ${JSON.stringify(pluginID)},
      async setup() { throw new Error("SYNTHETIC_CAPABILITIES_SETUP_FAILURE"); } };`);
  }

  const counts: number[] = [], providerErrors: string[] = [];
  const provider = Bun.serve({ hostname: host, port: 0, maxRequestBodySize: 1024 * 1024, async fetch(request) {
    try {
      assert.equal(request.method, "POST");
      assert.equal(new URL(request.url).pathname, "/v1/chat/completions");
      const body = await request.json() as {
        model: string; stream: boolean;
        messages: { role: string; content: unknown; tool_calls?: unknown[] }[]; tools?: unknown[];
      };
      assert.equal(body.model, "synthetic");
      assert.equal(body.stream, true);
      const latestUser = body.messages.findLast((message) => message.role === "user");
      assert.ok(latestUser && JSON.stringify(latestUser.content).includes(prompt(counts.length + 1)), "Unexpected model turn");
      assert.ok(body.messages.every((message) => message.role !== "tool" && !message.tool_calls?.length));
      assert.deepEqual(body.tools ?? [], [], "No tools may be offered in any mode");
      const content = (role: string) => JSON.stringify(body.messages.filter((message) => message.role === role));
      const system = content("system");
      assert.ok(system.length > 2, "Missing baseline system prompt");
      const count = system.split(heading).length - 1;
      assert.equal(count, mode === "loaded" ? 1 : 0, "Guidance must appear exactly once, and only with a working hook");
      assert.ok(!content("user").includes(heading));
      if (mode === "loaded") {
        assert.ok(system.includes("Settings > Permissions"));
        assert.ok(system.includes("does not establish that this session is attached to the JuggleWork main window"));
        assert.ok(system.includes("Only use tools actually offered and authorized"));
      }
      for (const legacyClaim of ["You are running inside JuggleWork", "jugglework_execute", "jugglework_docs_read", "jugglework_docs_search"]) {
        assert.ok(!system.includes(legacyClaim), `Unexpected legacy claim: ${legacyClaim}`);
      }
      counts.push(count);
      const frame = (delta: object, finish_reason: string | null = null) => `data: ${JSON.stringify({
        id: "chatcmpl-capabilities-probe", model: body.model, created: 1, object: "chat.completion.chunk",
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`;
      return new Response(frame({ role: "assistant", content: reply }) + frame({}, "stop") + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } });
    } catch (error) {
      providerErrors.push(String(error));
      return new Response(null, { status: 400 });
    }
  } });

  const password = randomUUID();
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  let child: ReturnType<typeof launch> | undefined;
  let stdout = "", stderr = "";
  function launch() {
    const quote = JSON.stringify;
    const sandbox = `(version 1) (allow default)
      (deny file-read* (regex #"^/")) (deny file-write*)
      (allow file-read* (literal "/") (literal ${quote(executable)}) (subpath ${quote(dir)})
        (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share/icu")
        (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
      (allow file-write* (subpath ${quote(dir)}) (literal "/dev/null"))
      (deny process-exec) (allow process-exec (literal ${quote(executable)}))
      (deny network*) (allow network-bind network-inbound (local ip "localhost:*"))
      (allow network-outbound (remote ip "localhost:${provider.port}"))`;
    return Bun.spawn(["/usr/bin/sandbox-exec", "-p", sandbox, executable,
      "--print-logs", "serve", "--hostname", host, "--port", "0"], {
      cwd: workspace, stdin: "ignore", stdout: "pipe", stderr: "pipe",
      env: {
        PATH: "/usr/bin:/bin", HOME: home, OPENCODE_TEST_HOME: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp,
        XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"),
        XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"), XDG_RUNTIME_DIR: join(home, "run"),
        OPENCODE_DB: join(dir, "candidate.db"), OPENCODE_CONFIG: config, OPENCODE_PASSWORD: password,
        OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_AUTOUPDATE: "1",
        OPENCODE_DISABLE_EXTERNAL_SKILLS: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DISABLE_FILEWATCHER: "1",
        GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CEILING_DIRECTORIES: dir,
      },
    });
  }

  try {
    await writeFile(config, JSON.stringify({ model: "fixture/synthetic", enabled_providers: ["fixture"],
      plugins: mode === "missing" ? [] : [plugin], permission: { "*": "deny" },
      update: "disable", share: "disabled", snapshots: false, automations: false, lsp: false, formatter: false,
      agent: { title: { disable: true } }, provider: { fixture: { npm: "@opencode/ai/providers/openai-compatible",
        options: { baseURL: `${provider.url.origin}/v1`, apiKey: "synthetic-only" },
        models: { synthetic: { name: "Synthetic", tool_call: true, limit: { context: 64000, output: 1024 } } },
      } },
    }));
    const proc = child = launch();
    const drain = async (stream: ReadableStream<Uint8Array>, append: (text: string) => void) => {
      for await (const text of stream.pipeThrough(new TextDecoderStream())) append(text);
    };
    void drain(proc.stdout, (text) => { stdout = (stdout + text).slice(-4096); });
    void drain(proc.stderr, (text) => { stderr = (stderr + text).slice(-8192); });
    const deadline = performance.now() + 10_000;
    let url: string | undefined;
    while (!(url = stdout.match(/^server listening on (http:\/\/127\.0\.0\.1:[1-9]\d*)\s*$/m)?.[1])) {
      assert.ok(proc.exitCode === null && proc.signalCode === null && performance.now() < deadline, "No engine listener");
      await Bun.sleep(25);
    }
    async function call(path: string, status: number, method = "GET", body?: object, authenticated = true) {
      const response = await fetch(`${url}${path}`, {
        method, redirect: "error", proxy: "", signal: AbortSignal.timeout(10_000),
        headers: { ...(authenticated ? { authorization } : {}), ...(body ? { "content-type": "application/json" } : {}) },
        body: body && JSON.stringify(body),
      });
      assert.equal(response.status, status, `${method} ${path}: HTTP ${response.status}`);
      if (status === 200) return response.json();
      await response.body?.cancel();
    }
    await call("/api/info", 401, "GET", undefined, false);
    const identity = await call("/api/info", 200);
    assert.equal(identity.version, version);
    assert.equal(identity.pid, proc.pid);
    const expected = { loaded: "active", missing: "absent", broken: "failed" }[mode];
    const catalogDeadline = performance.now() + 5000;
    let state: string;
    do {
      const { data, location } = await call("/api/plugin", 200);
      assert.equal(location.directory, workspace);
      const entries = data.filter((entry: { id?: string; state: { ref?: string } }) =>
        entry.id === pluginID || entry.state.ref === plugin);
      assert.ok(entries.length <= 1, "Duplicate plugin catalog entries");
      state = entries[0]?.state.status ?? "absent";
      if (state === expected) break;
      assert.ok(performance.now() < catalogDeadline, `Expected ${expected}, observed ${state}; matching entries: ${JSON.stringify(entries)}`);
      await Bun.sleep(25);
    } while (true);
    assert.deepEqual(counts, [], "Catalog readiness is not proof of a model turn");

    const { data: { id } } = await call("/api/session", 200, "POST", { title: "Isolated product guidance probe" });
    assert.match(id, /^ses_[a-zA-Z0-9_-]+$/);
    const session = `/api/session/${id}`;
    const turns = mode === "loaded" ? 2 : 1;
    for (let i = 1; i <= turns; i++) {
      const message = `msg_${randomUUID().replaceAll("-", "").repeat(2)}`;
      const { data: accepted } = await call(`${session}/prompt`, 200, "POST", { id: message, text: prompt(i), delivery: "steer" });
      assert.equal(accepted.id, message);
      await call(`/api/experimental/session/${id}/wait`, 204, "POST");
      const { data: history } = await call(`${session}/message?order=asc`, 200) as { data: {
        id: string; type: string; content?: { type: string; text?: string }[];
      }[] };
      assert.ok(history.some((entry) => entry.type === "user" && entry.id === message));
      const parts = history.flatMap((entry) => entry.content ?? []);
      assert.equal(parts.filter((part) => part.type === "text" && part.text === reply).length, i);
      assert.equal(parts.filter((part) => part.type === "tool").length, 0);
      assert.deepEqual((await call("/api/permission/request", 200)).data, []);
      assert.deepEqual(providerErrors, []);
      assert.deepEqual(counts, Array(i).fill(mode === "loaded" ? 1 : 0));
    }
    console.log(JSON.stringify({ mode, version, sha256, catalog: state, systemGuidanceCopiesPerTurn: counts,
      toolsOffered: 0, transcriptToolCalls: 0, pendingPermissions: 0 }));
  } catch (error) {
    const redact = (text: string) => text.replaceAll(password, "[redacted]").replaceAll(authorization, "[redacted]");
    throw new Error(redact(`${mode}: ${error instanceof Error ? error.stack : error}\n${providerErrors.join("\n")}\n${stderr}`));
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await child?.exited;
    provider.stop(true);
  }
}
