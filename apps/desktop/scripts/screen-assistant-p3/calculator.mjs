// Explicit --calculator integration test only. Resolve the new process to its
// Quartz window via bind before selecting it. Never use a pre-existing instance.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { launchProbe } from "../../electron/screen-assistant/probe.mjs";
import { createScreenGuide } from "../../electron/screen-assistant/controller.mjs";

function running() {
  const r = spawnSync("pgrep", ["-x", "Calculator"], { encoding: "utf8" });
  assert.ok(r.status === 0 || r.status === 1);
  return r.stdout.trim().split(/\s+/).map(Number).filter(Boolean);
}
export async function verifyCalculator(resources, transcript) {
  const binary = join(resources, "helpers/JuggleWork Computer Use.app/Contents/MacOS/ComputerUse");
  const prior = running();
  const pid = Number(
    execFileSync("swift", [join(import.meta.dirname, "../screen-assistant-p1/calculator.swift")], {
      timeout: 10000,
    }),
  );
  assert.ok(Number.isSafeInteger(pid) && pid > 1 && !prior.includes(pid));
  const owned = () => running().includes(pid);
  let probe, start;
  const controller = createScreenGuide({
    binary: () => binary,
    publish() {},
    voice(request) {
      if (request.kind === "start") start = request;
    },
    launch(path, key, fail) {
      return (probe = launchProbe(path, key, fail, false, true));
    },
  });
  const send = (type, args) => controller.command({ type, ...args });
  const view = controller.state;
  try {
    await sleep(2200);
    assert.ok(owned());
    controller.configure({ voiceEnabled: true, operations: true });
    await send("open");
    assert.equal(view().operations, true, "Electron test runner requires its own device control permission");
    const matches = [];
    for (const w of view().windows.filter((w) => /计算器|Calculator/.test(w.name))) {
      try {
        const { token } = await probe.bind(pid, w.number);
        const observed = await probe.observe(token);
        if (observed.frontmostApp && observed.pid === pid) matches.push(w);
        await probe.release(token);
      } catch (error) {
        if (error.message !== "target_missing") throw error;
      }
    }
    assert.equal(matches.length, 1, "Expected one foreground test window");
    await send("select", { id: matches[0].id });
    assert.equal(view().operationApp, "calculator");
    await send("mode", { mode: "operate" });
    assert.equal(view().mode, "operate");
    await send("down");
    controller.voiceResult({ id: start.id, kind: "recording" });
    await send("up");
    await controller.voiceResult({ id: start.id, kind: "final", text: transcript });
    const confirmations = [];
    for (const key of "7+8=") {
      assert.ok(owned());
      assert.equal(view().confirmation?.label, "点击 " + key, view().message);
      await send("confirm", { id: view().confirmation.id });
      confirmations.push({ key, receipt: view().message });
    }
    assert.equal(view().message, "计算器显示 15");
    console.log(JSON.stringify({ fixture: true, approvals: "test driver", newInstance: true, confirmations }));
  } finally {
    controller.close();
    if (owned()) process.kill(pid, "SIGTERM");
  }
}
