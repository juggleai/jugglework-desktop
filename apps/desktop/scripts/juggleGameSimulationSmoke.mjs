import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, webContents } from "electron";
import { legacyProject } from "../../../modules/juggleGame/legacyProject.fixture.mjs";
import { createJuggleGameRuntime } from "../electron/juggleGameRuntime.mjs";

/**
 * Rule simulation smoke: the harness runs logic.js in the sandboxed renderer, so it must be as
 * shut off as the game itself, and a rule that never returns must be stoppable from outside.
 */
async function run() {
  app.on("window-all-closed", () => {});
  const watchdog = setTimeout(() => { console.error("FAIL simulation smoke timed out"); app.exit(1); }, 240_000);
  watchdog.unref();
  const dir = mkdtempSync(path.join(tmpdir(), "jw-jugglegame-sim-"));
  mkdirSync(path.join(dir, "profile", "Shared Dictionary", "cache"), { recursive: true });
  app.setPath("userData", path.join(dir, "profile"));
  await app.whenReady();
  const win = new BrowserWindow({ show: true });
  await win.loadURL("data:text/html,<title>JuggleGame simulation</title>");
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

    // Illegal plans never reach a renderer.
    const before = webContents.getAllWebContents().length;
    await assert.rejects(() => runtime.simulate(lease, { players: 9 }), error => error.code === "GAME_SIMULATION_INVALID");
    await assert.rejects(() => runtime.simulate(lease, { maxTicks: 99_999 }), error => error.code === "GAME_SIMULATION_INVALID");
    await assert.rejects(() => runtime.simulate(lease, { scripts: "wander" }), error => error.code === "GAME_SIMULATION_INVALID");
    assert.equal(webContents.getAllWebContents().length, before, "a rejected plan must not start a renderer");

    const reference = await runtime.simulate(lease, { scripts: "reference" });
    assert.equal(reference.over, true, JSON.stringify(reference));
    assert.deepEqual(reference.winners, ["p1"]);
    assert.equal(reference.tick, 4);
    assert.equal(reference.scope, "rule-observations");
    assert.equal(reference.revision, project.revision);
    assert.ok(reference.timeline.length > 0 && reference.timeline.length <= 100);
    assert.ok(reference.ms < 30_000);
    assert.equal(reference.recorded, true, "the conclusion is written back as rules evidence");

    // Rules evidence lands in its own slot: nothing was rendered, so no playtest is claimed.
    const card = (await runtime.act(lease, { kind: "open", id: project.id })).project;
    assert.equal(card.checks.simulate.over, true);
    assert.deepEqual(card.checks.simulate.winners, ["p1"]);
    assert.equal(card.checks.simulate.tick, 4);
    assert.equal(card.checks.simulate.stale, false);
    assert.equal(card.checks.playtest, undefined, "a simulation must not be stored as a playtest");

    const idle = await runtime.simulate(lease, { scripts: "idle", maxTicks: 120 });
    assert.equal(idle.over, false);
    assert.deepEqual(idle.winners, []);
    assert.equal(idle.tick, 120);
    assert.deepEqual(idle.final, [{ score: 0, phase: "ready", result: null }]);

    // The rules ran with no host, no filesystem and no network, exactly like the game does.
    const runnerUrl = project.id + ".jugglegame.invalid/__jugglegame/simulate.html";
    const runner = webContents.getAllWebContents().find(contents => contents.getURL().includes(runnerUrl));
    assert.ok(runner, "the harness page is served by the workshop, not the project");
    const inspect = expression => runner.executeJavaScript(expression, true);
    assert.equal(await inspect("typeof window.require"), "undefined");
    assert.equal(await inspect("typeof window.process"), "undefined");
    assert.equal(await inspect("typeof window.__JUGGLEWORK_ELECTRON__"), "undefined");
    assert.equal(await inspect("document.cookie"), "");

    // A rule that throws is reported with its reason, not swallowed.
    const latest = (await runtime.act(lease, { kind: "open", id: project.id })).project;
    await runtime.act(lease, {
      kind: "write", id: project.id, revision: latest.revision,
      files: [{ name: "logic.js", content: "export function setup(){return {}};\nexport function applyAction(){throw new Error('rule exploded')};\nexport function isGameOver(){return {over:false,winners:[]}};\n" }],
    });
    await assert.rejects(
      () => runtime.simulate(lease, { scripts: [{ fromTick: 1, action: { type: "go" } }] }),
      error => error.code === "GAME_SIMULATION_FAILED" && /rule exploded/.test(error.message),
    );

    // A rule that produces NaN is stopped and named, instead of scoring nonsense.
    const nan = (await runtime.act(lease, { kind: "open", id: project.id })).project;
    await runtime.act(lease, {
      kind: "write", id: project.id, revision: nan.revision,
      files: [{ name: "logic.js", content: "export function setup(){return {score:0}};\nexport function applyAction(){return {score:NaN}};\nexport function isGameOver(){return {over:false,winners:[]}};\n" }],
    });
    await assert.rejects(
      () => runtime.simulate(lease, { scripts: [{ fromTick: 1, action: { type: "go" } }] }),
      error => error.code === "GAME_SIMULATION_INVALID_STATE" && /非有限/.test(error.message),
    );

    // A rule that never returns cannot be asked to stop, so its window is destroyed.
    const hung = (await runtime.act(lease, { kind: "open", id: project.id })).project;
    await runtime.act(lease, {
      kind: "write", id: project.id, revision: hung.revision,
      files: [{ name: "logic.js", content: "export function setup(){return {score:0}};\nexport function applyAction(){while(true){}};\nexport function isGameOver(){return {over:false,winners:[]}};\n" }],
    });
    const startedAt = Date.now();
    await assert.rejects(
      () => runtime.simulate(lease, { scripts: [{ fromTick: 1, action: { type: "go" } }] }),
      error => error.code === "GAME_SIMULATION_TIMEOUT",
    );
    assert.ok(Date.now() - startedAt >= 14_000, "the timeout is the bound, not an early give-up");
    await delay(300);
    assert.equal(
      webContents.getAllWebContents()
        .filter(contents => !contents.isDestroyed())
        .filter(contents => contents.getURL().includes(project.id + ".jugglegame.invalid/__jugglegame")).length,
      0,
      "a hung renderer is destroyed, not left spinning",
    );

    // Recovery: a sane module works again without reopening the workshop.
    const again = (await runtime.act(lease, { kind: "open", id: project.id })).project;
    await runtime.act(lease, {
      kind: "write", id: project.id, revision: again.revision,
      files: [{ name: "logic.js", content: "export function setup(){return {score:0}};\nexport function applyAction(s,player){return player?{score:s.score+1}:s};\nexport function isGameOver(s){return {over:s.score>=3,winners:s.score>=3?['p1']:[]}};\nexport function referenceRoute(){return [1,2,3].map(t=>({fromTick:t,toTick:t,action:{type:'go'}}))}\n" }],
    });
    const recovered = await runtime.simulate(lease, { scripts: "reference" });
    assert.equal(recovered.over, true);
    assert.equal(recovered.tick, 3);

    // 8.2: a project without logic.js is refused with a pointer to playtest, not an empty result.
    const { project: plain } = await runtime.act(lease, await legacyProject(dir, "tidebreaker"));
    assert.equal(plain.logic, false, "the fixture must genuinely lack logic.js");
    await runtime.act(lease, { kind: "open", id: plain.id });
    const beforeRefusal = webContents.getAllWebContents().length;
    const refusal = await runtime.simulate(lease, { scripts: "reference" }).catch(error => error);
    assert.equal(refusal.code, "GAME_LOGIC_UNAVAILABLE");
    assert.match(refusal.hint, /自动试玩|playtest/);
    assert.match(refusal.message, /logic\.js/);
    assert.equal(webContents.getAllWebContents().length, beforeRefusal, "a refusal must not open a renderer");

    // The starter kit does ship rules, so the same call on it must actually run.
    const { project: starter } = await runtime.act(lease, await legacyProject(dir, "arcade-2d"));
    assert.equal(starter.logic, true, "arcade-2d ships logic.js");
    await runtime.act(lease, { kind: "open", id: starter.id });
    const starterRun = await runtime.simulate(lease, { scripts: "idle", maxTicks: 300 });
    assert.equal(starterRun.over, false);
    assert.equal(starterRun.tick, 300);
    assert.ok(starterRun.final[0].score > 0, "the starter rules must advance, got " + JSON.stringify(starterRun.final));

    console.log("PASS rules simulate in the sandbox, and hanging, throwing and NaN rules are stopped and named");
    console.log("PASS a project without logic.js is refused with a playtest hint");
  } finally {
    runtime.close();
    win.destroy();
  }
}

run().then(() => app.exit(0), error => { console.error("FAIL", error); app.exit(1); });
