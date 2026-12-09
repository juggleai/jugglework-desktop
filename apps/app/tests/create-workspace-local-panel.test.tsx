/** @jsxImportSource react */
import type { ReactNode } from "react";
import { describe, expect, mock, test } from "bun:test";
import TestRenderer, { act } from "react-test-renderer";

// 对话框外壳依赖真实 DOM；这里只验证本地目录面板的交互。
mock.module("../src/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? <div role="dialog">{children}</div> : null,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  DialogClose: ({ children, disabled }: { children: ReactNode; disabled?: boolean }) => <button type="button" disabled={disabled}>{children}</button>,
}));

const { setLocale } = await import("../src/i18n");
const { CreateWorkspaceModal } = await import("../src/react-app/domains/workspace/create-workspace-modal");
const { folderDisplayName } = await import("../src/react-app/domains/workspace/create-workspace-local-panel");

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame ??= ((callback: FrameRequestCallback) => setTimeout(() => callback(0), 0) as unknown as number);
globalThis.cancelAnimationFrame ??= ((id: number) => clearTimeout(id));

function textOf(node: TestRenderer.ReactTestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

describe("local workspace folder picker", () => {
  test("derives the folder name from POSIX and Windows paths", () => {
    expect(folderDisplayName("/Users/me/Projects/demo")).toBe("demo");
    expect(folderDisplayName("/Users/me/Projects/demo/")).toBe("demo");
    expect(folderDisplayName("C:\\Work\\Reports")).toBe("Reports");
    expect(folderDisplayName("/")).toBe("/");
  });

  test("only asks for one folder and submits it without project metadata", async () => {
    setLocale("zh");
    const confirmed: unknown[][] = [];
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <CreateWorkspaceModal
          open
          initialScreen="local"
          onClose={() => {}}
          onConfirm={(...args) => { confirmed.push(args); }}
          onPickFolder={async () => "/Users/me/Projects/demo"}
        />,
        { createNodeMock: () => ({ focus() {} }) },
      );
    });

    const root = renderer.root;
    expect(root.findAll((node) => node.type === "input")).toHaveLength(0);
    const picker = root.find((node) => node.props["data-testid"] === "create-workspace-pick-folder" && node.type === "button");
    expect(textOf(picker)).toContain("选择文件夹");
    const submit = () => root.findAll((node) => node.type === "button" && textOf(node) === "创建工作区")[0];
    expect(submit().props.disabled).toBe(true);

    await act(async () => {
      picker.props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    const picked = root.find((node) => node.props["data-testid"] === "create-workspace-pick-folder" && node.type === "button");
    expect(textOf(picked)).toContain("demo");
    expect(textOf(picked)).toContain("/Users/me/Projects/demo");
    expect(submit().props.disabled).toBe(false);

    await act(async () => { submit().props.onClick(); });
    expect(confirmed).toEqual([["starter", "/Users/me/Projects/demo"]]);
    renderer.unmount();
  });
});
