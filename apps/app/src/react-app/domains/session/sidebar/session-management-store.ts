/**
 * Zustand store for session management primitives (pin, manual order, custom
 * group mirror + expanded state). Persisted to localStorage via
 * zustand/middleware/persist.
 *
 * Archive is server-side (OpenCode session.time.archived). Session groups are
 * synced server-side; this store keeps a local optimistic mirror plus UI-only
 * collapsed state. Components import it directly with selectors, avoiding
 * context/prop drilling.
 */
import { useMemo } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export type SessionGroupDefinition = {
  id: string;
  label: string;
};

export type WorkspaceGroupState = {
  groups: SessionGroupDefinition[];
  assignments: Record<string, string>;
  collapsedGroupIds?: string[];
};

export type SessionGroupServerState = {
  groups: SessionGroupDefinition[];
  assignments: Record<string, string>;
};

type SessionGroupSyncHandler = {
  createGroup: (workspaceId: string, group: SessionGroupDefinition) => Promise<SessionGroupServerState | null>;
  assignGroup: (workspaceId: string, sessionId: string, groupId: string | null) => Promise<SessionGroupServerState | null>;
  reorderGroups: (workspaceId: string, groupIds: string[]) => Promise<SessionGroupServerState | null>;
  renameGroup: (workspaceId: string, groupId: string, label: string) => Promise<SessionGroupServerState | null>;
  removeGroup: (
    workspaceId: string,
    groupId: string,
    destinationGroupId: string | null,
  ) => Promise<SessionGroupServerState | null>;
};

type SessionGroupMutationSuccess = {
  version: number;
  state: SessionGroupServerState;
};

type SessionGroupDeferredServerSync = {
  version: number;
  state: SessionGroupServerState;
};

type SessionGroupSyncStatus = {
  nextMutationVersion: number;
  nextServerSyncVersion: number;
  pendingMutations: number;
  lastAppliedMutationVersion: number;
  latestMutationSuccess?: SessionGroupMutationSuccess;
  deferredServerSync?: SessionGroupDeferredServerSync;
};

/**
 * Pins are owned by the workspace's local server (`/workspace/:id/session-pins`).
 * The store mirrors them per workspace, newest pin first.
 */
export type SessionPinEntry = { sessionId: string; pinnedAt: number };

type SessionPinSyncHandler = {
  setPinned: (workspaceId: string, sessionId: string, pinned: boolean) => Promise<SessionPinEntry[] | null>;
};

type SessionManagementState = {
  /** Kept with the imported settings so clearing a pin/archive survives reloads. */
  gameImports?: Record<string, { sessions: string[]; archived: Record<string, number> }>;
  /**
   * Local-only pins. The main sidebar store no longer writes here once server
   * pins are wired (they are migrated once, then cleared); JuggleGame stores
   * still use it because their sessions are not tied to a server workspace.
   */
  pinnedIds: string[];
  /** Server-backed pins per workspace, newest first. */
  pinsByWorkspace: Record<string, SessionPinEntry[]>;
  orderByWorkspace: Record<string, string[]>;
  groupsByWorkspace: Record<string, WorkspaceGroupState>;
};

type SessionManagementActions = {
  /**
   * Pin or unpin a session. With a workspace and a wired server handler this is
   * an optimistic server write; otherwise it toggles the local-only pin list.
   */
  togglePin: (sessionId: string, workspaceId?: string) => void;
  replaceWorkspacePins: (workspaceId: string, pins: SessionPinEntry[]) => void;
  reorderSessions: (workspaceId: string, sessionIds: string[]) => void;
  assignGroup: (workspaceId: string, sessionId: string, groupId: string | null) => void;
  createGroup: (workspaceId: string, label: string) => void;
  renameGroup: (workspaceId: string, groupId: string, label: string) => void;
  reorderGroups: (workspaceId: string, groupIds: string[]) => void;
  toggleGroupExpanded: (workspaceId: string, groupId: string) => void;
  replaceWorkspaceGroups: (workspaceId: string, state: SessionGroupServerState) => void;
  /** Remove a group definition and move its sessions to another group or ungrouped. */
  removeGroup: (workspaceId: string, groupId: string, destinationGroupId?: string | null) => void;
  forgetWorkspace: (workspaceId: string) => void;
};

