/** @jsxImportSource react */
import { expect, mock, test } from "bun:test";
import { Fragment, createElement } from "react";
import TestRenderer, { act } from "react-test-renderer";
import { create } from "zustand";
import type { MeetingWhiteboardSession } from "../src/react-app/domains/meeting/store";

const meeting = { id: "meeting", organizationId: "org", title: "Test meeting", code: "123456", participants: {} };
const board: MeetingWhiteboardSession = {
  meetingId: meeting.id, whiteboardId: "board", title: meeting.title, scene: null, mode: "collab",
};
const toggleShare = mock(async () => {});
const stopWhiteboardPresentation = mock(async () => {
  useMeetingStore.setState({ whiteboard: null, whiteboardAvailableToResume: false, whiteboardPresenter: null });
});
const useMeetingStore = create(() => ({
  meeting, phase: "joined", tiles: [], memberDevices: {}, messages: [], mic: true, camera: true,
  whiteboard: null as MeetingWhiteboardSession | null,
  whiteboardCollab: "available", whiteboardSync: null, whiteboardAvailableToResume: false, whiteboardSharingLocally: false,
  closeWhiteboard: () => useMeetingStore.setState({ whiteboard: null, whiteboardAvailableToResume: true }),
  resumeWhiteboard: () => useMeetingStore.setState({ whiteboard: board }),
  toggleShare,
  whiteboardPresenter: null as string | null,
  stopWhiteboardPresentation,
}));

const domain = "../src/react-app/domains/meeting";
// Keep the real room and iframe host; substitute the external store, window
// transport, and unrelated integrations for this renderer-only test.
mock.module(`${domain}/store`, () => ({ useMeetingStore, forceMeetingCleanup() {} }));
mock.module(`${domain}/api`, () => ({ meetingAPI: {} }));
mock.module(`${domain}/meeting-page`, () => ({ MeetingDialog: () => null }));
mock.module(`${domain}/meeting-members`, () => ({ MeetingMembers: () => null }));
mock.module(`${domain}/permission-notice`, () => ({ MeetingPermissionNotice: () => null, MeetingPermissionRestart: () => null }));
mock.module(`${domain}/window-styles`, () => ({ syncMeetingWindowStyles: () => () => {} }));
mock.module(`${domain}/use-meeting-annotation`, () => ({ useMeetingAnnotation: () => ({}) }));
mock.module(`${domain}/collaboration/annotation-stage`, () => ({ MeetingAnnotationStage: () => null }));
mock.module(`${domain}/collaboration/meeting-annotation-collab`, () => ({ meetingCollabSession: () => null }));
mock.module("../src/react-app/domains/cloud/den-auth-provider", () => ({ useDenAuth: () => ({ user: { id: "user" }, activeOrganization: { id: "org" } }) }));
mock.module("../src/react-app/domains/jugglechat/store", () => ({ useJuggleChatStore: (select: (state: object) => unknown) => select({ contacts: [] }) }));
mock.module("react-dom", () => ({ createPortal: (children: React.ReactNode, container: { name: string }) => createElement(Fragment, { key: container.name }, children) }));

const { MeetingRoomHost } = await import(`${domain}/meeting-room`);

test("a visible collaborative board stays in the existing meeting window and can be collapsed and resumed", async () => {
  const opened: string[] = [];
  const baseURI = "https://app.example/index.html";
  const document = { baseURI, documentElement: { dataset: {} }, querySelectorAll: () => [] };
  const window = Object.assign(new EventTarget(), {
    document,
    open(_url: string, name: string) {
      opened.push(name);
      return Object.assign(new EventTarget(), {
        document: { ...document, body: { name, style: {} } }, closed: false, focus() {}, close() {},
      });
    },
  });
  const previous = { window: globalThis.window, document: globalThis.document, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT };
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true });
  let view!: TestRenderer.ReactTestRenderer;
  const buttons = (text: string) => view.root.findAll(node => node.type === "button" && node.children.includes(text));
  const roomFrames = () => view.root.findAllByProps({ className: "room-main" })[0].findAllByType("iframe");
  try {
    await act(async () => { view = TestRenderer.create(<MeetingRoomHost />, { createNodeMock: () => ({}) }); });
    expect(buttons("返回白板")).toHaveLength(0);
    expect(buttons("白板")).toHaveLength(0);

    await act(async () => { useMeetingStore.setState({ whiteboard: board }); });
    expect(opened).toEqual(["jugglework-meeting", "jugglework-meeting-mini"]);
    expect(roomFrames().map(frame => frame.props.title)).toEqual(["会议白板"]);
    expect(buttons("共享屏幕")).toHaveLength(1);
    expect(buttons("返回白板")).toHaveLength(0);

    await act(async () => { buttons("收起白板")[0].props.onClick(); });
    expect(roomFrames()).toHaveLength(0);
    expect(buttons("返回白板")).toHaveLength(1);

    await act(async () => { buttons("返回白板")[0].props.onClick(); });
    expect(roomFrames()).toHaveLength(1);
    await act(async () => { useMeetingStore.setState({ whiteboardPresenter: "another-user" }); });
    expect(buttons("停止共享白板")).toHaveLength(0);
    await act(async () => { useMeetingStore.setState({ whiteboardPresenter: "user" }); });
    await act(async () => { buttons("收起白板")[0].props.onClick(); });
    expect(buttons("停止共享白板")).toHaveLength(1);
    expect(buttons("共享屏幕")).toHaveLength(1);
    await act(async () => { buttons("停止共享白板")[0].props.onClick(); });
    expect(stopWhiteboardPresentation).toHaveBeenCalledTimes(1);
    expect(buttons("返回白板")).toHaveLength(0);
    expect(roomFrames()).toHaveLength(0);

    await act(async () => { useMeetingStore.setState({ whiteboard: board, whiteboardSharingLocally: true }); });
    expect(buttons("正在共享白板").map(button => button.props["aria-pressed"])).toEqual([true]);
    expect(view.root.findAllByProps({ className: "meeting-ui meeting-compact meeting-sharing-bar" })).toHaveLength(0);
    expect(buttons("停止共享")).toHaveLength(0);
    expect(roomFrames()).toHaveLength(1);
    await act(async () => { buttons("收起白板")[0].props.onClick(); });
    expect(buttons("正在共享白板").map(button => button.props["aria-pressed"])).toEqual([true]);
    await act(async () => { buttons("正在共享白板")[0].props.onClick({ currentTarget: { ownerDocument: document } }); });
    expect(toggleShare).toHaveBeenCalledTimes(1);
    expect(roomFrames()).toHaveLength(0);
    await act(async () => { buttons("返回白板")[0].props.onClick(); });
    expect(roomFrames()).toHaveLength(1);
  } finally {
    await act(async () => { view?.unmount(); });
    useMeetingStore.setState({ whiteboard: null, whiteboardSharingLocally: false, whiteboardPresenter: null });
    Object.assign(globalThis, previous);
  }
});
