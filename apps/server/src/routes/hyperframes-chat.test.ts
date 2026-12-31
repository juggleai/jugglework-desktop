import { test, expect } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEmbeddedServer, type EmbeddedServerOptions } from "../embedded.js";
import { buildJuggleWorkRuntimeConfigObjectFromSnapshot } from "../jugglework-runtime-config.js";
import { hyperFramesChatPath, hyperFramesStudioPath, hyperFramesSyncHistoryPath, registerHyperFramesChat } from "./hyperframes-chat.js";
import { matchRoute, type RequestContext, type Route } from "./registry.js";

function savedTurn(sessionID: string, target: { turnId: string; projectId: string; revision: number }, html: string) {
  const messageID = `assistant_${target.revision}`;
  return [
    { info: { id: target.turnId, sessionID, role: "user" }, parts: [] },
    { info: { id: messageID, sessionID, role: "assistant", parentID: target.turnId }, parts: [
      { type: "tool", tool: "jugglework_hyperframes_render", sessionID, messageID,
        state: { status: "completed", input: { html }, output: JSON.stringify({ ...target, kind: "hyperframes-project" }) } },
    ] },
  ];
}

test("sync restores only verified visible submissions and never infers deletion from absent history", async () => {
  const routes: Route[] = [];
  const sessionId = "ses_mock";
  const first = { turnId: "msg_first", projectId: crypto.randomUUID(), revision: 1 };
  const second = { ...first, turnId: "msg_second", revision: 2 };
  let current: typeof first | null = second;
  const creation = savedTurn(sessionId, first, "original");
  const edit = savedTurn(sessionId, second, "edited");
  const full = [...creation, ...edit];
  let messages = full;
  let messageID = second.turnId;
  const writes: unknown[] = [];
  const store = {
    currentSubmission: () => current,
    submissionTarget: (_: unknown, turnId: string) => [first, second].find(t => t.turnId === turnId) ?? null,
    restoreSubmission(_: unknown, target: { turnId: string; html: string } | null) {
      writes.push(target);
      current = target && this.submissionTarget(_, target.turnId);
    },
  };
  registerHyperFramesChat(routes, {
    renderer: {},
    directory: async () => "/mock", openStore: async () => ({ store, close() {} }),
    messages: async () => ({ messages, revert: messageID ? { messageID } : undefined }),
  } as unknown as Parameters<typeof registerHyperFramesChat>[1]);
  const route = matchRoute(routes, "POST", hyperFramesSyncHistoryPath)!;
  expect(route.auth).toBe("host-token");
  const sync = () => route.handler({ config: { host: "127.0.0.1", readOnly: false },
    request: new Request("http://localhost" + hyperFramesSyncHistoryPath, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: "workspace", sessionId }) }) } as RequestContext);
  for (messages of [[], edit, [...creation.slice(0, 1), ...edit], [...savedTurn(sessionId, first, ""), ...edit]]) {
    await expect(sync()).rejects.toThrow("Cannot verify");
  }
  messages = full;
  messageID = "msg_missing";
  await expect(sync()).rejects.toThrow("Cannot verify");
  expect(writes).toEqual([]);
  messageID = second.turnId;
  expect(await (await sync()).json()).toEqual({ changed: true, current: first });
  expect(await (await sync()).json()).toEqual({ changed: false, current: first });
  messageID = "";
  expect(await (await sync()).json()).toEqual({ changed: true, current: second });
  messageID = first.turnId;
  expect(await (await sync()).json()).toEqual({ changed: true, current: null });
  expect(await (await sync()).json()).toEqual({ changed: false, current: null });
  expect(writes).toEqual([{ turnId: first.turnId, html: "original" }, { turnId: second.turnId, html: "edited" }, null]);
});

