import { expect, test } from "bun:test";
import type { AnnotationElement, AnnotationSourceKey } from "@jugglework/types/meeting-annotation";
import {
  createAnnotationPresentation, toPresentedElements,
  type PresentationTarget,
} from "../src/react-app/domains/meeting/collaboration/presentation";

const key: AnnotationSourceKey = { schemaVersion: 1, meetingId: "m1", sourceId: "src1", sourceEpoch: "ep1" };
const nextEpoch: AnnotationSourceKey = { ...key, sourceEpoch: "ep2" };

const element = (id: string, points = [0.1, 0.1, 0.2, 0.2]): AnnotationElement => ({
  id, type: "stroke", color: "#ef4444", size: 4, highlight: false, points,
  authorUserId: "ub", authorSessionId: "sess-b", createdRevision: 1,
});

type Deferred = { resolve(value: { ok: boolean; reason?: string }): void; reject(error: unknown): void };

function harness() {
  const writes: Array<{ key: AnnotationSourceKey; revision: number; ids: string[]; done: Deferred }> = [];
  const cleared: AnnotationSourceKey[] = [];
  const presented: Array<{ key: AnnotationSourceKey; revision: number }> = [];
  const failures: Array<{ key: AnnotationSourceKey; reason: string }> = [];
  let disposed = 0;
  const target: PresentationTarget = {
    write(writeKey, revision, scene) {
      return new Promise((resolve, reject) => {
        writes.push({ key: writeKey, revision, ids: scene.map(e => e.id), done: { resolve, reject } });
      });
    },
    async clear(clearKey) { cleared.push(clearKey); },
    dispose() { disposed++; },
  };
  const presentation = createAnnotationPresentation({
    target,
    onPresented: (presentedKey, revision) => presented.push({ key: presentedKey, revision }),
    onFailed: (failedKey, reason) => failures.push({ key: failedKey, reason }),
  });
  const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  return { presentation, writes, cleared, presented, failures, flush, disposed: () => disposed };
}

test("writes are serialized and coalesced to the latest revision", async () => {
  const h = harness();
  void h.presentation.apply(key, 1, [element("a")]);
  void h.presentation.apply(key, 2, [element("a"), element("b")]);
  void h.presentation.apply(key, 3, [element("a"), element("b"), element("c")]);
  await h.flush();
  expect(h.writes.map(w => w.revision)).toEqual([1]);           // one in flight at a time
  h.writes[0].done.resolve({ ok: true });
  await h.flush();
  expect(h.writes.map(w => w.revision)).toEqual([1, 3]);        // revision 2 was superseded
  h.writes[1].done.resolve({ ok: true });
  await h.flush();
  expect(h.presented.map(p => p.revision)).toEqual([1, 3]);
  expect(h.failures).toEqual([]);
});

test("apply resolves ok only once that revision or a later one is on screen", async () => {
  const h = harness();
  const first = h.presentation.apply(key, 1, [element("a")]);
  const second = h.presentation.apply(key, 2, [element("b")]);
  await h.flush();
  h.writes[0].done.resolve({ ok: true });
  await h.flush();
  h.writes[1].done.resolve({ ok: true });
  expect(await first).toEqual({ ok: true });
  expect(await second).toEqual({ ok: true });
});

test("an older or repeated revision for the same source is ignored", async () => {
  const h = harness();
  void h.presentation.apply(key, 5, [element("a")]);
  await h.flush();
  h.writes[0].done.resolve({ ok: true });
  await h.flush();
  expect(await h.presentation.apply(key, 5, [element("a")])).toEqual({ ok: true });
  expect(await h.presentation.apply(key, 4, [])).toEqual({ ok: true });
  await h.flush();
  expect(h.writes.length).toBe(1);
});

test("a late native ACK from the previous epoch never confirms the new epoch", async () => {
  const h = harness();
  void h.presentation.apply(key, 7, [element("old")]);
  await h.flush();
  // The source is resized: a new epoch starts while epoch 1 is still being written.
  void h.presentation.apply(nextEpoch, 1, [element("new")]);
  await h.flush();
  h.writes[0].done.resolve({ ok: true });                       // the late ACK for ep1
  await h.flush();
  expect(h.presented).toEqual([]);                              // ep1 is retired; nothing to report
  expect(h.writes.map(w => [w.key.sourceEpoch, w.revision])).toEqual([["ep1", 7], ["ep2", 1]]);
  h.writes[1].done.resolve({ ok: true });
  await h.flush();
  expect(h.presented).toEqual([{ key: nextEpoch, revision: 1 }]);
});

test("a new epoch starts from revision zero, even below the old epoch's revision", async () => {
  const h = harness();
  void h.presentation.apply(key, 9, [element("old")]);
  await h.flush();
  h.writes[0].done.resolve({ ok: true });
  await h.flush();
  // Revisions restart per epoch: revision 2 of ep2 is new, not "already on screen".
  const result = h.presentation.apply(nextEpoch, 2, [element("new")]);
  await h.flush();
  expect(h.writes.map(w => [w.key.sourceEpoch, w.revision])).toEqual([["ep1", 9], ["ep2", 2]]);
  h.writes[1].done.resolve({ ok: true });
  expect(await result).toEqual({ ok: true });
});

