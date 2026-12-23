import { expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";

class TestView {
  url = "";
  webContents = Object.assign(new EventEmitter(), {
    loadURL: (url: string) => { this.url = url; this.webContents.emit("did-start-navigation", {}, url, false, true); },
    getURL: () => this.url, getTitle: () => "", isDestroyed: () => false,
    isLoading: () => false, canGoBack: () => false, canGoForward: () => false,
    setWindowOpenHandler() {}, close: () => this.webContents.emit("destroyed"),
  });
}
mock.module("electron", () => ({ app: new EventEmitter(), WebContentsView: TestView, clipboard: {}, session: {}, shell: {} }));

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
