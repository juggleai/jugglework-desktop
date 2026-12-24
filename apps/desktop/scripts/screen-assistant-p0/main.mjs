import { app, BrowserWindow, ipcMain, screen, session, powerMonitor, systemPreferences } from "electron";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { launchProbe } from "../../electron/screen-assistant/probe.mjs";
import { commandFor } from "../../electron/screen-assistant/commands.mjs";
import { modelLoadMs, transcribe, testWave } from "./asr.mjs";
import { runChecks } from "./verify.mjs";

const here = import.meta.dirname;
const root = resolve(here, "../../../..");
const binary = join(root, "packages/handsfree/native/HandsFree/.build/debug/HandsFreeComputerUse");
const test = process.argv.includes("--verify");
const profile = mkdtempSync(join(tmpdir(), "jugglework-p0-"));
app.setPath("userData", profile);
// Test mode never calls getUserMedia. Feed the existing speech sample directly into the worklet.
const sample = test ? testWave("0.wav").samples : undefined;
const boot = performance.now();
let panel, target, probe, token, run, id = 0, shuttingDown = false;
const emit = payload => { if (panel && !panel.isDestroyed()) panel.webContents.send("p0:event", payload); };
let status = {};
function state(phase, text = "", metrics = "") {
  status = { kind: "state", phase, text, metrics };
  emit(status);
}
function stop(reason = "已停止") {
  if (run) clearTimeout(run.timeout);
  run = null;
  emit({ kind: "abort" });
  state(reason);
}
const windowId = win => Number(/^window:(\d+):/.exec(win.getMediaSourceId())?.[1]);
const inspect = win => win.webContents.executeJavaScript("window.snapshot()");
async function bind() {
  const binding = await probe.bind(process.pid, windowId(target));
  token = binding.token;
  return binding;
}
async function finish(active, text, decodeMs) {
  if (run !== active || active.phase === "applying") return;
  active.phase = "applying";
  const started = performance.now();
  const command = commandFor(text);
  if (command === "stop") return stop();
  const observed = await probe.observe(active.token);
  if (active !== run) return;
  if (target.isDestroyed() || observed.windowId !== windowId(target) || observed.pid !== process.pid) {
    return stop("窗口已变化");
  }
  const before = await inspect(target);
  if (active !== run) return;
  if (command !== "ignore") {
    // P0 actions are only a fixture demonstration. Never pass raw text to JS or OS input.
    await target.webContents.executeJavaScript("window.applyDemo(" + JSON.stringify(command) + ")");
  }
  if (active !== run) return;
  const after = await inspect(target);
  if (active !== run) return;
  const changed = command === "point" ? after.highlighted :
    command === "down" ? after.y > before.y : after.y < before.y;
  const end = performance.now();
  active.metrics = {
    ...active.metrics, decodeMs, resultMs: Math.round(end - started),
    ...(active.released ? { releaseMs: Math.round(end - active.released) } : {}),
  };
  clearTimeout(active.timeout);
  run = null;
  const timing = active.released
    ? "准备 " + active.metrics.readyMs + " ms · 识别 " + decodeMs + " ms · 松开至结果 " + active.metrics.releaseMs + " ms"
    : "文字至结果 " + active.metrics.resultMs + " ms";
  state(command === "ignore" ? "未匹配，不操作" : changed ? "已验证" : "未发生变化", text, timing);
}
function handle(kind, requestId, data, source = "panel") {
  if (shuttingDown) return;
  if (kind === "stop" || (kind === "text" && typeof data === "string" && commandFor(data) === "stop")) return stop();
  if (kind === "down" || kind === "text") {
    if (run || !token || target.isMinimized() || !target.isVisible() || (kind === "text" && (typeof data !== "string" || data.length > 80))) return;
    const active = run = { id: ++id, phase: "preparing", started: performance.now(), token, source, metrics: {} };
    active.timeout = setTimeout(() => stop("已超时，录音已丢弃"), 20000);
    if (kind === "text") {
      void finish(active, data).catch(() => { if (active === run) stop("窗口不可用，请重启测试"); });
    } else {
      state("准备麦克风…", "看到“请说话”后再开口");
      emit({ kind: "begin", id: active.id, sample });
    }
    return active;
  }
  const active = run;
  if (!active) return;
  if (kind === "up") {
    if (active.source !== source) return;
    if (active.phase === "preparing") return stop("松开过早，已取消");
    if (active.phase !== "recording") return;
    active.phase = "flushing";
    active.released = performance.now();
    state("识别中…");
    emit({ kind: "flush", id: active.id });
    return;
  }
  if (active.id !== requestId) return;
  if (kind === "error") return stop(data === "NotAllowedError" ? "麦克风未授权，可改用文字" : "录音失败 " + data);
  if (kind === "recording" && active.phase === "preparing") {
    active.phase = "recording";
    active.metrics.readyMs = Math.round(performance.now() - active.started);
    state("请说话", "松开后识别");
  }
  if (kind === "pcm" && active.phase === "flushing") {
    active.phase = "decoding";
    if (!(data instanceof Float32Array) || data.length < 3200) return stop("录音过短");
    void transcribe(data).then(({ text, decodeMs }) => finish(active, text, decodeMs))
      .catch(() => { if (run === active) stop("识别失败或窗口已变化"); });
  }
}
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  stop();
  probe?.close();
  app.exit(code);
}
app.once("quit", () => { probe?.close(); rmSync(profile, { recursive: true, force: true }); });
app.on("before-quit", () => { shuttingDown = true; stop(); probe?.close(); });
function makeWindow(options) {
  const win = new BrowserWindow({ show: false, resizable: false, ...options });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", e => e.preventDefault());
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.key === "Escape") { event.preventDefault(); stop(); }
  });
  return win;
}
async function main() {
  await app.whenReady();
  const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
  const h = Math.min(height - 20, 610), left = x + Math.max(0, Math.floor((width - 930) / 2));
  const top = y + Math.floor((height - h) / 2);
  panel = makeWindow({ x: left, y: top, width: 420, height: h, webPreferences: {
    preload: join(here, "preload.cjs"), contextIsolation: true, sandbox: true, backgroundThrottling: false,
  } });
  session.defaultSession.setPermissionRequestHandler((contents, permission, cb, details) => {
    cb(!test && contents === panel.webContents && permission === "media" && details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio");
  });
  ipcMain.on("p0:action", (e, msg) => {
    if (e.sender === panel.webContents && e.senderFrame === panel.webContents.mainFrame) handle(msg.kind, msg.id, msg.data);
  });
  const fixture = async (label, offset) => {
    const win = makeWindow({ x: left + 436 + offset, y: top + offset, width: Math.min(494, width - 446), height: h });
    await win.loadFile(join(here, "fixture.html"), { hash: label });
    win.showInactive();
    return win;
  };
  await panel.loadFile(join(here, "panel.html"));
  panel.showInactive();
  if (!process.argv.includes("--background")) panel.show();

  panel.on("closed", () => shutdown());
  panel.webContents.on("render-process-gone", () => shutdown(1));
  target = await fixture("A", 0);
  target.on("closed", () => shutdown());
  const onKey = key => {
    if (test || !token) return;
    // Never start capture outside the visible test app.
    if (key === "down" && (!BrowserWindow.getFocusedWindow() || !panel.isVisible() || panel.isMinimized())) return;
    handle(key, null, null, "keyboard");
  };
  probe = launchProbe(binary, onKey, () => { token = null; stop("原生探针已断开"); });
  const ready = await probe.ready;
  await new Promise(resolve => setTimeout(resolve, 400));
  const binding = await bind();
  const observed = await probe.observe(binding.token);
  const info = {
    ...ready, axStatus: observed.ax, modelLoadMs, panelMs: Math.round(performance.now() - boot),
    mic: systemPreferences.getMediaAccessStatus("microphone"),
  };
  emit({ kind: "info", hotkey: !ready.hotkey, text: [
    ready.hotkey ? "快捷键冲突，使用按钮" : "⌃ ⌥ J 已注册",
    "窗口 " + binding.windowId,
    ready.permissions.accessibility ? "AX " + observed.ax : "AX 未授权",
    "示例操作使用页面内接口",
  ].join(" · ") });
  state("就绪", "按住说话或试试下面的口令");
  if (test) {
    await runChecks({ root, binary, info, probe, fixture, panel, target, windowId, inspect, bind, handle, status: () => status, active: () => run });
    shutdown();
  } else {
    console.log("P0", info);
    app.on("browser-window-blur", () => {
      setImmediate(() => { if (run && !BrowserWindow.getFocusedWindow()) stop("已切换应用，本次取消"); });
    });
    let rebindTimer;
    target.on("move", () => {
      token = null;
      stop("窗口已移动，正在重新绑定");
      clearTimeout(rebindTimer);
      rebindTimer = setTimeout(async () => {
        try {
          await bind();
          state("已重新绑定窗口 A");
        } catch { stop("窗口不可用，请重启测试"); }
      }, 250);
    });
    powerMonitor.on("suspend", () => stop());
    powerMonitor.on("lock-screen", () => stop());
    panel.on("minimize", () => { if (run) stop(); });
    target.on("minimize", () => { if (run) stop(); });
    panel.on("hide", () => { if (run) stop(); });
  }
}
main().catch(e => { console.error(e); shutdown(1); });
