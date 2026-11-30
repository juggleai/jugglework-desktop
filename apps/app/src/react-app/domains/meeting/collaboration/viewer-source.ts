// A participant's view of the collaborative source behind one remote share.
//
// The participant never creates sources or renews leases. It finds the open
// source owned by the sharer's current participant session, follows it across
// epochs (a resize or reshare closes one epoch and opens another), and
// submits operations only while the server says participants may write.
//
// Formal ink is never drawn locally on the receiving side: it arrives in the
// video. The state exposes the scene only so the stage can drop a local
// preview once the stroke is part of the server scene.
import type {
  AnnotationOperation, AnnotationSourceKey, AnnotationSourceSummary, MeetingCollabNotice,
} from "@jugglework/types/meeting-annotation";
import type { CollabState } from "./reducer";
import { createAnnotationSession, type AnnotationClock, type AnnotationSession } from "./session";
import type { AnnotationTransport } from "./transport";
import type { SubmitResult } from "./session";

export const VIEWER_DISCOVERY_INTERVAL_MS = 3_000;

export type ViewerState =
  | { status: "none"; endedReason?: string }
  | { status: "syncing" | "ready" | "paused"; key: AnnotationSourceKey; size: { width: number; height: number }; writable: boolean;
      /** The caller has an operation of its own to undo and may write. */
      canUndo: boolean; collab: CollabState | null;
      /** Highest revision the sharer reported as drawn into the video; 0 before any report. */
      presentedRevision: number };

export type ViewerSource = {
  start(): void;
  submit(operation: AnnotationOperation): Promise<"accepted" | "rejected">;
  /** Like submit, and also returns the revision the server assigned to an accepted operation. */
  submitDetailed(operation: AnnotationOperation): Promise<SubmitResult>;
  /** Re-reads the sharer's presentedRevision; best effort, never throws. */
  refreshPresented(): Promise<void>;
  /** Undoes the caller's newest operation (the server's top of its stack). */
  undo(): Promise<"accepted" | "rejected">;
  /** Meeting host only: ends this source for everyone; the share itself continues. The server checks the role. */
  hostClose(): Promise<boolean>;
  stop(): void;
};

