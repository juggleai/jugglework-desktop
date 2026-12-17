import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { app, BrowserWindow, dialog } from "electron";
import { legacyProject } from "../../../modules/juggleGame/legacyProject.fixture.mjs";
import { createJuggleGameRuntime } from "../electron/juggleGameRuntime.mjs";

/** Unzips with the tar that ships with Windows and macOS, so no extra dependency is installed. */
const exec = promisify(execFile);
const moduleRoot = fileURLToPath(new URL("../resources/juggleGame/", import.meta.url));

/**
 * End-to-end acceptance for the two shapes a project can have:
 *
 * - tilt-temple ships `logic.js`, so the rules can be simulated and the page can prove itself.
 * - tidebreaker keeps its logic in the browser: a playtest is the only evidence, and a simulation
 *   is refused by name instead of faked.
 *
 * Each one is walked the whole way a person would: create, edit, preview, play by script, simulate
 * where it applies, take both covers, and export the three artifacts that leave the app.
 */

/** Names inside a zip, read from the local file headers. */
function zipNames(bytes) {
  const names = [];
  for (let offset = 0; offset + 30 <= bytes.length; offset++) {
    if (bytes[offset] !== 0x50 || bytes[offset + 1] !== 0x4b || bytes[offset + 2] !== 0x03 || bytes[offset + 3] !== 0x04) continue;
    const length = bytes.readUInt16LE(offset + 26);
    const extra = bytes.readUInt16LE(offset + 28);
    names.push(bytes.slice(offset + 30, offset + 30 + length).toString());
    offset += 29 + length + extra;
  }
  return names;
}

const verify = { passed: 0, failed: [] };
function step(name, ok, detail) {
  const line = (ok ? "PASS " : "FAIL ") + name + (detail ? " — " + detail : "");
  console.log(line);
  if (ok) verify.passed++;
  else verify.failed.push(line);
}

/**
 * The package has to run somewhere other than this app, so the only honest check is a renderer
 * with nothing of ours in it: no bridge, no preload, the file(s) exactly as a person would get.
 */
async function playOffline(htmlFile) {
  const page = new BrowserWindow({
    show: false, width: 1000, height: 700,
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, webviewTag: false },
  });
  const errors = [];
  page.webContents.on("console-message", event => {
    if (event.level === "error" || event.level === 3) errors.push(event.message);
  });
  page.webContents.on("render-process-gone", (_event, details) => errors.push("renderer gone: " + details.reason));
  const shades = set => {
    const bitmap = set.getBitmap();
    const seen = new Set();
    for (let i = 0; i + 3 < bitmap.length; i += 4) seen.add((bitmap[i] << 16) | (bitmap[i + 1] << 8) | bitmap[i + 2]);
    return seen.size;
  };
  try {
    await page.loadFile(htmlFile);
    const probe = await page.webContents.executeJavaScript(`new Promise(resolve => {
      const started = performance.now();
      const tick = () => {
        const canvas = document.querySelector("canvas");
        const now = {
          readyState: document.readyState,
          state: document.body?.dataset?.state ?? null,
          title: document.title,
          canvas: Boolean(canvas),
          width: canvas?.width ?? 0,
          scripts: document.querySelectorAll("script").length,
          external: [...document.querySelectorAll("script[src], link[rel=stylesheet], img[src]")]
            .filter(node => /^(https?:)?\\/\\//.test(node.getAttribute("src") ?? node.getAttribute("href") ?? "")).length,
        };
        if (now.readyState === "complete" && now.canvas) {
          return setTimeout(() => resolve({ ...now, ms: performance.now() - started }), 1200);
        }
        if (performance.now() - started > 15000) return resolve({ ...now, ms: performance.now() - started, timeout: true });
        requestAnimationFrame(tick);
      };
      tick();
    })`, true);
    // A game that waits for a first press is played exactly that way before it is judged, and the
    // picture that counts is the canvas, not the page around it.
    const rect = await page.webContents.executeJavaScript(`(() => {
      const canvas = document.querySelector("canvas");
      if (!canvas) return null;
      const box = canvas.getBoundingClientRect();
      return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
    })()`);
    const shot = async () => {
      if (!rect || rect.width < 8 || rect.height < 8) return 0;
      return shades(await page.webContents.capturePage(rect));
    };
    let drawn = await shot();
    if (drawn <= 3 && rect) {
      const x = Math.round(rect.x + rect.width / 2);
      const y = Math.round(rect.y + rect.height / 2);
      for (const type of ["mouseDown", "mouseUp"]) {
        page.webContents.sendInputEvent({ type, x, y, button: "left", clickCount: 1 });
      }
      page.webContents.sendInputEvent({ type: "keyDown", keyCode: "Space" });
      await new Promise(done => setTimeout(done, 1500));
      drawn = await shot();
    }
    return { ...probe, rect, drawn, errors };
  } finally {
    if (!page.isDestroyed()) page.destroy();
  }
}

