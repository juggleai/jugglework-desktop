// Developer integration test. The only input stub is local ASR's final text.
// Use with a blank Font Book search field and no other assistant instance.
import { app } from "electron";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { resolve, join } from "node:path";
import { writeFileSync, mkdirSync } from "node:fs";
app.dock.hide();
async function run() {
await app.whenReady();
const dir = process.argv[2] && !process.argv[2].startsWith("--") ? resolve(process.argv[2], "Contents/Resources") : null;
const root = resolve(import.meta.dirname, "../..");
const { createScreenGuide } = await import(join(dir ? join(dir, "app.asar") : root, "electron/screen-assistant/controller.mjs"));
const extended = process.argv.includes("--p8");
const roundTrip = process.argv.includes("--round-trip");
const { createVisionSession } = await import(join(dir ? join(dir, "app.asar") : root, "electron/screen-assistant/vision.mjs"));
const output = resolve(root, extended ? "../../tmp/screen-assistant-p8/evidence" : "../../tmp/screen-assistant-p7/evidence");
mkdirSync(output, { recursive: true });
let id, confirms = 0;
const events = [], results = [];
const guide = createScreenGuide({
  binary: () => join(dir ?? join(root, "resources"), "helpers/JuggleWork Computer Use.app/Contents/MacOS/ComputerUse"),
  dialogue: true, automaticCalculator: true, crossApp: true, extended,
  vision: roundTrip && dir ? createVisionSession(join(dir, "vision")) : undefined,
  publish() {},
  trial: { configured: async () => false, report(patch) {
    if (patch.phase === "confirming") confirms++;
    if (patch.sequenceState || patch.sequenceStep || patch.batch || patch.visualCheck || patch.result || patch.binding || patch.appAction || patch.outcome || patch.voiceStop) events.push(patch);
  }},
  voice(msg) { if (msg.kind === "start") id = msg.id; },
});
async function command(text, target, pattern) {
  const until = Date.now() + 2000;
  while (guide.state().phase !== "starting" && guide.state().continuous && Date.now() < until) await wait(30);
  assert.equal(guide.state().phase, "starting", guide.state().message);
  const turn = id;
  await guide.voiceResult({kind:"recording", id:turn});
  await guide.voiceResult({kind:"endpoint", id:turn});
  await guide.voiceResult({kind:"final", id:turn, text});
  const { message, operationApp, phase } = guide.state();
  const result = { text, message, operationApp, phase };
  results.push(result);
  console.log(result);
  assert.equal(operationApp, target, message);
  assert.match(message, pattern);
  assert.equal(confirms, 0);
}
try {
  guide.configure({ operations:true, voiceEnabled:true });
  await guide.command({type:"open"});
  assert.ok(guide.state().operations, guide.state().message || "Device control unavailable");
  if (extended) {
    console.log("installed",guide.state().installed);
    for (const name of ["计算器","时钟","字体册"]) assert.ok(guide.state().installed?.includes(name));
  }
  await guide.command({type:"crossStart"});
  if (roundTrip) await command("打开计算器七加八等于","calculator",/7\+8= 15 .*已核对/);
  await command("打开时钟切到秒表","clock",/秒表.*已核对/);
  await command("打开字体册搜索宋体","fonts",/已搜索.*宋体.*已核对/);
  await command("清空搜索","fonts",/已清空/);
  await command("切回时钟显示世界时钟","clock",/世界时钟.*已核对/);
  if (roundTrip) {
    await command("切回计算器再乘以五","calculator",/15×5= 75 .*已核对/);
    await command("现在显示多少","calculator",/75/);
    const windows = events.filter(e=>e.binding === "ready");
    assert.equal(windows.length,5);
    assert.equal(windows.at(-1).boundWindow,windows[0].boundWindow);
    assert.equal(events.filter(e=>e.batch === "completed").length,2);
  } else await command("切换到计算器","calculator",/已绑定计算器/);
  if (extended && roundTrip) {
    await command("打开时钟切到秒表然后打开字体册搜索送体然后清空搜索然后切回计算器再加一", "calculator", /75\+1= 76 .*已核对/);
    assert.equal(guide.state().sequence, "已完成 4 步");
    await command("打开时钟然后打开终端","calculator",/未执行/);
  }
  await command("现在是哪个应用","calculator",/当前是计算器/);
  await command("结束对话","",/已停止/);
  assert.equal(guide.state().continuous,false);
  writeFileSync(join(output,extended && !dir ? "dev.json" : roundTrip ? "round-trip.json" : "app-switch.json"),JSON.stringify({input:"simulated local ASR finals",confirms,results,events},null,2));
} catch (error) {
  console.error(error, events.slice(-4));
  process.exitCode = 1;
} finally { guide.close(); app.exit(process.exitCode || 0); }
}
run().catch(error => { console.error(error); app.exit(1); });
