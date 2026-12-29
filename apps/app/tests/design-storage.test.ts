import { afterEach, beforeEach, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { loadDesign, saveDesign } from "../src/react-app/domains/design/storage";

const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
beforeEach(() => {
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
});
afterEach(() => {
  if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
  else Reflect.deleteProperty(globalThis, "indexedDB");
});

test("creates and updates independent snapshots per scope", async () => {
  expect(await loadDesign("a")).toBeNull();
  const project = { layers: [1] };
  expect(await saveDesign("a", 0, project)).toBe(1);
  project.layers.push(2);
  expect(await loadDesign("a")).toEqual({ revision: 1, project: { layers: [1] } });
  expect(await saveDesign("b", 0, null)).toBe(1);
  expect(await saveDesign("a", 1, project)).toBe(2);
  expect(await loadDesign("a")).toEqual({ revision: 2, project });
  expect(await loadDesign("b")).toEqual({ revision: 1, project: null });
});

test("rejects missing, duplicate and stale writes without overwriting", async () => {
  await expect(saveDesign("a", 1, "missing")).rejects.toThrow("版本冲突");
  await saveDesign("a", 0, "first");
  await expect(saveDesign("a", 0, "duplicate")).rejects.toThrow("版本冲突");
  await saveDesign("a", 1, "latest");
  await expect(saveDesign("a", 1, "stale")).rejects.toThrow("版本冲突");
  expect(await loadDesign("a")).toEqual({ revision: 2, project: "latest" });
});

test("only one concurrent writer wins each revision, including creation", async () => {
  for (const revision of [0, 1]) {
    const results = await Promise.allSettled(["left", "right"].map(value => saveDesign("a", revision, value)));
    const winner = results.findIndex(result => result.status === "fulfilled");
    expect(results[winner]).toEqual({ status: "fulfilled", value: revision + 1 });
    expect(results[1 - winner]?.status).toBe("rejected");
    expect(await loadDesign("a")).toEqual({ revision: revision + 1, project: winner === 0 ? "left" : "right" });
  }
});

test("a failed clone preserves the saved revision and allows retry", async () => {
  await saveDesign("a", 0, "original");
  await expect(saveDesign("a", 1, () => {})).rejects.toThrow("无法保存");
  expect(await loadDesign("a")).toEqual({ revision: 1, project: "original" });
  expect(await saveDesign("a", 1, "retry")).toBe(2);
});

test("unavailable storage reports a failure rather than a missing project", async () => {
  Reflect.deleteProperty(globalThis, "indexedDB");
  await expect(loadDesign("a")).rejects.toThrow("无法读取设计");
  await expect(saveDesign("a", 0, null)).rejects.toThrow("无法保存设计");
});
