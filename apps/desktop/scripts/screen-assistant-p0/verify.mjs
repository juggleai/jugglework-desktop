import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { commandFor, quantiles } from "../../electron/screen-assistant/commands.mjs";
import { launchProbe } from "../../electron/screen-assistant/probe.mjs";
import { transcribe, testWave } from "./asr.mjs";

async function until(predicate, description) {
  const start = performance.now();
  while (!await predicate()) {
    if (performance.now() - start > 5000) throw new Error("Timeout: " + description);
    await sleep(20);
  }
}
async function nativeChecks(tmp, panel, probe) {

  const child = spawn(join(tmp, "WindowFixture.app/Contents/MacOS/Fixture"), [], { stdio: ["pipe", "pipe", "inherit"] });
  const replies = [];
  createInterface({ input: child.stdout }).on("line", line => replies.push(JSON.parse(line)));
  const read = async () => {
    await until(() => replies.length, "native fixture reply");
    return replies.shift();
  };
  const sample = () => { child.stdin.write("status\n"); return read(); };
  try {
    const { id } = await read();
    await sleep(500);
    const { token } = await probe.bind(child.pid, id);
    const results = {};
    for (const front of [true, false]) {
      if (!front) { panel.show(); panel.focus(); }
      await until(async () => (await probe.observe(token)).frontmostApp === front, "native front=" + front);
      await sleep(150);
      const before = await sample();
      const times = [];
      let ax;
      for (let i = 0; i < 100; i++) {
        const t = performance.now();
        const observed = await probe.observe(token);
        times.push(performance.now() - t);
        assert.equal(observed.windowId, id);
        assert.equal(observed.frontmostApp, front);
        ax = observed.ax;
        if (ax !== "permission_denied") assert.equal(ax, "fixture_button");
      }
      await sleep(100);
      const after = await sample();
      assert.deepEqual(after, before);
      assert.equal(after.click + after.key + after.wheel, 0);
      results[front ? "foreground" : "background"] = { ...quantiles(times), ax, inputs: 0, focusChanges: 0 };
    }
    await probe.release(token);
    await assert.rejects(probe.observe(token), /unbound/);
    return results;
  } finally {
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  }
}
export async function runChecks(ctx) {
  const { root, binary, info, probe, fixture, panel, target, windowId, inspect, bind, handle, status, active } = ctx;
  const tmp = join(root, "tmp/screen-assistant-asr");
  const background = process.argv.includes("--background");
  const report = { ...info, background, physicalMic: false, keyEventSource: "test", systemInput: false };
  assert.equal(info.hotkey, 0, "⌃ ⌥ J is occupied. Close other P0 runs before verification.");
  const other = launchProbe(binary, () => {}, () => {});
  try {
    report.hotkeyConflict = (await other.ready).hotkey;
    assert.equal(report.hotkeyConflict, -9878);
  } finally { other.close(); }
  const sibling = await fixture("B", 12);
  await sleep(450);
  assert.equal(target.getTitle(), sibling.getTitle());
  assert.notEqual(windowId(target), windowId(sibling));
  const old = await bind();
  await probe.bind(process.pid, windowId(sibling));
  await assert.rejects(probe.observe(old.token), /unbound/);
  const { token } = await bind();
  const readPair = () => Promise.all([inspect(target), inspect(sibling)]);
  report.sameTitle = [];
  for (const win of background ? [null] : [target, sibling]) {
    if (win) {
      win.show();
      win.focus();
      await until(() => win.isFocused(), "focus fixture");
    }
    await sleep(150);
    const before = await readPair();
    assert.deepEqual(before.map(x => x.label), ["A", "B"]);
    const times = [];
    for (let i = 0; i < 100; i++) {
      const t = performance.now();
      const obs = await probe.observe(token);
      times.push(performance.now() - t);
      assert.equal(obs.windowId, windowId(target));
      assert.equal(obs.pid, process.pid);
      if (win) assert.ok(win.isFocused());
    }
    await sleep(100);
    assert.deepEqual(await readPair(), before);
    report.sameTitle.push({ ...quantiles(times), focused: !win ? "unchecked" : win === target ? "A" : "B", changed: false });
  }
  const original = target.getBounds();
  target.setPosition(original.x + 5, original.y);
  await sleep(100);
  await assert.rejects(probe.observe(token), /target_changed/);
  target.setBounds(original);
  await sleep(100);
  await assert.rejects(probe.observe(token), /unbound/);
  await assert.rejects(probe.bind(process.pid + 1, windowId(target)), /target_missing/);
  await bind();
  report.staleBindingRejected = true;
  if (!background) { panel.focus(); await until(() => panel.isFocused(), "panel focus"); }
  await sleep(150);
  const [first, second] = await readPair();
  const textTimes = [];
  for (const text of [...Array(10).fill(["往下翻一页", "向上滚动"]).flat(), "导出按钮在哪？"]) {
    const trial = handle("text", null, text);
    await until(() => !active(), "text action");
    assert.equal(status().phase, "已验证");
    textTimes.push(trial.metrics.resultMs);
    assert.deepEqual(await inspect(sibling), second);
  }
  report.fixtureActions = quantiles(textTimes);
  await sleep(100);
  for (const [key, win] of [["panel", panel], ["target", target]]) {
    const picture = await win.webContents.capturePage();
    writeFileSync(join(tmp, key + ".png"), picture.toPNG());
  }
  assert.equal((await inspect(target)).y, first.y);
  for (const text of ["不要向下滚动", "往下翻，算了别动", "点导出并发送", "下翻一点然后提交"]) {
    handle("text", null, text);
    await until(() => !active(), "denial");
    assert.equal(status().phase, "未匹配，不操作");
  }
  const aborted = handle("down");
  handle("up");
  handle("recording", aborted.id);
  handle("pcm", aborted.id, new Float32Array(4800));
  assert.equal(status().phase, "松开过早，已取消");
  assert.equal(active(), null);
  report.earlyRelease = true;
  const cancelled = handle("text", null, "向下滚动");
  handle("stop");
  await sleep(150);
  assert.equal((await inspect(target)).y, first.y);
  assert.equal(cancelled.metrics.resultMs, undefined);
  report.stopBeforeDispatch = true;
  report.voice = [];
  for (let i = 0; i < 3; i++) {
    const turn = handle("down");
    await until(() => turn.phase === "recording" || !active(), "recording");
    assert.ok(active(), status().phase);
    await sleep(2300);
    handle("up");
    await until(() => !active(), "transcription");
    console.log("wav trial", status().phase, status().text.length, turn.metrics);
    assert.equal(status().phase, "未匹配，不操作");
    assert.ok(status().text.length >= 2);
    report.voice.push({ ...turn.metrics, chars: status().text.length });
  }
  const decode = [];
  for (const name of ["0.wav", "1.wav", "2-zh-en.wav", "3-sichuan.wav", "4-tianjin.wav", "5-henan.wav", "8k.wav"]) {
    const { samples, sampleRate } = testWave(name);
    const { text, decodeMs } = await transcribe(samples, sampleRate);
    assert.ok(text.length > 0);
    assert.equal(commandFor(text), "ignore");
    decode.push(decodeMs);
  }
  report.negativeSpeech = quantiles(decode);
  assert.deepEqual(await readPair(), [first, second]);
  sibling.destroy();
  report.native = background ? "skipped" : await nativeChecks(tmp, panel, probe);
  const path = join(tmp, background ? "background-results.json" : "results.json");
  writeFileSync(path, JSON.stringify(report, null, 2) + "\n");
  console.log("P0 PASS", path, report);
}
