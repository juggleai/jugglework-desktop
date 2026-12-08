import { useCallback, useEffect, useRef, useState } from "react";
import { closeMeetingAnnotation, openMeetingAnnotation, readMeetingAnnotationState } from "@/app/lib/desktop";
import { collabCloseReason, openAnnotationWithCollab } from "./collaboration/sharer-lifecycle";
import { meetingAnnotationCollab } from "./collaboration/meeting-annotation-collab";
import { describeMeetingAnnotationControl } from "./meeting-annotation-control";

const POLL_MS = 1000;

/**
 * Annotation availability for the local screen or window share. The main process
 * decides whether it can be annotated; this hook only mirrors that,
 * and closes annotation when the share stops or the meeting UI unmounts.
 */
export function useMeetingAnnotation(screenShare: MediaStream | null, onError: (message: string) => void) {
  type AnnotationState = Awaited<ReturnType<typeof readMeetingAnnotationState>>;
  const [observed, setObserved] = useState<{ share: MediaStream | null; state: AnnotationState } | null>(null);
  const state = observed?.share === screenShare ? observed.state : { available: false, active: false };
  // Collaborative source state for the sharer's controls; refreshed with the annotation poll.
  const [collab, setCollab] = useState({ active: false, participantsAllowed: false });
  const desktop = typeof window !== "undefined" && !!window.__JUGGLEWORK_ELECTRON__?.invokeDesktop;
  const errorRef = useRef(onError);
  errorRef.current = onError;
  const wasSharing = useRef(false);
  const reportedExit = useRef<string | undefined>(undefined);
  // A Canvas opens before collaboration attaches. Once it opens, a slow
  // collaboration request must not hold the native exit control hostage.
  const opening = useRef<{ controller: AbortController; canvasOpened: boolean } | null>(null);
  const lastAppliedObservation = useRef(0);
  const observationSequence = useRef(0);
  const reportExit = (next: { active: boolean; lastExitReason?: string; lastExitDetail?: string }) => {
    // A resize closes this epoch; reopening annotation creates a new, empty one.
    if (!next.active && (!opening.current || opening.current.canvasOpened)) {
      const wasOpeningCanvas = !!opening.current;
      opening.current?.controller.abort();
      opening.current = null;
      if (wasOpeningCanvas || meetingAnnotationCollab.active()) meetingAnnotationCollab.close(collabCloseReason(next.lastExitReason));
    }
    const reason = next.active ? undefined : next.lastExitReason;
    if (reason && reason !== reportedExit.current) {
      errorRef.current(reason === "resized" ? "共享窗口尺寸已改变，标注已停止。" :
        reason === "target-closed" ? "共享窗口已关闭，标注已停止。" :
        `无法确认标注画布与共享窗口的位置或层级，已停止标注以避免误拦截点击。${next.lastExitDetail ? `（${next.lastExitDetail}）` : ""}`);
    }
    reportedExit.current = reason;
  };

  useEffect(() => {
    if (!desktop) return;
    opening.current?.controller.abort();
    opening.current = null;
    reportedExit.current = undefined;
    if (!screenShare) {
      setObserved(null);
      if (wasSharing.current) void closeMeetingAnnotation({ shareStopped: true }).catch(() => {});
      wasSharing.current = false;
      return;
    }
    wasSharing.current = true;
    let alive = true;
    // Polling also picks up exits from the toolbar, Esc or an unplugged display.
    const refresh = () => {
      const blocked = () => opening.current && !opening.current.canvasOpened;
      if (blocked()) return;
      const poll = ++observationSequence.current;
      // The next toggle (or share change) invalidates any in-flight polls.
      const accept = () => alive && !blocked() && poll > lastAppliedObservation.current;
      return readMeetingAnnotationState().then((next) => {
        if (!accept()) return;
        lastAppliedObservation.current = poll;
        reportExit(next);
        setObserved({ share: screenShare, state: next });
        setCollab(current => {
          const active = meetingAnnotationCollab.active();
          const allowed = active && current.participantsAllowed;
          return current.active === active && current.participantsAllowed === allowed ? current : { active, participantsAllowed: allowed };
        });
      }, () => {
        if (!accept()) return;
        lastAppliedObservation.current = poll;
        // Do not leave a stale spinner after a failed state read.
        setObserved(current => current?.share === screenShare && current.state.preparing ? null : current);
      });
    };
    void refresh();
    const timer = setInterval(refresh, POLL_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [desktop, screenShare]);

  useEffect(() => () => {
    opening.current?.controller.abort();
    opening.current = null;
    meetingAnnotationCollab.close("owner");
    if (wasSharing.current) void closeMeetingAnnotation({ shareStopped: true }).catch(() => {});
  }, []);

  const toggle = useCallback(() => {
    const active = state.active;
    if (!screenShare || (opening.current && !(active && opening.current.canvasOpened)) || (!active && !state.available)) return;
    lastAppliedObservation.current = ++observationSequence.current;
    reportedExit.current = undefined;
    opening.current?.controller.abort();
    const attempt = { controller: new AbortController(), canvasOpened: false };
    const signal = attempt.controller.signal;
    opening.current = attempt;
    if (active) {
      setObserved({ share: screenShare, state: { ...state, active: false } });
      meetingAnnotationCollab.close("owner");
    }
    const request = active ? closeMeetingAnnotation() : openAnnotationWithCollab({
      lifecycle: meetingAnnotationCollab,
      open: openMeetingAnnotation,
      readState: readMeetingAnnotationState, signal,
      onCanvasOpened: () => {
        if (opening.current !== attempt || signal.aborted) return;
        attempt.canvasOpened = true;
        setObserved({ share: screenShare, state: { ...state, active: true } });
      },
    });
    void request.catch(error => {
      if (!signal.aborted) errorRef.current(error instanceof Error ? error.message : "无法打开标注");
    }).then(async () => {
      if (signal.aborted) return;
      const read = ++observationSequence.current;
      const next = await readMeetingAnnotationState().catch(() => null);
      if (opening.current !== attempt) return;
      opening.current = null;
      if (next && read > lastAppliedObservation.current) {
        lastAppliedObservation.current = read;
        reportExit(next);
        setObserved({ share: screenShare, state: next });
      }
    });
  }, [screenShare, state]);

  const toggleParticipants = useCallback(() => {
    const next = !collab.participantsAllowed;
    void meetingAnnotationCollab.setParticipantsAllowed(next).then(ok => {
      if (ok) setCollab({ active: meetingAnnotationCollab.active(), participantsAllowed: next });
      else errorRef.current("无法修改参会者标注权限，请重试。");
    });
  }, [collab.participantsAllowed]);

  return { control: desktop && screenShare ? describeMeetingAnnotationControl(state) : null, active: state.active, toggle,
    /** Present only while a collaborative source is open for this share. */
    participants: desktop && screenShare && state.active && collab.active
      ? { allowed: collab.participantsAllowed, toggle: toggleParticipants } : null };
}
