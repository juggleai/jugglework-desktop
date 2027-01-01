import { afterEach, beforeEach, expect, test } from "bun:test";
import { crc32, deflateSync } from "node:zlib";
import { rememberWorkshopOriginal, snapshotWorkshopImage } from "../src/react-app/domains/workshops/reference-image";
import { workshopImageTurn } from "../src/react-app/domains/workshops/image-turn";
import type { ComposerDraft } from "../src/app/types";

const original = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
const decoded: Blob[] = [];
let closed = 0;

// Bun has no createImageBitmap. Force a pixel decode as well as a metadata read.
beforeEach(() => {
  decoded.length = closed = 0;
  Object.defineProperty(globalThis, "createImageBitmap", {
    configurable: true,
    value: async (blob: Blob) => {
      decoded.push(blob);
      const image = new Bun.Image(await blob.arrayBuffer());
      const { width, height } = await image.metadata();
      await image.resize(1, 1).png().bytes();
      return { width, height, close() { closed++; } };
    },
  });
});

afterEach(() => {
  if (original) Object.defineProperty(globalThis, "createImageBitmap", original);
  else Reflect.deleteProperty(globalThis, "createImageBitmap");
});

function chunk(tag: string, data = Buffer.alloc(0)) {
  const bytes = Buffer.alloc(12 + data.length);
  bytes.writeUInt32BE(data.length);
  bytes.write(tag, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

function png(width = 128, height = 128, extra = Buffer.alloc(0)) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), extra,
    chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))), chunk("IEND")]);
}

// Same 128x128 static WebP fixtures as the server's reference-image checks.
const lossy = Buffer.from("UklGRlIAAABXRUJQVlA4IEYAAABwBgCdASqAAIAAPm02mUmkIyKhIIgAgA2JaW7hdJAAT22IvEFRz2xF4gqOe2IvEFRz2xF4gqOe2IvEE2AA/v+VgAAAAAAA", "base64");
const lossless = Buffer.from("UklGRiIAAABXRUJQVlA4TBUAAAAvf8AfAAcQEf0PA5AQ/v9XIvqf+gcA", "base64");

