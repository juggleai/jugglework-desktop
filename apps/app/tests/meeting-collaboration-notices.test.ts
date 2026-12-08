import { afterAll, expect, mock, test } from "bun:test";

type Listener = (message: unknown) => void;
const listeners = new Set<Listener>();
mock.module("../src/react-app/domains/jugglechat/runtime", () => ({
  juggleChatRuntime: {
    subscribe(_event: string, listener: Listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  },
}));
afterAll(() => mock.restore());

const { subscribeMeetingCollabNotices } = await import("../src/react-app/domains/meeting/collaboration/notices");

const deliver = (message: unknown) => { for (const listener of [...listeners]) listener(message); };
const notice = { schemaVersion: 1, kind: "annotation", meetingId: "m1", resourceId: "src1", epoch: "ep1", revision: 4 };
const message = (overrides: Record<string, unknown> = {}) => ({
  conversationType: 3, conversationId: "room-1", name: "jw:meeting-collab", content: notice, ...overrides,
});

test("delivers only valid collaboration notices from this meeting's chatroom", () => {
  const received: unknown[] = [];
  const stop = subscribeMeetingCollabNotices("room-1", "m1", value => received.push(value));
  deliver(message());
  for (const other of [
    message({ conversationId: "room-2" }),
    message({ conversationType: 1 }),
    message({ name: "jw:meeting-sync" }),
    message({ name: "jw:meeting-chat" }),
    message({ content: { ...notice, meetingId: "m2" } }),
    message({ content: { ...notice, extra: "field" } }),
    message({ content: { ...notice, elements: [{ id: "x" }] } }),
    message({ content: "not an object" }),
  ]) deliver(other);
  expect(received).toEqual([notice]);
  stop();
  deliver(message());
  expect(received.length).toBe(1);
  expect(listeners.size).toBe(0);
});

test("a listener error does not break other subscribers", () => {
  const received: unknown[] = [];
  const stopThrowing = subscribeMeetingCollabNotices("room-1", "m1", () => { throw new Error("boom"); });
  const stop = subscribeMeetingCollabNotices("room-1", "m1", value => received.push(value));
  expect(() => deliver(message())).not.toThrow();
  expect(received.length).toBe(1);
  stopThrowing();
  stop();
});
