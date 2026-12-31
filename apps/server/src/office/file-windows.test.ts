import { afterEach, expect, mock, test } from "bun:test";
import { getOfficeDocumentKind } from "@jugglework/types/office";
import type { FileWindowTab } from "@jugglework/types/file-window";
import { EventEmitter } from "node:events";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";

let sequence = 0;
const answers = {
  close: 2,
  open: { canceled: true, filePaths: [] as string[] },
  save: { canceled: true, filePath: "" },
  chooseOpen: undefined as (() => Promise<{ canceled: boolean; filePaths: string[] }>) | undefined,
  chooseSave: undefined as (() => Promise<{ canceled: boolean; filePath: string }>) | undefined,
  wait: undefined as ((options: any) => Promise<any>) | undefined,
  openError: null as string | null,
  review: undefined as ((options: any) => Promise<any>) | undefined,
  reopen: 1,
  recoverWindow: 1,
  messages: [] as any[],
  dialogs: [] as string[],
};
const nativeApp = new EventEmitter();
const partitions = new Map<string, any>();
const rendererIpc = new EventEmitter();
const rendererBridges: any[] = [];
class FakeContents extends EventEmitter {
  id = ++sequence;
  mainFrame = { parent: null };
  destroyed = false;
  messages: Array<{ name: string; value: any }> = [];
  loads: string[] = [];
  evaluations: string[] = [];
  focusCalls = 0;
  evaluationResult: unknown = false;
  evaluationGate?: () => Promise<void>;
  async executeJavaScript(source: string) {
    this.evaluations.push(source);
    await this.evaluationGate?.();
    return this.evaluationResult;
  }
  isDestroyed() {
    return this.destroyed;
  }
  getZoomFactor() {
    return 1;
  }
  send(name: string, value: unknown) {
    this.messages.push({ name, value });
  }
  setWindowOpenHandler() {}
  focus() {
    this.focusCalls++;
  }
  async loadURL(url: string) {
    this.loads.push(url);
  }
  async capturePage() {
    return { toDataURL: () => "data:image/png;base64,fixture" };
  }
  close() {
    this.destroyed = true;
  }
}
class FakeWindow extends EventEmitter {
  id = ++sequence;
  webContents = new FakeContents();
  children = new Set<any>();
  destroyed = false;
  title = "";
  focused = false;
  visible = true;
  minimized = false;
  contentView = {
    addChildView: (view: any) => this.children.add(view),
    removeChildView: (view: any) => this.children.delete(view),
  };
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    this.destroyed = true;
    this.webContents.close();
    this.emit("closed");
  }
  setTitle(title: string) {
    this.title = title;
  }
  getTitle() {
    return this.title;
  }
  isFocused() {
    return this.focused;
  }
  isVisible() {
    return this.visible;
  }
  isMinimized() {
    return this.minimized;
  }
  show() {}
  focus() {
    this.focused = true;
  }
}
class FakeView {
  webContents = new FakeContents();
  visible = false;
  getVisible() {
    return this.visible;
  }
  setBounds() {}
  setVisible(value: boolean) {
    this.visible = value;
  }
}
mock.module("electron", () => ({ clipboard: { writeText: async () => {} },
  app: nativeApp,
  contextBridge: {
    exposeInMainWorld: (_name: string, value: any) =>
      rendererBridges.push(value),
  },
  ipcRenderer: rendererIpc,
  webUtils: {},
  BrowserWindow: FakeWindow,
  WebContentsView: FakeView,
  dialog: {
    showOpenDialog: async () => {
      answers.dialogs.push("open");
      return answers.chooseOpen ? answers.chooseOpen() : answers.open;
    },
    showSaveDialog: async () => {
      answers.dialogs.push("save");
      return answers.chooseSave ? answers.chooseSave() : answers.save;
    },
    showMessageBox: async (...args: any[]) => {
      const options = args.at(-1);
      answers.messages.push(options);
      if (options.title === "在独立窗口重新打开") return { response: answers.reopen };
      if (options.title === "独立窗口打开失败") return { response: answers.recoverWindow };
      if (options.title === "核对文档修改" && answers.review) return answers.review(options);
      return options.signal && answers.wait
        ? answers.wait(options)
        : { response: answers.close };
    },
    showErrorBox() {},
  },
  shell: { showItemInFolder() {} },
  session: {
    fromPartition: (name: string) => {
      if (!partitions.has(name)) {
        const partition = new EventEmitter() as any;
        const handled = new Map();
        partition.webRequest = {
          listener: null,
          onBeforeRequest(listener: any) {
            this.listener = listener;
          },
        };
        partition.protocol = {
          handlers: handled,
          handle(
            scheme: string,
            handler: (request: Request) => Promise<Response>,
          ) {
            if (handled.has(scheme))
              throw new Error("protocol already handled");
            handled.set(scheme, handler);
            if (scheme === "http") partition.protocol.handler = handler;
          },
          unhandle(scheme: string) {
            handled.delete(scheme);
          },
        };
        partitions.set(name, partition);
      }
      return partitions.get(name);
    },
  },
}));
// @ts-expect-error Electron 的真实 JS 模块由桌面 checkJs 独立检查，跨包测试不使用重复声明。
await import("../../../desktop/electron/preload.mjs");
// @ts-expect-error Electron 的真实 JS 模块由桌面 checkJs 独立检查，跨包测试不使用重复声明。
await import("../../../desktop/electron/file-window-preload.mjs");
const { createOfficePanel } =
  // @ts-expect-error Electron 的真实 JS 模块由桌面 checkJs 独立检查，跨包测试不使用重复声明。
  await import("../../../desktop/electron/office-panel.mjs");
const { ManagedRuntimeClientError } =
  // @ts-expect-error Electron 的真实 JS 模块由桌面 checkJs 独立检查，跨包测试不使用重复声明。
  await import("../../../desktop/electron/managed-runtime-client.mjs");
const { createOfficeResources } =
  // @ts-expect-error Electron 的真实 JS 模块由桌面 checkJs 独立检查，跨包测试不使用重复声明。
  await import("../../../desktop/electron/office-resources.mjs");
const { createFileWindows } =
  // @ts-expect-error Electron 的真实 JS 模块由桌面 checkJs 独立检查，跨包测试不使用重复声明。
  await import("../../../desktop/electron/file-windows.mjs");
const { triggerUpdaterInstall } =
  // @ts-expect-error Electron 的真实 JS 模块由桌面 checkJs 独立检查，跨包测试不使用重复声明。
  await import("../../../desktop/electron/updater.mjs");
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
  answers.review = undefined;
  answers.chooseOpen = undefined;
  answers.chooseSave = undefined;
});

test("actual file-window state and changed payloads contain no access token; reads authenticate only in Main", async () => {
  const f = await fixture("notes.md");
  const secret = "state-regression-main-only-token";
  f.getAccess.mockImplementation(() => ({ baseUrl: "http://127.0.0.1:1234", clientToken: secret }));
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "notes.md" });
  const window = f.files.windows()[0];
  const state = structuredClone(await f.state(window));
  expect(state).toMatchObject({ baseUrl: "http://127.0.0.1:1234", activePath: "notes.md" });
  const scan = (value: unknown) => {
    expect(JSON.stringify(value)).not.toContain(secret);
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      expect(key).not.toMatch(/token/i);
      scan(child);
    }
  };
  scan(state);
  const changes = window.webContents.messages.filter((message: any) => message.name === "jugglework:file-window:changed");
  expect(changes.length).toBeGreaterThan(0);
  for (const message of changes) scan(structuredClone(message.value));
  const result = await f.files.fetch(
    { sender: window.webContents, senderFrame: window.webContents.mainFrame },
    `${state.baseUrl}/workspace/ws/files/raw?path=notes.md`, {},
    async (_url: string, init: RequestInit) => {
      expect(init.headers).toMatchObject({ Authorization: `Bearer ${secret}` });
      return new Response(new Uint8Array([0, 255, 42]));
    },
  );
  expect([...new Uint8Array(result.body)]).toEqual([0, 255, 42]);
  window.destroy();
  f.panel.destroy();
});

test("file-window state rejects a window closed while awaiting access", async () => {
  const f = await fixture("notes.md");
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "notes.md" });
  const window = f.files.windows()[0];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  f.getAccess.mockImplementation(async () => {
    await gate;
    return { baseUrl: "http://127.0.0.1:1234", clientToken: "fixture" };
  });
  const pending = f.state(window).then(() => null, (error: unknown) => error);
  window.destroy();
  release();
  expect(await pending).toBeInstanceOf(Error);
  f.panel.destroy();
});

test("Office IPC 拒绝另一文件窗口未登记的模型，不转移页面、读取资源或展示目标窗口", async () => {
  const f = await fixture();
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "报告.docx" });
  const authorized = f.files.windows()[0];
  await f.show(authorized);
  const original = [...authorized.children][0];
  await f.files.open({ workspaceId: "ws", sessionId: "unrelated", path: "notes.md" });
  const stranger = f.files.windows()[1];
  for (const [name, ...args] of [
    ["show", { workspaceId: "ws", documentId: "od_A", activate: true, bounds: { x: 0, y: 0, width: 100, height: 100 } }],
    ["resources", { documentId: "od_A" }], ["font-retry", "od_A"],
    ["recover", { workspaceId: "ws", documentId: "od_A" }], ["snapshot", "od_A"],
    ["hide", "od_A", true], ["close", { workspaceId: "ws", documentId: "od_A" }], ["destroy", "od_A"],
    ["confirm-file-switch", { workspaceId: "ws", sessionId: "ses", path: "报告.docx" }],
  ] as Array<[string, ...any[]]>) {
    await expect(Promise.resolve().then(() => f.call(`jugglework:office:${name}`, stranger, ...args))).rejects.toThrow();
  }
  expect([...authorized.children]).toEqual([original]);
  expect(original.visible).toBe(true);
  expect(stranger.children.size).toBe(0);
  expect(f.closes).toEqual([]);
  f.files.dispose(); f.panel.destroy();
});

test.each(["switch", "close"])("Office snapshot 的捕获授权在 await 后 %s 时不读 active projection", async phase => {
  const f = await fixture();
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "报告.docx" });
  const window = f.files.windows()[0];
  await f.show(window);
  const page = [...window.children][0];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  page.webContents.capturePage = async () => { await gate; return { toDataURL: () => "captured-A" }; };
  const pending = f.call("jugglework:office:snapshot", window, "od_A");
  const settled = pending.then((value: unknown) => value, (error: unknown) => error);
  if (phase === "switch") await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "notes.md" });
  else f.files.documentClosed("od_A");
  release();
  if (phase === "switch") expect(await settled).toBe("captured-A");
  else expect(await settled).toBeInstanceOf(Error);
  f.files.dispose(); f.panel.destroy();
});

test("preload SSE 只传捕获 workspaceId，迟到订阅卸载不交付事件", async () => {
  const bridge = rendererBridges[1];
  const invokes: any[] = [];
  const invoke = (rendererIpc as any).invoke;
  let release!: (id: string) => void;
  (rendererIpc as any).invoke = async (...args: any[]) => {
    invokes.push(args);
    if (args[0].endsWith(":session-subscribe")) return new Promise<string>(resolve => { release = resolve; });
  };
  const received: any[] = [];
  try {
    const stop = bridge.fileWindow.subscribeSessionEvents({ workspaceId: "a", sessionId: "forged" }, (event: any) => received.push(event));
    rendererIpc.emit("jugglework:file-window:session-event", {}, { id: "sub-a", event: { type: "server.connected", properties: {} } });
    stop(); release("sub-a");
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(invokes).toEqual([["jugglework:file-window:session-subscribe", { workspaceId: "a" }], ["jugglework:file-window:session-unsubscribe", "sub-a"]]);
    expect(received).toEqual([]);
  } finally { (rendererIpc as any).invoke = invoke; }
});

test("file-window fetch binds registered top-level sender and revokes closed tabs/windows", async () => {
  const f = await fixture("notes.md");
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "notes.md" });
  const window = f.files.windows()[0];
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  const url = "http://127.0.0.1:1234/workspace/ws/files/raw?path=notes.md";
  let calls = 0;
  const transport = async () => { calls++; return new Response("hello"); };
  const result = await f.files.fetch(event, url, {}, transport);
  expect(new TextDecoder().decode(result.body)).toBe("hello");
  await expect(f.files.fetch({ ...event, senderFrame: {} }, url, {}, transport)).rejects.toThrow();
  await expect(f.files.fetch({ sender: f.main.webContents, senderFrame: f.main.webContents.mainFrame }, url, {}, transport)).rejects.toThrow();
  await expect(f.files.fetch(event, url.replace("/ws/", "/other/"), {}, transport)).rejects.toThrow();
  await f.action(window, "close", "notes.md");
  await expect(f.files.fetch(event, url, {}, transport)).rejects.toThrow();
  window.destroy();
  await expect(f.files.fetch(event, url, {}, transport)).rejects.toThrow();
  expect(calls).toBe(1);
  f.panel.destroy();
});

test.each(["access", "response"])(
  "file-window fetch rejects a window closed while waiting for %s",
  async (phase) => {
    const f = await fixture("notes.md");
    await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "notes.md" });
    const window = f.files.windows()[0];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => { started = resolve; });
    const access = { baseUrl: "http://127.0.0.1:1234", clientToken: "fixture" };
    if (phase === "access") f.getAccess.mockImplementation(async () => {
      started();
      await gate;
      return access;
    });
    const transport = mock(async () => {
      started();
      await gate;
      return new Response("private file");
    });
    const pending = f.files.fetch(
      { sender: window.webContents, senderFrame: window.webContents.mainFrame },
      `${access.baseUrl}/workspace/ws/files/raw?path=notes.md`, {}, transport,
    );
    const settled = pending.then(() => null, (error: unknown) => error);
    await waiting;
    window.destroy();
    release();
    expect(await settled).toBeInstanceOf(Error);
    expect(transport).toHaveBeenCalledTimes(phase === "access" ? 0 : 1);
    f.panel.destroy();
  },
);

