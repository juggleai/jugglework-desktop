import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// A disposable Chromium renderer, no real workspace, network or user profile.
if (!process.versions.electron) {
  const { test } = await import("node:test");
  const { spawnSync } = await import("node:child_process");
  const { default: electron } = await import("electron");
  const { build } = await import("esbuild");
  test("offline GLB viewer: embedded texture, framing, transparent export and cleanup", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jw-glb-render-"));
    try {
      await build({ entryPoints: [fileURLToPath(new URL("../../app/src/react-app/domains/three-d/viewer.ts", import.meta.url))],
        platform: "browser", bundle: true, format: "iife", globalName: "stage", outfile: join(dir, "viewer.js") });
      await writeFile(join(dir, "index.html"), `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; connect-src blob:; img-src blob:"><canvas width="320" height="240"></canvas><script src="viewer.js"></script>`);
      const result = spawnSync(electron, [fileURLToPath(import.meta.url), `--user-data-dir=${dir}`, "--disable-background-networking",
        "--host-resolver-rules=MAP * ~NOTFOUND", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", dir],
        { encoding: "utf8", timeout: 45000, windowsHide: true });
      if (result.error) throw result.error;
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /GLB check passed/);
    } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5 }); }
  });
} else {
  const { app, BrowserWindow } = await import("electron");
  const dir = process.argv.at(-1);
  app.setPath("userData", dir);
  async function exercise() {
    const canvas = document.querySelector("canvas");
    canvas.style.width = "320px";
    canvas.style.height = "240px";
    // One textured triangle translated off the origin to exercise auto-framing.
    const paint = new OffscreenCanvas(4, 4);
    const brush = paint.getContext("2d");
    brush.fillStyle = "#db2513"; brush.fillRect(0, 0, 4, 4);
    const png = await (await paint.convertToBlob()).arrayBuffer();
    const positions = new Float32Array([8, 2, 0, 10, 2, 0, 9, 4, 0]);
    const uv = new Float32Array([0, 0, 1, 0, 0.5, 1]);
    const length = 60 + png.byteLength;
    const doc = { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
      images: [{ bufferView: 2, mimeType: "image/png" }], textures: [{ source: 0 }],
      materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0 } }],
      buffers: [{ byteLength: length }], bufferViews: [{ buffer: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 24 },
        { buffer: 0, byteOffset: 60, byteLength: png.byteLength }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [8, 2, 0], max: [10, 4, 0] },
        { bufferView: 1, componentType: 5126, count: 3, type: "VEC2" }] };
    const json = JSON.stringify(doc), padded = (json.length + 3) & ~3, bin = (length + 3) & ~3;
    const data = new ArrayBuffer(28 + padded + bin);
    new Uint32Array(data, 0, 5).set([0x46546c67, 2, data.byteLength, padded, 0x4e4f534a]);
    new Uint8Array(data, 20, padded).set(new TextEncoder().encode(json.padEnd(padded)));
    new Uint32Array(data, 20 + padded, 2).set([bin, 0x004e4942]);
    new Float32Array(data, 28 + padded, 15).set([...positions, ...uv]);
    new Uint8Array(data, 88 + padded).set(new Uint8Array(png));
    let lost = false;
    const viewer = await stage.mountViewer(canvas, data, new AbortController().signal, () => { lost = true; });
    async function sample() {
      const bitmap = await createImageBitmap(await viewer.png());
      const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      bitmap.close();
      let filled = 0, red = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 127) filled++;
        if (data[i] > 2 * data[i + 1] && data[i] > 80) red++;
      }
      return { filled, red, corner: data[3] };
    }
    viewer.view("front"); const front = await sample();
    const thumbnail = viewer.thumbnail();
    viewer.view("side"); const side = await sample();
    viewer.view("reset"); viewer.wireframe(true); const wire = await sample();
    viewer.spin(true); viewer.spin(false);
    const gl = canvas.getContext("webgl2");
    viewer.dispose(); viewer.dispose();
    return { front, side, wire, triangles: viewer.triangles, materials: viewer.materials, thumbnail, lost, released: gl.isContextLost() };
  }
  void app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
    const network = [];
    win.webContents.session.webRequest.onBeforeRequest(({ url }, callback) => {
      if (/^https?:/.test(url)) { network.push(url); callback({ cancel: true }); }
      else callback({});
    });
    await win.loadFile(join(dir, "index.html"));
    const result = await win.webContents.executeJavaScript(`(${exercise.toString()})()`);
    assert.deepEqual(network, []);
    assert.equal(result.triangles, 1);
    assert.equal(result.materials, 1);
    assert.match(result.thumbnail, /^data:image\/png;base64,iVBOR/);
    assert.equal(result.front.corner, 0);
    assert.ok(result.front.red > 1000, JSON.stringify(result));
    assert.ok(result.side.filled < result.front.filled / 10, JSON.stringify(result));
    assert.ok(result.wire.filled > 0 && result.wire.filled < result.front.filled / 2, JSON.stringify(result));
    assert.equal(result.lost, false);
    assert.equal(result.released, true);
    console.log("GLB check passed", result);
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
}
