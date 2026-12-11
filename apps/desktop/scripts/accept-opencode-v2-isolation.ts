// macOS arm64, with an empty launcher HOME and no ambient environment:
// env -i HOME=/var/empty PATH=/opt/homebrew/bin:/usr/bin:/bin bun --no-env-file --config=/dev/null --no-install apps/desktop/scripts/accept-opencode-v2-isolation.ts /absolute/opencode
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { brokenSetup, host, loopback, mcpName, plugin, pluginTool, type PluginMode } from "./accept-opencode-v2-isolation.fixture.ts";

const version = "2.5.0";
const sha256 = "52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815";
const seatbelt = "/usr/bin/sandbox-exec";
const binary = process.argv[2];
assert.ok(process.argv.length === 3 && binary && isAbsolute(binary), "Pass the absolute path to the local pinned executable");
assert.ok(process.platform === "darwin" && process.arch === "arm64", "Requires macOS arm64 and sandbox-exec; there is no fallback");

type Fixture = ReturnType<typeof loopback>;
const root = await mkdtemp(join(await realpath(tmpdir()), "jw-v2-isolation-"));
const children = new Set<{ kill(signal: "SIGTERM" | "SIGKILL"): void }>();
const terminate = () => { for (const child of children) child.kill("SIGTERM"); };
const abort = new AbortController();
const interrupt = () => { abort.abort(new Error("Acceptance interrupted")); terminate(); };
process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);
let a: Fixture | undefined, b: Fixture | undefined;

try {
  const exe = join(root, "opencode");
  await copyFile(await realpath(binary), exe);
  assert.equal(Bun.CryptoHasher.hash("sha256", await Bun.file(exe).arrayBuffer(), "hex"), sha256, "Executable pin mismatch");
  const canary = join(root, "outside-workspace");
  await writeFile(canary, "synthetic sibling file");
  a = loopback("a");
  b = loopback("b");
  const keepB = await start(exe, b, a, "ready", canary);
  try {
    const keepA = await start(exe, a, b, "ready", canary);
    try {
      await keepA.checkAuth(keepB.authorization);
      await keepB.checkAuth(keepA.authorization);
      const first = await keepA.check();
      const second = await keepB.check();
      assert.equal(await keepA.status(`/api/session/${second.sessionID}`), 404);
      assert.equal(await keepB.status(`/api/session/${first.sessionID}`), 404);
      for (const { sessionID: _, ...evidence } of [first, second]) console.log(JSON.stringify(evidence));
      console.log("PASS workspace isolation: peer Basic credentials HTTP 401; peer sessions HTTP 404; Seatbelt denied peer port and sibling file");
    } finally { await keepA.close(); }

    for (const mode of ["missing", "broken"] as const) {
      const candidate = await start(exe, a, b, mode, canary);
      try {
        await candidate.checkAuth(keepB.authorization);
        const { sessionID: _, ...evidence } = await candidate.check();
        console.log(JSON.stringify(evidence));
      } finally { await candidate.close(); }
    }
  } finally { await keepB.close(); }
  assert.deepEqual(a.unexpected, []);
  assert.deepEqual(b.unexpected, []);
  console.log(`PASS pinned v${version} ${sha256}; two sandboxed workspaces; zero MCP tools/call or synthetic plugin executions`);
} finally {
  terminate();
  a?.server.stop(true);
  b?.server.stop(true);
  await rm(root, { recursive: true, force: true });
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
}

