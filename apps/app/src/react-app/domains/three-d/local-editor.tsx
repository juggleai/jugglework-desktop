import { useEffect, useState } from "react";
import { Box, PanelRightClose, PanelRightOpen, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "./messages";
import { Editor } from "./editor";
import { Stage } from "./preview";
import { useEditorProject } from "./use-project";
import type { LocalModel } from "./local-model";
import { draftScope } from "./model-cache";
import type { Viewer } from "./viewer";

export default function LocalEditor({ model, sample = false, close, projectScope, onReady }: {
  model: LocalModel; sample?: boolean; close?: () => void; projectScope?: string; onReady?: () => void;
}) {
  const [attempt, retry] = useState(0);
  const [viewer, setViewer] = useState<Viewer>();
  const [focus, setFocus] = useState(false);
  useEffect(() => { if (viewer) onReady?.(); }, [viewer, onReady]);
  const project = useEditorProject(onReady ? undefined : viewer, draftScope(projectScope, sample ? "sample:starship" : "local:model"), projectScope);
  const toggle = t(focus ? "three_d.show_tools" : "three_d.hide_tools");
  const name = sample ? t("three_d.sample_name") : model.name;
  return <div data-three-d-sample={sample ? "" : undefined} data-local-format={sample ? undefined : model.format}
    className={onReady ? "invisible absolute inset-0 flex flex-col" : "@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"}>
    <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5">
      <Box className="size-4 shrink-0 text-teal-600 dark:text-teal-400" />
      <strong className="min-w-0 truncate" title={name}>{name}</strong>
      <span className="rounded bg-teal-600/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-teal-700 dark:text-teal-300">{model.format}</span>
      <span className="hidden text-muted-foreground @[700px]:inline">{t(sample ? "three_d.sample_note" : "three_d.local_note")}</span>
      <div className="ms-auto flex shrink-0 items-center gap-1">
        {viewer && <span className="me-1 text-muted-foreground">{t("three_d.materials", { count: viewer.materials })}</span>}
        <Button size="icon-sm" variant="ghost" title={toggle} aria-label={toggle} aria-pressed={focus} onClick={() => setFocus(!focus)}>
          {focus ? <PanelRightOpen /> : <PanelRightClose />}
        </Button>
        {close && <Button size="icon-sm" variant="ghost" aria-label={t("three_d.local_close")} title={t("three_d.local_close")} onClick={close}><X /></Button>}
      </div>
    </div>
    {model.geometryOnly && <p className="shrink-0 border-b bg-amber-500/10 px-3 py-1.5 text-amber-800 dark:text-amber-200">{t("three_d.geometry_only")}</p>}
    <div className={focus ? "flex min-h-0 flex-1" : "grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(16rem,1fr)_minmax(14rem,44%)] overflow-auto @[700px]:grid-cols-[minmax(0,1fr)_18rem] @[700px]:grid-rows-1 @[1100px]:grid-cols-[minmax(0,1fr)_20rem]"}>
      <div className="min-h-0 min-w-0 flex-1">
        <Stage key={attempt} path={model.name} data={model.data} onViewer={setViewer} retry={() => retry(n => n + 1)} />
      </div>
      <aside className={focus ? "hidden" : "flex min-h-0 min-w-0 flex-col border-t bg-muted/10 @[700px]:border-s @[700px]:border-t-0"}>
        {viewer && project && <Editor path={model.name} viewer={viewer} {...project} />}
      </aside>
    </div>
  </div>;
}
