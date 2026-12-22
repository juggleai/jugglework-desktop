import { expect, mock, test } from "bun:test";
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("同一主体刷新连接或修订不重复通知，下一条授权与其他主体仍提醒", async () => {
  let scope = "alice",
    request = "one",
    revision = 1;
  const notify = mock(() => {});
  mock.module("../src/react-app/domains/workflows/client", () => ({
    useWorkflowConnection: () => ({
      client: {
        scope,
        call: async () => [{ flow: "flow", id: "run", state: "waiting_permission", request, revision }],
      },
    }),
  }));
  mock.module("../src/react-app/shell/desktop-notifications", () => ({ notifyDesktopEvent: notify }));
  const { WorkflowProvider } = await import("../src/react-app/domains/workflows/provider");
  let tree!: TestRenderer.ReactTestRenderer;
  const render = () =>
    act(async () => {
      const view = (
        <WorkflowProvider>
          <span />
        </WorkflowProvider>
      );
      if (tree) tree.update(view);
      else tree = TestRenderer.create(view);
    });
  try {
    await render();
    revision++;
    await render();
    expect(notify).toHaveBeenCalledTimes(1);
    request = "two";
    await render();
    expect(notify).toHaveBeenCalledTimes(2);
    scope = "bob";
    await render();
    expect(notify).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => tree?.unmount());
    mock.restore();
  }
});