type SessionManagementStore = SessionManagementState & SessionManagementActions;

const EMPTY_GROUP_STATE: WorkspaceGroupState = { groups: [], assignments: {} };

let sessionGroupSyncHandler: SessionGroupSyncHandler | null = null;
const sessionGroupSyncStatusByWorkspace: Record<string, SessionGroupSyncStatus> = {};

export function setSessionGroupSyncHandler(handler: SessionGroupSyncHandler | null): void {
  sessionGroupSyncHandler = handler;
}

let sessionPinSyncHandler: SessionPinSyncHandler | null = null;
/** Pending pin writes per workspace; server reads wait until they settle. */
const pendingPinWritesByWorkspace: Record<string, number> = {};
const deferredPinStateByWorkspace: Record<string, SessionPinEntry[] | undefined> = {};

export function setSessionPinSyncHandler(handler: SessionPinSyncHandler | null): void {
  sessionPinSyncHandler = handler;
}

/** Apply a server pin read unless a local write is still in flight. */
export function applySessionPinServerState(workspaceId: string, pins: SessionPinEntry[]): void {
  if ((pendingPinWritesByWorkspace[workspaceId] ?? 0) > 0) {
    deferredPinStateByWorkspace[workspaceId] = pins;
    return;
  }
  useSessionManagementStore.getState().replaceWorkspacePins(workspaceId, pins);
}

function finishPinWrite(
  workspaceId: string,
  serverIds: SessionPinEntry[] | null,
  rollback: () => void,
): void {
  pendingPinWritesByWorkspace[workspaceId] = Math.max(0, (pendingPinWritesByWorkspace[workspaceId] ?? 1) - 1);
  if ((pendingPinWritesByWorkspace[workspaceId] ?? 0) > 0) {
    if (serverIds) deferredPinStateByWorkspace[workspaceId] = serverIds;
    return;
  }
  const latest = serverIds ?? deferredPinStateByWorkspace[workspaceId];
  deferredPinStateByWorkspace[workspaceId] = undefined;
  if (latest) {
    useSessionManagementStore.getState().replaceWorkspacePins(workspaceId, latest);
  } else {
    rollback();
  }
}

function syncStatus(workspaceId: string): SessionGroupSyncStatus {
  sessionGroupSyncStatusByWorkspace[workspaceId] ??= {
    nextMutationVersion: 0,
    nextServerSyncVersion: 0,
    pendingMutations: 0,
    lastAppliedMutationVersion: 0,
  };
  return sessionGroupSyncStatusByWorkspace[workspaceId];
}

function beginSessionGroupMutation(workspaceId: string): number {
  const status = syncStatus(workspaceId);
  status.nextMutationVersion += 1;
  status.pendingMutations += 1;
  return status.nextMutationVersion;
}

export function beginSessionGroupServerSync(workspaceId: string): number {
  const status = syncStatus(workspaceId);
  status.nextServerSyncVersion += 1;
  return status.nextServerSyncVersion;
}

export function applySessionGroupServerState(
  workspaceId: string,
  state: SessionGroupServerState | null,
  version: number,
): void {
  if (!state) return;
  const status = syncStatus(workspaceId);
  if (version !== status.nextServerSyncVersion) return;
  if (status.pendingMutations > 0) {
    status.deferredServerSync = { version, state };
    return;
  }
  useSessionManagementStore.getState().replaceWorkspaceGroups(workspaceId, state);
}

