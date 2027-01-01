import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { mainProcessFetchBody, mainProcessFetchResponse } from "./main-fetch.mjs";
import { registerWorkshopScheme } from "./juggle3DProtocol.mjs";
const local = path => fileURLToPath(new URL(path, import.meta.url));

if (!process.versions.electron) {
  const { test } = await import("node:test");
  const { spawnSync } = await import("node:child_process");
  const { default: electron } = await import("electron");
  const { build } = await import("esbuild");
  const { buildDesktopFixture } = await import("../../app/tests/fixtures/build-three-d-desktop.mjs");
  test("offline Juggle3D: verified install, native renderer, restart, image, export, disable", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jw-3d-workshop-"));
    try {
      await buildDesktopFixture(join(dir, "ui"));
      await build({ entryPoints: [local("../../server/test-support/three-d-workshop-fixture.ts")],
        platform: "node", bundle: true, target: "node22", format: "esm", outfile: join(dir, "service.mjs") });
      const result = spawnSync(electron, [local("./three-d-workshop.test.mjs"), `--user-data-dir=${join(dir, "profile")}`,
        "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND", "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader", dir], { encoding: "utf8", timeout: 180000, windowsHide: true });
      if (result.error) throw result.error;
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /workshop E2E passed/);
      console.log(result.stdout);
    } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5 }); }
  });
} else {
  const { app, BrowserWindow, ipcMain, nativeImage, protocol } = await import("electron");
  registerWorkshopScheme(protocol);
  const dir = process.argv.at(-1);
  app.setPath("userData", join(dir, "profile"));
  app.on("window-all-closed", () => {});
  const state = { approve: false, hold: true, approvals: 0, submits: 0, queries: 0, images: 0 };
  const blocked = [];
  const nativeFetch = globalThis.fetch;
  let server, win;
  globalThis.fetch = (url, init) => {
    if (!server || new URL(url).origin !== server.baseUrl) {
      blocked.push("non-local fetch"); throw new Error("Network disabled");
    }
    return nativeFetch(url, { ...init, redirect: "error" });
  };
  const run = expression => win.webContents.executeJavaScript(expression, true);
  async function until(expression, timeout = 20000) {
    const end = Date.now() + timeout;
    do {
      if (await run(expression)) return;
      await delay(100);
    } while (Date.now() < end);
    throw new Error(`Expected ${expression}; ${await run(`JSON.stringify({width:innerWidth,dialog:document.querySelector('[role=dialog]')?.clientWidth,canvas:document.querySelector('canvas')?.clientWidth,grid:document.querySelector('[data-workshop] .grid')?.getBoundingClientRect().width})`)}; ${await run("document.body.innerText.slice(0,700)")}`);
  }
  async function click(label) {
    const selector = `Array.from((document.querySelector('[role=dialog]') || document).querySelectorAll('button')).find(b => !b.disabled && [b.title,b.innerText.trim(),b.getAttribute('aria-label')].includes(${JSON.stringify(label)}))`;
    await until(`!!${selector}`);
    await run(`${selector}.click()`);
  }
  async function fill(selector, value) {
    await until(`!!document.querySelector('${selector}')`);
    await run(`(() => { const el = document.querySelector('${selector}');
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  }
  async function inspect(width, height, theme) {
    win.setContentSize(width, height);
    await run(`document.documentElement.dataset.theme = '${theme}'`);
    await until(`innerWidth === ${width} && document.querySelector('canvas')?.clientWidth > 150`);
    await until(`Math.abs(document.querySelector('[role=dialog]').getBoundingClientRect().width - innerWidth * .96) < 2 &&
      !document.querySelector('[role=dialog]').getAnimations().some(a => a.playState==='running')`);
    await run(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`);
    const info = await run(`(() => {
      const dialog = document.querySelector('[role=dialog]');
      const canvas = dialog.querySelector('canvas');
      const form = dialog.querySelector('fieldset');
      const stage = canvas.getBoundingClientRect();
      return { width:innerWidth, height:innerHeight, background:getComputedStyle(dialog).backgroundColor,
        stage:[Math.round(stage.width), Math.round(stage.height)], clipped:dialog.scrollWidth-dialog.clientWidth,
        formOverflow:form.scrollWidth-form.clientWidth, detail:getComputedStyle(dialog.querySelector('aside')).display,
        material:dialog.innerText.includes('1 种材质'), scroll:dialog.querySelector('[data-workshop]').scrollWidth-dialog.querySelector('[data-workshop]').clientWidth };
    })()`);
    console.log("layout", JSON.stringify(info));
    assert.ok(info.stage[0] < width && info.stage[1] > 120 && info.clipped <= 1 && info.formOverflow <= 1);
    assert.ok(info.material && info.scroll <= 1);
    return info;
  }
  async function exerciseChatImage(requests) {
    const counts = () => ({ requests: requests.length, approvals: state.approvals, submits: state.submits, images: state.images });
    const before = counts();
    assert.equal(before.requests, 0);
    const reference = `document.querySelector('[data-workshop] fieldset img[alt="会话参考图"][src^="blob:"]')`;
    const selected = `document.querySelector('[data-workshop] > section button[aria-pressed=true][title]')`;
    const canvas = `document.querySelector('[data-workshop] canvas')`;
    await click("选择对话工坊");
    await click("准备会话参考图");
    await until(`!!document.querySelector('[data-image-pending]')`);
    assert.equal(await run(`!!document.querySelector('[data-three-d-studio]')`), false);
    await click("模拟文字消息已接收");
    await until(`!!document.querySelector('[data-image-delivered=true]') &&
      ${reference}?.naturalWidth === 160 && ${reference}?.naturalHeight === 160 &&
      document.querySelector('fieldset button[aria-pressed=true]')?.innerText.trim() === '图生 3D' &&
      document.querySelector('fieldset').innerText.includes('¥3.00') &&
      document.querySelector('fieldset').innerText.includes('蓝色星舟') &&
      document.querySelector('fieldset').innerText.includes('图生 3D 只提交图片') &&
      [...document.querySelectorAll('fieldset button:enabled')].some(b => b.innerText.trim() === '确认费用并生成')`);
    const preview = await run(`${reference}.src`);
    const png = await run(`(async () => {
      const blob = await (await fetch(${reference}.src)).blob();
      return btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
    })()`);
    const history = `Array.from(document.querySelectorAll('[data-workshop] > section button[title$=".glb"]'), b => b.title)`;
    const old = await run(history);
    assert.equal(old.length, 2);
    assert.equal(await run(`!!${canvas}`), false, "a new chat project must not load an unrelated history item");
    assert.deepEqual(counts(), before, "handoff must not request generation or approval");

    // Open an existing result so that a stale viewer cannot satisfy the success check.
    await click(old[0]);
    const oldName = old[0].split("/").pop();
    await until(`${canvas}?.getAttribute('aria-label') === ${JSON.stringify(oldName)} && document.body.innerText.includes('8 个三角面')`);
    assert.deepEqual(counts(), before);
    await click("确认费用并生成");
    await until(`document.querySelector('fieldset [role=alert]')?.innerText.includes('已取消，未提交')`);
    assert.deepEqual(counts(), { ...before, requests: 1, approvals: before.approvals + 1 });
    assert.equal(await run(`${reference}.src`), preview);
    assert.equal(await run(`${canvas}.getAttribute('aria-label')`), oldName);

    state.approve = true;
    state.hold = true;
    await click("确认费用并生成");
    await until(`${selected}?.innerText.includes('生成中')`);
    const id = await run(`${selected}.title`);
    assert.ok(id && !id.endsWith(".glb"));
    assert.equal(await run(`${canvas}.getAttribute('aria-label')`), oldName);
    state.hold = false;
    const path = `artifacts/${id}.glb`;
    assert.ok(!old.includes(path));
    await until(`${selected}?.title === ${JSON.stringify(path)} && ${selected}.querySelector('img[src^="data:image/png"]') &&
      ${canvas}?.getAttribute('aria-label') === ${JSON.stringify(`${id}.glb`)} && document.body.innerText.includes('6 个三角面')`);
    assert.deepEqual(counts(), { requests: 2, approvals: before.approvals + 2, submits: before.submits + 1, images: before.images + 1 });
    for (const request of requests) {
      assert.equal(request.sessionId, "demo");
      assert.equal(request.mode, "image-to-3d");
      assert.deepEqual(request.sourceImage, { mime: "image/png", base64: png });
      assert.ok(!("prompt" in request) && !("sourceImagePath" in request));
    }
    assert.notEqual(requests[0].clientRequestId, requests[1].clientRequestId);
    console.log("signed chat image: preview only, declined, approved once, new GLB rendered");
  }
  async function exercise() {
    const { startFixture } = await import(pathToFileURL(join(dir, "service.mjs")).href);
    const { createPluginFixture } = await import("./test-support/three-d-plugin-fixture.mjs");
    const { decodeThreeDImage } = await import("./three-d-image.mjs");
    const plugin = await createPluginFixture(dir, () => win);
    const root = join(dir, "workspace");
    await mkdir(root);
    await writeFile(join(root, "参考图.png"), nativeImage.createFromBitmap(Buffer.alloc(160*160*4, 255), { width: 160, height: 160 }).toPNG());
    const glb = sampleModel();
    const start = (result = glb) => startFixture({ root, glb: result, state, allowed: plugin.authorizeService, decode: decodeThreeDImage });
    server = await start();
    const chatVersion = "2.5.0";
    const chatRequests = [];
    let version = "2.0.0";
    ipcMain.on("fixture-url", event => { event.returnValue = server.baseUrl; });
    ipcMain.handle("fixture-catalog", () => plugin.catalog());
    ipcMain.handle("fixture-fetch", async (event, command, url, init) => {
      const media = `${server.baseUrl}/workspace/ws/workshops/juggle3d/${version}/media/model3d/`;
      if (event.sender !== win.webContents || command !== "__fetch" || !url.startsWith(media)) {
        blocked.push(command === "__fetch" ? new URL(url).pathname : command); throw new Error("Unexpected IPC");
      }
      const body = mainProcessFetchBody(init);
      if (version === chatVersion && url === `${media}generate`) chatRequests.push(JSON.parse(String(body)));
      return mainProcessFetchResponse(await fetch(url, { method: init.method, body,
        headers: { ...init.headers, Authorization: `Bearer ${server.token}` } }));
    });
    const saved = new Map();
    const load = async (search = "") => {
      win?.destroy();
      win = new BrowserWindow({ show: false, width: 1360, height: 850, useContentSize: true,
        webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false, preload: local("./test-support/three-d-preload.cjs") } });
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("render-process-gone", (_, info) => console.error("workshop renderer exited", info.reason, info.exitCode));
      win.webContents.on("did-fail-load", (_, code, message) => console.error("workshop page load failed", code, message));
      win.webContents.on("console-message", event => { if (event.level === "error") console.error(event.message.slice(0, 400)); });
      win.webContents.session.webRequest.onBeforeRequest(({ url }, reply) => {
        const cancel = !/^(file:|blob:|data:|jw-workshop:)/.test(url);
        if (cancel) blocked.push("renderer network");
        reply({ cancel });
      });
      await win.loadFile(join(dir, "ui/tests/fixtures/three-d-desktop.html"), { search });
      await until(`!!document.querySelector('[data-catalog-ready]')`);
    };
    await load();
    assert.deepEqual(blocked, []);
    win.webContents.session.on("will-download", (event, item) => {
      const ext = item.getFilename().match(/-(views-256|sprites-256|scene)\.png$/)?.[1]
        ?? (item.getFilename().endsWith(".png") ? "png" : "glb");
      if (!item.getURL().startsWith("blob:")) return event.preventDefault();
      item.setSavePath(join(dir, `export.${ext}`));
      item.once("done", (_, status) => saved.set(ext, status));
    });
    const hasLauncher = `!!document.querySelector('button[title="3D 工坊"]')`;
    assert.equal(await run(hasLauncher), false);
    assert.equal(await run(`!!document.querySelector('button[title="工作区 3D 模型"]')`), false);
    await plugin.install(); assert.equal(await plugin.allowed(), true);
    await load();
    await click("工作区 3D 模型");
    await until(`!!document.querySelector('[data-slot="popover-content"][data-workshop-scope="juggle3d@2.0.0"]')`);
    await run(`document.querySelector('button[title="工作区 3D 模型"]').click()`);
    await until(`!document.querySelector('[data-slot="popover-content"]')`);
    await click("3D 工坊");
    await fill("textarea", "蓝色八面体");
    await click("确认费用并生成");
    await until(`document.body.innerText.includes('已取消，未提交')`);
    assert.equal(state.submits, 0);
    state.approve = true;
    await click("确认费用并生成");
    await until(`document.body.innerText.includes('生成中')`);
    assert.equal(state.submits, 1);
    win.destroy(); win = null;
    await server.close(); state.hold = false;
    server = await start(); await load(); await click("3D 工坊");
    await until(`document.body.innerText.includes('8 个三角面') && document.querySelector('img[src^="data:image/png"]') !== null`);
    assert.equal(state.submits, 1);
    const light = await inspect(1360, 850, "light");
    const dark = await inspect(960, 680, "dark");
    assert.notEqual(light.background, dark.background);
    await inspect(640, 720, "dark");
    await inspect(1280, 800, "light");
    await click("编辑与导出");
    await fill('input[aria-label="Y°"]', "35");
    await click("撤销调整");
    await until(`document.querySelector('input[aria-label="Y°"]').value === '0'`);
    await click("重做调整");
    await until(`document.querySelector('input[aria-label="Y°"]').value === '35'`);
    await run(`document.querySelector('input[type=checkbox]').click()`);
    await until(`document.querySelector('input[aria-label="Y"]').disabled`);
    await click("场景");
    await run(`document.querySelectorAll('input[type=checkbox]').forEach(el => el.click());
      const bg = document.querySelector('[role=dialog] select:not(fieldset select)');
      bg.value = 'gradient'; bg.dispatchEvent(new Event('change', {bubbles:true}));`);
    await until(`document.querySelector('canvas').style.background.includes('linear-gradient')`);
    await click("材质");
    await fill('input[aria-label="基础色"]', "#ee3300");
    await fill('input[aria-label="粗糙度"]', "0.75");
    await click("导出");
    const dimensions = `JSON.stringify([document.querySelector('canvas').width,document.querySelector('canvas').height])`;
    const before = await run(dimensions);
    for (const [label, file, cols, rows] of [["当前场景 PNG（含背景）", "scene", 1, 1], ["五视图 PNG", "views-256", 5, 1], ["八方向精灵图 PNG", "sprites-256", 4, 2]]) {
      await click(label);
      for (let attempt = 0; attempt < 150 && !saved.has(file); attempt++) await delay(100);
      assert.equal(saved.get(file), "completed", file);
      const image = nativeImage.createFromBuffer(await readFile(join(dir, `export.${file}`)));
      const { width, height } = image.getSize();
      const rgba = image.toBitmap(); // Chromium nativeImage is BGRA on Windows.
      if (file === "scene") {
        assert.equal(rgba[3], 255); assert.notEqual(rgba[2], rgba[(height - 1) * width * 4 + 2]);
      } else {
        assert.deepEqual([width, height], [cols * 256, rows * 256]);
        for (let tile = 0; tile < cols * rows; tile++) {
          const start = (Math.floor(tile / cols) * width + tile % cols) * 256;
          let red = 0;
          for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
            const i = 4 * (start + y * width + x);
            if (!x || !y || x === 255 || y === 255) assert.equal(rgba[i + 3], 0);
            if (rgba[i + 3] > 128 && rgba[i + 2] > 2 * rgba[i]) red++;
          }
          assert.ok(red > 300, `${file} tile ${tile}: ${red} red pixels`);
        }
      }
      assert.equal(await run(dimensions), before);
    }
    assert.equal(state.submits, 1);
    await click("还原全部调整"); await click("生成");
    await click("正面"); await click("线框"); await click("线框");
    await click("导出当前视角的透明 PNG"); await click("下载原始 GLB");
    for (let i = 0; i < 100 && (!saved.has("png") || !saved.has("glb")); i++) await delay(100);
    assert.equal(saved.get("glb"), "completed"); assert.equal(saved.get("png"), "completed");
    assert.ok((await readFile(join(dir, "export.glb"))).equals(glb));
    const pixels = nativeImage.createFromPath(join(dir, "export.png")).toBitmap();
    assert.equal(pixels[3], 0); assert.ok(pixels.some((value,i) => i%4 === 3 && value > 128));
    await click("图生 3D"); await fill("fieldset input", "参考图.png");
    await until(`document.body.innerText.includes('3.00')`);
    await click("确认费用并生成");
    await until(`document.querySelectorAll('button[title$=".glb"]').length >= 2 && document.body.innerText.includes('8 个三角面')`);
    assert.equal(state.images, 1); assert.equal(state.submits, 2); assert.equal(state.approvals, 3);
    await click("工作区 3D 模型");
    await until(`document.querySelectorAll('[role=dialog] button[title$=".glb"]').length === 2 && !document.querySelector('[role=dialog]').innerText.includes('已取消，未提交')`);
    await plugin.setEnabled(false); assert.equal(await plugin.allowed(), false);
    await load(); await delay(350); assert.equal(await run(hasLauncher), false);
    await plugin.setEnabled(true); await load(); await until(hasLauncher);
    await plugin.uninstall(); assert.equal(await plugin.allowed(), false);
    await load(); await delay(350); assert.equal(await run(hasLauncher), false);
    assert.deepEqual(blocked, []);

    // Only the temporary signed catalog offers the chat-image build.
    await plugin.offer(chatVersion); await plugin.install();
    assert.equal((await plugin.state()).installedVersion, chatVersion);
    assert.equal(await plugin.authorizeService("juggle3d", version, "media:model3d"), false);
    version = chatVersion;
    state.approve = false;
    await server.close();
    server = await start(sampleModel("pyramid"));
    await load("?chat-image");
    await exerciseChatImage(chatRequests);
    await plugin.uninstall();
    assert.deepEqual(blocked, []);
    console.log("workshop E2E passed", JSON.stringify(state));
  }
  void app.whenReady().then(exercise).finally(async () => { win?.destroy(); await server?.close(); })
    .then(() => app.exit(0), error => { console.error(error); app.exit(1); });
}