export function createViewerSource(input: {
  meetingId: string;
  selfSessionId: string;
  /** The remote sharer's participant identity, from the meeting snapshot. */
  owner: { userId: string; sessionId: string };
  transport(): AnnotationTransport;
  subscribeNotices(receive: (notice: MeetingCollabNotice) => void): () => void;
  onState(state: ViewerState): void;
  clock?: AnnotationClock;
  newId?: () => string;
}): ViewerSource {
  const clock: AnnotationClock = input.clock ?? {
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  let stopped = true;
  let discoveryTimer: unknown;
  let discovering = false;
  let rediscover = false;
  let unsubscribe: (() => void) | null = null;
  // Discovery uses its own transport so closing an epoch never cancels it.
  let discovery: AnnotationTransport | null = null;
  let current: { key: AnnotationSourceKey; summary: AnnotationSourceSummary; session: AnnotationSession; transport: AnnotationTransport } | null = null;
  let state: ViewerState = { status: "none" };
  let announced = false;

  const emit = (next: ViewerState) => { state = next; if (!stopped) input.onState(next); };
  const owned = (source: AnnotationSourceSummary) =>
    source.ownerUserId === input.owner.userId && source.ownerSessionId === input.owner.sessionId && source.meetingId === input.meetingId;

  function release() {
    const previous = current;
    current = null;
    previous?.session.close();
  }

  function attach(summary: AnnotationSourceSummary) {
    release();
    const key: AnnotationSourceKey = { schemaVersion: summary.schemaVersion, meetingId: summary.meetingId, sourceId: summary.sourceId, sourceEpoch: summary.sourceEpoch };
    const transport = input.transport();
    const size = { width: summary.width, height: summary.height };
    const entry = { key, summary, transport, session: null as unknown as AnnotationSession };
    entry.session = createAnnotationSession({
      key, selfSessionId: input.selfSessionId, transport, clock, ...(input.newId ? { newOpId: input.newId } : {}),
      onState(next) {
        if (stopped || current !== entry) return;
        if (next.status === "closed" || next.status === "stopped") {
          current = null;
          emit({ status: "none", ...(next.reason ? { endedReason: next.reason } : {}) });
          void discover();
          return;
        }
        const collab = next.collab;
        const writable = next.status === "ready" && !!collab && collab.status === "active" && collab.participantsAllowed;
        announced = true;
        emit({ status: next.status, key, size, writable, canUndo: writable && !!collab?.myUndo.length, collab,
          presentedRevision: collab?.presentedRevision ?? 0 });
      },
    });
    current = entry;
    void entry.session.open();
  }

  async function discover() {
    if (stopped) return;
    if (discovering) { rediscover = true; return; }
    discovering = true;
    try {
      do {
        rediscover = false;
        let sources: AnnotationSourceSummary[];
        try { sources = await discovery!.listSources(input.meetingId); }
        catch { break; }
        if (stopped) return;
        const mine = sources.filter(owned);
        // One open epoch per (meeting, sourceId) and one share per sharer; prefer the newest by revision.
        const chosen = mine.sort((a, b) => b.revision - a.revision)[0];
        if (!chosen) {
          if (current) {
            // The list drops a closed source at once. Let its session read the close
            // event first, so the end is reported with its reason; the session's
            // onState then releases it and rediscovers.
            current.session.refresh();
            continue;
          }
          // Report "none" once, including the first discovery.
          // An already reported end keeps its reason until a new source appears.
          if (state.status !== "none" || !announced) { announced = true; emit({ status: "none" }); }
          continue;
        }
        if (current && current.key.sourceId === chosen.sourceId && current.key.sourceEpoch === chosen.sourceEpoch) continue;
        attach(chosen);
      } while (rediscover && !stopped);
    } finally {
      discovering = false;
      if (!stopped) schedule();
    }
  }

  function schedule() {
    clock.clearTimeout(discoveryTimer);
    discoveryTimer = clock.setTimeout(() => void discover(), VIEWER_DISCOVERY_INTERVAL_MS);
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      discovery = input.transport();
      unsubscribe = input.subscribeNotices(notice => {
        if (stopped || notice.kind !== "annotation" || notice.meetingId !== input.meetingId) return;
        if (current && notice.resourceId === current.key.sourceId && notice.epoch === current.key.sourceEpoch) {
          current.session.receiveNotice(notice);
          return;
        }
        // Possibly a new epoch of the sharer's source.
        void discover();
      });
      void discover();
    },
    async submit(operation) { return (await this.submitDetailed(operation)).outcome; },
    async submitDetailed(operation) {
      const target = current;
      if (stopped || !target || state.status !== "ready" || !state.writable) return { outcome: "rejected" };
      return target.session.submitDetailed(operation);
    },
    async refreshPresented() {
      const target = current;
      if (stopped || !target) return;
      await target.session.refreshPresented();
    },
    undo() {
      const target = state.status === "none" ? undefined : state.collab?.myUndo.at(-1)?.opId;
      if (!target) return Promise.resolve("rejected" as const);
      return this.submit({ type: "undo", targetOpId: target });
    },
    async hostClose() {
      const target = current;
      if (stopped || !target) return false;
      try {
        await target.transport.control(target.key, { requestId: input.newId?.() ?? crypto.randomUUID(), action: "close", reason: "host" });
        target.session.receiveNotice({ schemaVersion: 1, kind: "annotation", meetingId: target.key.meetingId,
          resourceId: target.key.sourceId, epoch: target.key.sourceEpoch, revision: target.summary.revision + 1 });
        return true;
      } catch { return false; }
    },
    stop() {
      if (stopped) return;
      release();
      unsubscribe?.();
      unsubscribe = null;
      clock.clearTimeout(discoveryTimer);
      discovery?.dispose();
      discovery = null;
      state = { status: "none" };
      input.onState(state);
      stopped = true;
    },
  };
}
