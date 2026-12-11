// macOS acceptance: actual product entry and built UI, actual Server and pinned
// v2 engine. Only the model stream is synthetic. No installed app or profile.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { acceptanceEnv, redact, sandboxProfile } from "./production-main-acceptance.mjs";
import { reapProcessGroup } from "./real-engine-acceptance-helpers.mjs";
import type { ServerConfig } from "../../server/src/types.js";

const [binArg, distArg, mode] = process.argv.slice(2);
const input = mode === "--verified-input";
const verified = mode === "--verified-restart" || input;
assert.ok(process.platform === "darwin" && process.arch === "arm64" && binArg && distArg && process.argv.length === (verified ? 5 : 4),
  "Usage: bun accept-isolated-session-read.ts /absolute/v2.5.0/opencode /absolute/electron-vite-dist [--verified-restart|--verified-input]");
assert.ok(path.isAbsolute(binArg) && path.isAbsolute(distArg));
const binary = await realpath(binArg), dist = await realpath(distArg);
assert.equal(Bun.CryptoHasher.hash("sha256", await Bun.file(binary).arrayBuffer(), "hex"), "52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815");
const desktop = path.resolve(import.meta.dir, "..");
const require = createRequire(import.meta.url);
const pkg = path.dirname(require.resolve("electron/package.json"));
const executable = (await readFile(path.join(pkg, "path.txt"), "utf8")).trim();
assert.ok(executable && !path.isAbsolute(executable) && !executable.split("/").includes(".."));
const electron = await realpath(path.join(pkg, "dist", executable));
const q = JSON.stringify;

