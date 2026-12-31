import { beforeEach, describe, expect, test } from "bun:test";

import {
  applySessionPinServerState,
  orderedPinnedSessionIds,
  setSessionPinSyncHandler,
  useSessionManagementStore,
  type SessionPinEntry,
} from "../src/react-app/domains/session/sidebar/session-management-store";

const workspaceId = "workspace-1";

function resetStore() {
  useSessionManagementStore.setState({
    pinnedIds: [],
    orderByWorkspace: {},
    groupsByWorkspace: {
      [workspaceId]: {
        groups: [
          { id: "group-a", label: "Alpha" },
          { id: "group-b", label: "Beta" },
        ],
        assignments: {
          "session-1": "group-a",
          "session-2": "group-a",
          "session-3": "group-b",
        },
      },
    },
  });
}

describe("session group management", () => {
  beforeEach(resetStore);

  test("renames an existing group", () => {
    useSessionManagementStore.getState().renameGroup(workspaceId, "group-a", "Renamed");

    expect(useSessionManagementStore.getState().groupsByWorkspace[workspaceId]?.groups).toEqual([
      { id: "group-a", label: "Renamed" },
      { id: "group-b", label: "Beta" },
    ]);
  });

  test("moves sessions to the selected destination before removing a group", () => {
    useSessionManagementStore.getState().removeGroup(workspaceId, "group-a", "group-b");

    const workspace = useSessionManagementStore.getState().groupsByWorkspace[workspaceId];
    expect(workspace?.groups).toEqual([{ id: "group-b", label: "Beta" }]);
    expect(workspace?.assignments).toEqual({
      "session-1": "group-b",
      "session-2": "group-b",
      "session-3": "group-b",
    });
  });

  test("moves sessions to ungrouped before removing a group", () => {
    useSessionManagementStore.getState().removeGroup(workspaceId, "group-a", null);

    expect(useSessionManagementStore.getState().groupsByWorkspace[workspaceId]?.assignments).toEqual({
      "session-3": "group-b",
    });
  });
});

describe("server-backed session pins", () => {
  beforeEach(() => {
    resetStore();
    useSessionManagementStore.setState({ pinsByWorkspace: {} });
    setSessionPinSyncHandler(null);
  });

  test("pins optimistically newest first and applies the server result", async () => {
    let resolve: (value: SessionPinEntry[] | null) => void = () => {};
    setSessionPinSyncHandler({ setPinned: () => new Promise((done) => { resolve = done; }) });
    useSessionManagementStore.setState({ pinsByWorkspace: { [workspaceId]: [{ sessionId: "old", pinnedAt: 1 }] } });

    useSessionManagementStore.getState().togglePin("session-1", workspaceId);
    expect(useSessionManagementStore.getState().pinsByWorkspace[workspaceId]!.map((pin) => pin.sessionId)).toEqual(["session-1", "old"]);

    // A server read during the write is deferred, not applied over the optimistic state.
    applySessionPinServerState(workspaceId, [{ sessionId: "old", pinnedAt: 1 }]);
    expect(useSessionManagementStore.getState().pinsByWorkspace[workspaceId]!.length).toBe(2);

    resolve([{ sessionId: "session-1", pinnedAt: 5 }, { sessionId: "old", pinnedAt: 1 }]);
    await Promise.resolve();
    await Promise.resolve();
    expect(useSessionManagementStore.getState().pinsByWorkspace[workspaceId]).toEqual([
      { sessionId: "session-1", pinnedAt: 5 },
      { sessionId: "old", pinnedAt: 1 },
    ]);
    expect(useSessionManagementStore.getState().pinnedIds).toEqual([]);
  });

  test("rolls back a failed unpin", async () => {
    setSessionPinSyncHandler({ setPinned: () => Promise.reject(new Error("offline")) });
    useSessionManagementStore.setState({ pinsByWorkspace: { [workspaceId]: [{ sessionId: "session-1", pinnedAt: 3 }] } });

    useSessionManagementStore.getState().togglePin("session-1", workspaceId);
    expect(useSessionManagementStore.getState().pinsByWorkspace[workspaceId]).toEqual([]);
    await new Promise((done) => setTimeout(done, 0));
    expect(useSessionManagementStore.getState().pinsByWorkspace[workspaceId]).toEqual([{ sessionId: "session-1", pinnedAt: 3 }]);
  });

  test("keeps local-only pins when no server handler or workspace is available", () => {
    useSessionManagementStore.getState().togglePin("session-1");
    expect(useSessionManagementStore.getState().pinnedIds).toEqual(["session-1"]);

    setSessionPinSyncHandler({ setPinned: async () => [] });
    // An unmigrated legacy pin is cleared locally rather than sent to the server.
    useSessionManagementStore.getState().togglePin("session-1", workspaceId);
    expect(useSessionManagementStore.getState().pinnedIds).toEqual([]);
  });

  test("orders pins across workspaces oldest first, then local-only pins", () => {
    expect(orderedPinnedSessionIds({
      pinnedIds: ["local", "b"],
      pinsByWorkspace: {
        one: [{ sessionId: "b", pinnedAt: 9 }],
        two: [{ sessionId: "a", pinnedAt: 2 }],
      },
    })).toEqual(["a", "b", "local"]);
  });
});
