import * as React from "react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Studio from "../src/react-app/domains/three-d/studio";
import { stageChatImage } from "../src/react-app/domains/three-d/chat-image";
import { ThreeDPreview } from "../src/react-app/domains/three-d/preview";
import { loadModelCache, updateModelCache } from "../src/react-app/domains/three-d/model-cache";
import { createSampleGlb } from "../src/react-app/domains/three-d/sample";
import type { ModelMedia, ThreeDJob, ThreeDRequest } from "../src/react-app/domains/three-d/media";
import { t } from "../src/react-app/domains/three-d/messages";

const globals = ["indexedDB", "localStorage", "IS_REACT_ACT_ENVIRONMENT"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
const model = { providerID: "fixture", modelID: "model-flash" };
const other = { providerID: "fixture", modelID: "model-pro" };
const old = { path: "artifacts/old.glb", bytes: 100 };
const result = { path: "artifacts/result.glb", bytes: 200 };
const job = (status: ThreeDJob["status"]) => ({ id: "new", model, mode: "image-to-3d" as const, status, createdAt: 2,
  artifact: status === "completed" ? result : undefined });
const scope = JSON.stringify(["ws", "project"]);
const blob = (content: string, type = "image/png") => new Blob([content], { type });
const send = (file: Blob) => stageChatImage("ws", "session", "project", file);
let view: ReactTestRenderer | undefined;
let cache: QueryClient;
let media: ModelMedia;
let sent: ThreeDRequest[];
let reads: string[];
let writes: number;
beforeEach(() => {
  sent = []; reads = []; writes = 0;
  Object.defineProperties(globalThis, {
    indexedDB: { configurable: true, value: new IDBFactory() },
    localStorage: { configurable: true, value: { getItem: () => null, setItem: () => { writes++; } } },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  });
  cache = new QueryClient();
  media = {
    models: async mode => ({ ok: true, models: [{ ref: model, estimatedCny: 3, mode }, { ref: other, estimatedCny: 5.5, mode }] }),
    jobs: async () => ({ items: [] }),
    assets: async () => ({ items: [], truncated: false }),
    preview: async path => { reads.push(path); throw Error("no WebGL in renderer"); },
    generate: async body => { sent.push(body); return { ok: true, job: job("queued") }; },
  };
});
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  cache.clear();
  for (const [key, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});
const button = (label: string) => view!.root.findAllByType("button").find(node => node.children.includes(label))!;
const reference = () => view!.root.findAllByType("img").find(node => node.props.alt === t("three_d.chat_image"));
const ready = () => button(t("three_d.generate"))?.props.disabled === false;
const click = async (label: string) => { await act(async () => button(label).props.onClick()); };
const shows = (text: string) => JSON.stringify(view!.toJSON()).includes(text);
async function wait(check: () => boolean) {
  const end = Date.now() + 2000;
  while (!check() && Date.now() < end) await act(async () => { await Bun.sleep(5); });
  expect(check()).toBe(true);
}
async function render(id = "project", activePath = "", startSample = false) {
  const tree = <QueryClientProvider client={cache}><Studio projectScope={JSON.stringify(["ws", id])} sample startSample={startSample}
    full={{ client: { model3d: media }, workspaceId: "ws", sessionId: "session", workspaceRoot: "fixture", tree: null, activePath }} />
  </QueryClientProvider>;
  await act(async () => { if (view) view.update(tree); else view = create(tree); });
}

test("挂载前收到参考图，切模式只预览，确认才编码并按所选模型提交一次", async () => {
  const file = blob("abc".repeat(8192) + "!", "image/webp");
  let encoded = 0;
  const read = file.arrayBuffer.bind(file);
  file.arrayBuffer = () => { encoded++; return read(); };
  send(file);
  media.jobs = async () => ({ items: [{ ...job("completed"), id: "old", artifact: old }] });
  await render("project", "session.glb", true);
  await wait(ready);
  expect(button(t("three_d.workspace")).props["aria-pressed"]).toBe(true);
  expect(button(t("providers.custom_3d_i2d")).props["aria-pressed"]).toBe(true);
  expect(reference()?.props.src).toStartWith("blob:");
  expect(reads).toEqual([]);
  await click(t("providers.custom_3d_t2d"));
  expect(reference()).toBeUndefined();
  await act(async () => view!.root.findByType("textarea").props.onChange({ target: { value: "do not send" } }));
  await click(t("providers.custom_3d_i2d"));
  await wait(ready);
  await act(async () => view!.root.findByType("select").props.onChange({ target: { value: JSON.stringify(other) } }));
  expect(shows("5.50")).toBe(true);
  expect(encoded).toBe(0);
  expect(sent).toEqual([]);
  await act(async () => { const confirm = button(t("three_d.generate")).props.onClick; confirm(); confirm(); });
  await wait(() => sent.length === 1);
  expect(encoded).toBe(1);
  expect(sent).toEqual([{ mode: "image-to-3d", sessionId: "session", clientRequestId: expect.any(String), model: other,
    sourceImage: { mime: "image/webp", base64: "YWJj".repeat(8192) + "IQ==" } }]);
  expect(writes).toBe(0);
  expect(await loadModelCache(scope)).toEqual({});
});

test("已挂载项目按工作区、会话和项目隔离，换图、移除和卸载释放预览", async () => {
  const revoked: string[] = [];
  const revoke = URL.revokeObjectURL;
  URL.revokeObjectURL = url => { revoked.push(url); revoke.call(URL, url); };
  try {
    await render();
    await wait(() => !!view!.root.findAllByType("textarea").length);
    await act(async () => {
      stageChatImage("elsewhere", "session", "project", blob("other workspace"));
      stageChatImage("ws", "elsewhere", "project", blob("other session"));
      stageChatImage("ws", "session", "next", blob("next"));
    });
    expect(reference()).toBeUndefined();
    await act(async () => send(blob("first")));
    await wait(ready);
    const first = reference()!.props.src;
    await act(async () => send(blob("second", "image/jpeg")));
    const second = reference()!.props.src;
    expect(second).not.toBe(first);
    expect(revoked).toContain(first);
    await click(t("three_d.remove_image"));
    expect(revoked).toContain(second);
    expect(reference()).toBeUndefined();
    expect(view!.root.findByProps({ "aria-label": t("three_d.source") }).props.value).toBe("");
    expect(ready()).toBe(false);
    await render("next");
    await wait(ready);
    const next = reference()!.props.src;
    await render();
    await wait(() => !!view!.root.findAllByType("textarea").length);
    expect(revoked).toContain(next);
    expect(reference()).toBeUndefined();
    expect(sent).toEqual([]);
  } finally { URL.revokeObjectURL = revoke; }
});

test("有本地模型时打开图生面板，无提供商时仍可预览和移除，保留原缓存", async () => {
  const local = { name: "ship.glb", format: "GLB" as const, geometryOnly: false, data: createSampleGlb() };
  await updateModelCache(scope, { type: "open", model: local });
  media.models = async () => ({ ok: false, models: [] });
  send(blob("image"));
  await render();
  await wait(() => shows(t("three_d.setup")));
  expect(reference()).toBeDefined();
  expect(button(t("three_d.local_tab"))).toBeDefined();
  expect(ready()).toBe(false);
  await click(t("three_d.remove_image"));
  expect(await loadModelCache(scope)).toEqual({ source: "local", model: local });
  expect(sent).toEqual([]);
});

test("桌面取消和排队后失败都保留已打开的模型与参考图", async () => {
  const declined = { ...job("failed"), error: { code: "3d_not_approved", message: "declined" } };
  media.generate = async body => { sent.push(body); return { ok: true, job: sent.length === 1 ? declined : job("queued") }; };
  media.jobs = async () => ({ items: sent.length === 1 ? [declined] : sent.length ? [job("failed")] : [] });
  await render("project", old.path);
  await wait(() => reads.length === 1);
  await act(async () => send(blob("input")));
  await wait(ready);
  const url = reference()!.props.src;
  for (const message of ["three_d.declined", "three_d.failed"] as const) {
    await click(t("three_d.generate"));
    await wait(() => ready() && view!.root.findAllByProps({ role: "alert" }).some(node => node.children.includes(t(message))));
    expect(view!.root.findByType(ThreeDPreview).props.path).toBe(old.path);
    expect(reference()!.props.src).toBe(url);
  }
  expect(reads).toEqual([old.path]);
  expect(sent).toHaveLength(2);
});

test("换图、切项目或卸载使未完成的读取与旧任务失效", async () => {
  const file = blob("stale");
  let resume!: (buffer: ArrayBuffer) => void;
  file.arrayBuffer = () => new Promise(resolve => { resume = resolve; });
  send(file);
  await render();
  await wait(ready);
  await click(t("three_d.generate"));
  await wait(() => !!resume);
  await act(async () => { send(blob("new")); resume(new ArrayBuffer(1)); });
  await wait(ready);
  expect(sent).toEqual([]);
  let finish!: () => void;
  media.generate = body => new Promise(resolve => {
    sent.push(body);
    finish = () => resolve({ ok: true, job: job("completed") });
  });
  await click(t("three_d.generate"));
  await wait(() => sent.length === 1);
  expect(sent[0]).toMatchObject({ sourceImage: { base64: "bmV3" } });
  await act(async () => send(blob("newer")));
  const newer = reference()!.props.src;
  await act(async () => finish());
  await wait(ready);
  expect(reference()!.props.src).toBe(newer);
  await click(t("three_d.generate"));
  await wait(() => sent.length === 2);
  await render("another");
  await act(async () => finish());
  await wait(() => !!view!.root.findAllByType("textarea").length);
  expect(reference()).toBeUndefined();
  expect(reads).toEqual([]);
  expect(await loadModelCache(scope)).toEqual({});
});

test("新图到达后，旧任务迟到的预览就绪回调不能覆盖原模型", async () => {
  const workspace = { workspaceId: "ws", path: old.path };
  await updateModelCache(scope, { type: "workspace", workspace });
  media.preview = path => { reads.push(path); return new Promise(() => {}); };
  media.generate = async () => ({ ok: true, job: job("completed") });
  send(blob("first"));
  await render("project", old.path);
  await wait(() => ready() && reads.includes(old.path));
  await click(t("three_d.generate"));
  await wait(() => reads.includes(result.path));
  const late = view!.root.findByType(ThreeDPreview).props.onInfo;
  await act(async () => send(blob("second")));
  await act(async () => late({ path: result.path, triangles: 4, materials: 1 }));
  expect(view!.root.findByType(ThreeDPreview).props.path).toBe(old.path);
  expect((await loadModelCache(scope)).workspace).toEqual(workspace);
});

test("自动选中新任务、刷新进度，完成后读取新 GLB，预览就绪才记录路径", async () => {
  let complete = false;
  let queries = 0;
  media.preview = path => { reads.push(path); return new Promise(() => {}); };
  media.jobs = async () => {
    queries++;
    return { items: sent.length ? [job(complete ? "completed" : "running")] : [] };
  };
  send(blob("picture"));
  await render();
  await wait(ready);
  await click(t("three_d.generate"));
  await wait(() => shows(t("three_d.running")));
  expect(queries).toBeGreaterThan(1);
  expect(view!.root.findByProps({ title: "new" }).props["aria-pressed"]).toBe(true);
  expect(reads).toEqual([]);
  complete = true;
  await act(async () => { await cache.invalidateQueries(); });
  await wait(() => reads.includes(result.path));
  expect(view!.root.findAllByType("button").find(node => node.props.title === result.path)?.props["aria-pressed"]).toBe(true);
  expect(await loadModelCache(scope)).toEqual({});
  await act(async () => view!.root.findByType(ThreeDPreview).props.onInfo({ path: result.path, triangles: 4, materials: 1 }));
  expect((await loadModelCache(scope)).workspace).toEqual({ workspaceId: "ws", path: result.path });
  expect(sent).toHaveLength(1);
});