test("managed edits persist; only the host can preview and retry exporting a finished turn", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "hf-chat-"));
  const env = { HOME: root, XDG_CONFIG_HOME: root, XDG_DATA_HOME: root, OPENCODE_CONFIG_DIR: root,
    JUGGLEWORK_RUNTIME_DB: join(root, "runtime.sqlite"), NODE_ENV: "production", JUGGLEWORK_DEV_MODE: "0",
    JUGGLEWORK_LOCAL_AUTOMATION_ENABLED: "0", JUGGLEWORK_HYPERFRAMES_CHAT: "0",
    JUGGLEWORK_SERVER_TOKEN: "fixture-client", JUGGLEWORK_SERVER_URL: "" };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const initial = "<!doctype html><html><body>fixture</body></html>";
  let html = initial;
  let finished = false;
  const marker = "[jugglework:hyperframes:v1]";
  const sessionID = "ses_test";
  const messageID = "msg_assistant";
  let turnId = "";
  let synthetic = false;
  let text = marker;
  let parentID = "";
  let history: ReturnType<typeof savedTurn> | undefined;
  let revert: { messageID: string } | undefined;
  let installed = true;
  let uninstallDuringHistoryRead = false;
  const engine = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/session/status") return Response.json(turnId ? { [sessionID]: { type: finished ? "idle" : "busy" } } : {});
    if (path === "/session/ses_other") return Response.json({ id: "ses_other", directory: root });
    if (path === `/session/${sessionID}`) return Response.json({ id: sessionID, directory: root, revert });
    if (path === `/session/${sessionID}/prompt_async`) {
      turnId = (await req.json() as { messageID: string }).messageID;
      finished = false;
      return new Response(null, { status: 204 });
    }
    if (path === `/session/${sessionID}/message` && uninstallDuringHistoryRead) installed = false;
    if (path === `/session/${sessionID}/message`) return Response.json(history ?? [
      { info: { id: turnId, sessionID, role: "user" }, parts: [{ type: "text", messageID: turnId, sessionID, text, synthetic }] },
      finished ? { info: { id: messageID, role: "assistant", sessionID, parentID: turnId, finish: "stop",
        time: { created: Date.now(), completed: Date.now() } }, parts: [] } :
      { info: { id: messageID, role: "assistant", sessionID, parentID: parentID || turnId }, parts: [
        { type: "tool", tool: "jugglework_hyperframes_render", sessionID, messageID, callID: "call", state: { status: "running", input: { html } } }] },
    ]);
    return new Response(null, { status: 404 });
  } });
  const bytes = Buffer.from("0000ftyp-invalid-test-bytes"); // not playable; no encoder or container
  const sources: string[] = [];
  const preflights: AbortSignal[] = [];
  const previews: number[] = [];
  const preview = { width: 320, height: 180, duration: 1, fps: 1, frames: ["/9j/2Q=="] };
  let fail = true;
  const adapter: NonNullable<EmbeddedServerOptions["hyperFramesRenderer"]> = {
    async available() { return installed; },
    async previewVerified(data) { previews.push(data.revision); return preview; },
    async preflight(signal) { preflights.push(signal); return true; },
    async renderVerified(data, signal) {
      expect(signal).toBe(preflights.at(-1)!);
      sources.push(Buffer.from(data.files[0]!.bytes).toString());
      if (fail) throw new Error("mock encoder failed");
      return { bytes: new Uint8Array(bytes), renderKey: "fixture" };
    } };
  const start = (overrides: Partial<EmbeddedServerOptions> = {}) => startEmbeddedServer({ host: "127.0.0.1", port: 0, token: env.JUGGLEWORK_SERVER_TOKEN, hostToken: "fixture-host",
    configPath: join(root, "server.json"), fileAssistantRoot: join(root, "assistant"), workspaces: [root],
    opencodeBaseUrl: `http://127.0.0.1:${engine.port}`, manageOpencode: false, hyperFramesRenderer: adapter, ...overrides });
  let server: Awaited<ReturnType<typeof start>> | undefined;
  try {
    Object.assign(process.env, env);
    const headers = { Authorization: `Bearer ${env.JUGGLEWORK_SERVER_TOKEN}`, "Content-Type": "application/json" };
    process.env.JUGGLEWORK_HYPERFRAMES_CHAT = "1";
    for (const options of [{ hyperFramesRenderer: undefined }, { readOnly: true }, { host: "0.0.0.0" }]) {
      server = await start(options);
      for (const suffix of ["", "/abort"]) {
        const response = await fetch(server.url + hyperFramesChatPath + suffix, { method: "POST", headers, body: "{}" });
        expect(response.status).toBe(404);
      }
      await server.stop();
    }
    process.env.JUGGLEWORK_HYPERFRAMES_CHAT = "0";
    server = await start();
    const workspaceId = server.config.workspaces.find(w => w.path === root)!.id;
    const base = `/workspace/${workspaceId}/sessions/${sessionID}`;
    const response = await fetch(server.url + base + "/runs/start", { method: "POST", headers, body: JSON.stringify({
      origin: "local-renderer", startCommandCorrelationId: "hf_test", prompt: { parts: [{ type: "text", text: marker }] } }) });
    expect(response.status).toBe(202);
    expect(turnId).toMatch(/^msg_/);
    process.env.JUGGLEWORK_SERVER_URL = server.url;
    const plugins = buildJuggleWorkRuntimeConfigObjectFromSnapshot({}).plugin as string[];
    const entry = plugins.find(path => path.includes("jugglework-extensions-preview"))!;
    const { JuggleWorkExtensionsPreview: factory } = await import(entry) as typeof import("../opencode-plugins/jugglework-extensions-preview.js");
    expect((await factory()).tool.jugglework_hyperframes_render).toBeUndefined();
    process.env.JUGGLEWORK_HYPERFRAMES_CHAT = "1";
    const tool = (await factory({ directory: root })).tool.jugglework_hyperframes_render!;
    expect(Object.keys(tool.args)).toEqual(["html"]);
    const ctx = { directory: root, sessionID, messageID, callID: "call", abort: new AbortController().signal };
    const execute = () => tool.execute({ html }, ctx);
    await expect(tool.execute({ html, turnId }, ctx)).rejects.toThrow();
    await expect(tool.execute({ html }, { ...ctx, directory: "/wrong" })).rejects.toThrow();
    await expect(tool.execute({ html }, { ...ctx, abort: AbortSignal.abort() })).rejects.toThrow();
    await expect(execute()).rejects.toThrow("enabled local turn");
    synthetic = true;
    text = marker + "-spoof";
    await expect(execute()).rejects.toThrow("enabled local turn");
    text = marker + "\ninstructions";
    parentID = "msg_other";
    await expect(execute()).rejects.toThrow("enabled local turn");
    parentID = "";
    installed = false;
    await expect(execute()).rejects.toThrow("enabled local turn");
    installed = true;
    uninstallDuringHistoryRead = true;
    await expect(execute()).rejects.toThrow("enabled local turn");
    uninstallDuringHistoryRead = false;
    installed = true;
    expect(preflights).toHaveLength(0);
    const first = JSON.parse(await execute());
    expect(first).toEqual({ kind: "hyperframes-project", turnId, projectId: expect.any(String), revision: 1 });
    await expect(execute()).rejects.toThrow("already submitted");
    finished = true;
    const { run } = await response.json() as { run: { runId: string } };
    const done = await fetch(server.url + base + `/runs/${run.runId}/observations`, { method: "POST", headers,
      body: JSON.stringify({ status: "completed" }) });
    expect(await done.json()).toMatchObject({ cleared: true });
    html = initial.replace("fixture", "edited");
    text = marker + "\n" + initial;
    const edit = await fetch(server.url + base + "/runs/start", { method: "POST", headers, body: JSON.stringify({
      origin: "local-renderer", startCommandCorrelationId: "hf_edit", prompt: { parts: [{ type: "text", text }] } }) });
    expect(edit.status).toBe(202);
    expect(turnId).not.toBe(first.turnId);
    const second = { turnId, projectId: first.projectId, revision: 2 };
    expect(JSON.parse(await execute())).toEqual({ ...first, ...second });
    history = [...savedTurn(sessionID, first, initial), ...savedTurn(sessionID, second, html)];
    expect(preflights).toEqual([]);
    expect(previews).toEqual([]);
    expect(sources).toEqual([]);
    await server.stop();
    server = await start();
    const host = { "x-jugglework-host-token": "fixture-host", "Content-Type": "application/json" };
    const studio = (action: string, overrides = {}, auth: HeadersInit = host) => fetch(server!.url + hyperFramesStudioPath,
      { method: "POST", headers: auth, body: JSON.stringify({ action, workspaceId, sessionId: sessionID,
        turnId: first.turnId, projectId: first.projectId, revision: 1, ...overrides }) });
    expect((await studio("export", {}, headers)).status).toBe(401);
    expect((await studio("export", {}, { ...host, Origin: "http://localhost" })).status).toBe(403);
    expect((await studio("export", { directory: root })).status).toBe(400);
    for (const action of ["source", "preview", "export"]) {
      expect((await studio(action, { sessionId: "ses_other" })).status).toBe(403);
      expect((await studio(action, { revision: 2 })).status).toBe(403);
    }
    expect(await (await studio("source", { turnId, revision: 2 })).json()).toEqual({ html });
    expect(await (await studio("source")).json()).toEqual({ html });
    expect(await (await studio("pin", second)).json()).toMatchObject({ sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(await (await studio("preview")).json()).toEqual({ ...preview, ...second });
    expect(previews).toEqual([2]);
    expect((await studio("export")).status).toBe(403);
    const sync = (auth: HeadersInit = host, extra = {}) => fetch(server!.url + hyperFramesSyncHistoryPath,
      { method: "POST", headers: auth, body: JSON.stringify({ workspaceId, sessionId: sessionID, ...extra }) });
    expect((await sync(headers)).status).toBe(401);
    expect((await sync(host, { turnId })).status).toBe(400);
    expect(await (await sync()).json()).toEqual({ changed: false, current: second });
    revert = { messageID: turnId };
    installed = false;
    for (const action of ["source", "preview", "export"]) {
      expect((await studio(action, second)).status).toBe(403);
    }
    expect(previews).toEqual([2]);
    expect((await sync()).status).toBe(403);
    installed = true;
    uninstallDuringHistoryRead = true;
    expect((await sync()).status).toBe(403);
    uninstallDuringHistoryRead = false;
    installed = true;
    expect(await (await studio("source", second)).json()).toEqual({ html });
    history = [...savedTurn(sessionID, first, "tampered"), ...savedTurn(sessionID, second, html)];
    expect((await sync()).ok).toBe(false);
    expect(await (await studio("source")).json()).toEqual({ html });
    history = [...savedTurn(sessionID, first, initial), ...savedTurn(sessionID, second, html)];
    expect(await (await sync()).json()).toEqual({ changed: true, current: {
      turnId: first.turnId, projectId: first.projectId, revision: 1 } });
    expect(sources).toEqual([]);
    expect(preflights).toEqual([]);
    expect(await (await studio("clip-source", second)).json()).toEqual({ html });
    expect((await studio("export")).status).toBe(502);
    expect(await (await studio("source")).json()).toEqual({ html: initial });
    fail = false;
    const result = await (await studio("export")).json() as { path: string };
    expect(result).toEqual({ ...first, kind: "hyperframes-video", path: expect.stringMatching(/^artifacts\/hyperframes-.*\.mp4$/),
      sha256: createHash("sha256").update(bytes).digest("hex") });
    expect(sources).toEqual([initial, initial]);
    await server.stop();
    server = await start();
    const restored = await fetch(server.url + base + "/file-deliveries", { headers });
    expect(await restored.json()).toMatchObject({ files: [{ relativePath: result.path, sizeBytes: bytes.length }],
      turns: expect.arrayContaining([expect.objectContaining({ turnId: first.turnId, finishedRunIds: [run.runId],
        items: [expect.objectContaining({ turnId: first.turnId })] })]) });
    expect(await readdir(join(root, "artifacts"))).toHaveLength(1);
    expect(await readFile(join(root, result.path))).toEqual(bytes);
    expect(await (await studio("export")).json()).toMatchObject({ path: expect.not.stringMatching(result.path) });
    adapter.preflight = async () => false;
    expect((await studio("export")).status).toBe(503);
    expect(await readdir(join(root, "artifacts"))).toHaveLength(2);
    finished = true;
    const editRun = (await edit.json() as { run: { runId: string } }).run;
    await fetch(server.url + base + `/runs/${editRun.runId}/observations`, { method: "POST", headers,
      body: JSON.stringify({ status: "completed" }) });
    history = undefined;
    revert = undefined;
    html = initial.replace("fixture", "new branch");
    const branch = await fetch(server.url + base + "/runs/start", { method: "POST", headers, body: JSON.stringify({
      origin: "local-renderer", startCommandCorrelationId: "hf_branch", prompt: { parts: [{ type: "text", text }] } }) });
    expect(branch.status).toBe(202);
    process.env.JUGGLEWORK_SERVER_URL = server.url;
    const next = JSON.parse(await execute());
    expect(next).toEqual({ ...first, turnId, revision: 3 });
    expect(await (await studio("source")).json()).toEqual({ html });
    history = [...savedTurn(sessionID, first, initial), ...savedTurn(sessionID, next, html)];
    revert = { messageID: first.turnId };
    expect(await (await sync()).json()).toEqual({ changed: true, current: null });
    expect((await studio("source")).status).toBe(403);
  } finally {
    await server?.stop();
    engine.stop(true);
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
