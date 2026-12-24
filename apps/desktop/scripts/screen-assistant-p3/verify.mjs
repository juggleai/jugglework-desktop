// External smoke test, never shipped. Route the existing spoken word fixtures
// through the packaged renderer's worklet. Deny hardware access and network.
import { app, BrowserWindow, ipcMain, session } from "electron";
import { readdirSync, mkdtempSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { speechSample } from "../screen-assistant-p2/verify.mjs";
import { localDecoder } from "../../electron/screen-assistant/local-asr.mjs";
import { parseOperation } from "../../electron/screen-assistant/operations.mjs";

const profile = mkdtempSync(join(tmpdir(), "p3-replay-"));
app.setPath("userData", profile);
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.dock.hide();
app.on("quit", () => rmSync(profile, { recursive: true, force: true }));
async function run() {
  await app.whenReady();
  const resources = resolve(process.argv[2], "Contents/Resources");
  const assets = join(resources, "app-dist/assets");
  const voice = readdirSync(assets).find((file) => /^trial-voice-.*\.js$/.test(file));
  const moduleURL = pathToFileURL(join(assets, voice)).href;
  const decode = localDecoder(join(resources, "speech-zh"));
  session.defaultSession.setPermissionRequestHandler((_, __, cb) => cb(false));
  session.defaultSession.webRequest.onBeforeRequest({ urls: ["https://*/*", "http://*/*"] }, (_, cb) =>
    cb({ cancel: true }),
  );
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: false,
      backgroundThrottling: false,
      preload: join(resources, "app.asar/electron/preload.mjs"),
      additionalArguments: ["--jugglework-screen-trial"],
    },
  });
  ipcMain.on("jugglework:desktop-bootstrap-sync", (e) => {
    e.returnValue = null;
  });
  ipcMain.handle("jugglework:system:askMicrophoneAccess", () => ({ platform: "fixture", granted: true }));
  ipcMain.handle("jugglework:guide:decode", (_, id, pcm) => {
    assert.equal(id, "replay");
    return decode(pcm);
  });
  const send = (kind) =>
    win.webContents.send("jugglework:pet:guide-voice", { id: "replay", kind, engine: "local" });
  let partials = 0;
  const result = new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(new Error("timeout")), 12000);
    ipcMain.on("jugglework:guide:ready", () => send("start"));
    ipcMain.on("jugglework:pet:guide-result", (_, value) => {
      if (value.kind === "partial" && value.text) partials++;
      if (value.kind === "recording")
        void win.webContents.executeJavaScript("window.playFixture()").then(() => send("release"), fail);
      if (value.kind === "error") fail(new Error("capture failed"));
      if (value.kind === "final") {
        clearTimeout(timer);
        ok(value.text);
      }
    });
  });
  await win.loadFile(join(import.meta.dirname, "replay.html"));
  const { samples } = speechSample("arithmetic");
  await win.webContents.executeJavaScript(
    "window.replay(" + JSON.stringify(moduleURL) + "," + JSON.stringify([...samples]) + ")",
  );
  const transcript = await result;
  send("cancel");
  const steps = parseOperation("calculator", transcript)?.steps.join("");
  console.log(JSON.stringify({ fixture: "Yue Tan / audio-cmn", partials, transcript, steps }));
  assert.ok(partials > 0);
  assert.equal(steps, "7+8=");
  if (process.argv.includes("--calculator")) {
    const { verifyCalculator } = await import("./calculator.mjs");
    await verifyCalculator(resources, transcript);
  }
  win.destroy();
}
run().then(
  () => app.quit(),
  (e) => {
    console.error(e);
    app.exit(1);
  },
);