async function fixture(
  name = "报告.docx",
  loadWindow = async (_window: FakeWindow) => {},
  target: { platform: NodeJS.Platform; arch: string } = {
    platform: "darwin",
    arch: "arm64",
  },
  resources?: any,
  composer?: any,
  conversationOptions: any = {},
) {
  partitions.clear();
  answers.open = { canceled: true, filePaths: [] };
  answers.openError = null;
  answers.save = { canceled: true, filePath: "" };
  answers.dialogs = [];
  answers.reopen = 1;
  answers.recoverWindow = 1;
  answers.messages = [];
  const root = await mkdtemp(join(tmpdir(), "file-window-"));
  roots.push(root);
  const main = new FakeWindow();
  const document = {
    documentId: "od_A",
    pageId: "page_A",
    workspaceId: "ws",
    ownerSessionId: "ses",
    name,
    relativePath: name,
    previewUrl: `http://127.0.0.1:39999/static/${getOfficeDocumentKind(name)}/pc.html?localFilePath=/workspace/${name}`,
    state: "ready",
    dirty: false,
    engineFileId: "actual_A" as string | null,
  };
  const saves: Array<string | null> = [];
  const closes: unknown[] = [];
  const creations: Array<{ path: string; body: unknown }> = [];
  const contexts: unknown[] = [];
  const preparation = {
    error: null as string | null,
    closeError: null as string | Error | null,
    targetError: null as string | null,
    calls: [] as unknown[],
    targets: [] as unknown[],
  };
  const opens: Promise<void>[] = [];
  const transfer = {
    reasons: [null] as Array<"running" | "finalizing" | "saving" | null>,
    checks: 0,
  };
  const client = {
    postHostJson: undefined as ((path: string, body: unknown, options?: { signal?: AbortSignal }) => Promise<any>) | undefined,
    async getJson(path: string, _options?: { signal?: AbortSignal }) {
      if (path === "/office/documents")
        return { items: document.state === "closed" ? [] : [{ ...document }] };
      if (path === "/workspaces") return { items: [{ id: "ws", path: root }] };
      if (path.includes("/files/stat")) return { exists: true, kind: "file" };
      if (path.endsWith("/capabilities")) return { available: true };
      if (path.endsWith("/transfer-status")) {
        transfer.checks++;
        return {
          documentId: document.documentId,
          reason:
            transfer.reasons.length > 1
              ? transfer.reasons.shift()
              : transfer.reasons[0],
        };
      }
      return { document: { ...document } };
    },
    async postJson(path: string, _body: unknown): Promise<any> {
      if (path.endsWith("/create")) {
        creations.push({ path, body: _body });
        return { document: { ...document } };
      }
      if (path.endsWith("/prepare-file")) {
        preparation.calls.push(_body);
        if (preparation.error) throw new Error(preparation.error);
        return { ok: true };
      }
      if (path === "/office/check-copy-target") {
        preparation.targets.push(_body);
        if (preparation.targetError) throw new Error(preparation.targetError);
        return { ok: true };
      }
      if (path.endsWith("/open") && answers.openError)
        throw Object.assign(new Error("Open failed"), {
          serverCode: answers.openError,
        });
      if (path.endsWith("/open") && document.state === "closed") {
        document.documentId = "od_reopened_A";
        document.state = "ready";
        document.dirty = false;
        document.engineFileId = "reopened_A";
        document.pageId = "reopened_page_A";
      }
      if (path.endsWith("/context")) contexts.push(_body);
      if (path.endsWith("/save")) {
        saves.push(document.engineFileId);
        document.dirty = false;
      }
      if (path.endsWith("/close")) {
        if (preparation.closeError) {
          if (preparation.closeError instanceof Error) throw preparation.closeError;
          if (preparation.closeError === "office_run_active")
            throw Object.assign(new Error("The managed runtime request failed."), {
              status: 409, serverCode: "office_run_active",
            });
          throw new Error(preparation.closeError);
        }
        closes.push(_body);
        document.state = "closed";
      }
      if (path.endsWith("/page-failed")) {
        document.state = "error";
        document.engineFileId = null;
        document.previewUrl = "";
      }
      if (path.endsWith("/recover")) {
        document.state = "opening";
        document.dirty = false;
        document.engineFileId = "recovered_A";
        document.previewUrl = `http://127.0.0.1:39999/static/${getOfficeDocumentKind(name)}/pc.html?localFilePath=/workspace/${name}`;
      }
      return { document: { ...document } };
    },
  };
  let files: any;
  const dockStates: any[] = [];
  const dock = {
    update: (state: any) => dockStates.push(state),
    prepareWindow: async () => {},
    dispose() {},
  };
  const panel = createOfficePanel({
    ...target,
    getWindow: () => main as any,
    getWindows: () => files.windows(),
    onDocumentClosed: (id: string) => files.documentClosed(id),
    resolveWindow: (sender: any) =>
      sender === main.webContents ? main : files.windowFor(sender),
    authorizeTarget: (event: any, input: any) => event.sender === main.webContents ? undefined : files.authorizeOfficeTarget(event, input),
    authorizeContext: (event: any, input: any) => event.sender === main.webContents ? undefined : files.authorizeOfficeContext(event, input),
    authorizeReferences: (event: any, input: any) => event.sender === main.webContents ? undefined : files.authorizeOfficeReferences(event, input),
    onOpenFile: (window: any, input: any) => {
      const operation = files.openDialog(window, input);
      opens.push(operation);
      return operation;
    },
    client,
    composer,
    resources:
      resources ??
      createOfficeResources({
        assetsDirectory: fileURLToPath(
          new URL("../../../desktop/resources/office-assets", import.meta.url),
        ),
        cacheDirectory: join(root, "fonts"),
      }),
  });
  const getAccess = mock((): { baseUrl: string; clientToken: string } | Promise<{ baseUrl: string; clientToken: string }> => ({
    baseUrl: "http://127.0.0.1:1234",
    clientToken: "fixture",
  }));
  files = createFileWindows({
    dock,
    client,
    getAccess,
    office: panel,
    getMainWindow: () => main,
    loadWindow,
    preloadPath: "fixture",
    iconPath: "fixture",
    recentPath: join(root, "recent.json"),
    ...conversationOptions,
  });
  const handlers = new Map<string, (...args: any[]) => any>();
  const ipc = {
    handle(name: string, handler: (...args: any[]) => any) {
      handlers.set(name, handler);
    },
  };
  panel.registerIpc(ipc as any);
  files.registerIpc(ipc as any);
  const call = (name: string, window: FakeWindow, ...args: any[]) =>
    handlers.get(name)!({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, ...args);
  const show = (window: FakeWindow) =>
    call("jugglework:office:show", window, {
      workspaceId: "ws",
      documentId: document.documentId,
      bounds: { x: 0, y: 86, width: 1000, height: 700 },
    });
  const state = (window: FakeWindow) =>
    call("jugglework:file-window:state", window);
  const action = async (window: FakeWindow, name: string, path?: string) => {
    const tabId = path && name !== "open" ? (await state(window)).tabs.find((tab: any) => tab.path === path)?.tabId ?? path : path;
    return call("jugglework:file-window:action", window, name, tabId);
  };
  return {
    main,
    panel,
    files,
    document,
    saves,
    closes,
    creations,
    preparation,
    contexts,
    show,
    call,
    state,
    action,
    dockStates,
    transfer,
    opens,
    root,
    client,
    handlers,
    getAccess,
  };
}

test.each(["confirmed", "stat", "open"])("预检成功后等待 %s 时来源撤销，清理无标签的新 clean 模型而不遗留 owner", async phase => {
  const f = await preparedTargetFixture();
  try {
    const source = await f.startSource();
    let release!: () => void, started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const waiting = new Promise<void>(resolve => { started = resolve; });
    f.waitAt(phase, async () => { started(); await gate; });
    const pending = f.openTarget(source).then(() => null, (error: unknown) => error);
    await waiting;
    expect(f.model.state).toBe("ready");
    expect((await f.state(source)).tabs.map((tab: any) => tab.path)).toEqual(["source.md"]);
    await f.action(source, "close", "source.md");
    release();
    expect(await pending).toMatchObject({ message: "文件窗口来源已关闭" });
    expect(f.cleanupAttempts).toEqual([{ decision: "discard", onlyIfClean: true, sessionId: "ses" }]);
    expect(f.model.state).toBe("closed");
    expect(f.disposed()).toBe(1);
    expect((await f.state(source)).tabs).toEqual([]);
    expect(f.openCalls()).toBe(phase === "open" ? 2 : 1);
  } finally { answers.close = 2; f.files.dispose(); f.panel.destroy(); }
});

test.each(["success", "reused", "dirty", "stat-error", "preflight-error"])("预检模型清理责任覆盖完整打开链（%s），严格保留已接管/复用/dirty 模型", async ending => {
  const f = await preparedTargetFixture(ending === "reused");
  try {
    const source = await f.startSource();
    if (ending === "dirty") f.waitAt("stat", async () => {
      f.model.dirty = true;
      await f.action(source, "close", "source.md");
    });
    if (ending === "reused") f.waitAt("open", async () => { await f.action(source, "close", "source.md"); });
    if (ending === "stat-error") f.waitAt("stat", async () => { throw new Error("stat failed"); });
    if (ending === "preflight-error") f.waitAt("preflight", async () => { throw new Error("preflight failed"); });
    if (ending === "success") {
      await f.openTarget(source);
      expect((await f.state(source)).tabs.find((tab: any) => tab.path === "target.docx")?.documentId).toBe("od_A");
      expect(f.cleanupAttempts).toEqual([]);
      expect(f.disposed()).toBe(0);
    } else {
      await expect(f.openTarget(source)).rejects.toThrow(ending.endsWith("error") ? ending === "stat-error" ? "stat failed" : "preflight failed" : "文件窗口来源已关闭");
      expect(f.cleanupAttempts).toEqual(ending === "reused" ? [] : [{ decision: "discard", onlyIfClean: true, sessionId: "ses" }]);
      expect(f.disposed()).toBe(ending === "stat-error" ? 1 : 0);
    }
    expect(f.model.state).toBe(["stat-error", "preflight-error"].includes(ending) ? "closed" : "ready");
    if (ending === "dirty") expect(f.model.dirty).toBe(true);
    if (ending === "success" || ending === "reused") expect(f.openCalls()).toBe(2);
  } finally { answers.close = 2; f.files.dispose(); f.panel.destroy(); }
});

test("未传 onCreated 的 confirmFileTarget 消费者仍收到布尔成功，成功预检模型保持存活", async () => {
  const f = await preparedTargetFixture();
  try {
    const source = await f.startSource();
    expect(await f.panel.confirmFileTarget(source, { workspaceId: "ws", sessionId: "ses", path: "target.docx" })).toBe(true);
    expect(f.model.state).toBe("ready");
    expect(f.cleanupAttempts).toEqual([]);
  } finally { answers.close = 2; f.files.dispose(); f.panel.destroy(); }
});

test("只读原件打开及带选区预检均提示权限，不创建标签或清空原草稿", async () => {
  for (const preflight of [false, true]) {
    const f = await preparedTargetFixture();
    const source = await f.startSource();
    const post = f.client.postJson.bind(f.client);
    f.client.postJson = async (url, body: any) => {
      if (url.endsWith("/open")) {
        const error = new ManagedRuntimeClientError("http_error", { serverCode: "office_file_not_writable" });
        error.status = 409;
        throw error;
      }
      return post(url, body);
    };
    if (!preflight) {
      // 无选区时走 addFile 的正常 open，不借工作簿只读 fallback 建立预览标签。
      f.panel.confirmFileTarget = async () => true;
    }
    await expect(f.openTarget(source)).rejects.toThrow("原文件为只读或没有写入权限");
    expect((await f.state(source)).tabs.map((tab: any) => tab.path)).toEqual(["source.md"]);
    expect(f.cleanupAttempts).toEqual([]);
    expect(f.disposed()).toBe(0);
    expect(f.model.state).toBe("ready");
    f.files.dispose();
    f.panel.destroy();
  }
});

/** 使用真实 OfficePanel 预检、文件窗口 open IPC 和来源撤销，服务端 stub 严格执行 clean cleanup 契约。 */
async function preparedTargetFixture(reused = false) {
  let enabled = false, opens = 0, disposed = 0;
  let phase: string, wait: (() => Promise<void>) | undefined;
  const pause = async (at: string) => { if (phase === at) await wait?.(); };
  const composer = { request: async (input: any) => {
    if (input.action === "clear") { await pause("confirmed"); return { ok: true }; }
    return { needsConfirmation: enabled, epoch: 1, scope: "source" };
  } };
  const f = await fixture("target.docx", undefined, undefined, {
    attach: () => ({ dispose() { disposed++; } }),
  }, composer);
  if (reused) f.document.ownerSessionId = "other-owner";
  const get = f.client.getJson.bind(f.client), post = f.client.postJson.bind(f.client);
  const cleanupAttempts: any[] = [];
  f.client.getJson = async (url, options) => {
    if (enabled && url.includes("/files/stat")) await pause("stat");
    if (url.endsWith("/office/od_A")) await pause("preflight");
    return get(url, options);
  };
  f.client.postJson = async (url, body: any) => {
    if (url.endsWith("/check-open-target")) return { office: true, path: "target.docx", ...(reused ? { documentId: "od_A" } : {}) };
    if (url.endsWith("/open")) {
      opens++;
      if (opens > 1) await pause("open");
      return { document: { ...f.document }, created: !reused && opens === 1 };
    }
    if (url.endsWith("/close") && body.onlyIfClean) {
      cleanupAttempts.push(body);
      expect(body).toEqual({ decision: "discard", onlyIfClean: true, sessionId: "ses" });
      if (f.document.dirty) throw Object.assign(new Error("dirty model cannot be cleaned"), { serverCode: "office_cleanup_unavailable" });
    }
    return post(url, body);
  };
  return { ...f, model: f.document, cleanupAttempts, disposed: () => disposed, openCalls: () => opens,
    waitAt: (at: string, callback: () => Promise<void>) => { phase = at; wait = callback; },
    startSource: async () => {
      await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "source.md" });
      enabled = true;
      answers.close = 1;
      return f.files.windows()[0];
    },
    openTarget: (window: FakeWindow) => f.call("jugglework:file-window:open", window, { workspaceId: "ws", sessionId: "ses", path: "target.docx" }),
  };
}

test.each(["外部.docx", "外部.xlsx", "外部.csv", "外部.pptx"])("无聊天的 %s 保留文件页面，不显示不可用的原生 AI 编辑入口", async (name) => {
  const attached: Array<{ selectionUi: boolean }> = [];
  const resources = { attach: (_partition: unknown, host: { selectionUi: boolean }) => {
    attached.push(host);
    return { dispose() {} };
  } };
  const f = await fixture(name, undefined, undefined, resources, { request: mock(async () => ({})) });
  f.document.ownerSessionId = "file-browser";
  await f.show(f.main);
  expect(attached).toHaveLength(1);
  expect(attached[0].selectionUi).toBe(false);
  expect(f.main.children.size).toBe(1);
  const view = [...f.main.children][0];
  expect(view.webContents.loads).toEqual([f.document.previewUrl]);
  const result = await f.handlers.get("jugglework:office:selection-capture")!({ sender: view.webContents, senderFrame: view.webContents.mainFrame }, { captureId: "external" });
  expect(result.error.message).toContain("添加到目标聊天");
});

test("conversation requires a real existing local session and trusted policy; navigation uses only the Main binding", async () => {
  let policy: unknown = { allowCustomProviders: false, allowedModels: ["provider/model"], clientToken: "forbidden" };
  const navigations: unknown[] = [];
  const f = await fixture("notes.md", undefined, undefined, undefined, undefined, {
    getDesktopConfig: async () => policy,
    openSession: async (target: unknown) => { navigations.push(target); },
  });
  const original = f.client.getJson;
  f.client.getJson = async (path) => path.endsWith("/sessions/ses") ? { item: { id: "ses" } } as any : original(path);
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "notes.md" });
  const window = f.files.windows()[0];
  expect((await f.state(window)).conversation).toEqual({ desktopConfig: { allowCustomProviders: false, allowedModels: ["provider/model"] } });
  expect(JSON.stringify(window.webContents.messages)).not.toContain("forbidden");
  await f.action(window, "open-session");
  expect(navigations).toEqual([{ workspaceId: "ws", sessionId: "ses", exact: true }]);
  await expect(f.action(window, "open-session", "other-session")).rejects.toThrow();
  policy = null;
  expect(await f.state(window)).not.toHaveProperty("conversation");
  await expect(f.action(window, "open-session")).rejects.toThrow();
  policy = {};
  expect((await f.state(window)).conversation).toEqual({ desktopConfig: {} });
  f.client.getJson = async (path) => path.endsWith("/sessions/ses") ? { item: { id: "other" } } as any : original(path);
  expect(await f.state(window)).not.toHaveProperty("conversation");
  f.files.dispose(); f.panel.destroy();
});

test("云文档菜单在原独立窗口新增标签，加号仍可打开本地选择器", async () => {
  const document = { tenantId: "tenant", workspaceId: "cloud-ws", docId: "cloud-doc", title: "云文档" };
  const sourceServerOrigin = "https://work.example.test";
  const sourceUserId = "source-user";
  const sources = new Map<string, FakeWindow>();
  const f = await fixture("notes.md", undefined, undefined, undefined, undefined, {
    cloudDocs: {
      open: async (input: { instanceId: string }, owner: FakeWindow) => sources.set(input.instanceId, owner),
      documentFor: (instanceId: string, owner: FakeWindow) => sources.get(instanceId) === owner ? document : null,
      close: (instanceId: string) => sources.delete(instanceId),
    },
  });
  const open = (instanceId: string, sourceInstanceId?: string) =>
    f.call("jugglework:file-window:open-cloud", f.main, {
      workspaceId: "ws", sessionId: sourceInstanceId ? "unrelated-session" : "ses",
      document, sourceServerOrigin, sourceUserId, sourceInstanceId,
      launch: { tenantId: document.tenantId, docsOrigin: "https://docs.example.test", presentation: { instanceId, mode: "product" } },
    });
  try {
    await open("first");
    const [window] = f.files.windows();
    const first = (await f.state(window)).tabs[0];
    expect(first.source).toEqual({ workspaceId: "ws", sessionId: "ses", workspaceRoot: f.root });
    await f.action(window, "open");
    expect(answers.dialogs).toContain("open");
    await open("second", "first");
    expect(f.files.windows()).toEqual([window]);
    const state = await f.state(window);
    expect(state.tabs.map((tab: FileWindowTab) => tab.cloudDoc?.instanceId)).toEqual(["first", "second"]);
    expect(state.tabs[0]).toEqual(first);
    expect(state.tabs[1].source).toEqual(first.source);
    expect(state.tabs[1].tabId).toEqual(expect.any(String));
    expect(state.tabs[1].tabId).not.toBe(first.tabId);
    expect(state.activeTabId).toBe(state.tabs[1].tabId);
    expect(state.activePath).toBe("cloud:second");
    await expect(open("third", "unknown")).rejects.toThrow("云文档来源已变化");
    expect((await f.state(window)).tabs).toHaveLength(2);
  } finally {
    f.files.dispose();
    f.panel.destroy();
  }
});

test.each([false, true])("文件选区绑定真实会话（外部文件=%s），Main 投递后才可校验/发送；关闭标签撤销能力", async (local) => {
  const f = await fixture(undefined, undefined, undefined, undefined, undefined, { getDesktopConfig: async () => ({}) });
  const original = f.client.getJson;
  f.client.getJson = async (path) => path.endsWith("/sessions/ses") ? { item: { id: "ses" } } as any : original(path);
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "报告.docx", local, absolutePath: join(f.root, "报告.docx") });
  const window = f.files.windows()[0];
  const input = { action: "append", windowId: window.id, workspaceId: "ws", sessionId: "ses",
    reference: { referenceId: "real-ref", workspaceId: "ws", ownerSessionId: "ses", documentId: "od_A" } };
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  const target = { workspaceId: "ws", sessionId: "ses", referenceIds: ["real-ref"] };
  expect(() => f.files.authorizeOfficeReferences(event, target)).toThrow();
  expect(f.files.officeComposerWindow({ ...input, sessionId: "foreign" })).toBeNull();
  expect(f.files.officeComposerWindow({ ...input, reference: { ...input.reference, documentId: "foreign" } })).toBeNull();
  expect(f.files.officeComposerWindow(input)).toBe(window);
  expect(() => f.files.authorizeOfficeReferences(event, target)).not.toThrow();
  expect(() => f.files.authorizeOfficeReferences({ ...event, senderFrame: {} }, target)).toThrow();
  expect(() => f.files.authorizeOfficeReferences(event, { ...target, referenceIds: ["forged"] })).toThrow();
  expect(f.files.officeComposerWindows("ws", "ses")).toEqual([window]);
  await f.action(window, "close", "报告.docx");
  expect(() => f.files.authorizeOfficeReferences(event, target)).toThrow();
  f.files.dispose(); f.panel.destroy();
});

test("原文补全绑定同一后台页面，页面换代或等待中销毁拒绝旧原文", async () => {
  const f = await fixture();
  await f.show(f.main);
  const view = [...f.main.children][0];
  view.webContents.evaluationResult = ["标题\u000b副标题"];
  const input = { workspaceId: "ws", documentId: "od_A", pageId: "page_A", ranges: [{ begin: 0, end: 6 }], version: 0 };
  await f.call("jugglework:office:hide", f.main, "od_A");
  expect(await f.panel.readText(input)).toEqual(["标题\u000b副标题"]);
  expect(await f.panel.readText({ ...input, pageId: "old" })).toBeNull();
  let release!: () => void;
  view.webContents.evaluationGate = () => new Promise<void>((resolve) => { release = resolve; });
  const pending = f.panel.readText(input);
  f.panel.destroy("od_A"); release();
  expect(await pending).toBeNull();
});

test("外部文件没有主窗口也可读取会话并停止真实运行", async () => {
  const f = await fixture("外部.csv", undefined, undefined, undefined, undefined, {
    getDesktopConfig: async () => ({}), getMainWindow: () => null,
  });
  const original = f.client.getJson;
  f.client.getJson = async (path) => path.endsWith("/sessions/ses") ? { item: { id: "ses" } } as any : original(path);
  const run = { workspaceId: "ws", sessionId: "ses", runId: "run" };
  let aborts = 0;
  try {
    await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "外部.csv", local: true, absolutePath: join(f.root, "外部.csv") });
    const window = f.files.windows()[0];
    expect(await f.state(window)).toMatchObject({ local: true, workspaceRoot: f.root, conversation: { desktopConfig: {} } });
    const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
    await f.files.fetch(event, "http://127.0.0.1:1234/workspace/ws/sessions/ses/runs/run/abort",
      { method: "POST", body: JSON.stringify({ abortCommandCorrelationId: null }) },
      async (_url: string, init: RequestInit) => {
        if (init.method === "GET") return Response.json({ items: [run] });
        aborts++;
        return Response.json({ run, abortRequested: true });
      });
    expect(aborts).toBe(1);
    expect(f.main.webContents.messages.some((message) => message.name === "jugglework:file-window:session-stop-request")).toBe(false);
  } finally { f.files.dispose(); f.panel.destroy(); }
});

