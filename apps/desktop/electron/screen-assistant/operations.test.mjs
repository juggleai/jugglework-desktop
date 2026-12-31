import { test } from "node:test";
import assert from "node:assert/strict";
import { createScreenGuide } from "./controller.mjs";
import { probeFixture } from "./probe-fixture.mjs";
import { parseOperation } from "./operations.mjs";

test("exact Mandarin operation grammar never releases an unbounded plan", () => {
  for (const [utterance, result] of [
    ["七加八等于","7+8="], ["输入七。","7"], ["请帮我计算十二乘以三","12*3="],
    ["二十除以五等于多少？","20/5="], ["点击等于按钮","="], ["９−２＝","9-2="],
  ]) assert.equal(parseOperation("calculator", utterance)?.steps.join(""), result);
  for (const text of ["不要点七","先点七再发送","改成八","点击删除","登录","点等于然后回车","7+8=15","9/0",
    "不是七是八","输入七\n","1234","七在哪里","7;exit","7.5","确认","一加二加三"]) {
    assert.equal(parseOperation("calculator", text), null);
  }
  assert.equal(parseOperation("calculator","搜索框输入Arial"), null);
  assert.equal(parseOperation("fonts","7+8="), null);
  assert.equal(parseOperation("fonts","在搜索框输入宋体")?.steps[0], "宋体");
  assert.equal(parseOperation("fonts","在搜索框输入密码并提交"), null);
  assert.equal(parseOperation("other","向下滚动"), null);
  assert.equal(parseOperation("fonts","向下滚动")?.steps[0], "down");
});

async function setup(t, opts = {}) {
  const prepared = [], committed = [], calls = [];
  const config = { context: "a", workspaceId: "local", operations: true, handoff: true, voiceEnabled: true, ...opts.config };
  /** @type {(event: string) => void} */
  let key = () => { throw new Error('Probe did not register its event handler'); };
  const guide = createScreenGuide({
    trial: opts.trial, publish() {}, binary: () => "test", voice: e => calls.push(e), meetingActive: opts.meetingActive,
    plan: async () => { throw new Error("model should not be used"); },
    launch: (_, handler, __, enabled) => {
      key = handler;
      return probeFixture({
        ready: Promise.resolve({ version: 2, permissions: { accessibility: true }, operations: enabled && opts.enabled !== false }),
        windows: async () => ({ windows: [{ name: "计算器", id: "calc" }] }),
        select: async () => ({ token: "private", operationApp: opts.app ?? "calculator" }),
        scan: async () => ({ ax: "available", elements: [] }),
        clear: async () => calls.push("clear"), close: () => calls.push("close"),
        prepare: async (token, kind, argument, receipt) => {
          prepared.push({ token, kind, argument, receipt });
          return opts.prepare ? opts.prepare() : { ticket: "private-ticket-" + prepared.length };
        },
        commit: async (token, ticket) => {
          committed.push({ token, ticket });
          return opts.commit ? opts.commit() : { verified: true, receipt: "proof-" + committed.length, display: ["7","7+","7+8","15"][committed.length - 1] };
        },
      });
    },
  });
  t.after(() => guide.close());
  guide.configure(config);
  const send = (type, fields) => guide.command({ type, ...fields });
  await send("open");
  await send("select", { id: "calc" });
  const operate = () => send("mode", { mode: "operate" });
  const ask = (text = "七加八等于") => send("ask", { text });
  const confirm = (id = guide.state()?.confirmation?.id) => send("confirm", { id });
  return { guide, send, key: (event) => key(event), operate, ask, confirm, prepared, committed, calls, view: guide.state };
}

test("disabled option, missing takeover monitor, non-allowlisted apps and read-only modes never prepare writes", async t => {
  for (const opts of [{ config: { operations: false } }, { enabled: false }, { app: "" }]) {
    const f = await setup(t, opts);
    await f.operate();
    assert.equal(f.view().mode, "guide");
    await f.ask();
    await f.confirm("x");
    assert.deepEqual(f.prepared, []);
  }
  const f = await setup(t);
  await f.send("mode", { mode: "preview" });
  await f.ask();
  assert.match(f.view().message, /预演/);
  assert.deepEqual(f.prepared, []);
});

test("one click per single-use approval, verified receipt chaining and draft-only handoff", async t => {
  const f = await setup(t);
  await f.operate();
  await f.ask();
  for (const [i, key] of [..."7+8="].entries()) {
    assert.equal(f.prepared[i].argument, key);
    assert.equal(f.prepared[i].receipt, i ? "proof-" + i : undefined);
    assert.equal(f.committed.length, i);
    assert.doesNotMatch(JSON.stringify(f.view()), /private-ticket/);
    const id = f.view().confirmation.id;
    await f.confirm("forged");
    await f.send("ask", { text: "确认" });
    assert.equal(f.committed.length, i);
    await Promise.all([f.confirm(id), f.confirm(id)]);
    await f.confirm(id);
    assert.equal(f.committed.length, i + 1);
  }
  assert.equal(f.view().message, "计算器显示 15");
  await f.send("handoff");
  assert.equal(f.calls.at(-1), "close");
  assert.equal(f.view().handoff, "local");
  assert.match(f.view().summary, /计算器显示 15/);
  assert.equal(f.view().target, undefined);
});

