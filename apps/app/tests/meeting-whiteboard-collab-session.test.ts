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

test("polling does not remove new elements or roll back edits while their write is pending", async () => {
  const clock = fakeClock();
  const h = harness();
  h.pages.push(async () => page({ elements: [el("existing", 1, 1)], revision: 1, throughRevision: 1 }));
  h.pages.push(async () => page({ elements: [el("remote", 1, 1)], revision: 2, throughRevision: 2 }));
  let finish!: (result: WhiteboardWriteResult) => void;
  h.writes.push(() => new Promise(resolve => { finish = resolve; }));
  const sync = createWhiteboardSync({ meetingId: "m1", sessionId: "s1", transport: h.transport as never, clock: clock.clock });
  let scene: readonly { id: string; version: number }[] = [];
  sync.onScene(elements => { scene = elements; });
  await sync.open();
  sync.submit([el("existing", 2, 1), el("new", 1, 1)]);
  await clock.advance(2_000);
  expect(scene.map(({ id, version }) => [id, version]).sort()).toEqual([["existing", 2], ["new", 1], ["remote", 1]]);
  finish({ revision: 3, accepted: ["existing"], rejected: [el("new", 2, 1)] });
  h.pages.push(async () => page({ elements: [el("new", 2, 1)], revision: 4, throughRevision: 4 }));
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(scene.find(element => element.id === "new")?.version).toBe(2);
  sync.close();
});

test("an older accepted receipt cannot roll back a newer version already fetched", async () => {
  const clock = fakeClock();
  const h = harness();
  h.pages.push(async () => page());
  h.pages.push(async () => page({ elements: [el("shared", 3, 1)], revision: 3, throughRevision: 3 }));
  let finish!: (result: WhiteboardWriteResult) => void;
  h.writes.push(() => new Promise(resolve => { finish = resolve; }));
  const sync = createWhiteboardSync({ meetingId: "m1", sessionId: "s1", transport: h.transport as never, clock: clock.clock });
  let version: number | undefined;
  sync.onScene(elements => { version = elements.find(element => element.id === "shared")?.version; });
  await sync.open();
  sync.submit([el("shared", 2, 1)]);
  await clock.advance(2_000);
  finish({ revision: 2, accepted: ["shared"], rejected: [] });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await clock.advance(2_000);
  expect(version).toBe(3);
  sync.close();
});

test("the receiver gets completed geometry when the editor mutates an in-flight element", async () => {
  const sender = harness();
  const receiver = harness();
  const clock = fakeClock();
  let stored: WhiteboardElementsPage["elements"] = [];
  let revision = 0;
  let release!: () => void;
  const firstReceipt = new Promise<void>(resolve => { release = resolve; });
  const write: (typeof sender.writes)[number] = async ({ elements }) => {
    // Like HTTP, capture the request body before the editor can mutate it.
    stored = JSON.parse(JSON.stringify(elements));
    const nextRevision = ++revision;
    if (nextRevision === 1) await firstReceipt;
    return { revision: nextRevision, accepted: elements.map(element => element.id), rejected: [] };
  };
  const read = async () => page({ elements: stored, revision, throughRevision: revision });
  sender.writes.push(write, write);
  receiver.pages.push(read, read, read);
  const a = createWhiteboardSync({ meetingId: "m1", sessionId: "s1", transport: sender.transport as never, clock: clock.clock });
  const b = createWhiteboardSync({ meetingId: "m1", sessionId: "s2", transport: receiver.transport as never, clock: clock.clock });
  let scene: readonly Record<string, unknown>[] = [];
  b.onScene(elements => { scene = elements; });

  try {
    await a.open();
    await b.open();
    const stroke = { ...el("stroke", 1, 7), type: "freedraw", isDeleted: false, points: [[0, 0]] };
    const rectangle = { ...el("rectangle", 1, 8), type: "rectangle", isDeleted: false, width: 0, height: 0 };
    a.submit([stroke, rectangle]);
    b.receiveNotice(notice(1));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(scene.find(x => x.id === "stroke")?.points).toEqual([[0, 0]]);
    expect(scene.find(x => x.id === "rectangle")).toMatchObject({ width: 0, height: 0 });

    Object.assign(stroke, { version: 3, versionNonce: 9, points: [[0, 0], [20, 30], [40, 50]] });
    Object.assign(rectangle, { version: 3, versionNonce: 10, width: 60, height: 40 });
    a.submit([stroke, rectangle]);
    release();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    b.receiveNotice(notice(2));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(scene.find(x => x.id === "stroke")?.points).toEqual([[0, 0], [20, 30], [40, 50]]);
    expect(scene.find(x => x.id === "rectangle")).toMatchObject({ width: 60, height: 40 });
  } finally {
    a.close();
    b.close();
  }
});

