import { app, BrowserWindow } from "electron";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { spawnSync, execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { waitFor } from "../screen-assistant-p1/verify.mjs";
import { readWaveFile, testWave } from "../screen-assistant-p0/asr.mjs";
import { resolveComputerUseExecutable } from "../../electron/computer-use.mjs";
const dir = resolve(import.meta.dirname, "../../../../tmp/screen-assistant-p2");

export function speechSample(key) {
  if (key === "negative") return testWave("0.wav");
  const words = key === "input" ? ["输入","七"] : ["七","加","八","等于"];
  // Concatenate the real recorded words, trimming just the outer silence.
  const samples = new Float32Array(words.flatMap(word => {
    const { samples: a } = readWaveFile(join(dir, word + ".wav"));
    const start = a.findIndex(x => Math.abs(x) > .014);
    const end = a.findLastIndex(x => Math.abs(x) > .014);
    return Array.from(a.slice(Math.max(0, start - 650), end + 720));
  }));
  return { samples, sampleRate: 16000 };
}

export async function checkOperations({ pet, execute, setSample, ended, decodeMs }) {
  const fonts = process.argv.includes("--fonts");
  const name = fonts ? "Font Book" : "Calculator";
  const launcher = fonts ? "font.swift" : "../screen-assistant-p1/calculator.swift";
  const running = () => spawnSync("pgrep", ["-x", name]);
  if (running().status !== 1) throw new Error("Please close " + name + " before running this test");
  const pid = Number(execFileSync("swift", [join(import.meta.dirname, launcher)], { timeout: 10000 }).toString().trim());
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  const owned = () => running().stdout.toString().trim() === String(pid);
  const state = () => execute("window.__JUGGLEWORK_PET__.getState().then(s=>s.guide)");
  const click = selector => execute("document.querySelector(" + JSON.stringify(selector) + ").click()");
  const phase = expected => waitFor(async () => (await state()).phase === expected, expected);
  const box = selector => execute("document.querySelector(" + JSON.stringify(selector) + ").getBoundingClientRect().toJSON()");
  async function screenshot(file) {
    await sleep(240);
    const a = await box(".pet-guide"), b = await box(".pet-tools");
    const rect = { x: Math.floor(Math.min(a.x,b.x)-16), y: Math.floor(a.y-16),
      width: Math.ceil(Math.max(a.right,b.right)-Math.min(a.x,b.x)+32), height: Math.ceil(b.bottom-a.y+34) };
    writeFileSync(join(dir, file + ".png"), (await pet.webContents.capturePage(rect)).toPNG());
  }
  async function press(selector) {
    await sleep(280);
    const b = await box(selector);
    const pos = { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2), button: "left", clickCount: 1 };
    pet.webContents.sendInputEvent({ type: "mouseDown", ...pos });
    return () => pet.webContents.sendInputEvent({ type: "mouseUp", ...pos });
  }
  async function speak(key) {
    setSample(key);
    const up = await press(".guide-talk");
    await waitFor(ended, "existing speech through AudioWorklet");
    const start = Date.now();
    up();
    await waitFor(async () => ["confirming","idle"].includes((await state()).phase), "transcription");
    const { heard, message, confirmation } = await state();
    return { heard, message, pending: confirmation?.label, decodeMs: decodeMs(), releaseMs: Date.now() - start };
  }
  const report = { steps: [] };
  async function confirm(label) {
    assert.ok(owned());
    const before = await state();
    assert.equal(before.confirmation?.label, label);
    const up = await press(".guide-approve");
    const start = Date.now();
    up();
    await waitFor(async () => {
      const now = await state();
      return now.confirmation?.id !== before.confirmation.id && ["idle","confirming"].includes(now.phase);
    }, "verified receipt");
    const result = await state();
    report.steps.push({ label, message: result.message, ms: Date.now() - start });
    console.log(report.steps.at(-1));
  }
  try {
    await sleep(2400);
    assert.ok(owned());
    await click(".pet-bubble");
    await waitFor(() => execute('!document.querySelector(".pet-tools").inert'), "toolbar");
    await click(".guide-toggle");
    await waitFor(async () => (await state()).windows.length, "window list");
    const list = await state();
    const matches = list.windows.filter(w => (fonts ? /字体册|Font Book/ : /计算器|Calculator/).test(w.name));
    assert.equal(matches.length, 1);
    assert.equal(list.operations, true, "Requires device control permission and stop monitor");
    await execute('document.querySelectorAll(".guide-list button")[' + list.windows.indexOf(matches[0]) + '].click()');
    await waitFor(async () => (await state()).target, "bound");
    assert.equal((await state()).operationApp, fonts ? "fonts" : "calculator");
    report.app = matches[0].name;
    report.hotkey = list.hotkey;
    if (!fonts) {
      await click(".guide-row button:nth-child(2)");
      report.preview = await speak("input");
      assert.match(report.preview.message, /未点击/);
      assert.ok(!report.preview.pending);
    }
    await click(".guide-operate");
    await waitFor(async () => (await state()).mode === "operate", "operation mode");
    if (fonts) {
      for (const [text, label] of [["向下滚动","向下滚动 10%"],["向上滚动","向上滚动 10%"],["在搜索框输入Arial","填写「Arial」"]]) {
        await execute("window.__JUGGLEWORK_PET__.guide(" + JSON.stringify({ type: "ask", text }) + ")");
        await confirm(label);
        assert.match((await state()).message, /已核对/);
        await sleep(400);
      }
    } else {
      report.cancel = await speak("input");
      assert.equal(report.cancel.pending, "点击 7");
      const mcp = spawnSync(resolveComputerUseExecutable(), ["mcp"], {
        input: JSON.stringify({ id: 1, method: "tools/call", params: { name: "wait", arguments: { milliseconds: 1 } } }) + "\n",
        env: { ...process.env, JUGGLEWORK_COMPUTER_USE_CURSOR_OVERLAY: "0" }, timeout: 3000,
      });
      report.exclusive = mcp.stdout.toString().includes("computer_use_busy");
      assert.ok(report.exclusive);
      await click('[aria-label="停止指引"]');
      await phase("idle");
      assert.equal((await state()).message, "已停止");
      report.voice = await speak("arithmetic");
      console.log(report.voice);
      assert.equal(report.voice.heard, "七加八等于");
      await screenshot("confirm");
      for (const key of ["7", "+", "8", "="]) await confirm("点击 " + key);
      assert.equal((await state()).message, "计算器显示 15");
      await screenshot("result");
      report.negative = await speak("negative");
      assert.ok(!report.negative.pending);
      assert.match(report.negative.message, /允许范围/);
      if (process.argv.includes("--limits")) {
        const stage = async () => {
          await execute('window.__JUGGLEWORK_PET__.guide({type:"ask",text:"输入七"})');
          const ticket = (await state()).confirmation;
          assert.equal(ticket.label, "点击 7");
          return ticket.id;
        };
        const replay = id => execute("window.__JUGGLEWORK_PET__.guide(" + JSON.stringify({ type: "confirm", id }) + ")");
        const expired = await stage();
        await sleep(15400);
        await replay(expired);
        report.expired = (await state()).message;
        assert.match(report.expired, /过期/);
        const lost = await stage();
        // The real pet deliberately cannot take focus. Use a separate test-only window.
        const foreground = new BrowserWindow({ width: 320, height: 140, title: "P2 · 焦点切换测试" });
        try {
          app.focus({ steal: true });
          foreground.show();
          foreground.focus();
          await waitFor(() => foreground.isFocused(), "foreground test window");
          await sleep(350);
          await replay(lost);
          report.focusLoss = (await state()).message;
        } finally { foreground.destroy(); }
        assert.match(report.focusLoss, /前台|已停止|重新选择/);
      }
    }
    console.log(report);
    writeFileSync(join(dir, fonts ? "fonts.json" : "report.json"), JSON.stringify(report, null, 2) + "\n");
  } catch (error) {
    const last = await state();
    console.error(last.phase, last.message);
    throw error;
  } finally {
    if (owned()) process.kill(pid, "SIGTERM");
  }
}