test("file Stop waits for the real Main top-frame queue acknowledgement for its fixed session before abort", async () => {
  const f = await fixture("notes.md", undefined, undefined, undefined, undefined, { getDesktopConfig: async () => ({}) });
  const original = f.client.getJson;
  f.client.getJson = async (path) => path.endsWith("/sessions/ses") ? { item: { id: "ses" } } as any : original(path);
  const run = { workspaceId: "ws", sessionId: "ses", runId: "run" };
  let posts = 0;
  const transport = async (_url: string, init: RequestInit) => {
    if (init.method === "GET") return Response.json({ items: [run] });
    posts++;
    return Response.json({ run, abortRequested: true });
  };
  const target = "http://127.0.0.1:1234/workspace/ws/sessions/ses/runs/run/abort";
  const body = { method: "POST", body: JSON.stringify({ abortCommandCorrelationId: null }) };
  try {
    await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "notes.md" });
    const window = f.files.windows()[0];
    const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
    let notified!: (value: any) => void;
    let request = new Promise<any>((resolve) => { notified = resolve; });
    const send = f.main.webContents.send.bind(f.main.webContents);
    f.main.webContents.send = (name, value) => { send(name, value); if (name === "jugglework:file-window:session-stop-request") notified(value); };
    const stop = f.files.fetch(event, target, body, transport);
    const input = await request;
    expect(input).toEqual({ requestId: expect.any(String), workspaceId: "ws", sessionId: "ses" });
    expect(posts).toBe(0);
    const reply = { requestId: input.requestId, ok: true, sessionId: "foreign" };
    await expect(f.call("jugglework:file-window:session-stop-reply", window, reply)).rejects.toThrow();
    await expect(f.handlers.get("jugglework:file-window:session-stop-reply")!({ sender: f.main.webContents, senderFrame: {} }, reply)).rejects.toThrow();
    expect(posts).toBe(0);
    await f.call("jugglework:file-window:session-stop-reply", f.main, reply);
    await stop;
    expect(posts).toBe(1);
    await expect(f.call("jugglework:file-window:session-stop-reply", f.main, reply)).rejects.toThrow();
    await expect(f.files.fetch(event, target.replace("/ses/", "/foreign/"), body, transport)).rejects.toThrow();
    expect(posts).toBe(1);
    request = new Promise<any>((resolve) => { notified = resolve; });
    const failed = f.files.fetch(event, target, body, transport);
    const failure = failed.then(() => { throw new Error("failed preparation unexpectedly aborted"); }, () => {});
    const failedInput = await request;
    await f.call("jugglework:file-window:session-stop-reply", f.main, { requestId: failedInput.requestId, ok: false });
    await failure;
    expect(posts).toBe(1);
    request = new Promise<any>((resolve) => { notified = resolve; });
    const expiring = f.files.fetch(event, target, { ...body, timeoutMs: 20 }, transport);
    const expired = expiring.then(() => { throw new Error("unacknowledged Stop unexpectedly succeeded"); }, () => {});
    const timedInput = await request;
    await expired;
    await expect(f.call("jugglework:file-window:session-stop-reply", f.main, { requestId: timedInput.requestId, ok: true })).rejects.toThrow();
    expect(posts).toBe(1);
    // Closing while awaiting Main cancels the request; a late ack cannot send abort.
    request = new Promise<any>((resolve) => { notified = resolve; });
    const closing = f.files.fetch(event, target, body, transport);
    const rejected = closing.then(() => { throw new Error("closed Stop unexpectedly succeeded"); }, () => {});
    const pending = await request;
    window.destroy();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([rejected, new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error("closed Stop did not cancel")), 500); })]); }
    finally { clearTimeout(deadline); }
    await expect(f.call("jugglework:file-window:session-stop-reply", f.main, { requestId: pending.requestId, ok: true })).rejects.toThrow();
    expect(posts).toBe(1);
  } finally { f.files.dispose(); f.panel.destroy(); }
});

test("conversation seed is Main-only, first-open-only and survives live policy refresh", async () => {
  let policy = {};
  let initial: any;
  const f = await fixture("notes.md", async (window) => { initial = await f.state(window); }, undefined, undefined, undefined, { getDesktopConfig: async () => policy });
  const original = f.client.getJson;
  f.client.getJson = async (path) => path.endsWith("/sessions/ses") ? { item: { id: "ses" } } as any : original(path);
  const target = { workspaceId: "ws", sessionId: "ses", path: "notes.md" };
  const seed = { model: { providerID: "provider", modelID: "model" }, agent: "plan", variant: "high" };
  try {
    await expect(f.call("jugglework:file-window:open", f.main, { ...target, conversationOptions: { token: "forbidden" } })).rejects.toThrow();
    expect(f.files.windows()).toHaveLength(0);
    const subframe = { sender: f.main.webContents, senderFrame: { parent: f.main.webContents.mainFrame } };
    await expect(f.handlers.get("jugglework:file-window:open")!(subframe, { ...target, conversationOptions: seed })).rejects.toThrow();
    await f.call("jugglework:file-window:open", f.main, { ...target, conversationOptions: seed });
    const window = f.files.windows()[0];
    expect(initial.conversation).toEqual({ ...seed, desktopConfig: {} });
    // A file renderer cannot replace the seed, even with forged extra fields.
    await f.call("jugglework:file-window:open", window, { ...target, conversationOptions: { model: null, agent: "build", token: "forbidden" } });
    // Re-opening from Main also preserves the live file window's own choices.
    await f.call("jugglework:file-window:open", f.main, { ...target, conversationOptions: { model: null, agent: null, variant: null } });
    policy = { allowedModels: ["other/model"] };
    expect((await f.state(window)).conversation).toEqual({ ...seed, desktopConfig: policy });
    expect(JSON.stringify(window.webContents.messages)).not.toContain("forbidden");
    await expect(f.call("jugglework:file-window:open", window, { ...target, sessionId: "foreign", conversationOptions: seed })).rejects.toThrow();
    f.files.dispose();
    await f.call("jugglework:file-window:open", f.main, { ...target, conversationOptions: { model: null, agent: null, variant: null } });
    expect((await f.state(f.files.windows()[0])).conversation).toEqual({ model: null, agent: null, variant: null, desktopConfig: policy });
  } finally { f.files.dispose(); f.panel.destroy(); }
});

test("conversation refresh publishes policy transitions only, enforces latest policy on start and revokes invalid sessions", async () => {
  let config: unknown = { allowedModels: ["provider/model"], allowCustomProviders: false };
  const f = await fixture("notes.md", undefined, undefined, undefined, undefined, { getDesktopConfig: async () => config });
  const original = f.client.getJson;
  let valid = true;
  f.client.getJson = async (path) => path.endsWith("/sessions/ses") ? { item: { id: valid ? "ses" : "foreign" } } as any : original(path);
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "notes.md" });
  const window = f.files.windows()[0];
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  const changes = () => window.webContents.messages.filter((message: any) => message.name === "jugglework:file-window:changed");
  const before = changes().length;
  await f.state(window); await f.state(window);
  expect(changes().length).toBe(before);
  let posts = 0;
  const transport = async (url: string, init: RequestInit) => {
    if (init.method === "GET") {
      expect(url).toEndWith("/opencode/provider");
      return Response.json({ all: [{ id: "provider", source: "api", models: { model: { id: "model" } } }], connected: ["provider"] });
    }
    posts++;
    return Response.json({ run: { workspaceId: "ws", sessionId: "ses", runId: "run" } });
  };
  const body = { method: "POST", body: JSON.stringify({ origin: "local-renderer", startCommandCorrelationId: null,
    prompt: { model: { providerID: "provider", modelID: "model" }, parts: [{ type: "text", text: "hello" }] } }) };
  const url = "http://127.0.0.1:1234/workspace/ws/sessions/ses/runs/start";
  await f.files.fetch(event, url, body, transport);
  config = { allowedModels: ["other/model"], allowCustomProviders: false };
  await expect(f.files.fetch(event, url, body, transport)).rejects.toThrow();
  expect(posts).toBe(1);
  expect(changes().length).toBe(before + 1);
  expect(changes().at(-1)?.value.conversation.desktopConfig).toEqual(config);
  await f.state(window);
  expect(changes().length).toBe(before + 1);
  valid = false;
  expect(await f.state(window)).not.toHaveProperty("conversation");
  expect(changes().length).toBe(before + 2);
  expect(changes().at(-1)?.value).not.toHaveProperty("conversation");
  await f.state(window);
  expect(changes().length).toBe(before + 2);
  await expect(f.files.fetch(event, url, body, transport)).rejects.toThrow();
  expect(posts).toBe(1);
  f.files.dispose(); f.panel.destroy();
});

test.each(["config", "session"])("reopening the same file window recovers a temporary %s failure and still fails closed", async (source) => {
  let failing = false;
  const policy = { allowCustomProviders: false, allowedModels: ["provider/model"] };
  const f = await fixture("notes.md", undefined, undefined, undefined, undefined, {
    getDesktopConfig: async () => {
      if (failing && source === "config") throw new Error("temporary policy read failure");
      return policy;
    },
  });
  const original = f.client.getJson;
  f.client.getJson = async (path) => {
    if (!path.endsWith("/sessions/ses")) return original(path);
    if (failing && source === "session") throw new Error("temporary session read failure");
    return { item: { id: "ses" } } as any;
  };
  const target = { workspaceId: "ws", sessionId: "ses", path: "notes.md" };
  const seed = { agent: "plan", model: { providerID: "provider", modelID: "model" }, variant: "high" };
  try {
    await f.call("jugglework:file-window:open", f.main, { ...target, conversationOptions: seed });
    const window = f.files.windows()[0];
    failing = true;
    await f.call("jugglework:file-window:open", f.main, target);
    expect(window.webContents.messages.filter((message: any) => message.name.endsWith(":changed")).at(-1)?.value).not.toHaveProperty("conversation");
    await expect(f.action(window, "open-session")).rejects.toThrow();
    const transport = mock(async () => Response.json({}));
    await expect(f.files.fetch({ sender: window.webContents, senderFrame: window.webContents.mainFrame },
      "http://127.0.0.1:1234/workspace/ws/sessions/ses/snapshot", {}, transport)).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
    failing = false;
    // Do not call state(): the ordinary Main reopen must refresh the existing entry.
    await f.call("jugglework:file-window:open", f.main, target);
    expect(f.files.windows()).toEqual([window]);
    expect(window.webContents.messages.filter((message: any) => message.name.endsWith(":changed")).at(-1)?.value.conversation).toEqual({ ...seed, desktopConfig: policy });
  } finally { f.files.dispose(); f.panel.destroy(); }
});

test("未绑定真实会话的外部文件保持文件模式", async () => {
  const policy = mock(async () => ({}));
  const f = await fixture("notes.md", undefined, undefined, undefined, undefined, { getDesktopConfig: policy });
  await f.files.open({ workspaceId: "ws", sessionId: "", path: "notes.md" });
  expect(await f.state(f.files.windows()[0])).not.toHaveProperty("conversation");
  await f.files.open({ workspaceId: "ws", sessionId: "external-file", local: true, absolutePath: join(f.root, "notes.md"), path: "notes.md" });
  const local = f.files.windows()[1];
  expect((await f.state(local)).local).toBe(true);
  expect(await f.state(local)).not.toHaveProperty("conversation");
  await expect(f.call("jugglework:file-window:session-subscribe", local)).rejects.toThrow();
  const original = f.client.getJson;
  const before = policy.mock.calls.length;
  f.client.getJson = async (path) => path === "/workspaces" ? { items: [{ id: "remote", workspaceType: "remote", path: f.root }] } as any : original(path);
  await expect(f.files.open({ workspaceId: "remote", sessionId: "ses", path: "notes.md" })).rejects.toThrow("工作区不可用");
  expect(policy.mock.calls.length).toBe(before);
  f.files.dispose(); f.panel.destroy();
});

test.each(["closed", "dispose", "unsubscribe", "render-process-gone"])(
  "real HTTP SSE is filtered at Main and cancelled on %s",
  async (ending) => {
    let closeConnection!: () => void;
    const closed = new Promise<void>((resolve) => { closeConnection = resolve; });
    let received!: () => void;
    const eventReceived = new Promise<void>((resolve) => { received = resolve; });
    const server = createServer((request, response) => {
      expect(request.url).toBe("/workspace/ws/opencode/event");
      expect(request.headers.authorization).toBe("Bearer main-private");
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const payload of [
        { type: "server.connected", properties: {} },
        { type: "message.part.delta", properties: { sessionID: "other", delta: "foreign" } },
        { type: "provider.updated", properties: { apiKey: "secret" } },
        { type: "message.part.delta", properties: { sessionID: "ses", delta: "bound" } },
      ]) response.write(`data: ${JSON.stringify({ payload })}\n\n`);
      request.socket.on("close", closeConnection);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing server address");
    const f = await fixture("notes.md", undefined, undefined, undefined, undefined, { getDesktopConfig: async () => ({}) });
    const original = f.client.getJson;
    f.client.getJson = async (path) => path.endsWith("/sessions/ses") ? { item: { id: "ses" } } as any : original(path);
    f.getAccess.mockImplementation(() => ({ baseUrl: `http://127.0.0.1:${address.port}`, clientToken: "main-private" }));
    try {
      await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "notes.md" });
      const window = f.files.windows()[0];
      const send = window.webContents.send.bind(window.webContents);
      window.webContents.send = (name: string, value: any) => {
        send(name, value);
        if (name === "jugglework:file-window:session-event" && value.event.type === "message.part.delta") received();
      };
      await expect(f.handlers.get("jugglework:file-window:session-subscribe")!({ sender: window.webContents, senderFrame: {} })).rejects.toThrow();
      const id = await f.call("jugglework:file-window:session-subscribe", window, { workspaceId: "ws" });
      const bounded = async (promise: Promise<void>, stage: string) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try { await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`SSE ${stage}: ${JSON.stringify(window.webContents.messages)}`)), 1000); })]); }
        finally { clearTimeout(timer); }
      };
      await bounded(eventReceived, "event");
      const events = window.webContents.messages.filter((message: any) => message.name.endsWith("session-event"));
      expect(events.map((message: any) => message.value.event.type)).toEqual(["server.connected", "message.part.delta"]);
      expect(JSON.stringify(events)).not.toMatch(/foreign|secret|main-private/);
      if (ending === "closed") window.destroy();
      else if (ending === "dispose") f.files.dispose();
      else if (ending === "unsubscribe") await f.call("jugglework:file-window:session-unsubscribe", window, id);
      else window.webContents.emit("render-process-gone");
      await bounded(closed, "close");
    } finally {
      f.files.dispose(); f.panel.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

test("window close aborts an in-flight buffered reader immediately", async () => {
  const f = await fixture("notes.md");
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "notes.md" });
  const window = f.files.windows()[0];
  let started!: () => void;
  const reading = new Promise<void>((resolve) => { started = resolve; });
  let cancelled = false;
  const task = f.files.fetch({ sender: window.webContents, senderFrame: window.webContents.mainFrame },
    "http://127.0.0.1:1234/workspace/ws/files/raw?path=notes.md", {}, async () => new Response(new ReadableStream({
      start() { started(); }, cancel() { cancelled = true; },
    })));
  const settled = task.then(() => null, (error: unknown) => error);
  await reading;
  await Promise.resolve();
  window.destroy();
  expect(await settled).toBeInstanceOf(Error);
  expect(cancelled).toBe(true);
  f.panel.destroy();
});

async function reviewFixture(failureCode = "office_selection_review_required") {
  const f = await fixture("报告.docx", undefined, undefined, undefined, { request: async () => ({ epoch: 1, bridgeGeneration: 0 }) });
  f.main.focus();
  await f.show(f.main);
  const view = [...f.main.children][0] as FakeView;
  const sender = view.webContents;
  const event = { sender, senderFrame: (sender as any).mainFrame };
  const requests: any[] = [], released: any[] = [], channels: string[] = [];
  const originalPost = f.client.postJson;
  f.client.postJson = async (path, body) => {
    if (path.endsWith("/selection-references")) {
      requests.push(body);
      channels.push("client");
      if (requests.length === 1) {
        const error = new ManagedRuntimeClientError("http_error", { serverCode: failureCode });
        error.status = 409;
        throw error;
      }
      return { reference: { referenceId: "ref", captureId: (body as any).captureId } } as any;
    }
    if (path.endsWith("/release")) { released.push(body); return { ok: true } as any; }
    return originalPost(path, body);
  };
  f.client.postHostJson = async (path, body, options) => {
    expect(path).toBe("/workspace/ws/office/od_A/selection-references/review-confirmed");
    expect(options?.signal?.aborted).toBe(false);
    requests.push(body); channels.push("host");
    return { reference: { referenceId: "ref", captureId: (body as any).captureId } };
  };
  const input = { captureId: "capture", expectedSelection: { ranges: [{ begin: 0, end: 2, length: 2 }], selectedText: "正文" }, reviewedUnconfirmed: true, expectedGeneration: "forged" };
  const capture = () => f.handlers.get("jugglework:office:selection-capture")!(event, input);
  const cancel = () => f.handlers.get("jugglework:office:selection-cancel")!(event, { captureId: input.captureId });
  return { ...f, view, sender, requests, released, channels, input, capture, cancel };
}

test("人工核对只认原生确认；忽略页面 reviewed 字段，同 capture 仅重试采集且不保存", async () => {
  const f = await reviewFixture();
  answers.review = async (options) => {
    await expect(f.capture()).rejects.toThrow("选区正在采集");
    expect(options).toMatchObject({
      message: "存在尚未核对的修改，请检查文档；确认保留当前内容后可重新选择继续编辑。",
      buttons: ["取消", "我已核对，保留并继续"], defaultId: 0, cancelId: 0,
    });
    expect(f.sender.messages.at(-1)).toEqual({ name: "jugglework:office:selection-review-pending", value: { captureId: "capture", pending: true } });
    return { response: 1 };
  };
  expect(await f.capture()).toMatchObject({ reference: { referenceId: "ref" } });
  expect(f.requests).toEqual([
    { sessionId: "ses", pageId: "page_A", captureId: "capture", expectedSelection: f.input.expectedSelection },
    { sessionId: "ses", pageId: "page_A", captureId: "capture", expectedSelection: f.input.expectedSelection, expectedGeneration: "page_A:actual_A" },
  ]);
  expect(f.channels).toEqual(["client", "host"]);
  expect(f.sender.messages.at(-1)?.value).toEqual({ captureId: "capture", pending: false });
  expect(f.saves).toEqual([]);
  await f.cancel();
  f.panel.destroy();
});

test("running 失败不弹人工核对，也不能被页面确认参数授权", async () => {
  const f = await reviewFixture("office_selection_save_blocked");
  let dialogs = 0;
  answers.review = async () => { dialogs++; return { response: 1 }; };
  expect(await f.capture()).toMatchObject({ error: { message: "文档选区操作仍在运行或尚未核对，请结束后重新选择" } });
  expect(dialogs).toBe(0);
  expect(f.requests).toHaveLength(1);
  expect(f.requests[0]).not.toHaveProperty("reviewedUnconfirmed");
  f.panel.destroy();
});

test("native host 客户端缺失时确认不能回退到普通 client capture", async () => {
  const f = await reviewFixture();
  f.client.postHostJson = undefined;
  answers.review = async () => ({ response: 1 });
  await expect(f.capture()).rejects.toThrow("本机核对服务不可用");
  expect(f.channels).toEqual(["client"]);
  expect(f.saves).toEqual([]);
  f.panel.destroy();
});

