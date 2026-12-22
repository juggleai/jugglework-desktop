import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import {
  normalizePlaytestPlan, normalizeSelfTests, wantsSelfTests as shouldRunSelfTests,
  frameStats, isBlank, sheetLayout,
} from "./juggleGamePlaytest.mjs";
import { composeSheet, decodePng } from "./juggleGameSheet.mjs";
import { normalizeSimulation } from "./juggleGameSimulation.mjs";
import { normalizeCover, coverCrop } from "./juggleGameCover.mjs";
import { observationAction, observationProjectId } from "./juggleGameHost.mjs";
import { requireInstalledJuggleGameService } from "./juggleGamePlugin.mjs";

const simulationTimeoutMs = 15_000;

const { BrowserWindow, WebContentsView, session, utilityProcess, dialog, app } = createRequire(import.meta.url)("electron");
const unavailable = () => new Error("游戏工坊已关闭，请重新打开");
const contentPolicy = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; font-src 'self'; connect-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'";

const mimeTypes = new Map([
  [".html", "text/html; charset=utf-8"], [".htm", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"], [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"], [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"], [".webp", "image/webp"], [".png", "image/png"],
  [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".gif", "image/gif"],
  [".mp3", "audio/mpeg"], [".ogg", "audio/ogg"], [".wav", "audio/wav"],
  [".mp4", "video/mp4"], [".webm", "video/webm"], [".woff2", "font/woff2"], [".woff", "font/woff"],
]);
const contentType = name => mimeTypes.get(path.extname(name).toLowerCase()) ?? "application/octet-stream";

/**
 * The simulation harness is served from the workshop, not from the project, so a game cannot
 * replace it. It runs inside the playtest renderer: no node, no filesystem, no network, and a
 * window that can be destroyed when agent-authored rules refuse to return.
 */
const harnessScript = `
import { normalizeSimulation, simulate } from "/__jugglegame/rules.mjs";
window.__juggleSimulate = async input => {
  let plan;
  try { plan = normalizeSimulation(input); }
  catch (error) { return { error: { code: error.code || "GAME_SIMULATION_INVALID", message: error.message, hint: error.hint } }; }
  let rules;
  try { rules = await import("/logic.js"); }
  catch (error) { return { error: { code: "GAME_SIMULATION_INVALID", message: "无法加载 logic.js：" + String((error && error.message) || error) } }; }
  try { return { report: simulate(rules, plan) }; }
  catch (error) { return { error: { code: error.code || "GAME_SIMULATION_FAILED", message: String((error && error.message) || error), hint: error.hint } }; }
};
`;

const harnessHtml = `<!doctype html><meta charset="utf-8"><title>rules</title>
<script type="module" src="/__jugglegame/simulate.js"></script>
<body data-state="loading"></body>`;

/** The very module the unit tests exercise, served to the renderer so both run identical rules. */
const harnessRules = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "juggleGameSimulation.mjs"), "utf8");

// The package ships with the app, so it is read only when its shape is one this
// build knows and every file still hashes to what the packager recorded.
async function verifyResources(root) {
  const manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8"));
  if (manifest.version !== 3 || !Array.isArray(manifest.templates) || manifest.templates.length ||
      !["service.mjs", "LICENSE", "NOTICE.txt"].every(name => manifest.files?.[name]) ||
      Object.keys(manifest.files).length !== 3) {
    throw new Error("游戏工坊资源清单无效");
  }
  for (const [name, expected] of Object.entries(manifest.files)) {
    if (name.split("/").some(part => !part || part === "..") || path.isAbsolute(name)) throw new Error("无效资源路径");
    const hash = createHash("sha256").update(await readFile(path.join(root, name))).digest("hex");
    if (hash !== expected) throw new Error("游戏工坊资源校验失败：" + name);
  }
}

