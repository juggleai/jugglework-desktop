import { expect, test } from "bun:test";
import { usePanelTabStore, type BrowserPanelTab } from "../src/react-app/domains/session/panel/panel-tab-store";

function browserTab(id: string): BrowserPanelTab {
  return { id, type: "browser", label: "Example", url: "https://example.com/", favicon: null, status: "ready", canGoBack: false, canGoForward: false };
}

test("each launcher turns into one tool tab in place, preserving other tabs and focus", () => {
  const id = "tools-test";
  const store = usePanelTabStore.getState();
  const snapshot = () => usePanelTabStore.getState().sessions[id];
  try {
    store.openTab(id, { id: "first", type: "launcher", label: "New tab" });
    store.openTab(id, { id: "second", type: "launcher", label: "New tab" });
    store.openTab(id, { id: "third", type: "launcher", label: "New tab" });
    const first = browserTab("first");
    store.syncBrowserTabs(id, [first], first.id);
    expect(snapshot().tabs.map(tab => tab.type)).toEqual(["launcher", "launcher", "launcher"]);
    store.replaceLauncher(id, "first", first);
    store.replaceLauncher(id, "second", { id: "second", type: "files", label: "Files" });
    store.replaceLauncher(id, "third", { id: "third", type: "extensions", label: "Extensions" });
    store.syncBrowserTabs(id, [first], first.id);
    expect(snapshot().tabs.map(tab => [tab.id, tab.type])).toEqual([["first", "browser"], ["second", "files"], ["third", "extensions"]]);
    expect(snapshot().activeTabId).toBe("third");
    store.closeTab(id, "third");
    store.replaceLauncher(id, "third", browserTab("third"));
    expect(snapshot().activeTabId).toBe("second");
    expect(snapshot().tabs.map(tab => tab.id)).toEqual(["first", "second"]);
  } finally {
    store.clearSession(id);
  }
});