function completeSessionGroupMutation(
  workspaceId: string,
  version: number,
  state: SessionGroupServerState | null,
): void {
  const status = syncStatus(workspaceId);
  status.pendingMutations = Math.max(0, status.pendingMutations - 1);
  if (state && version > (status.latestMutationSuccess?.version ?? 0)) {
    status.latestMutationSuccess = { version, state };
  }
  if (status.pendingMutations > 0) return;

  const success = status.latestMutationSuccess;
  if (success && success.version > status.lastAppliedMutationVersion) {
    status.lastAppliedMutationVersion = success.version;
    status.deferredServerSync = undefined;
    useSessionManagementStore.getState().replaceWorkspaceGroups(workspaceId, success.state);
    return;
  }

  const deferred = status.deferredServerSync;
  if (!deferred) return;
  status.deferredServerSync = undefined;
  useSessionManagementStore.getState().replaceWorkspaceGroups(workspaceId, deferred.state);
}

function reportSyncError(error: unknown): void {
  console.warn("[session-groups] server sync failed", error);
}

function syncServerState(request: Promise<SessionGroupServerState | null> | undefined, workspaceId: string): void {
  if (!request) return;
  const version = beginSessionGroupMutation(workspaceId);
  void request
    .then((state) => completeSessionGroupMutation(workspaceId, version, state))
    .catch((error) => {
      completeSessionGroupMutation(workspaceId, version, null);
      reportSyncError(error);
    });
}

