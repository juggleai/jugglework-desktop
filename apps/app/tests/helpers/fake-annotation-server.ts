// In-memory authoritative annotation server for multi-session tests.
// Implements the subset of the contract the Desktop slice uses: create, list,
// snapshot, events, operations (add, delete, undo of the author's newest
// entry, owner clear), control (permissions, pause, resume, close, presented)
// and lease. It is a test double, not proof of the real server's behavior.
import type {
  AnnotationElement, AnnotationEvent, AnnotationPayload, AnnotationSnapshot, AnnotationSourceKey,
  AnnotationSourceSummary, AnnotationUndoEntry, MeetingCollabNotice,
} from "@jugglework/types/meeting-annotation";
import { AnnotationTransportError, type AnnotationTransport } from "../../src/react-app/domains/meeting/collaboration/transport";

type Source = {
  key: AnnotationSourceKey; ownerUserId: string; ownerSessionId: string; kind: "screen" | "window"; width: number; height: number;
  revision: number; permissionVersion: number; participantsAllowed: boolean; status: "active" | "paused" | "closed";
  clearRevision: number; presentedRevision: number; elements: AnnotationElement[]; events: AnnotationEvent[];
  undo: Map<string, AnnotationUndoEntry[]>; actorSeq: Map<string, number>;
};

