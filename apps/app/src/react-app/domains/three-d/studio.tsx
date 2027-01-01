import { lazy, Suspense, useRef, useState, type DragEvent } from "react";
import { FileBox, FolderOpen, Loader2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "./messages";
import { useLocalModel } from "./use-local-model";
import { projectPrompt } from "./project-library";
import { ChatScope } from "./use-project";
import { ReferenceImage, useChatImage } from "./chat-image";
import type { Source } from "./model-cache";
import type { WorkshopProps } from "./workshop";

const Workshop = lazy(() => import("./workshop"));
const SampleEditor = lazy(() => import("./sample-editor"));
const LocalEditor = lazy(() => import("./local-editor"));
type StudioProps = { full?: WorkshopProps; sample: boolean; startSample: boolean; projectScope?: string; sessionId?: string };

export default function Studio(props: StudioProps) {
  const session = props.sessionId ?? props.full?.sessionId;
  const [workspace, id] = props.projectScope ? JSON.parse(props.projectScope) : [];
  const matches = !props.full || (props.full.workspaceId === workspace && props.full.sessionId === session);
  const chatScope = matches && session && id ? JSON.stringify([workspace, session, id]) : undefined;
  return <ChatScope.Provider value={chatScope}><StudioSession key={chatScope ?? props.projectScope} {...props} /></ChatScope.Provider>;
}

function StudioSession({ full, sample, startSample, projectScope }: StudioProps) {
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [initialPrompt] = useState(() => projectPrompt(projectScope));
  const image = useChatImage();
  const generation = full?.client.model3d ? full : undefined;
  const local = useLocalModel(startSample && !(generation && initialPrompt) ? "sample" : "workspace", projectScope, generation && image);
  const { source, preview, restoring } = local;
  const demo = sample;
  const fallback = generation ? "workspace" : projectScope && !demo && local.model ? "local" : "sample";
  const active = source === "local" && local.model ? "local" : source === "sample" && demo ? "sample" : fallback;
  const loading = local.busy || restoring;
  function drag(event: DragEvent) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault(); event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
    setDragging(true);
  }
  function tab(id: Source, label: string) {
    return <button type="button" aria-pressed={!restoring && active === id} onClick={() => local.select(id)}
      className="truncate rounded-md px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm">{label}</button>;
  }
  return <div data-three-d-studio="" className="@container relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-xs text-foreground"
    onDragEnter={drag} onDragOver={drag} onDragLeave={event => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
    }} onDrop={event => {
      event.preventDefault(); event.stopPropagation(); setDragging(false);
      void local.load(event.dataTransfer.files);
    }}>
    <header className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted/20 px-3 py-2">
      <div className="flex min-w-0 flex-wrap items-center gap-0.5 rounded-lg bg-muted p-0.5">
        {demo && tab("sample", t("three_d.sample"))}
        {generation && tab("workspace", t("three_d.workspace"))}
        {local.model && tab("local", t("three_d.local_tab"))}
      </div>
      <div className="ms-auto flex items-center gap-1.5">
        <span className="hidden me-2 text-muted-foreground @[860px]:inline">{t("three_d.local_drop_hint")}</span>
        <Button type="button" size="sm" aria-label={t("three_d.local_open")} title={t("three_d.local_help")} onClick={() => picker.current?.click()}>
          <FolderOpen />{t("three_d.local_open")}
        </Button>
      </div>
    </header>
    {(loading || local.error) && <div role={loading ? "status" : "alert"} className="flex shrink-0 items-center gap-2 border-b bg-muted px-3 py-1.5 leading-5">
      {loading && <Loader2 className="size-4 shrink-0 animate-spin" />}
      {local.busy ? t("three_d.local_loading") : restoring ? t("three_d.cache_loading") : local.error}
      <Button size="icon-sm" variant="ghost" aria-label={t("three_d.local_dismiss")} className="ms-auto shrink-0" onClick={local.dismiss}><X /></Button>
    </div>}
    {image && !generation && <div className="grid shrink-0 gap-2 border-b p-3">
      <ReferenceImage image={image} />
      <p role="status">{t("three_d.setup")}</p>
    </div>}
    <Suspense fallback={<p role="status" className="m-auto">{t("common.loading")}</p>}>
      {!restoring && (active === "local" && local.model ? <LocalEditor key={local.model.id} projectScope={projectScope} model={local.model}
        close={() => local.clear(demo ? "sample" : "workspace")} />
        : active === "sample" && sample ? <SampleEditor projectScope={projectScope} />
        : generation ? <Workshop key={projectScope ? generation.workspaceId : undefined} {...generation} projectScope={projectScope} initialPrompt={initialPrompt} onOpened={projectScope ? local.remember : undefined}
          restoredPath={local.workspace?.workspaceId === generation.workspaceId ? local.workspace.path : undefined} /> : null)}
      {preview && <LocalEditor key={preview.model.id} model={preview.model} projectScope={projectScope} onReady={preview.ready} />}
    </Suspense>
    <input hidden multiple type="file" ref={picker} aria-label={t("three_d.local_open")} accept=".glb,.gltf,.bin,.png,.jpg,.jpeg,.webp,.obj,.fbx"
      onChange={event => { void local.load(event.currentTarget.files); event.currentTarget.value = ""; }} />
    {dragging && <div className="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-teal-600 bg-background/95 px-5 text-center">
      <FileBox className="size-10 text-teal-600" /><strong className="flex items-center gap-2 text-sm"><Upload className="size-4" />{t("three_d.local_drop")}</strong>
      <p className="max-w-sm leading-5 text-muted-foreground">{t("three_d.local_help")}</p>
    </div>}
  </div>;
}
