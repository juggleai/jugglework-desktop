import { app, BrowserWindow, ipcMain, Menu, screen, session, powerMonitor } from "electron";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { resolveComputerUseExecutable } from "../../electron/computer-use.mjs";
import { createDesktopPet } from "../../electron/pet-window.mjs";
import { readWaveFile, transcribe, testWave } from "../screen-assistant-p0/asr.mjs";
import { checkGuide, waitFor } from "./verify.mjs";

const here = import.meta.dirname;
const root = resolve(here, "../../../..");
const tmp = join(root, "tmp/screen-assistant-p1");
const operations = process.argv.includes("--p2");
const test = process.argv.includes("--verify");
const profile = mkdtempSync(join(tmpdir(), "jugglework-p1-"));
app.setPath("userData", profile);
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
let desktop, pet, host, ended, sample, decodeMs;
function watch(win) {
  win.webContents.on("preload-error", (_, _path, error) => console.error(error));
  win.webContents.on("console-message", details => {
    if (details.level === "error") console.error(details.message.slice(0, 300));
  });
}
app.on("before-quit", () => desktop?.dispose());
app.on("quit", () => rmSync(profile, { recursive: true, force: true }));
async function start() {
  await app.whenReady();
  ipcMain.on("jugglework:desktop-bootstrap-sync", event => { event.returnValue = null; });
  host = new BrowserWindow({ show: false, webPreferences: { preload: join(here, "preload.mjs"), sandbox: false, backgroundThrottling: false } });
  watch(host);
  session.defaultSession.setPermissionRequestHandler((contents, permission, cb, details) => {
    cb(!test && contents === host.webContents && permission === "media" && details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio");
  });
  ipcMain.handle("p1:sample", async e => {
    if (e.sender !== host.webContents) throw new Error("invalid_host");
    if (!test) return null;
    if (operations) {
      const { speechSample } = await import("../screen-assistant-p2/verify.mjs");
      return speechSample(sample);
    }
    return sample === "zh" ? testWave("0.wav") : readWaveFile(join(tmp, "1_jackson_0.wav"));
  });
  ipcMain.handle("p1:decode", async (e, pcm) => {
    if (e.sender !== host.webContents) throw new Error("invalid_host");
    const result = await transcribe(pcm);
    decodeMs = result.decodeMs;
    return result;
  });
  ipcMain.on("p1:ended", e => { if (test && e.sender === host.webContents) ended = true; });
  desktop = createDesktopPet({
    BrowserWindow, screen, ipcMain, Menu, getMainWindow: () => host,
    preferencesPath: join(profile, "pet.json"), preloadPath: join(here, "../../electron/pet-preload.mjs"),
    screenAssistant: { powerMonitor, binary: resolveComputerUseExecutable },
    loadPage: async win => {
      pet = win;
      watch(win);
      win.on("closed", () => { if (!test) setImmediate(() => app.quit()); });
      await win.loadFile(join(tmp, "web/pet.html"));
    },
  });
  await desktop.setVisible(true);
  await host.loadFile(join(here, "host.html"), { query: { mode: operations ? "operate" : "guide" } });
  const execute = js => pet.webContents.executeJavaScript(js);
  await waitFor(() => execute('!!document.querySelector(".guide-toggle")'), "pet toolbar");
  if (test) {
    const check = operations ? (await import("../screen-assistant-p2/verify.mjs")).checkOperations : checkGuide;
    await check({ pet, tmp, execute, setSample: name => { sample = name; ended = false; }, ended: () => ended, decodeMs: () => decodeMs });
    app.quit();
  } else {
    await execute('document.querySelector(".pet-bubble").click()');
    await waitFor(() => execute('!document.querySelector(".pet-tools").inert'), "tools");
    await execute('document.querySelector(".guide-toggle").click()');
    console.log("桌宠屏幕指引已就绪。右键桌宠并隐藏即可退出。");
  }
}
start().catch(error => { console.error(error); desktop?.dispose(); app.exit(1); });
