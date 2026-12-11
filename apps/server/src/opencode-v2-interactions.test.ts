import { describe, expect, test } from "bun:test";
import { createOpencodeV2InteractionTransport, type V2PermissionDecision } from "./opencode-v2-interactions.js";

function setup(handler: (request: Request) => Response | Promise<Response>) {
  const calls: Request[] = [];
  const transport = createOpencodeV2InteractionTransport({
    url: "http://127.0.0.1:56789/",
    username: "opencode",
    password: "test-password",
    fetch: async (input, init) => {
      const request = new Request(input, init);
      calls.push(request);
      return handler(request);
    },
  });
  return { transport, calls };
}

const childPermission = { sessionID: "ses_child", id: "per_1", action: "read", resources: ["notes.txt"], save: ["*.txt"] };
const childForm = { sessionID: "ses_child", id: "frm_1", title: "Options", fields: [{ key: "name", type: "string" as const, required: true }] };
const answer = { name: "中文", include: false, limit: 3, choices: ["x", "y"] };

describe("OpenCode v2.5.0 native interaction transport", () => {
  test("reads child interactions independently of the parent and preserves native fields", async () => {
    const { transport, calls } = setup((req) => {
      switch (new URL(req.url).pathname) {
        case "/api/session/ses_parent/permission":
        case "/api/session/ses_parent/form": return Response.json({ data: [] });
        case "/api/session/ses_child/permission": return Response.json({ data: [childPermission] });
        case "/api/session/ses_child/form": return Response.json({ data: [childForm] });
        case "/api/session/ses_child/permission/per_1": return Response.json({ data: childPermission });
        case "/api/session/ses_child/form/frm_1": return Response.json({ data: { ...childForm, state: { status: "pending" } } });
        default: return new Response(null, { status: 404 });
      }
    });
    expect(await transport.listPermissions("ses_parent")).toEqual([]);
    expect(await transport.listForms("ses_parent")).toEqual([]);
    expect(await transport.listPermissions("ses_child")).toEqual([childPermission]);
    expect(await transport.listForms("ses_child")).toEqual([childForm]);
    expect(await transport.getPermission(childPermission)).toEqual(childPermission);
    expect(await transport.getForm(childForm)).toEqual({ ...childForm, state: { status: "pending" } });
    expect(calls.every((req) => req.method === "GET" && req.body === null)).toBe(true);
  });

  test("rejects cross-owner lists and detail responses for the wrong scoped ID", async () => {
    const { transport } = setup((req) => {
      switch (new URL(req.url).pathname) {
        case "/api/session/ses_parent/permission": return Response.json({ data: [childPermission] });
        case "/api/session/ses_parent/form": return Response.json({ data: [childForm] });
        case "/api/session/ses_parent/permission/per_1": return Response.json({ data: childPermission });
        default: return Response.json({ data: { ...childForm, id: "frm_other", state: { status: "pending" } } });
      }
    });
    await expect(transport.listPermissions("ses_parent")).rejects.toMatchObject({ code: "invalid_response" });
    await expect(transport.listForms("ses_parent")).rejects.toMatchObject({ code: "invalid_response" });
    await expect(transport.getPermission({ ...childPermission, sessionID: "ses_parent" })).rejects.toMatchObject({ code: "invalid_response" });
    await expect(transport.getForm(childForm)).rejects.toMatchObject({ code: "invalid_response" });
  });

  test("uses only the exact owning session in writes, without falling back to its child", async () => {
    const { transport, calls } = setup((req) => new Response(null, { status: req.url.includes("ses_child") ? 204 : 404 }));
    await expect(transport.replyPermission({ ...childPermission, sessionID: "ses_parent" }, "once")).rejects.toMatchObject({ status: 404 });
    await expect(transport.cancelForm({ ...childForm, sessionID: "ses_parent" })).rejects.toMatchObject({ status: 404 });
    await transport.replyPermission(childPermission, "once");
    await transport.cancelForm(childForm);
    expect(calls.map((req) => `${req.method} ${new URL(req.url).pathname}`)).toEqual([
      "POST /api/session/ses_parent/permission/per_1/reply",
      "DELETE /api/session/ses_parent/form/frm_1",
      "POST /api/session/ses_child/permission/per_1/reply",
      "DELETE /api/session/ses_child/form/frm_1",
    ]);
  });

  test("rejects persistent approval at runtime without consuming the one-time decision", async () => {
    const { transport, calls } = setup(() => new Response(null, { status: 204 }));
    await expect(transport.replyPermission(childPermission, "always" as V2PermissionDecision)).rejects.toMatchObject({ code: "invalid_input" });
    expect(calls).toHaveLength(0);
    await transport.replyPermission(childPermission, "once");
    await transport.replyPermission({ ...childPermission, id: "per_other" }, "reject", "Please stop");
    expect(await calls[0]!.json()).toEqual({ decision: "once" });
    expect(await calls[1]!.json()).toEqual({ decision: "reject", message: "Please stop" });
    await expect(transport.replyPermission(childPermission, "reject")).rejects.toMatchObject({ code: "already_attempted" });
    expect(calls).toHaveLength(2);
  });

  test("uses the native form answer map and encodes a cancellation reason in the query only", async () => {
    const { transport, calls } = setup(() => new Response(null, { status: 204 }));
    await transport.replyForm({ sessionID: "ses_child/isolated", id: "frm_one?two#three" }, answer);
    const reason = "取消 & 不发送?";
    await transport.cancelForm(childForm, reason);
    expect(calls[0]!.method).toBe("POST");
    expect(new URL(calls[0]!.url).pathname).toBe("/api/session/ses_child%2Fisolated/form/frm_one%3Ftwo%23three/reply");
    expect(calls[0]!.headers.get("content-type")).toBe("application/json");
    expect(calls[0]!.headers.get("authorization")).toBe(`Basic ${Buffer.from("opencode:test-password").toString("base64")}`);
    expect(calls[0]!.redirect).toBe("error");
    expect(await calls[0]!.json()).toEqual({ answer });
    expect(calls[1]!.method).toBe("DELETE");
    expect(new URL(calls[1]!.url).pathname).toBe("/api/session/ses_child/form/frm_1");
    expect([...new URL(calls[1]!.url).searchParams]).toEqual([["message", reason]]);
    expect(calls[1]!.body).toBeNull();
  });

  test("form reply and cancel share a reservation even while the first request is in flight", async () => {
    const response = Promise.withResolvers<Response>();
    const { transport, calls } = setup(() => response.promise);
    const pending = transport.replyForm(childForm, answer);
    await expect(transport.cancelForm(childForm)).rejects.toMatchObject({ code: "already_attempted" });
    response.resolve(new Response(null, { status: 204 }));
    await pending;
    await expect(transport.replyForm(childForm, answer)).rejects.toMatchObject({ code: "already_attempted" });
    expect(calls).toHaveLength(1);
  });

  test.each([400, 401, 404, 409, 422, 500, 307, 200])("does not resend or fall back after HTTP %i", async (status) => {
    const { transport, calls } = setup(() => new Response("private upstream details", { status }));
    await expect(transport.replyForm(childForm, answer)).rejects.toMatchObject({
      status, code: "http_error", message: `OpenCode v2 reply to form: HTTP ${status}`,
    });
    await expect(transport.cancelForm(childForm)).rejects.toMatchObject({ code: "already_attempted" });
    expect(calls.map((req) => `${req.method} ${new URL(req.url).pathname}`)).toEqual(["POST /api/session/ses_child/form/frm_1/reply"]);
  });

  test("reconciles a lost write response by reading form state without clearing the write guard", async () => {
    const { transport, calls } = setup((req) => {
      if (req.method === "POST") throw new Error("private transport details");
      return Response.json({ data: { ...childForm, state: { status: "answered", answer } } });
    });
    await expect(transport.replyForm(childForm, answer)).rejects.toMatchObject({ code: "unconfirmed", message: "OpenCode v2 reply to form: unconfirmed" });
    expect((await transport.getForm(childForm)).state).toEqual({ status: "answered", answer });
    await expect(transport.replyForm(childForm, answer)).rejects.toMatchObject({ code: "already_attempted" });
    expect(calls.map((req) => req.method)).toEqual(["POST", "GET"]);
  });

  test("fails closed for legacy or global IDs and malformed answers", async () => {
    const { transport, calls } = setup(() => new Response(null, { status: 204 }));
    await expect(transport.cancelForm({ ...childForm, sessionID: "global" })).rejects.toMatchObject({ code: "invalid_scope" });
    await expect(transport.replyForm({ ...childForm, id: "que_old" }, answer)).rejects.toMatchObject({ code: "invalid_scope" });
    await expect(transport.replyForm(childForm, { limit: Infinity })).rejects.toMatchObject({ code: "invalid_input" });
    expect(calls).toHaveLength(0);
  });
});
