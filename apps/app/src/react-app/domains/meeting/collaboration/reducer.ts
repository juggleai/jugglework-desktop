// Multi-author annotation state for one source epoch.
// The server is authoritative: it orders operations and expands undo into
// concrete removals and restores. This reducer only applies those expanded
// events in revision order; it never decides permissions or computes undo.
import type {
  AnnotationElement, AnnotationEvent, AnnotationSnapshot, AnnotationSourceKey, AnnotationUndoEntry,
} from "@jugglework/types/meeting-annotation";
import { MEETING_ANNOTATION_LIMITS } from "@jugglework/types/meeting-annotation";

export type CollabState = {
  readonly key: AnnotationSourceKey;
  readonly revision: number;
  readonly status: "active" | "paused" | "closed";
  /** Set by a close event: why the source ended (e.g. "host", "lease-expired"). */
  readonly closeReason?: string;
  readonly permissionVersion: number;
  readonly participantsAllowed: boolean;
  readonly clearRevision: number;
  /**
   * The highest revision the sharer reported as drawn into the shared video. It comes only from
   * snapshots (a report is not an event and takes no revision), so it can lag the real value.
   */
  readonly presentedRevision: number;
  /** Insertion order: restored elements move to the end. */
  readonly elements: readonly AnnotationElement[];
  /** Only the local session's undo stack; other authors' undos arrive as expanded events. */
  readonly myUndo: readonly AnnotationUndoEntry[];
  readonly selfSessionId: string;
};

/**
 * - `gap`: the event cannot be applied in order, or references elements this
 *   state does not have. Either way local state has diverged; refetch a snapshot.
 * - `closed`: the source is closed and accepts no further events.
 */
export type ApplyResult = { kind: "applied" | "duplicate" | "gap" | "wrong-source" | "closed"; state: CollabState };

const sameSource = (a: AnnotationSourceKey, b: AnnotationSourceKey) =>
  a.schemaVersion === b.schemaVersion && a.meetingId === b.meetingId && a.sourceId === b.sourceId && a.sourceEpoch === b.sourceEpoch;

export function createCollabState(snapshot: AnnotationSnapshot, selfSessionId: string): CollabState {
  return {
    key: { schemaVersion: snapshot.schemaVersion, meetingId: snapshot.meetingId, sourceId: snapshot.sourceId, sourceEpoch: snapshot.sourceEpoch },
    revision: snapshot.revision,
    status: snapshot.status,
    permissionVersion: snapshot.permissionVersion,
    participantsAllowed: snapshot.participantsAllowed,
    clearRevision: snapshot.clearRevision,
    presentedRevision: snapshot.presentedRevision,
    // Safe to share: this module never mutates arrays, it always builds new ones.
    elements: snapshot.elements,
    myUndo: snapshot.myUndo,
    selfSessionId,
  };
}

export function canUndo(state: CollabState) {
  return state.status !== "closed" && state.myUndo.length > 0;
}

function pushUndo(stack: readonly AnnotationUndoEntry[], entry: AnnotationUndoEntry) {
  const next = [...stack, entry];
  return next.slice(Math.max(0, next.length - MEETING_ANNOTATION_LIMITS.undoPerActor));
}

export function applyCollabEvent(state: CollabState, event: AnnotationEvent): ApplyResult {
  if (!sameSource(state.key, event)) return { kind: "wrong-source", state };
  if (state.status === "closed") return { kind: "closed", state };
  if (event.revision <= state.revision) return { kind: "duplicate", state };
  if (event.revision !== state.revision + 1) return { kind: "gap", state };

  const gap: ApplyResult = { kind: "gap", state };
  const own = event.actorSessionId === state.selfSessionId;
  const present = new Set(state.elements.map(element => element.id));
  const advance = (changes: Partial<CollabState>): ApplyResult =>
    ({ kind: "applied", state: { ...state, ...changes, revision: event.revision } });
  const payload = event.payload;

  switch (payload.type) {
    case "add": {
      if (present.has(payload.element.id)) return gap;
      return advance({
        elements: [...state.elements, payload.element],
        myUndo: own ? pushUndo(state.myUndo, { opId: event.opId, revision: event.revision, addedIds: [payload.element.id], deletedElements: [] }) : state.myUndo,
      });
    }
    case "delete": {
      if (!payload.elementIds.every(id => present.has(id))) return gap;
      const removed = new Set(payload.elementIds);
      return advance({
        elements: state.elements.filter(element => !removed.has(element.id)),
        myUndo: own ? pushUndo(state.myUndo, { opId: event.opId, revision: event.revision, addedIds: [], deletedElements: payload.deletedElements }) : state.myUndo,
      });
    }
    case "undo": {
      if (!payload.removeIds.every(id => present.has(id))) return gap;
      const removed = new Set(payload.removeIds);
      const kept = state.elements.filter(element => !removed.has(element.id));
      const keptIds = new Set(kept.map(element => element.id));
      if (payload.restoreElements.some(element => keptIds.has(element.id))) return gap;
      // The server only accepts undo of the author's newest entry, so the local
      // stack drops entries up to and including the target.
      const index = own ? state.myUndo.findIndex(entry => entry.opId === payload.targetOpId) : -1;
      return advance({
        elements: [...kept, ...payload.restoreElements],
        myUndo: index >= 0 ? state.myUndo.slice(0, index) : state.myUndo,
      });
    }
    case "clear":
      return advance({ elements: [], myUndo: [], clearRevision: event.revision });
    case "permissions":
      return advance({ permissionVersion: payload.permissionVersion, participantsAllowed: payload.participantsAllowed });
    case "pause":
      return advance({ status: "paused" });
    case "resume":
      return advance({ status: "active" });
    case "close":
      return advance({ status: "closed", closeReason: payload.reason });
  }
}