export const createSessionManagementStore = (storageKey: string, initialPins: string[] = []) => create<SessionManagementStore>()(
  persist(
    (set, get) => ({
      pinnedIds: initialPins,
      pinsByWorkspace: {},
      orderByWorkspace: {},
      groupsByWorkspace: {},

      togglePin: (sessionId, workspaceId) => {
        const handler = storageKey === "jugglework.react.sessionManagement" ? sessionPinSyncHandler : null;
        const serverPinned = workspaceId
          ? (get().pinsByWorkspace[workspaceId] ?? []).some((pin) => pin.sessionId === sessionId)
          : false;
        // A legacy local pin that has not been migrated yet is unpinned locally.
        if (!workspaceId || !handler || (!serverPinned && get().pinnedIds.includes(sessionId))) {
          set((state) => {
            const idx = state.pinnedIds.indexOf(sessionId);
            return {
              pinnedIds:
                idx >= 0
                  ? state.pinnedIds.filter((id) => id !== sessionId)
                  : [...state.pinnedIds, sessionId],
            };
          });
          return;
        }
        const before = get().pinsByWorkspace[workspaceId] ?? [];
        const existing = before.find((pin) => pin.sessionId === sessionId);
        const pinned = !existing;
        // Newest pin first, matching the server order.
        const optimistic = pinned
          ? [{ sessionId, pinnedAt: Date.now() }, ...before]
          : before.filter((pin) => pin.sessionId !== sessionId);
        set((state) => ({
          pinsByWorkspace: { ...state.pinsByWorkspace, [workspaceId]: optimistic },
        }));
        pendingPinWritesByWorkspace[workspaceId] = (pendingPinWritesByWorkspace[workspaceId] ?? 0) + 1;
        const rollback = () => set((state) => {
          const current = state.pinsByWorkspace[workspaceId] ?? [];
          const restored = pinned
            ? current.filter((pin) => pin.sessionId !== sessionId)
            : current.some((pin) => pin.sessionId === sessionId)
              ? current
              : [...current, existing!].sort((a, b) => b.pinnedAt - a.pinnedAt);
          return { pinsByWorkspace: { ...state.pinsByWorkspace, [workspaceId]: restored } };
        });
        void handler.setPinned(workspaceId, sessionId, pinned).then(
          (ids) => finishPinWrite(workspaceId, ids, rollback),
          (error) => {
            console.warn("[session-pins] server sync failed", error);
            finishPinWrite(workspaceId, null, rollback);
          },
        );
      },

      replaceWorkspacePins: (workspaceId, pins) =>
        set((state) => {
          const current = state.pinsByWorkspace[workspaceId];
          if (current && current.length === pins.length && current.every((pin, index) =>
            pin.sessionId === pins[index]!.sessionId && pin.pinnedAt === pins[index]!.pinnedAt)) {
            return state;
          }
          return { pinsByWorkspace: { ...state.pinsByWorkspace, [workspaceId]: pins.map((pin) => ({ ...pin })) } };
        }),

      reorderSessions: (workspaceId, sessionIds) =>
        set((state) => ({
          orderByWorkspace: { ...state.orderByWorkspace, [workspaceId]: sessionIds },
        })),

      assignGroup: (workspaceId, sessionId, groupId) => {
        set((state) => {
          const ws = state.groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE;
          const assignments = { ...ws.assignments };
          if (groupId && ws.groups.some((g) => g.id === groupId)) {
            assignments[sessionId] = groupId;
          } else {
            delete assignments[sessionId];
          }
          return {
            groupsByWorkspace: {
              ...state.groupsByWorkspace,
              [workspaceId]: { ...ws, assignments },
            },
          };
        });
        syncServerState(
          storageKey === "jugglework.react.sessionManagement" ? sessionGroupSyncHandler?.assignGroup(workspaceId, sessionId, groupId) : undefined,
          workspaceId,
        );
      },

      createGroup: (workspaceId, label) => {
        const id = `grp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const group = { id, label };
        set((state) => {
          const ws = state.groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE;
          return {
            groupsByWorkspace: {
              ...state.groupsByWorkspace,
              [workspaceId]: { ...ws, groups: [...ws.groups, group] },
            },
          };
        });
        if (storageKey === "jugglework.react.sessionManagement") syncServerState(sessionGroupSyncHandler?.createGroup(workspaceId, group), workspaceId);
      },

      renameGroup: (workspaceId, groupId, label) => {
        set((state) => {
          const ws = state.groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE;
          return {
            groupsByWorkspace: {
              ...state.groupsByWorkspace,
              [workspaceId]: {
                ...ws,
                groups: ws.groups.map((group) => group.id === groupId ? { ...group, label } : group),
              },
            },
          };
        });
        if (storageKey === "jugglework.react.sessionManagement") syncServerState(sessionGroupSyncHandler?.renameGroup(workspaceId, groupId, label), workspaceId);
      },

      reorderGroups: (workspaceId, groupIds) => {
        set((state) => {
          const ws = state.groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE;
          const byId = new Map(ws.groups.map((group) => [group.id, group]));
          const used = new Set<string>();
          const groups: SessionGroupDefinition[] = [];
          for (const id of groupIds) {
            const group = byId.get(id);
            if (!group || used.has(id)) continue;
            groups.push(group);
            used.add(id);
          }
          for (const group of ws.groups) {
            if (!used.has(group.id)) groups.push(group);
          }
          return {
            groupsByWorkspace: {
              ...state.groupsByWorkspace,
              [workspaceId]: { ...ws, groups },
            },
          };
        });
        if (storageKey === "jugglework.react.sessionManagement") syncServerState(sessionGroupSyncHandler?.reorderGroups(workspaceId, groupIds), workspaceId);
      },

      toggleGroupExpanded: (workspaceId, groupId) =>
        set((state) => {
          const ws = state.groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE;
          const collapsed = new Set(ws.collapsedGroupIds ?? []);
          if (collapsed.has(groupId)) {
            collapsed.delete(groupId);
          } else {
            collapsed.add(groupId);
          }
          return {
            groupsByWorkspace: {
              ...state.groupsByWorkspace,
              [workspaceId]: { ...ws, collapsedGroupIds: [...collapsed] },
            },
          };
        }),

      replaceWorkspaceGroups: (workspaceId, serverState) =>
        set((state) => {
          const ws = state.groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE;
          const knownGroupIds = new Set(serverState.groups.map((group) => group.id));
          const collapsedGroupIds = (ws.collapsedGroupIds ?? []).filter(
            (id) => id === "__jugglework_ungrouped" || knownGroupIds.has(id),
          );
          return {
            groupsByWorkspace: {
              ...state.groupsByWorkspace,
              [workspaceId]: {
                groups: serverState.groups,
                assignments: serverState.assignments,
                collapsedGroupIds,
              },
            },
          };
        }),

      removeGroup: (workspaceId, groupId, destinationGroupId = null) => {
        const ws = get().groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE;
        const validDestinationGroupId = destinationGroupId && ws.groups.some(
          (group) => group.id === destinationGroupId && group.id !== groupId,
        ) ? destinationGroupId : null;
        const sessionIds = Object.entries(ws.assignments)
          .filter(([, assignedGroupId]) => assignedGroupId === groupId)
          .map(([sessionId]) => sessionId);
        set((state) => {
          const ws = state.groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE;
          const groups = ws.groups.filter((g) => g.id !== groupId);
          const assignments = { ...ws.assignments };
          for (const sessionId of sessionIds) {
            if (validDestinationGroupId) {
              assignments[sessionId] = validDestinationGroupId;
            } else {
              delete assignments[sessionId];
            }
          }
          const collapsedGroupIds = (ws.collapsedGroupIds ?? []).filter((id) => id !== groupId);
          return {
            groupsByWorkspace: {
              ...state.groupsByWorkspace,
              [workspaceId]: { groups, assignments, collapsedGroupIds },
            },
          };
        });
        if (storageKey === "jugglework.react.sessionManagement") syncServerState(
          sessionGroupSyncHandler?.removeGroup(
            workspaceId,
            groupId,
            validDestinationGroupId,
          ),
          workspaceId,
        );
      },

      forgetWorkspace: (workspaceId) =>
        set((state) => {
          const { [workspaceId]: _o, ...orderRest } = state.orderByWorkspace;
          const { [workspaceId]: _g, ...groupsRest } = state.groupsByWorkspace;
          const { [workspaceId]: _p, ...pinsRest } = state.pinsByWorkspace;
          return { orderByWorkspace: orderRest, groupsByWorkspace: groupsRest, pinsByWorkspace: pinsRest };
        }),
    }),
    {
      name: storageKey,
      storage: createJSONStorage(() => localStorage),
    },
  ),
);

// ---------------------------------------------------------------------------
// Selectors (keep render-stable references via shallow selectors)
// ---------------------------------------------------------------------------

export const useSessionManagementStore = createSessionManagementStore("jugglework.react.sessionManagement");
const EMPTY_PINNED = new Set<string>();
const EMPTY_ORDER: string[] = [];

const EMPTY_PINS_BY_WORKSPACE: Record<string, SessionPinEntry[]> = {};

/**
 * All pinned session IDs in display order: server pins across workspaces,
 * oldest pin first (the sidebar's historical order), then any local-only pins.
 */
export function orderedPinnedSessionIds(
  state: Pick<SessionManagementState, "pinnedIds" | "pinsByWorkspace">,
): string[] {
  const serverPins = Object.values(state.pinsByWorkspace ?? EMPTY_PINS_BY_WORKSPACE)
    .flat()
    .sort((a, b) => a.pinnedAt - b.pinnedAt || a.sessionId.localeCompare(b.sessionId));
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const id of [...serverPins.map((pin) => pin.sessionId), ...state.pinnedIds]) {
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function usePinnedSessionList(useStore = useSessionManagementStore): string[] {
  const local = useStore((s) => s.pinnedIds);
  const byWorkspace = useStore((s) => s.pinsByWorkspace ?? EMPTY_PINS_BY_WORKSPACE);
  return useMemo(() => orderedPinnedSessionIds({ pinnedIds: local, pinsByWorkspace: byWorkspace }), [byWorkspace, local]);
}

export function usePinnedSessionIds(useStore = useSessionManagementStore): Set<string> {
  const ids = usePinnedSessionList(useStore);
  // Consumers only need membership checks so Set is ideal.
  return useMemo(() => (ids.length ? new Set(ids) : EMPTY_PINNED), [ids]);
}

export function useSessionOrder(workspaceId: string, useStore = useSessionManagementStore): string[] {
  return useStore((s) => s.orderByWorkspace[workspaceId] ?? EMPTY_ORDER);
}

export function useWorkspaceGroups(workspaceId: string, useStore = useSessionManagementStore): WorkspaceGroupState {
  return useStore((s) => s.groupsByWorkspace[workspaceId] ?? EMPTY_GROUP_STATE);
}
