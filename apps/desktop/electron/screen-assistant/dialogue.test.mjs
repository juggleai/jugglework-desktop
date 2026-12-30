import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { createMemory } from "./dialogue.mjs";
import { createScreenGuide } from "./controller.mjs";
import { probeFixture } from "./probe-fixture.mjs";

test("live numbers, differences, same-window follow-ups and forget", () => {
  const m = createMemory();
  const a = { display: "42" },
    b = { display: "428", corroborated: true };
  assert.equal(m.observe(a), undefined);
  assert.equal(m.query("计算器现在显示的数字是多少？", a).step.text, "42");
  assert.equal(m.observe(a), undefined);
  assert.match(m.observe(b), /42 → 428/);
  for (const [text, expected] of [
    ["刚才是多少", "42"],
    ["现在呢", "428"],
    ["比刚才多了多少", "386"],
    ["现在变了吗", "42 变成了 428"],
  ])
    assert.ok(m.query(text, b).step.text.includes(expected));
  for (let i = 0; i < 8; i++) assert.ok(m.remember("第" + i + "轮", "回答" + i, "读橙色卡片") <= 4);
  assert.equal(m.query("那现在呢", {}).goal, "读橙色卡片");
  assert.equal(m.context("那蓝色呢").length, 4);
  assert.deepEqual(m.context("独立的问题"), []);
  m.reset();
  assert.deepEqual(m.context("那蓝色呢"), []);
  assert.doesNotMatch(m.query("刚才是多少", b).step.text, /42/);
});