test("确认后的 capture 证明失败只返回本地错误，不循环弹框或再次重试", async () => {
  const f = await reviewFixture();
  let dialogs = 0;
  answers.review = async () => { dialogs++; return { response: 1 }; };
  const original = f.client.postHostJson!;
  f.client.postHostJson = async (path, body, options) => {
    await original(path, body, options);
    const error = new ManagedRuntimeClientError("http_error", { serverCode: "office_selection_stale" });
    error.status = 409;
    throw error;
  };
  expect(await f.capture()).toMatchObject({ error: { message: "选区已变化，请重新选择内容" } });
  expect(f.requests).toHaveLength(2);
  expect(dialogs).toBe(1);
  expect(f.saves).toEqual([]);
  f.panel.destroy();
});

for (const interruption of ["dialog-cancel", "cancel", "hide", "navigate", "host-navigate", "external-app", "other-window", "unfocused", "model-before-dialog", "model-in-dialog", "page-in-dialog", "late-result"] as const)
  test(`核对 ${interruption} 不复活原 capture`, async () => {
    const f = await reviewFixture();
    let dialogs = 0;
    if (interruption === "model-before-dialog") f.document.pageId = "replacement";
    answers.review = async (options) => {
      dialogs++;
      if (interruption === "cancel") await f.cancel();
      if (interruption === "hide") await f.call("jugglework:office:hide", f.main, "od_A");
      if (interruption === "navigate") f.sender.emit("did-start-navigation", {}, "http://other", false, true);
      if (interruption === "host-navigate") f.main.webContents.emit("did-start-navigation", {}, "http://other", false, true);
      if (interruption === "model-in-dialog") f.document.engineFileId = "replacement";
      if (interruption === "page-in-dialog") f.document.pageId = "replacement";
      if (interruption === "external-app") nativeApp.emit("did-resign-active");
      if (interruption === "other-window") nativeApp.emit("browser-window-focus", {}, new FakeWindow());
      if (interruption === "unfocused") f.main.focused = false;
      if (["cancel", "hide", "navigate", "host-navigate", "external-app", "other-window"].includes(interruption)) expect(options.signal.aborted).toBe(true);
      return { response: interruption === "dialog-cancel" ? 0 : 1 };
    };
    if (interruption === "late-result") {
      const original = f.client.postHostJson!;
      f.client.postHostJson = async (path, body, options) => {
        const result = await original(path, body, options);
        await f.cancel();
        return result;
      };
    }
    await expect(f.capture()).rejects.toThrow();
    expect(f.requests).toHaveLength(interruption === "late-result" ? 2 : 1);
    expect(f.channels).toEqual(interruption === "late-result" ? ["client", "host"] : ["client"]);
    expect(dialogs).toBe(interruption === "model-before-dialog" ? 0 : 1);
    expect(f.released).toHaveLength(interruption === "late-result" ? 1 : 0);
    expect(f.saves).toEqual([]);
    expect(nativeApp.listenerCount("did-resign-active")).toBe(0);
    f.panel.destroy();
  });

test("主窗口和独立窗口的实际 preload 均向编辑容器传递布局失效，并能释放订阅", () => {
  expect(rendererBridges).toHaveLength(2);
  for (const bridge of rendererBridges) {
    let refreshes = 0;
    const stop = bridge.office.onLayoutInvalidated(() => {
      refreshes++;
    });
    rendererIpc.emit("jugglework:office:layout-invalidated", {});
    expect(refreshes).toBe(1);
    stop();
    rendererIpc.emit("jugglework:office:layout-invalidated", {});
    expect(refreshes).toBe(1);
  }
  expect(
    rendererIpc.listenerCount("jugglework:office:layout-invalidated"),
  ).toBe(0);
});

test.each(["available", "open", "state", "create", "action"])(
  "file-window:%s 仅接受登记宿主的真实顶层 frame，拒绝子 frame、伪造 sender 和失效窗口",
  async (name) => {
    const f = await fixture("说明.md");
    await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "说明.md" });
    const window = f.files.windows()[0] as FakeWindow;
    const unknown = new FakeWindow();
    const events: Array<{ sender: FakeContents; senderFrame?: unknown }> = [];
    for (const host of [f.main, window]) {
      const sender = host.webContents;
      const forged = new FakeContents();
      forged.id = sender.id;
      const copiedFrame = new FakeContents();
      copiedFrame.id = sender.id;
      copiedFrame.mainFrame = sender.mainFrame;
      events.push(
        { sender, senderFrame: { parent: sender.mainFrame } },
        { sender, senderFrame: { ...sender.mainFrame } },
        { sender, senderFrame: unknown.webContents.mainFrame },
        { sender },
        { sender, senderFrame: null },
        { sender: forged, senderFrame: forged.mainFrame },
        { sender: copiedFrame, senderFrame: sender.mainFrame },
      );
      expect(f.files.windowFor(forged)).toBeNull();
      expect(f.files.windowFor(copiedFrame)).toBeNull();
    }
    events.push({ sender: unknown.webContents, senderFrame: unknown.webContents.mainFrame });
    if (name === "state" || name === "action")
      events.push({ sender: f.main.webContents, senderFrame: f.main.webContents.mainFrame });
    const args = name === "action"
      ? ["open"]
      : [{ workspaceId: "ws", sessionId: "ses", path: "新文件.md", kind: "docx" }];
    const getJson = mock(f.client.getJson);
    const postJson = mock(f.client.postJson);
    f.client.getJson = getJson;
    f.client.postJson = postJson;
    answers.open = { canceled: false, filePaths: [join(f.root, "新文件.md")] };
    answers.save = { canceled: false, filePath: join(f.root, "新文件.docx") };
    const messages = window.webContents.messages.length;
    const dockUpdates = f.dockStates.length;
    const handler = f.handlers.get(`jugglework:file-window:${name}`)!;
    for (const event of events)
      await expect(Promise.resolve().then(() => handler(event, ...args))).rejects.toThrow();
    // 缺少 mainFrame 时也不能因 undefined === undefined 被当作顶层页面。
    const mainFrame = f.main.webContents.mainFrame;
    Object.assign(f.main.webContents, { mainFrame: undefined });
    await expect(Promise.resolve().then(() => handler({ sender: f.main.webContents }, ...args))).rejects.toThrow();
    f.main.webContents.mainFrame = mainFrame;
    // 已销毁的 webContents 即使所属 BrowserWindow 仍登记也不可使用。
    window.webContents.close();
    expect(f.files.windowFor(window.webContents)).toBeNull();
    await expect(Promise.resolve().then(() => handler({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, ...args))).rejects.toThrow();
    window.destroy();
    f.main.destroy();
    for (const host of [f.main, window])
      await expect(Promise.resolve().then(() => handler({ sender: host.webContents, senderFrame: host.webContents.mainFrame }, ...args))).rejects.toThrow();
    expect(getJson).not.toHaveBeenCalled();
    expect(postJson).not.toHaveBeenCalled();
    expect(f.getAccess).not.toHaveBeenCalled();
    expect(answers.dialogs).toEqual([]);
    expect(window.webContents.messages).toHaveLength(messages);
    expect(f.dockStates).toHaveLength(dockUpdates + 1);
    expect(f.creations).toEqual([]);
    f.panel.destroy();
  },
);

test.each(["open", "create"])(
  "文件窗口 %s 绑定 entry 的 workspace/session，越界参数在服务请求和对话框之前拒绝",
  async (name) => {
    const f = await fixture("说明.md");
    await f.call("jugglework:file-window:open", f.main, {
      workspaceId: "ws", sessionId: "ses", path: "说明.md",
    });
    const window = f.files.windows()[0];
    expect(await f.call("jugglework:file-window:available", window)).toBe(true);
    const getJson = mock(f.client.getJson);
    const postJson = mock(f.client.postJson);
    f.client.getJson = getJson;
    f.client.postJson = postJson;
    answers.save = { canceled: false, filePath: join(f.root, "新文件.docx") };
    for (const context of [
      { workspaceId: "other", sessionId: "ses" },
      { workspaceId: "ws", sessionId: "other" },
      { workspaceId: "other", sessionId: "other" },
      { workspaceId: "ws" },
      { sessionId: "ses" },
      {},
    ])
      await expect(f.call(`jugglework:file-window:${name}`, window, {
        ...context, path: "新文件.md", kind: "docx",
      })).rejects.toThrow("文件窗口工作区或聊天不匹配");
    expect(getJson).not.toHaveBeenCalled();
    expect(postJson).not.toHaveBeenCalled();
    expect(answers.dialogs).toEqual([]);
    expect(f.creations).toEqual([]);
    expect(f.files.windows()).toEqual([window]);
    expect((await f.state(window)).tabs.map((tab: any) => tab.path)).toEqual(["说明.md"]);
    await f.call(`jugglework:file-window:${name}`, window, {
      workspaceId: "ws", sessionId: "ses", path: "新文件.md", kind: "docx",
    });
    if (name === "open") {
      expect(f.files.windows()).toEqual([window]);
      expect((await f.state(window)).activePath).toBe("新文件.md");
    } else {
      expect(f.creations).toEqual([{
        path: "/workspace/ws/office/create",
        body: { sessionId: "ses", path: "新文件.docx" },
      }]);
    }
    f.files.dispose();
    f.panel.destroy();
  },
);

test("Word/PPTX 创建桥由宿主解析路径，取消不请求服务，越界目标被拒绝", async () => {
  const f = await fixture();
  expect(rendererBridges.every((bridge) => typeof bridge.fileWindow.create === "function")).toBe(true);
  expect(await f.call("jugglework:file-window:create", f.main, {
    workspaceId: "ws",
    sessionId: "ses",
    kind: "pptx",
  })).toBeNull();
  expect(f.creations).toEqual([]);

  answers.save = {
    canceled: false,
    filePath: join(f.root, "slides", "计划.pptx"),
  };
  expect(await f.call("jugglework:file-window:create", f.main, {
    workspaceId: "ws",
    sessionId: "ses",
    kind: "pptx",
  })).toEqual({ path: "slides/计划.pptx" });
  expect(f.creations).toEqual([{
    path: "/workspace/ws/office/create",
    body: { sessionId: "ses", path: "slides/计划.pptx" },
  }]);

  answers.save = {
    canceled: false,
    filePath: join(f.root, "..", "外部.docx"),
  };
  await expect(f.call("jugglework:file-window:create", f.main, {
    workspaceId: "ws",
    sessionId: "ses",
    kind: "docx",
  })).rejects.toThrow("请选择当前工作区中的文件");
  expect(f.creations).toHaveLength(1);

  answers.save = {
    canceled: false,
    filePath: join(f.root, "扩展名不符.docx"),
  };
  await expect(f.call("jugglework:file-window:create", f.main, {
    workspaceId: "ws",
    sessionId: "ses",
    kind: "pptx",
  })).rejects.toThrow("请选择 .pptx 文件");
  expect(f.creations).toHaveLength(1);
});

test("文件窗口创建 PPTX 后可通过现有打开动作成为 Office 标签", async () => {
  const f = await fixture("汇报.pptx");
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "汇报.pptx" });
  const window = f.files.windows()[0];
  answers.save = {
    canceled: false,
    filePath: join(f.root, "新汇报.pptx"),
  };
  const created = await f.call("jugglework:file-window:create", window, {
    workspaceId: "ws",
    sessionId: "ses",
    kind: "pptx",
  });
  await f.action(window, "open", created.path);
  expect(await f.state(window)).toMatchObject({
    activePath: "新汇报.pptx",
    tabs: [
      { path: "汇报.pptx", documentId: "od_A" },
      { path: "新汇报.pptx", documentId: "od_A" },
    ],
  });
  expect(f.creations.at(-1)).toEqual({
    path: "/workspace/ws/office/create",
    body: { sessionId: "ses", path: "新汇报.pptx" },
  });
});

