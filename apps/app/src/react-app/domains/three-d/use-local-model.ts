import { useLayoutEffect, useRef, useState } from "react";
import { t } from "./messages";
import type { LocalModel } from "./local-model";
import type { ChatImage } from "./chat-image";
import { loadModelCache, updateModelCache, workspaceGlb, type Source, type CacheChange } from "./model-cache";

function explain(reason: string, fbx: boolean) {
  if (reason === "size") return t("three_d.local_size");
  if (reason === "worker") return t("three_d.local_worker");
  if (fbx) return t("three_d.local_fbx");
  if (reason === "resources") return t("three_d.local_resources");
  if (reason === "format") return t("three_d.local_format");
  return t("three_d.local_invalid");
}

type OpenModel = LocalModel & { id: number };

// Studio remounts this hook on scope changes. A pending preview isn't an open
// model until Stage reports a usable viewer (textures and bounds included).
export function useLocalModel(initial: Source, projectScope?: string, image?: ChatImage) {
  const [source, setSource] = useState(initial);
  const [model, setModel] = useState<OpenModel>();
  const [preview, setPreview] = useState<{ model: OpenModel; ready: () => void }>();
  const [workspace, setWorkspace] = useState<{ workspaceId: string; path: string }>();
  const [restoring, setRestoring] = useState(Boolean(projectScope));
  const [cacheError, setCacheError] = useState(false);
  const mounted = useRef(false);
  const restore = useRef<AbortController | null>(null);
  const selected = useRef(false);
  const counter = useRef(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const task = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    restore.current = controller;
    if (projectScope) void loadModelCache(projectScope).then(saved => {
      if (controller.signal.aborted) return;
      if (saved.model) setModel({ ...saved.model, id: ++counter.current });
      if (!selected.current && saved.source) setSource(saved.source);
      if (saved.workspace) setWorkspace(saved.workspace);
      if (saved.invalid) setCacheError(true);
      setRestoring(false);
    }, () => {
      if (!controller.signal.aborted) { setRestoring(false); setCacheError(true); }
    });
    return () => { mounted.current = false; controller.abort(); task.current?.abort(); };
  }, [projectScope]);

  function save(change: CacheChange) {
    if (!projectScope || !mounted.current) return;
    void updateModelCache(projectScope, change).catch(() => {
      if (mounted.current) setCacheError(true);
    });
  }

  function remember(workspaceId: string, path: string) {
    if (!projectScope || !workspaceGlb(path) || (workspaceId === workspace?.workspaceId && path === workspace.path)) return;
    const next = { workspaceId, path };
    setWorkspace(next);
    save({ type: "workspace", workspace: next });
  }

  function cancel() {
    task.current?.abort();
    task.current = null;
    setPreview(undefined);
    setBusy(false);
    setError("");
  }

  // Temporarily show generation without changing the saved tab or discarding a
  // local model still being restored. An unfinished import must not steal focus.
  useLayoutEffect(() => {
    if (!image) return;
    cancel();
    selected.current = true;
    setSource("workspace");
  }, [image]);

  function select(next: Source) {
    cancel();
    selected.current = true;
    setSource(next);
    save({ type: "select", source: next });
  }

  function clear(next: "workspace" | "sample") {
    cancel();
    restore.current?.abort();
    setRestoring(false);
    setModel(undefined);
    setSource(next);
    save({ type: "close", source: next });
  }

  async function load(files: FileList | null) {
    if (!files?.length) return;
    cancel();
    if (files.length > 64) { setError(t("three_d.local_size")); return; }
    const selection = Array.from(files);
    const fbx = selection.length === 1 && /\.fbx$/i.test(selection[0].name);
    const controller = new AbortController();
    task.current = controller;
    const finish = (result: { model?: LocalModel; error?: string }) => {
      if (controller.signal.aborted) return;
      if (!result.model) { cancel(); setError(explain(result.error ?? "invalid", fbx)); return; }
      const next = { ...result.model, id: ++counter.current };
      const ready = () => {
        if (controller.signal.aborted) return;
        cancel();
        restore.current?.abort();
        setRestoring(false);
        setModel(next);
        setSource("local");
        save({ type: "open", model: next });
      };
      if (projectScope) setPreview({ model: next, ready });
      else ready();
    };
    setBusy(true);
    const timeout = window.setTimeout(() => finish({ error: "worker" }), 30000);
    controller.signal.addEventListener("abort", () => window.clearTimeout(timeout), { once: true });
    try {
      const worker = await createParser();
      if (controller.signal.aborted) { worker.terminate(); return; }
      controller.signal.addEventListener("abort", () => worker.terminate(), { once: true });
      worker.onmessage = event => { worker.terminate(); finish(event.data); };
      worker.onmessageerror = worker.onerror = () => finish({ error: "worker" });
      worker.postMessage(selection);
    } catch { finish({ error: "worker" }); }
  }
  function dismiss() {
    cancel();
    setCacheError(false);
    if (restoring) { restore.current?.abort(); setRestoring(false); }
  }
  return { model, preview, busy, restoring, source, workspace, select, remember, load, dismiss, clear,
    error: error || (cacheError ? t("three_d.cache_error") : "") };
}

// Provided by the signed package's ABI. The host only boots a module worker.
declare function createParser(): Promise<Worker>;
