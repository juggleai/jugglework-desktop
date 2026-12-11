import { afterEach, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createExclusiveV2Prepare } from "./exclusive-v2-prepare.js";
import { NativeActionProposals } from "./proposals.js";

const directory = "/isolated/workspace", tool = "jugglework_prepare_im";
const required = { pluginId: "fixture.plugin", tools: [tool] } as const;
const report = { directory, ...required, pid: 42 };
const scope = { baseUrl: "https://fixture.invalid", userId: "fixture", organizationId: "fixture" };
const unavailable = { code: "native_action_plugin_not_ready" };
const workspace = "fixture-workspace", sessionID = "ses_private";
const input = { to: "group:abc:fixture", text: "Synthetic IM" };
const payload = { input, context: { sessionID, messageID: "msg_assistant", id: "call_fixture" } };
const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

function gate(timeoutMs?: number) {
  const prepares: unknown[] = [], proposals = new NativeActionProposals();
  const result = createExclusiveV2Prepare({ workspaceId: workspace, requiredPlugin: { ...required, timeoutMs }, async requestPrepare(request) {
    prepares.push(request);
    return { preview: { label: "review" }, execution: { fixture: true } };
  } }, proposals, directory);
  cleanups.push(result.host.close);
  return { ...result, registration: result.host.registration, prepares, proposals,
    async prepare(kind: Parameters<typeof result.prepare>[0], body: unknown, id: string, token: string | null) {
      result.authorize(id, token);
      return result.prepare(kind, body);
    } };
}

function engine(testIdentity = { version: "2.5.0", pid: 42 }, location = directory, parentID?: string) {
  const password = randomUUID();
  const requests: string[] = [];
  let alive = true, user: { id: string; text: string; delivery: string } | undefined;
  const peer = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (request.headers.get("authorization") !== `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`)
      return new Response(null, { status: 401 });
    const path = new URL(request.url).pathname;
    requests.push(`${request.method} ${path}`);
    if (path === "/api/info") return Response.json(testIdentity);
    if (request.method === "POST" && path === "/api/session") return Response.json({ data: { id: sessionID } });
    if (request.method === "GET" && path === `/api/session/${sessionID}`)
      return Response.json({ data: { id: sessionID, title: "fixture", parentID, location: { directory: location }, time: { created: 1, updated: 1 } } });
    if (request.method === "POST" && path === `/api/session/${sessionID}/prompt`) {
      user = await request.json();
      return Response.json({ data: { ...user, sessionID, type: "user" } });
    }
    if (user && path === `/api/session/${sessionID}/message/${user.id}`)
      return Response.json({ data: { ...user, type: "user", time: { created: 1 } } });
    if (user && path === `/api/session/${sessionID}/message/${payload.context.messageID}`)
      return Response.json({ data: { id: payload.context.messageID, type: "assistant", time: { created: 1 },
         content: [{ type: "tool", name: tool, id: payload.context.id, state: { status: "running", input } }] } });
    return new Response(null, { status: 404 });
  } });
  cleanups.push(() => { peer.stop(true); });
  return { url: peer.url.origin, pid: 42, username: "opencode", password, isAlive: () => alive, requests,
    stop() { alive = false; peer.stop(true); } };
}

test("healthy engine without proof cannot bind or prepare, even if proof arrives later", async () => {
  const g = gate(), e = engine();
  await expect(g.prepare("im", payload, workspace, g.host.capability)).rejects.toMatchObject(unavailable);
  await expect(g.host.bind(e, scope)).rejects.toMatchObject(unavailable);
  expect(g.registration.accept(g.registration.credential, report)).toBe(false);
  await expect(g.host.bind(e, scope)).rejects.toMatchObject(unavailable);
  expect(e.requests).toEqual([]);
  expect(g.prepares).toEqual([]);
});

test("registration is launch-specific, single-use, and cannot authorize preparation", async () => {
  const g = gate(), other = gate(), e = engine();
  for (const token of [null, "0".repeat(64), other.registration.credential, g.host.capability])
    expect(g.registration.accept(token, report)).toBe(false);
  expect(g.registration.accept(g.registration.credential, report)).toBe(true);
  expect(g.registration.accept(g.registration.credential, report)).toBe(false);
  expect(other.registration.accept(g.registration.credential, report)).toBe(false);
  await expect(g.prepare("im", payload, workspace, g.host.capability)).rejects.toMatchObject(unavailable);
  expect(e.requests).toEqual([]);

  const binding = g.host.bind(e, scope);
  await expect(g.prepare("im", payload, workspace, g.host.capability)).rejects.toMatchObject(unavailable);
  await expect(g.host.bind(e, scope)).rejects.toMatchObject(unavailable);
  const turn = await binding;
  await expect(g.prepare("im", payload, workspace, g.host.capability)).rejects.toMatchObject({ code: "native_action_turn_unavailable" });
  await turn.submit("Review this IM");
  await expect(g.prepare("meeting", payload, workspace, g.host.capability)).rejects.toMatchObject(unavailable);
  await expect(g.prepare("im", payload, workspace, g.registration.credential)).rejects.toMatchObject({ code: "native_action_binding_required" });
  await expect(g.prepare("im", payload, "other-workspace", g.host.capability)).rejects.toMatchObject({ code: "native_action_binding_required" });
  expect(g.prepares).toEqual([]);
  const result = await g.prepare("im", payload, workspace, g.host.capability);
  expect(JSON.parse(result.content)).toMatchObject({ state: "pending", turnId: turn.userMessageId });
  expect(g.prepares).toHaveLength(1);
  turn.close();
  await expect(g.prepare("im", payload, workspace, g.host.capability)).rejects.toMatchObject(unavailable);
  expect(g.proposals.listForSession(workspace, sessionID).map(p => p.state)).toEqual(["pending"]);
});

