// Controlled synthetic UI, real ScreenCaptureKit frames, local recognition and inference.
// Save only this owned fixture, never pixels from the user's other applications.
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { join, resolve } from "node:path";
import { mkdirSync, readdirSync, copyFileSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
import { readVision } from "../../electron/screen-assistant/vision.mjs";
import { launchProbe } from "../../electron/screen-assistant/probe.mjs";
const root = resolve(import.meta.dirname, "../../../..");
const tmp = join(root, "tmp/screen-assistant-p4");
const out = join(tmp, "evidence");
const app = join(tmp, "WindowFixture.app/Contents");
const exe = join(app, "MacOS/Fixture");
const vision = process.argv[2] ? resolve(process.argv[2], "Contents/Resources/vision") : join(tmp, "vision");
mkdirSync(out, { recursive: true });
mkdirSync(join(app, "MacOS"), { recursive: true });
copyFileSync(join(import.meta.dirname, "../screen-assistant-p0/Fixture.plist"), join(app, "Info.plist"));
const src = join(root, "packages/handsfree/native/HandsFree/Sources/ComputerUse");
execFileSync(
  "swiftc",
  [
    "-parse-as-library",
    join(import.meta.dirname, "fixture.swift"),
    ...readdirSync(src)
      .filter((name) => name.endsWith(".swift") && name !== "main.swift")
      .map((n) => join(src, n)),
    "-o",
    exe,
  ],
  { stdio: "inherit" },
);
const fixture = spawn(exe, ["--self"], { stdio: ["pipe", "pipe", "inherit"] });
const reader = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]();
const read = async () => JSON.parse((await reader.next()).value);
const probe = launchProbe(
  join(root, "apps/desktop/resources/helpers/JuggleWork Computer Use.app/Contents/MacOS/ComputerUse"),
  () => {},
  () => {},
  false,
  false,
);
try {
  const { number } = await read();
  const { permissions } = await probe.ready;
  const { windows } = await probe.windows();
  const target = windows.find((w) => w.number === number);
  assert.ok(target);
  const { token } = await probe.select(target.id);
  const scan = await probe.scan(token, true);
  assert.ok(scan.elements.some((e) => e.label === "导出报表"));
  assert.ok(!JSON.stringify(scan).includes("TEST-FIELD"));
  const report = {
    scope: "owned test window",
    screenPermission: permissions.screenRecording,
    ax: scan.elements.map((e) => e.label),
    frames: [],
  };
  await wait(1000);
  for (const [index, expected] of ["海风项目", "青山项目"].entries()) {
    if (index === 1) {
      fixture.stdin.write("change\n");
      await wait(900);
    }
    fixture.stdin.write("read\n");
    const frame = await read();
    assert.ok(frame.labels.includes("海风项目") && frame.labels.includes("青山项目"));
    assert.ok(!JSON.stringify(frame.labels).includes("TEST-FIELD"));
    writeFileSync(join(out, "scene-" + index + ".jpg"), Buffer.from(frame.jpeg, "base64"));
    const start = Date.now();
    const result = await readVision(
      vision,
      "橙色卡片上写的是什么？",
      { jpeg: frame.jpeg, elements: scan.elements },
      AbortSignal.timeout(45000),
    );
    const entry = { revision: frame.revision, labels: frame.labels, expected, result, ms: Date.now() - start };
    console.log(entry);
    report.frames.push(entry);
    assert.ok(result.text.includes(expected));
  }
  assert.ok(report.frames[0].revision < report.frames[1].revision);
  writeFileSync(join(out, "dynamic.json"), JSON.stringify(report, null, 2));
} finally {
  fixture.stdin.end();
  probe.close();
}
