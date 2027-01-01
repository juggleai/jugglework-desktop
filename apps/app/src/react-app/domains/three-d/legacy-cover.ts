import { draftScope, legacyLocalModel, loadProjectCover } from "./model-cache";
import { parseProject, storageKey } from "./project";

// At most one extra WebGL context while browsing old local imports. Keep the
// fallback ephemeral: only the editor may commit a cover for the active model.
let queue = Promise.resolve();
export function legacyCover(scope: string, signal: AbortSignal) {
  const result = queue.then(async () => {
    signal.throwIfAborted();
    const existing = await loadProjectCover(scope);
    if (existing || signal.aborted) return existing;
    const model = await legacyLocalModel(scope);
    if (!model || signal.aborted) return;
    const { mountViewer } = await import("./viewer");
    signal.throwIfAborted();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 112;
    const viewer = await mountViewer(canvas, model.data, signal, () => {});
    try {
      const source = await viewer.fingerprint();
      signal.throwIfAborted();
      const key = storageKey(draftScope(scope, "local:model"), source);
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const draft = parseProject(raw, source, viewer.surfaces.length, viewer.parts);
          viewer.edit(draft.edits);
          viewer.restoreCamera(draft.camera);
        }
      } catch { /* Use the original mesh if the draft is unavailable. */ }
      return viewer.thumbnail();
    } finally { viewer.dispose(); }
  });
  queue = result.then(() => {}, () => {});
  return result;
}
