// External Electron integration test. Only --calculator creates a fresh system
// Calculator instance. Never choose a pre-existing user window.
import { execFileSync } from "node:child_process";
import { app, ipcMain, BrowserWindow, session } from "electron";
import { join, resolve } from "node:path";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { speechSample } from "../screen-assistant-p2/verify.mjs";
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
const profile = mkdtempSync(join(tmpdir(), "p5-verify-"));
app.setPath("userData", profile);
app.dock.hide();
app.on("quit", () => rmSync(profile, { recursive: true, force: true }));
async function run() {
  await app.whenReady();
  const res = resolve(process.argv[2], "Contents/Resources");
  const dir = join(res, "app.asar/electron");
  const p8 = process.argv[2].endsWith("JuggleWork P8.app");
  const crossApp = p8 || process.argv[2].endsWith("JuggleWork P7.app");
  const automaticCalculator = crossApp || process.argv[2].endsWith("JuggleWork P6.app");
  const artifact = resolve(import.meta.dirname, "../../../../tmp", p8 ? "screen-assistant-p8" : crossApp ? "screen-assistant-p7" : automaticCalculator ? "screen-assistant-p6" : "screen-assistant-p5", "evidence");
  mkdirSync(artifact, { recursive: true });
  const { createScreenGuide } = await import(join(dir, "screen-assistant/controller.mjs"));
  const { createVisionSession } = await import(join(dir, "screen-assistant/vision.mjs"));
  session.defaultSession.setPermissionRequestHandler((_, __, cb) => cb(false));
  const win = new BrowserWindow({
    show: false,
    width: 400,
    height: 950,
    frame: false,
    transparent: true,
    webPreferences: { preload: join(dir, "pet-preload.mjs"), sandbox: false, backgroundThrottling: false },
  });
  const state = () => ({
    ready: false,
    locale: "zh",
    theme: "light",
    visible: true,
    voicePhase: "idle",
    tasks: [],
    guide: guide.state(),
  });
  const { localDecoder } = await import(join(dir, "screen-assistant/local-asr.mjs"));
  const decode = localDecoder(join(res, "speech-zh"));
  const assets = join(res, "app-dist/assets");
  const url = pathToFileURL(
    join(
      assets,
      readdirSync(assets).find((f) => f.startsWith("trial-voice-") && f.endsWith(".js")),
    ),
  ).href;
  const mic = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: join(dir, "preload.mjs"),
      sandbox: false,
      backgroundThrottling: false,
      additionalArguments: ["--jugglework-screen-trial"],
    },
  });
  session.defaultSession.webRequest.onBeforeRequest({ urls: ["https://*/*", "http://*/*"] }, (_, cb) =>
    cb({ cancel: true }),
  );
  const reports = [], verified = [], batches = [];
  let confirmed = false;
  const calculator = process.argv.includes("--calculator");
  const { launchProbe } = await import(join(dir, "screen-assistant/probe.mjs"));
  let probe, pid;
  const guide = createScreenGuide({
    launch(...args) { return (probe = launchProbe(...args)); },
    binary: () => join(res, "helpers/JuggleWork Computer Use.app/Contents/MacOS/ComputerUse"),
    dialogue: true,
    automaticCalculator, crossApp,
    vision: createVisionSession(join(res, "vision")),
    voice: (request) => mic.webContents.send("jugglework:pet:guide-voice", request),
    publish() {
      if (!win.isDestroyed()) win.webContents.send("jugglework:pet:state-changed", state());
    },
    trial: {
      configured: async () => false,
      report(patch) {
        if (calculator && (patch.focusStatus || patch.phase || patch.verifiedKeys)) {
          console.log("calculator", patch.phase, patch.focusStatus, patch.verifiedKeys, patch.revision);
        }
        if (patch.visualCheck) reports.push(patch);
        if (patch.phase === "confirming") confirmed = true;
        if (patch.verifiedKeys) verified.push(patch.verifiedKeys);
        if (patch.batch) batches.push(patch);
      },
    },
  });
  ipcMain.handle("jugglework:pet:state", () => state());
  ipcMain.handle("jugglework:pet:guide", (_, action) => guide.command(action));
  ipcMain.handle("jugglework:pet:viewport", () => ({
    width: 400,
    height: 950,
    screenX: 0,
    character: { x: 225, y: 675 },
    workArea: { x: 0, y: 0, width: 400, height: 950 },
  }));
  const execute = (code) => win.webContents.executeJavaScript(code);
  const click = async (text) =>
    execute(
      "Array.from(document.querySelectorAll('.pet-guide button')).find(b=>b.innerText.includes(" +
        JSON.stringify(text) +
        ")).click()",
    );
  async function until(test) {
    const end = Date.now() + 60000;
    while (Date.now() < end) {
      if (await test()) return;
      await wait(80);
    }
    throw Error(guide.state()?.message || "timeout");
  }
  const record = { voice: [], visualChecks: reports };
  const fault = calculator && process.argv.includes("--fault");
  let dropPartial = fault, dropStream = fault;
  ipcMain.on("jugglework:desktop-bootstrap-sync", (e) => {
    e.returnValue = null;
  });
  ipcMain.handle("jugglework:system:askMicrophoneAccess", () => ({ platform: "test", granted: true }));
  ipcMain.handle("jugglework:guide:decode", (_, id, pcm) => {
    assert.ok(guide.canDecode(id, "local"));
    if (dropPartial && guide.state().phase === "listening") {
      dropPartial = false;
      throw Error("test_partial_failure");
    }
    return decode(pcm);
  });
  const events = [];
  ipcMain.on("jugglework:pet:guide-result", (_, reply) => {
    events.push(reply.kind);
    void guide.voiceResult(reply);
    if (dropStream && reply.kind === "recording") {
      dropStream = false;
      void guide.voiceResult({ kind: "error", id: reply.id });
      return;
    }
    if (reply.kind === "recording") void mic.webContents.executeJavaScript("window.playNext()");
    if (reply.kind === "final") record.voice.push(reply.text);
  });
  const send = (type, args) => guide.command({ type, ...args });
  const ask = async (text) => {
    const start = performance.now();
    await send("ask", { text });
    const answer = { message: guide.state().message, ms: Math.round(performance.now() - start) };
    console.log(answer);
    return answer;
  };
  async function screenshot(name) {
    await wait(200);
    const b = await execute("document.querySelector('.pet-guide').getBoundingClientRect().toJSON()");
    const img = await win.webContents.capturePage({
      x: 0,
      y: Math.max(0, Math.floor(b.y) - 10),
      width: 400,
      height: Math.ceil(b.height) + 190,
    });
    writeFileSync(join(artifact, name + ".png"), img.toPNG());
  }

  try {
    if (calculator) {
      const prior = new Set(execFileSync("ps", ["-axo", "pid="], { encoding: "utf8" }).trim().split(/\s+/).map(Number));
      const created = Number(execFileSync("swift", [join(import.meta.dirname, "../screen-assistant-p1/calculator.swift")], { timeout: 15000 }));
      assert.ok(Number.isSafeInteger(created) && created > 1 && !prior.has(created));
      pid = created;
      await wait(1800);
    }
    guide.configure({ voiceEnabled: true, operations: true });
    await win.loadFile(join(res, "app-dist/pet.html"));
    await guide.command({ type: "open" });
    if (calculator) {
      const state = guide.state;
      assert.ok(state().operations, "Device control permission missing on the development Electron runner");
      const matches = [];
      for (const w of state().windows.filter((w) => /计算器|Calculator/.test(w.name))) {
        try {
          const { token } = await probe.bind(pid, w.number);
          const observed = await probe.observe(token);
          if (observed.pid === pid && observed.windowId === w.number) matches.push(w);
          await probe.release(token);
        } catch (error) {
          if (error.message !== "target_missing") throw error;
        }
      }
      assert.equal(matches.length, 1);
      await send("select", { id: matches[0].id });
      assert.equal(state().operationApp, "calculator");
      record.visual = Boolean(state().screenAllowed);
      console.log("calculator visual permission", record.visual);
      if (record.visual) {
        await send("vision");
        await until(() => state().vision?.revision || !state().vision);
        assert.ok(state().vision?.revision, state().message);
      }
      await send("mode", { mode: "operate" });
      await mic.loadFile(join(import.meta.dirname, "replay.html"));
      const fixture = [Array.from(speechSample("arithmetic").samples)];
      await mic.webContents.executeJavaScript("window.replay(" + JSON.stringify(url) + "," + JSON.stringify(fixture) + ")");
      await until(() => execute("!!document.querySelector('.guide-auto:enabled')"));
      await click("连续对话");
      await until(() => state().confirmation || events.includes("error") || (state().phase === "idle" && !state().continuous)
        || (automaticCalculator && batches.some(r => r.batch === "completed")));
      assert.deepEqual(record.voice, ["七加八等于"], state().message);
      record.confirmations = [];
      if (automaticCalculator) {
        assert.equal(confirmed, false);
        assert.deepEqual(verified, [1,2,3,4]);
        assert.equal(batches.filter(r => r.batch === "completed").length, 1);
        record.verified = verified;
        record.batches = batches;
        record.reply = state().message;
        assert.match(record.reply, /7\+8= 15/);
      } else for (const key of "7+8=") {
        assert.equal(state().confirmation?.label, "点击 " + key, state().message);
        await send("confirm", { id: state().confirmation.id });
        record.confirmations.push({ key, reply: state().message });
      }
      if (!automaticCalculator) assert.match(state().message, /计算器显示 15/);
      if (record.visual) assert.equal(reports.length, 4);
      await until(() => state().phase === "listening" || !state().continuous);
      assert.equal(state().phase, "listening", state().message);
      assert.equal(events.filter((e) => e === "recording").length, fault ? 3 : 2);
      assert.ok(!dropStream && !dropPartial);
      await send("continuous");
      await until(async () => (await mic.webContents.executeJavaScript("window.activeTracks()")) === 0);
      Object.assign(record, { events, tracksAfterStop: 0, approvals: automaticCalculator ? 0 : "test driver", input: "existing audio fixture" });
      record.injectedCaptureAndPartialFailures = fault;
      writeFileSync(join(artifact, fault ? "calculator-recovery.json" : "calculator-focus.json"), JSON.stringify(record, null, 2));
      console.log(record);
      return;
    }
    await until(() => execute("!!document.querySelector('.guide-try')"));
    await click("试试实时视觉");
    await until(() => guide.state()?.vision?.revision);
    await wait(1900);
    record.scene = guide.state().vision;
    record.initial = await ask("橙色卡片上写的是什么？");
    assert.match(record.initial.message, /视觉模型.*海风项目/);
    await screenshot("before");
    await send("mode", { mode: "operate" });
    await ask("交换项目");
    const id = guide.state().confirmation?.id;
    assert.ok(id);
    await send("confirm", { id: "incorrect" });
    assert.equal(guide.state().confirmation.id, id);
    const start = Date.now();
    await send("confirm", { id });
    record.swap = { ms: Date.now() - start, message: guide.state().message };
    console.log(record.swap);
    assert.match(record.swap.message, /已核对画面.*海风项目.*青山项目/);
    await until(() => guide.state().notice?.includes("青山项目"));
    record.notice = guide.state().notice;
    await screenshot("verified");
    await send("mode", { mode: "guide" });
    await wait(1550);
    record.past = await ask("刚才是什么");
    assert.match(record.past.message, /海风项目/);
    record.current = await ask("现在呢");
    assert.match(record.current.message, /视觉模型.*青山项目/);
    await screenshot("after");
    await send("forget");
    assert.ok(!guide.state().turns && !guide.state().notice);
    await send("vision");
    assert.equal(guide.state().vision, undefined);
    await mic.loadFile(join(import.meta.dirname, "replay.html"));
    const fixtures = ["arithmetic", "input"].map((name) => Array.from(speechSample(name).samples));
    await mic.webContents.executeJavaScript(
      "window.replay(" + JSON.stringify(url) + "," + JSON.stringify(fixtures) + ")",
    );
    await click("连续对话");
    await until(
      () => (record.voice.length === 2 && guide.state().phase === "listening") || events.includes("error"),
    );
    record.events = events;
    console.log(record.voice, events);
    await screenshot("listening");
    await send("continuous");
    await until(async () => (await mic.webContents.executeJavaScript("window.activeTracks()")) === 0);
    assert.equal(guide.state().continuous, false);
    assert.equal(events.filter((e) => e === "recording").length, 3);
    assert.equal(events.filter((e) => e === "endpoint").length, 2);
    assert.ok(!events.includes("error"));
    assert.deepEqual(record.voice, ["七加八等于", "输入七"]);
    record.tracksAfterStop = 0;
    writeFileSync(join(artifact, "integration.json"), JSON.stringify(record, null, 2));
  } finally {
    guide.close();
    if (pid) {
      const running = execFileSync("ps", ["-axo", "pid=,comm="], { encoding: "utf8" });
      if (running.split("\n").some((line) => line.trim().replace(/\s+/, " ") === pid + " /System/Applications/Calculator.app/Contents/MacOS/Calculator"))
        process.kill(pid, "SIGTERM");
    }
    win.destroy();
    mic.destroy();
  }
}
run().then(
  () => app.quit(),
  (e) => {
    console.error(e);
    app.exit(1);
  },
);
