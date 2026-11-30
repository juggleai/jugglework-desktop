/** @jsxImportSource react */
// Renders the real AnnotationCanvas with react-konva replaced by plain
// elements, so pointer handlers can be driven and the drawn ids inspected.
import * as React from "react";
import { afterAll, expect, mock, test } from "bun:test";
import TestRenderer, { act } from "react-test-renderer";

let pointerPosition: { x: number; y: number } | null = null;
let intersectionId: string | null = null;
type StageProps = { onPointerDown?: (e: unknown) => void; onPointerMove?: () => void; onPointerUp?: () => void; children?: React.ReactNode };
const Stage = React.forwardRef<unknown, StageProps>(function Stage(props, ref) {
  React.useImperativeHandle(ref, () => ({
    getPointerPosition: () => pointerPosition,
    getIntersection: () => intersectionId ? { getAttr: () => intersectionId } : null,
  }));
  return <div data-stage>{props.children}</div>;
});
const node = (kind: string) => (props: Record<string, unknown>) => <i data-kind={kind} data-id={props["data-annotation-id"] as string | undefined} />;
mock.module("react-konva", () => ({ Stage, Layer: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  Line: node("line"), Arrow: node("arrow"), Rect: node("rect"), Ellipse: node("ellipse") }));
mock.module("konva", () => ({ default: {} }));

const previousWindow = globalThis.window;
const listeners = new Map<string, Set<(event: unknown) => void>>();
Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: true,
  window: { innerWidth: 1000, innerHeight: 500,
    addEventListener: (type: string, fn: (event: unknown) => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn); },
    removeEventListener: (type: string, fn: (event: unknown) => void) => listeners.get(type)?.delete(fn) },
  requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0) as unknown as number,
  cancelAnimationFrame: (handle: number) => clearTimeout(handle),
});
afterAll(() => { mock.restore(); globalThis.window = previousWindow; });

const { AnnotationCanvas } = await import("../src/react-app/domains/annotation/annotation-canvas");
type Collab = NonNullable<React.ComponentProps<typeof AnnotationCanvas>["collab"]>;
type Bridge = React.ComponentProps<typeof AnnotationCanvas>["bridge"];

const stroke = (id: string) => ({ id, type: "stroke" as const, color: "#ef4444", size: 4, highlight: false, points: [0.1, 0.1, 0.2, 0.2] });
const penState = { mode: "draw" as const, tool: { tool: "pen" as const, color: "#ef4444", size: 4 }, history: { canUndo: false, canClear: false } };

function mount(options: { collab: boolean; tool?: "pen" | "eraser" | "highlighter" | "rectangle" | "ellipse" | "arrow" | "laser" }) {
  const acks: number[] = [];
  const events: string[] = [];
  const ops: unknown[] = [];
  const history: unknown[] = [];
  let sceneListener: Parameters<Collab["onScene"]>[0] | null = null;
  let actionListener: ((action: "undo" | "clear") => void) | null = null;
  const bridge: Bridge = {
    onAction: callback => { actionListener = callback; return () => { actionListener = null; }; },
    history: value => history.push(value),
    escape() {},
  };
  const collab: Collab = {
    onScene: callback => { sceneListener = callback; events.push("listening"); return () => { sceneListener = null; }; },
    ack: revision => acks.push(revision),
    op: value => ops.push(value),
    ready: () => { events.push(sceneListener ? "ready" : "ready-before-listening"); },
  };
  const state = { ...penState, tool: { ...penState.tool, tool: options.tool ?? "pen" } };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<AnnotationCanvas state={state} bridge={bridge} collab={options.collab ? collab : undefined} />); });
  const stage = () => renderer.root.findByProps({ "data-stage": true });
  const handlers = () => {
    // The Stage element's parent carries the handlers.
    const host = renderer.root.findAll(n => typeof n.props.onPointerDown === "function")[0];
    return host.props as StageProps;
  };
  const drawn = () => renderer.root.findAll(n => n.props["data-kind"] && n.props["data-id"]).map(n => n.props["data-id"] as string);
  const drag = (points: Array<[number, number]>) => act(() => {
    pointerPosition = { x: points[0][0], y: points[0][1] };
    handlers().onPointerDown?.({ evt: { button: 0 } });
    for (const [x, y] of points.slice(1)) { pointerPosition = { x, y }; handlers().onPointerMove?.(); }
    handlers().onPointerUp?.();
  });
  const scene = (revision: number, elements: ReturnType<typeof stroke>[]) => act(() => { sceneListener?.({ revision, scene: { elements } }); });
  void stage;
  return { renderer, acks, events, ops, history, drawn, drag, scene, action: (a: "undo" | "clear") => act(() => actionListener?.(a)),
    hasActionListener: () => actionListener !== null };
}

