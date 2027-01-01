import * as React from "react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Workshop, { type WorkshopProps } from "../src/react-app/domains/three-d/workshop";
import { JuggleWorkServerError } from "../src/app/lib/jugglework-server";
import type { ThreeDRequest, ModelMedia } from "../src/react-app/domains/three-d/media";
import { t } from "../src/react-app/domains/three-d/messages";

const prior = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
let view: ReactTestRenderer;
let cache: QueryClient;
beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  cache = new QueryClient();
});
afterEach(async () => {
  await act(async () => view?.unmount());
  cache.clear();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", prior);
});
const model = { providerID: "fixture", modelID: "hy-3d-3.6-flash" };
const button = (title: string) => view.root.findAllByType("button").find(b => b.children.includes(title))!;
const generate = () => button(t("three_d.generate"));
async function wait(check: () => boolean) {
  const end = Date.now() + 2000;
  while (!check() && Date.now() < end) await act(async () => { await Bun.sleep(5); });
  expect(check()).toBe(true);
}
async function render(overrides: Partial<ModelMedia>, activePath?: string) {
  const client: WorkshopProps["client"] = { model3d: {
    models: async mode => ({ ok: true, models: [{ ref: model, mode, estimatedCny: mode === "text-to-3d" ? 3.6 : 3 }] }),
    jobs: async () => ({ items: [] }),
    assets: async () => ({ items: [], truncated: false }),
    preview: async () => { throw new Error("unexpected preview"); },
    generate: async () => { throw new Error("unexpected submission"); },
    ...overrides,
  } };
  await act(async () => {
    view = create(<QueryClientProvider client={cache}>
      <Workshop client={client} workspaceId="ws" sessionId="ses" workspaceRoot="fixture" tree={null} activePath={activePath} />
    </QueryClientProvider>);
  });
}

test("文图互斥、价格切换、双击仅提交一次，断线不重试", async () => {
  const sent: ThreeDRequest[] = [];
  await render({ generate: async body => {
    sent.push(body);
    throw new Error("transport closed");
  } });
  await wait(() => generate()?.props.disabled === true);
  await act(async () => view.root.findByType("textarea").props.onChange({ target: { value: "  crystal  " } }));
  await wait(() => !generate().props.disabled);
  expect(JSON.stringify(view.toJSON())).toContain("3.60");
  await act(async () => { const click = generate().props.onClick; click(); click(); });
  await wait(() => view.root.findAllByProps({ role: "alert" }).length > 0);
  expect(view.root.findByProps({ role: "alert" }).children).toContain(t("three_d.uncertain"));
  expect(sent).toHaveLength(1);
  expect(sent[0]).toEqual({ sessionId: "ses", clientRequestId: expect.any(String), model, mode: "text-to-3d", prompt: "crystal" });
  await act(async () => button(t("providers.custom_3d_i2d")).props.onClick());
  const image = (value: string) => view.root.findByType("input").props.onChange({ target: { value } });
  await act(async () => image("../secret.png"));
  expect(generate().props.disabled).toBe(true);
  await act(async () => image("images/参考图.png"));
  await wait(() => !generate().props.disabled);
  expect(JSON.stringify(view.toJSON())).toContain("3.00");
  await act(async () => generate().props.onClick());
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual({ sessionId: "ses", clientRequestId: expect.any(String), model, mode: "image-to-3d", sourceImagePath: "images/参考图.png" });
  expect(sent[0].clientRequestId).not.toBe(sent[1].clientRequestId);
});

test("提交后自动选中任务并从会话历史打开完成的 GLB", async () => {
  const job = { id: "one", model, mode: "image-to-3d" as const };
  const artifact = { path: "artifacts/one.glb", bytes: 128 };
  let sent = 0;
  const reads: string[] = [];
  await render({
    generate: async () => { sent++; return { ok: true, job: { ...job, status: "queued" } }; },
    jobs: async () => ({ items: sent ? [
      { ...job, status: "completed", artifact, createdAt: 10 },
    ] : [] }),
    preview: async path => { reads.push(path); throw new Error("test read"); },
  }, "pictures/sample.jpg");
  await wait(() => Boolean(generate() && !generate().props.disabled));
  await act(async () => generate().props.onClick());
  await wait(() => view.root.findAllByProps({ role: "alert" }).length === 1);
  expect(reads).toEqual(["artifacts/one.glb"]);
  expect(sent).toBe(1);
});

test("工坊权限拒绝时不显示生成表单、不加载模型", async () => {
  let previews = 0;
  await render({ jobs: async () => { throw new JuggleWorkServerError(403, "media_access_denied", "denied"); },
    preview: async () => { previews++; throw new Error(); },
  }, "model.glb");
  await wait(() => view.root.findAllByProps({ role: "alert" }).length === 1);
  expect(generate()).toBeUndefined();
  expect(previews).toBe(0);
  expect(view.root.findByProps({ role: "alert" }).children).toContain(t("three_d.rejected"));
});
