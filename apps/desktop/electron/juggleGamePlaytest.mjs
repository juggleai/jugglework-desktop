/**
 * Playtest plans are agent-authored, so they are data first and instructions second.
 * Everything here is pure: the runtime only executes plans this module has already accepted.
 */

const limits = {
  actions: 40,
  waitMs: 10_000,
  totalMs: 60_000,
  keyMs: 2_000,
  pointer: 4_096,
  label: 64,
  assertions: 64,
};

const namedKeys = new Set([
  "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown",
  "Space", "Enter", "Escape", "Tab", "Backspace", "Shift", "Control", "Alt",
]);

const fail = (message, hint) => {
  const error = new Error(message);
  error.code = "GAME_PLAYTEST_INVALID";
  if (hint) error.hint = hint;
  return error;
};

const isPlainObject = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function keyOf(value) {
  if (typeof value !== "string" || !value) throw fail("按键动作缺少合法的 key");
  if (namedKeys.has(value)) return value;
  if (/^[A-Za-z0-9]$/.test(value)) return value;
  throw fail("不支持的按键：" + value.slice(0, 16), { supported: [...namedKeys, "a-z", "0-9"] });
}

function pointerOf(value, axis) {
  if (!Number.isInteger(value) || value < 0 || value > limits.pointer) {
    throw fail("鼠标坐标必须是 0 至 " + limits.pointer + " 的整数：" + axis);
  }
  return value;
}

function labelOf(value) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim() || value.length > limits.label) {
    throw fail("截图标签必须是 1 至 " + limits.label + " 个字符");
  }
  return value.trim().replace(/[^\w-]+/g, "-");
}

/**
 * Accepts `{ actions: [...] }` and returns a flat, validated plan. Durations are summed so a
 * script cannot outrun the playtest budget by stacking many small waits.
 */
export function normalizePlaytestPlan(input) {
  if (input !== undefined && !isPlainObject(input)) throw fail("试玩参数必须是对象");
  const actions = input?.actions;
  if (!Array.isArray(actions) || actions.length === 0) {
    throw fail("试玩脚本至少需要一个动作", { example: { actions: [{ type: "wait", ms: 800 }, { type: "key", key: "Space" }] } });
  }
  if (actions.length > limits.actions) throw fail("单次试玩最多 " + limits.actions + " 个动作");

  let total = 0;
  const plan = actions.map((action, index) => {
    if (!isPlainObject(action)) throw fail("第 " + (index + 1) + " 个动作必须是对象");
    switch (action.type) {
      case "wait": {
        const ms = action.ms;
        if (!Number.isInteger(ms) || ms < 0 || ms > limits.waitMs) {
          throw fail("等待时长必须是 0 至 " + limits.waitMs + " 毫秒的整数");
        }
        total += ms;
        return { type: "wait", ms };
      }
      case "key": {
        const key = keyOf(action.key);
        const durationMs = action.durationMs ?? 0;
        if (!Number.isInteger(durationMs) || durationMs < 0 || durationMs > limits.keyMs) {
          throw fail("按键时长必须是 0 至 " + limits.keyMs + " 毫秒的整数");
        }
        total += durationMs;
        return { type: "key", key, durationMs };
      }
      case "mouse": {
        const x = pointerOf(action.x, "x");
        const y = pointerOf(action.y, "y");
        const movement = action.action ?? "click";
        if (movement !== "click" && movement !== "move") throw fail("鼠标动作只能是 click 或 move");
        return { type: "mouse", x, y, action: movement };
      }
      case "screenshot":
        return { type: "screenshot", label: labelOf(action.label) };
      default:
        throw fail("不支持的动作：" + String(action.type).slice(0, 16), { supported: ["wait", "key", "mouse", "screenshot"] });
    }
  });

  if (total > limits.totalMs) throw fail("试玩总时长不得超过 " + limits.totalMs + " 毫秒");
  return plan;
}