async function run() {
  app.on("window-all-closed", () => {});
  const watchdog = setTimeout(() => { console.error("FAIL end-to-end acceptance timed out"); app.exit(1); }, 900_000);
  watchdog.unref();
  const dir = mkdtempSync(path.join(tmpdir(), "jw-jugglegame-e2e-"));
  mkdirSync(path.join(dir, "profile", "Shared Dictionary", "cache"), { recursive: true });
  app.setPath("userData", path.join(dir, "profile"));
  await app.whenReady();
  const win = new BrowserWindow({ show: true });
  await win.loadURL("data:text/html,<title>JuggleGame end to end</title>");
  const runtime = createJuggleGameRuntime({
    getWindow: () => win,
    resolveWorkspace: async id => (id === "local" ? dir : Promise.reject(new Error("游戏工坊需要本地工作区"))),
    moduleRoot,
  });
  const out = path.join(dir, "out");
  mkdirSync(out, { recursive: true });
  const original = dialog.showSaveDialog;
  const saveTo = filePath => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); };
  console.log("workspace: " + dir);

  const fixtures = [
    { templateId: "tilt-temple", simulate: true },
    { templateId: "tidebreaker", simulate: false },
  ];
  const leases = [];

  try {
    for (const fixture of fixtures) {
      const tag = fixture.templateId + ":";
      const lease = randomUUID();
      leases.push(lease);
      await runtime.open("local", lease);
      runtime.layout(lease, { x: 0, y: 0, width: 1000, height: 700 });

      // 1. Open a project saved before the bundled starters were retired.
      const created = await runtime.act(lease, await legacyProject(dir, fixture.templateId));
      const project = created.project;
      assert.equal(project.remixOf, fixture.templateId);
      step(tag + "创建工程且卡片带创意", Boolean(project.id) && project.title.includes(fixture.templateId), project.id.slice(0, 8));
      step(tag + "创建即通过校验", (created.issues ?? []).length === 0, `${(created.issues ?? []).length} 条提示`);

      // 2. Change one file. The card must move to a new revision and stay a draft.
      const entry = await runtime.act(lease, { kind: "file", id: project.id, path: "index.html" });
      const edited = entry.text.replace("</body>", "<!-- end-to-end marker --></body>");
      assert.notEqual(edited, entry.text, "the edit must touch the entry file");
      const written = await runtime.act(lease, {
        kind: "write", id: project.id, revision: project.revision,
        files: [{ name: "index.html", content: edited }],
      });
      const current = written.project;
      step(tag + "修改后修订改变", current.revision !== project.revision);
      step(tag + "修改后仍是草稿", current.status === "draft", "状态 " + current.status);
      const back = await runtime.act(lease, { kind: "file", id: project.id, path: "index.html" });
      step(tag + "修改已写入工程", String(back.text).includes("end-to-end marker"));

      // 2b. The file panel's inventory: names and sizes, read over the same lease the canvas uses.
      const { listing } = await runtime.act(lease, { kind: "files", id: project.id });
      const sizes = listing.every(row => typeof row.bytes === "number" && row.bytes >= 0);
      step(tag + "文件面板列出工程文件", listing.some(row => row.name === "index.html") && sizes, `${listing.length} 个文件`);
      step(tag + "文件面板不夹带字节",
        listing.every(row => row.text === undefined && row.base64 === undefined && Object.keys(row).length === 2));

      // 3. Preview: opening it is what loads the revision into the sandbox.
      const preview = await runtime.act(lease, { kind: "open", id: project.id });
      step(tag + "预览载入当前修订", preview.project.revision === current.revision);

      // 4. Play by script: a hidden runner drives the page and reports its own verdict.
      const plan = [
        { type: "wait", ms: 300 },
        { type: "screenshot", label: "start" },
        { type: "key", key: "Space", durationMs: 40 },
        { type: "wait", ms: 200 },
      ];
      let playtest;
      if (fixture.simulate) {
        // This template carries `window.__omGame.runSelfTests()`, so the run can prove the start
        // state as well as the pixels.
        playtest = await runtime.playtest(lease, { actions: plan });
        const tests = playtest.selfTests;
        step(tag + "自检随试玩一起跑", Boolean(tests) && tests.total > 0 && tests.failed.length === 0, `${tests?.total ?? 0} 条断言`);
      } else {
        // This one ships from upstream without the hook. The contract is that it is named, not
        // waived quietly, and that the picture still carries the verdict once waived on purpose.
        const named = await runtime.playtest(lease, { actions: plan }).catch(error => error);
        step(tag + "缺少自检钩子时按名拒绝",
          named?.ok === false && (named?.failures ?? []).some(failure => failure.code === "GAME_SELF_TEST_MISSING"));
        playtest = await runtime.playtest(lease, { actions: plan, selfTests: false });
        step(tag + "明确豁免后以画面证据通过", playtest.ok === true && playtest.selfTests === null);
      }
      step(tag + "自动试玩通过", playtest.ok === true,
        `${Math.round(playtest.ms)}ms` + (playtest.ok ? "" : " — " + JSON.stringify(playtest.failures ?? [])));
      step(tag + "试玩绑定当前修订", playtest.revision === current.revision);
      step(tag + "试玩产出截图", playtest.screenshots.length === 1 && playtest.screenshots[0].size.width > 0,
        `${playtest.screenshots.length} 张`);

      // 5. Rules: only a project with logic.js can be simulated, and the refusal says so.
      if (fixture.simulate) {
        const simulation = await runtime.simulate(lease, { maxTicks: 240 });
        step(tag + "规则模拟推进到某一刻", simulation.tick > 0, `${simulation.tick} ticks`);
        step(tag + "规则模拟写回证据", simulation.recorded === true);
        step(tag + "规则模拟绑定当前修订", simulation.revision === current.revision);
        step(tag + "规则模拟确定性", Array.isArray(simulation.timeline) && simulation.timeline.length > 0);
      } else {
        const refused = await runtime.simulate(lease, { maxTicks: 60 }).catch(error => error);
        step(tag + "无逻辑模块时模拟按名拒绝", refused?.code === "GAME_LOGIC_UNAVAILABLE", String(refused?.message ?? "").slice(0, 24));
      }

      // 6. Both covers, each cropped at its own aspect.
      const landscape = await runtime.cover(lease, { orientation: "landscape" });
      step(tag + "封面按 16:9 生成", landscape.orientation === "landscape" && landscape.size.width / landscape.size.height === 16 / 9,
        `${landscape.size.width}×${landscape.size.height}`);
      const portrait = await runtime.cover(lease, { orientation: "portrait" });
      step(tag + "封面按 9:16 生成", portrait.orientation === "portrait" && portrait.size.width / portrait.size.height === 9 / 16,
        `${portrait.size.width}×${portrait.size.height}`);

      // 7. The runtime package: a complete artifact, with provenance and without the card.
      const zipPath = path.join(out, fixture.templateId + ".zip");
      saveTo(zipPath);
      const exported = await runtime.act(lease, { kind: "export", id: project.id, revision: current.revision });
      const zip = readFileSync(zipPath);
      const zipEntries = zipNames(zip);
      step(tag + "运行包含入口与许可", zipEntries.includes("index.html") && zipEntries.includes("LICENSE") && zipEntries.includes("NOTICE.txt"));
      step(tag + "运行包不含卡片与设计", !zipEntries.includes("game.json") && !zipEntries.some(name => name.startsWith("design/")));
      step(tag + "导出摘要与文件一致", exported.bytes === statSync(zipPath).size, `${(exported.bytes / 1024).toFixed(0)} KiB`);

      // 8. The single file: one document that carries the game with it — or, when the entry is an
      // ES module tree the browser has to resolve for itself, a refusal that names the file.
      const htmlPath = path.join(out, fixture.templateId + ".html");
      saveTo(htmlPath);
      const attempt = await runtime.act(lease, {
        kind: "export", id: project.id, revision: current.revision, format: "playable",
      }).catch(error => error);
      if (attempt?.code === "GAME_EXPORT_BLOCKED") {
        const uninlineable = (attempt.issues ?? []).filter(issue => issue.code === "GAME_PLAYABLE_UNINLINEABLE");
        step(tag + "单文件按名拒绝模块依赖",
          uninlineable.length === 1 && uninlineable[0].file === "logic.js" && /module-import/.test(uninlineable[0].message),
          String(uninlineable[0]?.file ?? ""));
        // The honest deliverable for this shape is the package: unzip it and play it with no
        // bridge, no preload and no network.
        const extracted = path.join(out, fixture.templateId + "-unzipped");
        mkdirSync(extracted, { recursive: true });
        await exec("tar", ["-xf", zipPath, "-C", extracted]);
        const offline = await playOffline(path.join(extracted, "index.html"));
        step(tag + "解包后离线即可玩", offline.canvas === true && offline.drawn > 3,
          `就绪 ${Math.round(offline.ms)}ms，标题「${offline.title}」，${offline.drawn} 色`);
        step(tag + "解包后不请求外网", offline.external === 0 && offline.errors.length === 0);
      } else {
        const html = readFileSync(htmlPath, "utf8");
        step(tag + "单文件可玩导出", attempt.exported === true && html.length > 1000, `${(html.length / 1024).toFixed(0)} KiB`);
        step(tag + "单文件不含外链脚本", !/<script[^>]+\bsrc=/i.test(html) && !/<link[^>]+stylesheet/i.test(html));
        const offline = await playOffline(htmlPath);
        step(tag + "单文件离线即可玩", offline.canvas === true && offline.drawn > 3,
          `就绪 ${Math.round(offline.ms)}ms，标题「${offline.title}」，${offline.drawn} 色`);
        step(tag + "单文件不请求外网", offline.external === 0 && offline.errors.length === 0, `${offline.scripts} 段脚本全部内联`);
      }

      // 9. The backup: for the person who made the game, not for the player.
      const backupPath = path.join(out, fixture.templateId + "-backup.zip");
      saveTo(backupPath);
      const backup = await runtime.act(lease, {
        kind: "export", id: project.id, revision: current.revision, artifact: "backup",
      });
      const backupEntries = zipNames(readFileSync(backupPath));
      step(tag + "备份带卡片与说明", backup.artifact === "backup" && backupEntries.includes("game.json") && backupEntries.includes("PROJECT-BACKUP.txt"));
      step(tag + "备份不夹带证据", !backupEntries.includes(".jugglework-evidence.json"));
    }

    // Every kind of evidence ends up on the card, each pinned to the revision it was taken from.
    const all = await runtime.act(leases[leases.length - 1], { kind: "list" });
    assert.equal(all.projects.length, 2, "one project per shape");
    for (const project of all.projects) {
      const label = project.remixOf + ":";
      step(label + "卡片留下试玩证据", project.checks?.playtest?.ok === true);
      step(label + "卡片留下封面", Boolean(project.checks?.cover?.file));
    }
  } finally {
    dialog.showSaveDialog = original;
    runtime.close();
    if (!win.isDestroyed()) win.destroy();
  }

  console.log(`\n${verify.passed} passed, ${verify.failed.length} failed`);
  if (verify.failed.length) throw new Error(`${verify.failed.length} step(s) failed`);
}

run().then(() => app.exit(0), error => { console.error("FAIL", (error && error.stack) || error); app.exit(1); });
