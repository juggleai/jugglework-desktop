/** @jsxImportSource react */
import { afterEach, expect, mock, test } from "bun:test";
import TestRenderer, { act } from "react-test-renderer";
import { SessionSurfaceVisibilityProvider } from "../src/react-app/domains/session/session-surface-visibility";

mock.module("../src/react-app/domains/cloud/desktop-config-provider", () => ({ useDesktopRestriction: () => false }));
const { WindowsComputerUse } = await import("../src/react-app/domains/session/chat/windows-computer-use");
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const original = Object.getOwnPropertyDescriptor(globalThis, "window");
let view: TestRenderer.ReactTestRenderer;
afterEach(async () => {
  await act(async () => view?.unmount());
  if (original) Object.defineProperty(globalThis, "window", original);
  else Reflect.deleteProperty(globalThis, "window");
});

const scope = { workspaceId: "local", sessionId: "chat" };
const running = { available: true, requestId: "r", phase: "running" };
const event = (isTrusted = true, value = "") => ({
  isTrusted, nativeEvent: { isTrusted }, currentTarget: { isConnected: true, checked: true, value },
});
const button = (label: string) => view.root.findAllByType("button").find(b => b.children[0] === label)!;
const click = (label: string, trusted = true) => act(async () => { button(label).props.onClick(event(trusted)); });
const change = (type: string | undefined, value = "") => act(async () => {
  view.root.findAllByType("input").find(i => i.props.type === type)!.props.onChange(event(true, value));
});

async function mount(replies: Record<string, unknown>, platform = "windows", enabled = true) {
  const requests: { action: string }[] = [];
  const host = Object.assign(new EventTarget(), {
    localStorage: { getItem: () => null },
    __JUGGLEWORK_ELECTRON__: { meta: { platform }, invokeDesktop: async (name: string, request: { action: string }) => {
      if (name !== "windowsComputerUse") throw Error(name);
      requests.push(request);
      return replies[request.action] ?? { available: true };
    } },
  });
  Object.defineProperty(globalThis, "window", { value: host, configurable: true });
  const tree = (sessionId = "chat", visible = true) => <SessionSurfaceVisibilityProvider surfaceVisible={visible}>
    <WindowsComputerUse workspaceId="local" sessionId={sessionId} />
  </SessionSurfaceVisibilityProvider>;
  await act(async () => { view = TestRenderer.create(tree()); });
  return { requests, update: (id: string, visible = true) => act(async () => view.update(tree(id, visible))),
    disable: () => act(async () => { host.dispatchEvent(new CustomEvent("jugglework:computer-use-changed",{detail:false})); }) };
}

