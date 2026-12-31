import { expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

class TestView {
  url = "";
  loadOptions: unknown;
  windowOpenHandler?: (details: {
    url: string;
    referrer?: { url: string; policy: string };
    postBody?: { contentType: string; boundary?: string; data: unknown[] };
  }) => { action: string };
  webContents = Object.assign(new EventEmitter(), {
    loadURL: async (url: string, options?: unknown) => {
      this.url = url;
      this.loadOptions = options;
      this.webContents.emit("did-start-navigation", {}, url, false, true);
    },
    getURL: () => this.url, getTitle: () => "", isDestroyed: () => false,
    isLoading: () => false, canGoBack: () => false, canGoForward: () => false,
    setWindowOpenHandler: (handler: TestView["windowOpenHandler"]) => { this.windowOpenHandler = handler; },
    setWebRTCIPHandlingPolicy() {}, close: () => this.webContents.emit("destroyed"),
  });
  setBounds() {}
}
let readPreview: ((request: Request) => Promise<Response>) | undefined;
const openExternal = mock(async (_url: string) => {});
mock.module("electron", () => ({ app: new EventEmitter(), WebContentsView: TestView, clipboard: {},
  protocol: { registerSchemesAsPrivileged() {} }, shell: { openExternal },
  session: { fromPartition: () => ({
    on() {}, async setProxy() {}, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, webRequest: { onBeforeRequest() {} },
    protocol: { handle(_scheme: string, handler: typeof readPreview) { readPreview = handler; }, unhandle() { readPreview = undefined; } },
  }) },
}));

test("opening restores the active tab or creates exactly one Google tab after the last close", async () => {
  const { createBrowserPanel } = await import("../electron/browser-panel.mjs");
  const handlers = new Map();
  const panel = createBrowserPanel({ getWindow: () => null, remoteDebugPort: 0, onDeepLink: () => {} });
  panel.registerIpc({ handle: (name: string, handler: Function) => handlers.set(name, handler), on() {} });
  const invoke = (name: string, arg?: string) => handlers.get(`jugglework:browser:${name}`)(null, arg);
  const first = invoke("ensureTab");
  expect(first.tabs).toHaveLength(1);
  expect(first.tabs[0].url).toMatch(/^https:\/\/www\.google\.com\/?$/);
  expect(invoke("ensureTab")).toEqual(first);
  const second = invoke("createTab", "https://example.org/").tabId;
  invoke("hide");
  expect(invoke("ensureTab").activeTabId).toBe(second);
  invoke("closeTab", first.activeTabId);
  expect(invoke("state").activeTabId).toBe(second);
  invoke("closeTab", second);
  expect(invoke("state").tabs).toEqual([]);
  const reopened = invoke("ensureTab");
  expect(reopened.tabs).toHaveLength(1);
  expect(reopened.tabs[0].url).toBe(first.tabs[0].url);
  expect(reopened.activeTabId).not.toBe(first.activeTabId);
  invoke("closeAllTabs");
  expect(invoke("ensureTab").tabs).toHaveLength(1);
});

test("a webpage popup opens a selected tab inside the browser and never hands off to the OS", async () => {
  const { createBrowserPanel } = await import("../electron/browser-panel.mjs");
  const children: TestView[] = [];
  const sender = { mainFrame: {}, isDestroyed: () => false, send() {}, getZoomFactor: () => 1 };
  const window = { webContents: sender, isDestroyed: () => false, contentView: { children, addChildView: (v: TestView) => children.push(v), removeChildView: (v: TestView) => children.splice(children.indexOf(v), 1) } };
  const handlers = new Map();
  const panel = createBrowserPanel({ getWindow: () => window, remoteDebugPort: 0, onDeepLink() {}, resolvePreviewRoots: undefined });
  panel.registerIpc({ handle: (name: string, handler: Function) => handlers.set(name, handler), on() {} });
  const invoke = (name: string, ...args: unknown[]) => handlers.get(`jugglework:browser:${name}`)({ sender, senderFrame: sender.mainFrame }, ...args);
  try {
    const sourceUrl = "https://example.org/article";
    const first = invoke("createTab", sourceUrl).tabId;
    invoke("show", { x: 0, y: 0, width: 800, height: 600 });
    const source = children[0]!;
    const referrer = { url: sourceUrl, policy: "strict-origin-when-cross-origin" };
    expect(source.windowOpenHandler!({ url: "https://example.org/new", referrer })).toEqual({ action: "deny" });
    expect(invoke("state").tabs.map((tab: { url: string }) => tab.url)).toEqual([sourceUrl, "https://example.org/new"]);
    expect(invoke("state").activeTabId).not.toBe(first);
    expect(children[0]?.loadOptions).toEqual({ httpReferrer: referrer });

    const data = [{ type: "rawData", bytes: Buffer.from("field=value") }];
    expect(children[0]!.windowOpenHandler!({
      url: "https://example.org/post",
      referrer,
      postBody: { contentType: "application/x-www-form-urlencoded", data },
    })).toEqual({ action: "deny" });
    expect(children[0]?.loadOptions).toEqual({
      httpReferrer: referrer, extraHeaders: "Content-Type: application/x-www-form-urlencoded", postData: data,
    });

    for (const url of ["file:///tmp/private", "jugglework-preview://local/private", "javascript:alert(1)", "mailto:test@example.org"]) {
      expect(children[0]!.windowOpenHandler!({ url })).toEqual({ action: "deny" });
    }
    expect(invoke("state").tabs).toHaveLength(3);
    expect(openExternal).not.toHaveBeenCalled();
  } finally {
    panel.destroy();
  }
});

test("a launcher submission keeps its ID without selecting over an existing page", async () => {
  const { createBrowserPanel } = await import("../electron/browser-panel.mjs");
  const handlers = new Map();
  const panel = createBrowserPanel({ getWindow: () => null, remoteDebugPort: 0, onDeepLink: () => {} });
  panel.registerIpc({ handle: (name: string, handler: Function) => handlers.set(name, handler), on() {} });
  const invoke = (name: string, ...args: unknown[]) => handlers.get(`jugglework:browser:${name}`)(null, ...args);
  const existing = invoke("createTab", "https://example.org/").tabId;
  const launcherId = `launcher:${crypto.randomUUID()}`;
  expect(invoke("createTab", "https://example.com/", launcherId)).toEqual({ tabId: launcherId });
  expect(invoke("state").activeTabId).toBe(existing);
  expect(invoke("state").tabs.map((tab: { id: string; url: string }) => [tab.id, tab.url])).toEqual([
    [existing, "https://example.org/"], [launcherId, "https://example.com/"],
  ]);
  expect(() => invoke("createTab", "https://example.net/", launcherId)).toThrow();
});

test("address bar preview is bound to the visible local tab and leaves HTTP navigation intact", async () => {
  const root = await mkdtemp(join(tmpdir(), "browser-preview-tab-"));
  try {
    const file = join(root, "index.html");
    await writeFile(file, "<title>Local preview</title>");
    await writeFile(join(root, "style.css"), "body { color: green }");
    const { createBrowserPanel } = await import("../electron/browser-panel.mjs");
    const children: TestView[] = [];
    const sender = { mainFrame: {}, isDestroyed: () => false, send() {}, getZoomFactor: () => 1 };
    const window = { webContents: sender, isDestroyed: () => false, contentView: { children, addChildView: (v: TestView) => children.push(v), removeChildView: (v: TestView) => children.splice(children.indexOf(v), 1) } };
    const handlers = new Map();
    const panel = createBrowserPanel({ getWindow: () => window, remoteDebugPort: 0, onDeepLink() {}, resolvePreviewRoots: async () => [root] });
    panel.registerIpc({ handle: (name: string, handler: Function) => handlers.set(name, handler), on() {} });
    const event = { sender, senderFrame: sender.mainFrame };
    const invoke = (name: string, ...args: unknown[]) => handlers.get(`jugglework:browser:${name}`)(event, ...args);
    const tabId = invoke("createTab", "https://example.org/").tabId;
    const context = { workspaceId: "ws", sessionId: "ses", tabId, local: true };
    const bounds = { x: 0, y: 0, width: 800, height: 500 };
    const url = pathToFileURL(file).href;
    invoke("show", bounds, { ...context, local: false });
    await expect(invoke("openLocalPreview", url, context)).rejects.toThrow();
    invoke("show", bounds, context);
    await expect(handlers.get("jugglework:browser:openLocalPreview")({ sender, senderFrame: {} }, url, context)).rejects.toThrow();
    await expect(invoke("navigate", url)).rejects.toThrow();
    expect(() => invoke("createTab", url)).toThrow();
    expect(children[0]?.url).toBe("https://example.org/");
    await invoke("openLocalPreview", url, context);
    expect(children[0]?.url).toStartWith("jugglework-preview://local/");
    expect(invoke("state").tabs[0].url).toBe(url);
    expect(await (await readPreview!(new Request("jugglework-preview://local/style.css"))).text()).toContain("green");
    invoke("hide");
    expect((await readPreview!(new Request("jugglework-preview://local/style.css"))).status).toBe(403);
    invoke("show", bounds, { ...context, sessionId: "other" });
    expect(children[0]?.url).toBe("https://example.org/");
    await invoke("navigate", "https://example.net/");
    expect(children[0]?.url).toBe("https://example.net/");
    expect(readPreview).toBeUndefined();
    const launcherId = `launcher:${crypto.randomUUID()}`;
    const launcherContext = { ...context, tabId: launcherId };
    await expect(invoke("openLocalPreview", url, { ...launcherContext, local: false }, true)).rejects.toThrow();
    expect(invoke("state").tabs).toHaveLength(1);
    expect(await invoke("openLocalPreview", url, launcherContext, true)).toEqual({ tabId: launcherId });
    expect(children[0]?.url).toBe("https://example.net/");
    expect((await readPreview!(new Request("jugglework-preview://local/style.css"))).status).toBe(403);
    invoke("selectTab", launcherId);
    invoke("show", bounds, launcherContext);
    expect(children[0]?.url).toStartWith("jugglework-preview://local/");
    expect(invoke("state").tabs.find(item => item.id === launcherId)?.url).toBe(url);
    panel.destroy();
  } finally { await rm(root, { recursive: true, force: true }); }
});
