import { expect, test } from "bun:test";
import { createWhiteboardSync } from "../src/react-app/domains/meeting/whiteboard-collab/session";
import type { WhiteboardElementsPage, WhiteboardView, WhiteboardWriteResult } from "@jugglework/types/meeting-whiteboard";
import type { MeetingCollabNotice } from "@jugglework/types/meeting-annotation";
import type { WhiteboardHttpResponse } from "../src/react-app/domains/meeting/whiteboard-collab/transport";

const view = (over: Partial<WhiteboardView> = {}): WhiteboardView => ({
  id: "b1", schemaVersion: 1, meetingId: "m1", status: "active", revision: 0, createdByUserId: "u1", ...over,
});
const page = (over: Partial<WhiteboardElementsPage> = {}): WhiteboardElementsPage => ({
  elements: [], revision: 0, throughRevision: 0, status: "active", hasMore: false, nextCursor: null, ...over,
});
const notice = (revision = 1): MeetingCollabNotice => ({
  schemaVersion: 1, kind: "whiteboard", meetingId: "m1", resourceId: "b1", revision,
});
const el = (id: string, v: number, n: number) => ({ id, version: v, versionNonce: n });

function fakeClock() {
  let now = 0, seq = 0;
  const queue = new Map<number, { at: number; fn: () => void }>();
  return {
    clock: {
      setTimeout(fn: () => void, ms: number) { const handle = ++seq; queue.set(handle, { at: now + ms, fn }); return handle; },
      clearTimeout(handle: unknown) { queue.delete(handle as number); },
    },
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        const due = [...queue.entries()].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        queue.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        for (let i = 0; i < 6; i++) await Promise.resolve();
      }
      now = target;
    },
  };
}

function harness() {
  const pageCalls: { after: number; cursor: string | null }[] = [];
  const writeCalls: { requestId: string; baseRevision: number; elements: { id: string; version: number }[] }[] = [];
  const pages: ((call: { after: number; cursor: string | null }) => Promise<WhiteboardElementsPage>)[] = [];
  const writes: ((input: { requestId: string; elements: { id: string; version: number }[] }) => Promise<WhiteboardWriteResult>)[] = [];
  const transport = {
    capabilities: async () => ({ enabled: true, files: false }),
    list: async () => [view()],
    get: async () => view(),
    create: async () => view(),
    page: async (_m: string, _b: string, after: number, cursor: string | null) => {
      const call = { after, cursor };
      pageCalls.push(call);
      const handler = pages.shift();
      return handler ? handler(call) : page({ revision: after, throughRevision: after });
    },
    write: async (_m: string, _b: string, input: { requestId: string; baseRevision: number; elements: { id: string; version: number }[] }) => {
      writeCalls.push(input);
      const handler = writes.shift();
      return handler ? handler(input) : { revision: 1, accepted: input.elements.map(e => e.id), rejected: [] };
    },
    control: async () => view(),
    dispose() {},
  };
  return { transport, pageCalls, writeCalls, pages, writes };
}

const failure = (status: number, code: string, retryAfterMs?: number): WhiteboardHttpResponse =>
  ({ status, body: { error: code }, retryAfterMs });

test("a full scan is required before the watermark moves", async () => {
  const clock = fakeClock();
  const h = harness();
  h.pages.push(async () => page({ throughRevision: 6, revision: 9, hasMore: true, nextCursor: "c1" }));
  h.pages.push(async () => page({ throughRevision: 6, revision: 9, hasMore: false }));
  const sync = createWhiteboardSync({ meetingId: "m1", sessionId: "s1", transport: h.transport as never, clock: clock.clock });

  const state = await sync.open();
  expect(state.board?.id).toBe("b1");
  expect(state.revision).toBe(6);           // throughRevision, not the board revision 9
  expect(h.pageCalls).toEqual([{ after: 0, cursor: null }, { after: 0, cursor: "c1" }]);
  expect(state.status).toBe("ready");
});

