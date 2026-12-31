import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow } from "electron";
import { legacyProject } from "../../../modules/juggleGame/legacyProject.fixture.mjs";
import { createJuggleGameRuntime } from "../electron/juggleGameRuntime.mjs";

/**
 * Agent bridge smoke: an agent has no workshop window, but it must still reach the same sandbox —
 * and it must never tear down the preview a person is looking at.
 */
async function run() {
  app.on("window-all-closed", () => {});
  const watchdog = setTimeout(() => { console.error("FAIL bridge smoke timed out"); app.exit(1); }, 240_000);
  watchdog.unref();
  const dir = mkdtempSync(path.join(tmpdir(), "jw-jugglegame-bridge-"));
  mkdirSync(path.join(dir, "profile", "Shared Dictionary", "cache"), { recursive: true });
  app.setPath("userData", path.join(dir, "profile"));
  await app.whenReady();
  const win = new BrowserWindow({ show: true });
  await win.loadURL("data:text/html,<title>JuggleGame bridge</title>");
  const other = path.join(dir, "other");
  await mkdir(other);
  const runtime = createJuggleGameRuntime({
    getWindow: () => win,
    resolveWorkspace: async id => {
      if (id === "other") return other;
      if (id === "local") return dir;
      throw new Error("游戏工坊需要本地工作区");
    },
    moduleRoot: fileURLToPath(new URL("../resources/juggleGame/", import.meta.url)),
  });
  try {
    const lease = randomUUID();
    await runtime.open("local", lease);
    const { project } = await runtime.act(lease, await legacyProject(dir, "tilt-temple"));

    // A request for the already-open workspace reuses its lease: the person keeps their preview.
    const same = await runtime.runIn("local", "simulate", { projectId: project.id, scripts: "reference" });
    assert.equal(same.over, true);
    assert.equal(same.revision, project.revision);

    // The agent cannot ask for an action the workshop does not perform.
    await assert.rejects(
      () => runtime.runIn("local", "publish", { projectId: project.id }),
      error => error.code === "GAME_UNKNOWN_ACTION",
    );
    // It also cannot observe a project without naming one.
    await assert.rejects(
      () => runtime.runIn("local", "simulate", {}),
      error => error.code === "GAME_PROJECT_NOT_BOUND",
    );
    await assert.rejects(
      () => runtime.runIn("", "simulate", { projectId: project.id }),
      error => error.code === "GAME_WORKSPACE_UNAVAILABLE",
    );
    // A workspace that does not resolve never reaches the service.
    await assert.rejects(
      () => runtime.runIn("nowhere", "simulate", { projectId: project.id }),
      error => /本地工作区|ENOENT|不存在|not found/i.test(error.message),
    );

    // A playtest through the same channel is recorded as automated evidence, not as a human run.
    const played = await runtime.runIn("local", "playtest", {
      projectId: project.id,
      actions: [{ type: "wait", ms: 300 }],
      selfTests: false,
    });
    assert.equal(played.revision, project.revision);
    assert.equal(played.via, "auto", "an agent-triggered run is never labelled human");
    const card = (await runtime.act(lease, { kind: "open", id: project.id })).project;    assert.equal(card.checks.playtest.via, "auto");
    // Rules evidence from the earlier call is still there: kinds coexist rather than overwrite.
    assert.equal(card.checks.simulate.over, true);

    // Now the person is working in a second workspace; an agent call for the first must not steal it.
    const otherLease = randomUUID();
    await runtime.open("other", otherLease);
    const { project: otherProject } = await runtime.act(otherLease, await legacyProject(other, "tidebreaker"));
    const covered = await runtime.runIn("local", "cover", { projectId: project.id });
    assert.equal(covered.ok, true);
    assert.deepEqual(covered.size, { width: 1280, height: 720 });
    assert.equal(covered.recorded, true);
    // The other workspace is back: its own lease still answers, and its project is intact.
    const restored = await runtime.act(otherLease, { kind: "open", id: otherProject.id });
    assert.equal(restored.project.id, otherProject.id);

    console.log("PASS an agent observation reuses the open workshop and restores the previous one");
    console.log("PASS automated evidence stays automated, and unknown actions or projects are refused");
  } finally {
    runtime.close();
    win.destroy();
  }
}

run().then(() => app.exit(0), error => { console.error("FAIL", (error && error.stack) || error); app.exit(1); });
