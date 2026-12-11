import { expect, test } from "bun:test";
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { createJuggleWorkServerClient, type JuggleWorkServerClient, type JuggleWorkSessionMessagesResponse } from "../src/app/lib/jugglework-server";
import { deriveRenderedSessionMessages } from "../src/react-app/domains/session/surface/session-render-state";
import { useSessionOlderHistory } from "../src/react-app/domains/session/surface/use-session-older-history";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("the product history hook follows opaque continuations, renders ordered history, and stops only at a valid end", async () => {
  const client = createJuggleWorkServerClient({ baseUrl: "http://history.fixture.invalid" });
  const queryClient = new QueryClient();
  const originalFetch = globalThis.fetch;
  const cursors = ["opaque+/newest==", "unrelated.cursor-2"];
  const calls: Array<string | null> = [];
  const message = (id: string) => ({
    info: { id, sessionID: "session", role: "user" },
    parts: [{ id: `${id}:text`, messageID: id, sessionID: "session", type: "text", text: id }],
  });
  globalThis.fetch = (async input => {
    const url = new URL(String(input));
    expect(url.pathname.startsWith("/workspace/workspace/sessions/session/")).toBe(true);
    if (url.pathname.endsWith("/snapshot")) return Response.json({ item: {
      session: { id: "session" }, status: { type: "busy" }, messages: [message("m4")], todos: [],
      messagePage: { hasOlder: true, olderCursor: cursors[0] },
    } });
    expect(url.pathname.endsWith("/messages")).toBe(true);
    expect(url.searchParams.get("limit")).toBe("100");
    calls.push(url.searchParams.get("before"));
    if (calls.length === 1) return Response.json({ items: [message("m3")] }); // pre-paging worker behind the same endpoint
    if (calls.length === 2) return Response.json({ items: [message("m2"), message("m3")], page: { hasOlder: true, olderCursor: cursors[1] } });
    return Response.json({ items: [message("m1")], page: { hasOlder: false, olderCursor: null } });
  }) as typeof fetch;

  let view: TestRenderer.ReactTestRenderer | undefined;
  let state!: ReturnType<typeof useSessionOlderHistory>;
  try {
    const { item: snapshot } = await client.getSessionSnapshot("workspace", "session", { limit: 140 });
    function Probe() {
      state = useSessionOlderHistory({ client, workspaceId: "workspace", sessionId: "session", initialPage: snapshot.messagePage });
      return null;
    }
    await act(async () => { view = TestRenderer.create(<QueryClientProvider client={queryClient}><Probe /></QueryClientProvider>); });
    const load = async (expected: boolean) => {
      await act(async () => { expect(await state.loadOlder()).toBe(expected); });
      // TanStack batches cache observer notifications on a timer.
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    };
    await load(false);
    expect(state.error?.message).toBe("Missing session history page");
    expect(state.pages).toEqual([]);
    expect(state.hasOlder).toBe(true);
    await load(true);
    expect(state.hasOlder).toBe(true);
    await load(true);
    expect(state.hasOlder).toBe(false);
    expect(state.error).toBeNull();
    await load(false);
    expect(calls).toEqual([cursors[0], cursors[0], cursors[1]]);
    expect(deriveRenderedSessionMessages({ snapshot, transcriptState: [], historyPages: state.pages }).map(item => item.id))
      .toEqual(["m1", "m2", "m3", "m4"]);
  } finally {
    if (view) await act(async () => view!.unmount());
    queryClient.clear();
    globalThis.fetch = originalFetch;
  }
});

test("older-history query coalesces one cursor request and aborts it on unmount", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let requestSignal: AbortSignal | undefined;
  const calls: Array<{ limit?: number; before?: string }> = [];
  const client = {
    getSessionMessages: (_workspaceId: string, _sessionId: string, options: { limit?: number; before?: string; signal?: AbortSignal }) => {
      calls.push(options);
      requestSignal = options.signal;
      return new Promise<JuggleWorkSessionMessagesResponse>((_resolve, reject) => {
        options.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    },
  } as JuggleWorkServerClient;
  let state!: ReturnType<typeof useSessionOlderHistory>;

  function Probe() {
    state = useSessionOlderHistory({
      client,
      workspaceId: "workspace",
      sessionId: "session",
      initialPage: { olderCursor: "opaque", hasOlder: true },
    });
    return null;
  }

  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    view = TestRenderer.create(<QueryClientProvider client={queryClient}><Probe /></QueryClientProvider>);
  });

  let first!: Promise<boolean>;
  let second!: Promise<boolean>;
  act(() => {
    first = state.loadOlder();
    second = state.loadOlder();
  });
  await Promise.resolve();
  expect(first).toBe(second);
  expect(calls).toEqual([{ limit: 100, before: "opaque", signal: requestSignal }]);
  expect(requestSignal?.aborted).toBe(false);

  act(() => {
    view.unmount();
  });
  await Promise.resolve();
  expect(requestSignal?.aborted).toBe(true);

  await Promise.allSettled([first, second]);
  queryClient.clear();
});

