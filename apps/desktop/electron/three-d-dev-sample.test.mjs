import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { registerWorkshopScheme } from "./juggle3DProtocol.mjs";

if (!process.versions.electron) {
  const { test } = await import("node:test");
  const { spawnSync } = await import("node:child_process");
  const { default: electron } = await import("electron");
  const { buildDesktopFixture } = await import("../../app/tests/fixtures/build-three-d-desktop.mjs");
  test("dev tools: installed plugin offers a local sample without provider or workspace service", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jw-3d-dev-"));
    try {
      await buildDesktopFixture(join(dir, "ui"), true);
      const { build } = await import("esbuild");
      await build({ entryPoints: [fileURLToPath(new URL("../../../modules/juggleGame/service.mjs", import.meta.url))],
        bundle: true, platform: "node", format: "esm", outfile: join(dir, "service.mjs") });
      const result = spawnSync(electron, [fileURLToPath(import.meta.url), `--user-data-dir=${join(dir, "profile")}`,
        "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND", "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader", dir], { encoding: "utf8", timeout: 90000, windowsHide: true });
      if (result.error) throw result.error;
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /sample passed/);
      console.log(result.stdout);
    } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5 }); }
  });
} else {
  const { app, BrowserWindow, ipcMain, nativeImage, protocol } = await import("electron");
  registerWorkshopScheme(protocol);
  const dir = process.argv.at(-1);
  app.setPath("userData", join(dir, "profile"));
  void app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 440, height: 790, useContentSize: true,
      webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false,
        preload: fileURLToPath(new URL("./test-support/three-d-preload.cjs", import.meta.url)) } });
    const origin = "http://127.0.0.1:5173";
    const blocked = [];
    const requests = [];
    let gameHost;
    ipcMain.handle("jugglework:workshop:game-assets", (event, id, version, input) => {
      requests.push(input.kind);
      if (!gameHost) return { ok: false, code: "GAME_PLUGIN_NOT_INSTALLED" };
      return gameHost.handle(event, id, version, input);
    });
    ipcMain.on("fixture-url", event => { event.returnValue = ""; });
    const { createPluginFixture } = await import("./test-support/three-d-plugin-fixture.mjs");
    const plugin = await createPluginFixture(dir, () => win);
    ipcMain.handle("fixture-catalog", plugin.catalog);
    ipcMain.handle("fixture-fetch", () => { blocked.push("IPC"); throw new Error("Unexpected request"); });
    const session = win.webContents.session;
    // Intercept the dev origin in this temporary Electron process; never contact a real Vite instance.
    session.protocol.handle("http", async request => {
      const url = new URL(request.url);
      const path = url.pathname;
      if (url.origin !== origin || !(path === "/tests/fixtures/three-d-desktop.html" || /^\/assets\/[\w.-]+$/.test(path))) {
        blocked.push("HTTP"); return new Response(null, { status: 403 });
      }
      const mime = { html: "text/html;charset=utf-8", js: "text/javascript", css: "text/css", woff2: "font/woff2" };
      return new Response(await readFile(join(dir, "ui", path)), { headers: { "Content-Type": mime[path.split(".").pop()] ?? "application/octet-stream" } });
    });
    session.webRequest.onBeforeRequest(({ url }, cb) => {
      const cancel = !url.startsWith(`${origin}/`) && !/^(blob:|data:|jw-workshop:)/.test(url);
      if (cancel) blocked.push("external"); cb({ cancel });
    });
    const saved = new Map();
    session.on("will-download", (event, item) => {
      if (!item.getURL().startsWith("blob:")) return event.preventDefault();
      const name = item.getFilename();
      const file = name.endsWith(".juggle3d.json") ? "project.json" : name.endsWith("-edited.glb") ? "edited.glb"
        : name.endsWith("-sprites-256.json") ? "sprites.json" : "sample.png";
      item.setSavePath(join(dir, file));
      item.once("done", (_, status) => { saved.set(file, status); });
    });
    const run = expr => win.webContents.executeJavaScript(expr, true);
    async function until(expr) {
      for (let i = 0; i < 160; i++) { if (await run(expr)) return; await delay(100); }
      throw new Error(`${expr}: ${await run("document.body.innerText.slice(0,500)")}`);
    }
    async function click(text) {
      const target = `Array.from(document.querySelectorAll('button')).find(btn => btn.innerText.trim()===${JSON.stringify(text)} && !btn.disabled)`;
      await until(`!!${target}`);
      await run(`${target}.click()`);
    }
    async function downloaded(name) {
      for (let i = 0; i < 100 && !saved.has(name); i++) await delay(100);
      assert.equal(saved.get(name), "completed", name);
      return readFile(join(dir, name));
    }
    await plugin.install();
    await win.loadURL(`${origin}/tests/fixtures/three-d-desktop.html`);
    await until(`!!document.querySelector('[data-session-tools-launcher] button[title="3D 工坊"]')`);
    await run(`document.querySelector('button[title="3D 工坊"]').click()`);
    await until(`document.body.innerText.includes('星舟') && document.body.innerText.includes('8 种材质')`);
    assert.equal(await run(`document.body.innerText.includes('确认费用并生成')`), false);
    for (const width of [440, 1060]) {
      win.setContentSize(width, 790);
      await until(`innerWidth === ${width} && document.querySelector('canvas').clientWidth > 250 && document.querySelector('canvas').clientHeight > 120`);
      assert.equal(await run(`document.querySelector('[data-three-d-sample]').scrollWidth <= innerWidth`), true);
    }
    await until(`!!document.querySelector('input[aria-label="Y°"]')`);
    await run(`(() => {const el=document.querySelector('input[aria-label="Y°"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'55');
      el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await until(`!!document.querySelector('button[title="撤销调整"]:not(:disabled)')`);
    await run(`document.querySelector('button[title="导出当前视角的透明 PNG"]').click()`);
    await downloaded("sample.png");
    const pixels = nativeImage.createFromPath(join(dir,"sample.png")).toBitmap();
    assert.equal(pixels[3], 0); assert.ok(pixels.some((v,i) => i % 4 === 3 && v > 128));
    await click("场景"); await click("卡通展示"); await click("正面");
    await until(`!!document.querySelector('[data-project-status="saved"]')`);
    await click("工程"); await click("下载工程 JSON");
    const backup = JSON.parse(await downloaded("project.json"));
    assert.equal(backup.edits.ry, 55); assert.equal(backup.edits.start, "#bae6fd");
    assert.ok(Math.abs(backup.camera.offset[2] - 1) < 1e-5);
    await win.loadURL(`${origin}/tests/fixtures/three-d-desktop.html`);
    await click("3D 工坊");
    await until(`document.querySelector('input[aria-label="Y°"]')?.value === '55'`);
    assert.equal(await run(`document.querySelector('canvas').style.background.includes('linear-gradient')`), true);
    await click("工程"); saved.delete("project.json"); await click("下载工程 JSON");
    const restored = JSON.parse(await downloaded("project.json"));
    assert.deepEqual(restored.edits, backup.edits);
    assert.ok(restored.camera.offset.every((n,i) => Math.abs(n-backup.camera.offset[i]) < 1e-5));
    await click("还原全部调整");
    const importFile = doc => run(`(() => {
      const input=document.querySelector('input[type=file]');const transfer=new DataTransfer();
      transfer.items.add(new File([${JSON.stringify(JSON.stringify(doc))}], 'model.juggle3d.json', {type:'application/json'}));
      input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await importFile({ ...backup, source: "0".repeat(64) });
    await until(`document.body.innerText.includes('导入失败')`);
    await importFile(backup);
    await until(`document.querySelector('canvas').style.background.includes('linear-gradient')`);
    await click("导出"); await click("导出编辑后的 GLB");
    const glb = await downloaded("edited.glb");
    assert.equal(glb.readUInt32LE(8), glb.length);
    const model = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString());
    const rotation = model.nodes[model.scenes[0].nodes[0]].rotation;
    assert.ok(Math.abs(rotation[1] - Math.sin(55 * Math.PI / 360)) < 1e-6);
    await click("下载精灵图参数 JSON");
    const sprites = JSON.parse(await downloaded("sprites.json"));
    assert.equal(sprites.frames.length, 8); assert.equal(sprites.image, "星舟-sprites-256.png");
    assert.deepEqual(blocked, []);
    assert.deepEqual(requests, []);
    console.log("sample passed: edit, PNG, reload, camera, project import, GLB, sprites, zero service calls before explicit selection");
    await click("选择目标游戏");
    await until(`document.body.innerText.includes('游戏工坊已安装')`);
    const { createGameAssetHost } = await import("./game-asset-host.mjs");
    const { requestJuggleGameService } = await import("./juggleGameService.mjs");
    const servicePath = join(dir, "service.mjs");
    await mkdir(join(dir, "workspace"));
    const root = await realpath(join(dir, "workspace"));
    const service = operation => requestJuggleGameService(servicePath, root, operation);
    const { project } = await service({ kind: "create", brief: "临时测试场景" });
    const game = { id: "ws_game", name: "临时游戏", workspaceType: "local", projectType: "game", path: root, gameProjectId: project.id };
    const projectDir = join(root, "JuggleGame", "games", project.id);
    const entry = await readFile(join(projectDir, "index.html"));
    gameHost = createGameAssetHost({
      assertHost(event) { assert.equal(event.sender, win.webContents); assert.equal(event.senderFrame, win.webContents.mainFrame); },
      trusted: url => url === `${origin}/tests/fixtures/three-d-desktop.html`,
      blocked: () => false, workshopAllowed: plugin.authorizeService, requireGame: () => {},
      resolveInstalledService: () => ({ servicePath }), readWorkspaces: async () => [game],
      runtimeManager: { gameWorkspace: id => id === game.id ? game : null, localGameTarget: () => game },
    });
    await click("选择目标游戏");
    const change = async (label, value) => {
      const el = `document.querySelector('select[aria-label="${label}"]')`;
      await until(`!!${el} && !${el}.matches(':disabled')`);
      await run(`(() => {const input=${el};input.value='${value}';input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    };
    await change("请选择本地游戏", game.id);
    await until(`document.body.innerText.includes('一键导入游戏')`);
    assert.deepEqual(requests, ["targets", "targets", "inspect"]);
    const folders = new Set();
    for (const [mode, files] of [["both", ["asset.mjs", "model.glb", "sprites.json", "sprites.png"]],
      ["model", ["asset.mjs", "model.glb"]], ["sprites", ["asset.mjs", "sprites.json", "sprites.png"]]]) {
      await change("导入内容", mode);
      await run(`(() => {const button=Array.from(document.querySelectorAll('button')).find(b=>b.innerText.trim()==='一键导入游戏');button.click();button.click()})()`);
      await until(`document.querySelector('fieldset code')?.textContent?.endsWith('/asset.mjs') === true`);
      const module = await run(`document.querySelector('fieldset code').textContent`);
      assert.match(module, /^assets\/juggle3d\/[a-f0-9-]{36}\/asset\.mjs$/);
      assert.ok(!folders.has(module)); folders.add(module);
      const folder = join(projectDir, module, "..");
      assert.deepEqual((await readdir(folder)).sort(), files);
      if (mode !== "sprites") assert.deepEqual(await readFile(join(folder, "model.glb")), glb);
      if (mode !== "model") {
        assert.deepEqual(JSON.parse(await readFile(join(folder, "sprites.json"), "utf8")), { ...sprites, image: "sprites.png" });
        assert.deepEqual(nativeImage.createFromPath(join(folder, "sprites.png")).getSize(), { width: 1024, height: 512 });
      }
    }
    const { project: latest } = await service({ kind: "files", id: project.id });
    await service({ kind: "meta", id: project.id, revision: latest.revision, title: "新版场景" });
    await click("一键导入游戏");
    await until(`document.body.innerText.includes('工程已变更') && !document.body.innerText.includes('一键导入游戏')`);
    assert.deepEqual(requests.slice(3), ["import", "import", "import", "import"]);
    assert.equal((await readdir(join(projectDir, "assets/juggle3d"))).length, 3);
    assert.deepEqual(await readFile(join(projectDir, "index.html")), entry);
    assert.deepEqual(blocked, []);
    console.log("sample IPC passed: both, model only, sprites only, double click, stale revision, unchanged game entry");
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
}