test("editing a received shape in place does not mutate the confirmed copy", async () => {
  const h = harness();
  const clock = fakeClock();
  h.pages.push(async () => page({ elements: [{ ...el("rect", 1, 7), type: "rectangle", isDeleted: false, width: 10 }] }));
  const sync = createWhiteboardSync({ meetingId: "m1", sessionId: "s1", transport: h.transport as never, clock: clock.clock });
  let scene: readonly Record<string, unknown>[] = [];
  sync.onScene(elements => { scene = elements; });
  try {
    await sync.open();
    const rect = Object.assign(scene[0], { version: 2, versionNonce: 9, width: 60 });
    sync.submit([rect as { id: string; version: number; versionNonce: number }]);
    expect(h.writeCalls[0]?.elements).toMatchObject([{ id: "rect", version: 2, width: 60 }]);
  } finally {
    sync.close();
  }
});

test("an unchanged submission does not block the next real edit", async () => {
  const clock = fakeClock();
  const h = harness();
  h.pages.push(async () => page({ elements: [el("confirmed", 1, 1)], revision: 1, throughRevision: 1 }));
  const sync = createWhiteboardSync({ meetingId: "m1", sessionId: "s1", transport: h.transport as never, clock: clock.clock });
  await sync.open();
  sync.submit([el("confirmed", 1, 1)]);
  sync.submit([el("next", 1, 1)]);
  expect(h.writeCalls.map(call => call.elements.map(element => element.id))).toEqual([["next"]]);
  sync.close();
});

test("passive discovery does not create a board when nobody has started sharing", async () => {
  const clock = fakeClock();
  const h = harness();
  let creates = 0;
  const transport = { ...h.transport, list: async () => [], create: async () => { creates++; return (await h.transport.list())[0]; } };
  const sync = createWhiteboardSync({ meetingId: "m1", sessionId: "s1", transport: transport as never, clock: clock.clock });
  const state = await sync.open({ createIfMissing: false });
  expect(creates).toBe(0);
  expect(state.board).toBeNull();
  sync.close();
});

test("a reopened canvas gets the latest pending edits before the next scan", async () => {
  const clock = fakeClock();
  const h = harness();
  let finish!: (result: WhiteboardWriteResult) => void;
  h.writes.push(() => new Promise(resolve => { finish = resolve; }));
  const sync = createWhiteboardSync({ meetingId: "m1", sessionId: "s1", transport: h.transport as never, clock: clock.clock });
  await sync.open();
  const detach = sync.onScene(() => {});
  sync.submit([el("pending", 1, 1)]);
  detach();
  sync.submit([el("queued", 1, 1)]);
  let ids: string[] = [];
  sync.onScene(scene => { ids = scene.map(element => element.id); });
  expect(ids).toEqual(["pending", "queued"]);
  finish({ revision: 1, accepted: ["pending"], rejected: [] });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(h.writeCalls.map(call => call.elements.map(element => element.id))).toEqual([["pending"], ["queued"]]);
  sync.close();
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