test("三平台的两种宿主共用自动字体资源状态和网络边界，必需页面失败释放处理器并同步文档故障", async () => {
  for (const target of [
    { platform: "darwin", arch: "arm64" },
    { platform: "darwin", arch: "x64" },
    { platform: "win32", arch: "x64" },
  ] as const) {
    for (const standalone of [false, true]) {
      const cache = await mkdtemp(join(tmpdir(), "office-resource-host-"));
      roots.push(cache);
      const resources = createOfficeResources({
        assetsDirectory: fileURLToPath(
          new URL("../../../desktop/resources/office-assets", import.meta.url),
        ),
        cacheDirectory: cache,
      });
      const f = await fixture("数据.csv", undefined, target, resources);
      if (standalone)
        await f.files.open({
          workspaceId: "ws",
          sessionId: "ses",
          path: "数据.csv",
        });
      const host = standalone ? f.files.windows()[0] : f.main;
      await f.show(host);
      const partition = partitions.get("office-od_A");
      expect(partition.protocol.handlers.size).toBe(2);
      const networkGuard = partition.webRequest.listener;
      expect(typeof networkGuard).toBe("function");
      expect(
        await f.call("jugglework:office:resources", host, {
          documentId: "od_A",
        }),
      ).toEqual({ fontFailures: 0, coreFailures: 0 });
      if (target.arch === "arm64" && !standalone) {
        const view = [...f.main.children][0];
        await f.files.open({
          workspaceId: "ws",
          sessionId: "ses",
          path: "数据.csv",
        });
        await f.show(f.files.windows()[0]);
        expect([...f.files.windows()[0].children][0]).toBe(view);
        expect(partition.protocol.handlers.size).toBe(2);
        expect(partition.webRequest.listener).toBe(networkGuard);
      }
      partition.fetch = async () => new Response(null, { status: 404 });
      await partition.protocol.handler(
        new Request("http://127.0.0.1:39999/static/sheet/pc.html"),
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(f.document.state).toBe("error");
      expect(partition.protocol.handlers.size).toBe(0);
      expect(partition.webRequest.listener).toBeNull();
      f.panel.destroy();
      f.files.dispose();
    }
  }
});

test("两种宿主刷新或宿主渲染崩溃时卸下旧页面，重新展示沿用未保存模型和网络边界", async () => {
  for (const standalone of [false, true]) {
    for (const event of ["did-start-navigation", "render-process-gone"]) {
      const f = await fixture("数据.csv");
      if (standalone)
        await f.files.open({
          workspaceId: "ws",
          sessionId: "ses",
          path: "数据.csv",
        });
      const host = standalone ? f.files.windows()[0] : f.main;
      await f.show(host);
      const view = [...host.children][0];
      const guard = partitions.get("office-od_A").webRequest.listener;
      f.document.dirty = true;
      // 同页路由及子框架导航不影响当前文件页。
      host.webContents.emit(
        "did-start-navigation",
        {},
        "http://fixture/#/session",
        true,
        true,
      );
      host.webContents.emit(
        "did-start-navigation",
        {},
        "http://fixture/frame",
        false,
        false,
      );
      expect(host.children.has(view)).toBe(true);
      host.webContents.emit(event, {}, "http://fixture/", false, true);
      expect(host.children.size).toBe(0);
      expect(view.visible).toBe(false);
      expect(view.webContents.destroyed).toBe(false);
      host.emit("focus");
      expect(host.children.size).toBe(0);
      expect(host.webContents.messages.at(-1)?.name).toBe(
        "jugglework:office:layout-invalidated",
      );
      await f.show(host);
      expect([...host.children][0]).toBe(view);
      expect(view.webContents.loads).toHaveLength(1);
      expect(f.document.dirty).toBe(true);
      expect(f.document.engineFileId).toBe("actual_A");
      expect(f.saves).toHaveLength(0);
      expect(partitions.get("office-od_A").webRequest.listener).toBe(guard);
      f.panel.destroy();
      expect(host.webContents.listenerCount("did-start-navigation")).toBe(standalone ? 1 : 0);
      expect(host.listenerCount("focus")).toBe(0);
      f.files.dispose();
    }
  }
});

test("宿主隐藏或最小化后不使用旧坐标恢复，只有当前面板重新确认后才显示原页面", async () => {
  for (const event of ["hide", "minimize"]) {
    const f = await fixture();
    await f.show(f.main);
    const view = [...f.main.children][0];
    f.document.dirty = true;
    f.main.visible = event !== "hide";
    f.main.minimized = event === "minimize";
    f.main.emit(event);
    expect(f.main.children.size).toBe(0);
    await f.show(f.main);
    expect(f.main.children.size).toBe(0);
    f.main.visible = true;
    f.main.minimized = false;
    f.main.emit(event === "hide" ? "show" : "restore");
    expect(f.main.children.size).toBe(0);
    await f.show(f.main);
    expect([...f.main.children][0]).toBe(view);
    f.main.emit("focus");
    expect([...f.main.children][0]).toBe(view);
    await f.show(f.main);
    expect([...f.main.children][0]).toBe(view);
    expect(f.document.dirty).toBe(true);
    f.panel.destroy();
  }
});

test.each([
  { platform: "darwin", arch: "arm64" },
  { platform: "darwin", arch: "x64" },
  { platform: "win32", arch: "x64" },
] as const)(
  "$platform-$arch 两种宿主普通聚焦保留有效编辑视图，重测布局不抢聊天焦点",
  async (target) => {
    for (const standalone of [false, true]) {
      const f = await fixture("数据.xlsx", undefined, target);
      if (standalone)
        await f.files.open({
          workspaceId: "ws",
          sessionId: "ses",
          path: "数据.xlsx",
        });
      const host = standalone ? f.files.windows()[0] : f.main;
      await f.show(host);
      const view = [...host.children][0];
      // TIPS: removeChildView 会丢失真实 Electron 的输入焦点，不能在 mock 中让卸载后自动恢复掩盖回归。
      let removals = 0;
      const remove = host.contentView.removeChildView;
      host.contentView.removeChildView = (child: any) => {
        removals++;
        remove(child);
      };
      const initialFocusCalls = view.webContents.focusCalls;
      for (const event of ["show", "restore", "focus"]) {
        host.emit(event);
        expect([...host.children][0]).toBe(view);
        expect(view.visible).toBe(true);
        expect(host.webContents.messages.at(-1)?.name).toBe(
          "jugglework:office:layout-invalidated",
        );
        await f.show(host);
        expect(view.webContents.focusCalls).toBe(initialFocusCalls);
      }
      expect(removals).toBe(0);
      expect(view.webContents.loads).toHaveLength(1);
      f.panel.destroy();
      f.files.dispose();
    }
  },
);

test.each([
  { platform: "darwin", arch: "arm64" },
  { platform: "darwin", arch: "x64" },
  { platform: "win32", arch: "x64" },
] as const)(
  "$platform-$arch 恢复原编辑焦点，用户转向宿主输入后不再接管",
  async (target) => {
    for (const standalone of [false, true]) {
      const f = await fixture("数据.xlsx", undefined, target);
      if (standalone)
        await f.files.open({
          workspaceId: "ws",
          sessionId: "ses",
          path: "数据.xlsx",
        });
      const host = standalone ? f.files.windows()[0] : f.main;
      await f.show(host);
      const view = [...host.children][0];
      host.focused = true;
      view.webContents.emit("focus");
      host.emit("blur");
      // Electron 切回窗口时可以先聚焦宿主，再通知 BrowserWindow；不能误判为用户点击聊天。
      host.webContents.emit("focus");
      host.emit("focus");
      await f.show(host);
      expect(view.webContents.focusCalls).toBe(1);
      host.webContents.emit("focus");
      await f.show(host);
      expect(view.webContents.focusCalls).toBe(1);

      for (const [event, input] of [
        ["before-mouse-event", { type: "mouseDown" }],
        ["before-input-event", { type: "keyDown" }],
      ] as const) {
        view.webContents.emit("focus");
        host.emit("blur");
        host.webContents.emit(event, {}, input);
        host.emit("focus");
        await f.show(host);
        expect(view.webContents.focusCalls).toBe(1);
      }
      view.webContents.emit("focus");
      host.emit("blur");
      host.minimized = true;
      host.emit("minimize");
      // 隐藏页面的渲染层也会上报 hide，不能清掉窗口生命周期已保存的输入目标。
      await f.call("jugglework:office:hide", host, "od_A", false);
      host.minimized = false;
      host.emit("restore");
      host.webContents.emit("focus");
      host.emit("focus");
      await f.show(host);
      expect([...host.children][0]).toBe(view);
      expect(view.webContents.focusCalls).toBe(2);
      // 原页面关闭或导航后不保留待恢复焦点，新的聊天页面不能被旧文档接管。
      host.webContents.emit(
        "did-start-navigation",
        {},
        "http://fixture",
        false,
        true,
      );
      await f.show(host);
      expect(view.webContents.focusCalls).toBe(2);
      f.panel.destroy();
      expect(host.listenerCount("blur")).toBe(0);
      expect(host.webContents.listenerCount("focus")).toBe(0);
      expect(host.webContents.listenerCount("before-input-event")).toBe(0);
      expect(host.webContents.listenerCount("before-mouse-event")).toBe(0);
      f.files.dispose();
    }
  },
);

test("显式激活等待期间用户转向聊天输入，旧请求不能抢回焦点", async () => {
  const f = await fixture();
  f.main.focused = true;
  const original = f.client.postJson;
  const context = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  f.client.postJson = async (path: string, body: unknown) => {
    if (path.endsWith("/context")) {
      requested.resolve();
      await context.promise;
    }
    return original(path, body);
  };
  const showing = f.call("jugglework:office:show", f.main, {
    workspaceId: "ws",
    documentId: "od_A",
    activate: true,
    bounds: { x: 0, y: 86, width: 1000, height: 700 },
  });
  await requested.promise;
  const view = [...f.main.children][0];
  f.main.webContents.emit("before-input-event", {}, { type: "keyDown" });
  context.resolve();
  await showing;
  expect(view.visible).toBe(true);
  expect(view.webContents.focusCalls).toBe(0);
  f.panel.destroy();
});

test("刷新、隐藏或重新聚焦发生在文档查询期间，旧 show 返回不能重新挂载视图", async () => {
  for (const event of ["did-start-navigation", "hide", "focus"]) {
    const f = await fixture();
    let complete!: (value: any) => void;
    const getJson = f.client.getJson;
    f.client.getJson = (path: string) =>
      path.endsWith("/od_A")
        ? new Promise<any>((resolve) => {
            complete = resolve;
          })
        : getJson(path);
    const pending = f.show(f.main);
    if (event === "hide" || event === "focus") f.main.emit(event);
    else f.main.webContents.emit(event, {}, "http://fixture", false, true);
    complete({ document: { ...f.document } });
    await pending;
    expect(f.main.children.size).toBe(0);
    f.client.getJson = getJson;
    await f.show(f.main);
    expect(f.main.children.size).toBe(1);
    f.panel.destroy();
  }
});

test("四种 Office 格式独立窗口另存共用任务准备及目标保护，拒绝后不保存或复制", async () => {
  for (const name of ["报告.docx", "数据.csv", "预算.xlsx", "汇报.pptx"]) {
    const f = await fixture(name);
    const destination = join(f.root, "copy-" + name);
    await writeFile(join(f.root, name), "saved source");
    await f.files.open({ workspaceId: "ws", sessionId: "ses", path: name });
    const window = f.files.windows()[0]!;
    for (const reason of ["任务运行中", "交付尚未完成"]) {
      f.preparation.error = reason;
      await expect(f.action(window, "save-copy")).rejects.toThrow(reason);
      await expect(access(destination)).rejects.toThrow();
      expect(f.saves).toEqual([]);
      expect(f.preparation.targets).toEqual([]);
    }
    f.preparation.error = null;
    answers.save = { canceled: false, filePath: destination };
    f.preparation.targetError = "目标文档仍在编辑";
    await expect(f.action(window, "save-copy")).rejects.toThrow("仍在编辑");
    await expect(access(destination)).rejects.toThrow();
    f.preparation.targetError = null;
    await f.action(window, "save-copy");
    expect(f.preparation.calls).toEqual(
      Array(4).fill({ sessionId: "ses", path: name }),
    );
    expect(f.preparation.targets).toEqual([
      { path: destination },
      { path: destination },
    ]);
    expect(await readFile(destination, "utf8")).toBe("saved source");
  }
});

for (const target of [
  { platform: "win32", arch: "x64" },
  { platform: "win32", arch: "arm64" },
  { platform: "darwin", arch: "x64" },
  { platform: "linux", arch: "x64" },
] as const) {
  test(`${target.platform}-${target.arch} 首次独立打开可用，跨窗口迁移保留原页面并提示保存关闭`, async () => {
    for (const name of ["报告.docx", "数据.csv", "预算.xlsx", "汇报.pptx"]) {
      const f = await fixture(name, undefined, target);
      await f.show(f.main);
      const original = [...f.main.children][0];
      f.document.dirty = true;
      await f.files.open({ workspaceId: "ws", sessionId: "ses", path: name });
      expect(f.files.windows()).toHaveLength(0);
      expect([...f.main.children]).toEqual([original]);
      expect(original.visible).toBe(true);
      expect(original.webContents.loads).toHaveLength(1);
      expect(f.document).toMatchObject({
        dirty: true,
        engineFileId: "actual_A",
        state: "ready",
      });
      expect(f.transfer.checks).toBe(1);
      expect(answers.messages.some(message => message.title === "在独立窗口重新打开")).toBe(true);
      expect(f.saves).toEqual([]);

      const fresh = await fixture(name, undefined, target);
      await fresh.files.open({
        workspaceId: "ws",
        sessionId: "ses",
        path: name,
      });
      const window = fresh.files.windows()[0];
      expect(await fresh.show(window)).toEqual({ here: true });
      const page = [...window.children][0];
      await expect(
        fresh.call("jugglework:office:show", fresh.main, {
          workspaceId: "ws",
          documentId: "od_A",
          activate: true,
          bounds: { x: 0, y: 30, width: 600, height: 800 },
        }),
      ).rejects.toThrow("请先保存并关闭文档");
      expect([...window.children]).toEqual([page]);
      expect(() => fresh.panel.assign("od_A", fresh.main)).toThrow(
        "请先保存并关闭文档",
      );
      expect(fresh.saves).toEqual([]);
    }
  });
}

test("Windows 明确确认后保存关闭并重新打开同一文件，原页面释放且不复用撤销模型", async () => {
  for (const name of ["报告.docx", "数据.csv", "预算.xlsx", "汇报.pptx"]) {
    const f = await fixture(name, undefined, { platform: "win32", arch: "x64" });
    await f.show(f.main);
    const original = [...f.main.children][0] as FakeView;
    f.document.dirty = true;
    answers.reopen = 0;
    await f.call("jugglework:file-window:open", f.main, { workspaceId: "ws", sessionId: "ses", path: name });
    expect(f.closes).toEqual([{ decision: "save" }]);
    expect(original.webContents.isDestroyed()).toBe(true);
    expect(f.main.children.size).toBe(0);
    const window = f.files.windows()[0];
    expect((await f.state(window)).tabs[0].documentId).toBe("od_reopened_A");
    expect(await f.show(window)).toEqual({ here: true });
    expect([...window.children][0]).not.toBe(original);
    expect(f.document.engineFileId).toBe("reopened_A");
    expect(answers.messages.find(message => message.title === "在独立窗口重新打开").detail).toContain("撤销历史不会保留");
    f.panel.destroy();
  }
});

test("同工作区聊天文件同时首次开窗只建立一个窗口和标签", async () => {
  const f = await fixture("报告.docx", undefined, { platform: "win32", arch: "x64" });
  const input = { workspaceId: "ws", sessionId: "ses", path: "报告.docx" };
  const post = f.client.postJson.bind(f.client);
  let opens = 0;
  f.client.postJson = async (path, body) => {
    if (path.endsWith("/open")) opens++;
    return post(path, body);
  };
  await Promise.all([f.files.open(input), f.files.open(input)]);
  expect(f.files.windows()).toHaveLength(1);
  const window = f.files.windows()[0];
  const state = await f.state(window);
  expect(state.tabs).toEqual([
    { path: "报告.docx", name: "报告.docx", documentId: "od_A", tabId: expect.any(String), source: { workspaceId: "ws", sessionId: "ses", workspaceRoot: f.root } },
  ]);
  expect(state.activeTabId).toBe(state.tabs[0].tabId);
  await f.files.open(input);
  expect((await f.state(window)).tabs).toEqual(state.tabs);
  expect(opens).toBe(1);
  f.panel.destroy();
});

test.each([false, true])("Windows 新 documentId 尚在 opening 时并发 addFile 不重复交接或插入标签（已有窗口=%s）", async (existing) => {
  const f = await fixture("报告.docx", undefined, { platform: "win32", arch: "x64" });
  if (existing) await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "notes.md" });
  await f.show(f.main);
  const original = [...f.main.children][0] as FakeView;
  answers.reopen = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const post = f.client.postJson.bind(f.client);
  let opens = 0;
  f.client.postJson = async (path, body) => {
    if (path.endsWith("/open")) opens++;
    const reopening = path.endsWith("/open") && f.document.state === "closed";
    const result = await post(path, body);
    if (reopening) {
      f.document.state = "opening";
      f.document.engineFileId = null;
      entered();
      await gate;
      return { document: { ...f.document } };
    }
    return result;
  };
  const input = { workspaceId: "ws", sessionId: "ses", path: "报告.docx" };
  const first = f.files.open(input);
  await started;
  const window = f.files.windows()[0];
  expect(original.webContents.isDestroyed()).toBe(true);
  expect(f.document.documentId).toBe("od_reopened_A");
  const duplicateOpen = f.files.open(input);
  const duplicateAdd = f.action(window, "open", input.path);
  expect(opens).toBe(2);
  release();
  await Promise.all([first, duplicateOpen, duplicateAdd]);
  const state = await f.state(window);
  const tabs = state.tabs;
  expect(f.files.windows()).toHaveLength(1);
  expect(tabs.filter((tab: any) => tab.path === input.path)).toEqual([
    { path: input.path, name: input.path, documentId: "od_reopened_A", tabId: expect.any(String), source: { workspaceId: "ws", sessionId: "ses", workspaceRoot: f.root } },
  ]);
  expect(state.activeTabId).toBe(tabs.find((tab: any) => tab.path === input.path).tabId);
  expect(tabs).toHaveLength(existing ? 2 : 1);
  expect(opens).toBe(2);
  expect(f.closes).toEqual([{ decision: "save" }]);
  expect(answers.messages.filter(message => message.title === "在独立窗口重新打开")).toHaveLength(1);
  expect(await f.show(window)).toEqual({ here: true });
  expect([...window.children][0]).not.toBe(original);
  // 在途记录释放后，顺序打开仍复用同一标签，关闭也不残留重复项。
  await f.action(window, "open", input.path);
  expect((await f.state(window)).tabs).toEqual(tabs);
  f.document.state = "ready";
  f.document.engineFileId = "reopened_A";
  await f.action(window, "close", input.path);
  expect((await f.state(window)).tabs.some((tab: any) => tab.path === input.path)).toBe(false);
  f.panel.destroy();
});

test("Windows 保存关闭失败或任务未完成时不释放原页面、不重开模型", async () => {
  for (const failure of ["save failed", "office_run_active", "running"]) {
    const f = await fixture("报告.docx", undefined, { platform: "win32", arch: "x64" });
    await f.show(f.main);
    const original = [...f.main.children][0] as FakeView;
    f.document.dirty = true;
    answers.reopen = 0;
    if (failure === "running") f.transfer.reasons = ["running"];
    else f.preparation.closeError = failure;
    await expect(f.files.open({ workspaceId: "ws", sessionId: "ses", path: "报告.docx" })).rejects.toThrow();
    expect(f.files.windows()).toHaveLength(0);
    expect([...f.main.children]).toEqual([original]);
    expect(original.webContents.isDestroyed()).toBe(false);
    expect(f.closes).toEqual([]);
    expect(f.document.dirty).toBe(true);
    f.panel.destroy();
  }
});

test("Windows 无 dirty 仍等待真实页面提交，确认后只能保存关闭", async () => {
  const f = await fixture("报告.docx", undefined, { platform: "win32", arch: "x64" });
  await f.show(f.main);
  const original = [...f.main.children][0] as FakeView;
  answers.reopen = 0;
  original.webContents.evaluationGate = async () => { throw new Error("commit failed"); };
  await expect(f.files.open({ workspaceId: "ws", sessionId: "ses", path: "报告.docx" })).rejects.toThrow("commit failed");
  expect(f.closes).toEqual([]);
  expect(original.webContents.isDestroyed()).toBe(false);
  original.webContents.evaluationGate = undefined;
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "报告.docx" });
  expect(f.closes).toEqual([{ decision: "save" }]);
  expect(original.webContents.evaluations.length).toBeGreaterThanOrEqual(2);
  f.panel.destroy();
});

test("Windows 关闭选区确认取消或目标窗口加载失败均保留原文档", async () => {
  for (const mode of ["selection", "load"]) {
    const composer = { request: async () => ({ needsConfirmation: true, epoch: 1, scope: "original" }) };
    const f = await fixture("报告.docx", async () => {
      if (mode === "load") throw new Error("window load failed");
    }, { platform: "win32", arch: "x64" }, undefined, mode === "selection" ? composer : undefined);
    await f.show(f.main);
    const original = [...f.main.children][0] as FakeView;
    answers.reopen = 0;
    const previous = answers.close;
    answers.close = 0;
    try {
      const operation = f.files.open({ workspaceId: "ws", sessionId: "ses", path: "报告.docx" });
      if (mode === "load") await expect(operation).rejects.toThrow("window load failed");
      else await operation;
      expect(f.closes).toEqual([]);
      expect(original.webContents.isDestroyed()).toBe(false);
      expect(f.files.windows()).toHaveLength(0);
    } finally { answers.close = previous; f.panel.destroy(); }
  }
});

test("Windows 重开忙碌时的布局不标记脱离，保存失败后重新发布原归属和布局", async () => {
  const f = await fixture("报告.docx", undefined, { platform: "win32", arch: "x64" });
  await f.show(f.main);
  const original = [...f.main.children][0] as FakeView;
  answers.reopen = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const post = f.client.postJson.bind(f.client);
  f.client.postJson = async (path, body) => {
    if (path.endsWith("/close")) { entered(); await gate; throw new Error("save failed"); }
    return post(path, body);
  };
  const pending = f.files.open({ workspaceId: "ws", sessionId: "ses", path: "报告.docx" }).catch((error: Error) => error);
  await started;
  expect(await f.show(f.main)).toBeUndefined();
  release();
  expect((await pending).message).toBe("save failed");
  expect(original.webContents.isDestroyed()).toBe(false);
  expect(f.main.webContents.messages).toContainEqual({ name: "jugglework:office:location", value: { documentId: "od_A", here: true } });
  expect(f.main.webContents.messages.some(message => message.name === "jugglework:office:layout-invalidated")).toBe(true);
  expect(await f.show(f.main)).toEqual({ here: true });
  f.panel.destroy();
});

test("Windows 独立重开失败可恢复原窗口入口，取消恢复仍保留原路径", async () => {
  for (const recover of [0, 1]) {
    const f = await fixture("报告.docx", undefined, { platform: "win32", arch: "x64" });
    await f.show(f.main);
    answers.reopen = 0;
    answers.recoverWindow = recover;
    const post = f.client.postJson.bind(f.client);
    let opens = 0;
    f.client.postJson = async (path, body) => {
      if (path.endsWith("/open") && ++opens === 2) throw new Error("reopen failed");
      return post(path, body);
    };
    const send = f.main.webContents.send.bind(f.main.webContents);
    f.main.webContents.send = (name, value) => {
      send(name, value);
      if (name === "jugglework:file-window:open-in-panel") void f.show(f.main);
    };
    await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "报告.docx" });
    expect(f.closes).toEqual([{ decision: "save" }]);
    expect(f.files.windows()).toHaveLength(0);
    expect(answers.messages.some(message => message.title === "独立窗口打开失败")).toBe(true);
    expect(f.main.webContents.messages.some(message => message.name === "jugglework:file-window:open-in-panel")).toBe(recover === 0);
    expect(f.document.relativePath).toBe("报告.docx");
    f.panel.destroy();
  }
});

test.each([0, 1])("Windows open 返回 error 会话后原窗口恢复使用该新身份 recover（选择=%s）", async (recover) => {
  const f = await fixture("报告.docx", undefined, { platform: "win32", arch: "x64" });
  await f.show(f.main);
  const original = [...f.main.children][0] as FakeView;
  answers.reopen = 0;
  answers.recoverWindow = recover;
  const post = f.client.postJson.bind(f.client);
  let opens = 0;
  const recoveries: string[] = [];
  f.client.postJson = async (path, body) => {
    if (path.endsWith("/open")) opens++;
    const reopening = path.endsWith("/open") && f.document.state === "closed";
    if (path.endsWith("/recover")) {
      recoveries.push(path);
      expect(f.document.state).toBe("error");
      f.document.pageId = "recovered_page_A";
    }
    const result = await post(path, body);
    if (reopening) {
      f.document.state = "error";
      f.document.engineFileId = null;
      f.document.previewUrl = "";
      return { document: { ...f.document, error: "preview startup failed" } };
    }
    return result;
  };
  const restored: Promise<unknown>[] = [];
  const send = f.main.webContents.send.bind(f.main.webContents);
  f.main.webContents.send = (name, value) => {
    send(name, value);
    if (name === "jugglework:file-window:open-in-panel") restored.push(f.show(f.main));
  };
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "报告.docx" });
  await Promise.all(restored);
  expect(opens).toBe(2);
  expect(recoveries).toEqual(recover === 0 ? ["/workspace/ws/office/od_reopened_A/recover"] : []);
  expect(f.document.documentId).toBe("od_reopened_A");
  expect(f.document.state).toBe(recover === 0 ? "opening" : "error");
  expect(f.files.windows()).toHaveLength(0);
  expect(f.closes).toEqual([{ decision: "save" }]);
  expect(original.webContents.isDestroyed()).toBe(true);
  expect(f.main.children.size).toBe(recover === 0 ? 1 : 0);
  if (recover === 0) {
    expect([...f.main.children][0]).not.toBe(original);
    expect(f.document.pageId).toBe("recovered_page_A");
    expect(f.main.webContents.messages).toContainEqual({
      name: "jugglework:office:location", value: { documentId: "od_reopened_A", here: true },
    });
  }
  expect(answers.messages.find(message => message.title === "独立窗口打开失败").detail).toContain("preview startup failed");
  f.panel.destroy();
});

