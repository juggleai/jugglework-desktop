/** @jsxImportSource react */
// Renders the participant stage with its network modules replaced, to check
// what the user can do in each source state.
import * as React from "react";
import { afterAll, expect, jest, mock, test } from "bun:test";
import TestRenderer, { act } from "react-test-renderer";
import type { ViewerState } from "../src/react-app/domains/meeting/collaboration/viewer-source";

let enabled = true;
let push: ((state: ViewerState) => void) | null = null;
const submitted: unknown[] = [];
const started: Array<{ owner: unknown }> = [];
let stopped = 0;
let hostCloseResult = true;
let nextRevision = 0;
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
    submitDetailed: async (operation: unknown) => { submitted.push(operation); return { outcome: "accepted", revision: ++nextRevision }; },
    refreshPresented: async () => { refreshed++; },
    undo: async () => { submitted.push("undo"); return "accepted"; },
    hostClose: async () => { submitted.push("host-close"); return hostCloseResult; },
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
  const hostEnd = () => renderer.root.findAll(n => n.type === "button" && n.props.children === "结束标注")[0];
  const layer = () => renderer.root.findAll(n => n.props.className === "annotation-stage")[0];
  const emit = (state: ViewerState) => act(async () => { push?.(state); });
  return { renderer, toggle, undo, colors, tools, layer, emit, labelled, hostEnd, tool };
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

  // Both strokes run along the vertical middle of the picture (800x450 at y 75..525 -> y = 300).
  await act(async () => { h.tool("橡皮擦").props.onClick(); });
  await act(async () => {
    h.layer().props.onPointerDown({ pointerId: 1, clientX: 400, clientY: 300, currentTarget: { setPointerCapture() {} } });
    h.layer().props.onPointerUp({ clientX: 420, clientY: 300 });
  });
  expect(submitted[1]).toEqual({ type: "delete", elementIds: ["mine"] });
  await act(async () => { h.renderer.unmount(); });
});

test("only the host sees an end button; a failed close is reported", async () => {
  const find = (r: TestRenderer.ReactTestRenderer) => r.root.findAll(n => n.type === "button" && n.props.children === "结束标注")[0];
  const render = async (isHost: boolean, notices: string[]) => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<MeetingAnnotationStage tile={tile} meetingId="m1" chatroomId="room" selfSessionId="sess-b"
        owner={{ userId: "ua", sessionId: "sess-a" }} isHost={isHost} onNotice={m => notices.push(m)} />, {
        createNodeMock: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), setPointerCapture() {} }),
      });
    });
    await act(async () => { push?.(ready(false)); });
    return renderer;
  };
  const participant = await render(false, []);
  expect(find(participant)).toBeUndefined();
  await act(async () => { participant.unmount(); });

  submitted.length = 0;
  const notices: string[] = [];
  const host = await render(true, notices);
  // Visible even while participants may not draw.
  expect(find(host)).toBeDefined();
  hostCloseResult = false;
  await act(async () => { find(host).props.onClick(); });
  expect(submitted).toEqual(["host-close"]);
  expect(notices).toEqual(["无法结束标注，请重试。"]);
  hostCloseResult = true;
  await act(async () => { host.unmount(); });
});
