import React from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { convertToExcalidrawElements, restore } from "@excalidraw/excalidraw";
import { MeetingWhiteboard, type MeetingWhiteboardHandle } from "../../src/react-app/domains/meeting/whiteboard/meeting-whiteboard";
import { ContactsSurface, ConversationSurface } from "../../src/react-app/domains/jugglechat/components";
import { ChatStyleScope } from "../../src/react-app/domains/jugglechat/chat-style-scope";
import { useJuggleChatStore } from "../../src/react-app/domains/jugglechat/store";
import type { ChatConversation, ChatMessage } from "../../src/react-app/domains/jugglechat/types";

// Rollup emits this entry under tests/fixtures, two levels below the asset base.
window.EXCALIDRAW_ASSET_PATH = new URL("../../whiteboard-assets/", document.baseURI).href;
const root = createRoot(document.getElementById("root")!);
const handle = React.createRef<MeetingWhiteboardHandle>();
const makeElements = (families: readonly (1 | 2 | 3 | 5 | 6 | 7 | 8 | 9)[]) => convertToExcalidrawElements(families.map((fontFamily, index) => ({
  type: "text" as const, id: `family-${fontFamily}`, x: 20, y: 50 * index,
  fontFamily, text: fontFamily === 5 ? "Offline 白板中文" : "Legacy naïve Ω └─ 123",
})));
const initialScene = JSON.stringify({ type: "excalidraw", version: 2, elements: makeElements([1, 2, 3, 5, 6, 7, 8, 9]), files: {}, appState: {} });
const mixedScene = JSON.stringify({ type: "excalidraw", version: 2, elements: makeElements([5, 9]), files: {}, appState: {} });
const calls: string[] = [];
const data = { calls, initialScene, mixedScene, async board() {
  const source = handle.current?.exportSource();
  if (!source) return null;
  const saved = JSON.parse(source);
  if (!saved.elements.length) return null;
  const png = await handle.current?.exportPng();
  const legacy = saved.elements.find((el: { fontFamily: number }) => el.fontFamily === 9);
  const faces = await document.fonts.load('24px "Liberation Sans"', legacy.text);
  const cjk = await document.fonts.load('24px "Xiaolai"', '离线白板中文');
  return { families: saved.elements.map((item: { fontFamily: number }) => item.fontFamily),
    reopened: restore(saved, null, null).elements.map((item) => item.type === "text" ? item.fontFamily : null),
    png: png ? Array.from(new Uint8Array(await png.slice(0, 8).arrayBuffer())) : null,
    faces: faces.map((f) => [f.family, f.status]), cjk: cjk.filter((f) => f.status === "loaded").length };
}, chat() {
  const conversation: ChatConversation = { conversationId: "fixture", conversationType: 1, conversationTitle: "Fixture peer" };
  const message: ChatMessage = { conversationId: "fixture", conversationType: 1, name: "jg:text", sender: { id: "self", name: "Fixture user" }, isSender: true, sentTime: 1200, content: { content: "fixture message" } };
  useJuggleChatStore.setState({ activeConversation: conversation, conversations: [conversation],
    messagesFinished: true, loadingMessages: false, sending: false,
    messages: [{ ...message, messageId: "failed", sentState: 3 }, { ...message, messageId: "read", sentState: 2, isRead: true }],
    resendMessage: async () => { calls.push("resend"); },
    setReplyTo: (item) => {
      if (item) calls.push("reply");
      useJuggleChatStore.setState({ replyTo: item });
    },
  });
  mountChat(<ConversationSurface />);
}, contacts() {
  const originalFetch = window.fetch;
  window.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (/\/v1\/members\?limit=50&offset=0$/.test(url)) {
      window.fetch = originalFetch;
      return Promise.resolve(Response.json({ members: [{ id: "fixture-member", user: { id: "fixture-user", imUserId: "fixture", name: "Fixture peer" } }], total: 1 }));
    }
    return originalFetch(input, init);
  };
  useJuggleChatStore.setState({ contacts: [{ user_id: "fixture", nickname: "Fixture peer" }], loadingContacts: false });
  mountChat(<ContactsSurface />);
} };
function mountChat(surface: React.ReactNode) {
  root.render(<MemoryRouter><ChatStyleScope><div className="jw-im-root tyn-root">{surface}</div></ChatStyleScope></MemoryRouter>);
}
Object.assign(window, { distributionFixture: data });
root.render(<MeetingWhiteboard ref={handle} initialScene={initialScene} onSceneChange={() => {}} theme="light" />);
