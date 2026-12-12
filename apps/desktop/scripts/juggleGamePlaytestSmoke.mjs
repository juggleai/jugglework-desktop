import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, webContents } from "electron";
import { createJuggleGameRuntime } from "../electron/juggleGameRuntime.mjs";

/**
 * Playtest runner smoke: proves the hidden runner shares the preview's sandbox (virtual origin,
 * isolated session, no bridge, no external network) while staying independent of it, and that
 * agent-authored scripts are validated before any renderer starts.
 */
async function run() {
  app.on("window-all-closed", () => {});
  const watchdog = setTimeout(() => { console.error("FAIL playtest smoke timed out"); app.exit(1); }, 180_000);
  watchdog.unref();
  const dir = mkdtempSync(path.join(tmpdir(), "jw-jugglegame-playtest-"));
  mkdirSync(path.join(dir, "profile", "Shared Dictionary", "cache"), { recursive: true });
  app.setPath("userData", path.join(dir, "profile"));
  await app.whenReady();
  const win = new BrowserWindow({ show: true });
  await win.loadURL("data:text/html,<title>JuggleGame playtest</title>");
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
    const { project } = await runtime.act(lease, { kind: "remix", title: "Playtest tilt-temple", templateId: "tilt-temple" });
    runtime.layout(lease, { x: 0, y: 0, width: 800, height: 600 });

    // Invalid scripts are rejected before a runner exists.
    await assert.rejects(
      () => runtime.playtest(lease, { actions: [{ type: "explode" }] }),
      error => error.code === "GAME_PLAYTEST_INVALID",
    );
    await assert.rejects(
      () => runtime.playtest(lease, { actions: Array.from({ length: 41 }, () => ({ type: "wait", ms: 0 })) }),
      error => error.code === "GAME_PLAYTEST_INVALID",
    );

    const before = new Set(webContents.getAllWebContents().map(contents => contents.id));
    const result = await runtime.playtest(lease, {
      actions: [
        { type: "wait", ms: 400 },
        { type: "screenshot", label: "start" },
        { type: "mouse", x: 400, y: 300 },
        { type: "key", key: "Space", durationMs: 40 },
        { type: "wait", ms: 200 },
      ],
    });
    assert.equal(result.ok, true);
    assert.equal(result.actions.length, 5);
    assert.equal(result.screenshots.length, 1);
    assert.equal(result.screenshots[0].label, "start");
    assert.ok(result.screenshots[0].size.width > 0, "a capture must have pixels");
    assert.ok(result.ms < 30_000, "a short script must not stall");

    // The runner is a renderer the preview did not own: same origin, its own contents.
    const url = project.id + ".jugglegame.invalid";
    const live = webContents.getAllWebContents();
    const runner = live.find(contents => contents.getURL().includes(url) && !before.has(contents.id));
    assert.ok(runner, "a playtest must create its own renderer");
    assert.equal(runner.getType(), "window", "the runner is a hidden window, not the preview view");
    assert.ok(live.length >= before.size, "no renderer disappears mid-run");

    const inspect = expression => runner.executeJavaScript(expression, true);
    // Same sandbox as the preview: no bridge, no node, no host identity.
    assert.equal(await inspect("typeof window.require"), "undefined");
    assert.equal(await inspect("typeof window.process"), "undefined");
    assert.equal(await inspect("typeof window.__JUGGLEWORK_ELECTRON__"), "undefined");
    assert.equal(await inspect("typeof window.jugglework"), "undefined");
    assert.equal(await inspect("document.cookie"), "");
    assert.ok((await inspect("location.origin")).endsWith(".jugglegame.invalid"));
    // CSP still forbids outbound connections, so a game cannot phone home during a playtest.
    assert.equal(await inspect("(async () => { try { await fetch('https://example.com/'); return 'reached'; } catch { return 'blocked'; } })()"), "blocked");
    // The runner must not be able to read workspace files by path.
    assert.equal(await inspect("(async () => { try { await fetch('file:///C:/Windows/win.ini'); return 'reached'; } catch { return 'blocked'; } })()"), "blocked");

    // Rejected while another script is running, so two playtests cannot interleave.
    const running = runtime.playtest(lease, { actions: [{ type: "wait", ms: 600 }] });
    await assert.rejects(
      () => runtime.playtest(lease, { actions: [{ type: "wait", ms: 10 }] }),
      error => error.code === "GAME_PLAYTEST_BUSY",
    );
    await running;

    // Each failure class must be reproducible, not just plausible.
    const swap = async (html, extra = []) => {
      const latest = (await runtime.act(lease, { kind: "open", id: project.id })).project;
      await runtime.act(lease, {
        kind: "write", id: latest.id, revision: latest.revision, replaceAll: true,
        files: [{ name: "index.html", content: html }, ...extra],
      });
    };

    await swap("<!doctype html><body data-state=\"ready\" style=\"margin:0;background:#123\"><canvas width=1280 height=720></canvas></body>");
    const blank = await runtime.playtest(lease, { actions: [{ type: "wait", ms: 120 }] });
    assert.equal(blank.ok, false);
    assert.deepEqual(blank.failures.map(issue => issue.code), ["GAME_BLANK_SCREEN"]);

    await swap("<!doctype html><body data-state=\"ready\" style=\"margin:0;background:#fff\"><img src=\"missing.png\"></body>");
    const missingAsset = await runtime.playtest(lease, { actions: [{ type: "wait", ms: 120 }] });
    assert.equal(missingAsset.ok, false);
    assert.ok(missingAsset.failures.some(issue => issue.code === "GAME_ASSET_LOAD_FAILED"), JSON.stringify(missingAsset.failures));

    await swap(`<!doctype html><body data-state="ready" style="margin:0;background:#fff">
      <div style="width:120px;height:120px;background:#e33"></div><div style="width:160px;height:40px;background:#36f"></div>
      <p>static</p><script>addEventListener("keydown", () => {});</script></body>`);
    const noResponse = await runtime.playtest(lease, { actions: [{ type: "key", key: "Space" }] });
    assert.equal(noResponse.ok, false);
    assert.ok(noResponse.failures.some(issue => issue.code === "GAME_NO_VISUAL_RESPONSE"), JSON.stringify(noResponse.failures));

    await swap("<!doctype html><body data-state=\"loading\" style=\"margin:0;background:#fff\"><p>loading forever</p></body>");
    const notReady = await runtime.playtest(lease, { actions: [{ type: "wait", ms: 50 }], waitForReadyMs: 300 });
    assert.equal(notReady.ok, false);
    assert.ok(notReady.failures.some(issue => issue.code === "GAME_PLAYTEST_NOT_READY"), JSON.stringify(notReady.failures));

    console.log("PASS blank screen, missing asset, no visual response and stuck loading are all detected");

    // Closing the workshop takes the runner with it.
    runtime.close(lease);
    await delay(300);
    assert.equal(webContents.getAllWebContents().filter(contents => contents.getURL().includes(url) && contents.getType() !== "devtools").length, 0);
    console.log("PASS playtest runner isolation, script validation, capture, busy guard and teardown");
  } finally {
    runtime.close();
    win.destroy();
  }
}

run().then(() => app.exit(0), error => { console.error("FAIL", error); app.exit(1); });
