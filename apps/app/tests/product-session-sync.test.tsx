/** @jsxImportSource react */
import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { createJuggleWorkServerClient } from "../src/app/lib/jugglework-server";
import type { ComposerDraft } from "../src/app/types";
import { ReactSessionRuntime } from "../src/react-app/domains/session/sync/runtime-sync";
import { createSessionDraftSender } from "../src/react-app/domains/session/sync/session-draft-sender";
import { bindProductDraftSubmission } from "../src/react-app/domains/session/sync/product-draft-submission";
import { ensureWorkspaceSessionSync, snapshotKey, statusKey, transcriptKey, trackWorkspaceSessionSync, verifiedRunKey } from "../src/react-app/domains/session/sync/session-sync";
import { getReactQueryClient } from "../src/react-app/infra/query-client";

const origin = "http://127.0.0.1:54321";
const workspaceId = "ws_product_fixture";
const sessionId = "ses_product_fixture";
const fixtureRunId = "00000000-0000-4000-8000-000000000001";
const capabilityPath = `/workspace/${workspaceId}/session-read-capabilities`;
const snapshotPath = (id = sessionId) => `/workspace/${workspaceId}/sessions/${id}/snapshot?limit=100`;
const capability = () => Response.json({ mode: "product-snapshot" });
const snapshot = (text: string, type: "idle" | "busy" = "idle", id = sessionId) => Response.json({ item: {
  session: { id, title: "Fixture" }, status: { type }, todos: [], messagePage: { hasOlder: false, olderCursor: null },
  messages: [{ info: { id: "reply", role: "assistant", sessionID: id, time: { created: 1 } },
    parts: [{ id: "part", type: "text", sessionID: id, messageID: "reply", text }] }],
} });

const cache = getReactQueryClient();
const readSnapshot = (id = sessionId) => cache.getQueryData(snapshotKey(workspaceId, id));
const readTranscript = () => cache.getQueryData(transcriptKey(workspaceId, sessionId));
const readStatus = () => cache.getQueryData(statusKey(workspaceId, sessionId));
const makeBinding = () => {
  const controller = new AbortController();
  return {
    controller,
    binding: {
      workspaceId, transport: "product-snapshot" as const, hostSignal: controller.signal,
      productClient: createJuggleWorkServerClient({ baseUrl: origin, token: "fixture" }),
      snapshotPolling: { activeMs: 50, idleMs: 100, retryMs: 25 },
    },
  };
};

let respond: (req: Request) => Response | Promise<Response>;
let requests: Request[];
let fetchMock: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
let view: ReactTestRenderer | undefined;
let originalWindow: PropertyDescriptor | undefined;
let events: EventTarget;

beforeEach(() => {
  jest.useFakeTimers();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  events = new EventTarget();
  originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: Object.assign(events, {
    location: { search: "?runtime=product-snapshot", pathname: "/index.html" },
    localStorage: { getItem: () => "product-snapshot" },
  }) });
  requests = [];
  respond = () => { throw new Error("Unexpected network request"); };
  fetchMock = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    return respond(request);
  });
});

afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  cache.clear();
  jest.useRealTimers();
  fetchMock.mockRestore();
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
});

function paths() { return requests.map((req) => req.url.slice(origin.length)); }
async function advance(ms: number) { await act(async () => { jest.advanceTimersByTime(ms); }); }
async function mount(binding: ReturnType<typeof makeBinding>["binding"], id = sessionId, onReconnect?: () => void) {
  await act(async () => {
    const element = <ReactSessionRuntime workspaceId={workspaceId} sessionId={id} activeSessionIds={[id]} productSync={binding} onReconnect={onReconnect} />;
    if (view) view.update(element);
    else view = create(element);
  });
}

