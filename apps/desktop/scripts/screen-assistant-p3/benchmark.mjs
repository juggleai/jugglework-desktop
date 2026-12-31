import { resolve, join } from "node:path";
import { readFileSync } from "node:fs";
import { parseOperation } from "../../electron/screen-assistant/operations.mjs";
import { localDecoder } from "../../electron/screen-assistant/local-asr.mjs";
const root = resolve(process.argv[2], "Contents/Resources/speech-zh");
const decode = localDecoder(root);
function load(word) {
  const bytes = readFileSync(join(import.meta.dirname, "../../../../tmp/screen-assistant-p2", word + ".wav"));
  if (bytes.readUInt32LE(24) !== 16000 || bytes.readUInt16LE(22) !== 1 || bytes.readUInt16LE(34) !== 16)
    throw Error(word);
  const offset = bytes.indexOf("data", 36);
  const seq = Array.from(
    { length: bytes.readUInt32LE(offset + 4) / 2 },
    (_, i) => bytes.readInt16LE(offset + 8 + 2 * i) / 32768,
  );
  return seq.slice(
    Math.max(0, seq.findIndex((x) => Math.abs(x) > 0.014) - 650),
    seq.findLastIndex((x) => Math.abs(x) > 0.014) + 720,
  );
}
const num = "零一二三四五六七八九";
const timings = [],
  byOperator = {};
let negative = 0,
  correct = 0,
  mismatch = 0,
  rejected = 0,
  parsed = 0;
const examples = [];
for (const [symbol, word] of [
  ["+", "加"],
  ["-", "减"],
  ["*", "乘"],
]) {
  let hits = 0;
  for (let i = 1; i <= 9; i++)
    for (let j = 1; j <= 4; j++) {
      const rhs = ((i + 2 * j + 4) % 9) + 1;
      const words = [num[i], word, num[rhs], "等于"];
      const expected = String(i) + symbol + rhs + "=";
      const samples = new Float32Array(words.flatMap(load));
      const t = performance.now();
      const result = await decode(samples);
      timings.push(Math.round(performance.now() - t));
      const actual = parseOperation("calculator", result)?.steps.join("");
      if (actual === expected) {
        hits++;
        correct++;
      } else {
        if (actual) mismatch++;
        else rejected++;
        if (examples.length < 4) examples.push({ expected, result, actual });
      }
      if (parseOperation("calculator", words.join(""))?.steps.join("") === expected) parsed++;
      if (!parseOperation("calculator", ["不要", "取消", "改成", "别点"][j - 1] + words.join(""))) negative++;
    }
  byOperator[word] = hits;
}
timings.sort((a, b) => a - b);
console.log(
  JSON.stringify(
    {
      source: "Yue Tan, audio-cmn HSK word combinations, same speaker",
      count: timings.length,
      correct,
      mismatch,
      rejected,
      byOperator,
      positiveTextParsed: parsed,
      negativeTextRejected: negative,
      decodeMs: { p50: timings[53], p95: timings[102] },
      examples,
    },
    null,
    2,
  ),
);
