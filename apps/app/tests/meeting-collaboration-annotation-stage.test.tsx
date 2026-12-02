/** @jsxImportSource react */
// Renders the participant stage with its network modules replaced, to check
// what the user can do in each source state.
import * as React from "react";
import { afterAll, expect, jest, mock, test } from "bun:test";
import TestRenderer, { act } from "react-test-renderer";
import type { ViewerState } from "../src/react-app/domains/meeting/collaboration/viewer-source";
import { annotationInkStyle } from "../src/react-app/domains/meeting/window-annotation-events";

let enabled = true;
let push: ((state: ViewerState) => void) | null = null;
const submitted: unknown[] = [];
const started: Array<{ owner: unknown }> = [];
let stopped = 0;
let nextRevision = 0;
let holdReceipt: Promise<void> | undefined;
let refreshed = 0;
mock.module("../src/react-app/domains/meeting/collaboration/meeting-annotation-collab", () => ({
  meetingCollabEnabled: async () => enabled,
}));
mock.module("../src/react-app/domains/meeting/collaboration/notices", () => ({ subscribeMeetingCollabNotices: () => () => {} }));
mock.module("../src/react-app/domains/meeting/collaboration/transport", () => ({ createAnnotationTransport: () => ({}), meetingAnnotationHttp: () => {} }));
mock.module("../src/react-app/domains/meeting/collaboration/viewer-source", () => ({
  createViewerSource: (input: { owner: unknown; onState(state: ViewerState): void }) => ({
    start() { started.push({ owner: input.owner }); push = input.onState; },
    submit: async (operation: unknown) => { submitted.push(operation); return "accepted"; },
    submitDetailed: async (operation: unknown) => {
      submitted.push(operation);
      const revision = ++nextRevision;
      if (holdReceipt) await holdReceipt;
      return { outcome: "accepted", revision };
    },
    refreshPresented: async () => { refreshed++; },
    undo: async () => { submitted.push("undo"); return "accepted"; },
    stop() { stopped++; push = null; },
  }),
}));
afterAll(() => mock.restore());

const { MeetingAnnotationStage } = await import("../src/react-app/domains/meeting/collaboration/annotation-stage");
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const tile = { id: "remote-share", userId: "ua", screen: true,
  stream: { getVideoTracks: () => [{ getSettings: () => ({ width: 1600, height: 900 }) }] } } as never;
const key = { schemaVersion: 1 as const, meetingId: "m1", sourceId: "src1", sourceEpoch: "ep1" };
const ready = (writable: boolean, canUndo = false, presentedRevision = 0): ViewerState => ({ status: "ready", key, size: { width: 1600, height: 900 }, writable, canUndo, collab: null, presentedRevision });

// A remote track's getSettings() has no width/height (only deviceId, resizeMode); the <video> knows.
const remoteTile = { id: "remote-share", userId: "ua", screen: true,
  stream: { getVideoTracks: () => [{ getSettings: () => ({ deviceId: "d", resizeMode: "none" }) }] } } as never;
let videoSize = { videoWidth: 1600, videoHeight: 900 };

async function mount(owner = { userId: "ua", sessionId: "sess-a" }, shareTile = tile) {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<MeetingAnnotationStage tile={shareTile} meetingId="m1" chatroomId="room" selfSessionId="sess-b" owner={owner} />, {
      createNodeMock: element => element.type === "div" && element.props.className === "annotation-stage"
        ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), setPointerCapture() {},
            parentElement: { querySelector: (selector: string) => selector === "video" ? { ...videoSize } : null } }
        : { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), setPointerCapture() {} },
    });
  });
  const toggle = () => renderer.root.findAll(n => n.type === "button" && n.props.className === "annotation-stage-toggle")[0];
  const labelled = (label: string) => renderer.root.findAll(n => n.type === "button" && n.props["aria-label"] === label)[0];
  const undo = () => labelled("撤销");
  const colors = () => renderer.root.findAll(n => n.type === "button" && n.props.className === "swatch");
  const tools = () => renderer.root.findAll(n => n.type === "button" && n.props.role === "radio" && n.props.className !== "swatch");
  const tool = (title: string) => tools().find(t => t.props.title === title)!;
  const layer = () => renderer.root.findAll(n => n.props.className === "annotation-stage")[0];
  const emit = (state: ViewerState) => act(async () => { push?.(state); });
  return { renderer, toggle, undo, colors, tools, layer, emit, labelled, tool };
}

