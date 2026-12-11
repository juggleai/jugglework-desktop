import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../server.js";
import type { ServerConfig } from "../types.js";
import type { NativeActionRequester } from "./bridge.js";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

const im = { to: "group:abc:probe", text: "Synthetic message" };
const examples = { im, calendar: { title: "Review", date: "2026-12-10", allDay: true }, meeting: { title: "Review", immediate: true } };
const context = { sessionID: "ses_private", messageID: "msg_assistant", id: "call_im" };
const payload = { context, input: im };
const path = "/workspace/local/native-actions/v2/prepare/";
const scope = { baseUrl: "https://probe.invalid", userId: "test", organizationId: "org" };
const pluginId = "fixture.prepare";
const tools = ["jugglework_prepare_im", "jugglework_prepare_calendar", "jugglework_prepare_meeting"] as const;

// Only the upstream wire peer is simulated. Binding uses the real session,
// history and exclusive-turn adapters; all product requests traverse startServer.
function engine(directory: string, session: { id?: string; directory?: string; parentID?: string; archived?: number } = {}) {
  const password = randomUUID();
  const calls: string[] = [];
  let userId = "", reads = 0;
  const parts = Object.entries(examples).map(([kind, input]) => ({ type: "tool", id: `call_${kind}`,
    name: `jugglework_prepare_${kind}`, state: { status: "running", input } }));
  const peer = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (request.headers.get("authorization") !== `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`)
      return new Response(null, { status: 401 });
    const p = new URL(request.url).pathname, sessionPath = `/api/session/${context.sessionID}`;
    calls.push(`${request.method} ${p}`);
    if (p === "/api/info") return Response.json({ version: "2.5.0", pid: 42 });
    if (request.method === "POST" && p === "/api/session") return Response.json({ data: { id: context.sessionID } });
    if (request.method === "GET" && p === sessionPath) return Response.json({ data: { id: session.id ?? context.sessionID, title: "fixture",
      parentID: session.parentID, location: { directory: session.directory ?? directory }, time: { created: 1, updated: 1, archived: session.archived } } });
    if (request.method === "POST" && p === `${sessionPath}/prompt`) {
      const prompt = await request.json(); userId = prompt.id;
      return Response.json({ data: { ...prompt, sessionID: context.sessionID, type: "user" } });
    }
    reads++;
    const time = { created: 1 };
    if (p === `${sessionPath}/message/${userId}`) return Response.json({ data: { id: userId, type: "user", text: "test", time } });
    if (p === `${sessionPath}/message/${context.messageID}`) return Response.json({ data: { id: context.messageID, type: "assistant", content: parts, time } });
    return Response.json({ _tag: "MessageNotFoundError", message: "absent", sessionID: context.sessionID, messageID: p.split("/").pop() }, { status: 404 });
  } });
  cleanups.push(() => peer.stop(true));
  return { url: peer.url.origin, pid: 42, username: "opencode", password, isAlive: () => true, parts, calls, reads: () => reads };
}

