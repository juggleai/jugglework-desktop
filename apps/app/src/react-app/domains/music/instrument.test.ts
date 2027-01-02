// @ts-ignore -- Colocated tests execute in Bun.
import { expect, test } from "bun:test";
import { encodeWav, renderArrangement, type Arrangement } from "./instrument";

const base: Arrangement = { seed: 937, variant: 0, title: "晚潮", bpm: 80 };

test("八小节立体声，有声无削波，WAV 的声道、帧数和音频对应试听", async () => {
  const clip = await renderArrangement(base);
  const { left, right, rate } = clip;
  expect(clip.duration).toBe(24);
  expect(left.length).toBe(24 * rate);
  expect(right.length).toBe(left.length);
  let peak = 0, difference = 0;
  for (let i = 0; i < left.length; i++) {
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    difference += Math.abs(left[i] - right[i]);
  }
  expect(peak).toBeGreaterThan(.2);
  expect(peak).toBeLessThan(.89);
  expect(difference / left.length).toBeGreaterThan(.001);
  const bytes = encodeWav(clip);
  const view = new DataView(bytes);
  const text = (i: number, n: number) => new TextDecoder().decode(bytes.slice(i, i + n));
  expect(text(0, 4)).toBe("RIFF");
  expect(text(8, 8)).toBe("WAVEfmt ");
  expect(text(36, 4)).toBe("data");
  expect(view.getUint32(4, true)).toBe(bytes.byteLength - 8);
  expect(view.getUint32(40, true)).toBe(left.length * 4);
  expect(bytes.byteLength).toBe(44 + left.length * 4);
  expect([20, 22, 32, 34].map(i => view.getUint16(i, true))).toEqual([1, 2, 4, 16]);
  expect(view.getUint32(24, true)).toBe(24000);
  expect(view.getUint32(28, true)).toBe(96000);
  for (let i = 2345; i < left.length; i += 17777) {
    expect(view.getInt16(44 + i * 4, true) / 32767).toBeCloseTo(left[i], 4);
    expect(view.getInt16(46 + i * 4, true) / 32767).toBeCloseTo(right[i], 4);
  }
}, 15000);

test("同种子可复现，改名不影响音频，种子与配器均可改变乐段", async () => {
  const input = { ...base, seed: 42, bpm: 130 };
  const sample = async (a: Arrangement) => {
    const clip = await renderArrangement(a);
    expect(clip.duration).toBeCloseTo(32 * 60 / 130, 4);
    return Buffer.from(clip.left.buffer);
  };
  const reference = await sample(input);
  expect(reference.equals(await sample({ ...input, title: "new" }))).toBe(true);
  expect(reference.equals(await sample({ ...input, seed: 51 }))).toBe(false);
  expect(reference.equals(await sample({ ...input, variant: 1 }))).toBe(false);
}, 20000);

test("限制速度和分配长度，合成可以中断", async () => {
  for (const [bpm, actual] of [[0, 70], [999, 130], [NaN, 80]]) {
    const clip = await renderArrangement({ ...base, variant: 1, bpm });
    expect(clip.bpm).toBe(actual);
    expect(clip.left.length).toBe(Math.round(32 * 60 * clip.rate / actual));
  }
  const controller = new AbortController();
  const pending = renderArrangement(base, controller.signal);
  controller.abort(new Error("cancelled"));
  await expect(pending).rejects.toThrow("cancelled");
}, 20000);
