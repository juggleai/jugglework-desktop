/** @jsxImportSource react */
import { expect, mock, test } from "bun:test";
import TestRenderer, { act } from "react-test-renderer";
import type { CodeReviewWorkbenchRequest } from "../src/app/lib/desktop";

const endpoint = { workspaceId: "local", isRemote: false };
const dispatch = mock(async (input: unknown) => ({ result: input }));
mock.module("../src/react-app/domains/reviews/use-review-workspace-endpoint", () => ({
  useReviewWorkspaceEndpoint: () => ({ endpoint, loading: false, error: null }),
}));
mock.module("../src/react-app/domains/reviews/review-workbench-dispatch", () => ({
  createReviewWorkbenchDispatch: () => dispatch,
  ReviewWorkbenchError: class extends Error {},
  ReviewWorkbenchRevokedError: class extends Error {},
}));
const { DownloadedReviewWorkbench } = await import("../src/react-app/domains/reviews/downloaded-review-workbench");
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("subscribes before mount, fences requests, updates bounds and closes when hidden", async () => {
  let listener: ((request: CodeReviewWorkbenchRequest) => void) | undefined;
  let mountId = "";
  const opened = Promise.withResolvers<void>();
  const document = Object.assign(new EventTarget(), { hidden: false, body: {}, querySelectorAll: () => [] });
  const box = { left: 52, right: 500, top: 44, bottom: 300 };
  const bridge = {
    invokeDesktop: mock(async (command: string, workspaceId?: string) => {
      if (command === "workspaceSetSelected" && workspaceId === "local") { selectedId = workspaceId; return; }
      if (command !== "workspaceBootstrap") throw new Error(`Unexpected command: ${command}`);
      return { selectedId, workspaces: [{ id: "local", workspaceType: "local" }] };
    }),
    codeReviewWorkbenchOnRequest: (callback: typeof listener) => { listener = callback; return () => { listener = undefined; }; },
    codeReviewWorkbenchMount: mock(async (scope: { mountId: string }) => {
      mountId = scope.mountId;
      expect(listener).toBeFunction();
      listener?.({ mountId: "old-mount", requestId: "stale", input: "stale" });
      listener?.({ mountId, requestId: "during-mount", input: "connection" });
      await opened.promise;
    }),
    codeReviewWorkbenchBounds: mock(async () => {}),
    codeReviewWorkbenchClose: mock(async () => {}),
    codeReviewWorkbenchReply: mock(async () => {}),
  };
  let selectedId = "previous-workspace";
  class Observer { observe() {} disconnect() {} }
  const window = Object.assign(new EventTarget(), {
    localStorage: { getItem: () => null }, __JUGGLEWORK_ELECTRON__: bridge, innerWidth: 1000, innerHeight: 800,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout,
    setTimeout, clearTimeout,
  });
  const globals = { window, document, ResizeObserver: Observer, MutationObserver: Observer };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, value });
  let tree: TestRenderer.ReactTestRenderer | undefined;
  try {
    await act(async () => { tree = TestRenderer.create(<DownloadedReviewWorkbench workspaceId="local" reviewId="r1"
      onOpenConnection={() => {}} onOpenReviewSession={() => {}} />,
    { createNodeMock: () => ({ isConnected: true, getBoundingClientRect: () => box }) }); });
    await act(async () => { await Bun.sleep(5); });
    expect(bridge.codeReviewWorkbenchMount).toHaveBeenCalledWith({ mountId, workspaceId: "local", reviewId: "r1", bounds: { x: 52, y: 44, width: 448, height: 256 } });
    expect(mountId).toMatch(/^[a-f0-9-]{36}$/);
    expect(bridge.invokeDesktop).toHaveBeenCalledWith("workspaceSetSelected", "local");
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(bridge.codeReviewWorkbenchReply).toHaveBeenCalledWith({ mountId, requestId: "during-mount", result: "connection" });
    box.right = 600;
    await act(async () => { opened.resolve(); await Bun.sleep(5); });
    expect(bridge.codeReviewWorkbenchBounds).toHaveBeenCalledWith(mountId, { x: 52, y: 44, width: 548, height: 256 });
    const oldListener = listener!;
    await act(async () => { document.hidden = true; document.dispatchEvent(new Event("visibilitychange")); });
    expect(bridge.codeReviewWorkbenchClose).toHaveBeenCalledWith(mountId);
    expect(listener).toBeUndefined();
    oldListener({ mountId, requestId: "late", input: "late" });
    expect(dispatch).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => { tree?.unmount(); });
    for (const name of Object.keys(globals)) {
      if (previous[name]) Object.defineProperty(globalThis, name, previous[name]!);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
