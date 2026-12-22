import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { analyzeReference } from "../src/motion-reference/analyze.js";

const toleranceFrames = 2;
const thresholds = { precision: 0.9, recall: 0.9 };

type Match = { expected: number; detected: number; offsetFrames: number };
type Counts = { tp: number; fp: number; fn: number };

function metrics({ tp, fp, fn }: Counts, matches: readonly Match[]) {
  const signed = matches.reduce((sum, match) => sum + match.offsetFrames, 0);
  const absolute = matches.reduce((sum, match) => sum + Math.abs(match.offsetFrames), 0);
  return {
    tp, fp, fn,
    precision: tp + fp > 0 ? tp / (tp + fp) : null,
    recall: tp + fn > 0 ? tp / (tp + fn) : null,
    meanOffsetFrames: tp ? signed / tp : null,
    meanAbsoluteOffsetFrames: tp ? absolute / tp : null,
  };
}

export function scoreCuts(expected: readonly number[], detected: readonly number[]) {
  const truth = [...expected].sort((a, b) => a - b);
  const predictions = [...detected].sort((a, b) => a - b);
  // Uncrossing pairs preserves feasibility and cannot increase absolute error
  // on a frame timeline. DP over sorted suffixes therefore finds an optimum.
  // A single extra match outweighs any possible total absolute error.
  const reward = toleranceFrames * Math.min(truth.length, predictions.length) + 1;
  const width = truth.length + 1;
  const best = new Int32Array(width * (predictions.length + 1));
  const matchValue = (i: number, j: number) => {
    const distance = Math.abs(predictions[i] - truth[j]);
    return distance <= toleranceFrames ? reward - distance : -Infinity;
  };
  for (let i = predictions.length - 1; i >= 0; i--) {
    for (let j = truth.length - 1; j >= 0; j--) {
      const k = i * width + j;
      best[k] = Math.max(best[k + width], best[k + 1], matchValue(i, j) + best[k + width + 1]);
    }
  }

  const matches: Match[] = [];
  for (let i = 0, j = 0; i < predictions.length && j < truth.length;) {
    const k = i * width + j;
    if (best[k] === matchValue(i, j) + best[k + width + 1]) {
      matches.push({ expected: truth[j], detected: predictions[i], offsetFrames: predictions[i] - truth[j] });
      i++;
      j++;
    } else if (best[k] === best[k + width]) i++;
    else j++;
  }
  const tp = matches.length;
  return { matches, ...metrics({ tp, fp: predictions.length - tp, fn: truth.length - tp }, matches) };
}

export function evaluateGate(summary: { precision: number | null; recall: number | null }, allClipsConsistent: boolean) {
  const reasons = [];
  if (!allClipsConsistent) reasons.push("analysis_failed_or_inconsistent");
  if (summary.recall === null) reasons.push("no_scored_hard_cuts");
  else if (summary.recall < thresholds.recall) reasons.push("recall_below_threshold");
  if (summary.precision === null) reasons.push("no_detected_cuts");
  else if (summary.precision < thresholds.precision) reasons.push("precision_below_threshold");
  return { passed: reasons.length === 0, thresholds, reasons };
}

type Clip = { id: string; file: string; hardCuts: number[] };

function parseManifest(data: unknown): Clip[] {
  if (!Array.isArray(data)) throw new Error("Manifest must be a JSON array of { id, file, hardCuts }");
  const ids = new Set<string>();
  return data.map((clip, i) => {
    if (!clip || typeof clip.id !== "string" || !clip.id.trim() || ids.has(clip.id)) {
      throw new Error(`Manifest entry ${i}: id must be a unique nonempty string`);
    }
    if (typeof clip.file !== "string" || !clip.file.trim() || isAbsolute(clip.file) || /^[a-z][a-z\d+.-]*:/i.test(clip.file)) {
      throw new Error(`Manifest entry ${i}: file must be a local path relative to the manifest`);
    }
    if (!Array.isArray(clip.hardCuts) || clip.hardCuts.some((frame: unknown) =>
      typeof frame !== "number" || !Number.isSafeInteger(frame) || frame < 1) ||
      new Set(clip.hardCuts).size !== clip.hardCuts.length) {
      throw new Error(`Manifest entry ${i}: hardCuts must contain unique positive integer frame indices`);
    }
    ids.add(clip.id);
    return { id: clip.id, file: clip.file, hardCuts: clip.hardCuts };
  });
}

async function runAnalysis(file: string, signal: AbortSignal) {
  const dir = await mkdtemp(join(tmpdir(), "motion-reference-benchmark-"));
  try {
    const { totalFrames, cuts, aspectRatio, thumbnails } = await analyzeReference(file, dir, signal);
    return { totalFrames, cuts, aspectRatio, thumbnailCount: thumbnails.length };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function benchmark(manifest: string, signal: AbortSignal) {
  const clips = parseManifest(JSON.parse(await readFile(manifest, "utf8")));
  const counts = { tp: 0, fp: 0, fn: 0 };
  const matches: Match[] = [];
  const results = [];
  let scoredClips = 0;
  for (const clip of clips) {
    signal.throwIfAborted();
    const file = resolve(dirname(manifest), clip.file);
    const runs: Awaited<ReturnType<typeof runAnalysis>>[] = [];
    try {
      runs.push(await runAnalysis(file, signal));
      runs.push(await runAnalysis(file, signal));
      const [first, second] = runs;
      const consistent = first.totalFrames === second.totalFrames && first.aspectRatio === second.aspectRatio &&
        first.thumbnailCount === second.thumbnailCount && first.cuts.length === second.cuts.length &&
        first.cuts.every((cut, i) => cut === second.cuts[i]);
      if (!consistent) {
        results.push({ ...clip, runs, consistent });
        continue;
      }
      if (clip.hardCuts.some(frame => frame >= first.totalFrames)) throw new Error("hardCuts contains a frame outside the clip");
      const score = scoreCuts(clip.hardCuts, first.cuts);
      for (const key of ["tp", "fp", "fn"] as const) counts[key] += score[key];
      for (const match of score.matches) matches.push(match);
      scoredClips++;
      results.push({ ...clip, runs, consistent, score });
    } catch (error) {
      signal.throwIfAborted();
      results.push({ ...clip, runs, error: error instanceof Error ? error.message : String(error) });
    }
  }
  signal.throwIfAborted();
  const summary = metrics(counts, matches);
  return { toleranceFrames, scoredClips, clips: results, summary, releaseGate: evaluateGate(summary, scoredClips === clips.length) };
}

if (import.meta.main) {
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error("Benchmark interrupted"));
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    const [manifest, ...extra] = process.argv.slice(2);
    if (!manifest || extra.length) throw new Error("Usage: bun script/motion-reference-benchmark.ts <manifest.json>");
    const report = await benchmark(resolve(manifest), controller.signal);
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.releaseGate.passed ? 0 : 1;
  } catch (error) {
    console.log(JSON.stringify({ releaseGate: { passed: false }, error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}