if (!process.env.JW_ISOLATED_READ_ROOT) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "jw-iso-read-")));
  try {
    for (const name of ["home", "tmp", "config", "data", "cache", "state"]) await mkdir(path.join(root, name));
    await writeFile(path.join(root, "denied-read"), "synthetic canary");
    const bunfig = path.join(root, "bunfig.toml");
    await writeFile(bunfig, "# Disposable acceptance configuration\n");
    const stageMain = path.join(root, "stage/desktop/electron");
    await mkdir(stageMain, { recursive: true });
    for (const name of ["main.mjs", "main-legacy.mjs", "isolated-session-read.mjs", "isolated-session-read-preload.cjs", "isolated-session-input-preload.cjs"])
      await cp(path.join(desktop, "electron", name), path.join(stageMain, name));
    await writeFile(path.join(stageMain, "../package.json"), JSON.stringify({ main: require("../package.json").main }));
    const stageDist = path.join(root, "stage/app/dist");
    await cp(dist, stageDist, { recursive: true });
    const legacyChunks = (await readdir(path.join(stageDist, "assets"))).filter(name => /^index\.react-.*\.js$/.test(name));
    assert.ok(legacyChunks.length, "Expected the ordinary renderer in the same production build");
    const legacyFiles = [path.join(stageMain, "main-legacy.mjs"), path.join(stageDist, "index.html"),
      ...legacyChunks.map(name => path.join(stageDist, "assets", name))];
    const profile = sandboxProfile(root, await realpath(homedir())) + `\n(deny file-read-data ${legacyFiles.map(file => `(literal ${q(file)})`).join(" ")})`;
    const env = { ...acceptanceEnv(root, 0), NODE_EXTRA_CA_CERTS: "", PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, JW_ISOLATED_READ_ROOT: root, JW_ISOLATED_READ_ELECTRON: electron,
      JUGGLEWORK_LOCAL_AUTOMATION_ENABLED: "0" };
    const preflight = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/usr/bin/perl", "-MSocket", "-MErrno=EPERM,EACCES", "-e", `
      open(my $f, '<', $ARGV[0]) and die 'canary readable'; die "$!" unless $! == EPERM || $! == EACCES;
      alarm 3; socket(my $s, PF_INET, SOCK_STREAM, IPPROTO_TCP) or die "$!";
      connect($s, sockaddr_in(443, inet_aton('203.0.113.1'))) and die 'external egress allowed';
      die "$!" unless $! == EPERM || $! == EACCES;`, path.join(root, "denied-read")], { env, cwd: root, timeout: 6000 });
    assert.equal(preflight.status, 0, "OS sandbox preflight failed");
    console.info("PASS OS sandbox: non-loopback denied; no access to ordinary profile");
    if (verified) {
      // The verified engine installs its own mandatory Seatbelt profile. Keep
      // Electron under the outer profile separately (macOS forbids nesting).
      const worker = path.join(import.meta.dir, input ? "verified-input-server.fixture.ts" : "verified-restart-server.fixture.ts");
      const args = ["--no-env-file", `--config=${bunfig}`, "--no-install", worker, binary];
      if (!input) await runChild(process.execPath, [...args, "provision"], root, env, 45000, 0);
      for (const phase of input ? ["provision", "reopen"] : ["reopen"]) {
      const writing = phase === "provision";
      const condition = writing ? "verified-input" : input ? "input-restart" : "verified-restart";
      const reopened = spawn(process.execPath, [...args, phase], { cwd: root, env, stdio: ["pipe", "inherit", "inherit"] });
      const closed = new Promise((resolve, reject) => { reopened.once("error", reject); reopened.once("close", resolve); });
      const file = path.join(root, "host-state", writing ? "verified-input-handoff.json" : "verified-handoff.json");
      try {
        for (let i = 0; i < 500 && reopened.exitCode === null && !await Bun.file(file).exists(); i++) await Bun.sleep(50);
        assert.ok(await Bun.file(file).exists(), "Reopened Server did not publish its handoff");
        const windowProfile = profile + `\n(deny file-read* (subpath ${q(path.join(root, "host-state/opencode-v2-managed/host"))}) (subpath ${q(path.join(root, "host-state/opencode-v2-managed/runtime/db"))}))`;
        await runChild("/usr/bin/sandbox-exec", ["-p", windowProfile, electron, "--no-sandbox", "--no-proxy-server", path.join(import.meta.dir, "accept-isolated-session-read-electron.mjs"), condition],
          root, { ...env, [writing ? "JUGGLEWORK_ISOLATED_SESSION_INPUT_HANDOFF" : "JUGGLEWORK_ISOLATED_SESSION_READ_HANDOFF"]: file }, 45000, 0);
        assert.equal(await readFile(path.join(root, "observed"), "utf8"), condition);
        assert.deepEqual((await readdir(path.join(root, "tmp"))).filter(n => n.startsWith("jugglework-session-read-")), []);
      } finally { reopened.stdin.end(); assert.equal(await closed, 0); }
      }
      console.info(input ? "PASS single Electron input and verified read-only restart with identical message IDs and text" : "PASS production Electron: same confirmed session ID and offline synthetic message rows after Server process restart");
    } else {
    const result = await runChild("/usr/bin/sandbox-exec", ["-p", profile, process.execPath, "--no-env-file", `--config=${bunfig}`, "--no-install", import.meta.path, binary, dist],
      root, env, 90000, 0);
    assert.match(result, /PASS real v2 busy → idle after SSE loss/);
    console.info(result.trim());
    }
  } finally { await rm(root, { recursive: true, force: true }); }
} else {
  await accept(process.env.JW_ISOLATED_READ_ROOT, process.env.JW_ISOLATED_READ_ELECTRON!);
}

async function runChild(program: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeout: number, code: number) {
  const child = spawn(program, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let output = "", timedOut = false, residual = false;
  const kill = () => { if (child.pid) return reapProcessGroup(child.pid); return false; };
  const terminate = () => { timedOut = true; kill(); };
  const timer = setTimeout(terminate, timeout);
  process.once("SIGINT", terminate); process.once("SIGTERM", terminate);
  try {
    for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output = (output + chunk).slice(-24000); });
    const status = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", () => { residual = kill(); });
      child.once("close", resolve);
    });
    assert.equal(timedOut, false, redact(output));
    assert.equal(residual, false, "Child left subprocesses");
    assert.equal(status, code, redact(output));
    return redact(output);
  } finally { clearTimeout(timer); process.off("SIGINT", terminate); process.off("SIGTERM", terminate); kill(); }
}

async function accept(root: string, executable: string) {
  assert.equal(root, process.cwd());
  await assert.rejects(readFile(path.join(root, "denied-read")), { code: /^(EPERM|EACCES)$/ });
  const { startServer } = await import("../../server/src/server.js");
  const { TokenService } = await import("../../server/src/tokens.js");
  const workspaceId = "isolated-candidate";
  const fixture = await mkdtemp(path.join(root, "tmp", "candidate-"));
  const workspace = path.join(fixture, "workspace");
  await mkdir(workspace, { mode: 0o700 });
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: crypto.randomUUID(), hostToken: crypto.randomUUID(), configPath: path.join(fixture, "server.json"),
    workspaces: [{ id: workspaceId, path: workspace, workspaceType: "local", name: "Isolated candidate", preset: "starter" }], authorizedRoots: [workspace],
    readOnly: true, approval: { mode: "manual", timeoutMs: 1000 }, corsOrigins: [], startedAt: Date.now(),
    tokenSource: "cli", hostTokenSource: "cli", logRequests: true, logFormat: "pretty",
  };
  const { token: viewerToken } = await new TokenService(config).create("viewer");
  const release = Promise.withResolvers<void>();
  const modelRequests: string[] = [];
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, async fetch(request) {
    const key = `${request.method} ${new URL(request.url).pathname}`;
    modelRequests.push(key);
    if (key !== "POST /v1/chat/completions") return new Response(null, { status: 404 });
    const frame = (delta: object, stop: string | null = null) => `data: ${JSON.stringify({
      id: "chatcmpl-isolated", object: "chat.completion.chunk", created: 1, model: "synthetic",
      choices: [{ index: 0, delta, finish_reason: stop }],
    })}\n\n`;
    const bytes = new TextEncoder();
    return new Response(new ReadableStream({ async start(controller) {
      controller.enqueue(bytes.encode(frame({ role: "assistant", content: "Synthetic " })));
      await release.promise;
      controller.enqueue(bytes.encode(frame({ content: "isolated answer" }) + frame({}, "stop") + "data: [DONE]\n\n"));
      controller.close();
    } }), { headers: { "content-type": "text/event-stream" } });
  } });
  const candidateConfig = { model: "fixture/synthetic", small_model: "fixture/synthetic", enabled_providers: ["fixture"], provider: { fixture: {
    npm: "@opencode/ai/providers/openai-compatible", options: { baseURL: `${model.url.origin}/v1`, apiKey: "synthetic-only" },
    models: { synthetic: { name: "Synthetic model", limit: { context: 64000, output: 1024 } } },
  } } };
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  let engine: { origin: string; authorization: string } | undefined;
  const wire: string[] = [];
  const product: string[] = [];
  const logger = { log(_level: string, _message: string, attrs?: Record<string, unknown>) {
    if (attrs?.method && attrs.path) product.push(`${attrs.method} ${attrs.path}`);
  } };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const authorization = new Headers(init?.headers).get("authorization");
    if (url.pathname === "/api/info" && authorization?.startsWith("Basic ")) engine = { origin: url.origin, authorization };
    if (url.origin === engine?.origin) wire.push(`${init?.method ?? (input instanceof Request ? input.method : "GET")} ${url.pathname}`);
    return realFetch(input, init);
  }) as typeof fetch;
  try {
    server = await startServer(config, { workspaceCandidate: { workspaceId, bin: binary, version: "2.5.0", config: candidateConfig }, fileAssistantRoot: path.join(fixture, "files"), logger });
    config.port = server.port;
    const env = { ...process.env, JUGGLEWORK_ISOLATED_SESSION_READ_HANDOFF: path.join(fixture, "handoff.json") };
    const launch = async (condition: string, sessionId: string | null, code = 0, token = viewerToken) => {
      const handoff = { port: config.port, viewerToken: token, workspaceId, sessionId };
      await writeFile(env.JUGGLEWORK_ISOLATED_SESSION_READ_HANDOFF, JSON.stringify(handoff), { mode: 0o600 });
      await rm(path.join(root, "observed"), { force: true });
      const direct = condition === "owner-rejected";
      // Outer Seatbelt already confines the entire process tree. On macOS
      // Chromium helpers cannot install a second sandbox under Seatbelt.
      const output = await runChild(executable, ["--no-sandbox", "--no-proxy-server", ...(direct
        ? [path.join(root, "stage/desktop")]
        : [path.join(import.meta.dir, "accept-isolated-session-read-electron.mjs"), condition])], root, env, 24000, code);
      if (code) assert.match(output, condition === "owner-rejected" ? /\[isolated-session-read\] Startup failed/ : /\[isolated-session-read\] Renderer unavailable/);
      else assert.equal(await readFile(path.join(root, "observed"), "utf8"), condition);
      assert.deepEqual((await readdir(path.join(root, "tmp"))).filter(name => name.startsWith("jugglework-session-read-")), []);
      console.info(`PASS production Desktop entry: ${condition}`);
    };
    await launch("empty", null);
    assert.deepEqual(wire, [], "Empty view must not start an engine");
    await launch("owner-rejected", null, 1, config.token);

    // Only the trusted test host provisions the synthetic session. No renderer
    // writes. Start read-only (no schedulers), then allow exactly these writes.
    const sessions = `/workspace/${workspaceId}/sessions`;
    const api = (url: string, method: string, payload: object) => realFetch(`http://127.0.0.1:${config.port}${url}`, {
      method, headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(8000),
    });
    config.readOnly = false;
    const created = await api(sessions, "POST", { title: "Isolated session" });
    assert.equal(created.status, 201);
    const { item: { id: sessionId } } = await created.json() as { item: { id: string } };
    assert.ok(engine);
    const feedAbort = new AbortController();
    const feed = await realFetch(`${engine.origin}/api/event`, { headers: { authorization: engine.authorization }, signal: AbortSignal.any([feedAbort.signal, AbortSignal.timeout(10000)]) });
    assert.equal(feed.status, 200);
    const reader = feed.body!.getReader();
    try {
      assert.equal((await api(`${sessions}/${sessionId}/inbox`, "POST", { id: "synthetic-once", text: "Synthetic isolated input", delivery: "steer" })).status, 202);
      const decoder = new TextDecoder();
      let frames = "";
      while (!frames.includes('"type":"session.text.delta"')) {
        const data = await reader.read();
        assert.equal(data.done, false, "Engine disconnected before the synthetic delta");
        frames += decoder.decode(data.value, { stream: true });
      }
    } finally { feedAbort.abort(); await reader.cancel().catch(() => {}); }
    config.readOnly = true;
    const beforeReads = wire.length;
    const beforeProduct = product.length;
    const pending = launch("success", sessionId);
    void pending.catch(() => {});
    try {
      for (let i = 0; i < 240 && !await Bun.file(path.join(root, "busy")).exists(); i++) await Bun.sleep(50);
      assert.equal(await readFile(path.join(root, "busy"), "utf8"), "busy");
    } finally { release.resolve(); await pending; }
    assert.ok(wire.slice(beforeReads).length >= 6);
    assert.ok(wire.slice(beforeReads).every(line => line.startsWith("GET ")));
    assert.deepEqual(modelRequests, ["POST /v1/chat/completions"]);
    const capability = `GET /workspace/${workspaceId}/session-read-capabilities`;
    const snapshot = `GET ${sessions}/${sessionId}/snapshot`;
    const observed = product.slice(beforeProduct);
    assert.deepEqual(observed.slice(0, 2).sort(), ["GET /status", "GET /whoami"]);
    assert.equal(observed[2], capability);
    assert.ok(observed.slice(3).length >= 3 && observed.slice(3).every(line => line === snapshot));

    const stage = path.join(root, "stage"), preload = path.join(stage, "desktop/electron/isolated-session-read-preload.cjs");
    const original = await readFile(preload);
    await writeFile(preload, "throw new Error('Synthetic preload fault');\n");
    await launch("preload-failure", sessionId, 1);
    await writeFile(preload, original);
    const assetDir = path.join(stage, "app/dist/assets");
    const renderer = (await readdir(assetDir)).find(name => /^isolatedSessionRead-.*\.js$/.test(name));
    assert.ok(renderer);
    const rendererPath = path.join(assetDir, renderer);
    const rendererSource = await readFile(rendererPath);
    await rm(rendererPath);
    await launch("renderer-failure", sessionId, 1);
    await writeFile(rendererPath, rendererSource);
    await server.stop();
    server = undefined;
    server = await startServer(config, { fileAssistantRoot: path.join(fixture, "files"), logger });
    config.port = server.port;
    const callsBeforeDenial = wire.length;
    const beforeDiscovery = product.length;
    await launch("missing-capability", sessionId);
    assert.equal(wire.length, callsBeforeDenial);
    assert.deepEqual(product.slice(beforeDiscovery).sort(), ["GET /status", "GET /whoami", capability]);
    assert.deepEqual(await readdir(workspace), []);
    console.info("PASS real v2 busy → idle after SSE loss; snapshot-only reads; preload and renderer fail closed");
  } finally {
    release.resolve();
    globalThis.fetch = realFetch;
    await server?.stop();
    model.stop(true);
  }
}