test("actual session runtime reconciles a product snapshot after a failed read without replaying an SDK stream", async () => {
  const { binding } = makeBinding();
  let phase = 0;
  let reconnects = 0;
  respond = (req) => {
    if (req.url.endsWith(capabilityPath)) return capability();
    if (phase++ === 0) return snapshot("longer provisional answer", "busy");
    if (phase === 2) return new Response(null, { status: 503 });
    return snapshot("final answer");
  };
  await mount(binding, sessionId, () => reconnects++);
  await advance(0);
  expect(readStatus()).toEqual({ type: "busy" });
  await advance(50);
  expect(readStatus()).toEqual({ type: "busy" });
  expect(readTranscript()).toEqual([expect.objectContaining({ id: "reply", parts: [expect.objectContaining({ text: "longer provisional answer" })] })]);
  await advance(25);
  expect(readStatus()).toEqual({ type: "idle" });
  expect(readTranscript()).toEqual([expect.objectContaining({ id: "reply", parts: [expect.objectContaining({ text: "final answer" })] })]);
  expect(reconnects).toBe(2);
  expect(paths()).toEqual([capabilityPath, snapshotPath(), snapshotPath(), capabilityPath, snapshotPath()]);
  expect(requests.every((req) => req.method === "GET" && req.redirect === "error" && req.headers.get("Authorization") === "Bearer fixture")).toBe(true);
});

test("reconnect and target changes share one flight; late reads cannot write after switch or revocation", async () => {
  const { binding, controller } = makeBinding();
  const second = "ses_second_fixture";
  let resolveFirst!: (result: Response) => void;
  let resolveRevoked!: (result: Response) => void;
  let secondReads = 0;
  respond = (req) => {
    if (req.url.endsWith(capabilityPath)) return capability();
    if (req.url.endsWith(snapshotPath())) return new Promise((resolve) => { resolveFirst = resolve; });
    if (secondReads++ === 0) return snapshot("visible", "idle", second);
    return new Promise((resolve) => { resolveRevoked = resolve; });
  };
  await mount(binding);
  await advance(0);
  const first = requests.at(-1)!;
  await mount(binding, second);
  events.dispatchEvent(new Event("online"));
  events.dispatchEvent(new Event("online"));
  await advance(300);
  expect(first.signal.aborted).toBe(true);
  expect(paths()).toEqual([capabilityPath, snapshotPath()]);
  await act(async () => resolveFirst(snapshot("late")));
  await advance(0);
  expect(paths()).toEqual([capabilityPath, snapshotPath(), capabilityPath, snapshotPath(second)]);
  expect(readSnapshot()).toBeUndefined();
  expect(readSnapshot(second)).toBeDefined();
  await advance(100);
  const revoked = requests.at(-1)!;
  controller.abort();
  expect(revoked.signal.aborted).toBe(true);
  expect(readSnapshot(second)).toBeUndefined();
  await act(async () => resolveRevoked(snapshot("revoked", "busy", second)));
  await advance(1_000);
  expect(readSnapshot(second)).toBeUndefined();
  expect(requests).toHaveLength(5);
});

test("missing or malformed capability fails closed and a conflicting SDK writer cannot mount", async () => {
  const { binding } = makeBinding();
  let checks = 0;
  respond = () => checks++ === 0 ? new Response(null, { status: 404 }) : Response.json({ mode: "legacy" });
  await mount(binding);
  const legacy = { workspaceId, baseUrl: `${origin}/workspace/${workspaceId}/opencode`, juggleworkToken: "fixture" };
  expect(() => ensureWorkspaceSessionSync(legacy)).toThrow("Conflicting session sync transports");
  await advance(0);
  await advance(25);
  expect(paths()).toEqual([capabilityPath, capabilityPath]);
  expect(readSnapshot()).toBeUndefined();
});

test("a snapshot for another session is not published or accepted for sending", async () => {
  const { binding } = makeBinding();
  respond = (req) => req.url.endsWith(capabilityPath) ? capability() : snapshot("wrong session", "busy", "ses_wrong");
  await mount(binding);
  await advance(0);
  expect(readSnapshot()).toBeUndefined();
  expect(readStatus()).toBeUndefined();
  expect(readSnapshot("ses_wrong")).toBeUndefined();
  await advance(25);
  expect(paths()).toEqual([capabilityPath, snapshotPath(), capabilityPath, snapshotPath()]);
});

test("default runtime opens the SDK stream without probing product capability", async () => {
  respond = (req) => req.url.endsWith("/session-runs") ? Response.json({ items: [] }) :
    new Response(new ReadableStream({
      start(controller) { req.signal.addEventListener("abort", () => controller.close(), { once: true }); },
    }), { headers: { "Content-Type": "text/event-stream" } });
  const input = { workspaceId, baseUrl: `${origin}/workspace/${workspaceId}/opencode`, juggleworkToken: "fixture" };
  const release = ensureWorkspaceSessionSync(input);
  try {
    await advance(0);
    expect(paths().sort()).toEqual([`/workspace/${workspaceId}/opencode/event`, `/workspace/${workspaceId}/session-runs`]);
    const { binding } = makeBinding();
    expect(() => ensureWorkspaceSessionSync(binding)).toThrow("Conflicting session sync transports");
  } finally {
    release();
  }
});

