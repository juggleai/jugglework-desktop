import { createHash, randomUUID } from "node:crypto";
import { linkSync, lstatSync, realpathSync, unlinkSync } from "node:fs";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import { ApiError } from "../errors.js";
import { readWorkspaceArtifact } from "./artifact-file.js";

const maxBytes = 32 * 1024 * 1024;
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export type AudioFormat = "wav" | "mp3";
export const mimeFor = (format: AudioFormat) => format === "wav" ? "audio/wav" : "audio/mpeg";
export type AudioArtifact = { path: string; bytes: number; mime: string; digest: string };

function check(ok: unknown): asserts ok {
  if (!ok) throw new ApiError(422, "invalid_audio_artifact", "音频格式、长度或内容无效。");
}

function wavSeconds(b: Buffer, sample: boolean) {
  check(b.length >= 44 && b.toString("ascii", 0, 4) === "RIFF" && b.readUInt32LE(4) + 8 === b.length &&
    b.toString("ascii", 8, 12) === "WAVE");
  let rate = 0, frame = 0, bits = 0, size = 0;
  for (let i = 12; i < b.length;) {
    check(i + 8 <= b.length);
    const tag = b.toString("ascii", i, i + 4), length = b.readUInt32LE(i + 4);
    i += 8;
    check(i + length <= b.length);
    if (tag === "fmt ") {
      check(!rate && length >= 16);
      const encoding = b.readUInt16LE(i), channels = b.readUInt16LE(i + 2);
      rate = b.readUInt32LE(i + 4);
      frame = b.readUInt16LE(i + 12);
      bits = b.readUInt16LE(i + 14);
      check((encoding === 1 && [8, 16, 24, 32].includes(bits) || encoding === 3 && bits === 32) &&
        [1, 2].includes(channels) && rate >= 8000 && rate <= 192000 && frame === channels * bits / 8 &&
        b.readUInt32LE(i + 8) === rate * frame);
    } else if (tag === "data") {
      check(!size && frame && length && length % frame === 0);
      if (sample) check(b.subarray(i, i + length).some(v => v !== (bits === 8 ? 128 : 0)));
      size = length;
    }
    i += length + (length % 2);
  }
  return size / (frame * rate);
}

// Walk complete Layer III frames (including VBR), rather than accepting an ID3 tag as audio.
function mp3Seconds(b: Buffer) {
  let i = 0, seconds = 0, frames = 0;
  if (b.toString("ascii", 0, 3) === "ID3") {
    check(b.length >= 10 && b[3] >= 2 && b[3] <= 4 && b.subarray(6, 10).every(n => n < 128));
    i = 10 + b.subarray(6, 10).reduce((n, v) => n * 128 + v, 0) + (b[3] === 4 && (b[5] & 16) ? 10 : 0);
  }
  while (i < b.length) {
    if (b.length - i === 128 && b.toString("ascii", i, i + 3) === "TAG") break;
    check(i + 4 <= b.length && b[i] === 255 && (b[i + 1] & 230) === 226);
    const version = (b[i + 1] >> 3) & 3, v1 = version === 3;
    const kbps = (v1 ? [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320] :
      [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[b[i + 2] >> 4];
    const rate = [44100,48000,32000][(b[i + 2] >> 2) & 3] / (v1 ? 1 : version === 2 ? 2 : 4);
    check(version !== 1 && kbps && rate);
    i += Math.floor((v1 ? 144000 : 72000) * kbps / rate) + ((b[i + 2] >> 1) & 1);
    check(i <= b.length);
    seconds += (v1 ? 1152 : 576) / rate;
    frames++;
  }
  check(frames >= 2);
  return seconds;
}

export function inspectAudio(bytes: Uint8Array, expected?: AudioFormat, sample = false) {
  check(bytes.length > 0 && bytes.length <= (sample ? 10 * 1024 * 1024 : maxBytes));
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const format = b[0] === 82 ? "wav" : "mp3";
  check(!expected || expected === format);
  const seconds = format === "wav" ? wavSeconds(b, sample) : mp3Seconds(b);
  check(sample ? seconds >= 3 && seconds <= 30.1 : seconds > 0 && seconds <= 1200);
  return mimeFor(format);
}

export function decodeSample(sample: { mime: string; base64: string }, minimum = 3) {
  const bytes = Buffer.from(sample.base64, "base64");
  check(bytes.toString("base64") === sample.base64 && inspectAudio(bytes, undefined, true) === sample.mime);
  if (minimum > 3) check((sample.mime === 'audio/wav' ? wavSeconds(bytes, true) : mp3Seconds(bytes)) >= minimum);
  return bytes;
}

export function artifactFor(id: string, format: AudioFormat, bytes: Uint8Array): AudioArtifact {
  check(/^[a-f0-9-]{36}$/.test(id));
  return { path: `artifacts/jugglework-audio-${id}.${format}`, bytes: bytes.length,
    mime: inspectAudio(bytes, format), digest: digest(bytes) };
}

export async function publishAudio(root: string, file: AudioArtifact, bytes: Uint8Array, signal: AbortSignal) {
  const dir = join(root, "artifacts");
  check(await realpath(root) === root);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const parent = await lstat(dir, { bigint: true });
  const safe = () => {
    const current = lstatSync(dir, { bigint: true });
    return current.isDirectory() && current.ino === parent.ino && current.dev === parent.dev && realpathSync(dir) === dir;
  };
  check(safe());
  const stage = join(dir, `.${randomUUID()}.partial`);
  const handle = await open(stage, "wx", 0o600);
  try {
    const own = await handle.stat({ bigint: true });
    const ours = () => {
      const stat = lstatSync(stage, { bigint: true, throwIfNoEntry: false });
      return safe() && stat?.isFile() && stat.dev === own.dev && stat.ino === own.ino;
    };
    try {
      check(ours());
      await handle.writeFile(bytes);
      await handle.sync();
      signal.throwIfAborted();
      check(ours() && lstatSync(stage).nlink === 1);
      linkSync(stage, join(root, file.path)); // Atomic and never replaces an existing work.
    } finally { if (ours()) unlinkSync(stage); }
  } finally { await handle.close(); }
}

export async function statAudio(root: string, file: AudioArtifact) {
  check(/^artifacts\/jugglework-audio-[a-f0-9-]{36}\.(wav|mp3)$/.test(file.path));
  const path = join(root, file.path);
  const info = await lstat(path, { bigint: true });
  check(info.isFile() && info.nlink === 1n && info.size === BigInt(file.bytes) && file.bytes <= maxBytes &&
    await realpath(path) === path && (await lstat(join(root, "artifacts"))).isDirectory());
  return info;
}

export async function readAudio(root: string, file: AudioArtifact) {
  const bytes = await readWorkspaceArtifact({ workspaceRoot: root, relativePath: file.path, maxBytes,
    expectedFile: await statAudio(root, file), expectedBytes: file.bytes,
    artifactError: "invalid_audio_artifact", pathError: "invalid_audio_path" });
  check(digest(bytes) === file.digest && inspectAudio(bytes) === file.mime);
  return { bytes, contentType: file.mime };
}
