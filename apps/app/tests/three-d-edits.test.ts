import { expect, test } from "bun:test";
import { initialHistory, original, updateHistory } from "../src/react-app/domains/three-d/edits";

test("整个拖动只占一次撤销，撤销后新编辑清空重做", () => {
  const a = updateHistory(initialHistory, { ...original, ry: 5 });
  const b = updateHistory(a, { ...a.value, ry: 75 }, true);
  const c = updateHistory(b, "undo");
  expect(c.value).toBe(original);
  expect(updateHistory(c, "redo").value.ry).toBe(75);
  const changed = updateHistory(c, { ...c.value, grid: true });
  expect(updateHistory(changed, "redo")).toBe(changed);
  expect(initialHistory.past).toHaveLength(0);
});

test("还原材质也可撤销，编辑历史最多 30 步", () => {
  let history = initialHistory;
  for (let rx = 1; rx < 50; rx++) history = updateHistory(history, { ...original, rx });
  history = updateHistory(history, { ...history.value, surfaces: { 1: { roughness: 0.4 } } });
  expect(history.past).toHaveLength(30);
  expect(updateHistory(updateHistory(history, original), "undo").value.surfaces[1].roughness).toBe(0.4);
  expect(original.surfaces).toEqual({});
});
