import assert from "node:assert/strict";
import { test } from "node:test";

import { sheetLayout } from "./juggleGamePlaytest.mjs";
import { composeSheet, decodePng, encodePng } from "./juggleGameSheet.mjs";

const solid = (width, height, [r, g, b]) => {
  const data = Buffer.alloc(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    data[index * 4] = r;
    data[index * 4 + 1] = g;
    data[index * 4 + 2] = b;
    data[index * 4 + 3] = 255;
  }
  return { width, height, data };
};

const pixelAt = (image, x, y) => {
  const index = (y * image.width + x) * 4;
  return [image.data[index], image.data[index + 1], image.data[index + 2]];
};

test("a decoded PNG is the image that was encoded", () => {
  const source = solid(3, 2, [12, 200, 64]);
  const decoded = decodePng(encodePng(source));
  assert.equal(decoded.width, 3);
  assert.equal(decoded.height, 2);
  assert.deepEqual(pixelAt(decoded, 2, 1), [12, 200, 64]);
});

test("encoding round-trips a gradient without losing bytes", () => {
  const width = 5;
  const height = 4;
  const data = Buffer.alloc(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    data[index * 4] = index % 256;
    data[index * 4 + 1] = (index * 3) % 256;
    data[index * 4 + 2] = (index * 7) % 256;
    data[index * 4 + 3] = 255;
  }
  const decoded = decodePng(encodePng({ width, height, data }));
  assert.equal(decoded.data.compare(data), 0);
});

test("garbage is rejected instead of producing a corrupt sheet", () => {
  assert.throws(() => decodePng(Buffer.from("not a png at all")), /PNG/);
  assert.throws(() => composeSheet([solid(2, 2, [0, 0, 0])], sheetLayout([{ width: 2, height: 2 }])), /两张/);
});

test("a contact sheet holds every capture, letterboxed on a dark panel", () => {
  const landscape = solid(64, 36, [220, 40, 40]);
  // A square capture cannot fill a wide cell: the sheet must letterbox rather than stretch it.
  const square = solid(16, 16, [40, 60, 220]);
  const layout = sheetLayout([
    { width: landscape.width, height: landscape.height },
    { width: square.width, height: square.height },
  ]);
  const sheet = composeSheet([landscape, square], layout);
  const decoded = decodePng(sheet);
  assert.equal(decoded.width, layout.width);
  assert.equal(decoded.height, layout.height);

  // The background gutter is the sheet's own colour, not a capture.
  assert.deepEqual(pixelAt(decoded, 1, 1), [0x0b, 0x0d, 0x10]);
  // Both captures appear, in their own cells.
  const firstCell = pixelAt(decoded, Math.round(layout.cellWidth / 2), Math.round(layout.gutter + layout.cellHeight / 2));
  assert.deepEqual(firstCell, [220, 40, 40]);
  const secondX = Math.round(layout.gutter + layout.cellWidth + layout.gutter + layout.cellWidth / 2);
  const secondCell = pixelAt(decoded, secondX, Math.round(layout.gutter + layout.cellHeight / 2));
  assert.deepEqual(secondCell, [40, 60, 220]);

  // The square capture is taller than the landscape one, so the landscape keeps its proportions
  // and leaves panel colour above and below instead of being stretched.
  const panelY = Math.round(layout.gutter + 4);
  const panelX = Math.round(layout.cellWidth / 2);
  assert.deepEqual(pixelAt(decoded, panelX, panelY), [0x15, 0x18, 0x1d]);
  assert.deepEqual(pixelAt(decoded, panelX, Math.round(layout.gutter + layout.cellHeight - 4)), [0x15, 0x18, 0x1d]);
});
