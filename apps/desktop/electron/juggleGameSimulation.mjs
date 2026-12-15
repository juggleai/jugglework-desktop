/**
 * Deterministic rule simulation for `logic.js`. Pure on purpose: the same code runs under `node
 * --test` and inside the sandboxed playtest renderer, so a simulation result means the same thing
 * in both places. It never touches files, the network or the clock.
 */

export const simulationLimits = {
  ticks: 10_000,
  defaultTicks: 2_500,
  snapshots: 100,
  players: 4,
  steps: 1_000,
};

const fail = (code, message, hint) => {
  return Object.assign(new Error(message), { code, ...(hint ? { hint } : {}) });
};

const isPlainObject = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);

const example = {
  players: 1,
  scripts: "reference",
  maxTicks: 500,
};

/**
 * Accepts "idle", "reference" or 1-4 step lists. A flat step list is the common solo case and is
 * accepted only when it cannot be ambiguous.
 */
export function normalizeSimulation(input) {
  if (input !== undefined && input !== null && !isPlainObject(input)) throw fail("GAME_SIMULATION_INVALID", "模拟参数必须是对象", { example });
  const players = input?.players ?? 1;
  if (!Number.isInteger(players) || players < 1 || players > simulationLimits.players) {
    throw fail("GAME_SIMULATION_INVALID", "players 必须是 1 至 " + simulationLimits.players + " 的整数", { example });
  }
  const maxTicks = input?.maxTicks ?? simulationLimits.defaultTicks;
  if (!Number.isInteger(maxTicks) || maxTicks < 1 || maxTicks > simulationLimits.ticks) {
    throw fail("GAME_SIMULATION_INVALID", "maxTicks 必须是 1 至 " + simulationLimits.ticks + " 的整数", { example });
  }

  const scripts = input?.scripts ?? "reference";
  if (scripts === "idle" || scripts === "reference") return { players, maxTicks, route: scripts, steps: null };

  if (!Array.isArray(scripts) || scripts.length === 0) {
    throw fail("GAME_SIMULATION_INVALID", "scripts 只能是 idle、reference 或每名玩家一条路线", { example });
  }
  // One flat step list is the solo default; nested arrays are one list per player.
  const perPlayer = Array.isArray(scripts[0]) ? scripts : [scripts];
  if (perPlayer.length > simulationLimits.players) throw fail("GAME_SIMULATION_INVALID", "路线数量不能超过 " + simulationLimits.players);
  if (perPlayer.length === 1 && players !== 1) {
    throw fail("GAME_SIMULATION_INVALID", "多玩家模拟需要每名玩家各一条路线");
  }
  if (perPlayer.length !== 1 && perPlayer.length !== players) {
    throw fail("GAME_SIMULATION_INVALID", "路线数量必须与 players 一致", { example });
  }
  const steps = perPlayer.map((list, playerIndex) => {
    if (!Array.isArray(list)) throw fail("GAME_SIMULATION_INVALID", "第 " + (playerIndex + 1) + " 条路线必须是数组");
    if (list.length === 0) throw fail("GAME_SIMULATION_INVALID", "路线不能为空；没有输入请直接用 scripts: \"idle\"");
    if (list.length > simulationLimits.steps) throw fail("GAME_SIMULATION_INVALID", "单条路线最多 " + simulationLimits.steps + " 步");
    return list.map((step, index) => {
      if (!isPlainObject(step) || !isPlainObject(step.action)) {
        throw fail("GAME_SIMULATION_INVALID", "第 " + (index + 1) + " 步缺少 action", { example: { scripts: [{ fromTick: 1, toTick: 1, action: { type: "resolve" } }] } });
      }
      const fromTick = step.fromTick;
      const toTick = step.toTick ?? step.fromTick;
      if (!Number.isInteger(fromTick) || !Number.isInteger(toTick) || fromTick < 1 || toTick < fromTick || toTick > simulationLimits.ticks) {
        throw fail("GAME_SIMULATION_INVALID", "步骤的 fromTick/toTick 必须是 1 至 " + simulationLimits.ticks + " 且 fromTick ≤ toTick");
      }
      return { fromTick, toTick, action: step.action };
    });
  });
  return { players, maxTicks, route: "custom", steps };
}