export function createFakeAnnotationServer(meetingId: string, options: { hostSessionId?: string } = {}) {
  const sources: Source[] = [];
  const listeners = new Set<(notice: MeetingCollabNotice) => void>();
  const presentedCalls: Array<{ sessionId: string; revision: number }> = [];
  let epochs = 0;
  let dropping = false;

  const find = (key: AnnotationSourceKey) => {
    const source = sources.find(s => s.key.sourceId === key.sourceId && s.key.sourceEpoch === key.sourceEpoch && s.key.meetingId === key.meetingId);
    if (!source) throw new AnnotationTransportError(404, "not_found");
    return source;
  };
  const snapshot = (s: Source, sessionId: string): AnnotationSnapshot => ({
    ...s.key, revision: s.revision, permissionVersion: s.permissionVersion, participantsAllowed: s.participantsAllowed, status: s.status,
    clearRevision: s.clearRevision, presentedRevision: s.presentedRevision, ownerUserId: s.ownerUserId, ownerSessionId: s.ownerSessionId,
    kind: s.kind, width: s.width, height: s.height, elements: [...s.elements], myUndo: [...(s.undo.get(sessionId) ?? [])],
    myActorSeq: s.actorSeq.get(sessionId) ?? 0,
  });
  const commit = (s: Source, actor: { userId: string; sessionId: string }, opId: string, payload: AnnotationPayload) => {
    s.revision++;
    const event: AnnotationEvent = { ...s.key, revision: s.revision, actorUserId: actor.userId, actorSessionId: actor.sessionId, opId, payload };
    s.events.push(event);
    const notice: MeetingCollabNotice = { schemaVersion: 1, kind: "annotation", meetingId, resourceId: s.key.sourceId, epoch: s.key.sourceEpoch, revision: s.revision };
    // IM command messages are delivered asynchronously and never to the sender (0005 C).
    if (!dropping) queueMicrotask(() => { for (const listener of listeners) listener(notice); });
    return event;
  };

  function transportFor(actor: { userId: string; sessionId: string }): AnnotationTransport {
    let disposed = false;
    const guard = () => { if (disposed) throw new AnnotationTransportError(0, "disposed"); };
    return {
      async capabilities() { return { enabled: true, leaseTtlMs: 15_000 }; },
      async createSource(_meeting, input) {
        guard();
        if (sources.some(s => s.key.sourceId === input.sourceId && s.status !== "closed")) throw new AnnotationTransportError(409, "meeting_changed");
        const source: Source = {
          key: { schemaVersion: 1, meetingId, sourceId: input.sourceId, sourceEpoch: `ep${++epochs}` },
          ownerUserId: actor.userId, ownerSessionId: actor.sessionId, kind: input.kind, width: input.width, height: input.height,
          revision: 0, permissionVersion: 1, participantsAllowed: false, status: "active", clearRevision: 0, presentedRevision: 0,
          elements: [], events: [], undo: new Map(), actorSeq: new Map(),
        };
        sources.push(source);
        return snapshot(source, actor.sessionId);
      },
      async listSources() {
        guard();
        return sources.filter(s => s.status !== "closed").map((s): AnnotationSourceSummary => ({
          ...s.key, revision: s.revision, permissionVersion: s.permissionVersion, participantsAllowed: s.participantsAllowed, status: s.status,
          ownerUserId: s.ownerUserId, ownerSessionId: s.ownerSessionId, kind: s.kind, width: s.width, height: s.height,
        }));
      },
      async snapshot(key) { guard(); return snapshot(find(key), actor.sessionId); },
      async events(key, after) {
        guard();
        const s = find(key);
        if (after > s.revision) throw new AnnotationTransportError(409, "snapshot_required");
        const events = s.events.filter(e => e.revision > after);
        return { events, throughRevision: s.revision, hasMore: false };
      },
      async submit(key, input) {
        guard();
        const s = find(key);
        if (s.status === "closed") throw new AnnotationTransportError(410, "source_closed");
        if (s.status !== "active") throw new AnnotationTransportError(409, "meeting_changed");
        const owner = actor.sessionId === s.ownerSessionId;
        if (!owner && !s.participantsAllowed) throw new AnnotationTransportError(403, "forbidden");
        if (input.permissionVersion !== s.permissionVersion) throw new AnnotationTransportError(409, "permission_changed");
        const seq = s.actorSeq.get(actor.sessionId) ?? 0;
        if (input.actorSeq !== seq + 1) throw new AnnotationTransportError(409, "sequence_gap");
        const op = input.operation;
        const stack = s.undo.get(actor.sessionId) ?? [];
        let payload: AnnotationPayload;
        let entry: AnnotationUndoEntry | null = null;
        if (op.type === "add") {
          if (s.elements.some(e => e.id === op.element.id)) throw new AnnotationTransportError(409, "idempotency_conflict");
          const element = { ...op.element, authorUserId: actor.userId, authorSessionId: actor.sessionId, createdRevision: s.revision + 1 } as AnnotationElement;
          s.elements = [...s.elements, element];
          payload = { type: "add", element };
          entry = { opId: input.opId, revision: s.revision + 1, addedIds: [element.id], deletedElements: [] };
        } else if (op.type === "delete") {
          const targets = s.elements.filter(e => op.elementIds.includes(e.id));
          if (targets.length !== op.elementIds.length || targets.some(e => e.authorSessionId !== actor.sessionId)) throw new AnnotationTransportError(403, "forbidden");
          s.elements = s.elements.filter(e => !op.elementIds.includes(e.id));
          payload = { type: "delete", elementIds: op.elementIds, deletedElements: targets };
          entry = { opId: input.opId, revision: s.revision + 1, addedIds: [], deletedElements: targets };
        } else if (op.type === "undo") {
          const top = stack.at(-1);
          if (!top || top.opId !== op.targetOpId) throw new AnnotationTransportError(409, "meeting_changed");
          const removeIds = top.addedIds.filter(id => s.elements.some(e => e.id === id));
          s.elements = [...s.elements.filter(e => !removeIds.includes(e.id)), ...top.deletedElements];
          payload = { type: "undo", targetOpId: op.targetOpId, removeIds, restoreElements: top.deletedElements };
          s.undo.set(actor.sessionId, stack.slice(0, -1));
        } else {
          if (!owner) throw new AnnotationTransportError(403, "forbidden");
          s.elements = [];
          s.clearRevision = s.revision + 1;
          s.undo.clear();
          payload = { type: "clear" };
        }
        if (entry) s.undo.set(actor.sessionId, [...stack, entry]);
        s.actorSeq.set(actor.sessionId, input.actorSeq);
        return commit(s, actor, input.opId, payload);
      },
      async control(key, input) {
        guard();
        const s = find(key);
        if (input.action === "presented") {
          presentedCalls.push({ sessionId: actor.sessionId, revision: input.revision });
          s.presentedRevision = Math.max(s.presentedRevision, input.revision);
          return snapshot(s, actor.sessionId);
        }
        // The meeting host may only close, with reason "host".
        const host = actor.sessionId === options.hostSessionId && input.action === "close" && input.reason === "host";
        if (actor.sessionId !== s.ownerSessionId && !host) throw new AnnotationTransportError(403, "forbidden");
        if (input.action === "permissions") {
          s.permissionVersion++;
          s.participantsAllowed = input.participantsAllowed;
          commit(s, actor, input.requestId, { type: "permissions", permissionVersion: s.permissionVersion, participantsAllowed: s.participantsAllowed });
        } else if (input.action === "pause") {
          s.status = "paused";
          commit(s, actor, input.requestId, { type: "pause", reason: input.reason });
        } else if (input.action === "resume") {
          s.status = "active";
          commit(s, actor, input.requestId, { type: "resume" });
        } else {
          s.status = "closed";
          commit(s, actor, input.requestId, { type: "close", reason: input.reason });
        }
        return snapshot(s, actor.sessionId);
      },
      async renewLease(key) { guard(); find(key); },
      dispose() { disposed = true; },
    };
  }

  return {
    transportFor,
    /** Simulates lost IM notices (the 2 s poll is the only remaining path). */
    dropNotices(value: boolean) { dropping = value; },
    /** The meeting host closes the open source (reason "host"); the host is not its owner. */
    hostClose() {
      const s = sources.find(x => x.status !== "closed");
      if (!s) return;
      s.status = "closed";
      commit(s, { userId: "host", sessionId: "sess-host" }, `host-${s.revision + 1}`, { type: "close", reason: "host" });
    },
    subscribe(listener: (notice: MeetingCollabNotice) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    presentedCalls,
    scene: (sourceId?: string) => {
      const s = sources.find(x => x.status !== "closed" && (!sourceId || x.key.sourceId === sourceId));
      return s ? s.elements.map(e => e.id) : [];
    },
  };
}
