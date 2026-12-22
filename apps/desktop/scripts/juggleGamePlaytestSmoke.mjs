import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, nativeImage, webContents } from "electron";
import { legacyProject } from "../../../modules/juggleGame/legacyProject.fixture.mjs";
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
    const { project } = await runtime.act(lease, await legacyProject(dir, "tilt-temple"));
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
    // Kept in the log so the performance record (openspec 12.4) can cite a real run.
    console.log(`Playtest of 5 actions, 1 capture (ms): ${Math.round(result.ms)}`);
    assert.equal(result.recorded, true, "the conclusion is written back to the service");
    assert.equal(result.revision, project.revision);
    assert.equal(result.environment.runner, "hidden-window");

    // The evidence reaches the card, pinned to the revision it was produced for.
    const afterRun = (await runtime.act(lease, { kind: "open", id: project.id })).project;
    assert.equal(afterRun.checks.playtest.ok, true);
    assert.equal(afterRun.checks.playtest.stale, false);
    assert.equal(afterRun.checks.playtest.failures, 0);

    // A later edit must make that conclusion stale instead of quietly keeping "passed".
    const edited = await runtime.act(lease, {
      kind: "write", id: project.id, revision: afterRun.revision,
      files: [{ name: "src/touch.js", content: "export const touched = true;\n" }],
    });
    assert.equal(edited.project.checks.playtest.stale, true);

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

    // Fixtures declare a passing hook so each failure class is tested on its own.
    const hook = `<script>window.__omGame={runSelfTests:()=>({ready:{pass:true,detail:"fixture"}})};</script>`;

    await swap(`<!doctype html><body data-state="ready" style="margin:0;background:#123"><canvas width=1280 height=720></canvas>${hook}</body>`);
    const blank = await runtime.playtest(lease, { actions: [{ type: "wait", ms: 120 }] });
    assert.equal(blank.ok, false);
    assert.deepEqual(blank.failures.map(issue => issue.code), ["GAME_BLANK_SCREEN"]);

    await swap(`<!doctype html><body data-state="ready" style="margin:0;background:#fff"><img src="missing.png">${hook}</body>`);
    const missingAsset = await runtime.playtest(lease, { actions: [{ type: "wait", ms: 120 }] });
    assert.equal(missingAsset.ok, false);
    assert.ok(missingAsset.failures.some(issue => issue.code === "GAME_ASSET_LOAD_FAILED"), JSON.stringify(missingAsset.failures));

    await swap(`<!doctype html><body data-state="ready" style="margin:0;background:#fff">
      <div style="width:120px;height:120px;background:#e33"></div><div style="width:160px;height:40px;background:#36f"></div>
      <p>static</p><script>addEventListener("keydown", () => {});</script>${hook}</body>`);
    const noResponse = await runtime.playtest(lease, { actions: [{ type: "key", key: "Space" }] });
    assert.equal(noResponse.ok, false);
    assert.ok(noResponse.failures.some(issue => issue.code === "GAME_NO_VISUAL_RESPONSE"), JSON.stringify(noResponse.failures));

    await swap(`<!doctype html><body data-state="loading" style="margin:0;background:#fff"><p>loading forever</p>${hook}</body>`);
    const notReady = await runtime.playtest(lease, { actions: [{ type: "wait", ms: 50 }], waitForReadyMs: 300 });
    assert.equal(notReady.ok, false);
    assert.ok(notReady.failures.some(issue => issue.code === "GAME_PLAYTEST_NOT_READY"), JSON.stringify(notReady.failures));

    console.log("PASS blank screen, missing asset, no visual response and stuck loading are all detected");

    // 7.5: captures reach the diagnostics directory, one contact sheet for many, none for one.
    await swap(`<!doctype html><body data-state="ready" style="margin:0;background:#101">
      <div style="width:300px;height:200px;background:#e83"></div>
      <div style="width:200px;height:200px;background:#3e8;margin-top:20px"></div>${hook}</body>`);
    const single = await runtime.playtest(lease, { actions: [{ type: "wait", ms: 80 }, { type: "screenshot", label: "only" }] });
    assert.equal(single.screenshots.length, 1);
    assert.equal(single.files.length, 1);
    assert.ok(existsSync(single.files[0]), "a capture must land on disk");
    assert.equal(single.sheetFile, null, "one capture is not a contact sheet");

    const multi = await runtime.playtest(lease, {
      actions: [
        { type: "wait", ms: 60 }, { type: "screenshot", label: "first" },
        { type: "wait", ms: 60 }, { type: "screenshot", label: "second" },
        { type: "wait", ms: 60 }, { type: "screenshot", label: "third" },
      ],
    });
    assert.equal(multi.files.length, 3);
    assert.ok(multi.sheetFile && existsSync(multi.sheetFile), "several captures must produce a contact sheet");
    const sheetSize = statSync(multi.sheetFile).size;
    assert.ok(sheetSize > 1000, "the contact sheet must contain pixels, got " + sheetSize + " bytes");
    assert.ok(!path.resolve(multi.sheetFile).includes(path.join("games", project.id)), "diagnostics never live inside the project");

    // Diagnostics are evidence, not content: the revision and the shortlist stay untouched.
    const afterCaptures = (await runtime.act(lease, { kind: "open", id: project.id })).project;
    assert.equal(afterCaptures.checks.playtest.stale, false, "writing screenshots must not change the revision");

    console.log("PASS captures land outside the project and several produce a contact sheet");

    // 7.4: self-tests are part of the verdict, and a broken hook is never silently skipped.
    const visible = `<div style="width:300px;height:200px;background:#58c"></div><div style="width:120px;height:90px;background:#fb3"></div>`;
    await swap(`<!doctype html><body data-state="ready" style="margin:0;background:#222">${visible}</body>`);
    const noHook = await runtime.playtest(lease, { actions: [{ type: "wait", ms: 80 }] });
    assert.equal(noHook.ok, false);
    const missingHook = noHook.failures.find(issue => issue.code === "GAME_SELF_TEST_MISSING");
    assert.ok(missingHook, JSON.stringify(noHook.failures));
    assert.ok(missingHook.hint.includes("runSelfTests"), "the failure must name the contract to implement");

    // The same page passes once the check is explicitly waived — proof the failure came from the hook.
    const waived = await runtime.playtest(lease, { actions: [{ type: "wait", ms: 80 }], selfTests: false });
    assert.equal(waived.ok, true, JSON.stringify(waived.failures));
    assert.equal(waived.selfTests, null);

    await swap(`<!doctype html><body data-state="ready" style="margin:0;background:#222">${visible}
      <script>window.__omGame={runSelfTests(){throw new Error("boom")}};</script></body>`);
    const threw = await runtime.playtest(lease, { actions: [{ type: "wait", ms: 80 }] });
    assert.equal(threw.ok, false);
    assert.ok(threw.failures.some(issue => issue.code === "GAME_SELF_TEST_INVALID" && issue.message.includes("boom")), JSON.stringify(threw.failures));

    await swap(`<!doctype html><body data-state="ready" style="margin:0;background:#222">${visible}
      <script>window.__omGame={runSelfTests:()=>({ready:"yes"})};</script></body>`);
    const malformed = await runtime.playtest(lease, { actions: [{ type: "wait", ms: 80 }] });
    assert.equal(malformed.ok, false);
    assert.ok(malformed.failures.some(issue => issue.code === "GAME_SELF_TEST_INVALID"), JSON.stringify(malformed.failures));

    await swap(`<!doctype html><body data-state="ready" style="margin:0;background:#222">${visible}
      <script>window.__omGame={runSelfTests:()=>({ready:{pass:true},input:{pass:false,detail:"空格没有改变状态"}})};</script></body>`);
    const failing = await runtime.playtest(lease, { actions: [{ type: "wait", ms: 80 }] });
    assert.equal(failing.ok, false);
    const failed = failing.failures.find(issue => issue.code === "GAME_SELF_TEST_FAILED");
    assert.ok(failed, JSON.stringify(failing.failures));
    assert.deepEqual(failed.tests.map(entry => entry.name), ["input"], "a failure must name the assertion");
    assert.equal(failing.selfTests.total, 2);

    console.log("PASS missing, malformed, throwing and failing self-tests all fail the run by name");

    // 7.6: a renderer that cannot produce a frame leaves the game unverified, not failed.
    await swap(`<!doctype html><body data-state="ready" style="margin:0;background:#222">${visible}${hook}</body>`);
    const proto = Object.getPrototypeOf(runner);
    const capturePage = proto.capturePage;
    proto.capturePage = async () => nativeImage.createEmpty();
    let unverified;
    try {
      unverified = await runtime.playtest(lease, { actions: [{ type: "wait", ms: 80 }] });
    } finally {
      proto.capturePage = capturePage;
    }
    assert.equal(unverified.verified, false, "no readable frame means no verdict");
    assert.equal(unverified.ok, false);
    assert.match(unverified.reason, /帧/);
    assert.deepEqual(unverified.failures.map(issue => issue.code), ["GAME_PLAYTEST_UNVERIFIED"]);
    assert.equal(unverified.recorded, true);
    assert.ok(unverified.environment.gpu !== undefined || unverified.environment.acceleration !== null, "the environment is reported");

    const card = (await runtime.act(lease, { kind: "open", id: project.id })).project;
    assert.equal(card.checks.playtest.verified, false, "the card must not claim a pass");
    assert.equal(card.checks.playtest.stale, false);

    // Recovery: with capture working again the same page is judged normally.
    const recovered = await runtime.playtest(lease, { actions: [{ type: "wait", ms: 80 }] });
    assert.equal(recovered.verified, undefined);
    assert.equal(recovered.ok, true, JSON.stringify(recovered.failures));

    console.log("PASS an unavailable renderer reports unverified with a reason, then recovers");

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
