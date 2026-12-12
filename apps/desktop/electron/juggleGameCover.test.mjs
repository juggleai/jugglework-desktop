import assert from "node:assert/strict";
import test from "node:test";
import { coverCrop, coverLimits, coverRatios, normalizeCover } from "./juggleGameCover.mjs";

const codeOf = (run, code) => {
  try { run(); } catch (error) { assert.equal(error.code, code, error.message); return error; }
  assert.fail("expected " + code);
};

test("the default sizes are the ones a storefront asks for", () => {
  assert.deepEqual(normalizeCover(), { orientation: "landscape", ratio: coverRatios.landscape, width: 1280, height: 720, format: "png" });
  assert.deepEqual(normalizeCover({ orientation: "portrait" }), { orientation: "portrait", ratio: coverRatios.portrait, width: 720, height: 1280, format: "png" });
  assert.equal(normalizeCover({ orientation: "portrait", width: 1080, height: 1920 }).width, 1080);
});

test("an orientation or size that is not a cover is refused by name", () => {
  codeOf(() => normalizeCover({ orientation: "square" }), "GAME_COVER_INVALID");
  codeOf(() => normalizeCover({ width: 1920, height: 1080.5 }), "GAME_COVER_INVALID");
  codeOf(() => normalizeCover({ width: 120, height: 68 }), "GAME_COVER_INVALID");
  codeOf(() => normalizeCover({ width: 4000, height: 2250 }), "GAME_COVER_INVALID");
  codeOf(() => normalizeCover("landscape"), "GAME_COVER_INVALID");
  codeOf(() => normalizeCover({ width: 1280, height: 720, orientation: "portrait" }), "GAME_COVER_INVALID");
});

test("a size that is merely close to the ratio is refused, not silently bent", () => {
  const error = codeOf(() => normalizeCover({ width: 1280, height: 700 }), "GAME_COVER_INVALID");
  assert.match(error.message, /1280×700/);
  // 1% is inside the tolerance: a rounding-harmless request still works.
  assert.equal(normalizeCover({ width: 1280, height: 723 }).height, 723);
});

test("the crop is centred and keeps the requested ratio", () => {
  const landscape = coverCrop({ width: 1200, height: 1000 }, normalizeCover());
  assert.deepEqual(landscape, { x: 0, y: 162, width: 1200, height: 675 });
  assert.ok(Math.abs(landscape.width / landscape.height - coverRatios.landscape) < 0.01);

  const portrait = coverCrop({ width: 1000, height: 1200 }, normalizeCover({ orientation: "portrait" }));
  assert.deepEqual(portrait, { x: 162, y: 0, width: 675, height: 1200 });
  assert.ok(Math.abs(portrait.width / portrait.height - coverRatios.portrait) < 0.01);

  const exact = coverCrop({ width: 1280, height: 720 }, normalizeCover());
  assert.deepEqual(exact, { x: 0, y: 0, width: 1280, height: 720 });
});

test("a frame too small to crop a cover is refused instead of upscaled", () => {
  codeOf(() => coverCrop({ width: 120, height: 300 }, normalizeCover()), "GAME_COVER_INVALID");
  // A narrow tall strip cannot hold a 16:9 box of useful height either: refusing beats upscaling.
  const strip = codeOf(() => coverCrop({ width: 300, height: 1200 }, normalizeCover()), "GAME_COVER_INVALID");
  assert.match(strip.message, /太小/);
  codeOf(() => coverCrop({ width: 200, height: 400 }, normalizeCover({ orientation: "portrait" })), "GAME_COVER_INVALID");
  // 427×240 is exactly the smallest landscape box the limit allows.
  assert.deepEqual(coverCrop({ width: 427, height: 240 }, normalizeCover()), { x: 0, y: 0, width: 427, height: 240 });
});

test("a crop never leaves the frame, whatever the window size", () => {
  // Rounding must not push a crop past the edge: capturePage would clamp it into a wrong ratio.
  for (const [width, height] of [[427, 5000], [5000, 427], [1280, 720], [721, 1280], [1000, 1000], [2160, 1215]]) {
    for (const orientation of ["landscape", "portrait"]) {
      const crop = coverCrop({ width, height }, normalizeCover({ orientation }));
      assert.ok(crop.x >= 0 && crop.y >= 0, "origin inside the frame for " + width + "×" + height);
      assert.ok(crop.x + crop.width <= width, "width inside the frame for " + width + "×" + height + " " + orientation);
      assert.ok(crop.y + crop.height <= height, "height inside the frame for " + width + "×" + height + " " + orientation);
      assert.ok(Math.abs(crop.width / crop.height - (orientation === "landscape" ? 16 / 9 : 9 / 16)) < 0.02);
    }
  }
});

test("a degenerate capture is refused rather than producing an empty cover", () => {
  codeOf(() => coverCrop(null, normalizeCover()), "GAME_COVER_INVALID");
  codeOf(() => coverCrop({ width: 0, height: 0 }, normalizeCover()), "GAME_COVER_INVALID");
  codeOf(() => coverCrop({ width: 1280, height: 720 }, null), "GAME_COVER_INVALID");
  codeOf(() => coverCrop({ width: 1280, height: 720 }, { width: 1280, height: 720 }), "GAME_COVER_INVALID");
});
