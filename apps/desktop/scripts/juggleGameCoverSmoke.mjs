import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, webContents } from "electron";
import { createJuggleGameRuntime } from "../electron/juggleGameRuntime.mjs";

/**
 * Cover smoke: a cover is a crop of what a player actually sees, so it must be exact in ratio,
 * pinned to a revision, written outside the project — and refused outright when there is nothing
 * to photograph.
 */
async function run() {
  app.on("window-all-closed", () => {});
  const watchdog = setTimeout(() => { console.error("FAIL cover smoke timed out"); app.exit(1); }, 180_000);
  watchdog.unref();
  const dir = mkdtempSync(path.join(tmpdir(), "jw-jugglegame-cover-"));
  mkdirSync(path.join(dir, "profile", "Shared Dictionary", "cache"), { recursive: true });
  app.setPath("userData", path.join(dir, "profile"));
  await app.whenReady();
  const win = new BrowserWindow({ show: true });
  await win.loadURL("data:text/html,<title>JuggleGame cover</title>");
  const other = path.join(dir, "other");
  await mkdir(other);
  const runtime = createJuggleGameRuntime({
    getWindow: () => win,
    resolveWorkspace: async id => (id === "other" ? other : dir),
    moduleRoot: fileURLToPath(new URL("../resources/juggleGame/", import.meta.url)),
  });
  const lease = randomUUID();
  try {
    await runtime.open("local", lease);
    const { project } = await runtime.act(lease, { kind: "remix", title: "Cover tilt-temple", templateId: "tilt-temple" });
    runtime.layout(lease, { x: 0, y: 0, width: 800, height: 600 });

    // Invalid requests are refused before a renderer exists.
    const before = webContents.getAllWebContents().length;
    for (const request of [
      { orientation: "square" },
      { orientation: "landscape", width: 1000, height: 1000 },
      { orientation: "portrait", width: 1280, height: 720 },
      { orientation: "landscape", width: 900, height: 720 },
    ]) {
      await assert.rejects(() => runtime.cover(lease, request), error => error.code === "GAME_COVER_INVALID");
    }
    assert.equal(webContents.getAllWebContents().length, before, "a refused cover must not start a renderer");

    const landscape = await runtime.cover(lease, {});
    assert.equal(landscape.ok, true);
    assert.equal(landscape.orientation, "landscape");
    assert.deepEqual(landscape.size, { width: 1280, height: 720 });
    assert.ok(Math.abs(landscape.size.width / landscape.size.height - 16 / 9) < 0.001);
    assert.equal(landscape.revision, project.revision);
    assert.equal(landscape.recorded, true, "the cover is written by the service, not by the renderer");
    assert.ok(existsSync(landscape.file), "the cover file must exist: " + landscape.file);
    assert.ok(landscape.file.includes("covers") && !landscape.file.includes(path.join("games", project.id)));
    assert.ok(landscape.bytes > 1000, "a real scene does not encode into a hundred bytes");

    const portrait = await runtime.cover(lease, { orientation: "portrait" });
    assert.deepEqual(portrait.size, { width: 720, height: 1280 });
    assert.ok(Math.abs(portrait.size.width / portrait.size.height - 9 / 16) < 0.001);
    assert.notEqual(portrait.file, landscape.file, "each ratio is its own deliverable");

    // The game's revision is untouched: a cover is evidence, not content.
    const after = (await runtime.act(lease, { kind: "open", id: project.id })).project;
    assert.equal(after.revision, project.revision);
    assert.equal(after.checks.cover.width, 720, "the newest cover is the one on the card");
    assert.equal(after.checks.cover.stale, false);
    assert.equal(after.checks.playtest, undefined, "a cover must not be recorded as a playtest");
    assert.equal(after.checks.simulate, undefined, "a cover must not be recorded as rules evidence");

    // A page that renders nothing but a colour has no cover, and none is written.
    const { project: planar } = await runtime.act(lease, { kind: "remix", title: "Flat layout", templateId: "tilt-temple" });
    await runtime.act(lease, {
      kind: "write", id: planar.id, revision: planar.revision,
      files: [{ name: "index.html", content: "<!doctype html><meta charset=\"utf-8\"><style>html,body{margin:0;height:100%;background:#123456}</style><body data-state=\"ready\"></body>" }],
    });
    const blankRefusal = await runtime.cover(lease, {}).catch(error => error);
    assert.equal(blankRefusal.code, "GAME_COVER_BLANK");
    assert.match(blankRefusal.message, /纯色/);
    assert.equal(webContents.getAllWebContents().filter(contents => contents.getURL().includes("__jugglegame")).length, 0);
    const covers = path.join(dir, "JuggleGame", "covers");
    assert.ok(!existsSync(path.join(covers, planar.id)), "a refused cover must leave no file behind");

    // A page that never leaves loading is refused too: its cover would be a spinner.
    const { project: stuck } = await runtime.act(lease, { kind: "remix", title: "Stuck layout", templateId: "tilt-temple" });
    await runtime.act(lease, {
      kind: "write", id: stuck.id, revision: stuck.revision,
      files: [{ name: "index.html", content: "<!doctype html><meta charset=\"utf-8\"><style>html,body{margin:0;height:100%;background:#0a0}</style><body data-state=\"loading\"></body>" }],
    });
    const unready = await runtime.cover(lease, {}).catch(error => error);
    assert.equal(unready.code, "GAME_COVER_UNREADY");
    assert.match(unready.message, /加载/);

    console.log("PASS a cover is cropped, pinned and written outside the project");
    console.log("PASS a blank or still-loading page is refused and leaves no file");
  } finally {
    runtime.close();
    win.destroy();
  }
}

run().then(() => app.exit(0), error => { console.error("FAIL", error); app.exit(1); });
