import { expect, test } from "bun:test";
import { connectSteps, workflowTemplates, type Attempt, type RunDetail, type Step } from "@jugglework/types/workflows";
import { runProgress } from "../src/react-app/domains/workflows/run-progress";

const [start, first, second, end] = workflowTemplates[0].definition.nodes;
const android: Step = {
  kind: "readPR",
  id: "android",
  name: "读取 Android",
  rules: { platform: "android", mergedOnly: true },
};
const ios: Step = { kind: "readPR", id: "ios", name: "读取 iOS", rules: { platform: "ios", mergedOnly: true } };
const review: Step = { kind: "review", id: "review", name: "校对", rules: { expiresHours: 24 } };
const run = (nodes: Step[], attempts: Attempt[], other: Partial<RunDetail> = {}) =>
  runProgress({
    snapshot: {
      definition: { name: "测试", nodes: [...nodes].reverse(), edges: connectSteps(nodes) },
      binding: {},
      version: 1,
    },
    state: "running",
    mode: "formal",
    attempts,
    ...other,
  } as RunDetail);
const active = (node: Step, n = 1): Attempt => ({ id: node.id, n, start: n * 100, files: [] });
const done = (node: Step, n = 1): Attempt => ({ ...active(node, n), end: n * 100 + 30, output: { text: node.name } });

test("并行读取独立显示，重试复用成功的分支，不重复计数", () => {
  const nodes = [start, android, ios, second, end];
  const parallel = run(nodes, [done(start), active(android), active(ios)]);
  expect(parallel.steps.map((s) => s.phase)).toEqual(["finished", "running", "running", "later", "later"]);
  const attempts = [done(start), done(android), { ...active(ios), error: "超时", end: 150 }];
  expect(run(nodes, attempts, { state: "needs_retry" }).current?.node.id).toBe(ios.id);
  const retry = run(nodes, [...attempts, active(ios, 2)], { retried: 190 });
  expect(retry.current?.last?.n).toBe(2);
  expect(retry.completed).toBe(2);
  const next = run(nodes, [...attempts, done(ios, 2), active(second, 2)], { retried: 190 });
  expect(next.current?.node.id).toBe(second.id);
  expect(next.completed).toBe(3);
});
test("交付重名时撤回确认，核对保存时只定位交付节点", () => {
  const nodes = [start, first, review, end];
  const conflict = run(
    nodes,
    [done(start), done(first), active(review), { ...active(end), error: "目标重名", end: 130 }],
    { state: "waiting_review" },
  );
  expect(conflict.current?.node.id).toBe(review.id);
  expect(conflict.completed).toBe(2);
  expect(conflict.steps.at(-1)?.phase).toBe("later");
  const verifying = run(
    nodes,
    nodes.map((node) => done(node)),
    { state: "verifying_delivery" },
  );
  expect(verifying.current?.phase).toBe("waiting");
  expect(verifying.completed).toBe(3);
});
test("单步测试不带入其他节点，清理后和停止后保留已完成数量", () => {
  const nodes = [start, first, second, end];
  const single = run(nodes, [active(second)], { mode: "step", nodeId: second.id });
  expect(single.steps.map((s) => s.node.id)).toEqual([second.id]);
  const partial = run(nodes, [{ ...done(start), output: undefined }, active(first)], {
    state: "stopped",
    cleanup: "reclaimed",
  });
  expect(partial.steps.map((s) => s.phase)).toEqual(["finished", "stopped", "skipped", "skipped"]);
  expect(run(nodes, [], { state: "skipped" }).completed).toBe(0);
});
test("应用中断后的旧尝试不会显示为本次重试正在执行", () => {
  const nodes = [start, first, second, end];
  const attempts = [done(start), active(first)];
  expect(run(nodes, attempts, { state: "needs_retry" }).current?.phase).toBe("failed");
  expect(run(nodes, attempts, { retried: 160 }).current).toBeUndefined();
  expect(run(nodes, [...attempts, active(first, 2)], { retried: 160 }).current?.last?.n).toBe(2);
});
