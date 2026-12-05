/** @jsxImportSource react */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MeetingWhiteboardHandle } from "./meeting-whiteboard";
import type { StampedElement } from "./scene-merge";
import { startCanvasMirror, waitForSceneCanvas } from "./canvas-mirror";
import { createSceneSaver } from "./scene";
import "./whiteboard.css";

export type WhiteboardContext = {
  whiteboardId: string;
  meetingId?: string;
  title: string;
  theme: "light" | "dark";
  scene: string | null;
  /** `collab` renders the server scene and never publishes a mirrored stream. */
  mode?: "local" | "collab";
};
/** Set by the meeting stage on this page's iframe element before the page loads. */
export type WhiteboardBridge = {
  context: WhiteboardContext;
  save(content: string): Promise<void>;
  exportFile(kind: "png" | "excalidraw", data: string): Promise<{ saved: boolean }>;
  /** Hands the mirrored canvas stream to the meeting for publishing (local mode). */
  publish(stream: MediaStream): void | Promise<void>;
  fail(message: string): void;
  /** The stage calls the registered flush right before it removes the iframe. */
  setFlush(flush: (() => void) | null): void;
  /** Collab mode: register the function that applies a merged server scene. */
  registerScene?(apply: (elements: readonly unknown[]) => void): void;
  /** Collab mode: the page applied the current scene and can take increments. */
  markReady?(): void;
  /** Collab mode: elements the user changed, with the elements being dragged. */
  pushChanges?(elements: unknown[], draftIds: ReadonlySet<string>): void;
  /** Collab mode: the server says the board is locked or closed for this user. */
  setReadonly?(readonly: boolean): void;
};

// Keeps the ~2MB Excalidraw bundle out of every other entry point.
const MeetingWhiteboard = lazy(() => import("./meeting-whiteboard").then((m) => ({ default: m.MeetingWhiteboard })));

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error("无法读取导出内容"));
    reader.readAsDataURL(blob);
  });
}

export function WhiteboardPage({ bridge }: { bridge: WhiteboardBridge }) {
  const ctx = bridge.context;
  const mode = ctx.mode ?? "local";
  const [status, setStatus] = useState("");
  const [published, setPublished] = useState(false);
  const [readonly, setReadonly] = useState(false);
  const board = useRef<MeetingWhiteboardHandle>(null);
  const canvasHost = useRef<HTMLElement>(null);
  const applied = useRef(false);
  const pendingScene = useRef<readonly unknown[] | null>(null);
  // The bridge lives in the long-lived meeting renderer, so an async save
  // started during pagehide still completes after this iframe is gone.
  const saver = useMemo(() => createSceneSaver((json) => bridge.save(json), (json) => { void bridge.save(json).catch(() => {}); return true; }), [bridge]);

  useEffect(() => {
    document.documentElement.dataset.theme = ctx.theme;
    document.title = "会议白板";
    saver.onError(() => setStatus("自动保存失败，请导出备份"));
    if (mode === "collab") {
      // The server scene is authoritative; there is no local autosave copy.
      bridge.setFlush(null);
      return;
    }
    const flush = () => { saver.flushSync(); };
    bridge.setFlush(flush);
    window.addEventListener("pagehide", flush);
    return () => { window.removeEventListener("pagehide", flush); bridge.setFlush(null); flush(); };
  }, [bridge, ctx.theme, mode, saver]);

  useEffect(() => {
    bridge.setReadonly = setReadonly;
    return () => { bridge.setReadonly = undefined; };
  }, [bridge]);

  // The parent buffers increments until markReady, so a scene arriving before the
  // editor exists must not be dropped.
  useEffect(() => {
    if (mode !== "collab") return;
    bridge.registerScene?.((elements) => {
      pendingScene.current = elements;
      if (applied.current) board.current?.applyScene(elements);
    });
  }, [bridge, mode]);

  const onApiReady = useCallback(() => {
    if (mode !== "collab") return;
    if (pendingScene.current) board.current?.applyScene(pendingScene.current);
    applied.current = true;
    bridge.markReady?.();
  }, [bridge, mode]);

  useEffect(() => {
    if (mode === "collab") return;
    let mirror: ReturnType<typeof startCanvasMirror> | null = null;
    let alive = true;
    const host = canvasHost.current;
    if (!host) return;
    setPublished(false);
    waitForSceneCanvas(host, window).then(async (root) => {
      if (!alive) return;
      mirror = startCanvasMirror(root);
      await bridge.publish(mirror.stream);
      if (alive) setPublished(true);
    }).catch(() => {
      if (!alive) return;
      mirror?.stop();
      bridge.fail("白板画布加载或共享失败，请重新打开白板。");
    });
    return () => { alive = false; mirror?.stop(); };
  }, [bridge, mode]);

  const onSceneChange = useCallback((json: string) => {
    if (mode === "collab") return;
    setStatus("");
    saver.schedule(json);
  }, [mode, saver]);

  const onElementsChange = useCallback((elements: StampedElement[], draftIds: ReadonlySet<string>) => {
    bridge.pushChanges?.(elements, draftIds);
  }, [bridge]);

  async function exportAs(kind: "png" | "excalidraw") {
    setStatus("");
    try {
      const data = kind === "png"
        ? await board.current?.exportPng().then((blob) => (blob ? blobToBase64(blob) : null))
        : board.current?.exportSource();
      if (!data) return;
      const result = await bridge.exportFile(kind, data);
      if (result.saved) setStatus("已导出");
    } catch (reason) {
      setStatus(reason instanceof Error ? reason.message : "导出失败");
    }
  }

  return (
    <div className="whiteboard-shell">
      <header className="whiteboard-bar">
        <strong>会议白板</strong>
        <span className="whiteboard-live">{mode === "collab" ? "协作中" : published ? "共享中" : "正在连接共享…"}</span>
        <span className="whiteboard-status" role="status">{status}</span>
        <button type="button" onClick={() => void exportAs("png")}>导出 PNG</button>
        <button type="button" onClick={() => void exportAs("excalidraw")}>导出源文件</button>
      </header>
      <main className="whiteboard-canvas" ref={canvasHost}>
        <Suspense fallback={<div className="whiteboard-message" role="status">正在加载画布…</div>}>
          <MeetingWhiteboard ref={board} initialScene={ctx.scene} mode={mode} readonly={readonly} onReady={onApiReady}
            onSceneChange={onSceneChange} onElementsChange={mode === "collab" ? onElementsChange : undefined} theme={ctx.theme} />
        </Suspense>
      </main>
    </div>
  );
}