test("nothing is shown when the meeting does not use collaborative annotation", async () => {
  enabled = false;
  started.length = 0;
  const h = await mount();
  expect(started).toEqual([]);
  expect(h.renderer.toJSON()).toBeNull();
  h.renderer.unmount();
  enabled = true;
});

test("nothing is shown until the sharer's source exists", async () => {
  started.length = 0;
  const h = await mount();
  expect(started).toEqual([{ owner: { userId: "ua", sessionId: "sess-a" } }]);
  expect(h.renderer.toJSON()).toBeNull();
  await h.emit(ready(true));
  expect(h.toggle()).toBeDefined();
  h.renderer.unmount();
});

test("the disabled toggle says why: still syncing, or waiting for the sharer", async () => {
  const h = await mount();
  await h.emit({ ...ready(false), status: "syncing" } as ViewerState);
  expect(h.toggle().props.disabled).toBe(true);
  expect(h.toggle().props.title).toBe("标注同步中");
  expect(h.toggle().props.children).toBe("标注同步中");
  await h.emit(ready(false));
  expect(h.toggle().props.children).toBe("等待共享者允许标注");
  h.renderer.unmount();
});

test("the toggle is disabled while participants may not draw, and drawing needs the toggle", async () => {
  submitted.length = 0;
  const h = await mount();
  await h.emit(ready(false));
  expect(h.toggle().props.disabled).toBe(true);
  expect(h.toggle().props.title).toBe("共享者未允许参会者标注");
  // The reason is visible on the button itself, not only in the hover title.
  expect(h.toggle().props.children).toBe("等待共享者允许标注");

  await h.emit(ready(true));
  expect(h.toggle().props.disabled).toBe(false);
  expect(h.toggle().props.children).toBe("标注");
  // Not drawing: pointer input is ignored.
  await act(async () => {
    h.layer().props.onPointerDown({ pointerId: 1, clientX: 100, clientY: 100, currentTarget: { setPointerCapture() {} } });
    h.layer().props.onPointerUp({ clientX: 300, clientY: 300 });
  });
  expect(submitted).toEqual([]);

  await act(async () => { h.toggle().props.onClick(); });
  expect(h.layer().props["data-drawing"]).toBe(true);
  await act(async () => {
    h.layer().props.onPointerDown({ pointerId: 1, clientX: 100, clientY: 100, currentTarget: { setPointerCapture() {} } });
    h.layer().props.onPointerMove({ clientX: 200, clientY: 200 });
    h.layer().props.onPointerUp({ clientX: 300, clientY: 300 });
  });
  expect(submitted).toHaveLength(1);

  // Permission revoked: drawing turns off.
  await h.emit(ready(false));
  expect(h.layer().props["data-drawing"]).toBe(false);
  h.renderer.unmount();
});

test("drawing works when the remote track reports no size: the picture size comes from the video element", async () => {
  submitted.length = 0;
  videoSize = { videoWidth: 1600, videoHeight: 900 };
  const h = await mount(undefined, remoteTile);
  await h.emit(ready(true));
  await act(async () => { h.toggle().props.onClick(); });
  await act(async () => {
    h.layer().props.onPointerDown({ pointerId: 1, clientX: 100, clientY: 200, currentTarget: { setPointerCapture() {} } });
    h.layer().props.onPointerMove({ clientX: 200, clientY: 250 });
    h.layer().props.onPointerUp({ clientX: 300, clientY: 300 });
  });
  expect(submitted).toHaveLength(1);
  h.renderer.unmount();
});

test("the participant toolbar is the sharer's toolbar, minus what a participant cannot do", async () => {
  const h = await mount();
  await h.emit(ready(true));
  await act(async () => { h.toggle().props.onClick(); });
  const bar = h.renderer.root.findAll(n => n.type === "div" && n.props.className === "annotation-toolbar")[0];
  expect(bar).toBeDefined();
  expect(bar.props.role).toBe("toolbar");
  // No mouse and no laser (neither goes to the server), and no "clear all" (a participant only undoes their own).
  const labels = h.renderer.root.findAll(n => n.type === "button").map(b => b.props["aria-label"]).filter(Boolean);
  expect(labels).not.toContain("鼠标");
  expect(labels).not.toContain("激光");
  expect(labels).not.toContain("清除");
  expect(labels).toContain("撤销");
  expect(labels).toContain("关闭标注");
  expect(h.colors()).toHaveLength(5);
  // Closing the toolbar stops drawing but keeps the toggle that starts it again.
  await act(async () => { h.labelled("关闭标注").props.onClick(); });
  expect(h.layer().props["data-drawing"]).toBe(false);
  expect(h.toggle().props.children).toBe("标注");
  h.renderer.unmount();
});

