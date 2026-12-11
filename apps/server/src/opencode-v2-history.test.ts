import { describe, expect, test } from "bun:test";
import { createOpencodeV2HistoryTransport, V2HistoryProtocolError, type V2HistoryQuery } from "./opencode-v2-history.js";

const sessionID = "ses_history";
const path = `/sidecar/api/session/${sessionID}/message`;
const user = { id: "msg_z", type: "user" as const, text: "First request", time: { created: 300 } };
const laterUser = { ...user, id: "msg_a", text: "Second request", time: { created: 100 } };
const assistant = {
  id: "msg_reply", type: "assistant" as const, agent: "build", model: { providerID: "test", id: "test" },
  time: { created: 400, completed: 500 }, content: [{ type: "text", text: "Reply" }],
};

function transportWith(respond: (request: Request) => Response | Promise<Response>) {
  return createOpencodeV2HistoryTransport({
    url: "http://127.0.0.1:56789/sidecar/",
    username: "opencode",
    password: "test-password",
    fetch: (async (url, init) => respond(new Request(url, init))) as typeof fetch,
  });
}

describe("OpenCode v2.5.0 history transport", () => {
  test("uses authenticated GET and preserves flat transcript payloads and upstream order", async () => {
    const data = [user, assistant, laterUser];
    const transport = transportWith((request) => {
      expect(request.url).toBe(`http://127.0.0.1:56789${path}?order=asc&limit=3`);
      expect(request.method).toBe("GET");
      expect(request.redirect).toBe("error");
      expect(request.body).toBeNull();
      expect(request.headers.get("accept")).toBe("application/json");
      expect(request.headers.get("authorization")).toBe(`Basic ${Buffer.from("opencode:test-password").toString("base64")}`);
      return Response.json({ data, cursor: { previous: "opaque-start", next: "opaque-end" } });
    });
    await expect(transport.list(sessionID, { order: "asc", limit: 3 })).resolves.toEqual({
      data, cursor: { previous: "opaque-start", next: "opaque-end" },
    });
  });

  test("follows both opaque cursors with the same filter, including the empty page after the last item", async () => {
    const next = "next+/=&?雪";
    const previous = "prev+/=&?雪";
    const end = "next-after-last";
    const transport = transportWith((request) => {
      const url = new URL(request.url);
      expect(url.pathname).toBe(path);
      expect(url.searchParams.get("limit")).toBe("1");
      expect(url.searchParams.get("type")).toBe("user");
      const cursor = url.searchParams.get("cursor");
      expect(url.searchParams.get("order")).toBe(cursor === null ? "desc" : null);
      if (cursor === null || cursor === previous) return Response.json({ data: [laterUser], cursor: { next } });
      if (cursor === next) return Response.json({ data: [user], cursor: { previous, next: end } });
      expect(cursor).toBe(end);
      return Response.json({ data: [], cursor: {} });
    });
    const query = { type: "user", limit: 1 } as const;
    const first = await transport.list(sessionID, { ...query, order: "desc" });
    const second = await transport.list(sessionID, { ...query, cursor: first.cursor.next! });
    expect(second.data).toEqual([user]);
    await expect(transport.list(sessionID, { ...query, cursor: second.cursor.previous! })).resolves.toEqual(first);
    await expect(transport.list(sessionID, { ...query, cursor: second.cursor.next! })).resolves.toEqual({ data: [], cursor: {} });
  });

  test("rejects invalid pagination options before sending a request", async () => {
    const respond = () => { throw new Error("unexpected request"); };
    const transport = transportWith(respond);
    for (const limit of [0, 201, 2.5]) await expect(transport.list(sessionID, { limit })).rejects.toBeInstanceOf(RangeError);
    await expect(transport.list(sessionID, { cursor: "" })).rejects.toBeInstanceOf(TypeError);
    await expect(transport.list(sessionID, { cursor: "opaque", order: "asc" } as unknown as V2HistoryQuery)).rejects.toBeInstanceOf(TypeError);
  });

  test("distinguishes a successful empty page from a missing session", async () => {
    const empty = transportWith(() => Response.json({ data: [], cursor: { previous: null, next: null } }));
    await expect(empty.list(sessionID)).resolves.toEqual({ data: [], cursor: {} });
    const missing = transportWith(() => Response.json({ _tag: "SessionNotFoundError", sessionID, message: "not found" }, { status: 404 }));
    await expect(missing.list(sessionID)).rejects.toMatchObject({ code: "http_error", status: 404 });
  });

  test.each([
    [{ info: user, parts: [] }],
    { data: [] },
    { data: [], cursor: { next: 42 } },
    { data: [], cursor: [] },
    { data: [user, null], cursor: {} },
    { data: [{ id: user.id, type: "user", sessionID, delivery: "queue", time: user.time }], cursor: {} },
  ].map((body) => [body]))("rejects malformed history payload %#", async (body) => {
    await expect(transportWith(() => Response.json(body)).list(sessionID)).rejects.toMatchObject({ code: "invalid_response", status: 200 });
  });

  test("looks up exactly one transcript message without sending or replaying a prompt", async () => {
    const encodedID = "msg_+/雪?#";
    const message = { ...user, id: encodedID };
    let requests = 0;
    const transport = transportWith((request) => {
      requests++;
      expect(request.method).toBe("GET");
      expect(new URL(request.url).pathname).toBe("/sidecar/api/session/ses_%2Fhistory/message/msg_%2B%2F%E9%9B%AA%3F%23");
      expect(new URL(request.url).search).toBe("");
      return Response.json({ data: message });
    });
    await expect(transport.lookupMessage("ses_/history", encodedID)).resolves.toEqual(message);
    expect(requests).toBe(1);
  });

  test("only a matching MessageNotFoundError counts as no transcript result", async () => {
    const miss = { _tag: "MessageNotFoundError", sessionID, messageID: user.id, message: "not found" };
    const lookup = (body: unknown) => transportWith(() => Response.json(body, { status: 404 })).lookupMessage(sessionID, user.id);
    await expect(lookup(miss)).resolves.toBeUndefined();
    for (const body of [
      { _tag: "SessionNotFoundError", sessionID, message: "not found" },
      { ...miss, sessionID: "ses_other" },
      { ...miss, messageID: "msg_other" },
      {},
    ]) {
      await expect(lookup(body)).rejects.toMatchObject({ code: "http_error", status: 404 });
    }
  });

  test("rejects malformed lookup successes, mismatched IDs, and unexpected statuses", async () => {
    const lookup = (respond: () => Response) => transportWith(respond).lookupMessage(sessionID, user.id);
    for (const respond of [
      () => new Response("not JSON"),
      () => Response.json({ data: null }),
      () => Response.json({ data: laterUser }),
    ]) await expect(lookup(respond)).rejects.toMatchObject({ code: "invalid_response", status: 200 });
    for (const status of [204, 401, 500]) {
      await expect(lookup(() => new Response(null, { status }))).rejects.toMatchObject({ code: "http_error", status });
    }
  });

  test("propagates caller cancellation without retrying or leaking request details", async () => {
    const controller = new AbortController();
    let requests = 0;
    const transport = transportWith(async (request) => {
      requests++;
      await new Promise<void>((resolve) => request.signal.addEventListener("abort", () => resolve(), { once: true }));
      throw new Error("private request details");
    });
    const read = transport.lookupMessage(sessionID, user.id, controller.signal);
    controller.abort();
    await expect(read).rejects.toBeInstanceOf(V2HistoryProtocolError);
    await expect(read).rejects.toMatchObject({ code: "request_failed", message: "OpenCode v2 look up message: request failed" });
    expect(requests).toBe(1);
  });
});
