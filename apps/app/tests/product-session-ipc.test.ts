import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { act } from "react-test-renderer";
import { JuggleWorkServerError } from "../src/app/lib/jugglework-server";
import type { ProductDraftSubmission } from "../src/react-app/domains/session/sync/product-draft-submission";
import { bindProductSessionIpc, type ProductSessionIpcInvoke } from "../src/react-app/domains/session/sync/product-session-ipc";
import { createSessionDraftSender } from "../src/react-app/domains/session/sync/session-draft-sender";
import { ensureWorkspaceSessionSync, productSessionSyncReady, snapshotKey, trackWorkspaceSessionSync, verifiedRunKey } from "../src/react-app/domains/session/sync/session-sync";
import { getReactQueryClient } from "../src/react-app/infra/query-client";

const workspaceId = "v2-main-window";
const sessionId = "ses_fixture";
const secondSessionId = "ses_second_fixture";
const runId = "00000000-0000-4000-8000-000000000001";
const requestId = "00000000-0000-4000-8000-000000000002";
const text = " Synthetic fixture\n";
const draft = { mode: "prompt" as const, text, parts: [{ type: "text" as const, text }], attachments: [] };
const startBody: Parameters<ProductDraftSubmission["startRun"]>[1] = {
  origin: "local-renderer", startCommandCorrelationId: requestId, prompt: { parts: [{ type: "text", text }] },
};
const identity = { workspaceId, sessionId, runId, requestId, generation: 1 };
const ok = (body: unknown, status = 200) => ({ status, body });
const capability = ok({ mode: "product-snapshot" });
const snapshot = (id = sessionId) => ok({ item: {
  session: { id, title: "Synthetic fixture" }, todos: [], status: { type: "idle" }, messages: [],
  messagePage: { hasOlder: false, olderCursor: null },
} });
const receipt = (id: string, target = sessionId) => ok({ disposition: "started", run: {
  workspaceId, sessionId: target, origin: "local-renderer", status: "starting", startCommandCorrelationId: id, runId, generation: 1,
} }, 202);
const evidence = (id: string, generation = 1) => ok({ item: {
  ...identity, requestId: id, generation, state: "completed", messageId: `msg_${"a".repeat(64)}`, revision: 3, startedAt: 1, updatedAt: 2,
} });
const cache = getReactQueryClient();
const advance = async (ms: number) => { await act(async () => { jest.advanceTimersByTime(ms); }); };

function defer<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function fixture(respond: ProductSessionIpcInvoke) {
  const controller = new AbortController();
  const calls: Array<[string, string[]]> = [];
  const adapter = bindProductSessionIpc({ hostSignal: controller.signal, invoke(operation, args) {
    calls.push([operation, args]);
    return respond(operation, args);
  } });
  return { controller, calls, ...adapter };
}

let fetchMock: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
beforeEach(() => {
  jest.useFakeTimers();
  fetchMock = spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("Unexpected HTTP/SDK request"); });
});
afterEach(() => {
  cache.clear();
  jest.useRealTimers();
  const requests = fetchMock.mock.calls.length;
  fetchMock.mockRestore();
  expect(requests).toBe(0);
});

test("the poller and draft sender use only narrow IPC; exact evidence, not the receipt, settles a run", async () => {
  let startedWith = "";
  let runReads = 0;
  const { binding, productSubmission, calls } = fixture(async (op, args) => {
    if (op === "getSessionReadCapabilities") return capability;
    if (op === "getSessionSnapshot") return snapshot();
    if (op === "startSessionRun") {
      startedWith = args[1]!;
      return receipt(startedWith);
    }
    return evidence(startedWith, ++runReads === 1 ? 2 : 1);
  });
  const release = ensureWorkspaceSessionSync(binding);
  const untrack = trackWorkspaceSessionSync(binding, sessionId);
  const send = createSessionDraftSender({ sessionId, productSubmission, canSubmit: () => true, captureContext: () => ({ isCurrent: () => true }) });
  const runKey = verifiedRunKey(workspaceId, sessionId);
  try {
    await expect(send(draft, sessionId)).rejects.toThrow("尚未确认可发送");
    await advance(0);
    expect(cache.getQueryData(snapshotKey(workspaceId, sessionId))).toMatchObject({ session: { id: sessionId } });
    await expect(send(draft, sessionId)).resolves.toMatchObject({ outcome: "sent" });
    expect(cache.getQueryData(runKey)).toBeUndefined();
    await advance(0);
    expect(cache.getQueryData(runKey)).toBeUndefined();
    await advance(1_000);
    expect(cache.getQueryData(runKey)).toMatchObject({ state: "completed", generation: 1, requestId: startedWith });
    expect(calls).toEqual([
      ["getSessionReadCapabilities", []], ["getSessionSnapshot", [sessionId]],
      ["startSessionRun", [sessionId, expect.stringMatching(/^[a-f0-9-]{36}$/), text]],
      ["getSessionSnapshot", [sessionId]], ["getSessionRun", [sessionId, runId]],
      ["getSessionSnapshot", [sessionId]], ["getSessionRun", [sessionId, runId]],
    ]);
  } finally { untrack(); release(); }
});

