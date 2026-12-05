/** @jsxImportSource react */
// Portal this host into a stable, same-origin independent window. Hiding the
// meeting window must not unmount it: the iframe owns the live canvas.
// Excalidraw gets its own document for pointer and keyboard events.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { exportMeetingWhiteboard, saveMeetingWhiteboard } from "@/app/lib/desktop";
import type { MeetingWhiteboardSession } from "./store";
import type { WhiteboardBridge } from "./whiteboard/whiteboard-page";
import type { WhiteboardSync } from "./whiteboard-collab/session";
import type { WireElement } from "./whiteboard-collab/elements";

type WhiteboardFrame = HTMLIFrameElement & { __juggleworkWhiteboard?: WhiteboardBridge };

/** Resolved like the ZEGO loader: BASE_URL is "/" on the dev server and "./" in packaged builds. */
export function whiteboardPageUrl(baseURI: string, base: string = import.meta.env.BASE_URL ?? "./") {
  return new URL(`${base}whiteboard.html`, baseURI).href;
}

export function MeetingWhiteboardStage({ session, theme, onPublish, onFail, pageBaseURI, sync }: {
  session: MeetingWhiteboardSession;
  theme: "light" | "dark";
  onPublish(whiteboardId: string, stream: MediaStream): void | Promise<void>;
  onFail(message: string): void;
  /** App entry base URI, not the portal window's about:blank document URI. */
  pageBaseURI?: string;
  /** Collab mode: the sync session driving this board. */
  sync?: WhiteboardSync | null;
}) {
  const flush = useRef<(() => void) | null>(null);
  const callbacks = useRef({ onPublish, onFail, sync });
  callbacks.current = { onPublish, onFail, sync };
  // The iframe is loaded once; title, theme and the phase-one scene are read at
  // creation time so a re-render can never swap the document out from under it.
  const initial = useRef({ title: session.title, theme, scene: session.scene });
  const sceneTarget = useRef<((elements: readonly unknown[]) => void) | null>(null);
  const latestScene = useRef<readonly unknown[] | null>(null);
  const ready = useRef(false);

  const pushScene = useCallback((elements: readonly unknown[]) => {
    latestScene.current = elements;
    if (ready.current && sceneTarget.current) sceneTarget.current(elements);
  }, []);

  const bridge = useMemo<WhiteboardBridge>(() => ({
    context: {
      whiteboardId: session.whiteboardId,
      meetingId: session.meetingId,
      title: initial.current.title,
      theme: initial.current.theme,
      scene: initial.current.scene,
      mode: session.mode ?? "local",
    },
    save: (content) => saveMeetingWhiteboard({ meetingId: session.meetingId, whiteboardId: session.whiteboardId, content }),
    exportFile: (kind, data) => exportMeetingWhiteboard({ title: initial.current.title, kind, data }),
    publish: (stream) => callbacks.current.onPublish(session.whiteboardId, stream),
    fail: (message) => callbacks.current.onFail(message),
    setFlush: (next) => { flush.current = next; },
    registerScene: (apply) => {
      sceneTarget.current = apply;
      if (latestScene.current) apply(latestScene.current);
    },
    markReady: () => {
      ready.current = true;
      if (latestScene.current && sceneTarget.current) sceneTarget.current(latestScene.current);
    },
    pushChanges: (elements, draftIds) => {
      const target = callbacks.current.sync;
      if (!target) return;
      target.setDraftIds(draftIds);
      target.submit(elements as WireElement[]);
    },
  }), [session.whiteboardId, session.meetingId, session.mode]);

  // Layout cleanup runs before React removes the iframe, so the last edit is saved.
  useLayoutEffect(() => () => { flush.current?.(); flush.current = null; }, [bridge]);

  useEffect(() => {
    if (!sync) return;
    const offScene = sync.onScene((elements) => pushScene(elements));
    const offState = sync.onState((state) => {
      bridge.setReadonly?.(state.status === "readonly" || state.status === "closed");
    });
    return () => { offScene(); offState(); };
  }, [sync, pushScene, bridge]);

  const attach = useCallback((frame: WhiteboardFrame | null) => {
    if (!frame || frame.__juggleworkWhiteboard === bridge) return;
    // The bridge must exist before the page's scripts run, so src is set here.
    frame.__juggleworkWhiteboard = bridge;
    frame.src = whiteboardPageUrl(pageBaseURI ?? window.document.baseURI);
  }, [bridge, pageBaseURI]);
  // The independent host need not copy meeting.css to size the board correctly.
  return <iframe key={session.whiteboardId} ref={attach} className="meeting-whiteboard-frame" title="会议白板"
    style={{ display: "block", width: "100%", height: "100%", minHeight: 0, border: 0 }} />;
}
