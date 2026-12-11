/** @jsxImportSource react */
import { useEffect, useRef, useState, type ComponentProps } from "react";
import type { OpenGameAction, OpenGameProject } from "@jugglework/types/desktop-ipc";
import { Gamepad2, Download, Plus, RotateCw } from "lucide-react";
import { openGameOpen, openGameClose, openGameAction, openGameLayout } from "@/app/lib/desktop";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { denSessionUpdatedEvent } from "@/app/lib/den-session-events";
import { isDenCredentialAuthorityChange } from "@/app/lib/toon-factory-auth-lifecycle";
import { t } from "@/i18n";
import { AppNavigationRail } from "./app-navigation-rail";
import { AppInsetSurface } from "./app-inset-surface";
import { hasCloudDocsOccluder } from "../domains/cloud-docs/cloud-docs-visibility";
import { useOpenGameEnabled } from "./useOpenGameEnabled";
import cover from "../../../../../modules/openGame/templates/tidebreaker/cover.webp";

const button = "inline-flex items-center justify-center gap-2 rounded-lg border border-dls-border px-3 py-2 text-sm hover:bg-dls-active disabled:opacity-50";
const primary = "inline-flex items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50";

export function OpenGamePage(props: ComponentProps<typeof AppNavigationRail>) {
  const enabled = useOpenGameEnabled();
  const [projects, setProjects] = useState<OpenGameProject[]>([]);
  const [selected, setSelected] = useState<OpenGameProject>();
  const [speed, setSpeed] = useState(1);
  const [title, setTitle] = useState(t("opengame.template"));
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [attempt, setAttempt] = useState(0);
  const lease = useRef("");
  const viewport = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!enabled) { setError(t(isDesktopRuntime() ? "opengame.disabled" : "opengame.desktop")); setSelected(undefined); setProjects([]); setBusy(false); return; }
    const id = crypto.randomUUID();
    lease.current = id;
    setProjects([]); setSelected(undefined); setCreating(false); setError(""); setNotice(""); setBusy(true);
    void openGameOpen(props.workspaceId, id).then(async ({ projects: items }) => {
      if (lease.current !== id) return;
      setProjects(items);
      if (items.length) {
        const { project } = await openGameAction(id, { kind: "open", id: items[0].id });
        if (lease.current === id && project) { setSelected(project); setSpeed(project.speed); }
      }
    }).catch(e => { if (lease.current === id) setError(String(e.message ?? e)); })
      .finally(() => { if (lease.current === id) setBusy(false); });
    const revoke = (event: WindowEventMap[typeof denSessionUpdatedEvent]) => {
      if (isDenCredentialAuthorityChange(event.detail)) {
        lease.current = ""; setSelected(undefined); setProjects([]); setBusy(false); setError(t("opengame.account_changed"));
        void openGameClose(id).catch(() => {});
      }
    };
    window.addEventListener(denSessionUpdatedEvent, revoke);
    return () => {
      window.removeEventListener(denSessionUpdatedEvent, revoke);
      lease.current = ""; void openGameClose(id).catch(() => {});
    };
  }, [props.workspaceId, attempt, enabled]);

  useEffect(() => {
    const frame = viewport.current, id = lease.current;
    if (!frame || !id || !selected) return;
    const update = () => {
      const rect = frame.getBoundingClientRect();
      const overlay = hasCloudDocsOccluder(rect) || Array.from(document.querySelectorAll('[data-app-rail-tooltip], [data-jugglework-toast]')).some(el => {
        const r = el.getBoundingClientRect();
        return r.width && r.height && r.left < rect.right && r.right > rect.left && r.top < rect.bottom && r.bottom > rect.top;
      });
      void openGameLayout(id, overlay ? null : rect.toJSON()).catch(() => {});
    };
    const resize = new ResizeObserver(update); resize.observe(frame);
    const overlays = new MutationObserver(update);
    overlays.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "class", "data-state"] });
    window.addEventListener("resize", update); update();
    return () => {
      resize.disconnect(); overlays.disconnect(); window.removeEventListener("resize", update);
      void openGameLayout(id, null).catch(() => {});
    };
  }, [selected, creating]);

  async function run(action: OpenGameAction) {
    const id = lease.current;
    if (busy || !id) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await openGameAction(id, action);
      if (lease.current !== id) return;
      if (result.projects) setProjects(result.projects);
      if (result.project) { setSelected(result.project); setSpeed(result.project.speed); setCreating(false); }
      if (result.exported) setNotice(t("opengame.exported"));
    } catch (e) {
      if (lease.current === id) setError(e instanceof Error ? e.message : String(e));
    } finally { if (lease.current === id) setBusy(false); }
  }

  return (
    <div className="absolute inset-0 flex min-h-0 overflow-hidden bg-dls-sidebar mac:titlebar-drag" data-testid="opengame-surface">
      <AppNavigationRail {...props} />
      <AppInsetSurface className="flex-col">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-dls-border px-5 py-3">
          <h1 className="flex items-center gap-2 font-semibold"><Gamepad2 size={20} />{t("navigation.opengame")}</h1>
          {!!projects.length && <div className="flex items-center gap-2">
            <select aria-label={t("opengame.projects")} className="max-w-48 rounded-lg border border-dls-border bg-background px-2 py-2 text-sm"
              disabled={busy} value={creating ? "" : selected?.id ?? ""} onChange={e => void run({ kind: "open", id: e.target.value })}>
              <option value="" disabled>{t("opengame.projects")}</option>
              {projects.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
            <button className={button} disabled={busy} onClick={() => { setCreating(true); setNotice(""); }}><Plus size={16} />{t("opengame.new")}</button>
          </div>}
        </header>
        {error && <div role="alert" className="flex items-center justify-between gap-3 px-5 py-2 text-sm text-destructive">
          {error}<button className={button} onClick={() => setAttempt(n => n + 1)}>{t("opengame.retry")}</button>
        </div>}
        {notice && <div role="status" className="px-5 py-2 text-sm">{notice}</div>}
        {selected && !creating ? <>
          <div className="flex flex-wrap items-center gap-3 px-5 py-3">
            <label className="flex items-center gap-2 text-sm">{t("opengame.speed")}
              <input type="range" min="0.6" max="2" step="0.1" value={speed} disabled={busy} onChange={e => setSpeed(Number(e.target.value))} />
              <output className="min-w-9 tabular-nums">{speed.toFixed(1)}×</output>
            </label>
            <button className={button} disabled={busy || speed === selected.speed} onClick={() => void run({ kind: "tune", id: selected.id, revision: selected.revision, speed })}>{t("opengame.save")}</button>
            <button className={button} disabled={busy} onClick={() => void run({ kind: "open", id: selected.id })}><RotateCw size={15} />{t("opengame.refresh")}</button>
            <button className={button} disabled={busy} onClick={() => void run({ kind: "export", id: selected.id })}><Download size={15} />{t("opengame.export")}</button>
          </div>
          <div ref={viewport} aria-label={selected.title} className="min-h-0 flex-1 bg-black" />
        </> : busy ? <p role="status" className="p-6 text-muted-foreground">{t("opengame.loading")}</p> : !error || projects.length ? (
          <div className="min-h-0 overflow-auto p-5 sm:p-8">
            <div className="max-w-xl overflow-hidden rounded-xl border border-dls-border">
              <img src={cover} alt={t("opengame.template")} className="aspect-video w-full object-cover" />
              <form className="space-y-4 p-5" onSubmit={e => { e.preventDefault(); void run({ kind: "remix", title }); }}>
                <h2 className="text-lg font-semibold">{t("opengame.template")}</h2>
                <p className="text-sm text-muted-foreground">{t("opengame.intro")}</p>
                <label className="flex flex-col gap-1 text-sm">{t("opengame.name")}
                  <input className="rounded-lg border border-dls-border bg-background px-3 py-2" required maxLength={100} value={title} onChange={e => setTitle(e.target.value)} />
                </label>
                <button className={primary} disabled={busy || !title.trim()}><Plus size={15} />{t("opengame.new")}</button>
              </form>
            </div>
          </div>
        ) : null}
      </AppInsetSurface>
    </div>
  );
}
