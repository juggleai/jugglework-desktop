import { expect, test } from "bun:test";
import { parseAnnotationSnapshot, type AnnotationSnapshot } from "@jugglework/types/meeting-annotation";
import { AnnotationTransportError, type AnnotationTransport } from "../src/react-app/domains/meeting/collaboration/transport";
import { createSharerLifecycle, type SharerLifecycleDeps } from "../src/react-app/domains/meeting/collaboration/sharer-lifecycle";

const SELF = "sess-a";
function snapshot(sourceId: string, epoch: string): AnnotationSnapshot {
  const parsed = parseAnnotationSnapshot({
    schemaVersion: 1, meetingId: "m1", sourceId, sourceEpoch: epoch, revision: 0, permissionVersion: 1, participantsAllowed: false,
    status: "active", clearRevision: 0, presentedRevision: 0, ownerUserId: "ua", ownerSessionId: SELF, kind: "screen",
    width: 1920, height: 1080, elements: [], myUndo: [], myActorSeq: 0,
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
}

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function harness(overrides: {
  enabled?: boolean; localFlag?: boolean; createGate?: Promise<void>; canvasStart?: () => Promise<{ collabId: string }>;
  context?: SharerLifecycleDeps["context"]; shape?: SharerLifecycleDeps["shape"];
  capabilitiesFail?: boolean; createFail?: boolean; canvasDiagnose?: (entry: unknown) => void;
} = {}) {
  const log: string[] = [];
  const notices: string[] = [];
  const reasons: string[] = [];
  let epochs = 0;
  const transports: Array<{ disposed: boolean }> = [];
  const deps: SharerLifecycleDeps = {
    context: overrides.context ?? (() => ({ meetingId: "m1", sessionId: SELF, chatroomId: "room" })),
    shape: overrides.shape ?? (() => ({ kind: "screen", width: 1920, height: 1080 })),
    localFlag: async () => overrides.localFlag ?? true,
    transport() {
      const record = { disposed: false };
      transports.push(record);
      const t: AnnotationTransport = {
        capabilities: async () => { if (overrides.capabilitiesFail) throw new Error("network"); return { enabled: overrides.enabled ?? true, leaseTtlMs: 15_000 }; },
        async createSource(_m, input) { await overrides.createGate; if (overrides.createFail) throw new AnnotationTransportError(403, "forbidden"); log.push(`create:${input.width}x${input.height}`); return snapshot(input.sourceId, `ep${++epochs}`); },
        listSources: async () => [],
        snapshot: async key => snapshot(key.sourceId, key.sourceEpoch),
        events: async (_key, after) => ({ events: [], throughRevision: after, hasMore: false }),
        submit: () => Promise.reject(new Error("unused")),
        async control(key, input) { log.push(`${input.action}${"reason" in input ? ":" + input.reason : ""}@${key.sourceEpoch}`); return snapshot(key.sourceId, key.sourceEpoch); },
        renewLease: async () => {},
        dispose: () => { record.disposed = true; },
      };
      return t;
    },
    subscribeNotices: () => () => {},
    canvas: {
      start: overrides.canvasStart ?? (async () => { log.push("canvas-start"); return { collabId: "c1" }; }),
      write: async () => ({ ok: true }),
      events: () => () => {},
      diagnose: overrides.canvasDiagnose,
    },
    notify: message => notices.push(message),
    diagnose: reason => reasons.push(reason),
  };
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  return { lifecycle: createSharerLifecycle(deps), log, notices, reasons, transports, flush };
}

test("disabled locally or on the server: no source and the transport is released", async () => {
  for (const options of [{ localFlag: false }, { enabled: false }]) {
    const h = harness(options);
    expect(await h.lifecycle.prepare()).toBe(false);
    expect(h.log).toEqual([]);
    expect(h.lifecycle.active()).toBe(false);
    expect(h.transports.every(t => t.disposed)).toBe(true);
    expect(h.notices).toEqual([]);                      // disabled is the normal case, not an error
  }
});

test("every way prepare() can fall back to local annotation is reported with its own reason", async () => {
  const cases: Array<{ name: string; options: Parameters<typeof harness>[0]; reason: string; notice: boolean }> = [
    { name: "no meeting lease", options: { context: () => null }, reason: "no-meeting", notice: true },
    { name: "share size unknown", options: { shape: () => null }, reason: "no-share-shape", notice: true },
    { name: "local flag off", options: { localFlag: false }, reason: "local-disabled", notice: false },
    { name: "server off", options: { enabled: false }, reason: "server-disabled", notice: false },
    { name: "capabilities failed", options: { capabilitiesFail: true }, reason: "capabilities-failed", notice: true },
    { name: "create failed", options: { createFail: true }, reason: "create-failed", notice: true },
  ];
  for (const { name, options, reason, notice } of cases) {
    const h = harness(options);
    expect([name, await h.lifecycle.prepare()]).toEqual([name, false]);
    expect([name, h.reasons]).toEqual([name, [reason]]);
    expect([name, h.notices.length]).toEqual([name, notice ? 1 : 0]);   // normal "off" stays quiet, faults tell the user
  }
});

test("a successful prepare reports no fallback reason", async () => {
  const h = harness();
  expect(await h.lifecycle.prepare()).toBe(true);
  expect(h.reasons).toEqual([]);
  expect(h.notices).toEqual([]);
});

test("a prepare superseded by close() is not a fault and reports nothing", async () => {
  const gate = deferred<void>();
  const h = harness({ createGate: gate.promise });
  const preparing = h.lifecycle.prepare();
  await h.flush();
  h.lifecycle.close("owner");
  gate.resolve();
  expect(await preparing).toBe(false);
  expect(h.reasons).toEqual([]);
  expect(h.notices).toEqual([]);
});

test("prepare creates a source sized to the share; close sends the given reason", async () => {
  const h = harness();
  expect(await h.lifecycle.prepare()).toBe(true);
  expect(h.lifecycle.active()).toBe(true);
  expect(h.log).toEqual(["create:1920x1080"]);
  await h.lifecycle.attachCanvas();
  expect(h.log).toContain("canvas-start");
  h.lifecycle.close("share-stopped");
  await h.flush();
  expect(h.log.at(-1)).toBe("close:share-stopped@ep1");
  expect(h.lifecycle.active()).toBe(false);
});

test("preparing again closes the previous epoch first (e.g. reopening after a resize)", async () => {
  const h = harness();
  await h.lifecycle.prepare();
  await h.lifecycle.prepare();
  await h.flush();
  expect(h.log).toEqual(["create:1920x1080", "close:owner@ep1", "create:1920x1080"]);
});

test("a create that fails after close() was already requested is not reported as a fault", async () => {
  const gate = deferred<void>();
  const h = harness({ createGate: gate.promise, createFail: true });
  const preparing = h.lifecycle.prepare();
  await h.flush();
  h.lifecycle.close("owner");                           // the user turned annotation off while creating
  gate.resolve();
  expect(await preparing).toBe(false);
  expect(h.reasons).toEqual([]);
  expect(h.notices).toEqual([]);
});

test("a source created after close is closed and never becomes active", async () => {
  const gate = deferred<void>();
  const h = harness({ createGate: gate.promise });
  const preparing = h.lifecycle.prepare();
  await h.flush();
  h.lifecycle.close("owner");                           // the user turned annotation off while creating
  gate.resolve();
  expect(await preparing).toBe(false);
  await h.flush();
  expect(h.lifecycle.active()).toBe(false);
  expect(h.log).toEqual(["create:1920x1080", "close:owner@ep1"]);
});

test("a canvas that cannot start collaboration closes the source and falls back to local annotation", async () => {
  const h = harness({ canvasStart: async () => { throw new Error("标注已结束"); } });
  await h.lifecycle.prepare();
  await h.lifecycle.attachCanvas();
  await h.flush();
  expect(h.lifecycle.active()).toBe(false);
  expect(h.log.at(-1)).toBe("close:owner@ep1");
  expect(h.notices).toHaveLength(1);
});

test("the canvas diagnostics hook is handed through to the canvas binding", async () => {
  const entries: Array<{ step?: string }> = [];
  const h = harness({ canvasDiagnose: entry => entries.push(entry as { step?: string }) });
  await h.lifecycle.prepare();
  await h.lifecycle.attachCanvas();
  await h.flush();
  // The source feeds its state to the new canvas binding, which sends the first scene.
  expect(entries.map(e => e.step)).toEqual(["feed", "send", "write"]);
});

test("semanticBinding is the same object for one source and null without one", async () => {
  const h = harness();
  expect(h.lifecycle.semanticBinding()).toBeNull();
  await h.lifecycle.prepare();
  const first = h.lifecycle.semanticBinding();
  expect(first).not.toBeNull();
  expect(h.lifecycle.semanticBinding()).toBe(first);
  h.lifecycle.close("owner");
  expect(h.lifecycle.semanticBinding()).toBeNull();
});

test("openAnnotationWithCollab: canvas only for the canvas path, and only after annotation opened", async () => {
  const { openAnnotationWithCollab } = await import("../src/react-app/domains/meeting/collaboration/sharer-lifecycle");
  const run = async (options: { collab: boolean; selected?: boolean; active?: boolean; openFails?: boolean }) => {
    const log: string[] = [];
    const lifecycle = {
      prepare: async () => { log.push("prepare"); return options.collab; },
      attachCanvas: async () => { log.push("attach"); },
      close: (reason: string) => { log.push(`close:${reason}`); },
    };
    const result = openAnnotationWithCollab({
      lifecycle,
      open: async () => { log.push("open"); if (options.openFails) throw new Error("no"); },
      readState: async () => ({ active: options.active ?? true, ...(options.selected ? { selected: true } : {}) }),
    }).then(() => "ok", () => "failed");
    return { result: await result, log };
  };
  expect(await run({ collab: true })).toEqual({ result: "ok", log: ["prepare", "open", "attach"] });
  expect(await run({ collab: true, selected: true })).toEqual({ result: "ok", log: ["prepare", "open"] });
  expect(await run({ collab: true, active: false })).toEqual({ result: "ok", log: ["prepare", "open"] });
  expect(await run({ collab: false })).toEqual({ result: "ok", log: ["prepare", "open"] });
  expect(await run({ collab: true, openFails: true })).toEqual({ result: "failed", log: ["prepare", "open", "close:owner"] });
  expect(await run({ collab: false, openFails: true })).toEqual({ result: "failed", log: ["prepare", "open"] });
});

test("collabCloseReason maps annotation exits to source close reasons", async () => {
  const { collabCloseReason } = await import("../src/react-app/domains/meeting/collaboration/sharer-lifecycle");
  expect(collabCloseReason("resized")).toBe("resized");
  expect(collabCloseReason("target-closed")).toBe("share-stopped");
  expect(collabCloseReason("tracking-lost")).toBe("owner");
  expect(collabCloseReason(undefined)).toBe("owner");
});

test("annotationEndText explains known reasons and falls back per role", async () => {
  const { annotationEndText } = await import("../src/react-app/domains/meeting/collaboration/end-reason");
  expect(annotationEndText("host", "sharer")).toBe("主持人已结束标注。");
  expect(annotationEndText("lease-expired", "viewer")).toBe("与服务端的标注连接已中断，标注已结束。");
  expect(annotationEndText("weird", "sharer")).toBe("多人标注已结束，你仍可继续共享。");
  expect(annotationEndText(undefined, "viewer")).toBe("共享画面上的标注已结束。");
});
