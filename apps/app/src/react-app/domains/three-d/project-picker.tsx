import { useEffect, useRef, useState } from "react";
import { Box, Check, Cuboid, Pencil, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { t } from "./messages";
import { renameProject, selectProject, useProjectLibrary, type ProjectCard } from "./project-library";

function ProjectCover({ scope }: { scope: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    let request: AbortController | undefined;
    function load() {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      void import("./model-cache").then(cache => cache.loadProjectCover(scope)).then(async png => {
        if (!png && !signal.aborted) png = await (await import("./legacy-cover")).legacyCover(scope, signal);
        if (!signal.aborted) setSrc(png);
      }).catch(() => {});
    }
    function refresh(event: Event) { if ((event as CustomEvent).detail === scope) load(); }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) {
        request?.abort(); window.removeEventListener("juggle3d-cover", refresh); return;
      }
      window.addEventListener("juggle3d-cover", refresh);
      load();
    });
    observer.observe(ref.current!);
    return () => { request?.abort(); observer.disconnect(); window.removeEventListener("juggle3d-cover", refresh); };
  }, [scope]);
  return <span ref={ref} className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-lg bg-muted ring-1 ring-inset ring-foreground/5 sm:size-16">
    {src ? <img src={src} alt="" className="size-full object-contain" onError={() => setSrc(undefined)} />
      : <Box aria-hidden className="size-6 text-muted-foreground" strokeWidth={1.4} />}
  </span>;
}

function projectError(cause: unknown) {
  const code = cause instanceof Error ? cause.message : "";
  return t(code === "duplicate" ? "three_d.project_duplicate" : code === "name" ? "three_d.project_bad_name" : "three_d.project_storage");
}

export function ProjectPicker({ workspace, session, close, open, action }: {
  workspace: string; session: string; close(): void; open(card: ProjectCard): void; action?: "new" | "switch" | "rename";
}) {
  const { library, current } = useProjectLibrary(workspace, session);
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | undefined>(() =>
    action === "rename" && current ? { id: current.id, name: current.title } : undefined);
  function finishRename() {
    if (action === "rename") { close(); return; }
    const id = editing?.id;
    setEditing(undefined); setError("");
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-three-d-rename="${id}"]`)?.focus());
  }
  function saveName() {
    if (!editing) return;
    try {
      renameProject(workspace, editing.id, editing.name);
      finishRename();
    } catch (cause) { setError(projectError(cause)); }
  }
  function choose(choice: { title: string } | { id: string }) {
    try {
      const card = selectProject(workspace, session, choice);
      open(card);
      close();
    } catch (cause) { setError(projectError(cause)); }
  }
  return <Dialog open onOpenChange={value => { if (!value) close(); }}>
    <DialogContent className="max-h-[85dvh] grid-cols-[minmax(0,1fr)] gap-4 overflow-y-auto p-4 sm:max-w-lg sm:p-6" data-three-d-picker=""
      onKeyDownCapture={event => {
        if (editing && event.key === "Escape") {
          event.stopPropagation();
          if (!event.nativeEvent.isComposing) { event.preventDefault(); finishRename(); }
        }
      }}>
      <DialogTitle className="flex items-center gap-2"><Cuboid className="size-5" />{action === "new" ? t("three_d.project_new")
        : action === "switch" ? t("three_d.project_existing") : action === "rename" && current ? t("three_d.project_rename", { title: current.title }) : t("navigation.juggle3d")}</DialogTitle>
      <DialogDescription>{t("three_d.project_help")}</DialogDescription>
      {(!action || action === "new") && <form className="space-y-2" onSubmit={event => { event.preventDefault(); if (title.trim()) choose({ title }); }}>
        <label className="block text-sm font-medium" htmlFor="three-d-name">{t("three_d.project_new")}</label>
        <div className="flex gap-2">
          <input id="three-d-name" autoFocus disabled={!!editing} maxLength={64} placeholder={t("three_d.project_name")} value={title}
            onChange={e => { setTitle(e.target.value); setError(""); }} className="min-w-0 flex-1 rounded-xl border bg-background px-3 text-sm" />
          <Button type="submit" disabled={!!editing || !library || !title.trim()}><Plus />{t("three_d.project_create")}</Button>
        </div>
      </form>}
      {(!library || (error && !editing)) && <p role="alert" className="text-sm text-destructive">{error || t("three_d.project_storage")}</p>}
      {action !== "new" && <div className="space-y-2 border-t pt-4">
        {!action && <h3 className="text-sm font-medium">{t("three_d.project_existing")}</h3>}
        {library && !library.projects.length && <p className="py-3 text-sm text-muted-foreground">{t("three_d.project_empty")}</p>}
        <div className="max-h-[42dvh] space-y-1 overflow-y-auto overscroll-contain p-0.5">
          {library?.projects.map(project => {
              const active = current?.id === project.id;
              if (action === "rename" && !active) return null;
            const cover = <ProjectCover scope={JSON.stringify([workspace, project.id])} />;
            const rename = t("three_d.project_rename", { title: project.title });
            return <div key={project.id} className="flex items-center gap-1 rounded-xl pe-1 transition-colors hover:bg-muted/40 focus-within:bg-muted/40">
              {editing?.id === project.id ? <div className="flex min-w-0 flex-1 items-center gap-2.5 px-2 py-1.5">
                {cover}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1">
                    <input autoFocus aria-label={rename} maxLength={64} value={editing.name} onFocus={e => e.target.select()}
                      className="h-8 min-w-0 flex-1 rounded-lg border bg-background px-2 text-sm focus-visible:ring-2 focus-visible:ring-ring"
                      onChange={e => { setEditing({ ...editing, name: e.target.value }); setError(""); }}
                      onKeyDown={e => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                          e.preventDefault(); e.stopPropagation(); saveName();
                        }
                      }} />
                    <Button size="icon-sm" type="button" title={t("common.save")} aria-label={t("common.save")} disabled={!editing.name.trim()} onClick={saveName}><Check /></Button>
                    <Button size="icon-sm" type="button" variant="ghost" title={t("common.cancel")} aria-label={t("common.cancel")} onClick={finishRename}><X /></Button>
                  </div>
                  {error && <p role="alert" className="mt-1 text-xs text-destructive">{error}</p>}
                </div>
              </div> : <>
                <button type="button" disabled={!!editing} onClick={() => choose({ id: project.id })} aria-current={active}
                  className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-start focus-visible:ring-2 focus-visible:ring-ring">
                  {cover}
                  <span className="min-w-0 flex-1 space-y-1">
                    <span className="flex items-center gap-1.5">
                      <span className="block truncate text-sm font-medium" title={project.title}>{project.title}</span>
                      {active && <span className="shrink-0 rounded-md bg-teal-600/10 px-1.5 py-0.5 text-xs text-teal-700 dark:text-teal-300">{t("three_d.project_current")}</span>}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">{t("three_d.project_recent")} · {new Date(project.opened).toLocaleString()}</span>
                  </span>
                </button>
                {!action && <Button data-three-d-rename={project.id} type="button" variant="ghost" size="icon-sm" title={rename} aria-label={rename}
                  disabled={!!editing} onClick={() => { setError(""); setEditing({ id: project.id, name: project.title }); }}><Pencil /></Button>}
              </>}
            </div>;
          })}
        </div>
      </div>}
    </DialogContent>
  </Dialog>;
}