async function fixture(t, automaticCalculator = false) {
  const f = { revision: 1, display: "0", writes: [], voice: [], reports: [] };
  const status = () => ({
    ready: true,
    revision: f.revision,
    display: f.display,
    strip: f.frozen ? "0" : f.display,
    controls: 23,
    texts: 8,
    matched: 7,
  });
  const probe = {
    ready: Promise.resolve({
      version: 2,
      operations: true,
      permissions: { accessibility: true, screenRecording: true },
    }),
    windows: async () => ({ windows: [{ id: "calc", name: "计算器" }] }),
    select: async () => ({ token: "A", operationApp: "calculator" }),
    calculatorFocus: async (token, raise) => {
      assert.equal(token, "A");
      (f.focusRequests ??= []).push(raise);
      if (f.blocked) throw Error(f.blocked);
      return { focused: true };
    },
    calculatorReading: async () => ({ display: f.display, result: f.result ?? f.writes.length >= 4 }),
    clear: async () => {},
    close() {},
    startVision: async () => {},
    stopVision: async () => {},
    visionStatus: async () => status(),
    visionImage: async () => ({ jpeg: "calculator" }),
    scan: async () => ({ ...status(), elements: [], snapshot: "s" }),
    checkVision: async () => {},
    prepare: async (_, kind, key, receipt, revision, initial) => {
      assert.equal(kind, "press");
      assert.equal(revision, f.revision);
      if (f.focusBlocked) throw new Error("focus");
      if (initial) assert.equal(initial.display, f.display);
      else if (f.writes.length) assert.equal(receipt, "proof" + f.writes.length);
      if (f.beforeTicket) await f.beforeTicket(key);
      return { ticket: key };
    },
    commit: async (_, key, rev) => {
      if (rev !== f.revision) throw Error("stale_snapshot");
      f.writes.push(key);
      f.revision++;
      f.display = ["7", "7+", "7+8", "15", "15*", "15*4", "60"][f.writes.length - 1];
      if (f.rejectKey === key) throw Error("unknown");
      return { verified: true, display: f.display, receipt: "proof" + f.writes.length };
    },
  };
  const g = createScreenGuide({
    dialogue: true, automaticCalculator,
    binary: () => "",
    launch: (_, onKey) => { f.key = onKey; return probeFixture(probe); },
    trial: { configured: async () => false, report: (r) => f.reports.push(r) },
    publish() {},
    voice: (v) => f.voice.push(v),
    vision: async (question) => {
      if (f.answer) return f.answer(question);
      throw Error("unexpected VLM");
    },
  });
  f.state = g.state;
  f.reply = (kind, extra = {}) => g.voiceResult({ id: f.voice.at(-1).id, kind, ...extra });
  t.after(() => g.close());
  f.send = (type, args) => g.command({ type, ...args });
  f.confirm = () => f.send("confirm", { id: g.state().confirmation.id });
  f.say = async (text) => {
    const id = f.voice.at(-1).id;
    await g.voiceResult({ id, kind: "recording" });
    await g.voiceResult({ id, kind: "endpoint" });
    await g.voiceResult({ id, kind: "final", text });
  };
  g.configure({ operations: true, voiceEnabled: true });
  await f.send("open");
  await f.send("select", { id: "calc" });
  await f.send("vision");
  return f;
}
test("transient recording failures rearm twice with new ids, never replay or retry indefinitely", async (t) => {
  const f = await fixture(t);
  await f.send("mode", { mode: "operate" });
  await f.send("continuous");
  for (let i = 0; i < 3; i++) {
    const id = f.voice.at(-1).id;
    await f.reply("recording");
    if (i === 1) await f.reply("endpoint");
    await f.reply("error");
    await wait(300);
    if (i < 2) {
      assert.notEqual(f.voice.at(-1).id, id);
      await f.reply("final", { id, text: "七加八等于" });
      assert.equal(f.state().phase, "starting");
    }
  }
  assert.equal(f.state().continuous, false);
  assert.equal(f.voice.filter((v) => v.kind === "start").length, 3);
  assert.equal(f.voice.at(-1).kind, "cancel");
  assert.deepEqual(f.writes, []);
});
test("explicit stop cancels microphone recovery, busy and permission errors never retry", async (t) => {
  const f = await fixture(t);
  await f.send("continuous");
  await f.reply("recording");
  await f.reply("error");
  await f.send("continuous");
  await wait(300);
  assert.equal(f.voice.filter((v) => v.kind === "start").length, 1);
  await f.send("continuous");
  await f.reply("error");
  assert.equal(f.state().continuous, false);
  await f.send("continuous");
  await f.reply("recording");
  await f.reply("error", { busy: true });
  assert.equal(f.state().continuous, false);
});
test("a spoken calculation in guide mode explains how to enable operations without clicking", async (t) => {
  const f = await fixture(t);
  f.answer = (question) => {
    assert.equal(question, "七加八等于");
    return { kind: "answer", text: "15" };
  };
  await f.send("continuous");
  await f.say("七加八等于");
  assert.equal(f.state().mode, "guide");
  assert.match(f.state().message, /视觉操作/);
  assert.equal(f.state().confirmation, undefined);
  assert.equal(f.display, "0");
  assert.deepEqual(f.writes, []);
  assert.ok(!f.reports.some((r) => r.route === "model"));
  assert.ok(!f.reports.some((r) => r.visualKeys || r.passed));
});
test("a focus failure before the first ticket discards speech, then resumes without replay", async (t) => {
  const f = await fixture(t);
  await f.send("mode", { mode: "operate" });
  f.focusBlocked = true;
  await f.send("continuous");
  await f.say("七加八等于");
  assert.ok(f.reports.some((r) => r.final === true));
  assert.ok(f.reports.some((r) => r.phase === "preparing"));
  assert.ok(!f.reports.some((r) => ["confirming", "executing"].includes(r.phase)));
  assert.match(f.state().message, /重新说出指令/);
  assert.equal(f.state().phase, "starting");
  assert.equal(f.state().continuous, true);
  assert.equal(f.state().confirmation, undefined);
  f.focusBlocked = false;
  await wait(280);
  assert.equal(f.voice.filter((v) => v.kind === "start").length, 2);
  assert.deepEqual(f.focusRequests, [true, false, false, false]);
  assert.deepEqual(f.writes, []);
});
test("no microphone before focus, cancellation prevents a late resume", async (t) => {
  const f = await fixture(t);
  await f.send("mode", { mode: "operate" });
  f.blocked = "obscured";
  const pending = f.send("continuous");
  await wait(40);
  assert.match(f.state().message, /遮挡/);
  assert.equal(f.state().phase, "focusing");
  await f.send("continuous");
  f.blocked = undefined;
  await pending;
  assert.equal(f.voice.length, 0);
  assert.equal(f.state().continuous, false);
});
test("interrupt while listening drops the old final, takeover at confirmation stops writes", async (t) => {
  const f = await fixture(t);
  await f.send("mode", { mode: "operate" });
  await f.send("continuous");
  const old = f.voice.at(-1).id;
  f.blocked = "background";
  f.key("interrupt");
  await wait(40);
  assert.equal(f.state().phase, "focusing");
  assert.equal(f.voice.at(-1).kind, "cancel");
  f.blocked = undefined;
  await wait(500);
  assert.notEqual(f.voice.at(-1).id, old);
  await f.say("七加八等于");
  assert.equal(f.state().phase, "confirming");
  f.key("interrupt");
  assert.equal(f.state().continuous, false);
  assert.equal(f.state().confirmation, undefined);
  assert.deepEqual(f.writes, []);
});
test("new frame and receipt required for each confirmed key, repeated confirmation ignored", async (t) => {
  const f = await fixture(t);
  await f.send("mode", { mode: "operate" });
  await f.send("continuous");
  await f.say("七加八等于");
  assert.deepEqual(f.writes, []);
  for (const key of "7+8=") {
    const x = f.state().confirmation;
    assert.equal(x.label, "点击 " + key);
    await f.confirm();
    await f.send("confirm", { id: x.id });
  }
  assert.equal(f.writes.join(""), "7+8=");
  assert.match(f.state().message, /显示 15/);
  assert.equal(f.reports.filter((r) => r.visualCheck).length, 4);
  assert.deepEqual(f.reports.filter((r) => r.visualKeys).map((r) => r.visualKeys), [1, 2, 3, 4]);
  const status = () => Object.assign({}, ...f.reports);
  assert.equal(status().passed, true);
  await wait(270);
  assert.equal(f.voice.at(-1).kind, "start");
  // Starting the next turn resets the voice verdict but retains visual evidence.
  assert.equal(status().passed, false);
  assert.equal(status().verifiedKeys, 0);
  assert.equal(status().visualKeys, 4);
  await f.say("现在显示多少");
  assert.match(f.state().message, /15/);
  assert.equal(status().route, "local");
  await wait(270);
  await f.say("结束对话");
  assert.equal(f.voice.filter((v) => v.kind === "start").length, 3);
  assert.equal(f.voice.at(-1).kind, "cancel");
  assert.equal(f.state().vision, undefined);
  assert.equal(f.state().turns, undefined);
  assert.equal(f.state().mode, "guide");
  assert.ok(!f.state().continuous);
});
test("changing the frame before confirm blocks the first press", async (t) => {
  const f = await fixture(t);
  await f.send("mode", { mode: "operate" });
  await f.send("ask", { text: "七加八等于" });
  f.revision++;
  await f.confirm();
  assert.deepEqual(f.writes, []);
  assert.match(f.state().message, /丢弃/);
});
test("unchanged display pixels stall progression, cancellation does not replay a press", async (t) => {
  const f = await fixture(t);
  f.frozen = true;
  await f.send("mode", { mode: "operate" });
  await f.send("ask", { text: "七加八等于" });
  const confirmation = f.confirm();
  await wait(440);
  assert.equal(f.state().phase, "executing");
  await f.send("stop");
  await confirmation;
  assert.equal(f.state().confirmation, undefined);
  assert.deepEqual(f.writes, ["7"]);
});
test("continuous listening is opt in, pauses for an answer, stops on voice and wipes memory", async (t) => {
  const f = await fixture(t);
  assert.equal(f.voice.length, 0);
  await f.send("continuous");
  await f.say("现在显示多少");
  assert.match(f.state().message, /计算器控件 · 0/);
  await wait(280);
  assert.equal(f.voice.at(-1).continuous, true);
  await f.say("结束对话");
  await wait(280);
  assert.equal(f.voice.at(-1).kind, "cancel");
  assert.ok(!f.state().continuous && !f.state().turns && !f.state().vision);
});
test("passive recognition reports a settled change without any write or literal diagnostics", async (t) => {
  const f = await fixture(t);
  await wait(425);
  f.display = "128.55";
  f.revision++;
  await wait(770);
  assert.match(f.state().notice, /0 → 128.55/);
  assert.ok(!JSON.stringify(f.reports).includes("128.55"));
  assert.deepEqual(f.writes, []);
  await f.send("forget");
  assert.equal(f.state().notice, undefined);
});

