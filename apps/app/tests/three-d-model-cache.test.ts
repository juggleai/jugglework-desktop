import { afterEach, beforeEach, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { draftScope, legacyLocalModel, loadModelCache, loadProjectCover, saveProjectCover, updateModelCache, workspaceGlb } from "../src/react-app/domains/three-d/model-cache";
import { createSampleGlb } from "../src/react-app/domains/three-d/sample";
import { useLocalModel } from "../src/react-app/domains/three-d/use-local-model";
import Workshop, { type WorkshopProps } from "../src/react-app/domains/three-d/workshop";
import { t } from "../src/react-app/domains/three-d/messages";

const a = JSON.stringify(["workspace:1", "one"]);
const b = JSON.stringify(["workspace:2", "one"]);
const c = JSON.stringify(["workspace:1", "two"]);
const model = (name = "飞船.glb") => ({ name, data: createSampleGlb(), format: "OBJ" as const, geometryOnly: true });
const workspace = { workspaceId: "w", path: "artifacts/飞船.GLB" };
const prior = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
const priorAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
let view: ReactTestRenderer | undefined;
let queries: QueryClient | undefined;
beforeEach(() => {
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => {
  await act(async () => view?.unmount());
  queries?.clear();
  queries = view = undefined;
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", priorAct);
  if (prior) Object.defineProperty(globalThis, "indexedDB", prior);
  else Reflect.deleteProperty(globalThis, "indexedDB");
});

test("raw GLB and import metadata survive tab changes, isolated by workspace and project", async () => {
  const original = model();
  await updateModelCache(a, { type: "open", model: original });
  new Uint8Array(original.data).fill(0);
  await updateModelCache(a, { type: "workspace", workspace });
  await updateModelCache(a, { type: "select", source: "sample" });
  const saved = await loadModelCache(a);
  expect(saved).toEqual({ source: "sample", workspace, model: model() });
  expect(new Uint8Array(saved.model!.data)).toEqual(new Uint8Array(createSampleGlb()));
  expect(await loadModelCache(b)).toEqual({});
  expect(await loadModelCache(c)).toEqual({});
  const keys = ["sample:starship", "local:model", JSON.stringify(["w", workspace.path])];
  expect(keys.map(key => draftScope(undefined, key))).toEqual(keys);
  expect(new Set([undefined, a, b, c].flatMap(scope => keys.map(key => draftScope(scope, key)))).size).toBe(12);
});

test("legacy cover fallback is local-only; invalid covers cannot replace models or trigger remote image loads", async () => {
  await updateModelCache(a, { type: "open", model: model() });
  expect(await legacyLocalModel(a)).toEqual(model());
  expect(await loadProjectCover(a)).toBeUndefined();
  await updateModelCache(a, { type: "select", source: "workspace" });
  expect(await legacyLocalModel(a)).toBeUndefined();
  for (const url of ["https://example.invalid/a.png", "file:///test.png", "data:image/svg+xml;base64,AAAA", "data:image/png;base64,!!!!", "data:image/png;base64," + "a".repeat(102400)]) {
    await expect(saveProjectCover(a, url)).rejects.toThrow();
  }
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.open("juggle3d-model-cache");
    req.onsuccess = () => {
      const tx = req.result.transaction("entries", "readwrite");
      tx.objectStore("entries").put("https://example.invalid/a.png", [a, "cover"]);
      tx.oncomplete = () => resolve();
      tx.onabort = reject;
      req.result.close();
    };
    req.onerror = reject;
  });
  expect(await loadProjectCover(a)).toBeUndefined();
  expect((await loadModelCache(a)).model).toEqual(model());
});

test("rapid replace, close and reopen are ordered without dropping independent preferences", async () => {
  const results = await Promise.all([
    updateModelCache(a, { type: "open", model: model() }),
    updateModelCache(b, { type: "open", model: model("other.glb") }),
    updateModelCache(a, { type: "open", model: model("last.glb") }),
    loadModelCache(a),
    updateModelCache(a, { type: "workspace", workspace }),
    updateModelCache(a, { type: "close", source: "workspace" }),
    loadModelCache(a),
  ]);
  expect(results[3].model?.name).toBe("last.glb");
  expect(results[6]).toEqual({ source: "workspace", workspace });
  expect((await loadModelCache(b)).model?.name).toBe("other.glb");
});

test("invalid replacements never overwrite the previous model; unavailable storage rejects", async () => {
  await updateModelCache(a, { type: "open", model: model() });
  for (const bad of [model("../unsafe.glb"), { ...model(), data: new ArrayBuffer(128) }, { ...model(), geometryOnly: false }]) {
    await expect(updateModelCache(a, { type: "open", model: bad })).rejects.toThrow();
  }
  expect(await loadModelCache(a)).toEqual({ model: model(), source: "local" });
  Reflect.deleteProperty(globalThis, "indexedDB");
  await expect(loadModelCache(a)).rejects.toThrow();
});

