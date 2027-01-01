import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { parseThreeDSourceImage, publishGlb, readThreeDImage, validateThreeDImage } from "./three-d-files.js";

let sandbox: string, root: string, dir: string, job: string;
beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "jw-3d-"));
  root = join(sandbox, "workspace");
  await mkdir(root);
  dir = join(root, "artifacts");
  job = `3d_${randomUUID()}`;
});
afterEach(async () => { await rm(sandbox, { recursive: true, force: true }); });

function chunk(tag: string, data = Buffer.alloc(0)) {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  result.write(tag, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

// Grayscale PNG with optional ancillary padding for exact byte-limit tests.
function png(width = 128, height = 128, size?: number) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const parts = [Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))), chunk("IEND")];
  if (size) parts.splice(2, 0, chunk("paDd", Buffer.alloc(size - Buffer.concat(parts).length - 12)));
  return Buffer.concat(parts);
}

// Black 128 x 128 fixtures: progressive JPEG and lossy WebP.
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wgARCACAAIADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAGfAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB/8QAFBABAAAAAAAAAAAAAAAAAAAAgP/aAAgBAQABBQIAf//EABQRAQAAAAAAAAAAAAAAAAAAAGD/2gAIAQMBAT8BAf/EABQRAQAAAAAAAAAAAAAAAAAAAGD/2gAIAQIBAT8BAf/EABQQAQAAAAAAAAAAAAAAAAAAAID/2gAIAQEABj8CAH//xAAUEAEAAAAAAAAAAAAAAAAAAACA/9oACAEBAAE/IQB//9oADAMBAAIAAwAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/xAAUEQEAAAAAAAAAAAAAAAAAAABg/9oACAEDAQE/EAH/xAAUEQEAAAAAAAAAAAAAAAAAAABg/9oACAECAQE/EAH/xAAUEAEAAAAAAAAAAAAAAAAAAACA/9oACAEBAAE/EAB//9k=", "base64");
const webp = Buffer.from("UklGRlIAAABXRUJQVlA4IEYAAABwBgCdASqAAIAAPm02mUmkIyKhIIgAgA2JaW7hdJAAT22IvEFRz2xF4gqOe2IvEFRz2xF4gqOe2IvEE2AA/v+VgAAAAAAA", "base64");
const lossless = Buffer.from("UklGRiIAAABXRUJQVlA4TBUAAAAvf8AfAAcQEf0PA5AQ/v9XIvqf+gcA", "base64");

function extendedWebp(frame: Buffer) {
  const header = Buffer.from("565038580a000000000000007f00007f0000", "hex");
  const data = Buffer.concat([frame.subarray(0, 12), header, frame.subarray(12)]);
  data.writeUInt32LE(data.length - 8, 4);
  return data;
}

describe("workshop reference bytes", () => {
  test("requires canonical padded base64, including zero pad bits, before decoding pixels", () => {
    const parse = (base64: string) => parseThreeDSourceImage({ mime: "image/png", base64 });
    for (const value of ["", "YQ", "YQ=", "YR==", "YWJ=", "YQ======", "YQ==YQ==", "Y Q=", "YQ==\r\n  ",
      "_w==", "-w==", "data:image/png;base64,YQ=="]) expect(() => parse(value)).toThrow("invalid_3d_image");
    for (const value of ["YQ==", "YWI=", "YWJj", "/w==", "+w=="]) expect(parse(value).bytes.toString("base64")).toBe(value);
  });

  test("shares static format and dimension checks, accepts exactly 6 MiB and rejects one extra byte", async () => {
    const max = 6 * 1024 * 1024;
    const parse = (bytes: Buffer) => parseThreeDSourceImage({ mime: "image/png", base64: bytes.toString("base64") });
    const animated = Buffer.concat([png().subarray(0, 33), chunk("acTL", Buffer.alloc(8)), png().subarray(33)]);
    let decodes = 0;
    const decode = async () => { decodes++; return { format: "png", width: 128, height: 128 }; };
    for (const invalid of [animated, jpeg, png(127, 128), png(128, 5001)]) {
      const { bytes, format } = parse(invalid);
      await expect(validateThreeDImage(bytes, format, decode)).rejects.toThrow("invalid_3d_image");
    }
    expect(decodes).toBe(0);
    expect(() => parse(png(128, 128, max + 1))).toThrow("invalid_3d_image");
    const { bytes, format } = parse(png(128, 128, max));
    expect((await validateThreeDImage(bytes, format, decode)).byteLength).toBe(max);
    expect(decodes).toBe(1);
    expect(await readdir(root)).toEqual([]);
  });
});