test("late arrivals after stop, real input, Esc or context change cannot approve the next action", async t => {
  for (const event of ["interrupt", "escape", "stop", "reset"]) {
    const f = await setup(t);
    await f.operate(); await f.ask();
    const id = f.view().confirmation.id;
    if (event === "reset") f.guide.configure(null);
    else if (event === "stop") await f.send("stop");
    else f.key(event);
    await f.confirm(id);
    assert.equal(f.committed.length, 0);
    assert.equal(f.view()?.confirmation, undefined);
  }
});
test("unknown effects, changed windows and invalid receipts abort rather than replay", async t => {
  for (const commit of [async () => ({}), async () => ({ verified: false }), async () => { throw new Error("changed"); }]) {
    const f = await setup(t, { commit });
    await f.operate(); await f.ask();
    const id = f.view().confirmation.id;
    await f.confirm(id); await f.confirm(id);
    assert.equal(f.committed.length, 1);
    assert.equal(f.prepared.length, 1);
    assert.equal(f.view().phase, "idle");
    assert.equal(f.view().summary, undefined);
  }
});
test("stop during committed action cannot schedule any follow-up", async t => {
  const pending = Promise.withResolvers();
  const f = await setup(t, { commit: () => pending.promise });
  await f.operate(); await f.ask();
  const inFlight = f.confirm();
  await f.send("stop");
  pending.resolve({ verified: true, receipt: "r", display: "7" });
  await inFlight;
  assert.equal(f.prepared.length, 1);
  assert.equal(f.view().message, "已停止");
});
test("a voice transcript can stage but never authorize a press", async t => {
  const f = await setup(t);
  await f.operate(); f.key("down");
  const { id } = f.calls.at(-1);
  f.guide.voiceResult({ id, kind: "recording" });
  f.key("up");
  await f.guide.voiceResult({ id, kind: "final", text: "输入七" });
  assert.equal(f.view().confirmation.label, "点击 7");
  f.key("down"); f.key("up");
  await f.guide.voiceResult({ id, kind: "final", text: "确认" });
  assert.equal(f.committed.length, 0);
});

test("trial partials, early and stale finals cannot stage writes or bypass confirmations", async t => {
  const audit = {};
  const trial = { configured: async () => false, report: data => Object.assign(audit, data) };
  const f = await setup(t, { trial });
  await f.operate();
  await f.send("engine", { engine: "realtime" });
  assert.equal(f.view().engine, "local");
  f.key("down");
  const { id } = f.calls.at(-1);
  assert.equal(f.guide.canDecode(id, "local"), false);
  f.guide.voiceResult({ id, kind: "recording" });
  assert.equal(f.guide.canDecode(id, "local"), true);
  assert.equal(f.guide.canDecode("stale", "local"), false);
  assert.equal(f.guide.canDecode(id, "realtime"), false);
  f.guide.voiceResult({ id, kind: "partial", text: "七加八等于" });
  assert.equal(f.view().heard, "七加八等于");
  f.guide.voiceResult({ id, kind: "final", text: "七" });
  f.key("up");
  f.guide.voiceResult({ id: "wrong", kind: "final", text: "七" });
  assert.equal(f.prepared.length, 0);
  await f.guide.voiceResult({ id, kind: "final", text: "七加八等于" });
  assert.equal(f.guide.canDecode(id, "local"), false);
  assert.equal(f.committed.length, 0);
  for (let i = 0; i < 4; i++) {
    assert.equal(audit.passed, false);
    await f.confirm();
  }
  assert.equal(audit.passed, true);
  assert.equal(audit.verifiedKeys, 4);
  assert.ok(!JSON.stringify(audit).includes("七"));
});

test("trial requires explicit realtime selection and stops session access on cancel", async t => {
  const f = await setup(t, { trial: { configured: async () => true, report() {} } });
  assert.equal(f.view().engine, "local");
  await f.send("engine", { engine: "realtime" });
  f.key("down");
  const { id, engine } = f.calls.at(-1);
  assert.equal(engine, "realtime");
  assert.equal(f.guide.canDecode(id, engine), true);
  await f.send("stop");
  assert.equal(f.guide.canDecode(id, engine), false);
  assert.equal(f.guide.canDecode(null, engine), false);
});

import { spokenCalculation, calculationPlan } from "./operations.mjs";
test("P6 accepts only bounded complete speech, and never assumes a previous result", () => {
  for (const [input, keys] of [["三加二等于","3+2="],["请帮我算一下十二乘以两等于几？","12*2="],
    ["七加八是多少","7+8="], ["２０÷５＝","20/5="],["再加五","+5="],["接着乘以四","*4="]]) {
    assert.equal(spokenCalculation(input)?.steps.join(""), keys, input);
  }
  for (const input of ["不要算三加二","三加二再乘四","七","点击七","七加","一加二等于三","再除以零","9/0",
    "3.1+2","-1+2","9999+1","三加二\n","算了","再乘以三然后发送","等于","再来一次","7+8;quit"]) {
    assert.equal(spokenCalculation(input), null, input);
  }
  const follow = spokenCalculation("再乘以四");
  assert.equal(calculationPlan(follow, { display: "15", result: true }, "14"), null);
  assert.equal(calculationPlan(follow, { display: "15", result: true }, "15").title, "15×4=");
  assert.throws(() => calculationPlan(follow, { display: "4+", result: false }, "4"), /initial/);
  assert.equal(calculationPlan(spokenCalculation("零加一"), {display:"0",result:false}).steps.join(""), "+1=");
});