test("a native failure reports presentation-failed and leaves the scene for a retry", async () => {
  const h = harness();
  const result = h.presentation.apply(key, 3, [element("a")]);
  await h.flush();
  h.writes[0].done.resolve({ ok: false, reason: "native-write-failed" });
  expect(await result).toEqual({ ok: false, reason: "native-write-failed" });
  expect(h.failures).toEqual([{ key, reason: "native-write-failed" }]);
  expect(h.presented).toEqual([]);
  // The accepted scene is not rolled back: the next apply writes it again.
  void h.presentation.apply(key, 3, [element("a")]);
  await h.flush();
  expect(h.writes.map(w => w.revision)).toEqual([3, 3]);
});

test("a thrown write is treated as a native failure", async () => {
  const h = harness();
  const result = h.presentation.apply(key, 1, [element("a")]);
  await h.flush();
  h.writes[0].done.reject(new Error("ipc gone"));
  expect(await result).toEqual({ ok: false, reason: "native-write-failed" });
  expect(h.failures.length).toBe(1);
});

test("clear drops pending work for that source and clears the target once", async () => {
  const h = harness();
  void h.presentation.apply(key, 1, [element("a")]);
  let settled: unknown = "unsettled";
  void h.presentation.apply(key, 2, [element("b")]).then(r => { settled = r; });
  await h.flush();
  await h.presentation.clear(key);
  await h.flush();
  // Settled by clear itself, before the in-flight write returns.
  expect(settled).toEqual({ ok: false, reason: "cleared" });
  h.writes[0].done.resolve({ ok: true });
  await h.flush();
  expect(h.writes.length).toBe(1);
  expect(h.cleared).toEqual([key]);
  expect(h.presented).toEqual([]);                              // writes finishing after clear are not reported
});

test("dispose stops all work and ignores later replies", async () => {
  const h = harness();
  const result = h.presentation.apply(key, 1, [element("a")]);
  await h.flush();
  h.presentation.dispose();
  h.presentation.dispose();
  h.writes[0].done.resolve({ ok: true });
  expect(await result).toEqual({ ok: false, reason: "disposed" });
  expect(await h.presentation.apply(key, 2, [])).toEqual({ ok: false, reason: "disposed" });
  expect(h.presented).toEqual([]);
  expect(h.disposed()).toBe(1);
});

test("an older scene arriving while a newer one is queued does not replace it", async () => {
  const h = harness();
  void h.presentation.apply(key, 1, [element("a")]);
  void h.presentation.apply(key, 3, [element("c")]);
  void h.presentation.apply(key, 2, [element("b")]);
  await h.flush();
  h.writes[0].done.resolve({ ok: true });
  await h.flush();
  expect(h.writes.map(w => [w.revision, w.ids])).toEqual([[1, ["a"]], [3, ["c"]]]);
});

test("a confirmed write does not settle waiters for newer revisions", async () => {
  const h = harness();
  const first = h.presentation.apply(key, 1, [element("a")]);
  await h.flush();
  let secondDone = false;
  const second = h.presentation.apply(key, 2, [element("b")]).then(r => { secondDone = true; return r; });
  h.writes[0].done.resolve({ ok: true });
  expect(await first).toEqual({ ok: true });
  await h.flush();
  expect(secondDone).toBe(false);                               // revision 2 is still being written
  h.writes[1].done.resolve({ ok: false, reason: "native-write-failed" });
  expect(await second).toEqual({ ok: false, reason: "native-write-failed" });
});

test("clear for a source that is not bound changes nothing", async () => {
  const h = harness();
  const pending = h.presentation.apply(key, 1, [element("a")]);
  await h.flush();
  await h.presentation.clear(nextEpoch);
  expect(h.cleared).toEqual([]);
  h.writes[0].done.resolve({ ok: true });
  expect(await pending).toEqual({ ok: true });
  expect(h.presented).toEqual([{ key, revision: 1 }]);
});

test("observer errors do not break serialization", async () => {
  const writes: number[] = [];
  const presentation = createAnnotationPresentation({
    target: { write: async (_k, revision) => { writes.push(revision); return { ok: true }; }, clear: async () => {}, dispose() {} },
    onPresented: () => { throw new Error("observer"); },
    onFailed: () => {},
  });
  expect(await presentation.apply(key, 1, [])).toEqual({ ok: true });
  expect(await presentation.apply(key, 2, [])).toEqual({ ok: true });
  expect(writes).toEqual([1, 2]);
});

test("presented elements drop authorship and quantize coordinates to 4 decimals", () => {
  const [stroke] = toPresentedElements([element("a", [0.123456, 0.98765, 1, 0])]);
  expect(stroke).toEqual({ id: "a", type: "stroke", color: "#ef4444", size: 4, highlight: false, points: [0.1235, 0.9877, 1, 0] });
  const [shape] = toPresentedElements([{
    id: "r", type: "shape", kind: "arrow", color: "#3b82f6", size: 8, x1: 0.33333, y1: 0, x2: 1, y2: 0.66666,
    authorUserId: "ua", authorSessionId: "sess-a", createdRevision: 2,
  }]);
  expect(shape).toEqual({ id: "r", type: "shape", kind: "arrow", color: "#3b82f6", size: 8, x1: 0.3333, y1: 0, x2: 1, y2: 0.6667 });
});
