/** @jsxImportSource react */
// The ONLY module allowed to import @excalidraw/excalidraw (enforced by
// tests/meeting-whiteboard-boundary.test.ts). Local mode is the phase-one
// single-user board; collab mode renders the merged server scene.
import "@excalidraw/excalidraw/index.css";
import { CaptureUpdateAction, Excalidraw, exportToBlob, MIME_TYPES, serializeAsJSON } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { parseWhiteboardScene } from "./scene";
import { createChangeTracker, draftElementIds, type StampedElement } from "./scene-merge";

export type MeetingWhiteboardMode = "local" | "collab";

export type MeetingWhiteboardHandle = {
  /** Current scene as Excalidraw's native JSON. */
  exportSource(): string | null;
  exportPng(): Promise<Blob | null>;
  /** Replace the scene with a merged server scene; never enters local undo history. */
  applyScene(elements: readonly unknown[]): void;
};

export type MeetingWhiteboardProps = {
  initialScene: string | null;
  /** Phase-one local autosave. Collab mode reports element changes instead. */
  onSceneChange(json: string): void;
  /** Collab mode: elements the user changed since the last remote apply. */
  onElementsChange?(elements: StampedElement[], draftIds: ReadonlySet<string>): void;
  mode?: MeetingWhiteboardMode;
  /** Fires once the Excalidraw API is available and the initial scene is applied. */
  onReady?: () => void;
  readonly?: boolean;
  theme: "light" | "dark";
  langCode?: string;
};

export const MeetingWhiteboard = forwardRef<MeetingWhiteboardHandle, MeetingWhiteboardProps>(function MeetingWhiteboard(
  { initialScene, onSceneChange, onElementsChange, mode = "local", onReady, readonly = false, theme, langCode = "zh-CN" },
  ref,
) {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const tracker = useRef(createChangeTracker()).current;
  const pointerDown = useRef(false);
  const lastSerialized = useRef<string | null>(initialScene);
  // parseWhiteboardScene validated the shape; Excalidraw restores element details.
  const initialData = useMemo(() => (mode === "collab" ? null : parseWhiteboardScene(initialScene)) as ExcalidrawInitialDataState | null,
    [initialScene, mode]);

  // A drag keeps its element out of remote application until the pointer is up.
  useEffect(() => {
    const down = () => { pointerDown.current = true; };
    const up = () => { pointerDown.current = false; };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
    };
  }, []);

  const serialize = useCallback((target: ExcalidrawImperativeAPI) =>
    serializeAsJSON(target.getSceneElementsIncludingDeleted(), target.getAppState(), target.getFiles(), "local"), []);

  const currentDrafts = useCallback(() => {
    const target = apiRef.current;
    if (!target) return new Set<string>();
    const appState = target.getAppState();
    return draftElementIds(appState.editingTextElement?.id, appState.selectedElementIds, pointerDown.current);
  }, []);

  useImperativeHandle(ref, () => ({
    exportSource: () => (apiRef.current ? serialize(apiRef.current) : null),
    async exportPng() {
      const target = apiRef.current;
      if (!target) return null;
      return exportToBlob({
        elements: target.getSceneElements(),
        appState: { ...target.getAppState(), exportBackground: true },
        files: target.getFiles(),
        mimeType: MIME_TYPES.png,
      });
    },
    applyScene(elements) {
      const target = apiRef.current;
      if (!target) return;
      // Recording the stamps before updateScene keeps the resulting onChange from
      // looking like a local edit, no matter when React flushes it.
      // Excalidraw appends points to newElement in place. Replacing it with an
      // equal-stamped snapshot would strand later points outside the scene.
      const { newElement } = target.getAppState();
      const merged = tracker.applyIncoming(elements as StampedElement[], newElement ? [newElement] : []);
      target.updateScene({ elements: merged as never, captureUpdate: CaptureUpdateAction.NEVER });
    },
  }), [serialize, tracker]);

  useEffect(() => { if (api) onReady?.(); }, [api, onReady]);

  const handleChange = useCallback(() => {
    const target = apiRef.current;
    if (!target) return;
    if (mode === "collab") {
      const changed = tracker.changed(target.getSceneElementsIncludingDeleted() as unknown as StampedElement[]);
      if (changed.length === 0) return;
      onElementsChange?.(changed, currentDrafts());
      return;
    }
    // onChange also fires for pointer moves and selection; only report real edits.
    const json = serialize(target);
    if (json === lastSerialized.current) return;
    lastSerialized.current = json;
    onSceneChange(json);
  }, [currentDrafts, mode, onElementsChange, onSceneChange, serialize, tracker]);

  return (
    <Excalidraw
      excalidrawAPI={(next) => { apiRef.current = next; if (next !== api) setApi(next); }}
      initialData={initialData}
      onChange={handleChange}
      langCode={langCode}
      theme={theme}
      viewModeEnabled={readonly}
      UIOptions={{
        canvasActions: { loadScene: false, saveToActiveFile: false, export: false as const, saveAsImage: false, toggleTheme: null },
        tools: { image: mode !== "collab" },
      }}
      validateEmbeddable={false}
      aiEnabled={false}
      handleKeyboardGlobally
      onLinkOpen={(_element, event) => event.preventDefault()}
    />
  );
});