async function handsFree(t) {
  const f = await fixture(t, true);
  await f.send("mode", { mode: "operate" });
  await f.send("continuous");
  return f;
}
test("P6 speaks once, confirms zero times, verifies every frame, follows up and stops", async t => {
  const f = await handsFree(t);
  const id = f.voice.at(-1).id;
  await f.reply("recording");
  await f.reply("partial", { text: "七加八等于" });
  assert.deepEqual(f.writes, []);
  await f.say("七加八等于");
  assert.equal(f.writes.join(""), "7+8=");
  assert.match(f.state().message, /7\+8= 15/);
  await wait(170);
  await f.reply("final", { id, text: "七加八等于" });
  await f.say("现在显示多少");
  assert.match(f.state().message, /15/);
  await wait(170);
  await f.say("再乘以四");
  assert.match(f.state().message, /15×4= 60/);
  assert.equal(f.writes.join(""), "7+8=*4=");
  assert.equal(f.reports.filter(r => r.visualCheck).length, 7);
  assert.equal(f.reports.filter(r => r.phase === "confirming").length, 0);
  assert.deepEqual(f.reports.filter(r => r.completedBatches).map(r => r.completedBatches), [1,2]);
  await wait(170);
  await f.say("刚才是多少");
  assert.match(f.state().message, /刚才是 15/);
  await wait(170);
  await f.say("结束会话");
  assert.ok(!f.state().continuous && !f.state().vision);
  assert.equal(f.voice.at(-1).kind, "cancel");
});
test("P6 unknown, incomplete or context-free follow-up re-arms without writing", async t => {
  const f = await handsFree(t);
  for (const text of ["再加五","不要算七加八","七","七除以零","七加"]) {
    await f.say(text);
    assert.equal(f.state().confirmation, undefined);
    await wait(145);
    assert.equal(f.state().phase, "starting");
  }
  assert.deepEqual(f.writes, []);
});
test("P6 typed arithmetic retains manual confirmation", async t => {
  const f = await fixture(t, true);
  await f.send("mode", {mode:"operate"});
  await f.send("ask", {text:"七加八等于"});
  assert.equal(f.state().phase, "confirming");
  assert.deepEqual(f.writes, []);
});
for (const interrupt of ["interrupt","escape","continuous"]) {
  test("P6 cancels the remaining batch during preparation on " + interrupt, async t => {
    const f = await handsFree(t);
    f.beforeTicket = key => {
      if (key === "+") return interrupt === "continuous" ? f.send("continuous") : f.key(interrupt);
    };
    await f.say("七加八等于");
    assert.deepEqual(f.writes, ["7"]);
    assert.equal(f.state().continuous, false);
    assert.ok(f.reports.some(r => r.batch === "cancelled"));
  });
}
test("P6 will not replay an uncertain commit", async t => {
  const f = await handsFree(t);
  f.rejectKey = "+";
  await f.say("七加八等于");
  assert.equal(f.writes.join(""), "7+");
  assert.equal(f.state().continuous, false);
  assert.equal(f.reports.filter(r => r.visualCheck).length, 1);
});
test("P6 no next key without a new display strip", async t => {
  const f = await handsFree(t);
  f.frozen = true;
  const execution = f.say("七加八等于");
  await wait(420);
  await f.send("stop");
  await execution;
  assert.deepEqual(f.writes, ["7"]);
  assert.equal(f.state().continuous, false);
});
