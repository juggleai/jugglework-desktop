import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("./meeting-annotation-geometry-probe.js", import.meta.url), "utf8");
const box = (x, y, width, height) => ({ x, y, width, height });
const node = (rect, properties = {}) => ({ getBoundingClientRect: () => rect, ...properties });

function run(nodes, window = {}, style = {}) {
  return JSON.parse(JSON.stringify(runInNewContext(source, {
    window: { innerWidth: 800, innerHeight: 600, devicePixelRatio: 2, screenX: 10, screenY: 20, ...window },
    document: { querySelector: selector => nodes[selector] ?? null },
    getComputedStyle: () => ({ objectFit: "contain", objectPosition: "50% 50%", transform: "none", ...style }),
  })));
}

test("compares fixed viewer landmarks with the SVG's actual screen transform", () => {
  const matches = {
    video: node(box(100, 50, 800, 600), { videoWidth: 1600, videoHeight: 900 }),
    "svg.annotation-stage-preview > g": {
      transform: { baseVal: { numberOfItems: 2, getItem: i => i === 1 ? { type: 3, matrix: { a: 1, d: 0.75 } } : { type: 2 } } },
      getScreenCTM: () => ({ a: 1, b: 0, c: 0, d: 0.675, e: 100, f: 125 }),
    },
  };
  const layer = node(box(100, 50, 800, 600), {
    parentElement: { querySelector: name => matches[name] },
    querySelector: name => matches[name],
  });
  const sample = run({ ".share-stage .annotation-stage": layer });
  assert.equal(sample.role, "viewer");
  assert.deepEqual(sample.frame, { width: 1600, height: 900 });
  assert.deepEqual(sample.picture, box(100, 125, 800, 450));
  assert.deepEqual(sample.previewLandmarks, [{ v: 0.25, y: 226.25 }, { v: 0.75, y: 428.75 }]);
  assert.deepEqual(sample.pictureLandmarks, [{ v: 0.25, y: 237.5 }, { v: 0.75, y: 462.5 }]);
  assert.deepEqual(sample.inputPicture, box(100, 125, 800, 450));
});

test("does not mistake an offset video box or noncentered video for the input box", () => {
  const video = node(box(100, 70, 800, 600), { videoWidth: 1600, videoHeight: 900 });
  const layer = node(box(100, 50, 800, 600), { parentElement: { querySelector: () => video }, querySelector: () => null });
  const nodes = { ".share-stage .annotation-stage": layer };
  const centered = run(nodes);
  assert.deepEqual(centered.picture, box(100, 145, 800, 450));
  assert.deepEqual(centered.inputPicture, box(100, 125, 800, 450));
  assert.equal(centered.previewLandmarks, null);
  const top = run(nodes, {}, { objectPosition: "50% 0%" });
  assert.equal(top.picture, null);
  assert.equal(top.pictureLandmarks, null);
});

test("reports the Windows canvas viewport independently of logical display height", () => {
  const sample = run({ ".annotation-canvas .konvajs-content": node(box(0, 0, 800, 570)) }, {
    innerHeight: 570,
    screen: { width: 800, height: 600, availWidth: 800, availHeight: 570 },
  });
  assert.equal(sample.role, "sharer-canvas");
  assert.deepEqual(sample.stage, box(0, 0, 800, 570));
  assert.equal(sample.viewport.height, 570);
  assert.equal(sample.display.height, 600);
});

test("refuses to sample an unrelated devtools target", () => {
  assert.deepEqual(run({}), { error: "annotation-surface-not-found" });
});