/** Self-tests run unless a caller turns them off, and only a boolean is allowed to turn them off. */
export function wantsSelfTests(input) {
  if (input?.selfTests === undefined) return true;
  if (typeof input.selfTests !== "boolean") throw fail("selfTests 只能是布尔值", { example: { actions: [{ type: "wait", ms: 500 }], selfTests: false } });
  return input.selfTests;
}

const selfTestExample = { ready: { pass: true, detail: "首帧已绘制" }, input: { pass: false, detail: "空格未改变状态" } };

/**
 * `window.__omGame.runSelfTests()` returns a named map. It is agent-authored code, so its shape is
 * checked here: a hook that returns something unusable must fail the run, not be silently ignored.
 */
export function normalizeSelfTests(raw) {
  if (!isPlainObject(raw)) throw fail("自检钩子必须返回对象", { example: selfTestExample });
  const names = Object.keys(raw);
  if (names.length === 0) throw fail("自检钩子至少要报告一个断言", { example: selfTestExample });
  if (names.length > limits.assertions) throw fail("自检断言最多 " + limits.assertions + " 个");
  return names.map(name => {
    if (!name.trim() || name.length > limits.label) throw fail("断言名必须是 1 至 " + limits.label + " 个字符：" + name.slice(0, 20));
    const value = raw[name];
    if (typeof value === "boolean") return { name, pass: value };
    if (!isPlainObject(value) || typeof value.pass !== "boolean") {
      throw fail("断言 " + name + " 必须是布尔值或包含布尔 pass 的对象", { example: selfTestExample });
    }
    return {
      name,
      pass: value.pass,
      ...(typeof value.detail === "string" ? { detail: value.detail.slice(0, 200) } : {}),
    };
  });
}

export { limits as playtestLimits };

/**
 * Frame statistics on a coarse grid. A playtest does not need an image library: a uniform frame
 * has near-zero variance, and two frames with the same grid say the picture did not change.
 */
export function frameStats({ bgra, width, height }) {
  if (!bgra || !Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    throw new Error("无效的帧数据");
  }
  const columns = 32;
  const rows = 18;
  const samples = [];
  let sum = 0;
  let sumSq = 0;
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const x = Math.min(width - 1, Math.floor((column + 0.5) * width / columns));
      const y = Math.min(height - 1, Math.floor((row + 0.5) * height / rows));
      const index = (y * width + x) * 4;
      // Chromium hands back BGRA.
      const value = (bgra[index] + bgra[index + 1] + bgra[index + 2]) / 3;
      samples.push(Math.round(value / 8));
      sum += value;
      sumSq += value * value;
    }
  }
  const count = samples.length;
  const mean = sum / count;
  return {
    mean,
    variance: sumSq / count - mean * mean,
    signature: samples.join(","),
  };
}

/** Below this variance the frame is effectively one colour. */
export const blankVariance = 4;

export function isBlank(stats) {
  return !stats || stats.variance < blankVariance;
}

/**
 * A single capture is already a picture; two or more are only useful when they can be read side by
 * side. The geometry is computed here so the runtime never guesses a page size to screenshot.
 * Returns null when no contact sheet should be produced.
 */
export function sheetLayout(sizes) {
  if (!Array.isArray(sizes) || sizes.length < 2) return null;
  const usable = sizes.filter(size => size && size.width > 0 && size.height > 0);
  if (usable.length < 2) return null;
  const columns = usable.length <= 4 ? 2 : 3;
  const rows = Math.ceil(usable.length / columns);
  const cellWidth = 320;
  const gutter = 8;
  const caption = 20;
  const tallest = Math.max(...usable.map(size => Math.round(cellWidth * size.height / size.width)));
  const height = rows * (tallest + caption) + (rows + 1) * gutter;
  return {
    columns,
    rows,
    cellWidth,
    cellHeight: tallest,
    gutter,
    caption,
    width: columns * cellWidth + (columns + 1) * gutter,
    height,
  };
}


