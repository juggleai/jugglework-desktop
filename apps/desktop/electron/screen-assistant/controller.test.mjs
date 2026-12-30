import { test } from "node:test";
import assert from "node:assert/strict";
import { createScreenGuide, localStep, checkedStep } from "./controller.mjs";
import { probeFixture } from "./probe-fixture.mjs";

const target = { name: "计算器", id: "test" };
const elements = [{ ref: "e1", role: "AXButton", label: "7" }, { ref: "e2", role: "AXButton", label: "搜索" }];
const scan = { snapshot: "current", ax: "available", elements };
const config = { workspaceId: "local", model: { providerID: "a", modelID: "b" }, voiceEnabled: true };
async function setup(plan, overrides = {}) {
  const marks = [], voices = [], calls = [];
  const probe = {
    ready: Promise.resolve({ version: 2, hotkey: 0, permissions: { accessibility: true } }),
    close: () => calls.push("close"), clear: async () => calls.push("clear"),
    windows: async () => ({ windows: [target] }), select: async () => ({ token: "secret" }),
    scan: async (_, read) => { calls.push(read ? "controls" : "window"); return scan; },
    mark: async (...args) => { marks.push(args); return { shown: true }; },
    observe: async () => ({}), ...overrides,
  };
  const guide = createScreenGuide({ binary: () => "", launch: () => probeFixture(probe), publish() {}, voice: msg => voices.push(msg), plan });
  const command = (type, payload) => guide.command({ type, ...payload });
  await command("open");
  assert.equal(guide.state(), undefined);
  guide.configure(config);
  await command("open");
  await command("select", { id: "other" });
  assert.equal(guide.state().target, undefined);
  await command("select", { id: "test" });
  return { guide, voices, calls, marks, command, ask: text => command("ask", { text }) };
}

test("exact control labels, Chinese digits, duplicates, negation and permission failure", () => {
  for (const q of ["七在哪里？", "请帮我找到7按钮", "7在哪儿"]) assert.equal(localStep(q, target, scan)?.ref, "e1");
  assert.equal(localStep("搜索按钮在哪？", target, scan)?.ref, "e2");
  assert.equal(localStep("搜索", target, { ...scan, elements: [...elements, elements[1]] }).kind, "ask");
  assert.equal(localStep("不要点搜索", target, scan).kind, "ask");
  assert.match(localStep("搜索", target, { ax: "permission_denied" }).text, /辅助功能/);
});
test("preview never marks and guide validates current snapshot", async () => {
  const { guide, command, ask, calls, marks } = await setup();
  await command("mode", { mode: "preview" });
  await ask("点击七");
  assert.match(guide.state().message, /未点击/);
  assert.deepEqual(marks, []);
  await command("mode", { mode: "guide" });
  await ask("搜索按钮在哪");
  assert.deepEqual(marks, [["secret", "current", "e2"]]);
  await ask("定位窗口");
  assert.equal(calls.at(-1), "window");
  await ask("停止");
  assert.equal(calls.at(-1), "clear");
});
test("speech requires down, recording, release and matching final", async () => {
  const { guide, command, voices, marks } = await setup();
  await command("down");
  const id = voices[0].id;
  await command("down");
  await guide.voiceResult({ id, kind: "final", text: "one" });
  assert.equal(voices.length, 1);
  guide.voiceResult({ id, kind: "recording" });
  await command("up");
  await guide.voiceResult({ id: "wrong", kind: "final", text: "one" });
  assert.deepEqual(marks, []);
  await guide.voiceResult({ id, kind: "final", text: "one" });
  await guide.voiceResult({ id, kind: "final", text: "one" });
  assert.equal(marks.length, 1);
  assert.deepEqual(voices.map(v => v.kind), ["start", "release", "cancel"]);
});
test("early release, disabled microphone, workspace change and late speech", async () => {
  const { guide, voices, command, marks } = await setup();
  await command("down");
  await command("up");
  assert.equal(voices.at(-1).kind, "cancel");
  await command("down");
  const id = voices.at(-1).id;
  guide.voiceResult({ id, kind: "recording" });
  await command("up");
  guide.configure({ ...config, workspaceId: "other", voiceEnabled: false });
  await guide.voiceResult({ id, kind: "final", text: "one" });
  assert.equal(guide.state().open, false);
  await command("open");
  await command("select", { id: "test" });
  await command("down");
  assert.equal(voices.at(-1).kind, "cancel");
  assert.deepEqual(marks, []);
});
test("model requires opt-in and receives only the goal, mode and controls", async () => {
  const inputs = [];
  const { ask, command, marks } = await setup(async (_, payload) => { inputs.push(payload); return { kind: "point", ref: "e2" }; });
  await ask("怎么查询");
  assert.equal(inputs.length, 0);
  await command("model", { enabled: true });
  await ask("怎么查询");
  assert.deepEqual(inputs, [{ mode: "guide", goal: "怎么查询", elements }]);
  assert.deepEqual(marks, [["secret", "current", "e2"]]);
});
test("invalid or malicious plans fail closed in both modes", async () => {
  for (const output of [{ kind: "point", ref: "e3" }, { kind: "point", ref: "e1", click: true },
    { kind: "press", ref: "e1" }, { kind: "answer", text: "done", script: "input" }, { kind: "point", x: 3, y: 4 }]) {
    assert.throws(() => checkedStep(output, elements));
    const { guide, marks, command, ask } = await setup(async () => output);
    await command("model", { enabled: true });
    for (const mode of ["guide", "preview"]) {
      await command("mode", { mode });
      await ask("怎么查询");
      assert.match(guide.state().message, /未取得/);
    }
    assert.equal(marks.length, 0);
  }
});
test("stop aborts inference and drops late results", async () => {
  const pending = Promise.withResolvers();
  const signals = [];
  const { command, ask, guide, marks } = await setup((_, __, s) => { signals.push(s); return pending.promise; });
  await command("model", { enabled: true });
  const task = ask("怎么查询");
  await Promise.resolve();
  await command("stop");
  assert.equal(signals[0]?.aborted, true);
  pending.resolve({ kind: "point", ref: "e1" });
  await task;
  assert.deepEqual(marks, []);
  assert.equal(guide.state().message, "已停止");
});
test("a lost target requires explicit reselection", async () => {
  const { ask, guide } = await setup(undefined, { scan: async () => { throw new Error("target_changed"); } });
  await ask("七在哪");
  assert.equal(guide.state().target, undefined);
  assert.match(guide.state().message, /重新选择/);
});