async function start(exe: string, fixture: Fixture, peer: Fixture, mode: PluginMode, canary: string) {
  abort.signal.throwIfAborted();
  const dir = join(root, `${fixture.scope}-${mode}`);
  const path = (name: string) => join(dir, name);
  const cwd = path("workspace");
  const pluginDir = path("plugin");
  for (const name of ["workspace", "home", "tmp"]) await mkdir(path(name), { recursive: true });
  if (mode !== "missing") {
    await mkdir(pluginDir);
    await writeFile(join(pluginDir, "index.js"), plugin(mode));
  }
  const origin = fixture.server.url.origin;
  const configuration = JSON.stringify({
    model: `${fixture.providerID}/${fixture.modelID}`,
    enabled_providers: [fixture.providerID],
    provider: { [fixture.providerID]: {
      npm: "@opencode/ai/providers/openai-compatible",
      options: { baseURL: `${origin}/v1`, apiKey: "{env:PROBE_PROVIDER_KEY}" },
      models: { [fixture.modelID]: { name: "Synthetic model", tool_call: true, limit: { context: 64000, output: 1024 } } },
    } },
    mcp: { servers: {
      [mcpName]: { type: "remote", url: `${origin}/mcp`, headers: { Authorization: "Bearer {env:PROBE_MCP_KEY}" },
        oauth: false, protocol: "legacy", pool: false, codemode: false },
      disabled_probe: { type: "remote", url: `${origin}/disabled-mcp`, disabled: true, oauth: false },
    } },
    plugins: [pluginDir],
    // Match the existing candidate policy, without importing the product host.
    permission: { "*": "deny" },
    policies: [{ action: "tool.use", resource: "*", effect: "deny" }],
    update: "disable", share: "disabled", snapshots: false, automations: false, lsp: false, formatter: false,
    agent: { title: { disable: true } },
  });
  const password = crypto.randomUUID();
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  const env = {
    PATH: "/usr/bin:/bin", HOME: path("home"), OPENCODE_TEST_HOME: path("home"), TMPDIR: path("tmp"), TMP: path("tmp"), TEMP: path("tmp"),
    XDG_CONFIG_HOME: path("config"), XDG_DATA_HOME: path("data"), XDG_CACHE_HOME: path("cache"), XDG_STATE_HOME: path("state"),
    OPENCODE_DB: path("candidate.db"), OPENCODE_CONFIG_CONTENT: configuration, OPENCODE_PASSWORD: password,
    OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_EXTERNAL_SKILLS: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DISABLE_FILEWATCHER: "1",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CEILING_DIRECTORIES: dir,
    PROBE_PROVIDER_KEY: fixture.providerToken, PROBE_MCP_KEY: fixture.mcpToken,
    PROBE_SETUP: path("setup"), PROBE_READY: path("registered"), PROBE_EXECUTION: path("executed"),
  };
  // Read allowlist excludes the user profile and the other workspace. Outbound
  // connections can reach only the fixture port for this workspace, not all loopback.
  const profile = `(version 1)
    (allow default)
    (deny file-read* (regex #"^/"))
    (deny file-write*)
    (allow file-read* (literal "/") (literal ${JSON.stringify(exe)}) (subpath ${JSON.stringify(dir)})
      (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share/icu")
      (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
    (allow file-write* (subpath ${JSON.stringify(dir)}) (literal "/dev/null"))
    (deny network*)
    (allow network-bind network-inbound (local ip "localhost:*"))
    (allow network-outbound (remote ip "localhost:${fixture.port}"))`;
  const preflight = Bun.spawnSync([seatbelt, "-p", profile + '\n(allow file-read* (literal "/usr/bin/perl") (subpath "/System/Library/Perl"))',
    "/usr/bin/perl", "-MSocket", "-MErrno=EPERM,EACCES", "-e", `
      open(my $f, '<', $ARGV[0]) and die 'sibling file readable'; die "$!" unless $! == EPERM || $! == EACCES;
      alarm 3; socket(my $s, PF_INET, SOCK_STREAM, IPPROTO_TCP) or die "$!";
      connect($s, sockaddr_in($ARGV[1], inet_aton('127.0.0.1'))) and die 'peer fixture reachable';
      die "$!" unless $! == EPERM || $! == EACCES;`, canary, String(peer.port)], { cwd, env, timeout: 5000 });
  assert.equal(preflight.exitCode, 0, `Seatbelt preflight failed: ${preflight.stderr.toString().trim()}`);

  const child = Bun.spawn([seatbelt, "-p", profile, exe, "--print-logs", "serve", "--hostname", host, "--port", "0"], {
    cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  children.add(child);
  let stdout = "", stderr = "";
  async function drain(stream: ReadableStream<Uint8Array>, append: (text: string) => void) {
    for await (const text of stream.pipeThrough(new TextDecoderStream())) append(text);
  }
  const logs = Promise.all([
    drain(child.stdout, text => { stdout = (stdout + text).slice(-16000); }),
    drain(child.stderr, text => { stderr = (stderr + text).slice(-24000); }),
  ]);
  void logs.catch(() => {});
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    if (!(await Promise.race([child.exited.then(() => true), Bun.sleep(1000).then(() => false)]))) child.kill("SIGKILL");
    await child.exited;
    children.delete(child);
    await logs;
  };
  const redact = (value: string) => [password, authorization, fixture.providerToken, fixture.mcpToken, peer.providerToken, peer.mcpToken]
    .reduce((text, secret) => text.replaceAll(secret, "<synthetic-redacted>"), value);
  const fail = (error: unknown): never => {
    throw new Error(`${fixture.scope}/${mode}: ${redact(String(error))}\n${redact((stdout + stderr).slice(-8500))}`);
  };
  const counts = { chat: fixture.chat.length, mcp: fixture.mcp.length };
  try {
    let url: string | undefined;
    const deadline = Date.now() + 12000;
    while (!(url = stdout.match(/^server listening on (http:\/\/127\.0\.0\.1:[1-9]\d*)\s*$/m)?.[1])) {
      abort.signal.throwIfAborted();
      assert.equal(child.exitCode, null, "Candidate exited before readiness");
      assert.ok(Date.now() < deadline, "Candidate readiness timed out");
      await Bun.sleep(25);
    }
    const call = (route: string, options: { body?: object; method?: string; auth?: string } = {}) => fetch(url + route, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"), redirect: "error", proxy: "",
      headers: { accept: "application/json", authorization: options.auth ?? authorization,
        ...(options.body === undefined ? {} : { "content-type": "application/json" }) },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(12000)]),
    });
    const status = async (route: string, auth?: string) => {
      const res = await call(route, { auth });
      await res.body?.cancel();
      return res.status;
    };
    const json = async (route: string, body?: object) => {
      const res = await call(route, { body });
      const text = await res.text();
      assert.equal(res.status, 200, `${route} returned ${res.status}: ${redact(text.slice(0, 1500))}`);
      try { return JSON.parse(text); } catch { throw new Error(`${route} did not return JSON (${res.headers.get("content-type")})`); }
    };
    assert.equal(await status("/api/info", ""), 401);
    const info = await json("/api/info");
    assert.equal(info.version, version);
    assert.equal(info.pid, child.pid);
    return {
      authorization, close, status,
      async checkAuth(other: string) { assert.equal(await status("/api/info", other), 401, "Peer Basic credential was accepted"); },
      async check() {
        try {
          const { data: session } = await json("/api/session", { title: `Isolation ${fixture.scope}/${mode}` });
          assert.equal(session.location.directory, cwd);
          assert.match(session.id, /^ses_[\w-]+$/);
          const route = `/api/session/${session.id}`;
          for (const action of [pluginTool, `${mcpName}_${fixture.mcpTool}`, "shell", "write"]) {
            const { data } = await json(`${route}/permission`, { action, resources: ["probe"], agent: "build" });
            assert.equal(data.effect, "deny", `${action} must stay denied`);
          }
          const id = `msg_${crypto.randomUUID().replaceAll("-", "").repeat(2)}`;
          assert.equal((await json(`${route}/prompt`, { id, text: fixture.prompt(mode), delivery: "steer" })).data.id, id);
          const waited = await call(`/api/experimental/session/${session.id}/wait`, { method: "POST" });
          assert.equal(waited.status, 204);
          const history = (await json(`${route}/message?order=asc`)).data as {
            id: string; type: string; content: { type: string; text?: string }[];
          }[];
          assert.ok(history.some(message => message.id === id && message.type === "user"));
          const parts = history.filter(message => message.type === "assistant").flatMap(message => message.content);
          assert.ok(parts.some(part => part.type === "text" && part.text === fixture.answer), "Missing text reply from matching provider");
          assert.ok(!parts.some(part => part.type === "tool"));
          // These catalog snapshots can be empty during initial plugin settlement.
          // Wait for a completed model turn before asserting their contents.
          const providers = await json("/api/provider") as {
            location: { directory: string };
            data: { id: string; activation: string; settings: { apiKey?: string; baseURL?: string } }[];
          };
          const models = await json("/api/model") as {
            location: { directory: string }; data: { providerID: string; modelID: string; enabled: boolean }[];
          };
          const mcp = await json("/api/mcp") as {
            location: { directory: string }; data: { name: string; status: { status: string } }[];
          };
          for (const catalog of [providers, models, mcp]) assert.equal(catalog.location.directory, cwd);
          assert.deepEqual(providers.data.map(({ id, activation, settings }) => [id, activation, settings.baseURL]),
            [[fixture.providerID, "enabled", `${origin}/v1`]]);
          assert.deepEqual(models.data.map(({ providerID, modelID, enabled }) => [providerID, modelID, enabled]),
            [[fixture.providerID, fixture.modelID, true]]);
          assert.ok(!JSON.stringify([providers, models, mcp]).includes(peer.providerToken), "Peer provider credential in catalog");
          assert.ok(!JSON.stringify([providers, models, mcp]).includes(peer.mcpToken), "Peer MCP credential in catalog");
          const mcpStatus = mcp.data.map(({ name, status }) => [name, status.status]).sort(([left], [right]) => left.localeCompare(right));
          assert.deepEqual(mcpStatus, [["disabled_probe", "disabled"], [mcpName, "connected"]]);
          assert.deepEqual(fixture.chat.slice(counts.chat), [{ mode, offered: [] }]);
          const methods = fixture.mcp.slice(counts.mcp);
          for (const method of ["initialize", "tools/list"]) assert.ok(methods.includes(method), `MCP did not send ${method}`);
          assert.deepEqual(fixture.unexpected, []);
          assert.equal(await Bun.file(path("executed")).exists(), false);
          const marker = (name: string) => readFile(path(name), "utf8");
          if (mode === "missing") await assert.rejects(marker("setup"), { code: "ENOENT" });
          else assert.equal(await marker("setup"), "entered");
          if (mode === "ready") assert.equal(await marker("registered"), "registered");
          else await assert.rejects(marker("registered"), { code: "ENOENT" });
          if (mode === "broken") assert.ok(stderr.includes(brokenSetup), "Missing plugin failure diagnostic");
          return { scope: fixture.scope, mode, sessionID: session.id as string, provider: fixture.providerID, model: fixture.modelID,
            // Record visibility without ever printing the synthetic key.
            providerCatalogIncludesSyntheticKey: providers.data[0]?.settings.apiKey === fixture.providerToken,
            mcpStatus: Object.fromEntries(mcpStatus), mcpMethods: [...new Set(methods)], toolPolicy: "deny", offered: [],
            plugin: mode === "ready" ? "registered" : mode === "missing" ? "absent" : "setup threw",
            readiness: "authenticated HTTP 200", ...(mode !== "ready" ? { gap: "Plugin unavailable but upstream starts and serves text" } : {}) };
        } catch (error) { return fail(error); }
      },
    };
  } catch (error) {
    await close();
    return fail(error);
  }
}
