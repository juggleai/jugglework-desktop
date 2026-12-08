/** @jsxImportSource react */
// The sharer's toolbar is a window of its own; the participant's is the same component with two options.
// The defaults must keep the sharer's toolbar exactly as it was.
import * as React from "react";
import { expect, test } from "bun:test";
import TestRenderer, { act } from "react-test-renderer";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const render = (element: React.ReactElement) => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(element); });
  return renderer;
};
import { AnnotationToolbar } from "../src/react-app/domains/annotation/annotation-toolbar";
import type { AnnotationState } from "../src/react-app/domains/annotation/annotation-model";

const state: AnnotationState = { mode: "draw", tool: { tool: "pen", color: "#ef4444", size: 4 }, history: { canUndo: true, canClear: true } };
const labels = (element: React.ReactElement) => {
  const renderer = render(element);
  const found = renderer.root.findAll(n => n.type === "button").map(b => b.props["aria-label"]);
  act(() => renderer.unmount());
  return found;
};

test("by default the toolbar can be dragged and can clear everything", () => {
  const all = labels(<AnnotationToolbar state={state} send={() => {}} />);
  expect(all).toContain("拖动工具栏");
  expect(all).toContain("清除");
  expect(all).toContain("鼠标");
  expect(all).toContain("激光");
  expect(all).toContain("关闭标注");
});

test("draggable={false} and showClear={false} drop only the grip and the clear button", () => {
  const some = labels(<AnnotationToolbar state={state} send={() => {}} draggable={false} showClear={false} />);
  expect(some).not.toContain("拖动工具栏");
  expect(some).not.toContain("清除");
  expect(some).toContain("撤销");
  expect(some).toContain("关闭标注");
});

test("no separator is left dangling when the pointer tools are not offered", () => {
  const renderer = render(<AnnotationToolbar state={{ ...state, capabilities: { tools: ["pen", "eraser"] } }} send={() => {}} />);
  const group = renderer.root.findAll(n => n.type === "div" && n.props.role === "radiogroup" && n.props["aria-label"] === "工具")[0];
  expect(group.findAll(n => n.type === "span" && n.props.className === "sep")).toHaveLength(0);
  act(() => renderer.unmount());
});