function extendedWebp(extra = Buffer.alloc(0)) {
  const header = Buffer.from("565038580a000000000000007f00007f0000", "hex");
  const bytes = Buffer.concat([lossy.subarray(0, 12), header, lossy.subarray(12), extra]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  return bytes;
}

async function jpeg(progressive: boolean) {
  return Buffer.from(await new Bun.Image(png()).jpeg({ progressive }).bytes());
}

test("先贴图后选工坊：交接压缩前原图，聊天仅收到文字，不带附件或隐藏路径", async () => {
  const original = new File([png(160, 175)], "private.png", { type: "image/png" });
  const file = new File([await jpeg(false)], "compressed.jpg", { type: "image/jpeg" });
  rememberWorkshopOriginal(file, original);
  const attachment = { id: "private-id", file, kind: "image" as const, name: file.name, size: file.size, mimeType: file.type,
    workspaceCopy: { workspaceId: "ws", path: ".opencode/private.png" }, previewUrl: "blob:private" };
  const draft: ComposerDraft = { mode: "prompt", parts: [], attachments: [attachment], text: "[attachment private-id]" };
  for (const caption of ["", "蓝色星舟"]) {
    const { image, message, syntheticText } = await workshopImageTurn(draft, caption);
    expect(await image.arrayBuffer()).toEqual(await original.arrayBuffer());
    expect(message.attachments).toEqual([]);
    expect(message.text.trim().length).toBeGreaterThan(0);
    expect(message.text.endsWith(caption)).toBe(true);
    expect(message.parts).toEqual([{ type: "text", text: message.text }]);
    expect(JSON.stringify({ message, syntheticText })).not.toMatch(/private|compressed|\.opencode|base64|blob:/);
    expect(syntheticText.startsWith("[jugglework:workshop:create:v1]\n")).toBe(true);
  }
  expect(draft.attachments[0]).toBe(attachment);
  for (const attachments of [[], [attachment, attachment], [{ ...attachment, kind: "file" as const }]]) {
    await expect(workshopImageTurn({ ...draft, attachments }, "")).rejects.toThrow();
  }
});

test("infers missing MIME, decodes the returned snapshot once and preserves the encoded bytes", async () => {
  const cases = [[png(128, 5000), "image/png"], [png(5000, 128), "image/png"],
    [await jpeg(false), "image/jpeg"], [await jpeg(true), "image/jpeg"],
    [lossy, "image/webp"], [lossless, "image/webp"], [extendedWebp(), "image/webp"]] as const;
  for (const [bytes, mime] of cases) {
    const file = new File([bytes], "no-extension");
    const result = await snapshotWorkshopImage(file);
    expect(result).not.toBe(file);
    expect(result).toBe(decoded.at(-1)!);
    expect(result.type).toBe(mime);
    expect(Buffer.from(await result.arrayBuffer())).toEqual(bytes);
  }
  expect(decoded).toHaveLength(cases.length);
  expect(closed).toBe(cases.length);
});

test("reads once and detaches from the source buffer before awaiting the decoder", async () => {
  const bytes = png();
  const source = Uint8Array.from(bytes);
  const file = new Blob([bytes], { type: "image/png" });
  let reads = 0;
  file.arrayBuffer = async () => { reads++; return source.buffer; };
  const pending = snapshotWorkshopImage(file);
  await Promise.resolve();
  source.fill(0);
  const result = await pending;
  expect(reads).toBe(1);
  expect(Buffer.from(await result.arrayBuffer())).toEqual(bytes);
});

test("accepts exactly 6 MiB, rejects larger files before reading and detects changed size", async () => {
  const max = 6 * 1024 * 1024;
  const exact = png(128, 128, chunk("paDd", Buffer.alloc(max - png().length - 12)));
  const result = await snapshotWorkshopImage(new Blob([exact], { type: "image/png" }));
  expect(result.size).toBe(max);
  const oversized = new Blob([exact, "!"]);
  let read = false;
  oversized.arrayBuffer = async () => { read = true; return new ArrayBuffer(0); };
  await expect(snapshotWorkshopImage(oversized)).rejects.toThrow();
  expect(read).toBe(false);
  const changed = new Blob([png()]);
  changed.arrayBuffer = () => result.arrayBuffer();
  await expect(snapshotWorkshopImage(changed)).rejects.toThrow();
  expect(decoded).toHaveLength(1);
});

test("rejects unsupported signatures and conflicting MIME before decoding", async () => {
  for (const file of [new Blob(), new Blob(["GIF89a......"]), new Blob(["<svg></svg>!"], { type: "image/png" }),
    new Blob([png()], { type: "image/jpeg" }), new Blob([lossy], { type: "application/octet-stream" })]) {
    await expect(snapshotWorkshopImage(file)).rejects.toThrow();
  }
  expect(decoded).toHaveLength(0);
});

test("checks both axes, JPEG frame and WebP canvas and frame before decoding", async () => {
  const hugeJpeg = await jpeg(true);
  const sof = hugeJpeg.indexOf(Buffer.from([0xff, 0xc2]));
  expect(sof).toBeGreaterThan(0);
  hugeJpeg.writeUInt16BE(65535, sof + 5);
  const hugeVp8 = Buffer.from(lossy);
  hugeVp8.writeUInt16LE(5001, 26);
  const hugeVp8l = Buffer.from(lossless);
  hugeVp8l.writeUInt32LE((5000 << 14) | 127, 21);
  const mismatch = extendedWebp();
  mismatch.writeUIntLE(255, 24, 3);
  for (const bytes of [png(127), png(128, 127), png(5001), png(128, 5001), hugeJpeg, hugeVp8, hugeVp8l, mismatch]) {
    await expect(snapshotWorkshopImage(new Blob([bytes]))).rejects.toThrow();
  }
  expect(decoded).toHaveLength(0);
});

test("rejects APNG and WebP animation markers, including chunks after a static frame", async () => {
  const animated = extendedWebp();
  animated[20] = 2;
  for (const bytes of [animated, ...["ANIM", "ANMF"].map(tag => extendedWebp(Buffer.from(tag + "\0\0\0\0"))),
    ...["acTL", "fcTL", "fdAT"].map(tag => png(128, 128, chunk(tag, Buffer.alloc(8))))]) {
    await expect(snapshotWorkshopImage(new Blob([bytes]))).rejects.toThrow();
  }
  expect(decoded).toHaveLength(0);
});

test("rejects bad CRC, malformed chunk lengths, missing data, extra frames and truncation before decoding", async () => {
  const badCrc = png();
  badCrc[badCrc.length - 13] ^= 1;
  const noPixels = Buffer.concat([png().subarray(0, 33), chunk("IEND")]);
  const brokenRiff = Buffer.from(lossy);
  brokenRiff.writeUInt32LE(0xffff, 16);
  const jpg = await jpeg(false);
  for (const bytes of [badCrc, noPixels, brokenRiff, extendedWebp(lossy.subarray(12)), Buffer.concat([jpg, jpg]),
    jpg.subarray(0, -1), png().subarray(0, -1), lossless.subarray(0, -1)]) {
    await expect(snapshotWorkshopImage(new Blob([bytes]))).rejects.toThrow();
  }
  expect(decoded).toHaveLength(0);
});

test("fails on corrupt pixel data even with a valid container and CRC", async () => {
  const bytes = Buffer.concat([png().subarray(0, 33), chunk("IDAT", Buffer.alloc(20)), chunk("IEND")]);
  await expect(snapshotWorkshopImage(new Blob([bytes]))).rejects.toThrow();
  expect(decoded).toHaveLength(1);
});

test("closes a mismatched bitmap and fails closed without a decoder", async () => {
  const file = new Blob([png(128, 256)]);
  Object.defineProperty(globalThis, "createImageBitmap", {
    configurable: true, value: async () => ({ width: 256, height: 128, close() { closed++; } }),
  });
  await expect(snapshotWorkshopImage(file)).rejects.toThrow();
  expect(closed).toBe(1);
  Reflect.deleteProperty(globalThis, "createImageBitmap");
  await expect(snapshotWorkshopImage(file)).rejects.toThrow();
});