function sampleModel(shape = "octahedron") {
  // Six triangles distinguish the chat result from the two old octahedra.
  const pyramid = shape === "pyramid";
  const positions = new Float32Array([1,0,0, 0,0,1, -1,0,0, 0,0,-1, 0,1,0, 0,-1,0]).subarray(0, pyramid ? 15 : 18);
  const base = pyramid ? [0,1,2, 0,2,3] : [5,0,1, 5,1,2, 5,2,3, 5,3,0];
  const indices = [4,1,0, 4,2,1, 4,3,2, 4,0,3, ...base];
  const bin = Buffer.alloc((positions.byteLength + indices.length + 3) & ~3);
  bin.set(new Uint8Array(positions.buffer, 0, positions.byteLength));
  bin.set(indices, positions.byteLength);
  const json = JSON.stringify({ asset:{version:"2.0"}, scene:0, scenes:[{nodes:[0]}], nodes:[{mesh:0}],
    meshes:[{primitives:[{attributes:{POSITION:0},indices:1,material:0}]}],
    materials:[{pbrMetallicRoughness:{baseColorFactor:[0.03,0.3,0.8,1],metallicFactor:0.2}}],
    buffers:[{byteLength:bin.length}], bufferViews:[{buffer:0,byteLength:positions.byteLength},{buffer:0,byteOffset:positions.byteLength,byteLength:indices.length}],
    accessors:[{bufferView:0,componentType:5126,count:positions.length / 3,type:"VEC3",min:[-1,pyramid ? 0 : -1,-1],max:[1,1,1]},
      {bufferView:1,componentType:5121,count:indices.length,type:"SCALAR"}] });
  const size = (json.length + 3) & ~3;
  const bytes = Buffer.alloc(28 + size + bin.length, 32);
  bytes.write("glTF"); bytes.writeUInt32LE(2,4); bytes.writeUInt32LE(bytes.length,8);
  bytes.writeUInt32LE(size,12); bytes.write("JSON" + json,16);
  bytes.writeUInt32LE(bin.length,20+size); bytes.write("BIN\0",24+size); bin.copy(bytes,28+size);
  return bytes;
}
