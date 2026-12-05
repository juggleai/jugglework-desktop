import { expect, test } from "bun:test";
import { createOutbox } from "../src/react-app/domains/meeting/whiteboard-collab/outbox";
import type { WireElement } from "../src/react-app/domains/meeting/whiteboard-collab/elements";

const el = (id: string, v: number, n: number, extra: Record<string, unknown> = {}): WireElement =>
  ({ id, version: v, versionNonce: n, ...extra });

function ids() {
  let n = 0;
  return () => `req-${++n}`;
}

const LIMITS = { elements: 200, bytes: 512 * 1024 };

test("retries reuse the same requestId and the same payload", () => {
  const outbox = createOutbox(ids());
  outbox.track(el("a", 1, 1));
  const first = outbox.next(new Map(), LIMITS)!;
  expect(first.requestId).toBe("req-1");
  outbox.markUnknown(first.requestId);
  outbox.track(el("b", 1, 1)); // a newer element must not change the retried payload
  const retry = outbox.next(new Map(), LIMITS)!;
  expect(retry.requestId).toBe("req-1");
  expect(retry.elements).toEqual(first.elements);
  expect(JSON.stringify(retry.elements)).toBe(JSON.stringify(first.elements));
});

test("a late receipt does not clear a newer edit of the same element", () => {
  const outbox = createOutbox(ids());
  outbox.track(el("e", 2, 1));
  const first = outbox.next(new Map(), LIMITS)!;
  outbox.track(el("e", 3, 1)); // user kept dragging while the batch was in flight
  outbox.settle(first.requestId, ["e"], []);
  const confirmed = new Map([["e", el("e", 2, 1)]]);
  expect(outbox.ready(confirmed).map(x => x.version)).toEqual([3]);
  expect(outbox.next(confirmed, LIMITS)).not.toBeNull();
});

test("rejections drop the local pending copy without re-sending", () => {
  const outbox = createOutbox(ids());
  outbox.track(el("e", 1, 1));
  const first = outbox.next(new Map(), LIMITS)!;
  outbox.settle(first.requestId, [], ["e"]);
  expect(outbox.ready(new Map())).toEqual([]);
  expect(outbox.next(new Map(), LIMITS)).toBeNull();
  expect(outbox.pendingCount()).toBe(0);
});

test("accepted elements stop being sent once the server confirms them", () => {
  const outbox = createOutbox(ids());
  outbox.track(el("e", 2, 1));
  const first = outbox.next(new Map(), LIMITS)!;
  outbox.settle(first.requestId, ["e"], []);
  const confirmed = new Map([["e", el("e", 2, 1)]]);
  expect(outbox.next(confirmed, LIMITS)).toBeNull();
});

test("batches split by 200 elements and 512 KiB and drain in order", () => {
  const outbox = createOutbox(ids());
  const scene = Array.from({ length: 250 }, (_, i) => el(`e${i}`, 1, 1, { pad: "x".repeat(1000) }));
  for (const element of scene) outbox.track(element);
  const first = outbox.next(new Map(), LIMITS)!;
  expect(first.elements.length).toBe(200);

  const confirmed = new Map(first.elements.map(x => [x.id, x]));
  outbox.settle(first.requestId, first.elements.map(x => x.id), []);
  const second = outbox.next(confirmed, LIMITS)!;
  expect(second.elements.length).toBe(50);
  expect(second.requestId).not.toBe(first.requestId);

  const huge = createOutbox(ids());
  for (const element of Array.from({ length: 4 }, (_, i) => el(`h${i}`, 1, 1, { pad: "x".repeat(300 * 1024) }))) {
    huge.track(element);
  }
  expect(huge.next(new Map(), LIMITS)!.elements.length).toBe(1);
});