test("Windows error 会话 recover 失败时不循环 open、不恢复旧页面，后续可再次打开", async () => {
  const f = await fixture("报告.docx", undefined, { platform: "win32", arch: "x64" });
  await f.show(f.main);
  const original = [...f.main.children][0] as FakeView;
  answers.reopen = 0;
  answers.recoverWindow = 0;
  const post = f.client.postJson.bind(f.client);
  let opens = 0, recoveries = 0;
  f.client.postJson = async (path, body) => {
    if (path.endsWith("/open")) opens++;
    if (path.endsWith("/recover")) {
      recoveries++;
      throw new Error("recovery failed");
    }
    const reopening = path.endsWith("/open") && f.document.state === "closed";
    const result = await post(path, body);
    if (reopening) {
      f.document.state = "error";
      f.document.engineFileId = null;
      f.document.previewUrl = "";
      return { document: { ...f.document } };
    }
    return result;
  };
  const input = { workspaceId: "ws", sessionId: "ses", path: "报告.docx" };
  await expect(f.files.open(input)).rejects.toThrow("recovery failed");
  expect(opens).toBe(2);
  expect(recoveries).toBe(1);
  expect(f.document.state).toBe("error");
  expect(f.files.windows()).toHaveLength(0);
  expect(f.main.children.size).toBe(0);
  expect(original.webContents.isDestroyed()).toBe(true);
  expect(f.main.webContents.messages.some(message => message.name === "jugglework:file-window:open-in-panel")).toBe(false);
  // 失败后的开窗和 addFile 在途记录均须释放，不能把后续请求绑到旧的 rejected Promise。
  f.client.postJson = post;
  f.document.state = "ready";
  await f.files.open(input);
  expect(f.files.windows()).toHaveLength(1);
  expect((await f.state(f.files.windows()[0])).tabs).toHaveLength(1);
  f.panel.destroy();
});

test.each(["darwin", "win32"] as const)("%s 透视表只读文件可在独立窗口打开，不迁移原生模型；其他打开错误仍抛出", async (platform) => {
  const f = await fixture("透视表.xlsx", undefined, { platform, arch: platform === "win32" ? "x64" : "arm64" });
  answers.openError = "office_readonly_required";
  await f.files.open({
    workspaceId: "ws",
    sessionId: "ses",
    path: "透视表.xlsx",
  });
  const window = f.files.windows()[0];
  const state = await f.state(window);
  expect(state.tabs).toEqual([
    { path: "透视表.xlsx", name: "透视表.xlsx", readOnly: true, tabId: expect.any(String), source: { workspaceId: "ws", sessionId: "ses", workspaceRoot: f.root } },
  ]);
  expect(state.activeTabId).toBe(state.tabs[0].tabId);
  expect(window.children.size).toBe(0);
  expect(f.closes).toEqual([]);
  expect(f.saves).toEqual([]);
  expect(answers.messages.some(message => message.title === "在独立窗口重新打开")).toBe(false);
  answers.openError = "office_document_in_use";
  await expect(
    f.files.open({ workspaceId: "ws", sessionId: "ses", path: "其他.xlsx" }),
  ).rejects.toThrow("Open failed");
  expect((await f.state(window)).tabs).toEqual(state.tabs);
});

test("实时选区只读取所属可见页面，隐藏、旧代次及读取中销毁均不返回旧坐标", async () => {
  const f = await fixture("客户.csv");
  await f.show(f.main);
  const view = [...f.main.children][0] as FakeView;
  const input = {
    workspaceId: "ws",
    documentId: "od_A",
    pageId: f.document.pageId,
  };
  const value = { sheetId: "sheet_A", ranges: [] };
  view.webContents.evaluationResult = value;
  expect(await f.panel.readSelection(input)).toEqual(value);
  expect(
    await f.panel.readSelection({ ...input, workspaceId: "other" }),
  ).toBeNull();
  expect(await f.panel.readSelection({ ...input, pageId: "old" })).toBeNull();
  await f.call("jugglework:office:hide", f.main, "od_A");
  expect(await f.panel.readSelection(input)).toBeNull();
  await f.show(f.main);
  let release!: () => void;
  view.webContents.evaluationGate = () =>
    new Promise<void>((resolve) => {
      release = resolve;
    });
  const pending = f.panel.readSelection(input);
  f.panel.destroy();
  release();
  expect(await pending).toBeNull();
});

test("打开独立窗口迁移同一存活页面，主面板不能抢回或隐藏新窗口的页面", async () => {
  const f = await fixture();
  await f.show(f.main);
  const original = [...f.main.children][0];
  f.document.dirty = true;
  await f.files.open({
    workspaceId: "ws",
    sessionId: "ses",
    path: "报告.docx",
  });
  const window = f.files.windows()[0];
  expect(f.main.children.size).toBe(0);
  expect([...window.children][0]).toBe(original);
  expect(original.webContents.loads).toHaveLength(1);
  expect(f.saves).toEqual([]);
  expect(await f.show(f.main)).toEqual({ here: false });
  await f.show(window);
  await f.call("jugglework:office:hide", f.main, "od_A");
  expect(original.visible).toBe(true);
  expect(f.document.dirty).toBe(true);
});

test("运行中取消等待不迁移页面，清理空窗口并保留 dirty 内容", async () => {
  const f = await fixture();
  await f.show(f.main);
  const original = [...f.main.children][0];
  f.document.dirty = true;
  f.transfer.reasons = ["running"];
  answers.wait = async () => ({ response: 0 });
  try {
    await f.files.open({
      workspaceId: "ws",
      sessionId: "ses",
      path: "报告.docx",
    });
    expect(f.files.windows()).toHaveLength(0);
    expect([...f.main.children]).toEqual([original]);
    expect(original.visible).toBe(true);
    expect(f.document.dirty).toBe(true);
    expect(f.transfer.checks).toBe(1);
    expect(f.saves).toEqual([]);
  } finally {
    answers.wait = undefined;
  }
});

test.each(["cancel", "failure"])("真实 Main open IPC：A 首次迁移 %s 时 B 已加入，保留 B 原生页及 dirty window close guard", async ending => {
  const f = await fixture();
  await f.show(f.main);
  const original = [...f.main.children][0];
  f.document.dirty = true;
  f.transfer.reasons = ["running"];
  const b = { ...f.document, documentId: "od_B", pageId: "page_B", name: "B.docx", relativePath: "B.docx", engineFileId: "actual_B", dirty: false };
  const get = f.client.getJson, post = f.client.postJson;
  f.client.getJson = async (url, options) => url === "/workspace/ws/office/od_B" ? { document: { ...b } } as any : get(url, options);
  f.client.postJson = async (url, body: any) => url.endsWith("/open") && body.path === b.relativePath
    ? { document: { ...b } } as any : url === "/workspace/ws/office/od_B/context"
      ? { document: { ...b } } as any : post(url, body);
  let waiting!: () => void, finish!: (answer: { response: number }) => void, fail!: (error: Error) => void;
  const started = new Promise<void>(resolve => { waiting = resolve; });
  answers.wait = async () => { waiting(); return new Promise((resolve, reject) => { finish = resolve; fail = reject; }); };
  try {
    const pending = f.call("jugglework:file-window:open", f.main, { workspaceId: "ws", sessionId: "ses", path: "报告.docx" });
    const settled = pending.then(() => null, (error: unknown) => error);
    await started;
    const window = f.files.windows()[0];
    await f.call("jugglework:file-window:open", f.main, { workspaceId: "ws", sessionId: "ses", path: b.relativePath });
    await f.call("jugglework:office:show", window, { workspaceId: "ws", documentId: b.documentId, bounds: { x: 0, y: 0, width: 100, height: 100 } });
    const pageB = [...window.children][0];
    const tabB = (await f.state(window)).tabs.find((tab: any) => tab.documentId === b.documentId);
    b.dirty = true;
    if (ending === "cancel") finish({ response: 0 }); else fail(new Error("native transfer wait failed"));
    if (ending === "cancel") expect(await settled).toBeNull();
    else expect(await settled).toMatchObject({ message: "native transfer wait failed" });
    expect(f.files.windows()).toEqual([window]);
    expect(await f.state(window)).toMatchObject({ tabs: [tabB], activeTabId: tabB.tabId });
    expect([...window.children]).toEqual([pageB]);
    expect(pageB.webContents.isDestroyed()).toBe(false);
    expect([...f.main.children]).toEqual([original]);
    expect(f.document.dirty).toBe(true);
    answers.close = 2;
    const closeB = f.panel.close;
    let confirmed!: () => void;
    const checked = new Promise<void>(resolve => { confirmed = resolve; });
    f.panel.close = async (...args: any[]) => { try { return await closeB(...args); } finally { confirmed(); } };
    const preventDefault = mock(() => {});
    window.emit("close", { preventDefault });
    await checked;
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(window.isDestroyed()).toBe(false);
    expect((await f.state(window)).tabs).toEqual([tabB]);
    expect(b.dirty).toBe(true);
    expect(f.closes).toEqual([]);
    expect(f.saves).toEqual([]);
  } finally { answers.wait = undefined; answers.close = 2; f.files.dispose(); f.panel.destroy(); }
});

test("运行和交付结束后迁移同一页面，等待期间保留原宿主", async () => {
  const f = await fixture();
  await f.show(f.main);
  const original = [...f.main.children][0];
  f.transfer.reasons = ["running", "finalizing", null];
  answers.wait = async (options) => {
    expect([...f.main.children]).toEqual([original]);
    return new Promise((resolve) =>
      options.signal.addEventListener("abort", () => resolve({ response: 0 }), {
        once: true,
      }),
    );
  };
  try {
    await f.files.open({
      workspaceId: "ws",
      sessionId: "ses",
      path: "报告.docx",
    });
    expect(f.transfer.checks).toBe(3);
    expect([...f.files.windows()[0].children]).toEqual([original]);
    expect(original.webContents.loads).toHaveLength(1);
    expect(f.saves).toEqual([]);
  } finally {
    answers.wait = undefined;
  }
});

test("输入法组合中阻止原生文档快捷键且不执行宿主动作，组合结束后仍能保存", async () => {
  const f = await fixture();
  await f.show(f.main);
  const contents = [...f.main.children][0].webContents;
  const prevented: string[] = [];
  for (const key of ["s", "w", "o"])
    contents.emit(
      "before-input-event",
      {
        preventDefault() {
          prevented.push(key);
        },
      },
      { meta: true, isComposing: true, type: "keyDown", key },
    );
  expect(prevented).toEqual(["s", "w", "o"]);
  expect(f.saves).toEqual([]);
  expect(f.opens).toEqual([]);
  expect(f.document.state).toBe("ready");
  contents.emit(
    "before-input-event",
    { preventDefault() {} },
    { meta: true, isComposing: false, type: "keyDown", key: "s" },
  );
  await Promise.resolve();
  await Promise.resolve();
  expect(f.saves).toHaveLength(1);
});

test("CSV 独立窗口与 Word 共用 Office 页面、模型迁移及保存", async () => {
  const f = await fixture("客户.csv");
  await f.show(f.main);
  const original = [...f.main.children][0];
  expect(original.webContents.loads[0]).toContain("/static/sheet/pc.html");
  expect(await f.call("jugglework:file-window:available", f.main)).toBe(true);
  await f.call("jugglework:file-window:open", f.main, {
    workspaceId: "ws",
    sessionId: "ses",
    path: "客户.csv",
  });
  const window = f.files.windows()[0];
  expect((await f.state(window)).tabs).toEqual([
    { path: "客户.csv", name: "客户.csv", documentId: "od_A", tabId: expect.any(String), source: { workspaceId: "ws", sessionId: "ses", workspaceRoot: f.root } },
  ]);
  expect([...window.children][0]).toBe(original);
  expect(original.webContents.loads).toHaveLength(1);
  expect(await f.show(f.main)).toEqual({ here: false });
  f.document.dirty = true;
  original.webContents.emit(
    "before-input-event",
    { preventDefault() {} },
    { meta: true, type: "keyDown", key: "s" },
  );
  await Promise.resolve();
  await Promise.resolve();
  expect(f.saves).toEqual(["actual_A"]);
});

test("重挂失败恢复原宿主、可见性及页面，后续仍可迁移同一未保存模型", async () => {
  const f = await fixture();
  await f.show(f.main);
  const original = [...f.main.children][0];
  f.document.dirty = true;
  const target = new FakeWindow();
  const attach = target.contentView.addChildView;
  target.contentView.addChildView = () => {
    throw new Error("attach failed");
  };
  expect(() => f.panel.assign("od_A", target as any)).toThrow("attach failed");
  expect([...f.main.children]).toEqual([original]);
  expect(original.visible).toBe(true);
  expect(await f.show(f.main)).toEqual({ here: true });
  expect(original.webContents.loads).toHaveLength(1);
  expect(f.document.dirty).toBe(true);
  expect(f.saves).toEqual([]);
  target.contentView.addChildView = attach;
  f.panel.assign("od_A", target as any);
  expect([...target.children]).toEqual([original]);
  expect(await f.show(f.main)).toEqual({ here: false });
});

test("文件窗口页面准备失败时不迁移原生页，移除失败窗口并保留原宿主编辑", async () => {
  const f = await fixture("报告.docx", async () => {
    throw new Error("window load failed");
  });
  await f.show(f.main);
  const original = [...f.main.children][0];
  await expect(
    f.files.open({ workspaceId: "ws", sessionId: "ses", path: "报告.docx" }),
  ).rejects.toThrow("window load failed");
  expect(f.files.windows()).toHaveLength(0);
  expect([...f.main.children]).toEqual([original]);
  expect(original.visible).toBe(true);
  expect(original.webContents.loads).toHaveLength(1);
});

test("故障恢复取消保留页面，确认后两处收到同一文档身份并加载新页面", async () => {
  const f = await fixture();
  await f.show(f.main);
  const original = [...f.main.children][0];
  await f.files.open({
    workspaceId: "ws",
    sessionId: "ses",
    path: "报告.docx",
  });
  const window = f.files.windows()[0];
  f.document.state = "error";
  f.document.dirty = true;
  answers.close = 1;
  expect(
    await f.call("jugglework:office:recover", window, {
      workspaceId: "ws",
      documentId: "od_A",
    }),
  ).toBeNull();
  expect(original.webContents.destroyed).toBe(false);
  expect(f.document.dirty).toBe(true);
  answers.close = 0;
  try {
    expect(
      await f.call("jugglework:office:recover", window, {
        workspaceId: "ws",
        documentId: "od_A",
      }),
    ).toMatchObject({ documentId: "od_A", state: "opening" });
    expect(original.webContents.destroyed).toBe(true);
    for (const host of [f.main, window])
      expect(
        host.webContents.messages.findLast(
          (message: any) => message.name === "jugglework:office:document",
        )?.value,
      ).toMatchObject({ documentId: "od_A", state: "opening" });
    expect((await f.state(window)).tabs[0].documentId).toBe("od_A");
    await f.show(window);
    const replacement = [...window.children][0];
    expect(replacement).not.toBe(original);
    original.webContents.emit("render-process-gone");
    expect([...window.children][0]).toBe(replacement);
    expect(replacement.webContents.destroyed).toBe(false);
    expect(await f.show(f.main)).toEqual({ here: false });
  } finally {
    answers.close = 2;
  }
});

for (const independent of [false, true])
  test(`原生页面崩溃同步两处故障状态，确认恢复复用文档标签且可重新注册协议 (${independent})`, async () => {
    const f = await fixture();
    await f.files.open({
      workspaceId: "ws",
      sessionId: "ses",
      path: "报告.docx",
    });
    const window = f.files.windows()[0];
    if (!independent) f.panel.assign("od_A", f.main as any);
    const host = independent ? window : f.main;
    await f.show(host);
    const original = [...host.children][0];
    original.webContents.emit("render-process-gone");
    await Promise.resolve();
    await Promise.resolve();
    expect(host.children.size).toBe(0);
    for (const target of [f.main, window])
      expect(
        target.webContents.messages.findLast(
          (item: any) => item.name === "jugglework:office:document",
        )?.value,
      ).toMatchObject({
        state: "error",
        documentId: "od_A",
        engineFileId: null,
      });
    expect((await f.state(window)).tabs[0].documentId).toBe("od_A");
    answers.close = 1;
    expect(
      await f.call("jugglework:office:recover", host, {
        workspaceId: "ws",
        documentId: "od_A",
      }),
    ).toBeNull();
    expect(f.document.state).toBe("error");
    answers.close = 0;
    try {
      await f.call("jugglework:office:recover", host, {
        workspaceId: "ws",
        documentId: "od_A",
      });
      expect(await f.show(host)).toEqual({ here: true });
      expect([...host.children][0]).not.toBe(original);
      original.webContents.emit("render-process-gone");
      expect(host.children.size).toBe(1);
    } finally {
      answers.close = 2;
    }
  });

test("页面加载失败同样转为可恢复故障，不能隐藏空白页后仍声称 ready", async () => {
  const f = await fixture();
  const load = FakeContents.prototype.loadURL;
  FakeContents.prototype.loadURL = async () => {
    throw new Error("load failed");
  };
  try {
    await f.show(f.main);
    await Promise.resolve();
    await Promise.resolve();
    expect(f.document.state).toBe("error");
    expect(f.main.children.size).toBe(0);
    expect(f.main.webContents.messages.at(-1)).toMatchObject({
      name: "jugglework:office:document",
      value: { state: "error" },
    });
  } finally {
    FakeContents.prototype.loadURL = load;
  }
});

test("菜单使用页面快照遮挡原生视图，恢复后复用相同页面", async () => {
  const f = await fixture();
  await f.show(f.main);
  const original = [...f.main.children][0];
  const snapshot = await f.call("jugglework:office:hide", f.main, "od_A", true);
  expect(snapshot).toStartWith("data:image/png");
  expect(original.visible).toBe(false);
  expect(f.main.children.size).toBe(0);
  await f.show(f.main);
  expect(original.visible).toBe(true);
  expect(f.main.children.size).toBe(1);
  expect(original.webContents.loads).toHaveLength(1);
});

