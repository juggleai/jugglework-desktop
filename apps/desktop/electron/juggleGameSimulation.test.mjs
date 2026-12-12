import assert from "node:assert/strict";
import { test } from "node:test";

import * as arcade from "../../../modules/juggleGame/templates/arcade-2d/logic.js";
import * as temple from "../../../modules/juggleGame/templates/tilt-temple/logic.js";
import { normalizeSimulation, simulationLimits, simulate } from "./juggleGameSimulation.mjs";

const codeOf = (run, code) => assert.throws(run, error => error.code === code);

test("routes are normalised, and only legal shapes are accepted", () => {
  assert.deepEqual(normalizeSimulation(undefined), { players: 1, maxTicks: 2500, route: "reference", steps: null });
  assert.equal(normalizeSimulation({ scripts: "idle" }).route, "idle");

  // A flat step list is the solo case.
  const flat = normalizeSimulation({ scripts: [{ fromTick: 1, toTick: 2, action: { type: "resolve" } }] });
  assert.equal(flat.route, "custom");
  assert.equal(flat.steps[0][0].toTick, 2);

  // Per-player lists must match the roster.
  const perPlayer = normalizeSimulation({
    players: 2,
    scripts: [[{ fromTick: 1, action: { type: "a" } }], [{ fromTick: 1, action: { type: "b" } }]],
  });
  assert.equal(perPlayer.steps.length, 2);

  codeOf(() => normalizeSimulation({ players: 0 }), "GAME_SIMULATION_INVALID");
  codeOf(() => normalizeSimulation({ players: 5 }), "GAME_SIMULATION_INVALID");
  codeOf(() => normalizeSimulation({ maxTicks: simulationLimits.ticks + 1 }), "GAME_SIMULATION_INVALID");
  codeOf(() => normalizeSimulation({ maxTicks: 0 }), "GAME_SIMULATION_INVALID");
  codeOf(() => normalizeSimulation({ scripts: "random" }), "GAME_SIMULATION_INVALID");
  codeOf(() => normalizeSimulation({ scripts: [[]] }), "GAME_SIMULATION_INVALID");
  codeOf(() => normalizeSimulation({ players: 2, scripts: [{ fromTick: 1, action: {} }] }), "GAME_SIMULATION_INVALID");
  codeOf(() => normalizeSimulation({ scripts: [{ fromTick: 3, toTick: 1, action: {} }] }), "GAME_SIMULATION_INVALID");
  codeOf(
    () => normalizeSimulation({ scripts: Array.from({ length: simulationLimits.steps + 1 }, () => ({ fromTick: 1, action: {} })) }),
    "GAME_SIMULATION_INVALID",
  );

  const error = (() => { try { normalizeSimulation({ maxTicks: -1 }); } catch (caught) { return caught; } })();
  assert.ok(error.hint?.example?.scripts, "a rejection must show a valid request");
});

test("the reference route wins the real template and idle does not", () => {
  const reference = simulate(temple, normalizeSimulation({ scripts: "reference" }));
  assert.equal(reference.over, true);
  assert.deepEqual(reference.winners, ["p1"]);
  assert.equal(reference.tick, 4);
  assert.equal(reference.scope, "rule-observations");
  // The template's own route passes the running score forward: 100 for the key plus 450 for a
  // three-star portal on top of the 1100 it carried into the final maze.
  assert.equal(reference.final[0].score, 1650);

  const idle = simulate(temple, normalizeSimulation({ scripts: "idle", maxTicks: 120 }));
  assert.equal(idle.over, false);
  assert.deepEqual(idle.winners, []);
  assert.equal(idle.tick, 120);
  // Idle is bounded by maxTicks, and its timeline never grows past the snapshot cap.
  assert.ok(idle.timeline.length <= simulationLimits.snapshots);
  assert.equal(idle.timeline.at(-1).tick, 120);
});

test("a pinned non-finite state stops the run instead of scoring NaN", () => {
  const broken = {
    setup: () => ({ score: 0 }),
    applyAction: () => ({ score: Number.NaN }),
    isGameOver: () => ({ over: false, winners: [] }),
  };
  codeOf(() => simulate(broken, normalizeSimulation({ scripts: [{ fromTick: 1, action: { type: "go" } }] })), "GAME_SIMULATION_INVALID_STATE");
});

test("missing exports are refusals with a contract hint, not empty results", () => {
  codeOf(() => simulate({}, normalizeSimulation({})), "GAME_SIMULATION_INVALID");
  const noRoute = { setup: () => ({}), applyAction: state => state, isGameOver: () => ({ over: false, winners: [] }) };
  const error = (() => { try { simulate(noRoute, normalizeSimulation({})); } catch (caught) { return caught; } })();
  assert.equal(error.code, "GAME_SIMULATION_UNAVAILABLE");
  assert.match(error.hint, /referenceRoute/);
});

test("a rule that rejects the action is reported, not ignored", () => {
  const strict = {
    setup: () => ({ ok: true }),
    validateAction: () => false,
    applyAction: state => state,
    isGameOver: () => ({ over: false, winners: [] }),
  };
  codeOf(() => simulate(strict, normalizeSimulation({ scripts: [{ fromTick: 1, action: { type: "go" } }] })), "GAME_SIMULATION_INVALID_ACTION");
});

test("a game that never ends is cut off at maxTicks with a bounded timeline", () => {
  const endless = { setup: () => ({ tick: 0 }), applyAction: state => ({ tick: state.tick + 1 }), isGameOver: () => ({ over: false, winners: [] }) };
  const report = simulate(endless, normalizeSimulation({ scripts: "idle", maxTicks: simulationLimits.ticks }));
  assert.equal(report.over, false);
  assert.equal(report.tick, simulationLimits.ticks);
  assert.equal(report.timeline.length, simulationLimits.snapshots);
});

test("a throwing rule surfaces as an error the host can name", () => {
  const boom = { setup: () => ({ ok: true }), applyAction: () => { throw new Error("kaboom"); }, isGameOver: () => ({ over: false, winners: [] }) };
  assert.throws(() => simulate(boom, normalizeSimulation({ scripts: [{ fromTick: 1, action: { type: "go" } }] })), /kaboom/);
});

test("the engine clock ticks even when nobody acts", () => {
  // The contract advances the game through a player-less tick action. Skipping it would freeze an
  // idle run and quietly report a plausible-looking zero.
  const clocked = {
    setup: (_ctx, [player]) => ({ player, ticks: 0 }),
    applyAction: (state, player) => (player === null ? { ...state, ticks: state.ticks + 1 } : state),
    isGameOver: () => ({ over: false, winners: [] }),
  };
  const report = simulate(clocked, normalizeSimulation({ scripts: "idle", maxTicks: 12 }));
  assert.equal(report.final[0].ticks, 12);
  assert.equal(report.tick, 12);
});

test("a real gameplay kit plays itself and scores when the clock runs", () => {
  // arcade-2d ships logic.js without a win condition: idle must still accumulate play, not stall.
  const report = simulate(arcade, normalizeSimulation({ scripts: "idle", maxTicks: 600 }));
  assert.equal(report.over, false);
  assert.equal(report.tick, 600);
  assert.ok(report.final[0].score > 0, "the game must actually advance, got score " + report.final[0].score);
});