export function createJuggleGameRuntime({ getWindow, resolveWorkspace, moduleRoot = undefined, resolveInstalledService, downloadedOnly = false }) {
  let current;
  let generation = 0;
  const children = new Set();
  const useDownloaded = downloadedOnly || (!app.isPackaged && process.env.JUGGLEWORK_DEV_MODE === "1");

  async function resolveService() {
    if (useDownloaded) return await requireInstalledJuggleGameService(resolveInstalledService);
    if (!moduleRoot) throw new Error("Game Workshop module root is required for standalone use");
    await verifyResources(moduleRoot);
    return path.join(moduleRoot, "service.mjs");
  }

  // A local package lifecycle caller must wait for the service to release its installed files.
  async function drain() {
    generation++;
    close();
    await Promise.all(children);
  }

  function close(lease) {
    const ctx = current;
    if (!ctx || (lease !== undefined && ctx.lease !== lease)) return;
    current = undefined;
    for (const request of ctx.requests.values()) request.reject(unavailable());
    ctx.requests.clear();
    if (ctx.view) {
      const win = getWindow();
      if (win && !win.isDestroyed()) win.contentView.removeChildView(ctx.view);
      if (!ctx.view.webContents.isDestroyed()) ctx.view.webContents.close();
    }
    if (ctx.runner && !ctx.runner.isDestroyed()) ctx.runner.destroy();
    ctx.session?.protocol.unhandle("https");
    ctx.files.clear();
    ctx.child?.kill();
  }

  function request(ctx, input) {
    if (current !== ctx || !ctx.child) throw unavailable();
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { close(ctx.lease); }, 30_000);
      ctx.requests.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      try { ctx.child.postMessage({ id, input }); }
      catch (error) { clearTimeout(timer); ctx.requests.delete(id); reject(error); }
    });
  }

  function layout(lease, rect) {
    const ctx = current;
    if (!ctx || ctx.lease !== lease) return;
    ctx.bounds = rect;
    const win = getWindow();
    if (!win || !ctx.view) return;
    // The host window can be torn down while a run is in flight; laying out is best effort.
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) {
      ctx.view.setVisible(false);
      return;
    }
    const zoom = win.webContents.getZoomFactor();
    const [maxW, maxH] = win.getContentSize();
    const x = Math.max(0, Math.round(rect.x * zoom)), y = Math.max(0, Math.round(rect.y * zoom));
    const width = Math.min(maxW - x, Math.round(rect.width * zoom));
    const height = Math.min(maxH - y, Math.round(rect.height * zoom));
    if (width < 1 || height < 1) { ctx.view.setVisible(false); return; }
    ctx.view.setBounds({ x, y, width, height });
    ctx.view.setVisible(true);
  }

  function createPreview(ctx) {
    const isolated = session.fromPartition("jugglegame-" + ctx.lease, { cache: false });
    ctx.session = isolated;
    isolated.setPermissionRequestHandler((_wc, _permission, reply) => reply(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.on("will-download", event => event.preventDefault());
    isolated.webRequest.onBeforeRequest((details, reply) => reply({ cancel:
      details.method !== "GET" || new URL(details.url).origin !== ctx.origin }));
    isolated.protocol.handle("https", req => {
      const url = new URL(req.url);
      if (req.method !== "GET" || url.origin !== ctx.origin) return new Response(null, { status: 404 });
      const headers = {
        "Content-Type": contentType(url.pathname),
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": contentPolicy, "Referrer-Policy": "no-referrer",
      };
      // Reserved paths the workshop serves itself; a project file can never shadow them.
      if (url.pathname === "/__jugglegame/simulate.html") {
        return new Response(harnessHtml, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
      }
      if (url.pathname === "/__jugglegame/simulate.js") {
        return new Response(harnessScript, { headers });
      }
      if (url.pathname === "/__jugglegame/rules.mjs") {
        return new Response(harnessRules, { headers });
      }
      const file = ctx.files.get(url.pathname);
      if (!file) return new Response(null, { status: 404 });
      return new Response(file, { headers });
    });
    const view = new WebContentsView({ webPreferences: { session: isolated, sandbox: true,
      nodeIntegration: false, contextIsolation: true, webviewTag: false, devTools: false,
      disableDialogs: true } });
    ctx.view = view;
    view.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    view.webContents.on("will-navigate", e => e.preventDefault());
    view.webContents.on("will-frame-navigate", e => e.preventDefault());
    view.webContents.on("render-process-gone", () => { if (current === ctx) close(ctx.lease); });
    view.setVisible(false);
    // The host window can already be gone while the workshop is still running its checks; the view
    // then stays detached instead of taking the whole session down with a throw.
    const win = getWindow();
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.contentView.addChildView(view);
  }

  /**
   * The playtest runner is a second view onto the same origin and the same isolated session,
   * never a second sandbox: no preload, no bridge, no navigation, no downloads. It is hidden from
   * the user so a playtest never steals focus or covers the preview.
   */
  function createRunner(ctx, size = { width: 1280, height: 720 }) {
    if (ctx.runner && !ctx.runner.isDestroyed()) {
      const [width, height] = ctx.runner.getContentSize();
      if (width !== size.width || height !== size.height) ctx.runner.setContentSize(size.width, size.height);
      return ctx.runner;
    }
    const runner = new BrowserWindow({
      show: false, width: size.width, height: size.height, frame: false, skipTaskbar: true,
      webPreferences: {
        session: ctx.session, sandbox: true, nodeIntegration: false, contextIsolation: true,
        webviewTag: false, devTools: false, disableDialogs: true, spellcheck: false,
        backgroundThrottling: false,
      },
    });
    ctx.runner = runner;
    const contents = runner.webContents;
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", event => event.preventDefault());
    contents.on("will-frame-navigate", event => event.preventDefault());
    contents.on("render-process-gone", () => { if (current === ctx) close(ctx.lease); });
    return runner;
  }

  async function open(workspaceId, lease) {
    if (typeof lease !== "string" || !/^[\da-f-]{36}$/i.test(lease)) throw new Error("无效的游戏工坊会话");
    close();
    const ctx = { workspaceId, lease, root: "", requests: new Map(), files: new Map(), bounds: null };
    current = ctx;
    try {
      const [root, servicePath] = await Promise.all([resolveWorkspace(workspaceId), resolveService()]);
      ctx.root = root;
      if (current !== ctx) throw unavailable();
      const child = utilityProcess.fork(servicePath, [root], {
        serviceName: "JuggleWork JuggleGame", env: {}, stdio: "ignore",
      });
      ctx.child = child;
      const exited = new Promise(resolve => child.once("exit", resolve));
      children.add(exited);
      void exited.then(() => children.delete(exited));
      // Identity, not lease: a reopened workspace reuses its lease, and a dying child from the
      // previous open must not close the context that replaced it.
      child.on("exit", () => { if (current === ctx) close(ctx.lease); });
      child.on("error", () => { if (current === ctx) close(ctx.lease); });
      child.on("message", ({ id, result, error, code, issues }) => {
        const pending = ctx.requests.get(id);
        if (!pending) return;
        ctx.requests.delete(id);
        if (error) {
          // The service owns the error vocabulary; dropping the code here would turn every
          // refusal into an anonymous failure at the renderer and tool boundary.
          const failure = Object.assign(new Error(error), {
            ...(typeof code === "string" ? { code } : {}),
            ...(Array.isArray(issues) ? { issues: issues.slice(0, 20) } : {}),
          });
          pending.reject(failure);
        } else pending.resolve(result);
      });
      return { ...(await request(ctx, { kind: "list" })), workspaceRoot: root };
    } catch (error) { if (current === ctx) close(lease); throw error; }
  }

  /** Two animation frames on a fresh document: long enough for a first paint, short enough to keep. */
  async function settle(contents) {
    await contents.executeJavaScript(
      "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
      true,
    );
  }

  /**
   * A game is ready when the document is complete and, if it advertises a phase, when the phase
   * has left "loading". Templates do; a plain page without phases is ready as soon as it loads.
   */
  async function waitForReady(contents, waitForReadyMs) {
    const deadline = Date.now() + waitForReadyMs;
    for (;;) {
      const ready = await contents.executeJavaScript(
        "(() => { const state = document.body && document.body.dataset ? document.body.dataset.state : undefined; return { complete: document.readyState === 'complete', phase: state ?? null }; })()",
        true,
      );
      if (ready.complete && ready.phase !== "loading") return ready;
      if (Date.now() > deadline) return { ...ready, timedOut: true };
      await delay(80);
    }
  }

  /** Same-origin resources the page failed to load, as the renderer itself reports them. */
  async function failedResources(contents) {
    return await contents.executeJavaScript(
      `(() => {
        const entries = performance.getEntriesByType("resource");
        return entries
          .filter(entry => typeof entry.responseStatus === "number" ? entry.responseStatus >= 400 : false)
          .map(entry => ({ name: entry.name.split("/").pop(), status: entry.responseStatus }));
      })()`,
      true,
    );
  }

  /**
   * What the run is allowed to see. A renderer that cannot produce a readable frame, or a Chromium
   * that reports compositing unavailable, leaves the game unverified — never "passed" and never
   * "failed", because nothing about the game was actually observed.
   */
  function environmentOf() {
    let gpu = null;
    try {
      const status = app.getGPUFeatureStatus();
      gpu = { compositing: status?.gpu_compositing ?? null };
    } catch { /* reporting the environment must never be the reason a run dies */ }
    let acceleration = null;
    try { acceleration = app.isHardwareAccelerationEnabled?.() ?? null; } catch { /* same */ }
    return {
      platform: process.platform,
      arch: process.arch,
      electron: process.versions.electron,
      chromium: process.versions.chrome,
      runner: "hidden-window",
      acceleration,
      ...(gpu ? { gpu } : {}),
    };
  }

  function unverified(reason) {
    const error = Object.assign(new Error(reason), { code: "GAME_PLAYTEST_UNVERIFIED" });
    return error;
  }

  /** The dialog asks for the artifact the person asked for: a package, a playable, or a backup. */
  function saveOptions(artifact, format) {
    if (artifact === "backup") {
      return { defaultPath: "JuggleGame-project.zip", filters: [{ name: "JuggleGame 工程备份", extensions: ["zip"] }] };
    }
    if (format === "playable") {
      return { defaultPath: "JuggleGame.html", filters: [{ name: "单文件可玩广告", extensions: ["html"] }] };
    }
    return { defaultPath: "JuggleGame.zip", filters: [{ name: "HTML5 ZIP", extensions: ["zip"] }] };
  }

  async function frameOf(contents) {
    const image = await contents.capturePage();
    const { width, height } = image.getSize();
    if (!image.isEmpty() && width > 0 && height > 0) {
      return { image, stats: frameStats({ bgra: image.toBitmap(), width, height }) };
    }
    throw unverified("渲染器没有产生可读的帧：离屏渲染或 GPU 不可用");
  }

  /**
   * One capture speaks for itself; several only help side by side. The sheet is composed from the
   * captured bytes — the sandbox blocks non-project origins, so reusing the runner to render a
   * preview page would mean punching a hole in the isolation it is supposed to prove.
   */
  function contactSheet(shots) {
    const layout = sheetLayout(shots.map(shot => shot.size));
    if (!layout) return null;
    const images = shots.map(shot => decodePng(shot.image.toPNG()));
    return composeSheet(images, layout).toString("base64");
  }

  /**
   * Runs a validated script against the current game in the hidden runner. The plan is checked
   * before the runner exists, so an invalid script cannot start a renderer.
   */
  async function playtest(lease, input) {
    const ctx = current;
    if (!ctx || ctx.lease !== lease) throw unavailable();
    if (!ctx.origin) throw new Error("请先打开一个游戏再试玩");
    if (ctx.playing) {
      const busy = Object.assign(new Error("上一轮试玩还没有结束"), { code: "GAME_PLAYTEST_BUSY" });
      throw busy;
    }
    const plan = normalizePlaytestPlan(input);
    const selfTestsEnabled = shouldRunSelfTests(input);
    const waitForReadyMs = Math.min(30_000, Math.max(0, Number(input?.waitForReadyMs ?? 10_000)));
    ctx.playing = true;
    const started = performance.now();
    const failures = [];
    const warnings = [];
    try {
      let runner;
      try {
        runner = createRunner(ctx);
      } catch (error) {
        throw unverified("无法创建离屏试玩视图：" + ((error && error.message) || error));
      }
      const contents = runner.webContents;
      // A fresh document per run: one script must never inherit another script's state.
      try {
        await contents.loadURL(ctx.origin + "/index.html");
      } catch (error) {
        throw unverified("试玩视图无法加载页面：" + ((error && error.message) || error));
      }
      if (current !== ctx) throw unavailable();
      await settle(contents);

      const ready = await waitForReady(contents, waitForReadyMs);
      if (ready.timedOut) {
        failures.push({ code: "GAME_PLAYTEST_NOT_READY", message: "游戏在 " + waitForReadyMs + " 毫秒内没有离开加载状态" });
      }
      const missing = await failedResources(contents);
      if (missing.length) {
        failures.push({ code: "GAME_ASSET_LOAD_FAILED", message: "页面引用的资源没有加载成功", files: missing });
      }

      const before = await frameOf(contents);
      if (isBlank(before.stats)) {
        failures.push({ code: "GAME_BLANK_SCREEN", message: "画面几乎纯色，可能没有渲染内容" });
      }

      // Self-tests run on the freshly loaded page, before the script moves anything: a script that
      // happens to fix the board must not make a broken start look healthy.
      let selfTests = null;
      if (selfTestsEnabled) {
        const observed = await contents.executeJavaScript(`(async () => {
          const game = window.__omGame;
          const hook = game && game.runSelfTests;
          if (typeof hook !== "function") return { missing: true };
          try { return { value: await hook.call(game) }; }
          catch (error) { return { threw: String((error && error.message) || error) }; }
        })()`, true);
        if (observed?.missing) {
          failures.push({
            code: "GAME_SELF_TEST_MISSING",
            message: "工程没有暴露 window.__omGame.runSelfTests()，无法自证启动与规则状态",
            hint: "在页面里挂 window.__omGame = { runSelfTests() { return { ready: { pass: true, detail: \"…\" } }; } }",
          });
        } else if (observed?.threw) {
          failures.push({ code: "GAME_SELF_TEST_INVALID", message: "自检钩子抛出异常：" + observed.threw.slice(0, 200) });
        } else {
          try {
            const reported = normalizeSelfTests(observed?.value);
            const failed = reported.filter(entry => !entry.pass);
            selfTests = { total: reported.length, failed: failed.map(entry => entry.name) };
            if (failed.length) {
              failures.push({
                code: "GAME_SELF_TEST_FAILED",
                message: "自检有 " + failed.length + " 个断言未通过",
                tests: failed.map(entry => ({ name: entry.name, ...(entry.detail ? { detail: entry.detail } : {}) })),
              });
            }
          } catch (error) {
            failures.push({
              code: "GAME_SELF_TEST_INVALID",
              message: error.message,
              ...(error.hint ? { hint: error.hint } : {}),
            });
          }
        }
      }

      const actions = [];
      const screenshots = [];
      let phase = ready.phase;
      for (const step of plan) {
        if (step.type === "wait") {
          await delay(step.ms);
        } else if (step.type === "key") {
          contents.sendInputEvent({ type: "keyDown", keyCode: step.key });
          if (step.durationMs) await delay(step.durationMs);
          contents.sendInputEvent({ type: "keyUp", keyCode: step.key });
        } else if (step.type === "mouse") {
          contents.sendInputEvent({ type: "mouseMove", x: step.x, y: step.y });
          if (step.action === "click") {
            contents.sendInputEvent({ type: "mouseDown", x: step.x, y: step.y, button: "left", clickCount: 1 });
            contents.sendInputEvent({ type: "mouseUp", x: step.x, y: step.y, button: "left", clickCount: 1 });
          }
        } else {
          const frame = await frameOf(contents);
          screenshots.push({ label: step.label ?? "shot-" + (screenshots.length + 1), size: frame.image.getSize(), image: frame.image });
        }
        actions.push(step.type === "screenshot" ? { type: "screenshot", label: screenshots.at(-1)?.label } : step);
      }

      // A script that touched the game must have changed something: pixels or the reported phase.
      const touched = plan.some(step => step.type === "key" || (step.type === "mouse" && step.action === "click"));
      let after = before;
      if (touched) {
        await settle(contents);
        after = await frameOf(contents);
        const response = await contents.executeJavaScript(
          "(() => { const state = document.body && document.body.dataset ? document.body.dataset.state : undefined; return state ?? null; })()",
          true,
        );
        const changed = after.stats.signature !== before.stats.signature || response !== phase;
        if (!changed) {
          failures.push({
            code: "GAME_NO_VISUAL_RESPONSE",
            message: "脚本输入之后画面与状态都没有变化",
            hint: "确认按键是否被游戏处理，或改用 mouse 点击开始按钮",
          });
        }
        phase = response;
      } else if (!isBlank(before.stats)) {
        warnings.push({ code: "GAME_STATIC_SCREEN", message: "脚本没有输入，画面保持静态，不能证明游戏可以交互" });
      }

      // Screenshots leave as bytes: a path is only useful if something wrote the file, and the
      // service is the only writer that knows where diagnostics may land.
      const captured = screenshots.map(({ label, image }) => ({
        label, size: image.getSize(), image, data: image.toPNG().toString("base64"),
      }));
      const result = {
        ok: failures.length === 0,
        ms: Math.round(performance.now() - started),
        phase,
        revision: ctx.revision,
        actions,
        screenshots: captured.map(({ label, size }) => ({ label, size })),
        selfTests,
        sheet: null,
        failures,
        warnings,
        environment: environmentOf(),
        // A person pressing play and an agent driving a script are different evidence.
        via: input?.human === true ? "human" : "auto",
      };
      // The service owns evidence, so the conclusion leaves through the same queue as every write.
      await record(ctx, result, { failures, warnings, captured });
      return result;
    } catch (error) {
      if (error?.code !== "GAME_PLAYTEST_UNVERIFIED") throw error;
      const result = {
        ok: false,
        verified: false,
        reason: error.message,
        ms: Math.round(performance.now() - started),
        phase: null,
        revision: ctx.revision,
        actions: [],
        screenshots: [],
        selfTests: null,
        sheet: null,
        failures: [{ code: "GAME_PLAYTEST_UNVERIFIED", message: error.message }],
        warnings: [],
        environment: environmentOf(),
      };
      await record(ctx, result, { failures: result.failures, warnings: [], captured: [] });
      return result;
    } finally {
      ctx.playing = false;
    }
  }

  /** Evidence is bookkeeping: a failed write never turns an observation into a thrown error. */
  async function record(target, result, { failures, warnings, captured }) {
    result.recorded = false;
    if (!target.projectId || !target.revision) return;
    try {
      if (captured.length > 1) result.sheet = contactSheet(captured);
      const stored = await request(target, {
        kind: "playtest", id: target.projectId, revision: target.revision,
        ok: result.ok, verified: result.verified !== false, ms: result.ms,
        // Recorded, not inferred: the badge must not call a scripted run "human".
        via: result.via === "human" ? "human" : "auto",
        failures, warnings, environment: result.environment,
        selfTests: result.selfTests,
        screenshots: captured.map(({ label, data }) => ({ label, data })), sheet: result.sheet,
      });
      result.recorded = true;
      result.files = stored?.playtest?.screenshots ?? [];
      result.sheetFile = stored?.playtest?.sheet ?? null;
    } catch {
      // A failed bookkeeping write must not turn a real observation into a thrown error.
    }
  }

  /**
   * Rules without a browser window of their own: the module is imported by the sandboxed harness,
   * so it has no filesystem, no network and no host. A rule that never returns is stopped by
   * destroying that window — the only interruption that a synchronous loop cannot ignore.
   */
  async function simulate(lease, input) {
    const ctx = current;
    if (!ctx || ctx.lease !== lease) throw unavailable();
    if (!ctx.origin) throw new Error("请先打开一个游戏再模拟规则");
    const plan = normalizeSimulation(input);
    if (!ctx.logic) {
      const missing = Object.assign(new Error("该工程没有 logic.js，规则模拟无从谈起"), {
        code: "GAME_LOGIC_UNAVAILABLE",
        hint: "没有逻辑模块的工程请改用自动试玩：playtest 会驱动真实画面",
      });
      throw missing;
    }
    if (ctx.simulating) {
      const busy = Object.assign(new Error("上一轮规则模拟还没有结束"), { code: "GAME_SIMULATION_BUSY" });
      throw busy;
    }
    ctx.simulating = true;
    const started = performance.now();
    try {
      const runner = createRunner(ctx);
      await runner.webContents.loadURL(ctx.origin + "/__jugglegame/simulate.html");
      if (current !== ctx) throw unavailable();
      const outcome = await Promise.race([
        runner.webContents.executeJavaScript(`window.__juggleSimulate(${JSON.stringify(input ?? {})})`, true),
        delay(simulationTimeoutMs).then(() => ({ timeout: true })),
      ]);
      if (outcome?.timeout) {
        // A hung rule is only interruptible from outside its own thread.
        if (ctx.runner && !ctx.runner.isDestroyed()) ctx.runner.destroy();
        ctx.runner = null;
        const hung = Object.assign(new Error("规则在 " + simulationTimeoutMs + " 毫秒内没有返回，已终止"), { code: "GAME_SIMULATION_TIMEOUT" });
        throw hung;
      }
      if (outcome?.error) {
        const error = Object.assign(new Error(outcome.error.message), {
          code: outcome.error.code,
          ...(outcome.error.hint ? { hint: outcome.error.hint } : {}),
        });
        throw error;
      }
      const report = outcome.report;
      const result = { ...report, ms: Math.round(performance.now() - started), revision: ctx.revision, environment: environmentOf(), recorded: false };
      // Rules evidence is recorded beside the playtest conclusion, never folded into it.
      if (ctx.projectId && ctx.revision) {
        try {
          await request(ctx, {
            kind: "simulate", id: ctx.projectId, revision: ctx.revision,
            ok: true, over: result.over === true, winners: result.winners,
            tick: result.tick, scripts: plan.scripts, ms: result.ms, environment: result.environment,
          });
          result.recorded = true;
        } catch {
          // A failed bookkeeping write must not turn a real observation into a thrown error.
        }
      }
      return result;
    } catch (error) {
      if (error?.code) throw error;
      // Anything else came from a dead renderer or a page that would not load.
      const failed = Object.assign(new Error("规则模拟无法执行：" + ((error && error.message) || error)), { code: "GAME_SIMULATION_FAILED" });
      throw failed;
    } finally {
      ctx.simulating = false;
    }
  }

  /**
   * Cover art is captured, not drawn: the same page a player sees, cropped to the ratio a
   * storefront asks for. A blank frame is refused here, before any bytes exist, because a solid
   * colour would otherwise become a valid-looking cover for a game that never rendered.
   */
  async function cover(lease, input) {
    const ctx = current;
    if (!ctx || ctx.lease !== lease) throw unavailable();
    if (!ctx.origin) throw new Error("请先打开一个游戏再截取封面");
    const plan = normalizeCover(input);
    if (ctx.covering) {
      const busy = Object.assign(new Error("上一张封面还没有截完"), { code: "GAME_COVER_BUSY" });
      throw busy;
    }
    ctx.covering = true;
    const started = performance.now();
    try {
      // The frame is rendered at the cover's own aspect, so the crop is a no-op instead of an
      // upscale: a 9:16 cover taken from a 16:9 window would otherwise be mostly invented pixels.
      const source = plan.orientation === "landscape" ? { width: 1280, height: 720 } : { width: 720, height: 1280 };
      const runner = createRunner(ctx, source);
      await runner.webContents.loadURL(ctx.origin + "/index.html");
      if (current !== ctx) throw unavailable();
      await settle(runner.webContents);
      const ready = await waitForReady(runner.webContents, 10_000);
      const missing = await failedResources(runner.webContents);
      if (ready.timedOut || missing.length) {
        const refused = Object.assign(new Error(ready.timedOut
          ? "游戏在 10 秒内没有离开加载状态，封面会截到加载画面"
          : "页面资源没有加载成功，封面会截到残缺画面"),
          { code: "GAME_COVER_UNREADY", ...(missing.length ? { files: missing } : {}) });
        throw refused;
      }

      const frame = await frameOf(runner.webContents);
      const crop = coverCrop(frame.image.getSize(), plan);
      const cropped = frame.image.crop(crop);
      const size = cropped.getSize();
      const stats = frameStats({ bgra: cropped.toBitmap(), width: size.width, height: size.height });
      if (isBlank(stats)) {
        const blank = Object.assign(new Error("封面区域几乎纯色（方差 " + stats.variance.toFixed(1) + "），可能没有渲染内容"), { code: "GAME_COVER_BLANK" });
        throw blank;
      }
      const image = size.width === plan.width && size.height === plan.height
        ? cropped
        : cropped.resize({ width: plan.width, height: plan.height, quality: "best" });
      const result = {
        ok: true,
        verified: true,
        orientation: plan.orientation,
        size: image.getSize(),
        source: frame.image.getSize(),
        crop,
        ms: Math.round(performance.now() - started),
        revision: ctx.revision,
        environment: environmentOf(),
        recorded: false,
        png: image.toPNG().toString("base64"),
      };
      // The service owns the disk: a cover only exists once it has been written and pinned.
      if (ctx.projectId && ctx.revision) {
        try {
          const stored = await request(ctx, {
            kind: "cover", id: ctx.projectId, revision: ctx.revision,
            orientation: plan.orientation, width: result.size.width, height: result.size.height,
            environment: result.environment, png: result.png,
          });
          result.recorded = true;
          result.file = stored?.cover?.file ?? null;
          result.bytes = stored?.cover?.bytes ?? null;
        } catch {
          // A failed write must not turn a captured cover into a thrown error.
        }
      }
      return result;
    } finally {
      ctx.covering = false;
    }
  }

  /**
   * An agent has no workshop window, but it still needs the same sandbox. If this workspace is
   * already open, its lease is reused so the agent never disturbs the preview a person is looking
   * at; otherwise a temporary lease runs the work and the previous workspace is put back.
   */
  // Export is the one action that writes a file; it goes through the same lease and the same act.
  const actions = { playtest, simulate, cover, export: (lease, input) => act(lease, { kind: "export", ...input }) };

  async function runIn(workspaceId, action, input) {
    const run = actions[observationAction(action)];
    if (typeof workspaceId !== "string" || !workspaceId.trim()) {
      const missing = Object.assign(new Error("无法确定这次观测属于哪个工作区"), { code: "GAME_WORKSPACE_UNAVAILABLE" });
      throw missing;
    }
    const projectId = observationProjectId(input);
    const { projectId: _ignored, ...observation } = input ?? {};
    const observe = async lease => {
      // Opening the project is what pins the observation to a revision and pulls fresh bytes.
      await act(lease, { kind: "open", id: projectId });
      // Export is the one action that names the project again, because it writes a file for it.
      return await run(lease, action === "export" ? { ...observation, id: projectId } : observation);
    };
    const already = current && current.workspaceId === workspaceId ? current : null;
    if (already) return await observe(already.lease);
    const previous = current ? { workspaceId: current.workspaceId, lease: current.lease } : null;
    const startedIn = generation;
    const lease = randomUUID();
    try {
      // Opening this workspace closes whatever was open, so the restore below is not optional.
      await open(workspaceId, lease);
      return await observe(lease);
    } finally {
      if (current?.lease === lease) close();
      // A failed observation must not leave someone else's preview torn down.
      if (previous && !current && generation === startedIn) {
        await open(previous.workspaceId, previous.lease).catch(() => {});
      }
    }
  }

  async function act(lease, input) {
    const ctx = current;
    if (!ctx || ctx.lease !== lease) throw unavailable();
    if (ctx.busy) throw new Error("游戏工坊正在处理上一项操作");
    ctx.busy = true;
    try {
      if (input.kind === "stop-template") {
        if (!ctx.templatePreview) return {};
        ctx.templatePreview = false;
        layout(lease, null);
        ctx.files.clear();
        void ctx.view?.webContents.loadURL("about:blank").catch(() => {});
        return {};
      }
      if (input.kind === "try-template") {
        const id = input.templateId;
        if (typeof id !== "string" || !/^[a-z0-9-]+$/.test(id)) throw new Error("无效模板标识");
        const files = new Map();
        if (!input.verifiedTemplate) throw new Error("模板不存在");
        const { entry, files: snapshot } = input.verifiedTemplate;
        if (entry.id !== id || entry.version !== input.version) throw new Error("模板版本不匹配");
        for (const { name, data } of snapshot) {
          if (name === "game.json" || name.startsWith("design/") || /\.(md|txt)$/i.test(name)) continue;
          files.set("/" + name, data);
        }
        if (!files.has("/index.html")) throw new Error("模板缺少试玩入口");
        if (current !== ctx) throw unavailable();
        layout(lease, null);
        ctx.templatePreview = true;
        ctx.origin = `https://${randomUUID()}.jugglegame.invalid`;
        ctx.projectId = undefined;
        ctx.revision = undefined;
        ctx.logic = false;
        ctx.files = files;
        if (!ctx.view) createPreview(ctx);
        await ctx.view.webContents.loadURL(ctx.origin + "/index.html");
        return {};
      }
      if (input.kind === "export") {
        const artifact = input.artifact === "backup" ? "backup" : "runtime";
        const format = input.format === "playable" ? "playable" : "zip";
        // An agent cannot answer a save dialog, and it must not name a path either: the workspace
        // owns where its own exports land.
        const automatic = input.save === "workspace";
        let filePath = "";
        let revision = input.revision;
        if (automatic) {
          // The workspace decides the revision as well as the path, so the artifact is named after
          // the bytes it actually contains.
          const target = await request(ctx, { kind: "open", id: input.id });
          revision = target.project.revision;
          const directory = path.join(ctx.root, "JuggleGame", "exports", input.id);
          filePath = path.join(directory, target.project.revision.slice(0, 8) + "-" + artifact + (format === "playable" ? ".html" : ".zip"));
          await mkdir(directory, { recursive: true });
        } else {
          const { canceled, filePath: chosen } = await dialog.showSaveDialog(getWindow(), saveOptions(artifact, format));
          // Cancelling is a decision, not a failure: nothing is written and the project is untouched.
          if (canceled || !chosen) return { exported: false, canceled: true };
          filePath = chosen;
        }
        const result = await request(ctx, { ...input, revision, artifact, format });
        const bytes = format === "playable" ? Buffer.from(String(result.payload), "utf8") : Buffer.from(result.payload);
        const temp = path.join(path.dirname(filePath), ".jugglegame-" + randomUUID());
        try {
          await writeFile(temp, bytes, { flag: "wx" });
          if (current !== ctx) throw unavailable();
          // The artifact appears at the chosen path in one step, or not at all.
          await rename(temp, filePath);
        } finally { await rm(temp, { force: true }); }
        // A newer revision is worth saying out loud, but it does not invalidate what was written.
        const refreshed = await request(ctx, { kind: "open", id: input.id }).catch(() => null);
        return {
          exported: true, canceled: false, artifact, format, revision: result.revision,
          files: result.files, bytes: result.bytes, path: filePath, issues: result.issues,
          revisionChanged: Boolean(refreshed && refreshed.project.revision !== result.revision),
        };
      }
      const payload = await request(ctx, input);
      if (current !== ctx) throw unavailable();
      // A file read answers with bytes and no batch of cards; hand it back as the service wrote it.
      if (input.kind === "file") return payload;
      // So does the file panel's inventory: it is a listing, not a project change.
      if (input.kind === "files") return payload;
      const { projects, project, files, templates, legacyDirectory, issues } = payload;
      // A write returns only the card; the preview and the runner must see the new bytes, so pull
      // a fresh snapshot instead of serving the files from before the write.
      if (input.kind === "write" && project) {
        const refreshed = await request(ctx, { kind: "open", id: input.id });
        if (current !== ctx) throw unavailable();
        ctx.origin = "https://" + refreshed.project.id + ".jugglegame.invalid";
        ctx.projectId = refreshed.project.id;
        ctx.revision = refreshed.project.revision;
        ctx.logic = refreshed.project.logic === true;
        ctx.files = new Map(refreshed.files.map(file => ["/" + file.name, Buffer.from(file.data)]));
        if (!ctx.view) createPreview(ctx);
        await ctx.view.webContents.loadURL(ctx.origin + "/index.html");
        layout(lease, ctx.bounds);
        return { projects, project: refreshed.project, legacyDirectory, issues, templates };
      }
      if (project) {
        ctx.templatePreview = false;
        ctx.origin = "https://" + project.id + ".jugglegame.invalid";
        // A playtest result is pinned to the revision whose files are actually loaded here.
        ctx.projectId = project.id;
        ctx.revision = project.revision;
        ctx.logic = project.logic === true;
        if (files) ctx.files = new Map(files.map(file => ["/" + file.name, Buffer.from(file.data)]));
        if (!ctx.view) createPreview(ctx);
        await ctx.view.webContents.loadURL(ctx.origin + "/index.html");
        layout(lease, ctx.bounds);
      }
      return { projects, project, legacyDirectory, issues, templates };
    } finally { ctx.busy = false; }
  }
  return { open, act, close, drain, resolveService, layout, playtest, simulate, cover, runIn, forget: id => { if (current?.workspaceId === id) close(); } };
}
