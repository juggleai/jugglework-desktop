import { describe, expect, test } from "bun:test";

import { JUGGLEGAME_COMPACT_WIDTH, juggleGameIsCompact, juggleGameOccluded, juggleGameOverlaps } from "../src/react-app/shell/jugglegameLayout";

const canvas = { left: 100, top: 100, right: 500, bottom: 400, width: 400, height: 300 };
const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height, width, height });

describe("what the sandbox reports to the host", () => {
  test("an unobstructed canvas is reported as it is", () => {
    expect(juggleGameOccluded(canvas, [])).toBe(false);
  });

  test("a toast over the canvas suspends the layout instead of covering it", () => {
    expect(juggleGameOccluded(canvas, [box(120, 300, 200, 40)])).toBe(true);
  });

  test("a tooltip that stops at the canvas edge is not an overlap", () => {
    expect(juggleGameOverlaps(canvas, box(100, 60, 200, 40))).toBe(false);
    expect(juggleGameOccluded(canvas, [box(100, 60, 200, 40)])).toBe(false);
  });

  test("hidden elements report a zero box and are ignored", () => {
    expect(juggleGameOccluded(canvas, [box(120, 300, 0, 0)])).toBe(false);
    expect(juggleGameOccluded(canvas, [{ left: 0, top: 0, right: 0, bottom: 0 }])).toBe(false);
  });

  test("an open drawer reports nothing even when it stops short of the canvas", () => {
    expect(juggleGameOccluded(canvas, [], true)).toBe(true);
  });

  test("touching edges alone never counts as covering", () => {
    expect(juggleGameOverlaps(canvas, { left: 500, top: 100, right: 600, bottom: 400 })).toBe(false);
    expect(juggleGameOverlaps(canvas, { left: 100, top: 400, right: 500, bottom: 500 })).toBe(false);
  });
});

describe("three columns or drawers", () => {
  test("a wide surface keeps the columns side by side", () => {
    expect(juggleGameIsCompact(JUGGLEGAME_COMPACT_WIDTH)).toBe(false);
    expect(juggleGameIsCompact(1440)).toBe(false);
  });

  test("a narrow surface stacks into drawers exactly at the boundary", () => {
    expect(juggleGameIsCompact(JUGGLEGAME_COMPACT_WIDTH - 1)).toBe(true);
    expect(juggleGameIsCompact(920)).toBe(true);
  });

  test("an unmeasured surface is not treated as narrow", () => {
    expect(juggleGameIsCompact(0)).toBe(false);
  });
});