test("notices during an in-flight scan do not start a second pass", async () => {
  const clock = fakeClock();
  const h = harness();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  h.pages.push(async () => { await gate; return page({ throughRevision: 3, revision: 3 }); });
  const sync = createWhiteboardSync({ meetingId: "m1", sessionId: "s1", transport: h.transport as never, clock: clock.clock });

  const opening = sync.open();
  await Promise.resolve();
  sync.receiveNotice(notice());
  sync.receiveNotice(notice());
  sync.receiveNotice(notice());
  release();
  await opening;

  expect(h.pageCalls.length).toBe(1);
});

test("a write receipt never advances the read watermark", async () => {
  const clock = fakeClock();
  const h = harness();
  h.pages.push(async () => page({ throughRevision: 10, revision: 10 }));
  h.writes.push(async (input) => ({ revision: 12, accepted: input.elements.map(e => e.id), rejected: [] }));
  h.pages.push(async () => page({ throughRevision: 12, revision: 12 }));
  const sync = createWhiteboardSync({ meetingId: "m1", sessionId: "s1", transport: h.transport as never, clock: clock.clock });

  await sync.open();
  sync.submit([el("e", 1, 1)]);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(h.writeCalls.length).toBe(1);
  expect(sync.state().revision).toBe(10);   // 12 came from the receipt only

  sync.receiveNotice(notice(12));
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(h.pageCalls.at(-1)).toEqual({ after: 10, cursor: null });
});

test("a retry re-sends the same requestId and payload", async () => {
  const clock = fakeClock();
  const h = harness();
  h.pages.push(async () => page({ throughRevision: 0, revision: 0 }));
  h.writes.push(async () => { throw Object.assign(new Error("timeout"), { name: "WhiteboardTransportError", status: 0, code: "unknown_outcome" }); });
  h.pages.push(async () => page({ throughRevision: 0, revision: 0 }));
  h.writes.push(async (input) => ({ revision: 1, accepted: input.elements.map(e => e.id), rejected: [] }));
  const sync = createWhiteboardSync({ meetingId: "m1", sessionId: "s1", transport: h.transport as never, clock: clock.clock });

  await sync.open();
  sync.submit([el("e", 2, 1)]);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(h.writeCalls.length).toBe(1);

  await clock.advance(10_000);
  expect(h.writeCalls.length).toBe(2);
  expect(h.writeCalls[1].requestId).toBe(h.writeCalls[0].requestId);
  expect(h.writeCalls[1].elements).toEqual(h.writeCalls[0].elements);
});

test("a locked board is readonly and a closed one stops syncing", async () => {
  {
    const clock = fakeClock();
    const h = harness();
    h.pages.push(async () => page({ status: "locked", throughRevision: 2, revision: 2 }));
    const sync = createWhiteboardSync({ meetingId: "m1", sessionId: "s1", transport: h.transport as never, clock: clock.clock });
    expect((await sync.open()).status).toBe("readonly");
    sync.close();
  }
  {
    const clock = fakeClock();
    const h = harness();
    h.pages.push(async () => page({ status: "closed", throughRevision: 2, revision: 2 }));
    const sync = createWhiteboardSync({ meetingId: "m1", sessionId: "s1", transport: h.transport as never, clock: clock.clock });
    const state = await sync.open();
    expect(state.status).toBe("closed");
    expect(state.reason).toBe("whiteboard_closed");
  }
});

test("network failure marks offline and hides nothing", async () => {
  const clock = fakeClock();
  const h = harness();
  h.pages.push(async () => { throw new Error("boom"); });
  const sync = createWhiteboardSync({ meetingId: "m1", sessionId: "s1", transport: h.transport as never, clock: clock.clock });
  const state = await sync.open();
  expect(state.status).toBe("offline");
  expect(state.board?.id).toBe("b1");
});