test("drawing still works under React StrictMode, which mounts, unmounts and remounts effects", async () => {
  submitted.length = 0;
  videoSize = { videoWidth: 1600, videoHeight: 900 };
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <React.StrictMode>
        <MeetingAnnotationStage tile={remoteTile} meetingId="m1" chatroomId="room" selfSessionId="sess-b" owner={{ userId: "ua", sessionId: "sess-a" }} />
      </React.StrictMode>, {
        createNodeMock: element => element.type === "div" && element.props.className === "annotation-stage"
          ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), setPointerCapture() {},
              parentElement: { querySelector: () => ({ ...videoSize }) } }
          : { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), setPointerCapture() {} },
      });
  });
  await act(async () => { push?.(ready(true)); });
  const find = (pred: (n: TestRenderer.ReactTestInstance) => boolean) => renderer.root.findAll(pred)[0];
  await act(async () => { find(n => n.type === "button" && n.props.className === "annotation-stage-toggle").props.onClick(); });
  const layer = find(n => n.props.className === "annotation-stage");
  await act(async () => {
    layer.props.onPointerDown({ pointerId: 1, clientX: 100, clientY: 200, currentTarget: { setPointerCapture() {} } });
    layer.props.onPointerMove({ clientX: 200, clientY: 250 });
    layer.props.onPointerUp({ clientX: 300, clientY: 300 });
  });
  expect(submitted).toHaveLength(1);
  await act(async () => { renderer.unmount(); });
});

const vi_useFakeTimers = () => { jest.useFakeTimers({ now: 1_000_000 }); };
const vi_useRealTimers = () => { jest.useRealTimers(); };
const advance = async (ms: number) => { await act(async () => { jest.advanceTimersByTime(ms); }); };
const drawOneStroke = async (h: Awaited<ReturnType<typeof mount>>) => {
  await act(async () => { h.toggle().props.onClick(); });
  await act(async () => {
    h.layer().props.onPointerDown({ pointerId: 1, clientX: 100, clientY: 200, currentTarget: { setPointerCapture() {} } });
    h.layer().props.onPointerMove({ clientX: 200, clientY: 250 });
    h.layer().props.onPointerUp({ clientX: 300, clientY: 300 });
  });
};
const previewLines = (h: Awaited<ReturnType<typeof mount>>) => h.renderer.root.findAll(n => n.type === "polyline").length;

test("a pending highlighter and the next draft keep distinct opacities in the same SVG", async () => {
  nextRevision = 0;
  const h = await mount();
  try {
    await h.emit(ready(true));
    await act(async () => { h.toggle().props.onClick(); });
    await act(async () => { h.tool("荧光笔").props.onClick(); });
    const down = (y: number) => h.layer().props.onPointerDown({ pointerId: 1, clientX: 100, clientY: y, currentTarget: { setPointerCapture() {} } });
    const lines = () => h.layer().findByType("svg").findAllByType("polyline");
    await act(async () => {
      down(165);
      h.layer().props.onPointerUp({ clientX: 300, clientY: 165 });
      down(300);
      h.layer().props.onPointerMove({ clientX: 300, clientY: 300 });
    });
    expect(lines().map(line => [line.props.points, line.props.opacity]))
      .toEqual([["200,180 600,180", 0.20], ["200,450 600,450", 0.35]]);

    const draft = lines()[1];
    await h.emit(ready(true, false, 1));
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toBe(draft); // Removing the earlier stroke must not remount the current draft.
    expect(draft.props.opacity).toBe(0.35);
  } finally {
    await act(async () => { h.renderer.unmount(); });
  }
});