describe("readThreeDImage", () => {
  test("uses the supplied decoder once and returns only the original file bytes", async () => {
    for (const [format, data] of [["jpeg", jpeg], ["png", png()], ["webp", webp], ["webp", lossless],
      ["webp", extendedWebp(webp)]] as const) {
      const name = `ref.${format}`;
      await writeFile(join(root, name), data);
      let calls = 0;
      const saved = await readThreeDImage(root, name, async bytes => {
        calls++;
        expect(Buffer.compare(bytes, data)).toBe(0);
        bytes.fill(0);
        return { format, width: 128, height: 128 };
      });
      expect(calls).toBe(1);
      expect(Buffer.compare(saved, data)).toBe(0);
      const inline = parseThreeDSourceImage({ mime: `image/${format}`, base64: data.toString("base64") });
      const upload = await validateThreeDImage(inline.bytes, inline.format, async bytes => {
        bytes.fill(0);
        return { format, width: 128, height: 128 };
      });
      expect(Buffer.compare(upload, data)).toBe(0);
    }
  });

  test("rejects conflicting decoder results and masks decoder errors", async () => {
    await writeFile(join(root, "ref.png"), png(128, 256));
    for (const result of [{ format: "jpeg", width: 128, height: 256 }, { format: "png", width: 128, height: 255 },
      { format: "png", width: 256, height: 128 }, { format: "png", width: NaN, height: 256 }]) {
      await expect(readThreeDImage(root, "ref.png", async () => result)).rejects.toThrow(/^invalid_3d_image$/);
    }
    await expect(readThreeDImage(root, "ref.png", async () => { throw new Error("codec details"); }))
      .rejects.toThrow(/^invalid_3d_image$/);
  });

  test("rejects excessive dimensions, malformed containers and spoofing before decoding", async () => {
    const hugeJpeg = Buffer.from(jpeg);
    hugeJpeg.writeUInt16BE(65535, jpeg.indexOf(Buffer.from([0xff, 0xc2])) + 5);
    const hugeVp8 = Buffer.from(webp);
    hugeVp8.writeUInt16LE(5001, 26);
    const hugeVp8l = Buffer.from(lossless);
    hugeVp8l.writeUInt32LE((5000 << 14) | 127, 21);
    const wrongCanvas = extendedWebp(webp);
    wrongCanvas.writeUIntLE(255, 24, 3);
    const badCrc = png();
    badCrc[badCrc.length - 13] ^= 1;
    const noPixels = Buffer.concat([png().subarray(0, 33), chunk("IEND")]);
    const invalidRiff = Buffer.from(webp);
    invalidRiff.writeUInt32LE(0xffff, 16);
    let calls = 0;
    for (const [ext, data] of [["png", png(127, 128)], ["png", png(128, 5001)], ["png", badCrc], ["png", noPixels],
      ["png", jpeg], ["jpg", png()], ["jpg", hugeJpeg], ["jpg", jpeg.subarray(0, -1)], ["webp", invalidRiff],
      ["webp", hugeVp8], ["webp", hugeVp8l], ["webp", extendedWebp(hugeVp8)], ["webp", wrongCanvas],
      ["webp", webp.subarray(0, -4)], ["png", png(128, 128, 6 * 1024 * 1024 + 1)]] as const) {
      const name = `ref.${ext}`;
      await writeFile(join(root, name), data);
      await expect(readThreeDImage(root, name, async () => {
        calls++;
        return { format: ext, width: 128, height: 128 };
      })).rejects.toThrow("invalid_3d_image");
    }
    expect(calls).toBe(0);
  });

  const hasDecoder = "Image" in Bun;
  test.skipIf(hasDecoder)("fails closed on runtimes without a native decoder", async () => {
    await writeFile(join(root, "ref.png"), png());
    await expect(readThreeDImage(root, "ref.png")).rejects.toThrow("3d_image_decoder_unavailable");
  });

  test.skipIf(!hasDecoder)("returns original encoded bytes, including both dimension limits", async () => {
    await mkdir(join(root, "参考图"));
    for (const [name, data] of [["a.JPG", jpeg], ["b.jpeg", jpeg], ["c.webp", webp], ["d.png", png(5000, 128)], ["e.PNG", png(128, 5000)]] as const) {
      await writeFile(join(root, "参考图", name), data);
      expect(Buffer.compare(await readThreeDImage(root, `参考图/${name}`), data)).toBe(0);
    }
  });

  test.skipIf(!hasDecoder)("rejects incorrect signatures, mismatched formats, truncation and corrupt pixel data", async () => {
    const broken = Buffer.concat([png().subarray(0, 33), chunk("IDAT", Buffer.alloc(20)), chunk("IEND")]);
    for (const [name, bytes] of [["a.png", Buffer.from("not a png")], ["b.png", jpeg], ["c.jpg", jpeg.subarray(0, -2)],
      ["d.webp", webp.subarray(0, 40)], ["e.png", broken], ["f.png", png().subarray(0, 33)], ["g.gif", png()]] as const) {
      await writeFile(join(root, name), bytes);
      await expect(readThreeDImage(root, name)).rejects.toThrow();
    }
  });

  test.skipIf(!hasDecoder)("checks both axes independently and caps encoded files at exactly 6 MiB", async () => {
    const file = join(root, "ref.png");
    const max = 6 * 1024 * 1024;
    await writeFile(file, png(128, 128, max));
    expect((await readThreeDImage(root, "ref.png")).byteLength).toBe(max);
    for (const data of [png(128, 128, max + 1), png(127, 128), png(128, 127), png(5001, 128), png(128, 5001)]) {
      await writeFile(file, data);
      await expect(readThreeDImage(root, "ref.png")).rejects.toThrow();
    }
  });

  test("rejects absolute, traversal, stream, hidden and sensitive paths even with valid images", async () => {
    await mkdir(join(root, ".hidden"));
    for (const name of [".hidden/ref.png", ".env.png", "credentials.png", "id_rsa.png", "ref.png"]) {
      await writeFile(join(root, name), png());
    }
    await writeFile(join(sandbox, "ref.png"), png());
    for (const path of [join(root, "ref.png"), "../ref.png", "..\\ref.png", "a/../ref.png", "C:ref.png", "x:ref.png",
      ".hidden/ref.png", ".hidden\\ref.png", ".env.png", "credentials.png", "id_rsa.png"]) {
      await expect(readThreeDImage(root, path)).rejects.toThrow("invalid_3d_image_path");
    }
  });

  test.skipIf(!hasDecoder)("rejects directory aliases and hard links", async () => {
    const hidden = join(root, ".hidden");
    await mkdir(hidden);
    await writeFile(join(hidden, "ref.png"), png());
    await symlink(hidden, join(root, "alias"), "junction");
    await expect(readThreeDImage(root, "alias/ref.png")).rejects.toThrow();
    await mkdir(join(sandbox, "outside"));
    await writeFile(join(sandbox, "outside", "ref.png"), png());
    await symlink(join(sandbox, "outside"), join(root, "redirect"), "junction");
    await expect(readThreeDImage(root, "redirect/ref.png")).rejects.toThrow();
    await link(join(hidden, "ref.png"), join(root, "ref.png"));
    await expect(readThreeDImage(root, "ref.png")).rejects.toThrow();
  });
});

