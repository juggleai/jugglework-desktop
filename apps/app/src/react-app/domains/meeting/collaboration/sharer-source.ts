// The sharer's side of one collaborative annotation source epoch.
//
// Lifetime: created when the sharer opens annotation on a published share,
// closed when annotation ends (stop, share stopped, resize, leave). A resize
// therefore always produces a new epoch with an empty scene.
//
// Owns everything that is per-source on the sharer: the create request, the
// recovery session, IM notices, the 5-second owner lease, `presented`
// confirmations, pause/resume and close. Presentation adapters (canvas or
// Windows semantic) are attached through the binding helpers below.
import type {
  AnnotationOperation, AnnotationSourceKey, MeetingCollabNotice,
} from "@jugglework/types/meeting-annotation";
import type { MeetingAnnotationCollabEvent, MeetingSemanticScene } from "@jugglework/types/desktop-ipc";
import { createCanvasCollabBinding, type CanvasCollabBinding, type CanvasDiagnostic } from "./canvas-binding";
import { createSemanticCollabBinding, type SemanticCollabBinding } from "./semantic-binding";
import type { SemanticCollabRejection } from "./semantic-authority";
import { createAnnotationSession, type AnnotationClock, type AnnotationSessionState } from "./session";
import { AnnotationTransportError, type AnnotationTransport } from "./transport";

export const OWNER_LEASE_INTERVAL_MS = 5_000;
const CREATE_ATTEMPTS = 3;

export type SharerCloseReason = "owner" | "resized" | "share-stopped";
export type SharerPauseReason = "minimized" | "unavailable" | "presentation-failed";
type History = { canUndo: boolean; canClear: boolean };

export type SharerSource = {
  readonly key: AnnotationSourceKey;
  /** One binding per source; the semantic controller asks for it on every native open. */
  semanticBinding(): SemanticCollabBinding;
  attachCanvas(io: {
    collabId: string;
    write(input: { collabId: string; revision: number; scene: MeetingSemanticScene; history: History }): Promise<{ ok: boolean; reason?: string }>;
    events(callback: (event: MeetingAnnotationCollabEvent) => void): () => void;
    diagnose?(entry: CanvasDiagnostic): void;
  }): void;
  pause(reason: SharerPauseReason): void;
  resume(): void;
  /** Lets other participants draw (new sources start with participants not allowed). */
  setParticipantsAllowed(allowed: boolean): Promise<boolean>;
  /** Ends this epoch locally at once and tells the server (best effort; the lease is the backstop). */
  close(reason: SharerCloseReason): void;
};

