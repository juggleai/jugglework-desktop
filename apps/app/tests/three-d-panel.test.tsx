import * as React from "react";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionSurfaceVisibilityProvider } from "../src/react-app/domains/session/session-surface-visibility";
import { t } from "../src/react-app/domains/three-d/messages";

// Replace only the portal and trigger: no document or layout engine in Bun.
function Popover({ children }: React.PropsWithChildren<{ open: boolean; onOpenChange: (next: boolean) => void }>) {
  return <>{children}</>;
}
mock.module("../src/components/ui/popover", () => ({
  Popover, PopoverTrigger: () => null, PopoverContent: ({ children }: React.PropsWithChildren) => children,
}));
const { ThreeDAssets } = await import("../src/react-app/domains/three-d/assets");
const { ThreeDPreview } = await import("../src/react-app/domains/three-d/preview");

const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
let view: ReactTestRenderer;
let query: QueryClient;
beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  query = new QueryClient();
});
afterEach(async () => {
  await act(async () => view?.unmount());
  query.clear();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
});

async function flushUntil(ready: () => boolean) {
  const end = Date.now() + 2000;
  while (!ready() && Date.now() < end) await act(async () => { await Bun.sleep(5); });
  expect(ready()).toBe(true);
}

test("模型列表仅打开时查询，支持搜索、当前文件标记和选择完整相对路径", async () => {
  const path = "artifacts/车.glb";
  const requests: string[] = [];
  const selected: { path: string; name: string }[] = [];
  const client = { model3d: { assets: async () => {
    requests.push("assets");
    const base = { createdAt: 100, bytes: 900, mode: "text-to-3d" as const };
    return { truncated: false, items: [
      { ...base, modelID: "v1-flash", path }, { ...base, modelID: "v1", path: "artifacts/tree.glb" },
    ] };
  } } };
  await act(async () => {
    view = create(<QueryClientProvider client={query}>
      <ThreeDAssets client={client} workspaceId="ws" activePath={path} onOpen={file => selected.push(file)} />
    </QueryClientProvider>);
  });
  expect(requests).toEqual([]);
  const popover = () => view.root.findByType(Popover);
  await act(async () => popover().props.onOpenChange(true));
  const rows = () => view.root.findAllByType("button").filter(node => node.props.title?.endsWith(".glb"));
  await flushUntil(() => rows().length === 2);
  expect(requests).toEqual(["assets"]);
  await act(async () => view.root.findByType("input").props.onChange({ target: { value: " FLASH " } }));
  expect(rows()).toHaveLength(1);
  expect(rows()[0].props["aria-current"]).toBe("true");
  await act(async () => rows()[0].props.onClick());
  expect(selected).toEqual([{ path, name: "车.glb" }]);
  expect(popover().props.open).toBe(false);
  expect(view.root.findByType("input").props.value).toBe("");
});

test("隐藏会话不加载 GLB，离开时释放缓存；同名文件按工作区隔离，预检失败仍可下载", async () => {
  const calls: string[] = [];
  const client = (ws: string) => ({ model3d: { preview: async (path: string) => {
    calls.push(`${ws}/${path}`);
    return { data: new ArrayBuffer(4), contentType: "model/gltf-binary", filename: null };
  } } });
  const render = (ws: string, visible: boolean) => <QueryClientProvider client={query}>
    <SessionSurfaceVisibilityProvider surfaceVisible={visible}>
      <ThreeDPreview client={client(ws)} workspaceId={ws} path="a.glb" />
    </SessionSurfaceVisibilityProvider>
  </QueryClientProvider>;
  await act(async () => { view = create(render("one", false)); });
  expect(calls).toEqual([]);
  await act(async () => view.update(render("one", true)));
  const failed = () => view.root.findAllByProps({ role: "alert" }).length === 1;
  await flushUntil(failed);
  expect(view.root.findByProps({ role: "alert" }).children).toEqual([t("three_d.unsupported")]);
  const button = (key: "three_d.download" | "three_d.png") => view.root.findAllByType("button").find(node => node.props.title === t(key))!;
  expect(button("three_d.download").props.disabled).toBeFalsy();
  expect(button("three_d.png").props.disabled).toBe(true);
  await act(async () => view.update(render("one", false)));
  expect(view.toJSON()).toBeNull();
  await flushUntil(() => query.getQueryCache().getAll().length === 0);
  await act(async () => view.update(render("two", true)));
  await flushUntil(failed);
  expect(calls).toEqual(["one/a.glb", "two/a.glb"]);
});
