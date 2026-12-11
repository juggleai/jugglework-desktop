import { expect, test } from "bun:test";
import { execFileSync, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startV2MainWindowFixtureRuntime } from "../electron/v2-main-window-runtime.mjs";

const worker = fileURLToPath(new URL("./v2-main-window-server.ts", import.meta.url));
const pin = process.env.JUGGLEWORK_TEST_V2_MANAGED_BIN;
const supported = process.platform === "darwin" && process.arch === "arm64" && Boolean(process.getuid?.());
const fixtureRoot = async () => mkdtemp(join(await realpath(tmpdir()), "jw-v2-main-window-worker-"));

async function within<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  })]); } finally { clearTimeout(timer); }
}

function launch(cwd: string, args: string[], env?: Record<string, string>) {
  // Node's child_process pipe contract, as used by an Electron parent.
  const child = spawn(process.execPath, ["--no-env-file", "--no-install", worker, ...args], {
    cwd, stdio: ["pipe", "pipe", "pipe"], env: {
      PATH: "/usr/bin:/bin", HOME: cwd, TMPDIR: cwd, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
      OPENAI_API_KEY: "synthetic-unused-secret", OPENCODE_CONFIG_CONTENT: "not a valid config",
      JUGGLEWORK_TOKEN_STORE: join(cwd, "outside-tokens.json"), ...env,
    },
  });
  const line = Promise.withResolvers<string>();
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", (data: string) => {
    stdout += data;
    if (stdout.includes("\n")) line.resolve(stdout.split("\n", 1)[0]!);
  });
  child.stderr.setEncoding("utf8").on("data", data => { stderr += data; });
  child.stdin.on("error", () => {});
  const exit = new Promise<{ code: number | null; signal: string | null }>(resolve => {
    child.once("error", () => resolve({ code: null, signal: null }));
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  async function stop() {
    child.stdin.end();
    return within(exit, 8_000, "Worker did not stop after stdin EOF");
  }
  return { line: line.promise, exit, output: () => ({ stdout, stderr }), stop, async cleanup() {
    await stop().catch(async () => { child.kill("SIGKILL"); await within(exit, 5_000, "Worker did not exit"); });
  } };
}

test.skipIf(!supported)("worker rejects bad arguments, non-private layouts and unpinned binaries before provisioning", async () => {
  const root = await fixtureRoot();
  const bin = join(root, "fake-opencode");
  const state = join(root, "host-state");
  const alias = join(root, "alias");
  const existing = join(state, "existing");
  try {
    await writeFile(bin, "#!/bin/sh\ntouch ./executed\n", { mode: 0o700 });
    await mkdir(state, { mode: 0o700 });
    await symlink(state, alias);
    async function reject(args: string[], stage: string, env?: Record<string, string>) {
      const child = launch(root, args, env);
      try {
        expect(await within(child.exit, 5_000, "Worker accepted invalid fixture")).toEqual({ code: 1, signal: null });
        expect(child.output().stdout === "").toBe(true);
        expect(child.output().stderr === `[v2-main-window-server] ${stage}\n`).toBe(true);
      } finally { await child.cleanup(); }
    }
    for (const args of [[state, bin], [state, bin, "1", "extra"], [state, bin, "65536"],
      [state, bin, "http://127.0.0.1:1"], [state, bin, "01"], [state + "/", bin, "1"], [state, "relative", "1"]]) {
      await reject(args, "Invalid private worker arguments or pipes");
    }
    await reject([state, bin, "1"], "Private worker requires a proxy-free launch", { HTTP_PROXY: "http://127.0.0.1:1" });
    const invalidState = "Invalid private worker state directory";
    await reject([alias, bin, "1"], invalidState);
    await chmod(state, 0o750);
    await reject([state, bin, "1"], invalidState);
    await chmod(state, 0o700);
    await chmod(root, 0o770);
    await reject([state, bin, "1"], invalidState);
    await chmod(root, 0o700);
    execFileSync("/bin/chmod", ["+a", "everyone allow list,search", state]);
    await reject([state, bin, "1"], invalidState);
    execFileSync("/bin/chmod", ["-N", state]);
    await writeFile(existing, "untouched");
    await reject([state, bin, "1"], invalidState);
    expect(await readdir(state)).toEqual(["existing"]);
    expect(await readFile(existing, "utf8")).toBe("untouched");
    await rm(existing);
    await reject([state, bin, "1"], "Verified workspace startup failed");
    expect((await readdir(state)).sort()).toEqual(["home", "tmp"]);
    expect((await readdir(root)).sort()).toEqual(["alias", "fake-opencode", "host-state"]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!supported || !pin)("private worker runs two synthetic turns with pinned v2 and stops its listener and engine on EOF", async () => {
  const root = await fixtureRoot();
  const state = join(root, "host-state");
  await mkdir(state, { mode: 0o700 });
  const text = (turn: number) => `Synthetic question ${turn}`;
  const answer = (turn: number) => `Synthetic answer ${turn}`;
  let calls = 0;
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, maxRequestBodySize: 1024 * 1024, async fetch(req) {
    const turn = ++calls;
    if (turn > 2 || req.method !== "POST" || new URL(req.url).pathname !== "/v1/chat/completions") return new Response(null, { status: 400 });
    const body = await req.json();
    const user = Array.isArray(body.messages) && body.messages.filter(m => m.role === "user").at(-1)?.content;
    const input = Array.isArray(user) && user.length === 1 && user[0]?.type === "text" ? user[0].text : user;
    if (body.model !== "text" || (body.tools ?? []).length !== 0 || input !== text(turn)) return new Response(null, { status: 400 });
    const frame = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: `chatcmpl-${turn}`, model: "text",
      object: "chat.completion.chunk", created: 1, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(frame({ role: "assistant", content: answer(turn) }, null) + frame({}, "stop") + "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } });
  } });
  const child = launch(root, [state, pin!, String(model.port)]);
  try {
    const line = await within(Promise.race([child.line, child.exit.then(() => {
      throw new Error("Worker exited before the private ready record");
    })]), 40_000, "No private ready record");
    let ready: { port: number; workspaceId: string; token: string; version: string };
    try { ready = JSON.parse(line); } catch { throw new Error("Malformed private ready record"); }
    const { port, workspaceId, token, version } = ready;
    expect(Number.isInteger(port) && port > 0 && port <= 65535 && port !== model.port).toBe(true);
    expect(workspaceId).toBe("v2-main-window");
    expect(version).toBe("2.5.0");
    expect(typeof token === "string" && token.length >= 32).toBe(true);
    expect(line === JSON.stringify({ port, workspaceId, token, version })).toBe(true);

    const api = (path: string, body?: unknown, authenticated = true) => fetch(`http://127.0.0.1:${port}${path}`, {
      method: body === undefined ? "GET" : "POST", body: JSON.stringify(body), proxy: "", keepalive: false,
      redirect: "error", signal: AbortSignal.timeout(5000), headers: { "content-type": "application/json",
        ...(authenticated ? { authorization: `Bearer ${token}` } : {}) },
    });
    expect((await api("/whoami", undefined, false)).status).toBe(401);
    const identity = await api("/whoami");
    expect(identity.status).toBe(200);
    expect((await identity.json()).actor.scope).toBe("collaborator");
    const base = `/workspace/${workspaceId}/sessions`;
    const created = await api(base, { title: "Synthetic worker fixture" });
    expect(created.status).toBe(201);
    const { item: { id: sessionId } } = await created.json();
    const session = `${base}/${sessionId}`;
    expect((await api(`${session}/prompt`, {})).status).toBe(404);
    for (const turn of [1, 2]) {
      const response = await api(`${session}/runs/start`, { origin: "local-renderer", startCommandCorrelationId: `worker-${turn}`,
        whenBusy: "reject", prompt: { parts: [{ type: "text", text: text(turn) }] } });
      expect(response.status).toBe(202);
      const { run } = await response.json();
      expect(run).toMatchObject({ workspaceId, sessionId, status: "starting" });
      const deadline = Date.now() + 8_000;
      let complete = false;
      while (Date.now() < deadline) {
        const snapshot = await api(`${session}/snapshot?limit=100`);
        expect(snapshot.status).toBe(200);
        const { item } = await snapshot.json();
        if (item.status.type === "idle" && JSON.stringify(item.messages).includes(answer(turn))) { complete = true; break; }
        await Bun.sleep(50);
      }
      expect(complete).toBe(true);
      const observed = await api(`${session}/runs/${run.runId}`);
      expect(observed.status).toBe(200);
      expect((await observed.json()).item).toMatchObject({ runId: run.runId, state: "completed", requestId: `worker-${turn}` });
    }
    expect(calls).toBe(2);
    expect(await child.stop()).toEqual({ code: 0, signal: null });
    expect(child.output().stdout === line + "\n").toBe(true);
    expect(child.output().stderr === "").toBe(true);
    expect(await readdir(state)).not.toContain("opencode-v2-managed.lock");
    expect(await readdir(state)).not.toContain("tokens.json");
    expect(await readdir(root)).toEqual(["host-state"]);
    await expect(api("/whoami", undefined, false)).rejects.toThrow();
  } finally {
    try { await child.cleanup(); } finally { model.stop(true); await rm(root, { recursive: true, force: true }); }
  }
}, 75_000);

test.skipIf(!supported || !pin)("main-process adapter keeps the token private and revokes its fixed session operations on close", async () => {
  const state = await fixtureRoot();
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null, { status: 400 }) });
  let runtime: Awaited<ReturnType<typeof startV2MainWindowFixtureRuntime>> | undefined;
  try {
    const options = { bun: await realpath(process.execPath), bin: pin, hostStateDir: state, localModelPort: model.port };
    await expect(startV2MainWindowFixtureRuntime({ ...options, action: "reopen" })).rejects.toThrow("v2 fixture runtime unavailable");
    runtime = await startV2MainWindowFixtureRuntime(options);
    const lease = runtime;
    expect(lease.version).toBe("2.5.0");
    expect(Object.keys(lease)).not.toContain("token");
    expect(Object.keys(lease)).not.toContain("port");
    expect(await lease.listSessions()).toMatchObject({ status: 200, body: { items: [] } });
    const created = await lease.createSession("Synthetic desktop fixture");
    expect(created.status).toBe(201);
    const sessionId = created.body.item.id;
    expect(await lease.getSessionSnapshot(sessionId)).toMatchObject({ status: 200, body: { item: { session: { id: sessionId } } } });
    expect(await lease.getSessionMessages(sessionId)).toMatchObject({ status: 200, body: { items: [] } });
    expect(() => lease.getSessionSnapshot("../../status")).toThrow("Invalid v2 session ID");
    await lease.close();
    expect(lease.signal.aborted).toBe(true);
    await expect(lease.listSessions()).rejects.toThrow("v2 fixture runtime unavailable");
    expect(await readdir(state)).not.toContain("opencode-v2-managed.lock");
    runtime = await startV2MainWindowFixtureRuntime({ ...options, action: "reopen" });
    expect(await runtime.getSessionSnapshot(sessionId)).toMatchObject({ status: 200, body: { item: { session: { id: sessionId } } } });
    expect(await runtime.createSession("Synthetic post-restart fixture")).toMatchObject({ status: 201 });
    await runtime.close();
  } finally {
    try { await runtime?.close(); } finally { model.stop(true); await rm(state, { recursive: true, force: true }); }
  }
}, 75_000);
