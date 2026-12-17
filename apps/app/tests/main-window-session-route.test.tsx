import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { StrictMode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { MainWindowSessionIpc } from "../src/react-app/domains/session/sync/main-window-session-ipc";
import { MAIN_WINDOW_SESSION_WORKSPACE_ID as workspaceId } from "../src/react-app/domains/session/sync/product-session-ipc";
import { snapshotKey, verifiedRunKey } from "../src/react-app/domains/session/sync/session-sync";
import { getReactQueryClient } from "../src/react-app/infra/query-client";
import { SessionRouteRuntimeBoundary, type ProductSessionRouteHost } from "../src/react-app/shell/session-route-runtime-boundary";

const first = "ses_main_window_first";
const second = "ses_main_window_second";
const text = " Send verbatim\n";
const draft = { mode: "prompt" as const, text, parts: [{ type: "text" as const, text }], attachments: [] };
const cache = getReactQueryClient();
const snapshot = (id: string) => ({ status: 200, body: { item: {
  session: { id, title: "Fixture session" }, messages: [], todos: [], status: { type: "idle" },
  messagePage: { hasOlder: false, olderCursor: null },
} } });
const capability = { status: 200, body: { mode: "product-snapshot" } };
const runId = "00000000-0000-4000-8000-000000000001";
const receipt = (sessionId: string, correlation: string) => ({ status: 202, body: { disposition: "started", run: {
  workspaceId, sessionId, runId, generation: 1, origin: "local-renderer", status: "starting", startCommandCorrelationId: correlation,
} } });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fakePreload(respond: MainWindowSessionIpc["invoke"]) {
  const calls: Array<[string, string[]]> = [];
  const listeners = new Set<() => void>();
  const bridge: MainWindowSessionIpc = {
    invoke(operation, args) {
      expect(this).toBe(bridge);
      calls.push([operation, args]);
      return respond(operation, args);
    },
    onRevoked(listener) {
      expect(this).toBe(bridge);
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  Object.assign(fakeWindow, { __JUGGLEWORK_V2_MAIN_WINDOW__: bridge });
  return { calls, listeners, revoke: () => { for (const listener of listeners) listener(); } };
}

let renderer: ReactTestRenderer | undefined;
let fakeWindow: EventTarget;
let originalWindow: PropertyDescriptor | undefined;
let originalAct: PropertyDescriptor | undefined;
let fetchMock: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
let scope: Parameters<ProductSessionRouteHost["renderSession"]>[0] | undefined;
let legacyRenders: number;
const renderSession: ProductSessionRouteHost["renderSession"] = next => { scope = next; return null; };
const productSession = { activeWorkspace: { id: workspaceId, workspaceType: "local" as const }, renderSession };

beforeEach(() => {
  jest.useFakeTimers();
  originalAct = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  fakeWindow = Object.assign(new EventTarget(), {
    location: { search: "?runtime=product-snapshot" },
    localStorage: { getItem: () => "product-snapshot" },
  });
  Object.defineProperty(globalThis, "window", { configurable: true, value: fakeWindow });
  fetchMock = spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("Unexpected HTTP request"); });
  Object.assign(fakeWindow, { fetch: globalThis.fetch });
  scope = undefined;
  legacyRenders = 0;
});

afterEach(async () => {
  await unmount();
  cache.clear();
  const requestCount = fetchMock.mock.calls.length;
  fetchMock.mockRestore();
  jest.useRealTimers();
  if (originalAct) Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", originalAct);
  else Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
  expect(requestCount).toBe(0);
});

async function render(props: Omit<Parameters<typeof SessionRouteRuntimeBoundary>[0], "renderLegacy">) {
  await act(async () => {
    const node = <StrictMode><SessionRouteRuntimeBoundary {...props} renderLegacy={() => { legacyRenders++; return null; }} /></StrictMode>;
    if (renderer) renderer.update(node);
    else renderer = create(node);
  });
}

async function unmount() {
  await act(async () => renderer?.unmount());
  renderer = undefined;
}

const advance = (ms = 0) => act(async () => { jest.advanceTimersByTime(ms); });

test("dual preload keeps ordinary sessions but never renders legacy for the reserved workspace", async () => {
  Object.assign(fakeWindow, { __JUGGLEWORK_ELECTRON__: { invokeDesktop() {} } });
  fakePreload(async () => { throw new Error("Activation required"); });
  await render({ routeWorkspaceId: "ordinary", routeSessionId: first });
  expect(legacyRenders).toBeGreaterThan(0);
  legacyRenders = 0;
  await render({ routeWorkspaceId: workspaceId, routeSessionId: first });
  expect(legacyRenders).toBe(0);
  await unmount();
  Reflect.set(fakeWindow, "__JUGGLEWORK_V2_MAIN_WINDOW__", undefined);
  await render({ routeWorkspaceId: workspaceId, routeSessionId: first });
  expect(legacyRenders).toBe(0);
  await render({ routeWorkspaceId: "ordinary" });
  expect(legacyRenders).toBeGreaterThan(0);
});

test("only absence of preload and candidate host selects legacy; an incomplete preload stays blocked", async () => {
  await render({ routeWorkspaceId: workspaceId, routeSessionId: first });
  expect(legacyRenders).toBeGreaterThan(0);
  await unmount();
  legacyRenders = 0;
  await render({ productSession, routeWorkspaceId: workspaceId, routeSessionId: first });
  expect(legacyRenders).toBe(0);
  await unmount();
  Object.assign(fakeWindow, { __JUGGLEWORK_V2_MAIN_WINDOW__: { invoke: () => { throw new Error("Should not invoke"); } } });
  await render({ routeWorkspaceId: workspaceId, routeSessionId: first });
  await advance();
  expect(legacyRenders).toBe(0);
  expect(scope).toBeUndefined();
});

test("candidate does not invoke IPC or legacy without a matching active workspace and session", async () => {
  const preload = fakePreload(async () => capability);
  await render({ routeWorkspaceId: workspaceId, routeSessionId: first });
  await render({ productSession: { ...productSession, activeWorkspace: null }, routeWorkspaceId: workspaceId, routeSessionId: first });
  await render({ productSession, routeWorkspaceId: "rem_other", routeSessionId: first });
  await render({ productSession: { ...productSession, activeWorkspace: { id: workspaceId, workspaceType: "remote" } }, routeWorkspaceId: workspaceId, routeSessionId: first });
  await render({ productSession, routeWorkspaceId: workspaceId, routeSessionId: "../session" });
  await render({ productSession, routeWorkspaceId: workspaceId, routeSessionId: null });
  await advance();
  expect(preload.calls).toEqual([]);
  expect(scope).toBeUndefined();
  expect(legacyRenders).toBe(0);
});

test("failed revocation registration or capability checks cannot start a legacy runtime or dispatch a draft", async () => {
  const badSubscribe = fakePreload(async () => capability);
  Object.assign(Reflect.get(fakeWindow, "__JUGGLEWORK_V2_MAIN_WINDOW__"), {
    onRevoked: () => { throw new Error("Revocation unavailable"); },
  });
  const target = { productSession, routeWorkspaceId: workspaceId, routeSessionId: first };
  await render(target);
  await advance(1_000);
  expect(badSubscribe.calls).toEqual([]);
  expect(scope).toBeUndefined();
  await unmount();

  const rejected = fakePreload(async () => ({ status: 200, body: { mode: "legacy" } }));
  await render(target);
  await advance();
  await expect(scope!.onSendDraft(draft, first)).rejects.toThrow("尚未确认可发送");
  await advance(1_000);
  expect(rejected.calls).toEqual([["getSessionReadCapabilities", []], ["getSessionReadCapabilities", []]]);
  expect(legacyRenders).toBe(0);
});

test("the route binds the real runtime and sender to the same preload and rejects other targets", async () => {
  let correlation = "";
  const preload = fakePreload(async (operation, args) => {
    if (operation === "getSessionReadCapabilities") return capability;
    if (operation === "getSessionSnapshot") return snapshot(args[0]!);
    if (operation === "startSessionRun") {
      correlation = args[1]!;
      return receipt(args[0]!, correlation);
    }
    return { status: 200, body: { item: { workspaceId, sessionId: first, runId, requestId: correlation, generation: 1,
      state: "completed", messageId: `msg_${"a".repeat(64)}`, revision: 3, startedAt: 1, updatedAt: 2 } } };
  });
  // Import the production route, but do not mount its legacy providers or a UI.
  // The IM vendor imported by the legacy module expects browser storage at load time.
  const stores = ["localStorage", "sessionStorage"] as const;
  const previous = stores.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  try {
    for (const key of stores) Object.defineProperty(globalThis, key, { configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} } });
    const { SessionRoute } = await import("../src/react-app/shell/session-route");
    await act(async () => {
      renderer = create(<StrictMode><SessionRoute productSession={productSession} routeWorkspaceId={workspaceId} routeSessionId={first} /></StrictMode>);
    });
  } finally {
    stores.forEach((key, index) => {
      if (previous[index]) Object.defineProperty(globalThis, key, previous[index]!);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const send = scope!.onSendDraft;
  expect(preload.listeners.size).toBe(1);
  await expect(send(draft, first)).rejects.toThrow("尚未确认可发送");
  await advance();
  expect(cache.getQueryData(snapshotKey(workspaceId, first))).toMatchObject({ session: { id: first } });
  await expect(send(draft, second)).resolves.toEqual({ outcome: "cancelled", reason: "context_changed" });
  await expect(send(draft, first)).resolves.toMatchObject({ outcome: "sent" });
  expect(cache.getQueryData(verifiedRunKey(workspaceId, first))).toBeUndefined();
  await advance();
  expect(cache.getQueryData(verifiedRunKey(workspaceId, first))).toMatchObject({ state: "completed", requestId: correlation });
  expect(preload.calls).toEqual([
    ["getSessionReadCapabilities", []], ["getSessionSnapshot", [first]],
    ["startSessionRun", [first, expect.stringMatching(/^[0-9a-f-]{36}$/), text]],
    ["getSessionSnapshot", [first]], ["getSessionRun", [first, runId]],
  ]);
  expect(legacyRenders).toBe(0);
  await unmount();
  expect(preload.listeners.size).toBe(0);
  expect(cache.getQueryData(snapshotKey(workspaceId, first))).toBeUndefined();
  await expect(send(draft, first)).resolves.toMatchObject({ outcome: "cancelled" });
});

test("route switch discards a late snapshot; revocation drops a late send and never selects legacy", async () => {
  const lateSnapshot = deferred<ReturnType<typeof snapshot>>();
  const lateStart = deferred<ReturnType<typeof receipt>>();
  const preload = fakePreload(async (operation, args) => {
    if (operation === "getSessionReadCapabilities") return capability;
    if (operation === "getSessionSnapshot") return args[0] === first ? lateSnapshot.promise : snapshot(second);
    return lateStart.promise;
  });
  await render({ productSession, routeWorkspaceId: workspaceId, routeSessionId: first });
  const firstSend = scope!.onSendDraft;
  await advance();
  await render({ productSession, routeWorkspaceId: workspaceId, routeSessionId: second });
  const secondSend = scope!.onSendDraft;
  await expect(firstSend(draft, first)).resolves.toMatchObject({ outcome: "cancelled" });
  await advance(3_000);
  expect(preload.calls).toEqual([["getSessionReadCapabilities", []], ["getSessionSnapshot", [first]]]);
  await act(async () => { lateSnapshot.resolve(snapshot(first)); });
  await advance();
  expect(cache.getQueryData(snapshotKey(workspaceId, first))).toBeUndefined();
  expect(cache.getQueryData(snapshotKey(workspaceId, second))).toMatchObject({ session: { id: second } });
  const send = secondSend(draft, second);
  const start = preload.calls.at(-1);
  expect(start?.[0]).toBe("startSessionRun");
  await act(async () => preload.revoke());
  expect(preload.listeners.size).toBe(0);
  lateStart.resolve(receipt(second, start![1][1]!));
  await expect(send).resolves.toMatchObject({ outcome: "cancelled" });
  expect(cache.getQueryData(snapshotKey(workspaceId, second))).toBeUndefined();
  expect(cache.getQueryData(verifiedRunKey(workspaceId, second))).toBeUndefined();
  await unmount();
  expect(preload.listeners.size).toBe(0);
  await render({ productSession, routeWorkspaceId: workspaceId, routeSessionId: second });
  await advance(10_000);
  expect(preload.calls.map(([operation]) => operation)).toEqual([
    "getSessionReadCapabilities", "getSessionSnapshot", "getSessionSnapshot", "startSessionRun",
  ]);
  expect(legacyRenders).toBe(0);
});