test("a highlighter fades once on pointer up, not again on the submit receipt", async () => {
  nextRevision = 0;
  let releaseReceipt!: () => void;
  const h = await mount();
  holdReceipt = new Promise(resolve => { releaseReceipt = resolve; });
  try {
    await h.emit(ready(true));
    await act(async () => { h.toggle().props.onClick(); });
    await act(async () => { h.tool("荧光笔").props.onClick(); h.colors()[1].props.onClick(); });
    await act(async () => {
      h.layer().props.onPointerDown({ pointerId: 1, clientX: 100, clientY: 300, currentTarget: { setPointerCapture() {} } });
      h.layer().props.onPointerMove({ clientX: 300, clientY: 300 });
    });
    const line = () => h.layer().findByType("svg").findByType("polyline");
    const draft = line();
    expect(draft.props.opacity).toBe(0.35);
    await act(async () => { h.layer().props.onPointerUp({ clientX: 300, clientY: 300 }); });
    expect(line()).toBe(draft); // Same SVG node across pointer-up; no extra preview path.
    expect(line().props.opacity).toBe(0.20);

    const beforeReceipt = line().props;
    await act(async () => { releaseReceipt(); });
    expect(line()).toBe(draft);
    expect(line().props).toEqual(beforeReceipt);

    // Synthetic white background, full-coverage single ink pixel, video arrives first.
    // The isolated formal ink layer is composited source-over; blue is the largest delta for yellow.
    const formalStyle = annotationInkStyle({ id: "formal", color: "#facc15", size: 4, highlight: true, points: [0, 0, 1, 0] });
    expect(formalStyle.opacity).toBe(0.35);
    const blue = (hex: string) => parseInt(hex.slice(-2), 16);
    const over = (fg: number, bg: number, alpha: number) => bg + (fg - bg) * alpha;
    const formal = over(blue(formalStyle.stroke), 255, formalStyle.opacity);
    const overlapDelta = (opacity: number) => Math.round(Math.abs(over(blue(line().props.stroke), formal, opacity) - formal));
    expect([overlapDelta(0.35), overlapDelta(line().props.opacity)]).toEqual([53, 30]);

    await h.emit(ready(true, false, 1));
    expect(previewLines(h)).toBe(0);
  } finally {
    holdReceipt = undefined;
    releaseReceipt();
    await act(async () => { h.renderer.unmount(); });
  }
});

test.each([
  { width: 800, height: 450, pen: 4, highlight: 16 },
  { width: 1600, height: 900, pen: 2, highlight: 8 },
  { width: 400, height: 225, pen: 8, highlight: 32 },
])("preview uses the sharer's $width by $height drawing space, not the capture pixels", async ({ width, height, pen, highlight }) => {
  submitted.length = 0;
  videoSize = { videoWidth: 3200, videoHeight: 1800 };
  const h = await mount(undefined, remoteTile);
  try {
    await h.emit({ ...ready(true), size: { width, height } });
    await drawOneStroke(h);
    await act(async () => { h.tool("荧光笔").props.onClick(); });
    await act(async () => {
      h.layer().props.onPointerDown({ pointerId: 1, clientX: 100, clientY: 200, currentTarget: { setPointerCapture() {} } });
      h.layer().props.onPointerUp({ clientX: 300, clientY: 300 });
    });
    const svg = h.layer().findByType("svg");
    const ink = svg.findByType("g");
    const [sx, sy] = ink.props.transform.match(/scale\(([^)]+)\)/)[1].split(" ").map(Number);
    const lines = ink.findAllByType("polyline");
    expect(lines[0].props.opacity).toBe(0.8);
    expect(lines.map(node => [node.props.strokeWidth * sx, node.props.strokeWidth * sy]))
      .toEqual([[pen, pen], [highlight, highlight]]);
    expect(submitted).toEqual([
      { type: "add", element: expect.objectContaining({ size: 4, highlight: false }) },
      { type: "add", element: expect.objectContaining({ size: 4, highlight: true }) },
    ]);
  } finally {
    await act(async () => { h.renderer.unmount(); });
    videoSize = { videoWidth: 1600, videoHeight: 900 };
  }
});

test("a window compositor with a different aspect ratio scales preview geometry on both axes", async () => {
  videoSize = { videoWidth: 1600, videoHeight: 900 };
  const h = await mount(undefined, remoteTile);
  await h.emit({ ...ready(true), size: { width: 800, height: 900 } });
  await drawOneStroke(h);
  const svg = h.layer().findByType("svg");
  const ink = svg.findByType("g");
  expect(ink.props.transform).toBe("translate(0 75) scale(1 0.5)");
  expect(ink.findByType("polyline").props.strokeWidth).toBe(4);
  await act(async () => { h.renderer.unmount(); });
});