test("invalid scope, capability, and receipt fail closed; start rejections preserve their server error", async () => {
  let startStatus = 409;
  const { binding, productSubmission, controller, calls } = fixture(async (op) => {
    if (op === "getSessionReadCapabilities") return ok({ mode: "legacy" });
    if (op === "getSessionSnapshot") return snapshot(secondSessionId);
    return startStatus === 409 ? ok({ code: "session_busy", message: "Fixture busy", details: { runId } }, 409) : receipt(requestId, secondSessionId);
  });
  const { productClient } = binding;
  const { signal } = controller;
  await expect(productClient.getSessionReadCapabilities("other-workspace", signal)).rejects.toThrow("workspace mismatch");
  await expect(productClient.getVerifiedSessionRun({ ...identity, workspaceId: "other-workspace" }, signal)).rejects.toThrow("workspace mismatch");
  await expect(productClient.getVerifiedSessionRun({ ...identity, runId: "invalid" }, signal)).rejects.toThrow("Invalid verified run read target");
  expect(calls).toEqual([]);
  await expect(productClient.getSessionReadCapabilities(workspaceId, signal)).rejects.toThrow("Invalid session read capabilities");
  await expect(productClient.getSessionSnapshot(workspaceId, sessionId)).rejects.toThrow("Session snapshot scope mismatch");
  const error = await productSubmission.startRun(sessionId, startBody, signal).catch((error: unknown) => error);
  expect(error).toBeInstanceOf(JuggleWorkServerError);
  expect(error).toMatchObject({ status: 409, code: "session_busy", message: "Fixture busy", details: { runId } });
  startStatus = 202;
  await expect(productSubmission.startRun(sessionId, startBody, signal)).rejects.toThrow("Invalid product run receipt");
});

test("a target switch discards a late snapshot without overlapping the IPC poll flight", async () => {
  const firstRead = defer<ReturnType<typeof snapshot>>();
  const { binding, calls, controller } = fixture(async (op, args) => {
    if (op === "getSessionReadCapabilities") return capability;
    return args[0] === sessionId ? firstRead.promise : snapshot(secondSessionId);
  });
  const release = ensureWorkspaceSessionSync(binding);
  const untrackFirst = trackWorkspaceSessionSync(binding, sessionId);
  let untrackSecond: (() => void) | undefined;
  try {
    await advance(0);
    untrackFirst();
    untrackSecond = trackWorkspaceSessionSync(binding, secondSessionId);
    await advance(3_000);
    expect(calls).toEqual([["getSessionReadCapabilities", []], ["getSessionSnapshot", [sessionId]]]);
    await act(async () => firstRead.resolve(snapshot()));
    await advance(0);
    expect(cache.getQueryData(snapshotKey(workspaceId, sessionId))).toBeUndefined();
    expect(productSessionSyncReady(binding, secondSessionId)).toBe(true);
    const beforeAbort = calls.length;
    controller.abort();
    await advance(3_000);
    expect(cache.getQueryData(snapshotKey(workspaceId, secondSessionId))).toBeUndefined();
    expect(calls).toHaveLength(beforeAbort);
  } finally { untrackFirst(); untrackSecond?.(); release(); }
});

test("host revocation discards a late start result and caller cancellation discards a rejected run read", async () => {
  const lateStart = defer<ReturnType<typeof receipt>>();
  const lateRead = defer<ReturnType<typeof evidence>>();
  const { binding, productSubmission, controller, calls } = fixture(async (op) => op === "startSessionRun" ? lateStart.promise : lateRead.promise);
  const readController = new AbortController();
  readController.abort();
  await expect(binding.productClient.getSessionSnapshot(workspaceId, sessionId, { signal: readController.signal })).rejects.toBe(readController.signal.reason);
  expect(calls).toEqual([]);
  const inFlight = new AbortController();
  const read = binding.productClient.getVerifiedSessionRun(identity, inFlight.signal);
  inFlight.abort();
  lateRead.reject(new JuggleWorkServerError(403, "forbidden", "late error"));
  await expect(read).rejects.toBe(inFlight.signal.reason);
  const start = productSubmission.startRun(sessionId, startBody, new AbortController().signal);
  controller.abort();
  lateStart.resolve(receipt(requestId));
  await expect(start).rejects.toBe(controller.signal.reason);
  await expect(binding.productClient.getSessionReadCapabilities(workspaceId, new AbortController().signal)).rejects.toBe(controller.signal.reason);
  expect(calls).toEqual([["getSessionRun", [sessionId, runId]], ["startSessionRun", [sessionId, requestId, text]]]);
});

test("older history and stop reject foreign or stale responses on the bound session", async () => {
  const controller = new AbortController();
  let body: unknown = { items: [], page: { hasOlder: false, olderCursor: null } };
  const ipc = bindProductSessionIpc({ hostSignal: controller.signal, invoke: async () => ok(body) });
  expect(await ipc.olderMessages(sessionId, "cursor")).toEqual(body);
  body = { items: [{ info: { id: "msg_1", sessionID: secondSessionId }, parts: [] }], page: { hasOlder: false, olderCursor: null } };
  await expect(ipc.olderMessages(sessionId, "cursor")).rejects.toThrow("scope");
  body = { requested: true, runId: requestId };
  await expect(ipc.stopSessionRun(sessionId, runId)).rejects.toThrow("receipt");
  body = { requested: true, runId };
  await ipc.stopSessionRun(sessionId, runId);
  controller.abort();
  await expect(ipc.stopSessionRun(sessionId, runId)).rejects.toThrow();
});
