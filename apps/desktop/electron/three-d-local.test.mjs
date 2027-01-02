import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { registerWorkshopScheme } from "./juggle3DProtocol.mjs";

if (!process.versions.electron) {
  const { test } = await import("node:test");
  const { spawnSync } = await import("node:child_process");
  const { default: electron } = await import("electron");
  const { buildDesktopFixture } = await import("../../app/tests/fixtures/build-three-d-desktop.mjs");
  test("local editor: worker, file selection, drag and drop, shortcuts, fullscreen and export", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jw-local-model-"));
    try {
      await buildDesktopFixture(join(dir, "ui"), true);
      const result = spawnSync(electron, [fileURLToPath(import.meta.url), `--user-data-dir=${join(dir, "profile")}`,
        "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND", "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader", dir], { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 270000,
        env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: dir, TMP: dir, HOME: dir,
          USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir } });
      if (result.error) throw result.error;
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /local editor passed/);
      console.log(result.stdout);
    } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5 }); }
  });
} else {
  const { app, BrowserWindow, ipcMain, protocol } = await import("electron");
  registerWorkshopScheme(protocol);
  const dir = process.argv.at(-1);
  app.setPath("userData", join(dir, "profile"));
  void app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1060, height: 790, useContentSize: true,
      webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false,
        preload: fileURLToPath(new URL("./test-support/three-d-preload.cjs", import.meta.url)) } });
    const origin = "http://127.0.0.1:5173", blocked = [];
    ipcMain.on("fixture-url", event => { event.returnValue = ""; });
    const { createPluginFixture } = await import("./test-support/three-d-plugin-fixture.mjs");
    const plugin = await createPluginFixture(dir, () => win);
    win.webContents.on('console-message', event => { if (event.level === 'error') console.error(event.message.slice(0, 300)); });
    ipcMain.handle("fixture-catalog", plugin.catalog);
    for (const name of ["fixture-fetch", "jugglework:workshop:game-assets"]) ipcMain.handle(name, () => { blocked.push(name); });
    const { session } = win.webContents;
    session.protocol.handle("http", async request => {
      const url = new URL(request.url), path = url.pathname;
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
    let saved, partSaved;
    session.on("will-download", (event, item) => {
      if (item.getURL().startsWith("blob:") && item.getFilename() === "星舟-edited.glb") {
        item.setSavePath(join(dir, "parts.glb"));
        item.once("done", (_, status) => { partSaved = status; });
        return;
      }
      if (!item.getURL().startsWith("blob:") || item.getFilename() !== "quad-edited.glb") return event.preventDefault();
      item.setSavePath(join(dir, "export.glb"));
      item.once("done", (_, status) => { saved = status; });
    });
    const run = expr => win.webContents.executeJavaScript(expr, true);
    async function until(expr) {
      for (let i = 0; i < 140; i++) { if (await run(expr)) return; await delay(100); }
      throw new Error(`${expr}: ${await run("document.body.innerText.slice(0,700)")}`);
    }
    async function click(label) {
      const target = `Array.from(document.querySelectorAll('button')).find(btn => [btn.innerText.trim(),btn.title].includes(${JSON.stringify(label)}) && !btn.disabled)`;
      await until(`!!${target}`);
      await run(`${target}.click()`);
    }
    function choose(files, drop = false) {
      return run(`(() => {
        const transfer=new DataTransfer();
        for(const [name, bytes] of ${JSON.stringify(files)}) transfer.items.add(new File([typeof bytes==='string'?bytes:new Uint8Array(bytes)],name));
        if (${drop}) {
          const stage=document.querySelector('canvas');
          for(const type of ['dragenter','dragover','drop']) stage.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:transfer}));
        } else {
          const input=document.querySelector('input[multiple][type=file]'); input.files=transfer.files;
          input.dispatchEvent(new Event('change',{bubbles:true}));
        }
      })()`);
    }
    const ready = format => until(`!!document.querySelector('[data-local-format="${format}"] input[aria-label="Y°"]')`);
    const loadPanel = async () => {
      await win.loadURL(`${origin}/tests/fixtures/three-d-desktop.html?panel`);
      await until(`!!document.querySelector('[data-catalog-ready]') && !!document.querySelector('[data-session-tools-launcher]')`);
    };
    const assertHidden = async () => {
      await loadPanel();
      assert.equal(await run(`!!document.querySelector('[data-action="juggle3d"], [data-workshop-projects], button[title="3D 工坊"], [data-three-d-studio]')`), false);
      assert.equal(await plugin.allowed(), false);
    };
    await assertHidden();
    assert.equal((await plugin.catalog()).entries[0].installedVersion, null);
    // Reproduce Sidebar's responsive spacer and the title next to it without
    // requiring a signed-in session or affecting the editor's available width.
    await run(`(() => {
      const shell = document.createElement('div');
      shell.style.cssText='position:fixed;left:0;top:0;display:flex;visibility:hidden;pointer-events:none';
      shell.innerHTML='<div class="hidden md:block" style="width:260px"></div><span>Session</span>';
      document.body.append(shell);
      window.sidebarLayout = () => [getComputedStyle(shell.firstChild).display,shell.lastChild.getBoundingClientRect().left];
    })()`);
    const normalSidebar = ['block', 260];
    assert.deepEqual(await run('sidebarLayout()'), normalSidebar);
    const refresh = () => run(`document.querySelector('[data-refresh-catalog]').click()`);
    await plugin.notes('2.0.0'); await refresh();
    await until(`!!document.querySelector('[data-action="workshop-notes"]')`);
    assert.equal(await plugin.allowed(), false);
    assert.equal(await run(`!!document.querySelector('[data-action="juggle3d"]')`), false);
    await run(`document.querySelector('[data-action="workshop-notes"]').click()`);
    await until(`document.querySelector('[data-test-notes="2.0.0"]')?.textContent==='notes:test-panel'`);
    await plugin.install();
    await refresh();
    await until(`document.querySelectorAll('style[data-workshop-version="2.0.0"]').length===2`);
    assert.deepEqual(await run('sidebarLayout()'), normalSidebar);
    assert.equal(await run(`getComputedStyle(document.querySelector('[data-test-notes]')).paddingLeft`), '9px');
    console.log('host sidebar and title offset preserved after workshop activation');
    await run(`window.originalStudio=document.querySelector('style[data-workshop-id="juggle3d"]')`);
    await plugin.notes('2.1.0'); await refresh();
    await until(`document.querySelector('[data-test-notes="2.1.0"]')?.textContent==='notes:test-panel'`);
    await plugin.notes(null); await refresh();
    await until(`!document.querySelector('[data-action="workshop-notes"], [data-test-notes], style[data-workshop-id="workshop-notes"]')`);
    assert.ok(await run(`window.originalStudio.isConnected && !!document.querySelector('[data-action="juggle3d"]')`));
    assert.equal(await plugin.allowed(), true);
    console.log('two workshops: independent renderer + worker, same version coexistence, hot upgrade, unload and preserved sibling');
    await loadPanel();
    assert.equal(await run(`!!document.querySelector('button[title="3D 工坊"]')`), false);
    const projectTrigger = `document.querySelector('[data-workshop-projects="juggle3d"]')`;
    async function projects(label = '管理全部项目') {
      await until(`!!${projectTrigger}`);
      await run(`${projectTrigger}.click()`);
      const option = `Array.from(document.querySelectorAll('[role=menuitem]')).find(el => el.innerText.trim()===${JSON.stringify(label)})`;
      await until(`!!${option}`);
      await run(`${option}.click()`);
      await until(`!!document.querySelector('[data-three-d-picker]')`);
    }
    async function createProject(name) {
      if (await run(`!!${projectTrigger}`)) await projects('新建项目');
      else { await click('对话新建'); await click('打开已有项目'); }
      await until(`!!document.getElementById('three-d-name')`);
      assert.equal(await run(`document.querySelector('[data-three-d-picker]').dataset.workshopScope`), 'juggle3d@2.0.0');
      await run(`(() => {const el=document.getElementById('three-d-name');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(name)});
        el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
      await click("创建并打开");
      await until(`document.body.innerText.includes(${JSON.stringify('3D 工坊 · '+name)})`);
    }
    await createProject("首个模型");
    await until(`!!document.querySelector('[data-three-d-studio] input[aria-label="Y°"]')`);
    assert.equal(await run(`document.querySelector('[data-three-d-studio]').closest('[data-workshop-scope]').dataset.workshopScope`), 'juggle3d@2.0.0');
    for (const theme of ["dark", "light"]) {
      const contrast = await run(`(async () => {
        document.documentElement.dataset.theme = '${theme}';
        const button = document.querySelector('button[aria-label="导入模型"]');
        await new Promise(resolve=>requestAnimationFrame(resolve));
        await Promise.all(button.getAnimations().map(a=>a.finished));
        const style = getComputedStyle(button);
        const ctx = document.createElement('canvas').getContext('2d');
        function luminance(color) {
          ctx.clearRect(0,0,1,1); ctx.fillStyle=color; ctx.fillRect(0,0,1,1);
          const [r,g,b,a] = Array.from(ctx.getImageData(0,0,1,1).data, v => v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
          return a<.99 ? NaN : .2126*r+.7152*g+.0722*b;
        }
        const text=luminance(style.color), bg=luminance(style.backgroundColor);
        return button.innerText.trim()==='导入模型' ? (Math.max(text,bg)+.05)/(Math.min(text,bg)+.05) : 0;
      })()`);
      assert.ok(contrast >= 4.5, `${theme}: ${contrast}`);
      console.log('import button contrast',theme,contrast);
    }
    await choose([["panel.obj", "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3"]]);
    await ready("OBJ");
    const covers = `Array.from(document.querySelectorAll('[data-three-d-picker] img'))`;
    const coverReady = n => until(`${covers}.length===${n} && ${covers}.every(img=>img.naturalWidth===112 && img.naturalHeight===112)`);
    const closePicker = async () => {
      await run(`document.querySelector('[data-three-d-picker] [data-slot="dialog-close"]').click()`);
      await until(`!document.querySelector('[data-three-d-picker]')`);
    };
    await projects(); await coverReady(1);
    const beforeRotation = await run(`${covers}[0].src`);
    await closePicker();
    await click("部件");
    await run(`document.querySelector('[data-part="0"] button').click();window.initialCanvas=document.querySelector('canvas');void 0`);
    assert.equal(await run(`document.querySelectorAll('button[aria-label*="全屏"]').length`), 1);
    await click("全屏显示");
    await until(`document.querySelector('[data-three-d-studio]').clientWidth>1000 && !!document.querySelector('button[title="退出全屏"]')`);
    await projects('切换项目'); await coverReady(1); await closePicker();
    await click("退出全屏");
    await until(`document.querySelector('[data-three-d-studio]').clientWidth<600`);
    assert.ok(await run(`window.initialCanvas===document.querySelector('canvas') && !!document.querySelector('[data-local-format="OBJ"] [data-part="0"] button[aria-pressed=true]')`));
    console.log('outer panel expansion and restore kept local model, selection and canvas');
    await click("变换");
    await run(`(() => { const el=document.querySelector('input[aria-label="Y°"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'35');
      el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await until(`!!document.querySelector('[data-project-status=saved]')`);
    await createProject("另一个模型");
    await until(`!!document.querySelector('[data-three-d-sample] input[aria-label="Y°"]')`);
    assert.equal(await run(`document.querySelector('input[aria-label="Y°"]').value`), '0');
    await projects();
    await coverReady(2);
    const [sampleCover, editedCover] = await run(`${covers}.map(img=>img.src)`);
    assert.notEqual(sampleCover, editedCover);
    assert.notEqual(beforeRotation, editedCover);
    const renameInput = `document.querySelector('[data-three-d-picker] input[aria-label]')`;
    async function nameInput(name, key, composing=false) {
      await until(`!!${renameInput}`);
      await run(`(() => { const el=${renameInput};
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(name)});
        el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
      if (key) await run(`${renameInput}.dispatchEvent(new KeyboardEvent('keydown',{key:'${key}',bubbles:true,cancelable:true,isComposing:${composing}}))`);
    }
    await click("重命名「首个模型」");
    await nameInput("输入中", "Enter", true);
    await nameInput("不保存", "Escape");
    await until(`!${renameInput} && !!document.querySelector('button span[title="首个模型"]')`);
    await click("重命名「首个模型」");
    await nameInput("另一个模型", "Enter");
    await until(`document.querySelector('[data-three-d-picker] [role=alert]')?.innerText.includes('同名')`);
    await nameInput("  三角网格  ", "Enter");
    await until(`!!document.querySelector('button span[title="三角网格"]')`);
    assert.ok(await run(`document.body.innerText.includes('3D 工坊 · 另一个模型') && !!document.querySelector('[data-three-d-sample]')`));
    await closePicker();
    await projects('重命名项目');
    await nameInput("新星舟");
    await run(`document.querySelector('[data-three-d-picker] button[title="保存"]').click()`);
    await until(`document.body.innerText.includes('3D 工坊 · 新星舟')`);
    await until(`!document.querySelector('[data-three-d-picker]') && ${projectTrigger}?.innerText.trim()==='新星舟' && document.querySelector('[data-chat-edit]')?.dataset.chatEdit==='3D 工坊 · 新星舟'`);
    // Remove only the fixture's cover to exercise an older, pre-cover local project.
    await run(`new Promise((resolve,reject)=>{
      const req=indexedDB.open('juggle3d-model-cache'); req.onerror=reject;
      req.onsuccess=()=>{
        const tx=req.result.transaction('entries','readwrite');
        const cursor=tx.objectStore('entries').openCursor();
        cursor.onsuccess=()=>{const c=cursor.result;if(!c)return;
          if(c.key[1]==='cover' && c.value===${JSON.stringify(editedCover)}) c.delete(); c.continue();};
        tx.oncomplete=()=>resolve(true); tx.onabort=reject; req.result.close();
      }})`);
    await projects('切换项目'); await coverReady(2);
    await run(`document.querySelector('button span[title="三角网格"]').closest('button').click()`);
    await ready("OBJ");
    await until(`document.querySelector('[data-chat-edit]')?.dataset.chatEdit==='3D 工坊 · 三角网格'`);
    await until(`document.querySelector('input[aria-label="Y°"]').value==='35'`);
    await plugin.offer('2.1.0');
    assert.equal((await plugin.catalog()).entries[0].installedVersion, '2.0.0');
    await plugin.install();
    assert.equal((await plugin.state()).installedVersion, '2.1.0');
    await run(`document.querySelector('[data-refresh-catalog]').click()`);
    await until(`!!document.querySelector('style[data-workshop-version="2.1.0"]') && !document.querySelector('style[data-workshop-version="2.0.0"]')`);
    await ready('OBJ');
    await until(`document.querySelector('input[aria-label="Y°"]').value==='35'`);
    await loadPanel(); await click('3D 工坊'); await ready('OBJ');
    await until(`document.querySelector('input[aria-label="Y°"]').value==='35'`);
    console.log('signed runtime upgraded 2.0.0 -> 2.1.0; OBJ and saved pose retained');
    await plugin.setEnabled(false);
    await run(`document.querySelector('[data-refresh-catalog]').click()`);
    await until(`!document.querySelector('style[data-workshop-version], [data-three-d-studio]')`);
    await assertHidden();
    await plugin.setEnabled(true); await loadPanel();
    await until(`!!document.querySelector('button[title="3D 工坊"]')`);
    await plugin.uninstall(); await assertHidden();
    await plugin.install(); await loadPanel();
    console.log('Dev workshop hidden before install, after disable and after uninstall; verified reinstall restores entry');
    await click("3D 工坊"); await ready("OBJ");
    await until(`document.querySelector('input[aria-label="Y°"]').value==='35'`);
    await until(`document.body.innerText.includes('3D 工坊 · 三角网格')`);
    await projects(); await coverReady(2);
    assert.ok(await run(`!!document.querySelector('[data-three-d-picker] button[aria-current=true] span[title="三角网格"]')`));
    await closePicker();
    console.log('project covers, legacy local backfill, inline rename, cancellation, duplicate checks and retained tab passed');
    console.log('project picker passed: hidden before creation, separate projects, existing model and edits restored after reload');
    await plugin.offer('2.4.0'); await plugin.install(); await refresh();
    await until(`!!document.querySelector('style[data-workshop-version="2.4.0"]')`);
    await click("对话新建");
    await until(`document.querySelector('[data-chat-edit]')?.dataset.chatEdit==='3D 工坊 · 三角网格'`);
    assert.equal(await run(`!!document.querySelector('[data-three-d-picker]') || document.body.innerText.includes('3D 工坊 · 对话星舟')`), false);
    await click("另建星舟");
    await until(`document.querySelector('[data-chat-edit]')?.dataset.chatEdit==='3D 工坊 · 对话星舟' && !!document.querySelector('[data-three-d-sample] input[aria-label="Y°"]')`);
    const angle = `document.querySelector('input[aria-label="Y°"]').value`;
    await click("模拟旋转"); await until(`${angle}==='67'`);
    await click("模拟撤销"); await until(`${angle}==='0'`);
    await click("模拟重做"); await until(`${angle}==='67'`);
    await until(`!!document.querySelector('[data-project-status=saved]')`);
    await loadPanel(); await click("对话新建"); await until(`document.querySelector('input[aria-label="Y°"]')?.value==='67'`);
    console.log('signed test package 2.4.0: resume, explicit new project, multi-turn edits, undo/redo and persisted WebGL state passed');
    await win.loadURL(`${origin}/tests/fixtures/three-d-desktop.html`);
    await click("3D 工坊");
    await until(`document.body.innerText.includes('8 种材质')`);
    await choose([["quad.obj", "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4"]], true);
    await ready("OBJ");
    await until(`document.body.innerText.includes('2 个三角面') && document.body.innerText.includes('仅导入网格')`);
    for (const width of [360, 440, 1060]) {
      win.setContentSize(width, 790);
      await until(`innerWidth===${width} && document.querySelector('canvas').clientWidth>250 && document.querySelector('canvas').clientHeight>120`);
      assert.ok(await run(`Array.from(document.querySelectorAll('[data-three-d-studio],header,aside,section')).every(x=>x.scrollWidth<=x.clientWidth+1)`));
    }
    await click("收起编辑工具");
    await until(`document.querySelector('canvas').clientWidth>1000`);
    await click("展开编辑工具");
    assert.equal(await run(`document.querySelectorAll('[data-three-d-studio] button[aria-label*="全屏"]').length`), 0);
    const key = key => run(`document.querySelector('canvas').dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true}))`);
    await key("w"); await key(" ");
    await until(`['线框','自动旋转'].every(name=>document.querySelector('button[title="'+name+'"]').getAttribute('aria-pressed')==='true')`);
    await key("w"); await key(" "); await key("1"); await key("f");
    await run(`(() => {const el=document.querySelector('input[aria-label="Y°"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'60');
      el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await click("导出"); await click("导出编辑后的 GLB");
    for (let i = 0; i < 100 && !saved; i++) await delay(100);
    assert.equal(saved, "completed");
    const glb = await readFile(join(dir, "export.glb"));
    const doc = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString());
    assert.ok(Math.abs(doc.nodes[doc.scenes[0].nodes[0]].rotation[1] - .5) < 1e-6);
    await choose([["copy.glb", [...glb]]]); await ready("GLB");
    const gltf = { asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
      buffers: [{ uri: "mesh.bin", byteLength: 36 }], bufferViews: [{ buffer: 0, byteLength: 36 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [2, 1, 0] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] };
    const main = ["triangle.gltf", JSON.stringify(gltf)];
    await choose([main]); await until(`document.body.innerText.includes('配套文件')`);
    await ready("GLB");
    await choose([main, ["mesh.bin", [...new Uint8Array(new Float32Array([0,0,0,2,0,0,0,1,0]).buffer)]]]);
    await ready("GLTF");
    await choose([["test.fbx", "Kaydara FBX Binary"]]); await until(`document.body.innerText.includes('不支持二进制') || document.body.innerText.includes('二进制、带贴图')`);
    await ready("GLTF");
    await click("关闭本地模型");
    await until(`document.body.innerText.includes('8 种材质')`);
    await until(`!!document.querySelector('[data-three-d-sample] input[aria-label="Y°"]')`);
    await click("正面");
    // Chromium input is scoped to this hidden fixture; never move the OS pointer.
    const input = win.webContents.debugger;
    input.attach("1.3");
    async function pointer(type, dx, dy, pressed = false) {
      const { x, y } = await run(`(() => { const r=document.querySelector('canvas').getBoundingClientRect();
        return { x:r.left+r.width/2+r.height*${dx}, y:r.top+r.height/2+r.height*${dy} }; })()`);
      await input.sendCommand("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: pressed ? 1 : 0, clickCount: 1 });
    }
    await pointer("mousePressed", 0, 0, true);
    await pointer("mouseReleased", 0, 0);
    await until(`!!document.querySelector('[data-part] button[aria-pressed=true]')`);
    assert.equal(await run(`document.querySelectorAll('[data-part]').length`), 8);
    await click("船体");
    const axis = name => `document.querySelector('input[aria-label="${name}"]')`;
    await until(`!!${axis("X")}`);
    // The front-facing hull center is just below the model's midpoint.
    await pointer("mouseMoved", .066, .034);
    await pointer("mousePressed", .066, .034, true);
    await pointer("mouseMoved", .095, .034, true);
    await pointer("mouseMoved", .15, .034, true);
    await pointer("mouseReleased", .15, .034);
    input.detach();
    await until(`Number(${axis("X")}?.value) > .05`);
    await click("撤销调整");
    await until(`${axis("X")}.value === '0'`);
    await click("重做调整");
    await until(`Number(${axis("X")}.value) > .05`);
    await click("鼻锥"); await click("复制部件");
    await until(`document.querySelectorAll('[data-part]').length===9`);
    const setProperty = (name, value) => run(`(() => {const el=${axis(name)};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});
      el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await click("旋转"); await setProperty("Y°", "40");
    await click("缩放"); await setProperty("X", "1.5");
    await setProperty("部件颜色", "#00ff00");
    await click("删除部件"); await until(`document.querySelectorAll('[data-part]').length===8`);
    await click("撤销调整"); await until(`document.querySelectorAll('[data-part]').length===9`);
    await click("隐藏部件 · 尾翼");
    await until(`!!document.querySelector('[data-project-status=saved]')`);
    await win.loadURL(`${origin}/tests/fixtures/three-d-desktop.html`);
    await click("3D 工坊"); await until(`!!document.querySelector('[data-project-status=restored]')`);
    await click("部件");
    await until(`document.querySelectorAll('[data-part]').length===9 && !!document.querySelector('button[title="显示部件 · 尾翼"]')`);
    await click("鼻锥 · 副本 1");
    await until(`${axis("部件颜色")}?.value==='#00ff00'`);
    await click("旋转"); await until(`${axis("Y°")}.value==='40'`);
    await click("缩放"); await until(`${axis("X")}.value==='1.5'`);
    await click("鼻锥"); await until(`${axis("部件颜色")}.value !== '#00ff00'`);
    await click("导出"); await click("导出编辑后的 GLB");
    for (let i = 0; i < 100 && !partSaved; i++) await delay(100);
    assert.equal(partSaved, "completed");
    const edited = await readFile(join(dir, "parts.glb"));
    const partsDoc = JSON.parse(edited.subarray(20, 20 + edited.readUInt32LE(12)).toString());
    assert.equal(partsDoc.meshes.length, 8);
    assert.ok(!partsDoc.nodes.some(node => node.name === "尾翼"));
    const copy = partsDoc.nodes.find(node => node.name === "鼻锥 · 1");
    const copyMaterial = partsDoc.meshes[copy.mesh].primitives[0].material;
    assert.deepEqual(partsDoc.materials[copyMaterial].pbrMetallicRoughness.baseColorFactor, [0,1,0,1]);
    await choose([["parts.glb", [...edited]]]); await ready("GLB");
    await click("部件"); await until(`document.querySelectorAll('[data-part]').length===8`);
    console.log("parts passed: canvas pick, axis drag, undo/redo, clone, delete, visibility, PBR isolation, reload and GLB roundtrip");
    assert.deepEqual(blocked, []);
    console.log("local editor passed: worker, OBJ, GLB roundtrip, glTF+bin, invalid FBX, fullscreen, shortcuts, 360/440/1060, no external or service calls");
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
}
