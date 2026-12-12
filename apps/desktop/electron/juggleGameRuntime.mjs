import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const { WebContentsView, session, utilityProcess, dialog } = createRequire(import.meta.url)("electron");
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

async function verifyResources(root) {
  const manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8"));
  if (manifest.version !== 1 || !manifest.files?.["service.mjs"] || !manifest.files["templates/tidebreaker/index.html"]) {
    throw new Error("游戏工坊资源清单无效");
  }
  for (const [name, expected] of Object.entries(manifest.files)) {
    if (name.split("/").some(part => !part || part === "..") || path.isAbsolute(name)) throw new Error("无效资源路径");
    const hash = createHash("sha256").update(await readFile(path.join(root, name))).digest("hex");
    if (hash !== expected) throw new Error("游戏工坊资源校验失败：" + name);
  }
}

export function createJuggleGameRuntime({ getWindow, resolveWorkspace, moduleRoot }) {
  let current;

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
      const file = ctx.files.get(url.pathname);
      if (!file || req.method !== "GET" || url.origin !== ctx.origin) return new Response(null, { status: 404 });
      return new Response(file, { headers: {
        "Content-Type": contentType(url.pathname),
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": contentPolicy, "Referrer-Policy": "no-referrer",
      } });
    });
    const view = new WebContentsView({ webPreferences: { session: isolated, sandbox: true,
      nodeIntegration: false, contextIsolation: true, webviewTag: false, devTools: false,
      disableDialogs: true } });
    ctx.view = view;
    view.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    view.webContents.on("will-navigate", e => e.preventDefault());
    view.webContents.on("will-frame-navigate", e => e.preventDefault());
    view.webContents.on("render-process-gone", () => close(ctx.lease));
    view.setVisible(false);
    getWindow().contentView.addChildView(view);
  }

  async function open(workspaceId, lease) {
    if (typeof lease !== "string" || !/^[\da-f-]{36}$/i.test(lease)) throw new Error("无效的游戏工坊会话");
    close();
    const ctx = { workspaceId, lease, root: "", requests: new Map(), files: new Map(), bounds: null };
    current = ctx;
    try {
      const root = await resolveWorkspace(workspaceId);
      ctx.root = root;
      await verifyResources(moduleRoot);
      if (current !== ctx) throw unavailable();
      const child = utilityProcess.fork(path.join(moduleRoot, "service.mjs"), [root], {
        serviceName: "JuggleWork JuggleGame", env: {}, stdio: "ignore",
      });
      ctx.child = child;
      child.on("exit", () => close(lease));
      child.on("error", () => close(lease));
      child.on("message", ({ id, result, error }) => {
        const pending = ctx.requests.get(id);
        if (!pending) return;
        ctx.requests.delete(id);
        if (error) pending.reject(new Error(error));
        else pending.resolve(result);
      });
      return { ...(await request(ctx, { kind: "list" })), workspaceRoot: root };
    } catch (error) { close(lease); throw error; }
  }

  async function act(lease, input) {
    const ctx = current;
    if (!ctx || ctx.lease !== lease) throw unavailable();
    if (ctx.busy) throw new Error("游戏工坊正在处理上一项操作");
    ctx.busy = true;
    try {
      if (input.kind === "export") {
        const { canceled, filePath } = await dialog.showSaveDialog(getWindow(), {
          defaultPath: "JuggleGame.zip", filters: [{ name: "HTML5 ZIP", extensions: ["zip"] }],
        });
        if (canceled || !filePath) return {};
        const { archive, revision, warnings } = await request(ctx, input);
        const temp = path.join(path.dirname(filePath), ".jugglegame-" + randomUUID());
        try {
          await writeFile(temp, Buffer.from(archive), { flag: "wx" });
          if (current !== ctx) throw unavailable();
          await rename(temp, filePath);
        } finally { await rm(temp, { force: true }); }
        return { exported: true, revision, warnings };
      }
      const { projects, project, files, templates, legacyDirectory, issues } = await request(ctx, input);
      if (current !== ctx) throw unavailable();
      if (project) {
        ctx.origin = "https://" + project.id + ".jugglegame.invalid";
        if (files) ctx.files = new Map(files.map(file => ["/" + file.name, Buffer.from(file.data)]));
        if (!ctx.view) createPreview(ctx);
        await ctx.view.webContents.loadURL(ctx.origin + "/index.html");
        layout(lease, ctx.bounds);
      }
      return { projects, project, legacyDirectory, issues, templates };
    } finally { ctx.busy = false; }
  }
  return { open, act, close, layout, forget: id => { if (current?.workspaceId === id) close(); } };
}
