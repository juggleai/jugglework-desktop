import { afterEach, expect, mock, test } from "bun:test";
import type { ResolvedWorkspaceEndpoint } from "../src/app/lib/workspace-endpoint";
import { useSessionActivityStore } from "../src/react-app/domains/session/status/session-activity-store";
import { useComposerStateStore, type QueuedComposerDraft } from "../src/react-app/domains/session/surface/composer-state-store";
import { ownsQueueHead, pollBackgroundQueue } from "../src/react-app/domains/session/sync/background-queue";
import { claimSessionSubmission } from "../src/react-app/domains/session/sync/submission-guard";

const origin = { routeWorkspaceId: "rem_one", workspaceId: "one", endpoint: "https://one.invalid/opencode", contextKey: "account" };
const store = useComposerStateStore.getState();
const activity = useSessionActivityStore.getState();
const enqueue = (text = "first") => store.appendQueuedDraft("A", { text, mode: "prompt", parts: [], attachments: [] }, origin);
const queue = () => useComposerStateStore.getState().queuedDrafts.A;
const idle = { item: { session: { id: "A", time: {} }, status: { type: "idle" } } };

function fixture(overrides = {}) {
  const client = {
    listActiveSessionRuns: mock(async () => ({ items: [] })),
    getSessionSnapshot: mock(async () => idle),
    ...overrides,
  };
  const endpoint = { client, workspaceId: origin.workspaceId, opencodeBaseUrl: origin.endpoint } as unknown as ResolvedWorkspaceEndpoint;
  const eligible = (_id: string, head: QueuedComposerDraft) => ownsQueueHead(head, origin.routeWorkspaceId, endpoint, origin.contextKey);
  const send = mock(async (_id: string, _head: QueuedComposerDraft) => {});
  return { client, endpoint, eligible, send };
}

afterEach(() => { store.clearQueuedDrafts("A"); activity.removeSession("one", "A"); });

test("远程会话必须同时匹配路由、服务端工作区、端点和账号", async () => {
  const head = enqueue();
  const host = fixture();
  for (const mismatch of [{ routeWorkspaceId: "other" }, { workspaceId: "two" }, { endpoint: "https://other.invalid" }, { contextKey: "other" }]) {
    expect(host.eligible("A", { ...head, origin: { ...origin, ...mismatch } })).toBe(false);
  }
  expect(host.eligible("A", { ...head, origin: undefined })).toBe(false);
  await pollBackgroundQueue(host);
  expect(host.client.listActiveSessionRuns).toHaveBeenCalledWith("one");
  expect(host.client.getSessionSnapshot).toHaveBeenCalledWith("one", "A", { limit: 1 });
  expect(host.send).toHaveBeenCalledWith("A", head);
});

test("运行状态或快照未知、非空闲、非原会话、归档均不出队", async () => {
  const head = enqueue();
  const offline = async () => { throw new Error("offline"); };
  for (const failure of [
    { listActiveSessionRuns: offline }, { getSessionSnapshot: offline },
    { listActiveSessionRuns: async () => ({ items: [{ sessionId: "A", checkingStatus: true }] }) },
    { getSessionSnapshot: async () => ({ item: { ...idle.item, status: { type: "retry" } } }) },
    { getSessionSnapshot: async () => ({ item: { ...idle.item, session: { id: "B", time: {} } } }) },
    { getSessionSnapshot: async () => ({ item: { ...idle.item, session: { id: "A", time: { archived: 1 } } } }) },
  ]) {
    const host = fixture(failure);
    await pollBackgroundQueue(host);
    expect(host.send).not.toHaveBeenCalled();
    expect(queue()).toEqual([head]);
  }
});

test("权限等待、正在准备、切回前台和查询期间新一轮运行均阻止发送", async () => {
  const head = enqueue();
  const host = fixture();
  activity.setWaitingRequest("one", "A", "permission", "request", true);
  await pollBackgroundQueue(host);
  activity.setWaitingRequest("one", "A", "permission", "request", false);
  const release = claimSessionSubmission("one", "A");
  try { await pollBackgroundQueue(host); } finally { release(); }
  expect(host.client.listActiveSessionRuns).not.toHaveBeenCalled();
  let eligible = true;
  host.client.getSessionSnapshot.mockImplementationOnce(async () => { eligible = false; return idle; });
  await pollBackgroundQueue({ ...host, eligible: () => eligible });
  host.client.getSessionSnapshot.mockImplementationOnce(async () => { activity.setRunStatus("one", "A", { type: "busy" }); return idle; });
  await pollBackgroundQueue(host);
  expect(host.send).not.toHaveBeenCalled();
  expect(queue()).toEqual([head]);
});

test("并发消费者只发一次，不用同一份空闲回执发送第二条", async () => {
  const head = enqueue(), second = enqueue("second");
  const host = fixture();
  await Promise.all([pollBackgroundQueue(host), pollBackgroundQueue(host)]);
  expect(host.send).toHaveBeenCalledTimes(1);
  expect(host.send).toHaveBeenCalledWith("A", head);
  expect(queue()).toEqual([second]);
});

test("后台发送失败后原位暂停，宠物消息不得绕过失败项", async () => {
  const first = enqueue(), second = enqueue("pet");
  store.markPetQueuedDraft("A", second.id, "rem_one");
  const host = fixture();
  host.send.mockImplementation(async () => { throw new Error("unknown delivery"); });
  await pollBackgroundQueue(host);
  await pollBackgroundQueue(host);
  expect(host.send).toHaveBeenCalledTimes(1);
  expect(queue()?.map(entry => entry.id)).toEqual([first.id, second.id]);
  expect(queue()?.[0]?.blockedReason).toBeTruthy();
  expect(useComposerStateStore.getState().queueClaims.A).toBeUndefined();
});

test("状态检查或发送准备时停止，不发送、不恢复旧队列", async () => {
  enqueue();
  const host = fixture();
  host.client.getSessionSnapshot.mockImplementationOnce(async () => { store.clearQueuedDrafts("A"); return idle; });
  await pollBackgroundQueue(host);
  expect(host.send).not.toHaveBeenCalled();
  enqueue();
  host.send.mockImplementationOnce(async () => { store.clearQueuedDrafts("A"); throw new Error("cancelled"); });
  await pollBackgroundQueue(host);
  expect(queue()).toBeUndefined();
  expect(useComposerStateStore.getState().queueClaims.A).toBeUndefined();
});