/** Non-finite numbers are a rule bug, not a loss: report them instead of scoring NaN. */
export function assertFinite(value, where = "state") {
  const seen = new Set();
  const walk = (node, path) => {
    if (typeof node === "number") {
      if (!Number.isFinite(node)) throw fail("GAME_SIMULATION_INVALID_STATE", where + " 出现非有限数值：" + path);
      return;
    }
    if (!node || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { node.forEach((item, index) => walk(item, path + "[" + index + "]")); return; }
    for (const [key, child] of Object.entries(node)) walk(child, path + "." + key);
  };
  walk(value, where);
  return value;
}

/** What a route asks a player to do on a given tick, or null. */
export function actionAt(steps, tick) {
  if (!steps) return null;
  for (const step of steps) {
    if (tick >= step.fromTick && tick <= step.toTick) return step.action;
  }
  return null;
}

/**
 * Runs one bounded simulation. `module` is the loaded `logic.js` namespace, so the caller decides
 * where that code came from: this function only enforces the contract and the caps.
 * @param {{ referenceRoute?: { fromTick: number, toTick: number, action: unknown }[] | null }} [options]
 */
export function simulate(module, plan, options = {}) {
  const { referenceRoute } = options;
  if (!module || typeof module.setup !== "function" || typeof module.applyAction !== "function") {
    throw fail("GAME_SIMULATION_INVALID", "logic.js 必须导出 setup 与 applyAction", {
      hint: "参考模板 tilt-temple/logic.js 的导出集合：setup、validateAction、applyAction、viewFor、isGameOver、referenceRoute",
    });
  }
  const roster = Array.from({ length: plan.players }, (_, index) => "p" + (index + 1));
  // Rules read ctx.tick to schedule spawns and to time events; it is the only clock they get.
  const ctx = { tick: 0 };
  const routes = plan.route === "custom"
    ? plan.steps
    : plan.route === "reference"
      ? resolveReference(module, roster, referenceRoute)
      : roster.map(() => null);

  const states = roster.map(player => module.setup(ctx, [player]));
  const timeline = [];
  const step = Math.max(1, Math.ceil(plan.maxTicks / simulationLimits.snapshots));
  let tick = 0;
  let outcome = { over: false, winners: [] };
  let final = states;

  for (tick = 1; tick <= plan.maxTicks; tick += 1) {
    // The contract threads a shared context through every call; rules read ctx.tick, so it must
    // advance even though nothing else in it changes.
    ctx.tick = tick;
    for (const [index, player] of roster.entries()) {
      // The contract's clock tick is an action with no player; spawns, timers and pickups live
      // there. Without it an "idle" run would freeze the game instead of letting it play itself.
      states[index] = module.applyAction(states[index], null, { type: "tick" }, ctx);
      const action = actionAt(routes[index], tick);
      if (!action) { assertFinite(states[index], "玩家 " + player + " 的状态"); continue; }
      if (typeof module.validateAction === "function" && !module.validateAction(states[index], player, action, ctx)) {
        throw fail("GAME_SIMULATION_INVALID_ACTION", "第 " + tick + " tick 的动作被规则拒绝：" + String(action?.type).slice(0, 24));
      }
      states[index] = module.applyAction(states[index], player, action, ctx);
      assertFinite(states[index], "玩家 " + player + " 的状态");
      if (typeof module.viewFor === "function") assertFinite(module.viewFor(states[index], player), "玩家 " + player + " 的视图");
    }
    if (typeof module.isGameOver === "function") {
      const results = roster.map((player, index) => module.isGameOver(states[index], player, ctx));
      if (results.some(result => result?.over)) {
        outcome = { over: true, winners: results.flatMap(result => result?.winners ?? []) };
        final = states;
        if (tick % step === 0 || tick === 1) record();
        break;
      }
    }
    if (tick % step === 0 || tick === 1) record();
  }

  function record() {
    timeline.push({
      tick,
      players: states.map((state, index) => compact(typeof module.viewFor === "function" ? module.viewFor(state, roster[index]) : state)),
    });
    if (timeline.length > simulationLimits.snapshots) timeline.shift();
  }

  return {
    route: plan.route,
    players: roster,
    maxTicks: plan.maxTicks,
    tick: Math.min(tick, plan.maxTicks),
    over: outcome.over,
    winners: outcome.winners,
    timeline,
    final: final.map((state, index) => compact(typeof module.viewFor === "function" ? module.viewFor(state, roster[index]) : state)),
    // Rules only: this is not evidence about rendering, input or feel.
    scope: "rule-observations",
  };
}

function resolveReference(module, roster, fallback) {
  if (typeof module.referenceRoute === "function") {
    const first = module.referenceRoute(0);
    if (Array.isArray(first)) {
      return roster.map((_, index) => {
        const route = index === 0 ? first : module.referenceRoute(index);
        return Array.isArray(route) ? route : null;
      });
    }
  }
  if (fallback !== undefined) return roster.map(() => fallback ?? null);
  throw fail("GAME_SIMULATION_UNAVAILABLE", "工程没有导出 referenceRoute，无法运行参考路线", "在 logic.js 里导出 referenceRoute()，返回 [{ fromTick, toTick, action }]");
}

/** Keeps snapshots readable: shallow copy, primitives and one level of nested plain objects. */
function compact(value) {
  if (!value || typeof value !== "object") return value ?? null;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (child === null || typeof child !== "object") out[key] = child;
    else if (Array.isArray(child)) out[key] = child.slice(0, 8).map(item => (item && typeof item === "object" ? "[object]" : item));
    else out[key] = "[object]";
  }
  return out;
}
