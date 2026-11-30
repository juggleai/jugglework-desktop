import { expect, test } from "bun:test";
import { normalizeVideoPoint, videoContentRect } from "../src/react-app/domains/meeting/collaboration/geometry";

test("letterboxed 16:9 video in a 4:3 box", () => {
  expect(videoContentRect({ x: 0, y: 0, width: 800, height: 600 }, { width: 1600, height: 900 }))
    .toEqual({ x: 0, y: 75, width: 800, height: 450 });
});

test("pillarboxed 4:3 video in a 16:9 box keeps the container offset", () => {
  expect(videoContentRect({ x: 10, y: 20, width: 1600, height: 900 }, { width: 800, height: 600 }))
    .toEqual({ x: 210, y: 20, width: 1200, height: 900 });
});

test("unknown or empty sizes have no content rect", () => {
  expect(videoContentRect({ x: 0, y: 0, width: 800, height: 600 }, { width: 0, height: 900 })).toBeNull();
  expect(videoContentRect({ x: 0, y: 0, width: 0, height: 600 }, { width: 1600, height: 900 })).toBeNull();
  expect(videoContentRect({ x: 0, y: 0, width: 800, height: 600 }, { width: Number.NaN, height: 900 })).toBeNull();
});

test("points map to 0..1 inside the content and are rejected on the black bars", () => {
  const rect = { x: 0, y: 75, width: 800, height: 450 };
  expect(normalizeVideoPoint({ x: 400, y: 30 }, rect)).toBeNull();
  expect(normalizeVideoPoint({ x: 400, y: 560 }, rect)).toBeNull();
  expect(normalizeVideoPoint({ x: 400, y: 300 }, rect)).toEqual({ x: 0.5, y: 0.5 });
  expect(normalizeVideoPoint({ x: 0, y: 75 }, rect)).toEqual({ x: 0, y: 0 });
  expect(normalizeVideoPoint({ x: 800, y: 525 }, rect)).toEqual({ x: 1, y: 1 });
  expect(normalizeVideoPoint({ x: -1, y: 300 }, rect)).toBeNull();
});