async function fixture(enabled = true, requiredTools: readonly typeof tools[number][] = tools) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "jw-exclusive-v2-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace"); await mkdir(workspace);
  const config: ServerConfig = { host: "127.0.0.1", port: 0, token: randomUUID(), hostToken: randomUUID(),
    configPath: join(root, "server.json"), workspaces: [{ id: "local", name: "test", path: workspace, preset: "starter", workspaceType: "local" }],
    authorizedRoots: [workspace], readOnly: true, approval: { mode: "manual", timeoutMs: 1000 }, corsOrigins: [],
    startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false };
  const requests: Parameters<NativeActionRequester>[0][] = [];
  const server = await startServer(config, { fileAssistantRoot: join(root, "files"), exclusiveV2Prepare: enabled ? {
    workspaceId: "local", requiredPlugin: { pluginId, tools: requiredTools }, async requestPrepare(req) {
      requests.push(req); return { preview: { kind: req.op }, execution: { secret: "host only" } };
    },
  } : undefined });
  cleanups.push(() => server.stop());
  const post = (p: string, body: unknown, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${server.port}${p}`, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  const client = { authorization: `Bearer ${config.token}` }, host = { "x-jugglework-host-token": config.hostToken };
  const both = { ...client, "x-jugglework-prepare-capability": server.exclusiveV2Prepare?.capability ?? "absent" };
  const registration = server.exclusiveV2Prepare?.registration;
  const report = { pid: 42, directory: workspace, pluginId, tools: requiredTools };
  const attest = (body: unknown = report) => registration!.accept(registration!.credential, body);
  return { config, server, post, client, host, both, requests, workspace, attest, report };
}

test("default server rejects v2 prepare; no HTTP binding endpoint", async () => {
  const f = await fixture(false);
  expect(f.server.exclusiveV2Prepare).toBeUndefined();
  expect((await f.post(path + "im", payload, f.both)).status).toBe(409);
  expect((await f.post("/workspace/local/native-actions/v2/bind", {}, f.host)).status).toBe(404);
});

test("a mismatched process cannot bind; one server's capability cannot authorize another", async () => {
  const first = await fixture(), second = await fixture(), e = engine(second.workspace);
  expect(first.attest()).toBe(true);
  await expect(first.server.exclusiveV2Prepare!.bind({ ...e, pid: e.pid + 1 }, scope)).rejects.toMatchObject({ code: "native_action_plugin_not_ready" });
  expect(e.calls).toEqual([]);
  expect((await first.post(path + "im", payload, first.both)).status).toBe(409);
  expect(second.attest()).toBe(true);
  const turn = await second.server.exclusiveV2Prepare!.bind(e, scope);
  await turn.submit("test");
  expect((await second.post(path + "im", payload, { ...second.client, "x-jugglework-prepare-capability": first.server.exclusiveV2Prepare!.capability })).status).toBe(403);
  expect(e.reads()).toBe(0); expect(second.requests).toEqual([]);
});

test("the product bind burns missing or invalid evidence before touching the private engine", async () => {
  for (const mode of ["missing", "wrong-directory", "partial-tools"] as const) {
    const f = await fixture(), e = engine(f.workspace), binding = f.server.exclusiveV2Prepare!;
    for (const route of ["bind", "registration"])
      expect((await f.post(path.replace(/prepare\/$/, route), f.report, { ...f.both, ...f.host })).status).toBe(404);
    if (mode === "wrong-directory") expect(f.attest({ ...f.report, directory: f.workspace + "/other" })).toBe(false);
    if (mode === "partial-tools") expect(f.attest({ ...f.report, tools: [tools[0]] })).toBe(false);
    await expect(binding.bind(e, scope)).rejects.toMatchObject({ code: "native_action_plugin_not_ready" });
    expect(f.attest()).toBe(false);
    expect((await f.post(path + "im", payload, f.both)).status).toBe(409);
    expect(e.calls).toEqual([]);
    expect(f.requests).toEqual([]);
  }
});

test("product bind rejects incorrectly identified, child, archived and out-of-directory sessions without submitting", async () => {
  for (const fields of [{ id: "ses_other" }, { parentID: "ses_parent" }, { directory: "/other" }, { archived: 1 }]) {
    const f = await fixture(), e = engine(f.workspace, fields);
    expect(f.attest()).toBe(true);
    await expect(f.server.exclusiveV2Prepare!.bind(e, scope)).rejects.toMatchObject(fields.archived
      ? { code: "native_action_turn_unavailable" } : { operation: "read session" });
    expect((await f.post(path + "im", payload, f.both)).status).toBe(409);
    expect(e.calls).toEqual(["GET /api/info", "POST /api/session", `GET /api/session/${context.sessionID}`]);
    expect(f.requests).toEqual([]);
  }
});

test("client plus private capability; exact local workspace, delivered turn, live call and raw arguments", async () => {
  const f = await fixture(true, [tools[0]]), e = engine(f.workspace), binding = f.server.exclusiveV2Prepare!;
  const call = (body: unknown = payload, headers = f.both) => f.post(path + "im", body, headers);
  expect((await call()).status).toBe(409);
  expect(f.attest()).toBe(true);
  const turn = await binding.bind(e, scope);
  expect((await call()).status).toBe(409);
  const submits = await Promise.allSettled([turn.submit("test"), turn.submit("other")]);
  expect(submits.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
  expect(e.calls.filter(call => call.endsWith("/prompt"))).toEqual([`POST /api/session/${context.sessionID}/prompt`]);
  await expect(binding.bind(e, scope)).rejects.toThrow();
  for (const [headers, status] of [[{}, 401], [f.host, 401], [f.client, 403],
    [{ "x-jugglework-prepare-capability": binding.capability }, 401],
    [{ ...f.client, "x-jugglework-prepare-capability": "0".repeat(64) }, 403]] as const)
    expect((await f.post(path + "im", payload, headers)).status).toBe(status);
  expect((await f.post(path.replace("/local/", "/rem_local/") + "im", payload, f.both)).status).toBe(403);
  f.config.workspaces[0]!.workspaceType = "remote";
  expect((await call()).status).toBe(400);
  f.config.workspaces[0]!.workspaceType = "local";
  for (const body of [{ ...payload, scope }, { ...payload, engineUrl: e.url }, { ...payload, context: { ...context, userMessageId: turn.userMessageId } },
    { ...payload, input: { ...im, confirmed: true } }]) expect((await call(body)).status).toBe(400);
  expect(e.reads()).toBe(0);
  for (const fields of [{ sessionID: "ses_other" }, { messageID: "msg_other" }, { messageID: turn.userMessageId }, { id: "call_other" }])
    expect((await call({ ...payload, context: { ...context, ...fields } })).status).toBe(409);
  expect((await call({ ...payload, input: { ...im, to: im.to + " " } })).status).toBe(409);
  const readsBefore = e.reads();
  const unregistered = await f.post(path + "meeting", { context: { ...context, id: "call_meeting" }, input: examples.meeting }, f.both);
  expect(unregistered.status).toBe(409);
  expect((await unregistered.json()).code).toBe("native_action_plugin_not_ready");
  expect(e.reads()).toBe(readsBefore);
  e.parts[0]!.state.status = "completed";
  expect((await call()).status).toBe(409);
  expect(f.requests).toEqual([]);
});

test("all three routes prepare once under frozen scope; only host settles; revocation denies replay", async () => {
  const f = await fixture(), e = engine(f.workspace), hostScope = { ...scope };
  expect(f.attest({ ...f.report, tools: [...tools].reverse() })).toBe(true);
  const turn = await f.server.exclusiveV2Prepare!.bind(e, hostScope);
  hostScope.organizationId = "changed";
  await turn.submit("test");
  for (const [kind, input] of Object.entries(examples)) {
    const body = { input, context: { ...context, id: `call_${kind}` } };
    const run = async () => {
      const response = await f.post(path + kind, body, f.both); expect(response.status).toBe(200);
      return JSON.parse((await response.json()).content);
    };
    const [receipt, duplicate] = await Promise.all([run(), run()]);
    expect(receipt).toEqual(duplicate);
    expect(receipt).toMatchObject({ state: "pending", turnId: turn.userMessageId, preview: { kind: `${kind}.prepare` } });
    expect(receipt.execution).toBeUndefined(); expect(receipt.scope).toBeUndefined();
    const settle = `/workspace/local/native-actions/proposals/${receipt.id}/`, key = { sessionId: turn.sessionId };
    for (const verb of ["claim", "cancel", "complete"]) expect((await f.post(settle + verb, key, f.both)).status).toBe(401);
    if (kind === "calendar") {
      expect(await (await f.post(settle + "cancel", key, f.host)).json()).toMatchObject({ state: "cancelled" });
    } else {
      expect(await (await f.post(settle + "claim", key, f.host)).json()).toMatchObject({ scope, execution: { secret: "host only" } });
      expect((await f.post(settle + "claim", key, f.host)).status).toBe(409);
      expect(await (await f.post(settle + "complete", { ...key, steps: [{ name: "fixture", status: "succeeded" }] }, f.host)).json())
        .toMatchObject({ state: "succeeded" });
    }
  }
  turn.close();
  expect((await f.post(path + "im", payload, f.both)).status).toBe(409);
  expect(f.requests).toEqual([
    { op: "im.prepare", scope, params: im }, { op: "calendar.prepare", scope, params: examples.calendar },
    { op: "meeting.prepare", scope, params: examples.meeting },
  ]);
});