test("shared draft sender dispatches one bound product admission; uncertain delivery only refreshes reads", async () => {
  const { binding, controller } = makeBinding();
  const draft: ComposerDraft = { mode: "prompt", text: "synthetic message", parts: [{ type: "text", text: "synthetic message" }], attachments: [] };
  let accepted = false;
  let scopeMismatch = false;
  const startPath = `/workspace/${workspaceId}/sessions/${sessionId}/runs/start`;
  const runPath = `/workspace/${workspaceId}/sessions/${sessionId}/runs/${fixtureRunId}`;
  const runKey = verifiedRunKey(workspaceId, sessionId);
  let requestForRun = "";
  let runReads = 0;
  const evidence = (generation: number, state: "admitted" | "completed") => Response.json({ item: {
    workspaceId, sessionId, runId: fixtureRunId, generation, requestId: requestForRun,
    messageId: `msg_${"a".repeat(64)}`, revision: state === "completed" ? 3 : 2, state, startedAt: 1, updatedAt: 2,
  } });
  const startCalls: unknown[] = [];
  const send = createSessionDraftSender({
    sessionId, productSubmission: bindProductDraftSubmission(binding), canSubmit: () => true,
    captureContext: () => ({ isCurrent: () => true }),
  });
  respond = async (req) => {
    if (req.url.endsWith(capabilityPath)) return capability();
    if (req.url.endsWith(snapshotPath())) return snapshot(accepted ? "persisted answer" : "prior answer");
    if (req.url.endsWith(runPath)) {
      expect(req.method).toBe("GET");
      expect(req.redirect).toBe("error");
      expect(req.headers.get("authorization")).toBe("Bearer fixture");
      if (++runReads === 1) return evidence(1, "admitted");
      if (runReads === 2) return evidence(2, "completed");
      if (runReads === 3) return evidence(1, "completed");
      throw new Error("Unexpected run read after terminal evidence");
    }
    expect(req.url).toBe(origin + startPath);
    expect(req.method).toBe("POST");
    expect(req.headers.get("authorization")).toBe("Bearer fixture");
    const body = await req.json() as { startCommandCorrelationId: string };
    startCalls.push(body);
    if (!accepted) throw new Error("connection lost after dispatch");
    if (!scopeMismatch) requestForRun = body.startCommandCorrelationId;
    return Response.json({ disposition: "started", run: { workspaceId, sessionId: scopeMismatch ? "ses_other" : sessionId,
      runId: fixtureRunId, generation: 1, origin: "local-renderer", status: "starting",
      startCommandCorrelationId: body.startCommandCorrelationId } }, { status: 202 });
  };
  await mount(binding);
  await expect(send(draft, sessionId)).rejects.toThrow("尚未确认可发送");
  await advance(0);
  await expect(send({ ...draft, mode: "shell" }, sessionId)).rejects.toThrow("只支持直接发送纯文本消息");
  await expect(send(draft, "ses_untracked")).rejects.toThrow("尚未确认可发送");
  expect(startCalls).toHaveLength(0);
  const result = await send(draft, sessionId).catch((error: Error) => error.message);
  const requestId = (startCalls[0] as { startCommandCorrelationId: string }).startCommandCorrelationId;
  expect(result).toContain(requestId);
  expect(startCalls[0]).toEqual({
    origin: "local-renderer", startCommandCorrelationId: requestId,
    prompt: { parts: [{ type: "text", text: draft.text }] },
  });
  await advance(0);
  expect(startCalls).toHaveLength(1);
  expect(paths()).toEqual([capabilityPath, snapshotPath(), startPath, snapshotPath()]);

  accepted = true;
  expect(await send(draft, sessionId)).toEqual({ outcome: "sent", bypassed: true });
  expect(readStatus()).toEqual({ type: "idle" }); // Admission is not a runtime status event.
  expect(cache.getQueryData(runKey)).toBeUndefined(); // Nor is it observed evidence.
  await expect(send(draft, sessionId)).rejects.toThrow("尚未确认可发送");
  expect(startCalls).toHaveLength(2);
  await advance(0);
  expect(readTranscript()).toEqual([expect.objectContaining({ parts: [expect.objectContaining({ text: "persisted answer" })] })]);
  expect(cache.getQueryData(runKey)).toMatchObject({ state: "admitted", generation: 1, requestId: requestForRun });
  events.dispatchEvent(new Event("online"));
  await advance(0);
  expect(paths().slice(-3)).toEqual([capabilityPath, snapshotPath(), runPath]);
  expect(cache.getQueryData(runKey)).toMatchObject({ state: "admitted" }); // Ignore a completion for the wrong generation.
  await advance(50);
  expect(cache.getQueryData(runKey)).toMatchObject({ state: "completed", generation: 1 });
  await advance(300);
  expect(runReads).toBe(3); // Terminal evidence stops run polls, not transcript sync.
  scopeMismatch = true;
  await expect(send(draft, sessionId)).rejects.toThrow("发送结果待确认");
  controller.abort();
  expect(await send(draft, sessionId)).toEqual({ outcome: "cancelled", reason: "context_changed" });
  expect(startCalls).toHaveLength(3);
  expect(cache.getQueryData(runKey)).toBeUndefined();
});

