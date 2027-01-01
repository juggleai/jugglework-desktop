import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { Box, Camera, Download, Grid3X3, Rotate3D, Scan } from "lucide-react";
import type { ModelMedia } from "./media";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { formatFileSize } from "@/lib/utils";
import { t } from "./messages";
import type { Viewer } from "./viewer";
import { useSessionSurfaceVisible } from "../session/session-surface-visibility";

export function download(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

export type ModelInfo = { path: string; materials: number; triangles: number; thumbnail?: string };
type Props = { client: { model3d: Pick<ModelMedia, "preview"> }; workspaceId: string; path: string; onInfo?: (value: ModelInfo) => void; onViewer?: (viewer?: Viewer) => void };
export function ThreeDPreview(props: Props) {
  return useSessionSurfaceVisible() ? <VisiblePreview {...props} /> : null;
}

function VisiblePreview({ client, workspaceId, path, onInfo, onViewer }: Props) {
  const [attempt, retry] = useState(0);
  const query = useQuery({
    queryKey: ["three-d-preview", workspaceId, path], queryFn: () => client.model3d.preview(path),
    gcTime: 0, staleTime: Infinity, retry: false, refetchOnWindowFocus: false,
  });
  if (query.isError) return <Problem message={t("three_d.load_error")} retry={() => void query.refetch()} />;
  if (!query.data) return <Loading />;
  return <Stage key={attempt} data={query.data.data} path={path} onInfo={onInfo} onViewer={onViewer} retry={() => retry(n => n + 1)} />;
}

function Loading() {
  return <p role="status" className="grid h-full place-items-center text-sm text-muted-foreground">{t("common.loading")}</p>;
}

function Problem({ message, retry }: { message: string; retry: () => void }) {
  return <div className="flex h-full flex-col items-center justify-center gap-3 p-5 text-center text-sm text-muted-foreground">
    <Box className="size-8" /><p role="alert" className="max-w-sm">{message}</p>
    <Button variant="outline" size="sm" onClick={retry}>{t("common.retry")}</Button>
  </div>;
}

const inactive = () => false;
const noSubscription = () => () => {};

export function Stage({ data, path, retry, onInfo, onViewer }: Pick<Props, "path" | "onInfo" | "onViewer"> & { data: ArrayBuffer; retry: () => void }) {
  const name = path.split(/[\\/]/).pop()!;
  const report = useRef(onInfo);
  useEffect(() => { report.current = onInfo; }, [onInfo]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [viewer, setViewer] = useState<Viewer>();
  const [error, setError] = useState<string>();
  const spin = useSyncExternalStore(viewer?.observeSpin ?? noSubscription, viewer?.spinning ?? inactive, inactive);
  const [wire, setWire] = useState(false);
  useEffect(() => {
    if (!viewer || !onViewer) return;
    onViewer(viewer);
    return () => onViewer(undefined);
  }, [viewer, onViewer]);
  useEffect(() => {
    const target = canvas.current!;
    const controller = new AbortController();
    let current: Viewer | undefined;
    const lost = () => {
      setError(t("three_d.graphics_error"));
      current?.dispose();
      setViewer(undefined);
    };
    void import("./viewer").then(async ({ mountViewer, GraphicsError }) => {
      try {
        current = await mountViewer(target, data, controller.signal, lost);
        if (controller.signal.aborted) current.dispose();
        else {
          setViewer(current);
          if (report.current) {
            let thumbnail: string | undefined;
            try { thumbnail = current.thumbnail(); } catch { /* Optional; the renderer is still usable. */ }
            report.current({ path, triangles: current.triangles, materials: current.materials, thumbnail });
          }
        }
      } catch (cause) {
        if (!controller.signal.aborted) setError(t(cause instanceof GraphicsError ? "three_d.graphics_error" : "three_d.unsupported"));
      }
    }).catch(() => { if (!controller.signal.aborted) lost(); });
    return () => { controller.abort(); current?.dispose(); };
  }, [data, path]);

  const views = ["reset", "front", "side", "top", "back", "iso"] as const;
  function toggleWire() { viewer?.wireframe(!wire); setWire(!wire); }
  function toggleSpin() { viewer?.spin(!viewer.spinning()); }
  return <section aria-label={name} className="@container flex h-full min-h-0 flex-col">
    <div className="flex shrink-0 flex-wrap items-center gap-1 border-b bg-background px-2 py-1.5">
      <Button variant="ghost" size="icon-sm" title={t("three_d.reset")} aria-label={t("three_d.reset")} disabled={!viewer}
        onClick={() => viewer?.view("reset")}><Scan /></Button>
      <div className="flex flex-wrap items-center rounded-lg bg-muted/60 p-0.5">
        {(["front", "side", "top", "back", "iso"] as const).map((direction, i) => <Button key={direction} variant="ghost" size="sm"
          className={i < 3 ? "px-2 text-xs" : "hidden px-2 text-xs @[490px]:inline-flex"} title={`${t(`three_d.${direction}`)} · ${i + 1}`}
          disabled={!viewer} onClick={() => viewer?.view(direction)}>{t(`three_d.${direction}`)}</Button>)}
      </div>
      <div className="flex-1" />
      <Button size="icon-sm" variant={wire ? "secondary" : "ghost"} disabled={!viewer} aria-pressed={wire}
        title={t("three_d.wireframe")} aria-label={t("three_d.wireframe")} onClick={toggleWire}><Grid3X3 /></Button>
      <Button size="icon-sm" variant={spin ? "secondary" : "ghost"} disabled={!viewer} aria-pressed={spin}
        title={t("three_d.spin")} aria-label={t("three_d.spin")} onClick={toggleSpin}><Rotate3D /></Button>
      <Button size="icon-sm" variant="ghost" disabled={!viewer} title={t("three_d.png")} aria-label={t("three_d.png")}
        onClick={() => void viewer?.png().then(blob => download(blob, name.replace(/\.glb$/i, "-view.png"))).catch(() => toast.error(t("three_d.export_error")))}><Camera /></Button>
      <Button size="icon-sm" variant="ghost" title={t("three_d.download")} aria-label={t("three_d.download")}
        onClick={() => download(new Blob([data], { type: "model/gltf-binary" }), name)}><Download /></Button>
    </div>
    <div className="relative min-h-0 flex-1 overflow-hidden bg-muted/40" style={{ backgroundImage: "radial-gradient(circle, color-mix(in srgb, currentColor 10%, transparent) 1px, transparent 1px), radial-gradient(ellipse at 50% 40%, transparent 30%, color-mix(in srgb, currentColor 5%, transparent))", backgroundSize: "20px 20px, 100% 100%" }}>
      <canvas ref={canvas} aria-label={name} tabIndex={0} aria-description={t("three_d.keys")}
        className="absolute inset-0 size-full touch-none cursor-grab outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600 active:cursor-grabbing"
        onPointerDown={event => event.currentTarget.focus({ preventScroll: true })}
        onKeyDown={event => {
          if (!viewer || event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return;
          const key = event.key.toLowerCase();
          if (!/^[0-5fw ]$/.test(key)) return;
          event.preventDefault(); event.stopPropagation();
          if (event.repeat) return;
          if (key === "w") toggleWire();
          else if (key === " ") toggleSpin();
          else viewer.view(key === "f" ? "reset" : views[Number(key)]);
        }} />
      {!viewer && <div className="absolute inset-0 bg-background/80">{error ? <Problem message={error} retry={retry} /> : <Loading />}</div>}
      {viewer && <p className="pointer-events-none absolute inset-x-0 bottom-3 text-center text-[11px] text-muted-foreground"><span className="rounded-full border bg-background/85 px-3 py-1 shadow-sm">{t("three_d.hint")}</span></p>}
    </div>
    <div className="flex items-center justify-between gap-2 border-t px-3 py-2 text-xs tabular-nums text-muted-foreground">
      <span>GLB · {formatFileSize(data.byteLength)}</span>
      {viewer && <span className="hidden text-[11px] @[640px]:inline">{t("three_d.keys")}</span>}
      {viewer && <span>{t("three_d.triangles", { count: viewer.triangles.toLocaleString() })}</span>}
    </div>
  </section>;
}
