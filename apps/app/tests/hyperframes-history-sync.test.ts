import { afterAll, expect, mock, test } from "bun:test";

const state = { selectedId: "w", activeId: "w", workspaces: [{ id: "w", workspaceType: "local" }] };
const error = mock((_message: string) => {});
mock.module("@/app/lib/desktop", () => ({ workspaceBootstrap: async () => state }));
mock.module("@/components/ui/sonner", () => ({ toast: { error } }));
const { hasHyperFramesTurn, prepareHyperFramesHistorySync: prepare } = await import("../src/react-app/domains/session/sync/hyperframes-history-sync");

const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
afterAll(() => {
  if (previous) Object.defineProperty(globalThis, "window", previous);
  else Reflect.deleteProperty(globalThis, "window");
  mock.restore();
});

const current = { turnId: "u", projectId: "p", revision: 2 };
function setup(sessionId: string) {
  const events: unknown[] = [];
  const sync = mock(async (_scope: unknown): Promise<{ changed: boolean; current: typeof current | null }> => ({ changed: true, current }));
  const bridge = { hyperframesChatEnabled: true, hyperframesSyncHistory: sync };
  const location = { hash: `#/workspace/w/session/${sessionId}?tab=1` };
  const target = Object.assign(new EventTarget(), { location, __JUGGLEWORK_ELECTRON__: bridge });
  target.addEventListener("hyperframes-history-sync", event => events.push((event as CustomEvent).detail));
  Object.defineProperty(globalThis, "window", { configurable: true, value: target });
  return { events, sync, bridge, location };
}

test("首次撤销前捕获实时工具，清空后仍可切换历史和重做", async () => {
  const { sync, events } = setup("s");
  const messages = [{ parts: [{ type: "dynamic-tool", toolName: "jugglework_hyperframes_render" }] }];
  const capture = () => prepare("w", "s", () => hasHyperFramesTurn(messages));
  const undo = capture();
  messages.length = 0;
  expect(sync).not.toHaveBeenCalled();
  sync.mockResolvedValueOnce({ changed: true, current: null }).mockResolvedValueOnce({ changed: false, current: null });
  await undo?.();
  await capture()?.();
  await capture()?.();
  const scope = { workspaceId: "w", sessionId: "s" };
  expect(sync).toHaveBeenCalledTimes(3);
  expect(sync).toHaveBeenCalledWith(scope);
  expect(events).toEqual([{ ...scope, current: null }, { ...scope, current }]);
});

test("仅启用且活动的本地 HF 会话可同步", async () => {
  const { bridge, sync } = setup("other");
  const capture = () => prepare("w", "other", () => true);
  expect(hasHyperFramesTurn([{ parts: [{ type: "text", text: "[jugglework:hyperframes:v1]" }] }])).toBe(false);
  expect(hasHyperFramesTurn([{ parts: [{ type: "tool", tool: "jugglework_hyperframes_render" }] }])).toBe(true);
  expect(prepare("w", "other", () => false)).toBeUndefined();
  expect(prepare("w", "s", () => true)).toBeUndefined();
  bridge.hyperframesChatEnabled = false;
  expect(capture()).toBeUndefined();
  bridge.hyperframesChatEnabled = true;
  state.activeId = "elsewhere";
  await capture()?.();
  state.activeId = "w";
  state.workspaces[0]!.workspaceType = "remote";
  await capture()?.();
  state.workspaces[0]!.workspaceType = "local";
  expect(sync).not.toHaveBeenCalled();
});

test("失败只提示文件未恢复，后续同步可继续，切走后丢弃迟到结果", async () => {
  const { sync, events, location } = setup("retry");
  sync.mockRejectedValueOnce(new Error("IPC"));
  await prepare("w", "retry", () => true)?.();
  expect(error).toHaveBeenCalledWith(expect.stringContaining("文件未恢复"));
  sync.mockImplementationOnce(async () => {
    location.hash = "#/workspace/w/session/next";
    return { changed: true, current };
  });
  await prepare("w", "retry", () => false)?.();
  expect(sync).toHaveBeenCalledTimes(2);
  expect(events).toEqual([]);
});
