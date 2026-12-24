// Development-only Mandarin ASR. Keep the optional ONNX addon outside the app bundle.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
const root = join(import.meta.dirname, "../../../../tmp/screen-assistant-asr");
const folder = join(root, "sherpa-onnx-paraformer-zh-small-2024-03-09");
const start = performance.now();
const sherpa = createRequire(join(root, "package.json"))("sherpa-onnx-node");
const model = new sherpa.OfflineRecognizer({
  modelConfig: { paraformer: { model: join(folder, "model.int8.onnx") }, tokens: join(folder, "tokens.txt"), numThreads: 2 },
});
export const modelLoadMs = Math.round(performance.now() - start);
export async function transcribe(samples, sampleRate = 16000) {
  if (!(samples instanceof Float32Array) || samples.length > 21 * sampleRate) throw new Error("invalid_audio");
  const t = performance.now();
  const stream = model.createStream();
  stream.acceptWaveform({ samples, sampleRate });
  const { text } = await model.decodeAsync(stream);
  return { text, decodeMs: Math.round(performance.now() - t) };
}
// Electron sandboxed V8 rejects external Buffers returned by the native readWave().
export function testWave(name) {
  return readWaveFile(join(folder, "test_wavs", name));
}
export function readWaveFile(path) {
  const wav = readFileSync(path);
  const data = wav.indexOf("data", 36);
  if (data < 0 || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt16LE(34) !== 16) {
    throw new Error("Expected a PCM16 mono fixture");
  }
  const samples = new Float32Array(wav.readUInt32LE(data + 4) / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = wav.readInt16LE(data + 8 + 2 * i) / 32768;
  return { samples, sampleRate: wav.readUInt32LE(24) };
}
