import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { createVisionSession, readVision } from "../../electron/screen-assistant/vision.mjs";
const tmp = resolve(import.meta.dirname, "../../../../tmp");
const root = process.argv[2]
  ? resolve(process.argv[2], "Contents/Resources/vision")
  : resolve(tmp, "screen-assistant-p4/vision");
const frames = [0, 1].map((i) => ({
  jpeg: readFileSync(resolve(tmp, "screen-assistant-p4/evidence/scene-" + i + ".jpg")).toString("base64"),
  elements: [],
}));
const question = "橙色卡片上写的是什么？";
const results = [];
for (const mode of ["restart", "session"]) {
  const run = mode === "restart" ? readVision.bind(null, root) : createVisionSession(root);
  try {
    for (const i of [0, 1, 0, 1]) {
      const started = performance.now();
      const answer = await run(question, frames[i], AbortSignal.timeout(45000));
      const ms = Math.round(performance.now() - started);
      const entry = { mode, i, answer: answer.text, ms };
      console.log(entry);
      assert.ok(answer.text.includes(["海风项目", "青山项目"][i]));
      results.push(entry);
    }
  } finally {
    run.reset?.();
  }
}
writeFileSync(resolve(tmp, "screen-assistant-p5/latency.json"), JSON.stringify(results, null, 2));
