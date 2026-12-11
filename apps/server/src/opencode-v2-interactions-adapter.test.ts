import { expect, test } from "bun:test";
import { createInteractionResolutionCoordinator } from "./interaction-resolution-coordinator.js";
import { createOpencodeV2InteractionTransport } from "./opencode-v2-interactions.js";
import { createOpencodeV2InteractionAdapter } from "./opencode-v2-interactions-adapter.js";

const directory = "/fixture/workspace";
const location = { directory };
const root = { id: "ses_root", location }, child = { id: "ses_child", parentID: root.id, location };
const permission = { id: "per_one", sessionID: child.id, action: "read", resources: ["fixture.txt"] };
const form = { id: "frm_one", sessionID: child.id, title: "Questions", fields: [
  { key: "q0", type: "string", title: "Name", description: "Which name?" },
  { key: "q1", type: "multiselect", options: [{ label: "A", value: "A" }, { label: "B", value: "B" }] },
] };
const remote = { origin: "remote-control" as const, commandCorrelationId: "cmd", rootSessionId: root.id };
const allow = { ...remote, response: "allow_once" as const };
const local = { origin: "local-renderer" as const, commandCorrelationId: null };
const answers = [{ questionId: "q1", values: ["B", "A"] }, { questionId: "q0", values: ["name"] }];
const payload = (data: unknown) => Response.json({ data });
const done = () => new Response(null, { status: 204 });

function fixture(handle: (path: string, req: Request) => Response | Promise<Response> | undefined, allowed = true) {
  const calls: Request[] = [];
  const transport = createOpencodeV2InteractionTransport({ url: "http://127.0.0.1", username: "fixture", password: "fixture", fetch: async (url, init) => {
    const req = new Request(url, init), { pathname, searchParams } = new URL(req.url);
    calls.push(req);
    const response = await handle(pathname, req);
    if (response) return response;
    if (pathname === "/api/session" && req.method === "GET") {
      if (searchParams.get("directory") === directory) return Response.json({ data: [root, { id: "ses_other", location }], cursor: { next: "+next&" } });
      if ([...searchParams].length === 1 && searchParams.get("cursor") === "+next&") return Response.json({ data: [child], cursor: {} });
    }
    throw new Error(`Unexpected fixture request ${pathname}`);
  } });
  const resolutions = createInteractionResolutionCoordinator();
  const ceiling: unknown[] = [];
  const adapter = createOpencodeV2InteractionAdapter({ workspaceId: "ws", directory, transport, resolutions, ownsRoot: id => id === root.id,
    evaluatePermissionCeiling: async (ws, pending) => { ceiling.push([ws, pending]); return { allowed }; },
  });
  return { adapter, calls, resolutions, ceiling, transport };
}

test("paged workspace root snapshot projects only owned descendants; exact child does not expand", async () => {
  const { adapter, calls } = fixture(path => {
    if (path.endsWith("/permission")) return payload(path.includes(child.id) ? [permission] : []);
    if (path.endsWith("/form")) return payload(path.includes(child.id) ? [form] : []);
  });
  const owner = { targetSessionId: child.id, parentSessionId: root.id, rootSessionId: root.id, ancestryPath: [root.id, child.id] };
  expect(await adapter.snapshot(root.id, true)).toMatchObject({ includeDescendants: true, permissions: [{ ...permission, ...owner }],
    questions: [{ id: form.id, ...owner, questions: [{ id: "q0", question: "Which name?", custom: true }, { id: "q1", multiple: true, custom: false }] }] });
  expect(calls.some(req => req.url.includes("ses_other"))).toBe(false);
  expect((await adapter.snapshot(root.id, false)).permissions).toEqual([]);
  expect((await adapter.snapshot(child.id, false)).questions).toHaveLength(1);
  await expect(adapter.snapshot(child.id, true)).rejects.toMatchObject({ code: "session_not_root" });
});

test("rejects wrong remote root, cross-directory ancestry and a permission returned under the wrong owner before writing", async () => {
  let mismatch = false;
  const { adapter, calls, ceiling } = fixture(path => {
    if (path === "/api/session" && mismatch) return Response.json({ data: [root, { ...child, location: { directory: "/other" } }], cursor: {} });
    if (path === `/api/session/${root.id}/permission/${permission.id}`) return payload(permission);
  });
  for (const rootSessionId of [child.id, "ses_other"]) {
    await expect(adapter.replyPermission(child.id, permission.id, { ...allow, rootSessionId })).rejects.toMatchObject({ code: "interaction_not_found" });
  }
  expect(calls.every(r => new URL(r.url).pathname === "/api/session")).toBe(true);
  await expect(adapter.replyPermission(root.id, permission.id, allow)).rejects.toMatchObject({ code: "invalid_response" });
  mismatch = true;
  await expect(adapter.replyPermission(child.id, permission.id, allow)).rejects.toMatchObject({ code: "invalid_response" });
  expect(ceiling).toEqual([]);
  expect(calls.every(r => r.method === "GET")).toBe(true);
});

