import { checkGlb } from "./glb-check";
import type { LocalModel } from "./local-model";

export type Source = "sample" | "local" | "workspace";
type WorkspaceModel = { workspaceId: string; path: string };
type Snapshot = { source?: Source; model?: LocalModel; workspace?: WorkspaceModel; invalid?: boolean };
export type CacheChange =
  | { type: "open"; model: LocalModel }
  | { type: "close"; source: Exclude<Source, "local"> }
  | { type: "select"; source: Source }
  | { type: "workspace"; workspace: WorkspaceModel };

export function draftScope(projectScope: string | undefined, original: string) {
  return projectScope ? JSON.stringify(["project", projectScope, original]) : original;
}

export function workspaceGlb(path: unknown): path is string {
  return typeof path === "string" && path.length <= 1024 && /\.glb$/i.test(path) && !/[\\:%?#\x00-\x1f\x7f]/.test(path) &&
    path.split("/").every(part => part && !part.startsWith(".") && !/[. ]$/.test(part) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part));
}

function checkedModel(value: unknown): LocalModel {
  const { name, data, format, geometryOnly } = value as LocalModel;
  if (typeof name !== "string" || !/^[\p{L}\p{N}_][\p{L}\p{N} _.-]{0,59}\.glb$/u.test(name) || name.includes("..") ||
    !workspaceGlb(name) || !["GLB", "GLTF", "OBJ", "FBX"].includes(format) || geometryOnly !== (format === "OBJ" || format === "FBX")) {
    throw new Error("invalid_local_model");
  }
  checkGlb(data);
  return { name, data, format, geometryOnly };
}

// Treat disk contents as untrusted. A broken preference must not hide a good local model.
function decode(source: unknown, model: unknown, workspace: unknown): Snapshot {
  const result: Snapshot = {};
  if (model !== undefined) {
    try { result.model = checkedModel(model); } catch { result.invalid = true; }
  }
  if (source === "sample" || source === "workspace" || (source === "local" && result.model)) result.source = source;
  else if (source !== undefined) result.invalid = true;
  if (workspace !== undefined) {
    const entry = workspace as WorkspaceModel;
    if (typeof entry?.workspaceId === "string" && entry.workspaceId && workspaceGlb(entry.path)) {
      result.workspace = { workspaceId: entry.workspaceId, path: entry.path };
    } else result.invalid = true;
  }
  return result;
}

// Include open and commit in the per-project queue: an immediate reopen must see
// the previous save/close, even when its Studio has already been unmounted.
const pending = new Map<string, Promise<void>>();
function ordered<T>(scope: string, run: () => Promise<T>) {
  const result = (pending.get(scope) ?? Promise.resolve()).then(run);
  const tail = result.then(done, done);
  function done() { if (pending.get(scope) === tail) pending.delete(scope); }
  pending.set(scope, tail);
  return result;
}

function transaction<T>(mode: IDBTransactionMode, start: (store: IDBObjectStore) => () => T) {
  return new Promise<T>((resolve, reject) => {
    const request = indexedDB.open("juggle3d-model-cache", 1);
    let tx: IDBTransaction | undefined;
    let finished = false;
    const timer = setTimeout(fail, 15000);
    function fail() {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { tx?.abort(); } catch { /* Already aborted. */ }
      reject(new Error("model_cache_failed"));
    }
    request.onblocked = request.onerror = fail;
    request.onupgradeneeded = () => request.result.createObjectStore("entries");
    request.onsuccess = () => {
      const db = request.result;
      try {
        if (finished) return;
        tx = db.transaction("entries", mode);
        tx.onabort = fail;
        const read = start(tx.objectStore("entries"));
        tx.oncomplete = () => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          try { resolve(read()); } catch (error) { reject(error); }
        };
      } catch { fail(); }
      finally { db.close(); }
    };
  });
}

export function loadModelCache(scope: string) {
  return ordered(scope, () => transaction("readonly", store => {
    const source = store.get([scope, "source"]);
    const model = store.get([scope, "model"]);
    const workspace = store.get([scope, "workspace"]);
    return () => decode(source.result, model.result, workspace.result);
  }));
}

// Read a small, fixed-size canvas PNG, never a saved URL or the full model.
function checkedCover(value: unknown): string | undefined {
  const prefix = "data:image/png;base64,";
  if (typeof value !== "string" || value.length > 96 * 1024 || !value.startsWith(prefix)) return;
  try {
    const bytes = atob(value.slice(prefix.length));
    if (bytes.startsWith("\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00\x00\x70\x00\x00\x00\x70") &&
        bytes.endsWith("\x00\x00\x00\x00IEND\xae\x42\x60\x82")) return value;
  } catch { /* Invalid base64 is a cache miss. */ }
}

export function loadProjectCover(scope: string) {
  return ordered(scope, () => transaction("readonly", store => {
    const request = store.get([scope, "cover"]);
    return () => checkedCover(request.result);
  }));
}

// Older projects may have a local import but no cover. Do not load a large GLB
// for a sample or workspace selection, or fetch any model from its saved path.
export function legacyLocalModel(scope: string) {
  return ordered(scope, () => transaction("readonly", store => {
    const source = store.get([scope, "source"]);
    let model: IDBRequest | undefined;
    source.onsuccess = () => {
      if (source.result === "local") model = store.get([scope, "model"]);
    };
    return () => model ? checkedModel(model.result) : undefined;
  }));
}

export function saveProjectCover(scope: string, png: string) {
  return ordered(scope, () => transaction("readwrite", store => {
    if (!checkedCover(png)) throw new Error("invalid_project_cover");
    store.put(png, [scope, "cover"]);
    return () => undefined;
  }));
}

// Separate keys avoid cloning up to 64 MiB just to switch tabs. Model changes
// and the corresponding selection still commit or roll back together.
export function updateModelCache(scope: string, change: CacheChange) {
  return ordered(scope, () => transaction("readwrite", store => {
    if (change.type === "workspace") {
      if (!workspaceGlb(change.workspace.path)) throw new Error("invalid_workspace_path");
      store.put(change.workspace, [scope, "workspace"]);
    } else {
      if (change.type === "open") store.put(checkedModel(change.model), [scope, "model"]);
      if (change.type === "close") store.delete([scope, "model"]);
      if (change.type === "close" || change.type === "open") store.delete([scope, "cover"]);
      store.put(change.type === "open" ? "local" : change.source, [scope, "source"]);
    }
    return () => undefined;
  }));
}
