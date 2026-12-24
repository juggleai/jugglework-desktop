// External Electron integration test. Load only the signed app's modules, assets,
// local inference binary and helper. Never choose or capture an external window.
import { app, ipcMain, BrowserWindow, session } from "electron";
import { join, resolve } from "node:path";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
const profile = mkdtempSync(join(tmpdir(), "p4-verify-"));
app.setPath("userData", profile);
app.dock.hide();
app.on("quit", () => rmSync(profile, { recursive: true, force: true }));
async function run() {
  await app.whenReady();
  const res = resolve(process.argv[2], "Contents/Resources");
  const dir = join(res, "app.asar/electron");
  const artifact = resolve(import.meta.dirname, "../../../../tmp/screen-assistant-p4/evidence");
  mkdirSync(artifact, { recursive: true });
  const { createScreenGuide } = await import(join(dir, "screen-assistant/controller.mjs"));
  const { readVision } = await import(join(dir, "screen-assistant/vision.mjs"));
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
  const guide = createScreenGuide({
    binary: () => join(res, "helpers/JuggleWork Computer Use.app/Contents/MacOS/ComputerUse"),
    vision: (goal, frame, signal) => readVision(join(res, "vision"), goal, frame, signal),
    voice() {
      throw Error("Unexpected microphone request");
    },
    publish() {
      if (!win.isDestroyed()) win.webContents.send("jugglework:pet:state-changed", state());
    },
    trial: { configured: async () => false, report() {} },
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
  const record = {};
  try {
    guide.configure({ voiceEnabled: true, operations: true });
    await win.loadFile(join(res, "app-dist/pet.html"));
    await guide.command({ type: "open" });
    await until(() => execute("!!document.querySelector('.guide-try')"));
    await click("试试实时视觉");
    await until(() => guide.state()?.vision?.revision);
    await wait(1900);
    record.scene = guide.state().vision;
    for (const [name, title, expected] of [
      ["answer", "读橙色卡片", "海风项目"],
      ["point", "定位蓝色项目", "已标记「青山项目」"],
    ]) {
      const start = Date.now();
      await click(title);
      await until(() => guide.state().phase === "idle" && Boolean(guide.state().message));
      await wait(220);
      record[name] = { message: guide.state().message, ms: Date.now() - start };
      console.log(record[name]);
      const b = await execute("document.querySelector('.pet-guide').getBoundingClientRect().toJSON()");
      const img = await win.webContents.capturePage({
        x: 0,
        y: Math.floor(b.y) - 10,
        width: 400,
        height: Math.ceil(b.height) + 190,
      });
      writeFileSync(join(artifact, name + ".png"), img.toPNG());
      assert.ok(record[name].message.includes(expected), record[name].message);
    }
    await click("关闭视觉");
    await until(() => !guide.state().vision);
    record.stopped = true;
    writeFileSync(join(artifact, "package.json.log"), JSON.stringify(record, null, 2));
  } finally {
    guide.close();
    win.destroy();
  }
}
run().then(
  () => app.quit(),
  (e) => {
    console.error(e);
    app.exit(1);
  },
);