test("a policy denial or local always never consumes the decision; reject targets only the exact child", async () => {
  const path = `/api/session/${child.id}/permission/${permission.id}`;
  const { adapter, calls, ceiling } = fixture(p => p === path ? payload(permission) : p === `${path}/reply` ? done() : undefined, false);
  await expect(adapter.replyPermission(child.id, permission.id, { ...local, response: "always" })).rejects.toMatchObject({ code: "unsupported_permission_response" });
  await expect(adapter.replyPermission(child.id, permission.id, allow)).rejects.toMatchObject({ code: "permission_policy_blocked" });
  expect(ceiling).toEqual([["ws", { ...permission, protocol: "v2" }]]);
  expect(await adapter.replyPermission(child.id, permission.id, { ...local, response: "reject" })).toEqual({ interactionId: permission.id, status: "resolved" });
  const writes = calls.filter(req => req.method !== "GET");
  expect(writes.map(req => new URL(req.url).pathname)).toEqual([`${path}/reply`]);
  expect(await writes[0]!.json()).toEqual({ decision: "reject" });
});

test("a partial or ambiguous snapshot cannot authorize a write", async () => {
  const { adapter, calls } = fixture(path => path === "/api/session" ? Response.json({ data: [root], cursor: { next: "same" } }) : undefined);
  await expect(adapter.replyPermission(child.id, permission.id, allow)).rejects.toMatchObject({ code: "invalid_response" });
  expect(calls.map(req => [req.method, new URL(req.url).pathname])).toEqual([["GET", "/api/session"], ["GET", "/api/session"]]);
  const duplicate = fixture(path => path.endsWith("/permission") ? payload([permission, { ...permission, action: "write" }])
    : path.endsWith("/form") ? payload([]) : undefined);
  await expect(duplicate.adapter.snapshot(child.id, false)).rejects.toMatchObject({ code: "invalid_response" });
});

test.each(["lost", 404, 500, 200, 204] as const)("two windows and a later retry share one permission write (%s)", async outcome => {
  const started = Promise.withResolvers<void>(), reply = Promise.withResolvers<Response>();
  const { adapter, calls, resolutions } = fixture(path => {
    if (path.endsWith("/permission/per_one")) return payload(permission);
    if (path.endsWith("/reply")) { started.resolve(); return reply.promise; }
  });
  const first = adapter.replyPermission(child.id, permission.id, allow);
  await started.promise;
  const retry = () => adapter.replyPermission(child.id, permission.id, { ...local, response: "reject" });
  await expect(retry()).rejects.toMatchObject({ code: "already_resolved" });
  if (outcome === "lost") reply.reject(new Error("lost after dispatch"));
  else reply.resolve(new Response(null, { status: outcome }));
  if (outcome === 204) await expect(first).resolves.toEqual({ interactionId: permission.id, status: "resolved" });
  else await expect(first).rejects.toMatchObject({ code: "outcome_unconfirmed" });
  expect(resolutions.status({ workspaceId: "ws", sessionId: child.id, kind: "permission", interactionId: permission.id })).toBe(outcome === 204 ? "resolved" : "reserved");
  await expect(retry()).rejects.toMatchObject({ code: "already_resolved" });
  expect(calls.filter(req => req.method !== "GET").map(req => new URL(req.url).pathname)).toEqual([`/api/session/${child.id}/permission/per_one/reply`]);
});

test("uses fresh pending form state and stable field keys; invalid or unrepresentable forms do not consume the reply", async () => {
  let current: unknown = { ...form, state: { status: "cancelled" } };
  const { adapter, calls } = fixture(path => path.endsWith("/form/frm_one") ? payload(current) : path.endsWith("/reply") ? done() : undefined);
  const submit = (input = answers) => adapter.replyQuestion(child.id, form.id, { ...remote, answers: input });
  await expect(submit()).rejects.toMatchObject({ code: "already_resolved" });
  for (const fields of [[{ key: "link", type: "external" }], [{ ...form.fields[0], hidden: true }], [form.fields[0], form.fields[0]]]) {
    current = { ...form, fields, state: { status: "pending" } };
    await expect(submit()).rejects.toMatchObject({ code: "opencode_snapshot_incomplete" });
  }
  current = { ...form, state: { status: "pending" } };
  for (const invalid of [[answers[0]!], [answers[0]!, answers[0]!], [{ questionId: "q1", values: ["X"] }, answers[1]!]]) {
    await expect(submit(invalid)).rejects.toMatchObject({ code: "invalid_question_answers" });
  }
  expect(await submit()).toEqual({ interactionId: form.id, status: "resolved" });
  const writes = calls.filter(req => req.method !== "GET");
  expect(writes.map(req => new URL(req.url).pathname)).toEqual([`/api/session/${child.id}/form/frm_one/reply`]);
  expect(await writes[0]!.json()).toEqual({ answer: { q0: "name", q1: ["B", "A"] } });
});
