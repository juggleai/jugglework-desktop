import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32 } from "node:zlib";

// Run with node --test. The child is a disposable Electron main process, not the desktop app.
if (!process.versions.electron) {
  const { test } = await import("node:test");
  const { spawnSync } = await import("node:child_process");
  const { default: electron } = await import("electron");
  const { build } = await import("esbuild");
  test("Electron Chromium decodes local 3D references through the Node service", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jw-three-d-decoder-"));
    try {
      await build({
        entryPoints: [fileURLToPath(new URL("../../server/src/media-generation/three-d-files.ts", import.meta.url))],
        bundle: true, platform: "node", format: "esm", outfile: join(dir, "reader.mjs"),
      });
      // Under Node the electron package exports the executable path.
      assert.equal(typeof electron, "string");
      const child = spawnSync(String(electron), [fileURLToPath(import.meta.url), `--user-data-dir=${dir}`,
        "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND", dir],
      { encoding: "utf8", timeout: 45000, windowsHide: true });
      if (child.error) throw child.error;
      assert.equal(child.status, 0, child.stdout + child.stderr);
      assert.match(child.stdout, /PASS: JPEG PNG WebP/, child.stdout + child.stderr);
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
} else {
  const { app, BrowserWindow, nativeImage, webContents } = await import("electron");
  const dir = process.argv.at(-1);
  app.setPath("userData", dir);
  app.setPath("sessionData", dir);
  app.disableHardwareAcceleration();
  app.on("window-all-closed", () => {});
  async function run() {
    await app.whenReady();
    const { decodeThreeDImage } = await import("./three-d-image.mjs");
    const { readThreeDImage } = await import(pathToFileURL(join(dir, "reader.mjs")).href);
    assert.equal(typeof globalThis.Bun, "undefined");
    const bitmap = nativeImage.createFromBitmap(Buffer.alloc(160 * 128 * 4, 255), { width: 160, height: 128 });
    const webp = Buffer.from("UklGRlIAAABXRUJQVlA4IEYAAABwBgCdASqAAIAAPm02mUmkIyKhIIgAgA2JaW7hdJAAT22IvEFRz2xF4gqOe2IvEFRz2xF4gqOe2IvEE2AA/v+VgAAAAAAA", "base64");
    const png = bitmap.toPNG();
    let calls = 0;
    const decode = async bytes => { calls++; return decodeThreeDImage(bytes); };
    const lossless = Buffer.from("UklGRiIAAABXRUJQVlA4TBUAAAAvf8AfAAcQEf0PA5AQ/v9XIvqf+gcA", "base64");
    const fixtures = { "a.jpg": bitmap.toJPEG(90), "b.png": png, "c.webp": webp, "lossless.webp": lossless };
    for (const [name, data] of Object.entries(fixtures)) {
      await writeFile(join(dir, name), data);
      const saved = await readThreeDImage(dir, name, decode);
      assert.equal(Buffer.compare(saved, data), 0, name);
    }
    assert.equal(calls, 4);
    await assert.rejects(readThreeDImage(dir, "a.jpg"), /decoder_unavailable/);
    await writeFile(join(dir, "wrong.webp"), png);
    await assert.rejects(readThreeDImage(dir, "wrong.webp", decode), /invalid_3d_image/);
    assert.equal(calls, 4);

    // A well-framed PNG with a valid CRC but a corrupt compressed pixel stream.
    const corrupt = Buffer.from(png);
    const offset = corrupt.indexOf("IDAT");
    const end = offset + 4 + corrupt.readUInt32BE(offset - 4);
    corrupt.fill(0, offset + 4, end);
    corrupt.writeUInt32BE(crc32(corrupt.subarray(offset, end)), end);
    await writeFile(join(dir, "corrupt.png"), corrupt);
    await assert.rejects(readThreeDImage(dir, "corrupt.png", decode), /invalid_3d_image/);
    assert.equal(calls, 5);
    assert.equal(BrowserWindow.getAllWindows().length, 0);
    assert.equal(webContents.getAllWebContents().length, 0);
    console.log("PASS: JPEG PNG WebP", process.versions.electron);
  }
  run().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
}
