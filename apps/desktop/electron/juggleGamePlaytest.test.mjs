import assert from "node:assert/strict";
import { test } from "node:test";

import { normalizePlaytestPlan, playtestLimits } from "./juggleGamePlaytest.mjs";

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
