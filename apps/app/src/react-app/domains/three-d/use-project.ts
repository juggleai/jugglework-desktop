import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { registerEditor, type EditorBinding } from "./chat-editor";
import { initialHistory, updateHistory, type History } from "./edits";
import { maxProjectBytes, parseProject, serializeProject, storageKey, type CameraPose } from "./project";
import type { Viewer } from "./viewer";
import { saveProjectCover } from "./model-cache";

type Status = "ready" | "saved" | "restored" | "unsaved" | "invalid" | "saving" | "imported";
export type EditorProject = {
  history: History; status: Status; change: (next: History) => void;
  saveFile: () => string; loadFile: (file: File) => Promise<void>;
};

// The persisted draft is project-wide, but only this session's mounted editor may receive commands.
export const ChatScope = createContext<string | undefined>(undefined);
export function useEditorProject(viewer: Viewer | undefined, scope: string, projectScope?: string) {
  const chatScope = useContext(ChatScope) ?? projectScope;
  const [bound, setBound] = useState<{ viewer: Viewer; scope: string; project: EditorProject }>();
  const drafts = useRef(new Map<string, { history: History; camera: CameraPose }>());
  useLayoutEffect(() => {
    if (!viewer) { setBound(undefined); return; }
    let active = true;
    let binding: EditorBinding | undefined;
    // Reserve the scope even during restoration: a second pending viewer is ambiguous.
    const unregister = chatScope ? registerEditor(chatScope, () => binding) : undefined;
    let release: (() => void) | undefined;
    async function attach(stage: Viewer) {
      const source = await stage.fingerprint().catch(() => "");
      if (!active) return;
      const key = storageKey(scope, source);
      const count = stage.surfaces.length;
      const previous = source ? drafts.current.get(key) : undefined;
      let history = previous?.history ?? initialHistory;
      let pose = previous?.camera;
      let status: Status = source ? "ready" : "unsaved";
      if (source && !previous) {
        try {
          const text = localStorage.getItem(key);
          if (text !== null) {
            const doc = parseProject(text, source, count, stage.parts);
            history = { ...initialHistory, value: doc.edits };
            pose = doc.camera;
          }
        } catch { status = "invalid"; }
      }
      stage.edit(history.value);
      if (pose) { stage.restoreCamera(pose); status = "restored"; }
      // Only the confirmed viewer reaches this point, after draft restoration.
      // Capture once now and on debounced saves, never on every camera frame.
      function capture() {
        if (!projectScope || !active) return;
        try {
          const png = stage.thumbnail();
          if (png) void saveProjectCover(projectScope, png).then(() => {
            window.dispatchEvent(new CustomEvent("juggle3d-cover", { detail: projectScope }));
          }).catch(() => {});
        } catch { /* Preview failure must not prevent editing or saving. */ }
      }
      capture();
      let dirty = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const serialize = (value: History["value"]) => serializeProject(source, value, stage.cameraPose(), count, stage.parts);
      const saveFile = () => serialize(history.value);
      function flush() {
        clearTimeout(timer);
        if (!dirty) return;
        try {
          localStorage.setItem(key, saveFile());
          dirty = false; status = "saved";
        } catch { status = "unsaved"; }
        capture();
        publish();
      }
      function schedule() {
        dirty = true;
        clearTimeout(timer);
        timer = setTimeout(flush, 250);
        if (status !== "saving") { status = "saving"; publish(); }
      }
      function change(next: History) {
        if (!active) return;
        stage.edit(next.value);
        history = next;
        schedule(); publish();
      }
      async function loadFile(file: File) {
        if (file.size > maxProjectBytes) throw new Error("invalid_3d_project");
        const doc = parseProject(await file.text(), source, count, stage.parts);
        if (!active) return;
        stage.restoreCamera(doc.camera);
        change(updateHistory(history, doc.edits));
        status = "imported"; publish();
      }
      function publish() {
        if (active) setBound({ viewer: stage, scope, project: { history, status, change, saveFile, loadFile } });
      }
      const stop = stage.observeCamera(schedule);
      window.addEventListener("pagehide", flush);
      release = () => {
        stop(); window.removeEventListener("pagehide", flush);
        flush();
        if (source) drafts.current.set(key, { history, camera: stage.cameraPose() });
      };
      if (source) binding = { viewer: stage, history: () => history, change, validate: serialize };
      publish();
    }
    void attach(viewer);
    return () => { active = false; unregister?.(); release?.(); };
  }, [viewer, scope, projectScope, chatScope]);
  return bound && bound.viewer === viewer && bound.scope === scope ? bound.project : undefined;
}
