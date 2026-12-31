/** @jsxImportSource react */
import { expect, test } from "bun:test";
import TestRenderer, { act } from "react-test-renderer";
import { WindowsComputerUseConfig } from "../src/react-app/domains/settings/windows-computer-use-config";
import { isJuggleWorkExtensionEnabled } from "../src/react-app/domains/settings/extension-state";
import { JUGGLEWORK_EXTENSION_CATALOG } from "../src/app/constants";

type Request = { action: string; app?: string };
const policy = { available: true, persistence: true, grants: [
  { app: "Notepad", capability: "format" },
  { app: "Paint", capability: "zoom" },
] };

async function withPolicy(reply: (request: Request) => unknown,
  check: (view: TestRenderer.ReactTestRenderer, requests: Request[]) => Promise<void>, desktopStatus?: object) {
  const originals = ["window", "IS_REACT_ACT_ENVIRONMENT"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const requests: Request[] = [];
  const desktop = {
    meta: { platform: "windows" },
    async invokeDesktop(name: string, request: Request) {
      if (name !== "windowsComputerUse") throw new Error(name);
      if (request.action === "status") return { paired: false, disabled: true };
      if (request.action === "desktop-status") return desktopStatus;
      requests.push(request);
      return reply(request);
    },
  };
  let view!: TestRenderer.ReactTestRenderer;
  try {
    Object.defineProperty(globalThis, "window", { configurable: true, value: { __JUGGLEWORK_ELECTRON__: desktop } });
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    await act(async () => { view = TestRenderer.create(<WindowsComputerUseConfig connected={false} connecting={false} />); });
    await check(view, requests);
  } finally {
    await act(async () => view?.unmount());
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test("无工作区时仅可信点击可切换桌面插件，目录同步响应状态", async () => {
  const entry = JUGGLEWORK_EXTENSION_CATALOG.find(e => e.id === "computer-use")!;
  await withPolicy(request => {
    if (request.action === "desktop-toggle") return { ...request, blocked: false, available: true };
    throw new Error("LOCAL_WORKSPACE_REQUIRED");
  }, async (view, requests) => {
    const button = () => view.root.findByType("button");
    const toggles = () => requests.filter(r => r.action === "desktop-toggle");
    expect(JSON.stringify(view.toJSON())).not.toMatch(/MCP|配对|项目|工作区/);
    await act(async () => button().props.onClick({ isTrusted: false }));
    expect(toggles()).toHaveLength(0);
    for (const enabled of [true, false]) {
      expect(button().props["data-cua-action"]).toBe(JSON.stringify(["desktop-toggle", enabled]));
      await act(async () => button().props.onClick({ isTrusted: true }));
      expect(toggles().at(-1)).toEqual({ action: "desktop-toggle", enabled });
      expect(isJuggleWorkExtensionEnabled(entry)).toBe(enabled);
    }
  }, { enabled: false, available: false, blocked: false });
});

test("策略阻止时禁止切换", async () => {
  await withPolicy(() => ({available: false}), async (view, requests) => {
    const button = view.root.findByType("button");
    expect(button.props.disabled).toBe(true);
    await act(async () => button.props.onClick({ isTrusted: true }));
    expect(requests.some(r => r.action === "desktop-toggle")).toBe(false);
  }, { enabled: false, available: false, blocked: true });
});

test('未选择工作区时不误报加密存储损坏', async () => {
  await withPolicy(()=>{throw new Error('LOCAL_WORKSPACE_REQUIRED');},async view=>{
    const text=JSON.stringify(view.toJSON());
    expect(text).not.toMatch(/项目文件夹|MCP|配对/);
    expect(text).not.toContain('检查账户和本机加密存储');
  });
});
test("本机授权只在明确可用时显示，旧接口不影响诊断卡片", async () => {
  for (const response of [{ ...policy, available: false }, { paired: false }, { ...policy, grants: [{}] }]) {
    await withPolicy(() => response, async (view, requests) => {
      expect(requests).toEqual([{ action: "chat-policy" }]);
      expect(JSON.stringify(view.toJSON())).toContain("Computer Use · Windows");
      expect(view.root.findAllByProps({ "aria-label": "本机授权" })).toHaveLength(0);
    });
  }
});

test("显示授权范围和急停，按应用撤销并依据返回列表更新，全部撤销省略 app", async () => {
  await withPolicy(request => request.action === "chat-policy" ? policy : {
    ...policy, grants: policy.grants.filter(g => request.app && g.app !== request.app),
  }, async (view, requests) => {
    const text = () => JSON.stringify(view.toJSON());
    for (const label of ["始终允许", "不包含截图", "接管", "Ctrl+Alt+F12", "format", "zoom"]) expect(text()).toContain(label);
    const buttons = () => view.root.findByType("section").findAllByType("button");
    await act(async () => buttons().find(b => b.props["aria-label"] === "撤销 Notepad 的授权")!.props.onClick());
    expect(text()).not.toContain("Notepad");
    expect(text()).toContain("Paint");
    await act(async () => buttons().find(b => b.children.includes("撤销全部本机授权"))!.props.onClick());
    expect(requests).toStrictEqual([{ action: "chat-policy" }, { action: "chat-revoke", app: "Notepad" }, { action: "chat-revoke" }]);
    expect(text()).toContain("暂无本机授权");
    expect(buttons()).toHaveLength(0);
  });
});

test("无法持久保存时提示用户，撤销失败不清空列表", async () => {
  await withPolicy(request => {
    if (request.action === "chat-revoke") throw new Error("failed");
    return { ...policy, persistence: false };
  }, async view => {
    expect(JSON.stringify(view.toJSON())).toContain("无法在本机持久保存");
    await act(async () => view.root.findByType("section").findAllByType("button")[0]!.props.onClick());
    expect(JSON.stringify(view.toJSON())).toContain("无法确认撤销结果");
    expect(JSON.stringify(view.toJSON())).toContain("Notepad");
  });
});