test("the canvas announces it is ready only after its scene listener is registered, and once", () => {
  const c = mount({ collab: true });
  expect(c.events).toEqual(["listening", "ready"]);
  c.scene(1, [stroke("a")]);
  c.drag([[100, 100], [300, 200]]);                    // later renders must not announce again
  expect(c.events).toEqual(["listening", "ready"]);
  c.renderer.unmount();
});

test("a canvas outside collaborative mode never announces readiness", () => {
  const c = mount({ collab: false });
  expect(c.events).toEqual([]);
  c.renderer.unmount();
});

test("collab canvas draws only the received scene and ACKs each new revision after rendering", () => {
  const c = mount({ collab: true });
  c.scene(3, [stroke("a"), stroke("b")]);
  expect(c.drawn()).toEqual(["a", "b"]);
  expect(c.acks).toEqual([3]);
  c.scene(3, [stroke("x")]);                           // repeated revision: ignored, not re-ACKed
  c.scene(2, [stroke("y")]);                           // older revision: ignored
  expect(c.drawn()).toEqual(["a", "b"]);
  expect(c.acks).toEqual([3]);
  c.renderer.unmount();
});

test("an ignored old revision is never ACKed, even after a later render", () => {
  const c = mount({ collab: true });
  c.scene(5, [stroke("a")]);
  c.scene(4, [stroke("old")]);                         // ignored
  c.drag([[100, 100], [300, 200]]);                    // any later render
  expect(c.acks).toEqual([5]);
  c.renderer.unmount();
});

test("a finished stroke is reported, held on screen, and replaced by the next scene", () => {
  const c = mount({ collab: true });
  c.scene(1, []);
  c.drag([[100, 100], [300, 200], [500, 250]]);
  expect(c.ops).toHaveLength(1);
  const op = c.ops[0] as { kind: string; element: { id: string; points: number[] } };
  expect(op.kind).toBe("stroke");
  expect(op.element.points).toEqual([0.1, 0.2, 0.3, 0.4, 0.5, 0.5]);
  expect(c.drawn()).toEqual([op.element.id]);          // still visible while the server decides
  c.scene(2, []);                                      // rejected: the new scene does not contain it
  expect(c.drawn()).toEqual([]);
  c.renderer.unmount();
});

test("the eraser reports hit ids and hides them until the next scene", () => {
  const c = mount({ collab: true, tool: "eraser" });
  c.scene(1, [stroke("mine"), stroke("theirs")]);
  intersectionId = "mine";
  c.drag([[100, 100], [110, 110]]);
  intersectionId = null;
  expect(c.ops).toEqual([{ kind: "erase", ids: ["mine"] }]);
  expect(c.drawn()).toEqual(["theirs"]);
  c.scene(2, [stroke("mine"), stroke("theirs")]);      // e.g. deletion rejected: it comes back
  expect(c.drawn()).toEqual(["mine", "theirs"]);
  c.renderer.unmount();
});

test("collab canvas neither reports local history nor handles toolbar undo/clear", () => {
  const c = mount({ collab: true });
  c.scene(1, [stroke("a")]);
  expect(c.history).toEqual([]);
  expect(c.hasActionListener()).toBe(false);
  c.renderer.unmount();
});

test("without collab, strokes go to local history exactly as before", () => {
  const c = mount({ collab: false });
  c.drag([[100, 100], [300, 200], [500, 250]]);
  expect(c.ops).toEqual([]);
  expect(c.drawn()).toHaveLength(1);
  expect(c.history.at(-1)).toEqual({ canUndo: true, canClear: true });
  c.action("undo");
  expect(c.drawn()).toEqual([]);
  c.renderer.unmount();
});

test("highlighter and shapes are reported as operations like the pen", () => {
  for (const tool of ["highlighter", "rectangle", "ellipse", "arrow"] as const) {
    const c = mount({ collab: true, tool });
    c.scene(1, []);
    c.drag([[100, 100], [300, 200], [500, 250]]);
    expect(c.ops).toHaveLength(1);
    const op = c.ops[0] as { kind: string; element: { type: string; highlight?: boolean; kind?: string } };
    expect(op.kind).toBe("stroke");
    if (tool === "highlighter") expect(op.element).toMatchObject({ type: "stroke", highlight: true });
    else expect(op.element).toMatchObject({ type: "shape", kind: tool });
    c.renderer.unmount();
  }
});

test("the laser stays local: no operation, nothing in the scene, no history", () => {
  const c = mount({ collab: true, tool: "laser" });
  c.scene(1, []);
  c.drag([[100, 100], [300, 200], [500, 250]]);
  expect(c.ops).toEqual([]);
  expect(c.drawn()).toEqual([]);
  expect(c.history).toEqual([]);
  c.renderer.unmount();
});