test("a delayed database open cannot commit after a save timeout", async () => {
  await updateModelCache(a, { type: "open", model: model() });
  const timer = globalThis.setTimeout;
  const factory = indexedDB;
  const delayed = { onsuccess: () => {}, result: { close() {}, transaction() { transactions++; } } };
  let transactions = 0;
  let expire: (() => void) | undefined;
  try {
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: { open: () => delayed } });
    Reflect.set(globalThis, "setTimeout", (callback: () => void) => { expire = callback; return 0; });
    const saving = updateModelCache(a, { type: "open", model: model("late.glb") });
    await Promise.resolve();
    expire!();
    await expect(saving).rejects.toThrow();
  } finally {
    Reflect.set(globalThis, "setTimeout", timer);
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: factory });
  }
  delayed.onsuccess();
  expect(transactions).toBe(0);
  expect((await loadModelCache(a)).model?.name).toBe("飞船.glb");
});

test("restoration rechecks untrusted disk bytes and rejects unsafe paths", async () => {
  const bad = model();
  new DataView(bad.data).setUint32(8, 0, true);
  await updateModelCache(a, { type: "open", model: model() });
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("juggle3d-model-cache");
    request.onsuccess = () => {
      const tx = request.result.transaction("entries", "readwrite");
      tx.objectStore("entries").put(bad, [a, "model"]);
      tx.objectStore("entries").put({ ...workspace, path: "../bad.glb" }, [a, "workspace"]);
      tx.oncomplete = () => resolve();
      tx.onabort = reject;
      request.result.close();
    };
    request.onerror = reject;
  });
  expect(await loadModelCache(a)).toEqual({ invalid: true });
  for (const path of ["/file.glb", "a/../b.glb", "x\\file.glb", "D:/file.glb", "a//b.glb", "https://example.invalid/a.glb", "a/%2e%2e/b.glb", ".x/a.glb", "a.obj"]) {
    expect(workspaceGlb(path)).toBe(false);
  }
});

let state: ReturnType<typeof useLocalModel>;
function Probe({ scope }: { scope?: string }) {
  state = useLocalModel("sample", scope);
  return null;
}

test("a late restore cannot switch back from a manual selection or leak into the next project", async () => {
  await updateModelCache(a, { type: "open", model: model() });
  await act(async () => { view = create(createElement(Probe, { key: a, scope: a })); });
  await act(async () => { state.select("workspace"); await loadModelCache(a); });
  expect(state.source).toBe("workspace");
  expect(state.model?.name).toBe("飞船.glb");
  await act(async () => { view!.update(createElement(Probe, { key: b, scope: b })); });
  await act(async () => { await loadModelCache(b); });
  expect(state.model).toBeUndefined();
  expect(state.source).toBe("sample");
  expect(state.restoring).toBe(false);
  expect((await loadModelCache(a)).source).toBe("workspace");
});

test("unscoped Studio works without IndexedDB, scoped Studio reports cache failure", async () => {
  Reflect.deleteProperty(globalThis, "indexedDB");
  await act(async () => { view = create(createElement(Probe)); });
  await act(async () => { state.select("workspace"); });
  expect(state.restoring).toBe(false);
  expect(state.error).toBe("");
  await act(async () => { view!.update(createElement(Probe, { key: a, scope: a })); });
  expect(state.error).toBe(t("three_d.cache_error"));
});

test("a cached relative GLB alone never authorizes a workspace read", async () => {
  const reads: string[] = [];
  const client: WorkshopProps["client"] = { model3d: {
    models: async () => ({ ok: true, models: [] }),
    jobs: async () => ({ items: [] }),
    assets: async () => ({ items: [], truncated: false }),
    generate: async () => { throw new Error("unexpected submission"); },
    preview: async path => { reads.push(path); throw new Error("test preview"); },
  } };
  queries = new QueryClient();
  const render = (activePath?: string) => createElement(QueryClientProvider, { client: queries! }, createElement(Workshop, {
    key: activePath, projectScope: a, restoredPath: workspace.path, workspaceId: "w", workspaceRoot: "fixture", sessionId: "s", client, tree: null, activePath,
  }));
  await act(async () => { view = create(render()); });
  const alert = () => view!.root.findAllByProps({ role: "alert" })[0];
  for (let i = 0; !alert() && i < 100; i++) await act(async () => { await Bun.sleep(5); });
  expect(alert().children).toContain(t("three_d.cache_error"));
  expect(reads).toEqual([]);
  await act(async () => { view!.update(render(workspace.path)); });
  for (let i = 0; !alert() && i < 100; i++) await act(async () => { await Bun.sleep(5); });
  expect(alert().children).toContain(t("three_d.load_error"));
  expect(reads).toEqual([workspace.path]);
});