test("older-history query retries a failed page and scopes pending requests across session switches", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const requests: Array<{
    sessionId: string;
    signal?: AbortSignal;
    resolve: (response: JuggleWorkSessionMessagesResponse) => void;
    reject: (error: Error) => void;
  }> = [];
  const client = {
    getSessionMessages: (_workspaceId: string, sessionId: string, options: { signal?: AbortSignal }) =>
      new Promise<JuggleWorkSessionMessagesResponse>((resolve, reject) => {
        const request = { sessionId, signal: options.signal, resolve, reject };
        requests.push(request);
        options.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      }),
  } as JuggleWorkServerClient;
  let sessionId = "first";
  let state!: ReturnType<typeof useSessionOlderHistory>;

  function Probe(props: { sessionId: string }) {
    state = useSessionOlderHistory({
      client,
      workspaceId: "workspace",
      sessionId: props.sessionId,
      initialPage: { olderCursor: `${props.sessionId}-cursor`, hasOlder: true },
    });
    return null;
  }

  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    view = TestRenderer.create(<QueryClientProvider client={queryClient}><Probe sessionId={sessionId} /></QueryClientProvider>);
  });

  let failed!: Promise<boolean>;
  act(() => { failed = state.loadOlder(); });
  await Promise.resolve();
  await act(async () => { requests[0]!.reject(new Error("offline")); await Promise.allSettled([failed]); });
  for (let index = 0; index < 20 && !state.error; index += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
  expect(state.error?.message).toBe("offline");

  let retry!: Promise<boolean>;
  act(() => { retry = state.loadOlder(); });
  await Promise.resolve();
  expect(requests).toHaveLength(2);
  await act(async () => {
    requests[1]!.resolve({ items: [], page: { olderCursor: null, hasOlder: false } });
    expect(await retry).toBe(true);
  });
  for (let index = 0; index < 20 && state.error; index += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
  expect(state.error).toBeNull();

  sessionId = "second";
  await act(async () => { view.update(<QueryClientProvider client={queryClient}><Probe sessionId={sessionId} /></QueryClientProvider>); });
  let second!: Promise<boolean>;
  act(() => { second = state.loadOlder(); });
  await Promise.resolve();
  expect(requests.at(-1)?.sessionId).toBe("second");

  sessionId = "third";
  await act(async () => { view.update(<QueryClientProvider client={queryClient}><Probe sessionId={sessionId} /></QueryClientProvider>); });
  await Promise.resolve();
  expect(requests.find((request) => request.sessionId === "second")?.signal?.aborted).toBe(true);
  expect(state.error).toBeNull();

  await act(async () => view.unmount());
  await Promise.allSettled([second]);
  queryClient.clear();
});

test("a changed snapshot root cancels the old generation and the next request starts from the new root", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const requests: Array<{
    before?: string;
    signal?: AbortSignal;
    resolve: (response: JuggleWorkSessionMessagesResponse) => void;
    reject: (error: Error) => void;
  }> = [];
  const client = {
    getSessionMessages: (_workspaceId: string, _sessionId: string, options: { before?: string; signal?: AbortSignal }) =>
      new Promise<JuggleWorkSessionMessagesResponse>((resolve, reject) => {
        requests.push({ before: options.before, signal: options.signal, resolve, reject });
        options.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      }),
  } as JuggleWorkServerClient;
  let state!: ReturnType<typeof useSessionOlderHistory>;
  function Probe(props: { root: string }) {
    state = useSessionOlderHistory({
      client,
      workspaceId: "workspace",
      sessionId: "session",
      initialPage: { olderCursor: props.root, hasOlder: true },
    });
    return null;
  }

  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => { view = TestRenderer.create(<QueryClientProvider client={queryClient}><Probe root="old-root" /></QueryClientProvider>); });
  let oldRequest!: Promise<boolean>;
  act(() => { oldRequest = state.loadOlder(); });
  await Promise.resolve();
  expect(requests[0]?.before).toBe("old-root");

  await act(async () => { view.update(<QueryClientProvider client={queryClient}><Probe root="new-root" /></QueryClientProvider>); });
  expect(requests[0]?.signal?.aborted).toBe(true);
  let newRequest!: Promise<boolean>;
  act(() => { newRequest = state.loadOlder(); });
  await Promise.resolve();
  expect(requests[1]?.before).toBe("new-root");
  await act(async () => {
    requests[1]!.resolve({ items: [], page: { olderCursor: null, hasOlder: false } });
    expect(await newRequest).toBe(true);
  });

  await act(async () => view.unmount());
  await Promise.allSettled([oldRequest]);
  queryClient.clear();
});