test("非 Windows 不探测", async () => {
  expect((await mount({}, "darwin")).requests).toEqual([]);
  expect(view.toJSON()).toBeNull();
});
test("无需手动连接 MCP，桌面授权入口由主进程决定", async () => {
  expect((await mount({}, "windows", false)).requests).toEqual([{...scope,action:'chat-available'}]);
  expect(button('Computer Use')).toBeDefined();
});
test("不可用时隐藏", async () => {
  const { requests } = await mount({ "chat-available": { available: false } });
  expect(requests).toEqual([{ ...scope, action: "chat-available" }]);
  expect(view.toJSON()).toBeNull();
});
test("快捷任务仅填入；拒绝伪造发起和批准；用户选择可信目标后授权", async () => {
  const { requests } = await mount({
    "chat-open": { ...running, phase: "pending", label: "放大", windows: [
      { id: "bad", title: "画图", trusted: false, canRemember: true },
      { id: "good", title: "画图", trusted: true, canRemember: true },
    ] }, "chat-approve": running, "chat-pause": { ...running, phase: "paused" },
    "chat-resume": running, "chat-stop": { ...running, phase: "stopped" },
  });
  await click("Computer Use");
  await click("画图放大");
  await click("发起任务", false);
  expect(requests).toHaveLength(1);
  await click("发起任务");
  expect(requests[1]).toEqual({ ...scope, action: "chat-open", text: "画图放大" });
  const radios = view.root.findAllByType("input");
  expect(radios[0]!.props.disabled).toBe(true);
  expect(button("授权并运行").props.disabled).toBe(true);
  await act(async () => { radios[1]!.props.onChange(event()); });
  await change("checkbox");
  await click("授权并运行", false);
  expect(requests).toHaveLength(2);
  await click("授权并运行");
  expect(requests[2]).toEqual({ ...scope, action: "chat-approve", requestId: "r", windowId: "good", remember: true });
  await click("暂停");
  await click("继续");
  await click("停止");
  expect(requests.slice(3)).toEqual(["chat-pause", "chat-resume", "chat-stop"].map(action => ({ ...scope, action, requestId: "r" })));
});
test("主进程直接运行后轮询至结束，不自行批准", async () => {
  const { requests } = await mount({ "chat-open": running, "chat-status": { available: true, phase: "verified" } });
  await click("Computer Use");
  await change(undefined, "计算器 16/2");
  await click("发起任务");
  await act(async () => { await Bun.sleep(700); });
  expect(requests[1]).toEqual({ ...scope, action: "chat-open", text: "计算器 16/2" });
  expect(requests[2]).toEqual({ ...scope, action: "chat-status", requestId: "r" });
  expect(JSON.stringify(view.toJSON())).toContain("已验证完成");
  await act(async () => { await Bun.sleep(700); });
  expect(requests).toHaveLength(3);
});
test("切换聊天后迟到的 open 只关闭旧请求", async () => {
  const open = Promise.withResolvers<typeof running>();
  const { requests, update } = await mount({ "chat-open": open.promise });
  await click("Computer Use");
  await click("计算器 72/8");
  await click("发起任务");
  await update("next");
  await act(async () => open.resolve(running));
  expect(requests.at(-1)).toEqual({ ...scope, action: "chat-close", requestId: "r" });
  expect(button("Computer Use")).toBeDefined();
});
test("轮询返回授权不可用时显示未知结果，关闭旧许可不重放", async () => {
  const { requests } = await mount({ "chat-open": running, "chat-status": {available:false} });
  await click("Computer Use");
  await click("画图放大");
  await click("发起任务");
  await act(async () => { await Bun.sleep(700); });
  expect(requests.map(r=>r.action)).toEqual(['chat-available','chat-open','chat-status','chat-close']);
  expect(JSON.stringify(view.toJSON())).toContain('连接或授权已失效');
});
test("状态查询失败后释放请求，不重试", async () => {
  const status = Promise.withResolvers<never>();
  const { requests } = await mount({ "chat-open": running, "chat-status": status.promise });
  await click("Computer Use");
  await click("画图放大");
  await click("发起任务");
  await act(async () => { await Bun.sleep(700); });
  expect(requests.at(-1)?.action).toBe("chat-status");
  await act(async () => status.reject(new Error("offline")));
  await act(async () => { await Bun.sleep(700); });
  expect(requests.map(r => r.action)).toEqual(["chat-available", "chat-open", "chat-status", "chat-close"]);
  expect(JSON.stringify(view.toJSON())).toContain("结果未知");
});
test("停止抢占未完成的查询，迟到结果不能恢复运行", async () => {
  const status = Promise.withResolvers<typeof running>();
  const { requests } = await mount({ "chat-open": running, "chat-status": status.promise, "chat-stop": { ...running, phase: "stopped" } });
  await click("Computer Use");
  await click("画图缩小");
  await click("发起任务");
  await act(async () => { await Bun.sleep(700); });
  expect(requests.at(-1)?.action).toBe("chat-status");
  await click("停止");
  await act(async () => status.resolve(running));
  expect(JSON.stringify(view.toJSON())).toContain("已停止");
});
for (const mode of ["停用", "隐藏"]) test(`${mode}关闭当前请求`, async () => {
  const { requests, disable, update } = await mount({ "chat-open": running });
  await click("Computer Use");
  await click("记事本开启加粗和斜体");
  await click("发起任务");
  if (mode === "停用") await disable(); else await update("chat", false);
  expect(requests.at(-1)).toEqual({ ...scope, action: "chat-close", requestId: "r" });
  expect(view.toJSON()).toBeNull();
});
