/** @jsxImportSource react */
import { afterEach, expect, mock, test } from "bun:test";
import TestRenderer, { act } from "react-test-renderer";
import { SessionSurfaceVisibilityProvider } from "../src/react-app/domains/session/session-surface-visibility";

mock.module("../src/react-app/domains/cloud/desktop-config-provider", () => ({ useDesktopRestriction: () => false }));
const { computerUseChatKind, DesktopChatComputerUse, SessionComputerUse } = await import("../src/react-app/domains/session/chat/windows-computer-use");
const local = { id: "w", name: "work", path: "D:/work", preset: "starter", workspaceType: "local" } as const;
const pane = { workspaceId: local.id, sessionId: "a", focused: true, isRemoteWorkspace: false, isSandboxWorkspace: false, kind: computerUseChatKind(local) };
const original = Object.getOwnPropertyDescriptor(globalThis, "window");
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let view: TestRenderer.ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  if (original) Object.defineProperty(globalThis, "window", original);
  else Reflect.deleteProperty(globalThis, "window");
});

function host(available = true) {
  const calls: { action: string; sessionId: string; workspaceId: string }[] = [];
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    __JUGGLEWORK_ELECTRON__: { meta: { platform: "windows" }, invokeDesktop: async (name: string, request: typeof calls[number]) => {
      if (name !== "windowsComputerUse") throw Error(name);
      calls.push(request);
      return request.action === "chat-open" ? { available, phase: "running", requestId: "run" } : { available };
    } },
  } });
  return calls;
}
const render = (element: React.ReactElement) => act(async () => {
  if (view) view.update(element);
  else view = TestRenderer.create(element);
});
const click = (label: string, isTrusted = true) => act(async () => {
  view!.root.findAllByType("button").find(b => b.children[0] === label)!.props.onClick({
    isTrusted, nativeEvent: { isTrusted }, currentTarget: { isConnected: true },
  });
});

test("首页与内部工作区聊天使用独立且挂载期间稳定的桌面作用域，切换时释放原请求", async () => {
  const calls = host();
  await render(<DesktopChatComputerUse />);
  const home = calls[0]!;
  expect(home).toEqual({ action: "chat-available", workspaceId: "@desktop", sessionId: expect.stringMatching(/^local:.+/) });
  const kind = computerUseChatKind({ ...local, hidden: true });
  await render(<SessionComputerUse {...pane} kind={kind} />);
  await render(<SessionComputerUse {...pane} kind={kind} />);
  expect(calls).toHaveLength(2);
  const chat = calls[1]!;
  expect(chat.workspaceId).toBe("@desktop");
  expect(chat.sessionId).toMatch(/^local:.+/);
  expect(chat.sessionId).not.toBe(home.sessionId);
  await click("Computer Use");
  await click("画图放大");
  await click("发起任务", false);
  expect(calls).toHaveLength(2);
  await click("发起任务");
  await render(<SessionComputerUse {...pane} kind={kind} sessionId="b" />);
  expect(calls[2]).toEqual({ ...chat, action: "chat-open", text: "画图放大" });
  expect(calls[3]).toEqual({ ...chat, action: "chat-close", requestId: "run" });
  expect(calls[4]!.sessionId).not.toBe(chat.sessionId);
});

test("项目分屏只探测可见焦点会话，保留真实 ID，由主进程决定是否显示", async () => {
  const calls = host(false);
  const split = (visible: boolean, primary: boolean) => <SessionSurfaceVisibilityProvider surfaceVisible={visible}>
    <SessionComputerUse {...pane} focused={primary} />
    <SessionComputerUse {...pane} sessionId="b" focused={!primary} />
  </SessionSurfaceVisibilityProvider>;
  await render(split(false, true));
  expect(calls).toHaveLength(0);
  await render(split(true, true));
  await render(split(true, false));
  expect(calls).toEqual(["a", "b"].map(sessionId => ({ action: "chat-available", workspaceId: "w", sessionId })));
  expect(view!.toJSON()).toBeNull();
});

test("远程、沙箱、文件助手、自动化及隐藏面板不探测", async () => {
  const calls = host();
  expect(computerUseChatKind({ ...local, workspaceType: "remote", hidden: true })).toBeNull();
  expect(computerUseChatKind({ ...local, sandboxBackend: "docker" })).toBeNull();
  expect(computerUseChatKind({ ...local, fileAssistantManaged: true })).toBeNull();
  expect(computerUseChatKind(local, true)).toBeNull();
  await render(<><SessionComputerUse {...pane} visible={false} /><SessionComputerUse {...pane} isRemoteWorkspace />
    <SessionComputerUse {...pane} kind="desktop" isSandboxWorkspace /></>);
  expect(calls).toEqual([]);
});
