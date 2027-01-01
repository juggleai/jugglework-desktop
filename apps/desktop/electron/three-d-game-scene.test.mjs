import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const local = path => fileURLToPath(new URL(path, import.meta.url));

if (!process.versions.electron) {
  const { test } = await import("node:test");
  const { spawnSync } = await import("node:child_process");
  // In Node the package exports the executable path, not Electron's in-process API.
  const { default: electron } = /** @type {{default: unknown}} */ (await import("electron"));
  assert.ok(typeof electron === "string");
  const { build } = await import("esbuild");
  test("offline 星舟: edited GLB and eight sprite directions in the JuggleGame sandbox", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jw-3d-game-"));
    try {
      const domain = local("../../app/src/react-app/domains/three-d/");
      await build({ bundle: true, platform: "browser", format: "iife", globalName: "stage",
        stdin: { resolveDir: domain, contents: `export { createSampleGlb } from './sample';
          export { mountViewer } from './viewer'; export { original } from './edits';
          export { gameAssetPlan } from './assets-config';` },
        outfile: join(dir, "viewer.js") });
      await writeFile(join(dir, "viewer.html"), `<!doctype html><meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; script-src 'self'; connect-src 'none'; img-src blob:">
        <canvas width="320" height="240"></canvas><script src="viewer.js"></script>`);
      await build({ entryPoints: [local("./test-support/three-d-game-scene.mjs")], bundle: true, format: "esm",
        nodePaths: [local("../../app/node_modules")], platform: "browser", minify: true, outfile: join(dir, "scene.mjs") });
      // Use the same real store for stdio imports and the runtime's utility process, without installing anything.
      await build({ entryPoints: [local("../../../modules/juggleGame/service.mjs")], bundle: true,
        platform: "node", format: "esm", outfile: join(dir, "service.mjs") });
      // Chromium helpers can briefly outlive the test and lock their cwd on Windows.
      const result = spawnSync(electron, [fileURLToPath(import.meta.url), `--user-data-dir=${join(dir, "profile")}`,
        "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND", "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader", dir], { cwd: tmpdir(), encoding: "utf8", windowsHide: true, timeout: 150000,
        env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: dir, TMP: dir, HOME: dir,
          USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir } });
      if (result.error) throw new Error(result.stdout + result.stderr, { cause: result.error });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /game scene passed/);
      console.log(result.stdout.trim());
    } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5 }); }
  });
} else {
  const { app, BrowserWindow, WebContentsView } = await import("electron");
  const dir = process.argv.at(-1);
  app.setPath("userData", join(dir, "profile"));
  app.on("window-all-closed", () => {});
  const blocked = [];
  globalThis.fetch = () => { blocked.push("main fetch"); throw new Error("Network disabled"); };

  async function exportSample(stage) {
    const viewer = await stage.mountViewer(document.querySelector("canvas"), stage.createSampleGlb(),
      new AbortController().signal, () => { throw new Error("Viewer context lost"); });
    try {
      viewer.edit({ ...stage.original, ry: 23, surfaces: { 0: { color: "#16ee42" } } });
      const glb = new Uint8Array(viewer.editedGlb());
      const sheet = await viewer.sheet("sprites", 128);
      const png = new Uint8Array(await sheet.arrayBuffer());
      const image = await createImageBitmap(sheet);
      const ctx = new OffscreenCanvas(512, 256).getContext("2d", { willReadFrequently: true });
      ctx.drawImage(image, 0, 0);
      image.close();
      const tiles = Array.from({ length: 8 }, (_, i) => ctx.getImageData(i % 4 * 128, (i >> 2) * 128, 128, 128).data);
      return { tiles, plan: stage.gameAssetPlan("both", 128, { glb, png }) };
    } finally { viewer.dispose(); }
  }

  // Hidden WebContentsViews don't reliably receive native input. Dispatch to the
  // document, never focus a desktop window or call the game's handler directly.
  function pressAndRead(key) {
    for (const type of ["keydown", "keyup"]) {
      document.body.dispatchEvent(new KeyboardEvent(type, { key, code: "Key" + key.toUpperCase(), bubbles: true }));
    }
    const gl = /** @type {HTMLCanvasElement} */ (document.querySelector("#model")).getContext("webgl2");
    const model = new Uint8Array(128 * 128 * 4);
    gl.readPixels(0, 0, 128, 128, gl.RGBA, gl.UNSIGNED_BYTE, model);
    const sprite = /** @type {HTMLCanvasElement} */ (document.querySelector("#sprite")).getContext("2d").getImageData(0, 0, 128, 128).data;
    return { direction: document.body.dataset.direction, model, sprite };
  }

  async function checkScene(contents, tiles) {
    const run = expression => contents.executeJavaScript(expression);
    assert.equal(await run("typeof require === 'undefined' && typeof process === 'undefined'"), true);
    const info = await run("window.ready");
    assert.equal(info.color, "16ee42");
    assert.ok(Math.abs(info.rotation - 23 * Math.PI / 180) < 1e-6);
    assert.deepEqual(info.sheet, [512, 256]);
    assert.equal(info.frames, 8);
    const seen = { model: [], sprite: [] };
    for (const [key, index] of Object.entries({ d: 2, q: 7, x: 4, e: 1, a: 6, c: 3, w: 0, z: 5 })) {
      const { direction, ...frame } = await run(`(${pressAndRead.toString()})('${key}')`);
      assert.equal(direction, String(index * 45), `Wrong direction for ${key}`);
      assert.ok(Buffer.from(frame.sprite).equals(Buffer.from(tiles[index])), `Wrong sprite crop for ${key}`);
      for (const [kind, pixels] of Object.entries(frame)) {
        let green = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i + 3] > 128 && pixels[i + 1] > 2 * Math.max(pixels[i], pixels[i + 2])) green++;
        }
        assert.ok(green > 150, `${kind} ${key}: only ${green} edited hull pixels`);
        const bytes = Buffer.from(pixels);
        assert.ok(!seen[kind].some(previous => previous.equals(bytes)), `Repeated ${kind} for ${key}`);
        seen[kind].push(bytes);
      }
    }
    // A same-origin GET would be served locally if the runtime's connect-src ever relaxed.
    const policy = await run(`new Promise((resolve, reject) => {
      document.addEventListener('securitypolicyviolation', e => resolve(e.originalPolicy), { once: true });
      fetch('/index.html').then(() => reject(Error('Unexpected fetch permission')), () => {});
      setTimeout(() => reject(Error('Missing CSP violation')), 2000);
    })`);
    assert.match(policy, /(?:^|;)\s*connect-src 'none'\s*(?:;|$)/);
  }

  async function exercise() {
    const { createJuggleGameRuntime } = await import("./juggleGameRuntime.mjs");
    const { requestJuggleGameService } = await import("./juggleGameService.mjs");
    const { createGameAssetImport } = await import("./game-asset-import.mjs");
    const root = join(dir, "workspace"), servicePath = join(dir, "service.mjs");
    await mkdir(root);
    const workspaceId = randomUUID(), lease = randomUUID();
    const { project } = await requestJuggleGameService(servicePath, root, { kind: "remix", title: "星舟" });
    const resolveInstalledService = async () => ({ servicePath });
    const bridge = createGameAssetImport({ authorize: async () => true,
      resolveGame: async workspaceId => ({ id: workspaceId, path: root, gameProjectId: project.id }),
      resolveInstalledService });
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true,
      nodeIntegration: false, backgroundThrottling: false, spellcheck: false } });
    const runtime = createJuggleGameRuntime({ getWindow: () => win, resolveWorkspace: async () => root,
      downloadedOnly: true, resolveInstalledService });
    try {
      win.webContents.session.webRequest.onBeforeRequest(({ url }, reply) => {
        const cancel = !/^(file:|blob:|data:)/.test(url);
        if (cancel) blocked.push("viewer network");
        reply({ cancel });
      });
      await win.loadFile(join(dir, "viewer.html"));
      const { tiles, plan } = await win.webContents.executeJavaScript(`(${exportSample.toString()})(stage)`);
      const receipt = await bridge.request({ id: "juggle3d", version: "2.0.0" }, { kind: "import", workspaceId,
        projectId: project.id, revision: project.revision, ...plan });
      assert.ok("folder" in receipt);
      const { folder, revision } = receipt;
      assert.match(folder, /^assets\/juggle3d\/[\w-]+$/);
      assert.notEqual(revision, project.revision);
      await runtime.open(workspaceId, lease);
      runtime.layout(lease, { x: 0, y: 0, width: 320, height: 240 });
      await runtime.act(lease, { kind: "write", id: project.id, revision, files: [
        { name: "index.html", content: `<!doctype html><meta charset="utf-8"><canvas id="model" width="128" height="128"></canvas>
          <canvas id="sprite" width="128" height="128"></canvas><script type="module" src="game.mjs"></script>` },
        { name: "game.mjs", content: `import {modelBytes,sprites,spriteUrl} from './${folder}/asset.mjs';
          import {start} from './scene.mjs'; window.ready = start(modelBytes,sprites,spriteUrl);` },
        { name: "scene.mjs", content: await readFile(join(dir, "scene.mjs"), "utf8") },
      ] });
      const [preview] = win.contentView.children;
      assert.ok(preview instanceof WebContentsView);
      const contents = preview.webContents;
      assert.equal(contents.getURL(), `https://${project.id}.jugglegame.invalid/index.html`);
      await checkScene(contents, tiles);
      assert.deepEqual(blocked, []);
      console.log("game scene passed: edited GLB, 8 unique WebGL views, 8 matching sprite crops, connect-src 'none'");
    } finally {
      await Promise.all([runtime.drain(), bridge.drain()]);
      win.destroy();
    }
  }
  void app.whenReady().then(exercise).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
}
