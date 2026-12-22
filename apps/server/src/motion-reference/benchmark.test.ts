import { expect, test } from "bun:test";
import { accessSync, constants } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
// @ts-ignore TS6059: Bun tests can import CLI sources outside the server's src rootDir.
import { evaluateGate, scoreCuts } from "../../script/motion-reference-benchmark.js";

test("maximizes one-to-one matches before minimizing frame error", () => {
  // Matching 12 to its nearest label (13) first would leave 15 unmatched.
  expect(scoreCuts([13, 10, 40], [50, 15, 12])).toEqual({
    tp: 2, fp: 1, fn: 1, precision: 2 / 3, recall: 2 / 3,
    meanOffsetFrames: 2, meanAbsoluteOffsetFrames: 2,
    matches: [
      { expected: 10, detected: 12, offsetFrames: 2 },
      { expected: 13, detected: 15, offsetFrames: 2 },
    ],
  });
});

test("uses the closest maximum-cardinality pairing and retains signed offsets", () => {
  const score = scoreCuts([10, 30], [8, 9, 31, 33]);
  expect(score).toMatchObject({
    tp: 2, fp: 2, fn: 0, meanOffsetFrames: 0, meanAbsoluteOffsetFrames: 1,
    matches: [
      { expected: 10, detected: 9, offsetFrames: -1 },
      { expected: 30, detected: 31, offsetFrames: 1 },
    ],
  });
});

test("no positives makes recall undefined even when no false positives occur", () => {
  const empty = scoreCuts([], []);
  expect(empty).toMatchObject({ tp: 0, fp: 0, fn: 0, precision: null, recall: null,
    meanOffsetFrames: null, meanAbsoluteOffsetFrames: null });
  expect(evaluateGate(empty, true)).toMatchObject({ passed: false, reasons: expect.arrayContaining(["no_scored_hard_cuts"]) });
  expect(scoreCuts([], [10])).toMatchObject({ tp: 0, fp: 1, fn: 0, precision: 0, recall: null });
  expect(scoreCuts([10], [])).toMatchObject({ tp: 0, fp: 0, fn: 1, precision: null, recall: 0 });
});

test("release gate requires both inclusive thresholds and consistent runs", () => {
  expect(evaluateGate({ precision: 0.9, recall: 0.9 }, true).passed).toBe(true);
  expect(evaluateGate({ precision: 0.89, recall: 1 }, true).reasons).toEqual(["precision_below_threshold"]);
  expect(evaluateGate({ precision: 1, recall: 0.89 }, true).reasons).toEqual(["recall_below_threshold"]);
  expect(evaluateGate({ precision: 1, recall: 1 }, false).reasons).toEqual(["analysis_failed_or_inconsistent"]);
});

function localTool(name: string) {
  return ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(dir => join(dir, name)).find(path => {
    try { accessSync(path, constants.X_OK); return true; } catch { return false; }
  });
}

const ffmpeg = localTool("ffmpeg");
test.skipIf(!ffmpeg || !localTool("ffprobe"))("CLI runs the real analyzer twice, enforces the gate and cleans temporary files", async () => {
  const root = await mkdtemp(join(tmpdir(), "motion-reference-benchmark-test-"));
  try {
    const media = join(root, "media");
    const scratch = join(root, "scratch");
    await mkdir(media);
    await mkdir(scratch);
    const file = "two shots.mp4";
    const encode = Bun.spawnSync([ffmpeg!, "-nostdin", "-v", "error", "-f", "lavfi", "-i",
      "color=red:s=160x90:r=30:d=1[a];color=blue:s=160x90:r=30:d=1[b];[a][b]concat=n=2:v=1:a=0",
      "-c:v", "mpeg4", "-threads", "1", join(media, file)], { timeout: 5_000 });
    expect(encode.exitCode).toBe(0);

    const cli = fileURLToPath(new URL("../../script/motion-reference-benchmark.ts", import.meta.url));
    const manifest = join(media, "manifest.json");
    async function run(hardCuts: number[], input = file) {
      await writeFile(manifest, JSON.stringify([{ id: "two-shots", file: input, hardCuts }]));
      const result = Bun.spawnSync([process.execPath, cli, "media/manifest.json"], {
        cwd: root, env: { ...process.env, TMPDIR: scratch }, timeout: 8_000,
      });
      expect(await readdir(scratch)).toEqual([]);
      return { exitCode: result.exitCode, report: JSON.parse(result.stdout.toString()) };
    }

    const passing = await run([32]);
    expect(passing.exitCode).toBe(0);
    const analysis = { totalFrames: 60, cuts: [30], aspectRatio: "16:9", thumbnailCount: 2 };
    expect(passing.report.clips[0]).toMatchObject({ consistent: true, runs: [analysis, analysis] });
    expect(passing.report.summary).toMatchObject({ tp: 1, fp: 0, fn: 0, precision: 1, recall: 1, meanOffsetFrames: -2 });
    expect(passing.report.releaseGate.passed).toBe(true);

    const noPositives = await run([]);
    expect(noPositives.exitCode).toBe(1);
    expect(noPositives.report.summary).toMatchObject({ tp: 0, fp: 1, fn: 0, precision: 0, recall: null });
    expect(noPositives.report.releaseGate.passed).toBe(false);

    const missing = await run([30], "missing.mp4");
    expect(missing.exitCode).toBe(1);
    expect(missing.report.clips[0]).toMatchObject({ id: "two-shots", error: expect.any(String) });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