test("the local line stays until the sharer's presentedRevision reaches it, then gives way to the video", async () => {
  submitted.length = 0; nextRevision = 4;
  videoSize = { videoWidth: 1600, videoHeight: 900 };
  const h = await mount(undefined, remoteTile);
  await h.emit(ready(true));
  await drawOneStroke(h);
  expect(previewLines(h)).toBe(1);                       // accepted as revision 5
  await h.emit(ready(true, false, 4));
  expect(previewLines(h)).toBe(1);                       // sharer presented up to 4: not yet
  await h.emit(ready(true, false, 5));
  expect(previewLines(h)).toBe(0);                       // presented: the video carries it
  h.renderer.unmount();
});

test("a new source epoch clears the old preview and does not inherit its presented revision", async () => {
  nextRevision = 98;
  const h = await mount();
  try {
    await h.emit(ready(true, false, 98));
    await drawOneStroke(h);
    expect(previewLines(h)).toBe(1);

    const newSource = { ...ready(false), key: { ...key, sourceEpoch: "ep2" } } as ViewerState;
    await h.emit(newSource);
    expect(previewLines(h)).toBe(0);
    nextRevision = 0;
    await h.emit({ ...newSource, writable: true } as ViewerState);
    await drawOneStroke(h);
    expect(previewLines(h)).toBe(1);
    await h.emit({ ...newSource, writable: true, presentedRevision: 1 } as ViewerState);
    expect(previewLines(h)).toBe(0);
  } finally {
    await act(async () => { h.renderer.unmount(); });
  }
});

test("while a stroke waits for presentation the stage polls the sharer's presentedRevision, otherwise it does not", async () => {
  vi_useFakeTimers();
  try {
    submitted.length = 0; refreshed = 0; nextRevision = 0;
    videoSize = { videoWidth: 1600, videoHeight: 900 };
    const h = await mount(undefined, remoteTile);
    await h.emit(ready(true));
    await advance(3_000);
    expect(refreshed).toBe(0);                           // nothing waiting: no extra requests
    await advance(1_500);
    expect(refreshed).toBe(0);                           // not even one read past the first interval
    await drawOneStroke(h);
    const before = refreshed;
    await advance(1_000);
    expect(refreshed).toBe(before + 1);                  // one read per second while waiting
    await advance(2_000);
    expect(refreshed).toBe(before + 3);
    await h.emit(ready(true, false, 1));                 // presented: the wait is over
    const done = refreshed;
    await advance(3_000);
    expect(refreshed).toBe(done);                        // and polling stops
    h.renderer.unmount();
  } finally { vi_useRealTimers(); }
});

test("a line the sharer never presents is dropped after the fallback delay", async () => {
  vi_useFakeTimers();
  try {
    submitted.length = 0; nextRevision = 0;
    videoSize = { videoWidth: 1600, videoHeight: 900 };
    const h = await mount(undefined, remoteTile);
    await h.emit(ready(true));
    await drawOneStroke(h);
    await advance(9_000);
    expect(previewLines(h)).toBe(1);
    await advance(2_000);
    expect(previewLines(h)).toBe(0);                     // 10 s without a report
    h.renderer.unmount();
  } finally { vi_useRealTimers(); }
});

test("a different sharer session restarts the viewer; unmount stops it", async () => {
  started.length = 0;
  const h = await mount();
  stopped = 0;
  await act(async () => {
    h.renderer.update(<MeetingAnnotationStage tile={tile} meetingId="m1" chatroomId="room" selfSessionId="sess-b" owner={{ userId: "ua", sessionId: "sess-a2" }} />);
  });
  expect(started.map(s => s.owner)).toEqual([{ userId: "ua", sessionId: "sess-a" }, { userId: "ua", sessionId: "sess-a2" }]);
  expect(stopped).toBe(1);
  await act(async () => { h.renderer.unmount(); });
  expect(stopped).toBe(2);
});

