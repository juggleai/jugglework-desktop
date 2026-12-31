import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

export async function waitFor(fn, name) {
  const started = Date.now();
  while (Date.now() - started < 10000) {
    const result = await fn();
    if (result) return result;
    await sleep(25);
  }
  throw new Error("Timed out waiting for " + name);
}

export async function checkGuide({ pet, tmp, execute, setSample, ended, decodeMs }) {
  if (spawnSync("pgrep", ["-x", "Calculator"]).status !== 1) throw new Error("Test requires an unopened Calculator");
  const pid = Number(execFileSync("swift", [join(import.meta.dirname, "calculator.swift")], { timeout: 10000 }).toString().trim());
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  let closed = false;
  function closeCalculator() {
    if (!closed && spawnSync("pgrep", ["-x", "Calculator"]).stdout.toString().trim() === String(pid)) {
      process.kill(pid, "SIGTERM");
      closed = true;
    }
  }
  const state = () => execute("window.__JUGGLEWORK_PET__.getState().then(s => s.guide)");
  const click = selector => execute("document.querySelector(" + JSON.stringify(selector) + ").click()");
  const waitIdle = () => waitFor(async () => (await state()).phase === "idle", "idle");
  const ask = async text => {
    await execute('(()=>{const input=document.querySelector(".pet-guide input[type=text]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,' + JSON.stringify(text) + ');input.dispatchEvent(new Event("input",{bubbles:true}));})()');
    await waitFor(() => execute('!document.querySelector(".pet-guide form button").disabled'), "form enabled");
    await click(".pet-guide form button");
    await waitFor(async () => {
      const guide = await state();
      return guide.heard === text || !guide.target;
    }, "question");
    await waitIdle();
    return (await state()).message;
  };
  async function speech(name) {
    setSample(name);
    const bounds = await execute('document.querySelector(".guide-talk").getBoundingClientRect().toJSON()');
    const pos = { x: Math.round(bounds.x + 12), y: Math.round(bounds.y + 12), button: "left", clickCount: 1 };
    pet.webContents.sendInputEvent({ type: "mouseDown", ...pos });
    await waitFor(ended, "speech through worklet");
    const started = Date.now();
    pet.webContents.sendInputEvent({ type: "mouseUp", ...pos });
    await waitIdle();
    const { heard, message } = await state();
    return { heard, message, decodeMs: decodeMs(), releaseMs: Date.now() - started };
  }
  async function screenshot(name) {
    await sleep(220);
    const rect = await execute('(()=>{const a=document.querySelector(".pet-guide").getBoundingClientRect(),b=document.querySelector(".pet-tools").getBoundingClientRect();return {x:Math.floor(Math.min(a.x,b.x)-16),y:Math.floor(a.y-16),width:Math.ceil(Math.max(a.right,b.right)-Math.min(a.x,b.x)+32),height:Math.ceil(b.bottom-a.y+34)}})()');
    const image = await pet.webContents.capturePage(rect);
    writeFileSync(join(tmp, name + ".png"), image.toPNG());
  }
  const report = {};
  try {
    await sleep(1300);

    await click(".pet-bubble");
    await waitFor(() => execute('!document.querySelector(".pet-tools").inert'), "tools");
    await click(".guide-toggle");
    await waitFor(async () => (await state()).windows.length, "window list");
    const list = await state();
    const index = list.windows.findIndex(w => /Calculator|计算器|計算機|计算機|計算器/i.test(w.name));
    if (index === -1) throw new Error("Calculator not found");
    await execute('document.querySelectorAll(".guide-list button")[' + index + '].click()');
    await waitFor(async () => (await state()).target, "Calculator binding");
    await sleep(400);
    report.app = (await state()).target.name;
    report.ax = list.ax;
    report.hotkey = list.hotkey;
    report.answer = await ask("这是什么窗口");
    report.control = await ask("七在哪里");
    report.window = await ask("定位窗口");
    console.log(report);
    await sleep(220);
    report.speech = [];
    for (let i = 0; i < 5; i++) {
      report.speech.push(await speech("one"));
      await sleep(150);
    }
    console.log(report.speech);
    await screenshot("guide");
    await click('[aria-label="停止指引"]');
    await waitFor(async () => (await state()).message === "已停止", "stop");
    report.stop = (await state()).message;
    await click(".guide-row button:nth-child(2)");
    await waitFor(async () => (await state()).mode === "preview", "preview");
    report.preview = await ask("定位窗口");
    await sleep(180);
    report.previewSpeech = await speech("one");
    await screenshot("preview");
    await click(".guide-row button:first-child");
    await waitFor(async () => (await state()).mode === "guide", "guide");
    await sleep(180);
    report.negative = await speech("zh");
    await execute('window.__JUGGLEWORK_PET__.guide({type:"down"})');
    await waitFor(async () => (await state()).phase === "listening", "recording");
    await click('[aria-label="停止指引"]');
    await sleep(650);
    report.interruption = (await state()).message;
    assert.equal(report.interruption, "已停止");
    closeCalculator();
    await sleep(500);
    report.closed = await ask("定位窗口");
    console.log(report);
    assert.match(report.window, /已标记/);
    assert.ok(report.speech.some(trial => /^one$/i.test(trial.heard) && trial.message.includes("已标记")));
    assert.match(report.preview, /未点击/);
    assert.match(report.previewSpeech.message, /未点击/);
    assert.ok(report.negative.heard && !/拟定位|已标记/.test(report.negative.message));
    assert.match(report.closed, /窗口已变化/);
    writeFileSync(join(tmp, "report.json"), JSON.stringify(report, null, 2) + "\n");
  } catch (error) {
    console.error("Last phase", (await state())?.phase, (await state())?.message);
    throw error;
  } finally {
    closeCalculator();
  }
}
