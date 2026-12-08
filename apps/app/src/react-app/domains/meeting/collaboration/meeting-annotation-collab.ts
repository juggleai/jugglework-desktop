// The app-wide collaborative annotation source for the local share.
// store.ts registers how to read the live meeting; the annotation hook opens
// and closes the source with annotation. Kept out of store.ts so the store's
// source-level tests need only stub one import.
import type { MeetingAnnotationCollabEvent } from "@jugglework/types/desktop-ipc";
import { readMeetingDesktopConfig, startMeetingAnnotationCollab, writeMeetingAnnotationCollabScene } from "@/app/lib/desktop";
import { meetingDiagnostic } from "../diagnostics";
import { resolveCollabAnnotationGate } from "./gate";
import { subscribeMeetingCollabNotices } from "./notices";
import { createSharerLifecycle, type SharerContext, type SharerLifecycle } from "./sharer-lifecycle";
import { createAnnotationTransport, meetingAnnotationHttp } from "./transport";

type Host = { context(): SharerContext | null; shareKind(): "screen" | "window" | null; notify(message: string): void };
let host: Host | null = null;
export function setMeetingAnnotationCollabHost(next: Host) { host = next; }

const channel = "jugglework:meeting:annotation-collab";
// Development flag; unpackaged builds only (see apps/desktop/electron/meeting-collab-dev.mjs).
const readLocalFlag = async () => window.__JUGGLEWORK_ELECTRON__?.invokeDesktop
  ? (await readMeetingDesktopConfig().catch(() => null))?.collabAnnotation : false;

const lifecycle = createSharerLifecycle({
  context: () => host?.context() ?? null,
  shareKind: () => host?.shareKind() ?? null,
  localFlag: readLocalFlag,
  transport: sessionId => createAnnotationTransport({ http: meetingAnnotationHttp, sessionId }),
  subscribeNotices: subscribeMeetingCollabNotices,
  canvas: {
    start: startMeetingAnnotationCollab,
    write: writeMeetingAnnotationCollabScene,
    diagnose: entry => meetingDiagnostic("annotation.collab.canvas", entry),
    events(callback) {
      const listener = (event: Event) => callback((event as CustomEvent<MeetingAnnotationCollabEvent>).detail);
      window.addEventListener(channel, listener);
      return () => window.removeEventListener(channel, listener);
    },
  },
  notify: message => host?.notify(message),
  diagnose: reason => meetingDiagnostic("annotation.collab.fallback", { reason }),
});

export const meetingAnnotationCollab: SharerLifecycle & {
  /** Options for attachMeetingSemanticAnnotation: bind native to the source, pause while minimized. */
  semanticOptions(): { collab(): ReturnType<SharerLifecycle["semanticBinding"]>; onMinimized(minimized: boolean): void };
} = {
  ...lifecycle,
  semanticOptions: () => ({
    collab: () => lifecycle.semanticBinding(),
    onMinimized: minimized => minimized ? lifecycle.pause("minimized") : lifecycle.resume(),
  }),
};

/**
 * Whether this meeting uses collaborative annotation, resolved once per meeting
 * session. Viewers use it before they start polling for sources.
 */
const gateCache = new Map<string, Promise<boolean>>();
export function meetingCollabEnabled(meetingId: string, sessionId: string): Promise<boolean> {
  const key = `${meetingId}\u0000${sessionId}`;
  let cached = gateCache.get(key);
  if (!cached) {
    cached = (async () => {
      const localFlag = await readLocalFlag();
      const transport = createAnnotationTransport({ http: meetingAnnotationHttp, sessionId });
      try { return (await resolveCollabAnnotationGate({ localFlag, capabilities: () => transport.capabilities(meetingId) })).enabled; }
      finally { transport.dispose(); }
    })();
    gateCache.clear();
    gateCache.set(key, cached);
  }
  return cached;
}

/** The local participant session of the joined meeting, or null. */
export function meetingCollabSession(): SharerContext | null {
  return host?.context() ?? null;
}