test("the end reason of the sharer's source is shown to the participant", async () => {
  const notices: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<MeetingAnnotationStage tile={tile} meetingId="m1" chatroomId="room" selfSessionId="sess-b"
      owner={{ userId: "ua", sessionId: "sess-a" }} onNotice={m => notices.push(m)} />, {
      createNodeMock: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), setPointerCapture() {} }),
    });
  });
  await act(async () => { push?.(ready(true)); });
  await act(async () => { push?.({ status: "none", endedReason: "host" }); });
  expect(notices).toEqual(["主持人已结束标注。"]);
  expect(renderer.toJSON()).toBeNull();
  await act(async () => { renderer.unmount(); });
});

test("while drawing: undo follows canUndo, and the chosen color is used for strokes", async () => {
  submitted.length = 0;
  const h = await mount();
  await h.emit(ready(true, false));
  expect(h.undo()).toBeUndefined();                       // hidden until drawing
  await act(async () => { h.toggle().props.onClick(); });
  expect(h.undo().props.disabled).toBe(true);
  await h.emit(ready(true, true));
  expect(h.undo().props.disabled).toBe(false);
  await act(async () => { h.undo().props.onClick(); });
  expect(submitted).toEqual(["undo"]);

  expect(h.colors()).toHaveLength(5);
  await act(async () => { h.colors()[3].props.onClick(); });
  await act(async () => {
    h.layer().props.onPointerDown({ pointerId: 1, clientX: 100, clientY: 100, currentTarget: { setPointerCapture() {} } });
    h.layer().props.onPointerUp({ clientX: 300, clientY: 300 });
  });
  expect((submitted[1] as { element: { color: string } }).element.color).toBe("#3b82f6");
  await act(async () => { h.renderer.unmount(); });
});

test("the chosen tool is used: a rectangle drag submits a shape, the eraser deletes only own elements", async () => {
  submitted.length = 0;
  const own = { id: "mine", type: "stroke", color: "#ef4444", size: 4, highlight: false, points: [0, 0.5, 1, 0.5],
    authorUserId: "ub", authorSessionId: "sess-b", createdRevision: 1 };
  const theirs = { ...own, id: "theirs", authorUserId: "ua", authorSessionId: "sess-a" };
  const collab = { elements: [own, theirs], myUndo: [] } as never;
  const h = await mount();
  await h.emit({ ...ready(true), collab } as ViewerState);
  await act(async () => { h.toggle().props.onClick(); });
  expect(h.tools().map(t => t.props.title)).toEqual(["笔", "荧光笔", "椭圆形", "矩形", "箭头", "橡皮擦"]);

  await act(async () => { h.tool("矩形").props.onClick(); });
  await act(async () => {
    h.layer().props.onPointerDown({ pointerId: 1, clientX: 100, clientY: 100, currentTarget: { setPointerCapture() {} } });
    h.layer().props.onPointerMove({ clientX: 300, clientY: 250 });
    h.layer().props.onPointerUp({ clientX: 300, clientY: 250 });
  });
  expect(submitted[0]).toMatchObject({ type: "add", element: { type: "shape", kind: "rectangle" } });
  expect(h.layer().findByType("rect").props.opacity).toBe(0.8);

  // Both strokes run along the vertical middle of the picture (800x450 at y 75..525 -> y = 300).
  await act(async () => { h.tool("橡皮擦").props.onClick(); });
  await act(async () => {
    h.layer().props.onPointerDown({ pointerId: 1, clientX: 400, clientY: 300, currentTarget: { setPointerCapture() {} } });
    h.layer().props.onPointerUp({ clientX: 420, clientY: 300 });
  });
  expect(submitted[1]).toEqual({ type: "delete", elementIds: ["mine"] });
  await act(async () => { h.renderer.unmount(); });
});

test("a non-sharing host has only the drawing toggle before entering annotation", async () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  // An obsolete role prop must not restore the removed stop-for-everyone action.
  const legacyProps = { isHost: true };
  await act(async () => {
    renderer = TestRenderer.create(<MeetingAnnotationStage {...legacyProps} tile={tile} meetingId="m1" chatroomId="room" selfSessionId="sess-b"
      owner={{ userId: "ua", sessionId: "sess-a" }} />);
  });
  for (const writable of [false, true]) {
    await act(async () => { push?.(ready(writable)); });
    const buttons = renderer.root.findAll(n => n.type === "button");
    expect(buttons.map(b => b.props.children)).toEqual([writable ? "标注" : "等待共享者允许标注"]);
  }
  await act(async () => { renderer.unmount(); });
});
