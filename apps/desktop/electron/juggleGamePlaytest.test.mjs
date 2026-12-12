import assert from "node:assert/strict";
import { test } from "node:test";

import { frameStats, isBlank, normalizePlaytestPlan, normalizeSelfTests, playtestLimits, sheetLayout, wantsSelfTests } from "./juggleGamePlaytest.mjs";

const rejects = (input, code = "GAME_PLAYTEST_INVALID") => {
  assert.throws(() => normalizePlaytestPlan(input), error => error.code === code);
};

test("a plan is flattened into validated steps", () => {
  const plan = normalizePlaytestPlan({
    actions: [
      { type: "wait", ms: 800 },
      { type: "key", key: "Space" },
      { type: "key", key: "a", durationMs: 120 },
      { type: "mouse", x: 10, y: 20 },
      { type: "mouse", x: 30, y: 40, action: "move" },
      { type: "screenshot", label: "after start!" },
    ],
  });
  assert.deepEqual(plan, [
    { type: "wait", ms: 800 },
    { type: "key", key: "Space", durationMs: 0 },
    { type: "key", key: "a", durationMs: 120 },
    { type: "mouse", x: 10, y: 20, action: "click" },
    { type: "mouse", x: 30, y: 40, action: "move" },
    { type: "screenshot", label: "after-start-" },
  ]);
});

test("every rejection names the code and carries an example", () => {
  rejects(undefined);
  rejects({});
  rejects({ actions: [] });
  rejects({ actions: "wait" });
  rejects({ actions: [null] });
  rejects({ actions: [{ type: "explode" }] });
  rejects({ actions: [{ type: "wait", ms: -1 }] });
  rejects({ actions: [{ type: "wait", ms: 1.5 }] });
  rejects({ actions: [{ type: "key", key: "F13" }] });
  rejects({ actions: [{ type: "key", key: "Space", durationMs: 5_000 }] });
  rejects({ actions: [{ type: "mouse", x: -1, y: 0 }] });
  rejects({ actions: [{ type: "mouse", x: 0, y: 9_999 }] });
  rejects({ actions: [{ type: "mouse", x: 0, y: 0, action: "drag" }] });
  rejects({ actions: [{ type: "screenshot", label: "x".repeat(65) }] });

  const example = (() => {
    try { normalizePlaytestPlan({ actions: [] }); } catch (error) { return error; }
  })();
  assert.ok(example?.hint?.example, "the rejection should say what a valid script looks like");
});

test("limits are enforced on counts and on summed time", () => {
  assert.equal(playtestLimits.totalMs, 60_000);
  rejects({ actions: Array.from({ length: playtestLimits.actions + 1 }, () => ({ type: "wait", ms: 0 })) });
  // Small waits that look harmless must not add up past the budget.
  rejects({ actions: Array.from({ length: playtestLimits.actions }, () => ({ type: "wait", ms: playtestLimits.waitMs })) });
});

test('only two or more captures produce a contact sheet', () => {
  assert.equal(sheetLayout([]), null);
  assert.equal(sheetLayout([{ width: 800, height: 600 }]), null);
  assert.equal(sheetLayout([{ width: 0, height: 0 }, { width: 800, height: 600 }]), null);

  const two = sheetLayout([{ width: 800, height: 600 }, { width: 800, height: 600 }]);
  assert.equal(two.columns, 2);
  assert.equal(two.rows, 1);
  assert.equal(two.width, 2 * two.cellWidth + 3 * two.gutter);

  const four = sheetLayout(Array.from({ length: 4 }, () => ({ width: 800, height: 600 })));
  assert.equal(four.columns, 2);
  assert.equal(four.rows, 2);
  assert.equal(four.height, 2 * (four.cellHeight + four.caption) + 3 * four.gutter);

  const nine = sheetLayout(Array.from({ length: 9 }, () => ({ width: 800, height: 600 })));
  assert.equal(nine.columns, 3);
  assert.equal(nine.rows, 3);

  // A tall, phone-shaped capture must not be cropped by a landscape cell height.
  const mixed = sheetLayout([{ width: 800, height: 600 }, { width: 400, height: 900 }]);
  assert.ok(mixed.cellHeight >= Math.round(mixed.cellWidth * 900 / 400));
});

test('a uniform frame is blank and a busy frame is not', () => {
  const flat = { bgra: Buffer.alloc(64 * 64 * 4, 128), width: 64, height: 64 };
  const busy = { bgra: Buffer.alloc(64 * 64 * 4, 128), width: 64, height: 64 };
  for (let i = 0; i < busy.bgra.length; i += 4) busy.bgra[i] = (i * 7) % 255;
  assert.equal(isBlank(frameStats(flat)), true);
  assert.equal(isBlank(frameStats(busy)), false);
});

test("self-tests run by default and only a boolean can disable them", () => {
  assert.equal(wantsSelfTests({ actions: [] }), true);
  assert.equal(wantsSelfTests({ actions: [], selfTests: true }), true);
  assert.equal(wantsSelfTests({ actions: [], selfTests: false }), false);
  assert.throws(() => wantsSelfTests({ actions: [], selfTests: "no" }), error => error.code === "GAME_PLAYTEST_INVALID");
});

test("the hook result is normalised to named assertions", () => {
  const reported = normalizeSelfTests({ ready: { pass: true, detail: "首帧已绘制" }, input: false });
  assert.deepEqual(reported, [
    { name: "ready", pass: true, detail: "首帧已绘制" },
    { name: "input", pass: false },
  ]);
  // Long details are trimmed rather than rejected: the name matters, the prose does not.
  const long = normalizeSelfTests({ ready: { pass: true, detail: "x".repeat(500) } });
  assert.equal(long[0].detail.length, 200);
});

test("a hook that reports nothing usable is rejected, not ignored", () => {
  const bad = [
    null, undefined, "ok", [], {},
    { ready: null },
    { ready: "pass" },
    { ready: { ok: true } },
    { ready: { pass: "yes" } },
    { "": { pass: true } },
    { ["x".repeat(65)]: { pass: true } },
    Object.fromEntries(Array.from({ length: playtestLimits.assertions + 1 }, (_, index) => ["t" + index, true])),
  ];
  for (const value of bad) {
    assert.throws(() => normalizeSelfTests(value), error => error.code === "GAME_PLAYTEST_INVALID", JSON.stringify(value)?.slice(0, 60));
  }
  const error = (() => { try { normalizeSelfTests({}); } catch (caught) { return caught; } })();
  assert.ok(error.hint?.example?.ready, "the rejection must show a valid hook result");
});