test("authenticated reports for the wrong directory, plugin or tool invalidate the launch", async () => {
  const e = engine();
  for (const fields of [{ directory: "/other" }, { pluginId: "other" }, { tools: [] }, { tools: ["jugglework_prepare_calendar"] },
    { tools: [tool, "jugglework_prepare_calendar"] }, { tools: [tool, tool] }, { extra: true }]) {
    const g = gate();
    expect(g.registration.accept(g.registration.credential, { ...report, ...fields })).toBe(false);
    expect(g.registration.accept(g.registration.credential, report)).toBe(false);
    await expect(g.host.bind(e, scope)).rejects.toMatchObject(unavailable);
  }
  expect(e.requests).toEqual([]);
});

test("proof cannot substitute for matching launch PID and authenticated engine identity", async () => {
  const g = gate(), e = engine();
  expect(g.registration.accept(g.registration.credential, { ...report, pid: 41 })).toBe(true);
  await expect(g.host.bind(e, scope)).rejects.toMatchObject(unavailable);
  expect(e.requests).toEqual([]);

  for (const wrong of [{ version: "2.5.1", pid: 42 }, { version: "2.5.0", pid: 41 }]) {
    const active = gate(), peer = engine(wrong);
    expect(active.registration.accept(active.registration.credential, report)).toBe(true);
    await expect(active.host.bind(peer, scope)).rejects.toMatchObject({ code: "native_action_turn_unavailable" });
    expect(peer.requests).toEqual(["GET /api/info"]);
  }
});

test("expired registration cannot be recorded or used to create a session", async () => {
  const clock = spyOn(performance, "now").mockReturnValue(0);
  cleanups.push(() => clock.mockRestore());
  const expired = gate(50), accepted = gate(50), e = engine();
  expect(accepted.registration.accept(accepted.registration.credential, report)).toBe(true);
  clock.mockReturnValue(51);
  expect(expired.registration.accept(expired.registration.credential, report)).toBe(false);
  for (const g of [expired, accepted]) await expect(g.host.bind(e, scope)).rejects.toMatchObject(unavailable);
  expect(e.requests).toEqual([]);
});

test("expired evidence after bind cannot admit the first input", async () => {
  const clock = spyOn(performance, "now").mockReturnValue(0);
  cleanups.push(() => clock.mockRestore());
  const g = gate(50), e = engine();
  expect(g.registration.accept(g.registration.credential, report)).toBe(true);
  const turn = await g.host.bind(e, scope);
  clock.mockReturnValue(51);
  await expect(turn.submit("Review this IM")).rejects.toMatchObject(unavailable);
  await expect(g.prepare("im", payload, workspace, g.host.capability)).rejects.toMatchObject(unavailable);
  expect(e.requests).toEqual(["GET /api/info", "POST /api/session", `GET /api/session/${sessionID}`]);
});

test("a newly created session outside the proven directory or with a parent cannot admit a prompt", async () => {
  for (const e of [engine(undefined, "/other/workspace"), engine(undefined, directory, "ses_parent")]) {
    const g = gate();
    expect(g.registration.accept(g.registration.credential, report)).toBe(true);
    await expect(g.host.bind(e, scope)).rejects.toMatchObject({ operation: "read session" });
    await expect(g.prepare("im", payload, workspace, g.host.capability)).rejects.toMatchObject(unavailable);
    expect(e.requests).toEqual(["GET /api/info", "POST /api/session", `GET /api/session/${sessionID}`]);
  }
});

test("candidate exit after binding revokes prompt admission and preparation", async () => {
  const g = gate(), e = engine();
  expect(g.registration.accept(g.registration.credential, report)).toBe(true);
  const turn = await g.host.bind(e, scope);
  e.stop();
  await expect(turn.submit("Review this IM")).rejects.toMatchObject(unavailable);
  await expect(g.prepare("im", payload, workspace, g.host.capability)).rejects.toMatchObject(unavailable);
  expect(e.requests).toEqual(["GET /api/info", "POST /api/session", `GET /api/session/${sessionID}`]);
  expect(g.prepares).toEqual([]);
});