test("两处显示同一 Word 内容，显式点击可交接编辑页面而后台更新不能抢占", async () => {
  const f = await fixture();
  await f.show(f.main);
  const original = [...f.main.children][0];
  await f.files.open({
    workspaceId: "ws",
    sessionId: "ses",
    path: "报告.docx",
  });
  const window = f.files.windows()[0];
  expect(await f.show(f.main)).toEqual({ here: false });
  expect(
    await f.call("jugglework:office:snapshot", f.main, "od_A"),
  ).toStartWith("data:image/png");
  expect(
    await f.call("jugglework:office:show", f.main, {
      workspaceId: "ws",
      documentId: "od_A",
      activate: true,
      bounds: { x: 0, y: 30, width: 600, height: 800 },
    }),
  ).toEqual({ here: true });
  expect([...f.main.children][0]).toBe(original);
  expect(original.webContents.loads).toHaveLength(1);
  expect(await f.show(window)).toEqual({ here: false });
  expect(f.document.engineFileId).toBe("actual_A");
});

test("重复打开激活已有窗口，关闭一个文件保留其他标签，最近文件不保存令牌", async () => {
  const f = await fixture();
  for (const path of ["报告.docx", "说明.md", "报告.docx"])
    await f.files.open({ workspaceId: "ws", sessionId: "ses", path });
  expect(f.files.windows()).toHaveLength(1);
  const window = f.files.windows()[0];
  expect((await f.state(window)).tabs.map((tab: any) => tab.path)).toEqual([
    "报告.docx",
    "说明.md",
  ]);
  await f.action(window, "close", "说明.md");
  const state = await f.state(window);
  expect(state.tabs.map((tab: any) => tab.path)).toEqual(["报告.docx"]);
  expect(state.activePath).toBe("报告.docx");
  expect(window.title).toBe("JuggleWork 文件浏览器");
  expect(state.recent.map((tab: any) => tab.path)).toEqual([
    "报告.docx",
    "说明.md",
  ]);
});

test("真实 Main open IPC 从文件助手 exact chat 返回，复用原标签和 dirty Office 页面", async () => {
  const navigated: unknown[] = [];
  const f = await fixture(undefined, undefined, undefined, undefined, undefined, {
    getDesktopConfig: async () => ({}), openSession: async (input: unknown) => { navigated.push(input); },
  });
  const get = f.client.getJson;
  f.client.getJson = async (url, options) => url.endsWith("/sessions/ses") ? { item: { id: "ses" } } as any : get(url, options);
  try {
    await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "报告.docx", local: true,
      absolutePath: join(f.root, "报告.docx"), group: { kind: "file-assistant" } });
    const window = f.files.windows()[0];
    await f.show(window);
    const page = [...window.children][0];
    const tab = (await f.state(window)).tabs[0];
    f.document.dirty = true;
    await f.action(window, "open-session", "报告.docx");
    expect(navigated).toEqual([{ workspaceId: "ws", sessionId: "ses", exact: true }]);
    await f.call("jugglework:file-window:open", f.main, { source: tab.source, path: tab.path,
      group: { kind: "conversation", workspaceId: "ws", sessionId: "ses" } });
    expect(f.files.windows()).toEqual([window]);
    expect(await f.state(window)).toMatchObject({ group: { kind: "file-assistant" }, tabs: [tab], activeTabId: tab.tabId });
    expect([...window.children]).toEqual([page]);
    expect(page.webContents.loads).toHaveLength(1);
    expect(f.document.dirty).toBe(true);
    expect(f.closes).toEqual([]);
    expect(f.saves).toEqual([]);
  } finally { f.files.dispose(); f.panel.destroy(); }
});

test("关闭全部 tab 后保留文件浏览器主页和窗口归属，再打开复用原窗口", async () => {
  const f = await fixture();
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "报告.docx" });
  const window = f.files.windows()[0];
  await f.action(window, "close", "报告.docx");
  const home = await f.state(window);
  expect(home.tabs).toEqual([]);
  expect(home.activePath).toBeNull();
  expect(window.title).toBe("JuggleWork 文件浏览器");
  expect(window.isDestroyed()).toBe(false);
  // TIPS: macOS 菜单按宿主窗口归属命名，空白主页仍是文件窗口，不能按 tab 数量降级成聊天窗口。
  expect(f.files.windowFor(window.webContents)).toBe(window);
  expect(f.files.windowFor(f.main.webContents)).toBeNull();
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "说明.md" });
  expect(f.files.windows()).toEqual([window]);
  expect((await f.state(window)).activePath).toBe("说明.md");
});

test("从云文档菜单打开同一文档时，独立窗口保留原标签并新增一个实例", async () => {
  const doc = { tenantId: "org", workspaceId: "docs", docId: "doc", title: "云文档" };
  const live = new Map<string, { owner: FakeWindow; document: typeof doc }>();
  const cloudDocs = {
    open: mock(async (launch: { instanceId: string }, owner: FakeWindow) => {
      live.set(launch.instanceId, { owner, document: doc });
    }),
    documentFor: (instanceId: string, owner?: FakeWindow) => {
      const source = live.get(instanceId);
      return source && (!owner || owner === source.owner) ? source.document : null;
    },
  };
  const f = await fixture("说明.md", undefined, undefined, undefined, undefined, { cloudDocs });
  try {
    live.set("main-cloud", { owner: f.main, document: doc });
    const open = (instanceId: string, extra = {}) =>
      f.call("jugglework:file-window:open-cloud", f.main, {
        workspaceId: "ws", sessionId: "ses", document: doc,
        launch: { tenantId: doc.tenantId, presentation: { instanceId, mode: "product" } },
        ...extra,
      });
    await open("first", { sourceInstanceId: "main-cloud" });
    const window = f.files.windows()[0];
    const first = (await f.state(window)).tabs[0];
    expect(first.source).toEqual({ workspaceId: "ws", sessionId: "ses", workspaceRoot: f.root });
    await open("old-entry");
    expect((await f.state(window)).tabs).toHaveLength(1);
    await open("second", { sourceInstanceId: "first", workspaceId: "other" });
    const { tabs, activeTabId } = await f.state(window);
    expect(f.files.windows()).toEqual([window]);
    expect(tabs.map((tab: any) => tab.cloudDoc.instanceId)).toEqual(["first", "second"]);
    expect(tabs[0]).toEqual(first);
    expect(tabs[1].source).toEqual(first.source);
    expect(tabs[1].tabId).toEqual(expect.any(String));
    expect(tabs[1].tabId).not.toBe(first.tabId);
    expect(activeTabId).toBe(tabs[1].tabId);
    await expect(open("wrong-doc", { sourceInstanceId: "first", document: { ...doc, docId: "other" } })).rejects.toThrow("来源已变化");
    live.delete("first");
    await expect(open("closed-source", { sourceInstanceId: "first" })).rejects.toThrow("来源已变化");
    expect(cloudDocs.open).toHaveBeenCalledTimes(2);
  } finally {
    f.files.dispose();
    f.panel.destroy();
  }
});

test("选中云文档时可通过同窗口打开文件或最近文件", async () => {
  const cloudDocs = { open: mock(async () => {}), close: mock(() => {}) };
  const f = await fixture("说明.md", undefined, undefined, undefined, undefined, { cloudDocs });
  try {
    await f.call("jugglework:file-window:open-cloud", f.main, {
      workspaceId: "ws",
      sessionId: "ses",
      document: { tenantId: "org", workspaceId: "docs", docId: "doc", title: "云表格" },
      launch: { tenantId: "org", presentation: { instanceId: "cloud-instance", mode: "product" } },
    });
    const window = f.files.windows()[0];
    const cloudTab = (await f.state(window)).tabs[0];
    expect(cloudTab.cloudDoc.instanceId).toBe("cloud-instance");
    await writeFile(join(f.root, "说明.md"), "本地文件");
    answers.open = { canceled: false, filePaths: [join(f.root, "说明.md")] };

    await f.action(window, "open");
    expect(answers.dialogs).toEqual(["open"]);
    const { tabs, activePath } = await f.state(window);
    expect(tabs[0].tabId).toBe(cloudTab.tabId);
    expect(tabs[1]).toMatchObject({
      path: "说明.md",
      source: { workspaceId: "ws", sessionId: "ses", workspaceRoot: f.root },
    });
    expect(activePath).toBe("说明.md");
    expect(f.files.windows()).toEqual([window]);

    await f.action(window, "select", cloudTab.path);
    await f.action(window, "open", "说明.md");
    expect((await f.state(window)).activeTabId).toBe(tabs[1].tabId);
    await f.action(window, "select", cloudTab.path);
    answers.open = { canceled: true, filePaths: [] };
    await f.action(window, "open");
    expect((await f.state(window)).activeTabId).toBe(cloudTab.tabId);
    await expect(f.action(window, "reveal", cloudTab.path)).rejects.toThrow("云文档不支持本地文件操作");
    expect(cloudDocs.open).toHaveBeenCalledTimes(1);
    expect(cloudDocs.close).not.toHaveBeenCalled();
  } finally {
    f.files.dispose();
    f.panel.destroy();
  }
});

test.each(["picker", "new", "recent", "bridge"])("conversation 关闭最后 tab 后 %s 使用原始 group owner，空窗仍无 AI/fetch/SSE", async mode => {
  const f = await fixture(undefined, undefined, undefined, undefined, undefined, { getDesktopConfig: async () => ({}) });
  const get = f.client.getJson;
  f.client.getJson = async (url, options) => url.endsWith("/sessions/ses") ? { item: { id: "ses" } } as any : get(url, options);
  const post = f.client.postJson;
  const modelOwners: any[] = [];
  f.client.postJson = async (url, body: any) => {
    if (url.endsWith("/open") || url.endsWith("/create")) {
      modelOwners.push({ url, sessionId: body.sessionId, path: body.path });
      Object.assign(f.document, { state: "ready", relativePath: body.path, name: body.path, ownerSessionId: body.sessionId });
    }
    return post(url, body);
  };
  await f.files.open({ source: { workspaceId: "ws", sessionId: "ses", workspaceRoot: f.root }, path: "报告.docx" });
  const window = f.files.windows()[0];
  await f.action(window, "close", "报告.docx");
  const empty = await f.state(window);
  expect(empty).toMatchObject({ group: { kind: "conversation", workspaceId: "ws", sessionId: "ses" }, tabs: [], activeTabId: null, workspaceId: "", sessionId: "", workspaceRoot: "" });
  expect(empty).not.toHaveProperty("conversation");
  const transport = mock(async () => Response.json({}));
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  await expect(f.files.fetch(event, "http://127.0.0.1:1234/workspace/ws/opencode/provider", {}, transport)).rejects.toThrow();
  await expect(f.call("jugglework:file-window:session-subscribe", window, { workspaceId: "ws" })).rejects.toThrow();
  expect(transport).not.toHaveBeenCalled();
  await expect(f.call("jugglework:file-window:create", window, { workspaceId: "forged", sessionId: "ses", kind: "docx" })).rejects.toThrow();
  const name = mode === "recent" ? "报告.docx" : "新文件.docx";
  modelOwners.length = 0;
  if (mode === "picker") {
    answers.open = { canceled: false, filePaths: [join(f.root, name)] };
    await f.action(window, "open");
  } else if (mode === "new") {
    answers.save = { canceled: false, filePath: join(f.root, name) };
    const created = await f.call("jugglework:file-window:create", window, { workspaceId: empty.workspaceId, sessionId: empty.sessionId, kind: "docx" });
    expect(created).toEqual({ path: name });
    expect(await f.state(window)).not.toHaveProperty("conversation");
    await expect(f.files.fetch(event, "http://127.0.0.1:1234/workspace/ws/opencode/provider", {}, transport)).rejects.toThrow();
    await f.action(window, "open", created.path);
  } else if (mode === "bridge") {
    await f.call("jugglework:file-window:open", window, { source: { workspaceId: "ws", sessionId: "ses", workspaceRoot: "/forged" }, path: name });
  } else await f.action(window, "open", name);
  expect(f.files.windows()).toEqual([window]);
  const reopened = await f.state(window);
  expect(reopened.tabs[0]).toMatchObject({ source: { workspaceId: "ws", sessionId: "ses", workspaceRoot: f.root }, path: name, documentId: "od_A" });
  expect(reopened.conversation).toEqual({ desktopConfig: {} });
  expect(f.document.ownerSessionId).toBe("ses");
  expect(modelOwners).toEqual([
    ...(mode === "new" ? [{ url: "/workspace/ws/office/create", sessionId: "ses", path: name }] : []),
    { url: "/workspace/ws/office/open", sessionId: "ses", path: name },
  ]);
  f.files.dispose(); f.panel.destroy();
});

test.each(["picker", "new"])("空 conversation 的 %s 选择器返回前关闭窗口，捕获 group 不能复活或创建模型", async mode => {
  const f = await fixture("notes.md");
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "notes.md" });
  const window = f.files.windows()[0];
  await f.action(window, "close", "notes.md");
  let choose!: () => void;
  const choosing = new Promise<void>(resolve => { choose = resolve; });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  answers.chooseOpen = async () => { choose(); await gate; return { canceled: false, filePaths: [join(f.root, "new.docx")] }; };
  answers.chooseSave = async () => { choose(); await gate; return { canceled: false, filePath: join(f.root, "new.docx") }; };
  const post = mock(f.client.postJson);
  f.client.postJson = post;
  const pending = mode === "picker" ? f.action(window, "open") : f.call("jugglework:file-window:create", window, { workspaceId: "", sessionId: "", kind: "docx" });
  await choosing; window.destroy(); release();
  await pending;
  expect(post).not.toHaveBeenCalled();
  expect(f.files.windows()).toEqual([]);
  f.panel.destroy();
});

test.each(["source", "source-reopen", "window"])("真实 create IPC 等待新建选择器时关闭 %s，迟到返回不能创建文档", async ending => {
  const f = await fixture("notes.md");
  await f.call("jugglework:file-window:open", f.main, { workspaceId: "ws", sessionId: "ses", path: "notes.md" });
  const window = f.files.windows()[0];
  let choose!: () => void, release!: () => void;
  const choosing = new Promise<void>(resolve => { choose = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  answers.chooseSave = async () => { choose(); await gate; return { canceled: false, filePath: join(f.root, "late.docx") }; };
  const pending = f.call("jugglework:file-window:create", window, { workspaceId: "ws", sessionId: "ses", kind: "docx" });
  const settled = pending.then(() => null, (error: unknown) => error);
  await choosing;
  if (ending === "window") window.destroy();
  else await f.action(window, "close", "notes.md");
  if (ending === "source-reopen") await f.call("jugglework:file-window:open", f.main, { workspaceId: "ws", sessionId: "ses", path: "notes.md" });
  release();
  const result = await settled;
  if (ending === "window") expect(result).toBeNull(); else expect(result).toBeInstanceOf(Error);
  expect(f.creations).toEqual([]);
  f.files.dispose(); f.panel.destroy();
});

test("原生编辑区的打开快捷键按当前宿主复用右侧或独立窗口标签，取消不改变文档", async () => {
  const f = await fixture();
  await f.show(f.main);
  const original = [...f.main.children][0];
  const pressOpen = async () => {
    original.webContents.emit(
      "before-input-event",
      { preventDefault() {} },
      {
        meta: true,
        type: "keyDown",
        key: "o",
      },
    );
    await Promise.all(f.opens);
  };
  await pressOpen();
  expect(f.main.webContents.messages).toEqual([]);
  answers.open = { canceled: false, filePaths: [join(f.root, "说明.md")] };
  await pressOpen();
  expect(f.main.webContents.messages.at(-1)).toMatchObject({
    name: "jugglework:file-window:open-in-panel",
    value: { workspaceId: "ws", sessionId: "ses", path: "说明.md" },
  });
  expect(f.files.windows()).toHaveLength(0);
  await f.files.open({
    workspaceId: "ws",
    sessionId: "ses",
    path: "报告.docx",
  });
  const window = f.files.windows()[0];
  await pressOpen();
  expect((await f.state(window)).tabs.map((tab: any) => tab.path)).toEqual([
    "报告.docx",
    "说明.md",
  ]);
  expect((await f.state(window)).activePath).toBe("说明.md");
  expect([...window.children][0]).toBe(original);
  expect(f.document.state).toBe("ready");
  expect(f.saves).toEqual([]);
});

test("dirty 文档取消关闭保留标签与页面，保存并关闭后才移除", async () => {
  const f = await fixture();
  await f.files.open({
    workspaceId: "ws",
    sessionId: "ses",
    path: "报告.docx",
  });
  const window = f.files.windows()[0];
  await f.show(window);
  f.document.dirty = true;
  answers.close = 2;
  await f.action(window, "close", "报告.docx");
  expect((await f.state(window)).tabs).toHaveLength(1);
  expect(window.children.size).toBe(1);
  answers.close = 0;
  await f.action(window, "close", "报告.docx");
  expect((await f.state(window)).tabs).toHaveLength(0);
  expect(window.children.size).toBe(0);
  answers.close = 2;
});

for (const name of ["报告.docx", "数据.csv", "预算.xlsx", "汇报.pptx"]) {
  test(`${name} 关闭前提交页面缓冲，最新修改必须由用户确认`, async () => {
    const f = await fixture(name);
    await f.files.open({ workspaceId: "ws", sessionId: "ses", path: name });
    const window = f.files.windows()[0]!;
    await f.show(window);
    const page = [...window.children][0];
    // 模拟 native 尚未收到输入/重做，读取模型暂时为 clean。
    page.webContents.evaluationGate = async () => { f.document.dirty = true; };
    answers.close = 2;
    await f.action(window, "close", name);
    expect(f.document).toMatchObject({ state: "ready", dirty: true });
    expect((await f.state(window)).tabs).toHaveLength(1);
    expect(page.webContents.isDestroyed()).toBe(false);
    expect(f.saves).toEqual([]);
    expect(f.closes).toEqual([]);
    answers.close = 1;
    await f.action(window, "close", name);
    expect((await f.state(window)).tabs).toHaveLength(0);
    expect(page.webContents.isDestroyed()).toBe(true);
    expect(f.closes).toEqual([{ decision: "discard", pageId: "page_A", engineFileId: "actual_A" }]);
    answers.close = 2;
  });
}

test("关闭前页面提交失败保留文档、标签和修改，不执行默认保存", async () => {
  const f = await fixture();
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "报告.docx" });
  const window = f.files.windows()[0]!;
  await f.show(window);
  const page = [...window.children][0];
  page.webContents.evaluationGate = async () => { throw new Error("文字尚未提交完成"); };
  await expect(f.action(window, "close", "报告.docx")).rejects.toThrow("文字尚未提交完成");
  expect(f.document.state).toBe("ready");
  expect((await f.state(window)).tabs).toHaveLength(1);
  expect(page.webContents.isDestroyed()).toBe(false);
  expect(f.saves).toEqual([]);
  expect(f.closes).toEqual([]);
});

