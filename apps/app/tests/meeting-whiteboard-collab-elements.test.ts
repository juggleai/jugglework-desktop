import { expect, test } from "bun:test";
import {
  applyPage, collectChanges, flushDeferred, localWins, remoteWins, sceneFrom, type WireElement,
} from "../src/react-app/domains/meeting/whiteboard-collab/elements";

const left = (v: number, n: number): WireElement => ({ id: "e", version: v, versionNonce: n });
const el = (id: string, v: number, n: number, extra: Record<string, unknown> = {}): WireElement =>
  ({ id, version: v, versionNonce: n, ...extra });

test("incoming wins exactly like the server", () => {
  expect(remoteWins(left(2, 9), left(1, 1))).toBe(true);   // higher version
  expect(remoteWins(left(1, 9), left(2, 1))).toBe(false);  // lower version
  expect(remoteWins(left(1, 5), left(1, 9))).toBe(true);   // same version, smaller nonce
  expect(remoteWins(left(1, 9), left(1, 5))).toBe(false);
  expect(remoteWins(left(1, 5), left(1, 5))).toBe(false);  // identical is not a change
  expect(remoteWins(left(1, 5), undefined)).toBe(true);    // new element
});

test("local change detection is the mirror rule", () => {
  expect(localWins(left(2, 1), left(1, 9))).toBe(true);
  expect(localWins(left(1, 1), left(1, 9))).toBe(true);
  expect(localWins(left(1, 9), left(1, 1))).toBe(false);
  expect(localWins(left(1, 1), left(1, 1))).toBe(false);
});

test("a page merges without touching drafts and keeps tombstones", () => {
  const confirmed = sceneFrom([el("e", 1, 9), el("gone", 1, 1)]);
  const out = applyPage(confirmed, [
    el("e", 1, 5, { isDeleted: false }),
    el("d", 3, 1),
    el("gone", 2, 2, { isDeleted: true }),
  ], new Set(["d"]));
  expect(out.replaced.map(e => e.id).sort()).toEqual(["e", "gone"]);
  expect(out.replaced.find(e => e.id === "gone")?.isDeleted).toBe(true);
  expect(out.deferred.map(e => e.id)).toEqual(["d"]);
  expect(out.confirmed.get("d")).toBeUndefined();
  // The input map is not mutated.
  expect(confirmed.get("e")).toEqual(el("e", 1, 9));
});

test("deferred elements land after the gesture ends", () => {
  const confirmed = sceneFrom([el("d", 1, 1)]);
  const first = applyPage(confirmed, [el("d", 2, 2)], new Set(["d"]));
  expect(first.confirmed.get("d")).toEqual(el("d", 1, 1));
  const stillDrafting = flushDeferred(first.confirmed, new Map([["d", el("d", 2, 2)]]), new Set(["d"]));
  expect(stillDrafting.waiting.size).toBe(1);
  const done = flushDeferred(stillDrafting.confirmed, stillDrafting.waiting, new Set());
  expect(done.replaced.map(e => e.id)).toEqual(["d"]);
  expect(done.confirmed.get("d")).toEqual(el("d", 2, 2));
});

test("applying pages in any order converges", () => {
  const pages = [[el("a", 1, 1), el("b", 1, 1)], [el("a", 2, 5)], [el("b", 3, 8)]];
  const fold = (order: WireElement[][]) => order.reduce(
    (map, page) => applyPage(map, page, new Set()).confirmed, new Map<string, WireElement>());
  const one = fold(pages);
  const two = fold([...pages].reverse());
  expect([...one.entries()].sort()).toEqual([...two.entries()].sort());
});

test("only elements that beat the confirmed copy are sent", () => {
  const confirmed = sceneFrom([el("same", 1, 1), el("newer", 1, 1)]);
  const { batch } = collectChanges(confirmed, [el("same", 1, 1), el("newer", 2, 1), el("fresh", 1, 1)]);
  expect(batch.map(e => e.id)).toEqual(["newer", "fresh"]);
});

test("batches respect element and byte budgets", () => {
  const scene = Array.from({ length: 250 }, (_, i) => el(`e${i}`, 1, 1, { pad: "x".repeat(1000) }));
  const byCount = collectChanges(new Map(), scene, 200, 512 * 1024);
  expect(byCount.batch.length).toBe(200);

  const huge = Array.from({ length: 4 }, (_, i) => el(`h${i}`, 1, 1, { pad: "x".repeat(300 * 1024) }));
  const byBytes = collectChanges(new Map(), huge, 200, 512 * 1024);
  expect(byBytes.batch.length).toBe(1);
  expect(byBytes.bytes).toBeLessThanOrEqual(512 * 1024);

  // A single oversized-but-legal element is still offered; the server decides.
  const single = collectChanges(new Map(), [el("solo", 1, 1, { pad: "x".repeat(200 * 1024) })], 200, 10);
  expect(single.batch.length).toBe(1);
});