export async function openSharerSource(input: {
  meetingId: string;
  selfSessionId: string;
  kind: "screen" | "window";
  width: number;
  height: number;
  transport: AnnotationTransport;
  subscribeNotices(receive: (notice: MeetingCollabNotice) => void): () => void;
  /** The server or session ended the source; not called after close(). */
  onEnded(reason: string): void;
  onRejected?(reason: SemanticCollabRejection): void;
  clock?: AnnotationClock;
  newId?: () => string;
}): Promise<SharerSource> {
  const { transport } = input;
  const clock: AnnotationClock = input.clock ?? {
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const newId = input.newId ?? (() => crypto.randomUUID());

  // Same sourceId and requestId on every attempt: the server treats a replay as idempotent.
  const create = { sourceId: newId(), requestId: newId(), kind: input.kind, width: input.width, height: input.height };
  let created;
  for (let attempt = 1; ; attempt++) {
    try {
      created = await transport.createSource(input.meetingId, create);
      break;
    } catch (error) {
      const retryable = error instanceof AnnotationTransportError && (error.status === 0 && error.code === "unknown_outcome" || error.status >= 500);
      if (!retryable || attempt >= CREATE_ATTEMPTS) { transport.dispose(); throw error; }
    }
  }
  const key: AnnotationSourceKey = { schemaVersion: created.schemaVersion, meetingId: created.meetingId, sourceId: created.sourceId, sourceEpoch: created.sourceEpoch };

  // close() sets this before ending the session, so its own close is never reported as an end.
  let ended = false;
  // Until open() resolves the caller learns of failure from the rejected promise.
  let opened = false;
  let localPause = false;
  let state: AnnotationSessionState | null = null;
  let semantic: SemanticCollabBinding | null = null;
  let canvas: CanvasCollabBinding | null = null;
  let leaseTimer: unknown;
  let unsubscribeNotices: (() => void) | null = null;

  const writable = () => !ended && !localPause && state?.status === "ready";
  const feed = () => {
    const update = { collab: state?.collab ?? null, writable: writable() };
    semantic?.update(update);
    canvas?.update(update);
  };

  // `presented` is monotonic and coalesced: at most one request in flight.
  let presentedSent = 0;
  let presentedWanted = 0;
  let presentedBusy = false;
  const presented = (revision: number) => {
    if (ended || revision <= presentedWanted) return;
    presentedWanted = revision;
    void pumpPresented();
  };
  async function pumpPresented() {
    if (presentedBusy) return;
    presentedBusy = true;
    try {
      while (!ended && presentedWanted > presentedSent) {
        const revision = presentedWanted;
        try { await transport.control(key, { requestId: newId(), action: "presented", revision }); }
        catch { /* advisory; a later revision supersedes it */ }
        presentedSent = revision;
      }
    } finally { presentedBusy = false; }
  }

  function stopLocal() {
    ended = true;
    clock.clearTimeout(leaseTimer);
    leaseTimer = undefined;
    unsubscribeNotices?.();
    unsubscribeNotices = null;
    semantic?.dispose();
    canvas?.dispose();
    semantic = canvas = null;
  }

  const session = createAnnotationSession({
    key, selfSessionId: input.selfSessionId, transport, clock, newOpId: newId,
    onState(next) {
      if (ended) return;
      state = next;
      if (next.status === "closed" || next.status === "stopped") {
        stopLocal();
        if (opened) {
          try { input.onEnded(next.reason ?? next.status); } catch { /* observer isolation */ }
        }
        return;
      }
      feed();
    },
  });

  // Control replies carry the new revision; route it through the normal catch-up path.
  const wake = (revision: number) => session.receiveNotice({
    schemaVersion: 1, kind: "annotation", meetingId: key.meetingId, resourceId: key.sourceId, epoch: key.sourceEpoch, revision,
  });

  const renew = () => {
    leaseTimer = clock.setTimeout(() => {
      if (ended) return;
      void transport.renewLease(key).catch(() => { /* the session's poll observes a closed source */ });
      renew();
    }, OWNER_LEASE_INTERVAL_MS);
  };

  unsubscribeNotices = input.subscribeNotices(notice => { if (!ended) session.receiveNotice(notice); });
  renew();
  await session.open();
  // onState may have ended the source while open() was pending.
  if ((ended as boolean)) throw new AnnotationTransportError(0, (state as AnnotationSessionState | null)?.reason ?? "closed");
  opened = true;

  const reject = (reason: SemanticCollabRejection) => { if (!ended) input.onRejected?.(reason); };
  const submit = (operation: AnnotationOperation) => session.submit(operation);

  const source: SharerSource = {
    key,
    semanticBinding() {
      if (!semantic && !ended) {
        semantic = createSemanticCollabBinding({ selfSessionId: input.selfSessionId, isOwner: true, submit, onPresented: presented, onRejected: reject });
        feed();
      }
      // After close the caller gets an inert binding rather than a crash.
      return semantic ?? createSemanticCollabBinding({ selfSessionId: input.selfSessionId, isOwner: true,
        submit: async () => "rejected", onPresented() {}, onRejected() {} });
    },
    attachCanvas(io) {
      if (ended) return;
      canvas?.dispose();
      canvas = createCanvasCollabBinding({
        collabId: io.collabId, key, selfSessionId: input.selfSessionId, isOwner: true,
        write: io.write, events: io.events, submit, onPresented: presented, onRejected: reject, diagnose: io.diagnose,
        // The canvas closing ends annotation; the annotation lifecycle closes the
        // source. Any other presentation failure pauses input without undoing accepted ink.
        onFailed: reason => { if (reason !== "canvas-closed") source.pause("presentation-failed"); },
      });
      feed();
    },
    async setParticipantsAllowed(allowed) {
      if (ended) return false;
      try {
        const snapshot = await transport.control(key, { requestId: newId(), action: "permissions", participantsAllowed: allowed });
        if (!ended) wake(snapshot.revision);
        return true;
      } catch { return false; }
    },
    pause(reason) {
      if (ended || localPause) return;
      localPause = true;
      feed();
      void transport.control(key, { requestId: newId(), action: "pause", reason })
        .then(snapshot => { if (!ended) wake(snapshot.revision); }, () => { /* already paused or closed */ });
    },
    resume() {
      if (ended || !localPause) return;
      void transport.control(key, { requestId: newId(), action: "resume" }).then(snapshot => {
        if (ended) return;
        localPause = false;
        wake(snapshot.revision);
        feed();
      }, () => {
        // 409: the server was never paused (the pause request failed); input can resume.
        if (ended) return;
        localPause = false;
        feed();
      });
    },
    close(reason) {
      if (ended) return;
      stopLocal();
      // Send close before the session disposes the transport, then end the session.
      void transport.control(key, { requestId: newId(), action: "close", reason })
        .catch(() => { /* the server lease closes it within 15 s */ })
        .finally(() => session.close());
    },
  };
  return source;
}