function glb(generator: string) {
  const json = JSON.stringify({ asset: { version: "2.0", generator } });
  const body = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
  const header = Buffer.alloc(20);
  header.write("glTF");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + body.length, 8);
  header.writeUInt32LE(body.length, 12);
  header.write("JSON", 16);
  return Buffer.concat([header, body]);
}

describe("publishGlb", () => {
  test("publishes complete bytes and reuses an existing identical file without rewriting", async () => {
    const data = glb("first");
    const result = await publishGlb(root, job, data);
    expect(result).toEqual({ path: `artifacts/${job}.glb`, mimeType: "model/gltf-binary", bytes: data.length });
    const file = join(root, result.path);
    const before = await lstat(file);
    expect(await publishGlb(root, job, new Uint8Array(data))).toEqual(result);
    expect((await lstat(file)).ino).toBe(before.ino);
    await expect(publishGlb(root, job, glb("other"))).rejects.toThrow();
    await expect(publishGlb(root, job, glb("longer input"))).rejects.toThrow();
    expect(await readFile(file)).toEqual(data);
    expect(await readdir(dir)).toEqual([`${job}.glb`]);
  });

  test("recovers after interruption between exclusive publication and staging cleanup", async () => {
    await mkdir(dir);
    const target = join(dir, `${job}.glb`);
    const data = glb("restart");
    await writeFile(target, data);
    await link(target, join(dir, `.${job}.${randomUUID()}.partial`));
    expect((await publishGlb(root, job, data)).bytes).toBe(data.length);
    expect(await readdir(dir)).toEqual([`${job}.glb`]);
    expect(await readFile(target)).toEqual(data);
  });

  test("racing publishers agree on exactly one content and leave no stages", async () => {
    const inputs = [glb("a"), glb("b"), glb("a"), glb("b")];
    const results = await Promise.allSettled(inputs.map(bytes => publishGlb(root, job, bytes)));
    const saved = await readFile(join(dir, `${job}.glb`));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(2);
    results.forEach((r, i) => expect(r.status).toBe(saved.equals(inputs[i]) ? "fulfilled" : "rejected"));
    expect(await readdir(dir)).toEqual([`${job}.glb`]);
  });

  test("rejects invalid job IDs before creating any directory", async () => {
    for (const id of ["../escape", `3d_..\\${job}`, randomUUID(), `${job}:stream`, `${job}/x`, "3d_foo"]) {
      await expect(publishGlb(root, id, glb("a"))).rejects.toThrow("invalid_3d_job_id");
    }
    expect(await readdir(root)).toEqual([]);
  });

  test("refuses redirected artifacts directories and existing hard-linked targets", async () => {
    const outside = join(sandbox, "outside");
    await mkdir(outside);
    await symlink(outside, dir, "junction");
    const data = glb("a");
    await expect(publishGlb(root, job, data)).rejects.toThrow();
    expect(await readdir(outside)).toEqual([]);
    await rm(dir, { recursive: true });
    await mkdir(dir);
    const file = join(outside, "original.glb");
    await writeFile(file, data);
    await link(file, join(dir, `${job}.glb`));
    await expect(publishGlb(root, job, data)).rejects.toThrow();
    expect(await readFile(file)).toEqual(data);
  });

  test("refuses a directory junction in place of the final GLB", async () => {
    const outside = join(sandbox, "other");
    await mkdir(outside);
    await mkdir(dir);
    await symlink(outside, join(dir, `${job}.glb`), "junction");
    await expect(publishGlb(root, job, glb("a"))).rejects.toThrow();
    expect(await readdir(outside)).toEqual([]);
    expect((await lstat(join(dir, `${job}.glb`))).isSymbolicLink()).toBe(true);
  });

  // Creating a file symlink requires additional privileges on Windows.
  test.skipIf(process.platform === "win32")("does not follow file symlinks for reads or restart recovery", async () => {
    await mkdir(dir);
    for (const [name, data] of [["ref.png", png()], [`${job}.glb`, glb("a")]] as const) {
      await writeFile(join(sandbox, name), data);
      await symlink(join(sandbox, name), join(dir, name), "file");
    }
    await expect(readThreeDImage(root, "artifacts/ref.png")).rejects.toThrow();
    await expect(publishGlb(root, job, glb("a"))).rejects.toThrow();
    expect(await readFile(join(sandbox, `${job}.glb`))).toEqual(glb("a"));
  });
});
