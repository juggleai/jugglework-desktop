import { afterEach, describe, expect, test } from "bun:test";

import { createJuggleWorkServerClient } from "../src/app/lib/jugglework-server";
import { createClient } from "../src/app/lib/opencode";

const originalFetch = globalThis.fetch;
const message = {
  info: { id: "msg", sessionID: "session", role: "assistant", time: { created: 1 } },
  parts: [{ id: "part", sessionID: "session", messageID: "msg", type: "text", text: "reply" }],
};
const snapshot = { session: { id: "session", directory: "/fixture" }, messages: [message], todos: [] };
const baseUrl = "https://worker.example.test";

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("session history clients", () => {
  test("reads the normalized candidate and legacy snapshot envelopes without changing optional metadata", async () => {
    const client = createJuggleWorkServerClient({ baseUrl });
    const modelPreference = { workspaceId: "workspace", sessionId: "session", revision: 0, mode: "auto", model: null, updatedAt: 0 };
    for (const item of [
      { ...snapshot, status: { type: "busy" }, messagePage: { hasOlder: true, olderCursor: "opaque+/==" }, modelPreference },
      { ...snapshot, status: { type: "idle" }, messagePage: { hasOlder: false, olderCursor: null }, modelPreference },
      { ...snapshot, status: { type: "retry", attempt: 2, message: "try later", next: 123 } },
    ]) {
      globalThis.fetch = (async input => {
        expect(String(input)).toBe(`${baseUrl}/workspace/workspace/sessions/session/snapshot?limit=140`);
        return Response.json({ item });
      }) as typeof fetch;
      expect(await client.getSessionSnapshot("workspace", "session", { limit: 140 })).toEqual({ item });
    }
  });

  test("rejects mis-scoped transcripts and invalid snapshot status or page pairs", async () => {
    const client = createJuggleWorkServerClient({ baseUrl });
    for (const messages of [
      [{ ...message, info: { ...message.info, sessionID: "other" } }],
      [{ ...message, parts: [{ ...message.parts[0], sessionID: "other" }] }],
      [{ ...message, parts: [{ ...message.parts[0], messageID: "other" }] }],
    ]) {
      globalThis.fetch = (async input => Response.json(String(input).endsWith("/messages")
        ? { items: messages }
        : { item: { ...snapshot, messages, status: { type: "idle" } } })) as typeof fetch;
      await expect(client.getSessionSnapshot("workspace", "session")).rejects.toThrow("transcript scope mismatch");
      await expect(client.getSessionMessages("workspace", "session")).rejects.toThrow("transcript scope mismatch");
    }
    globalThis.fetch = (async () => Response.json({ item: { ...snapshot, session: { id: "other" } } })) as typeof fetch;
    await expect(client.getSessionSnapshot("workspace", "session")).rejects.toThrow("snapshot scope mismatch");
    for (const status of [undefined, { type: "running" }, { type: "retry", attempt: 1 }]) {
      globalThis.fetch = (async () => Response.json({ item: { ...snapshot, status } })) as typeof fetch;
      await expect(client.getSessionSnapshot("workspace", "session")).rejects.toThrow("snapshot status");
    }
    for (const page of [{ hasOlder: true, olderCursor: null }, { hasOlder: true, olderCursor: "" }, { hasOlder: false, olderCursor: "opaque" }]) {
      globalThis.fetch = (async input => Response.json(String(input).endsWith("/messages")
        ? { items: [], page }
        : { item: { ...snapshot, status: { type: "idle" }, messagePage: page } })) as typeof fetch;
      await expect(client.getSessionSnapshot("workspace", "session")).rejects.toThrow("history page");
      await expect(client.getSessionMessages("workspace", "session")).rejects.toThrow("history page");
    }
  });

  test("server client sends an opaque before cursor and forwards cancellation", async () => {
    let request: Request | undefined;
    let complete!: () => void;
    globalThis.fetch = ((input, init) => {
      request = input instanceof Request ? input : new Request(input, init);
      return new Promise<Response>((resolve, reject) => {
        complete = () => resolve(Response.json({ items: [], page: { olderCursor: null, hasOlder: false } }));
        request!.signal.addEventListener("abort", () => reject(request!.signal.reason), { once: true });
      });
    }) as typeof fetch;
    const controller = new AbortController();

    const pending = createJuggleWorkServerClient({ baseUrl: "https://worker.example.test" })
      .getSessionMessages("workspace", "session", { limit: 100, before: "opaque+/cursor==", signal: controller.signal });

    expect(new URL(request!.url).searchParams.get("before")).toBe("opaque+/cursor==");
    expect(new URL(request!.url).searchParams.get("limit")).toBe("100");
    controller.abort();
    expect(request!.signal.aborted).toBe(true);
    await expect(pending).rejects.toBeDefined();
    complete();
  });

  test("mounted OpenCode adapter preserves before and X-Next-Cursor metadata", async () => {
    globalThis.fetch = (async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      expect(url.pathname).toBe("/workspace/workspace-1/sessions/session-1/messages");
      expect(url.searchParams.get("before")).toBe("opaque cursor");
      expect(url.searchParams.get("limit")).toBe("100");
      return Response.json({ items: [{ ...message, info: { ...message.info, sessionID: "session-1" },
        parts: [{ ...message.parts[0], sessionID: "session-1" }] }], page: { olderCursor: "next cursor", hasOlder: true } });
    }) as typeof fetch;
    const client = createClient("https://worker.example.test/workspace/workspace-1/opencode", undefined, {
      mode: "jugglework",
      token: "renderer-token",
    });

    const result = await client.session.messages({ sessionID: "session-1", limit: 100, before: "opaque cursor" } as never);

    expect(result.data?.map(({ info }) => info.id)).toEqual(["msg"]);
    expect(result.response.headers.get("X-Next-Cursor")).toBe("next cursor");
  });

  test("mounted SDK reads unpaged workers and retains the legacy route fallback", async () => {
    const client = createClient(`${baseUrl}/workspace/workspace/opencode`, undefined, { mode: "jugglework", token: "fixture" });
    const calls: string[] = [];
    let productUnsupported = false;
    globalThis.fetch = (async input => {
      const pathname = new URL(input instanceof Request ? input.url : String(input)).pathname;
      calls.push(pathname);
      if (pathname.endsWith("/sessions/session/messages")) {
        return productUnsupported ? Response.json({ code: "not_found" }, { status: 404 }) : Response.json({ items: [message] });
      }
      expect(pathname).toBe("/workspace/workspace/opencode/session/session/message");
      return Response.json([message], { headers: { "X-Next-Cursor": "legacy cursor" } });
    }) as typeof fetch;
    const unpaged = await client.session.messages({ sessionID: "session" });
    expect(unpaged.data).toEqual([message]);
    expect(unpaged.response.headers.get("X-Next-Cursor")).toBeNull();
    expect(calls).toEqual(["/workspace/workspace/sessions/session/messages"]);
    productUnsupported = true;
    const fallback = await client.session.messages({ sessionID: "session" });
    expect(fallback.data).toEqual([message]);
    expect(fallback.response.headers.get("X-Next-Cursor")).toBe("legacy cursor");
    expect(calls.slice(1)).toEqual(["/workspace/workspace/sessions/session/messages", "/workspace/workspace/opencode/session/session/message"]);
  });
});