test("已知 dirty 文档的页面提交失败不阻止用户明确放弃修改", async () => {
  const f = await fixture();
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: "报告.docx" });
  const window = f.files.windows()[0]!;
  await f.show(window);
  const page = [...window.children][0];
  f.document.dirty = true;
  page.webContents.evaluationGate = async () => { throw new Error("页面无法提交"); };
  try {
    answers.close = 2;
    await f.action(window, "close", "报告.docx");
    expect(f.document.state).toBe("ready");
    answers.close = 1;
    await f.action(window, "close", "报告.docx");
    expect(f.document.state).toBe("closed");
    expect(page.webContents.isDestroyed()).toBe(true);
    expect(f.saves).toEqual([]);
    expect(f.closes).toEqual([{ decision: "discard", pageId: "page_A", engineFileId: "actual_A" }]);
  } finally {
    answers.close = 2;
  }
});

test("Dock 显示真实标题、激活原窗口，取消退出保留入口，清理窗口不重复调用已停止的服务", async () => {
  const f = await fixture();
  await f.files.open({
    workspaceId: "ws",
    sessionId: "ses",
    path: "报告.docx",
  });
  const window = f.files.windows()[0];
  expect(f.dockStates.at(-1)).toEqual([{ id: window.id, title: "报告.docx" }]);
  window.focused = false;
  f.files.activate(window.id);
  expect(window.focused).toBe(true);
  f.document.dirty = true;
  answers.close = 2;
  expect(await f.files.closeAll()).toBe(false);
  expect(f.files.windows()).toHaveLength(1);
  expect(window.destroyed).toBe(false);
  f.files.dispose();
  expect(f.files.windows()).toHaveLength(0);
  expect(f.dockStates.at(-1)).toEqual([]);
  expect(f.saves).toEqual([]);
});

for (const name of ["报告.docx", "数据.csv", "预算.xlsx", "汇报.pptx"]) {
  test(`${name} 更新退出取消或保存失败保留页面，成功关闭后才启动安装器`, async () => {
    const f = await fixture(name);
    await f.files.open({ workspaceId: "ws", sessionId: "ses", path: name });
    const window = f.files.windows()[0]!;
    await f.show(window);
    const page = [...window.children][0];
    f.document.dirty = true;
    const calls: string[] = [];
    const install = () =>
      triggerUpdaterInstall(
        { quitAndInstall: () => calls.push("install") },
        async () => {
          if (!(await f.panel.prepareQuit())) throw new Error("已取消更新");
          f.files.dispose();
          calls.push("runtime:stop");
        },
      );
    try {
      answers.close = 2;
      await expect(install()).rejects.toThrow("已取消更新");
      answers.close = 0;
      f.preparation.closeError = "文档保存失败";
      await expect(install()).rejects.toThrow("文档保存失败");
      expect(calls).toEqual([]);
      expect(f.files.windows()).toEqual([window]);
      expect([...window.children]).toEqual([page]);
      expect(page.webContents.isDestroyed()).toBe(false);
      expect(f.document).toMatchObject({ state: "ready", dirty: true });
      f.preparation.closeError = null;
      await install();
      expect(f.document.state).toBe("closed");
      expect(page.webContents.isDestroyed()).toBe(true);
      expect(f.files.windows()).toEqual([]);
      expect(calls).toEqual(["runtime:stop", "install"]);
    } finally {
      answers.close = 2;
    }
  });
}

for (const name of ["预算.xlsx", "汇报.pptx"]) {
  test(`${name} 的独立窗口复用对应原生页面与模型，迁移不重新加载`, async () => {
    const f = await fixture(name);
    await f.show(f.main);
    const original = [...f.main.children][0];
    expect(original.webContents.loads[0]).toContain(
      `/static/${getOfficeDocumentKind(name)}/pc.html`,
    );
    await f.call("jugglework:file-window:open", f.main, {
      workspaceId: "ws",
      sessionId: "ses",
      path: name,
    });
    const window = f.files.windows()[0];
    expect((await f.state(window)).tabs).toEqual([
      { path: name, name, documentId: "od_A", tabId: expect.any(String), source: { workspaceId: "ws", sessionId: "ses", workspaceRoot: f.root } },
    ]);
    expect([...window.children][0]).toBe(original);
    expect(original.webContents.loads).toHaveLength(1);
    expect(await f.show(f.main)).toEqual({ here: false });
  });
}

test("保存页面确认绑定 workspace 和 pageId，等待中页面失效不能继续确认", async () => {
  const f = await fixture();
  await f.show(f.main);
  const view = [...f.main.children][0];
  await expect(
    f.panel.prepareSave({
      workspaceId: "other",
      documentId: "od_A",
      pageId: "page_A",
    }),
  ).rejects.toThrow("页面已失效");
  await expect(
    f.panel.prepareSave({
      workspaceId: "ws",
      documentId: "od_A",
      pageId: "old_page",
    }),
  ).rejects.toThrow("页面已失效");
  expect(view.webContents.evaluations).toEqual([]);
  await f.panel.prepareSave({
    workspaceId: "ws",
    documentId: "od_A",
    pageId: "page_A",
  });
  expect(view.webContents.evaluations).toHaveLength(1);
  let release!: () => void;
  view.webContents.evaluationGate = () =>
    new Promise<void>((resolve) => {
      release = resolve;
    });
  const pending = f.panel.prepareSave({
    workspaceId: "ws",
    documentId: "od_A",
    pageId: "page_A",
  });
  while (!release) await new Promise((resolve) => setTimeout(resolve, 0));
  f.panel.destroy();
  release();
  await expect(pending).rejects.toThrow("页面已失效");
});

test.each(["输入.csv", "输入.xlsx"])(
  "%s 保存采用表格提交契约",
  async (name) => {
    const f = await fixture(name);
    await f.show(f.main);
    await f.panel.prepareSave({
      workspaceId: "ws",
      documentId: "od_A",
      pageId: "page_A",
    });
    const view = [...f.main.children][0];
    expect(view.webContents.evaluations[0]).toContain("waitForSheetPageCommit");
    expect(view.webContents.evaluations[0]).not.toContain(
      "waitForWordPageCommit",
    );
  },
);

test("PPT 保存先确认文字与原生提交，历史提交失败不能被 SDK 的已结束队列掩盖", async () => {
  const f = await fixture("演示.pptx");
  await f.show(f.main);
  const partition = partitions.get("office-od_A");
  partition.fetch = async () =>
    Response.json({ code: -1, message: "原生提交失败" });
  const response = await partition.protocol.handler(
    new Request("http://127.0.0.1:39999/localapi/commitrevision", {
      method: "POST",
    }),
  );
  expect(await response.json()).toEqual({ code: -1, message: "原生提交失败" });
  await expect(
    f.panel.prepareSave({
      workspaceId: "ws",
      documentId: "od_A",
      pageId: "page_A",
    }),
  ).rejects.toThrow("原生提交失败");
  const view = [...f.main.children][0];
  expect(view.webContents.evaluations[0]).toContain("waitForSlidePageCommit");
  partition.fetch = async () => Response.json({ code: 0 });
  await partition.protocol.handler(
    new Request("http://127.0.0.1:39999/localapi/commitrevision", {
      method: "POST",
    }),
  );
  await expect(
    f.panel.prepareSave({
      workspaceId: "ws",
      documentId: "od_A",
      pageId: "page_A",
    }),
  ).rejects.toThrow("原生提交失败");
  expect(f.saves).toEqual([]);
  f.panel.destroy();
  await f.show(f.main);
  await f.panel.prepareSave({
    workspaceId: "ws",
    documentId: "od_A",
    pageId: "page_A",
  });
});

test("PPT 文档快捷键按页面组合状态决定执行，原生缺少标志时仍不保存或关闭", async () => {
  const f = await fixture("演示.pptx");
  await f.show(f.main);
  const contents = [...f.main.children][0].webContents;
  contents.emit("dom-ready");
  expect(contents.evaluations[0]).toContain("installSlideKeyboardGuard");
  contents.evaluationResult = true;
  for (const key of ["s", "w", "o"])
    contents.emit(
      "before-input-event",
      { preventDefault() {} },
      { meta: true, key, type: "keyDown", isComposing: false },
    );
  await Promise.resolve();
  await Promise.resolve();
  expect(f.saves).toEqual([]);
  expect(f.opens).toEqual([]);
  expect(f.document.state).toBe("ready");
  contents.evaluationResult = undefined;
  contents.emit(
    "before-input-event",
    { preventDefault() {} },
    { meta: true, key: "s", type: "keyDown" },
  );
  await Promise.resolve();
  await Promise.resolve();
  expect(f.saves).toEqual([]);
  contents.evaluationResult = false;
  contents.emit(
    "before-input-event",
    { preventDefault() {} },
    { meta: true, key: "s", type: "keyDown" },
  );
  await Promise.resolve();
  await Promise.resolve();
  expect(f.saves).toHaveLength(1);
});

test("批量关闭模型也同步清除文件标签，保留尚未销毁的文件浏览器主页", async () => {
  const f = await fixture();
  await f.files.open({
    workspaceId: "ws", sessionId: "ses", path: f.document.name,
  });
  const host = f.files.windows()[0];
  await f.show(host);
  expect(await f.panel.prepareQuit()).toBe(true);
  expect((await f.state(host)).tabs).toHaveLength(0);
  expect(host.destroyed).toBe(false);
  expect(host.title).toBe("JuggleWork 文件浏览器");
  f.panel.destroy();
  f.files.dispose();
});

test("运行任务时关闭 Word 不销毁模型、原生视图或标签，任务结束后可以重试", async () => {
  const f = await fixture("报告.docx");
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: f.document.name });
  const host = f.files.windows()[0];
  await f.show(host);
  const view = [...host.children][0];
  f.preparation.closeError = "office_run_active";
  expect(await f.call("jugglework:office:close", host, {
    workspaceId: "ws", documentId: f.document.documentId,
  })).toBe(false);
  expect(answers.messages.at(-1)).toMatchObject({
    type: "info", title: "暂不能关闭文档", message: "文档相关任务仍在运行或交付，文档保持打开。",
  });
  expect(f.document.state).toBe("ready");
  expect(view.webContents.destroyed).toBe(false);
  expect((await f.state(host)).tabs).toHaveLength(1);
  expect(host.webContents.messages.some((item: { name: string }) => item.name === "jugglework:office:closed")).toBe(false);

  f.preparation.closeError = null;
  expect(await f.call("jugglework:office:close", host, {
    workspaceId: "ws", documentId: f.document.documentId,
  })).toBe(true);
  expect(f.document.state).toBe("closed");
  expect(view.webContents.destroyed).toBe(true);
  expect((await f.state(host)).tabs).toHaveLength(0);
});

test.each([0, 1, 2])("XLSX 外部冲突：明确选择另存、放弃或取消 (%i)", async choice => {
  const f = await fixture("汇总.xlsx");
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: f.document.name });
  const host = f.files.windows()[0];
  await f.show(host);
  const view = [...host.children][0];
  f.document.dirty = true;
  answers.close = 0;
  answers.save = { canceled: false, filePath: join(f.root, "副本.xlsx") };
  const post = f.client.postJson.bind(f.client);
  f.client.postJson = async (path, body) => {
    if (path.endsWith("/close") && (body as any).decision === "save") {
      answers.close = choice;
      throw Object.assign(new Error(), { status: 409, serverCode: "office_file_changed" });
    }
    return post(path, body);
  };
  const copies: unknown[] = [];
  f.client.postHostJson = async (path, body) => {
    expect(path).toBe("/workspace/ws/office/od_A/close-to-copy");
    copies.push(body);
    f.document.state = "closed";
    return { document: f.document };
  };
  try {
    expect(await f.call("jugglework:office:close", host, { workspaceId: "ws", documentId: "od_A" })).toBe(choice !== 2);
    expect(answers.messages.at(-1)).toMatchObject({ title: "原文件已变化", defaultId: 2, cancelId: 2 });
    const model = { pageId: "page_A", engineFileId: "actual_A" };
    expect(copies).toEqual(choice === 0 ? [{ ...model, path: answers.save.filePath }] : []);
    expect(f.closes).toEqual(choice === 1 ? [{ ...model, decision: "discard" }] : []);
    expect(view.webContents.destroyed).toBe(choice !== 2);
    expect(f.saves).toEqual([]);
  } finally { answers.close = 2; }
});

test("PPT 只读保存关闭失败显示明确原因，保留原模型和标签，恢复后可重试", async () => {
  const f = await fixture("汇报.pptx");
  await f.files.open({ workspaceId: "ws", sessionId: "ses", path: f.document.name });
  const host = f.files.windows()[0];
  await f.show(host);
  const view = [...host.children][0];
  f.document.dirty = true;
  answers.close = 0;
  const error = new ManagedRuntimeClientError("http_error", { serverCode: "office_file_not_writable" });
  error.status = 409;
  f.preparation.closeError = error;
  await expect(f.action(host, "close", f.document.name)).rejects.toThrow("原文件为只读或没有写入权限");
  expect(f.document.state).toBe("ready");
  expect(f.document.dirty).toBe(true);
  expect(view.webContents.destroyed).toBe(false);
  expect((await f.state(host)).tabs).toHaveLength(1);
  expect(f.closes).toEqual([]);
  f.preparation.closeError = null;
  await f.action(host, "close", f.document.name);
  expect(f.closes).toEqual([{ decision: "save" }]);
  expect(view.webContents.destroyed).toBe(true);
  expect((await f.state(host)).tabs).toHaveLength(0);
});

test("关闭运行时结果未知不泄露错误正文，不销毁 PPT 或自动改为放弃", async () => {
  for (const code of ["timeout", "unavailable", "http_error"] as const) {
    const f = await fixture("汇报.pptx");
    await f.files.open({ workspaceId: "ws", sessionId: "ses", path: f.document.name });
    const host = f.files.windows()[0];
    await f.show(host);
    const error = new ManagedRuntimeClientError(code, { serverCode: "untrusted-server-content" });
    error.message = "secret response body";
    f.preparation.closeError = error;
    const result = await f.action(host, "close", f.document.name).catch((failure: Error) => failure);
    expect(result).toBeInstanceOf(Error);
    expect(result.message).not.toContain("secret");
    expect(result.message).not.toContain("untrusted-server-content");
    expect(result.message).toContain("当前窗口");
    expect(f.document.state).toBe("ready");
    expect((await f.state(host)).tabs).toHaveLength(1);
    expect([...host.children][0].webContents.destroyed).toBe(false);
    expect(f.closes).toEqual([]);
  }
});

test("运行时重启先处理双宿主文档，取消或保存失败保留页面，确认后释放窗口和旧模型标签", async () => {
  for (const standalone of [false, true]) {
    const f = await fixture("数据.csv");
    if (standalone)
      await f.files.open({
        workspaceId: "ws", sessionId: "ses", path: "数据.csv",
      });
    const host = standalone ? f.files.windows()[0] : f.main;
    await f.show(host);
    const view = [...host.children][0];
    f.document.dirty = true;
    answers.close = 2;
    expect(await f.files.prepareRuntimeStop()).toBe(false);
    expect(view.webContents.destroyed).toBe(false);
    expect(host.destroyed).toBe(false);
    expect(f.document.state).toBe("ready");
    if (standalone) expect((await f.state(host)).tabs).toHaveLength(1);

    answers.close = 0;
    f.preparation.closeError = "保存失败";
    await expect(f.files.prepareRuntimeStop()).rejects.toThrow("保存失败");
    expect(view.webContents.destroyed).toBe(false);
    expect(host.destroyed).toBe(false);
    f.preparation.closeError = null;
    expect(await f.files.prepareRuntimeStop()).toBe(true);
    expect(f.document.state).toBe("closed");
    expect(view.webContents.destroyed).toBe(true);
    expect(f.files.windows()).toHaveLength(0);
    expect(
      host.webContents.messages.some(
        (item: { name: string }) => item.name === "jugglework:office:closed",
      ),
    ).toBe(true);
  }
});

test("系统外部文件复用一个多标签窗口，最近路径重新登记，关闭取消保留模型且副本使用原文件", async () => {
  const root = await mkdtemp(join(tmpdir(), "local-file-window-"));
  roots.push(root);
  const source = join(root, "外部 预算.csv");
  await writeFile(source, "名称,金额\n预算,20\n");
  const main = new FakeWindow();
  const requests: string[] = [];
  const registrations: string[] = [];
  let canClose = false;
  const windows = createFileWindows({
    client: {
      async getJson(url: string) {
        requests.push(url);
        if (url === "/workspaces") return { items: [] };
        if (url.includes("/files/stat")) return { exists: true, kind: "file" };
        if (url.endsWith("/capabilities")) return { available: true };
        throw new Error(`不应读取工作区: ${url}`);
      },
      async postJson(url: string, body: any) {
        requests.push(url);
        return { document: { documentId: body.path, state: "opening" } };
      },
    },
    registerLocalFile: async (absolute: string) => {
      registrations.push(absolute);
      return {
        workspaceId: "local-context",
        sessionId: "file-browser",
        path: `id/${absolute.split("/").at(-1)}`,
        local: true,
        group: { kind: "file-assistant" },
        absolutePath: absolute,
      };
    },
    getAccess: async () => ({
      baseUrl: "http://127.0.0.1:1234",
      clientToken: "fixture",
    }),
    office: { transfer: async () => true, close: async () => canClose },
    getMainWindow: () => main,
    loadWindow: async () => {},
    preloadPath: "fixture",
    iconPath: "fixture",
    recentPath: join(root, "recent.json"),
  });
  const handlers = new Map<string, (...args: any[]) => any>();
  windows.registerIpc({
    handle: (name: string, handler: any) => handlers.set(name, handler),
  });
  await windows.openLocal(source);
  await windows.openLocal(source);
  const window = windows.windows()[0];
  const call = (name: string, ...args: any[]) =>
    handlers.get(name)!({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, ...args);
  expect(windows.windows()).toHaveLength(1);
  let state = await call("jugglework:file-window:state");
  expect(state.local).toBe(true);
  expect(state.workspaceRoot).toBe("");
  expect(state.tabs).toHaveLength(1);
  expect(state.recent[0].path).toBe(source);
  await call("jugglework:file-window:action", "open", source);
  expect(registrations).toHaveLength(3);
  await expect(call("jugglework:file-window:action", "open", join(root, "未选择.csv"))).rejects.toThrow("文件选择框");
  expect(registrations).toHaveLength(3);
  const copy = join(root, "副本.csv");
  answers.save = { canceled: false, filePath: copy };
  await call("jugglework:file-window:action", "save-copy");
  expect(await readFile(copy, "utf8")).toBe(await readFile(source, "utf8"));
  await windows.openLocal(join(root, "报告.docx"));
  state = await call("jugglework:file-window:state");
  expect(state.tabs).toHaveLength(2);
  expect(await windows.closeAll()).toBe(false);
  expect(window.isDestroyed()).toBe(false);
  canClose = true;
  expect(await windows.closeAll()).toBe(true);
  expect(requests).toContain("/workspaces");
});