test("an in-flight exact run read cannot publish after its host binding is revoked", async () => {
  const { binding, controller } = makeBinding();
  const startPath = `/workspace/${workspaceId}/sessions/${sessionId}/runs/start`;
  const runPath = `/workspace/${workspaceId}/sessions/${sessionId}/runs/${fixtureRunId}`;
  let requestId = "";
  let resolveRun!: (response: Response) => void;
  respond = async (req) => {
    if (req.url.endsWith(capabilityPath)) return capability();
    if (req.url.endsWith(snapshotPath())) return snapshot("read");
    if (req.url.endsWith(startPath)) {
      requestId = (await req.json() as { startCommandCorrelationId: string }).startCommandCorrelationId;
      return Response.json({ disposition: "started", run: { workspaceId, sessionId, runId: fixtureRunId, generation: 1,
        origin: "local-renderer", status: "starting", startCommandCorrelationId: requestId } }, { status: 202 });
    }
    expect(req.url).toBe(origin + runPath);
    return new Promise((resolve) => { resolveRun = resolve; });
  };
  await mount(binding);
  await advance(0);
  const send = createSessionDraftSender({ sessionId, productSubmission: bindProductDraftSubmission(binding), canSubmit: () => true,
    captureContext: () => ({ isCurrent: () => true }) });
  await expect(send({ mode: "prompt", text: "synthetic", parts: [{ type: "text", text: "synthetic" }], attachments: [] }, sessionId)).resolves.toMatchObject({ outcome: "sent" });
  await advance(0);
  const read = requests.at(-1)!;
  expect(read.url).toBe(origin + runPath);
  controller.abort();
  expect(read.signal.aborted).toBe(true);
  await act(async () => resolveRun(Response.json({ item: { workspaceId, sessionId, requestId, runId: fixtureRunId,
    generation: 1, messageId: `msg_${"a".repeat(64)}`, state: "completed", revision: 3, startedAt: 1, updatedAt: 2 } })));
  await advance(1_000);
  expect(requests.filter((req) => req.method === "POST")).toHaveLength(1);
  expect(cache.getQueryData(verifiedRunKey(workspaceId, sessionId))).toBeUndefined();
});

test("a second consumer shares tracking but a different host binding cannot attach to the workspace", async () => {
  const { binding } = makeBinding();
  const release = ensureWorkspaceSessionSync(binding);
  const untrack = trackWorkspaceSessionSync(binding, sessionId);
  try {
    expect(() => ensureWorkspaceSessionSync(makeBinding().binding)).toThrow("Conflicting product snapshot host binding");
    expect(() => ensureWorkspaceSessionSync({ ...binding, workspaceId: "rem_invalid" })).toThrow("host-selected local workspace");
    expect(() => ensureWorkspaceSessionSync({ ...binding, productClient: { ...binding.productClient, baseUrl: "https://fixture.invalid" } })).toThrow("host-selected local workspace");
    respond = (req) => req.url.endsWith(capabilityPath) ? capability() : snapshot("shared");
    await mount(binding);
    await advance(0);
    untrack();
    release();
    await advance(100);
    expect(paths()).toEqual([capabilityPath, snapshotPath(), snapshotPath()]);
  } finally {
    untrack();
    release();
  }
});
