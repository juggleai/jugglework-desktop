/** @jsxImportSource react */
import { useEffect, useRef, useState, type ComponentProps, type CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import type { JuggleGameAction, JuggleGameIssue, JuggleGameProject, JuggleGameResult, JuggleGameTemplate } from "@jugglework/types/desktop-ipc";
import { Download, Gamepad2, MessageSquare, Plus, RotateCw } from "lucide-react";
import { juggleGameOpen, juggleGameClose, juggleGameAction, juggleGameLayout } from "@/app/lib/desktop";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { denSessionUpdatedEvent } from "@/app/lib/den-session-events";
import { isDenCredentialAuthorityChange } from "@/app/lib/toon-factory-auth-lifecycle";
import { t } from "@/i18n";
import { AppNavigationRail } from "./app-navigation-rail";
import { AppInsetSurface } from "./app-inset-surface";
import { AppSecondarySidebarResizeHandle } from "./app-secondary-sidebar-resize-handle";
import { AppSecondarySidebarTopControls } from "./app-secondary-sidebar-top-controls";
import { useUiStateStore } from "./ui-state-store";
import { appInsetSidebarCssWidth, useWorkspaceShellLayout } from "./workspace-shell-layout";
import { hasCloudDocsOccluder } from "../domains/cloud-docs/cloud-docs-visibility";
import { useJuggleGameEnabled } from "./useJuggleGameEnabled";
import { JuggleGameConversation } from "./juggleGameConversation";
import { JuggleGameSidebar, juggleGameCover } from "./jugglegameSidebar";
import { juggleGameBytes, juggleGamePlaytestBadge } from "./juggleGameHandoff";
import { workspaceSessionRoute } from "./workspace-routes";

const button = "inline-flex items-center justify-center gap-2 rounded-lg border border-dls-border px-3 py-2 text-sm hover:bg-dls-active disabled:opacity-50";
const primary = "inline-flex items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50";
/** Below this the three columns stop fitting side by side and become drawers. */
const COMPACT_WIDTH = 1024;

const lastProjectKey = (workspaceId: string) => `jugglegame:last:${workspaceId}`;
function readLastProject(workspaceId: string) {
  try { return sessionStorage.getItem(lastProjectKey(workspaceId)) ?? ""; } catch { return ""; }
}
function rememberLastProject(workspaceId: string, id: string) {
  try { sessionStorage.setItem(lastProjectKey(workspaceId), id); } catch { /* storage can be unavailable */ }
}

export function JuggleGamePage(props: ComponentProps<typeof AppNavigationRail>) {
  const enabled = useJuggleGameEnabled();
  const navigate = useNavigate();
  const sidebarOpen = useUiStateStore(state => state.sidebarOpen);
  const toggleSidebar = useUiStateStore(state => state.toggleSidebar);
  const { leftSidebarResizing, leftSidebarWidth, startLeftSidebarResize } = useWorkspaceShellLayout({ expandedRightWidth: 520 });
  const pageStyle = { "--jugglework-left-sidebar-width": appInsetSidebarCssWidth(leftSidebarWidth) } as CSSProperties;
  const [projects, setProjects] = useState<JuggleGameProject[]>([]);
  const [selected, setSelected] = useState<JuggleGameProject>();
  const [templates, setTemplates] = useState<JuggleGameTemplate[]>([]);
  const [templateId, setTemplateId] = useState("tidebreaker");
  const [speed, setSpeed] = useState(1);
  const [title, setTitle] = useState(t("jugglegame.template"));
  const [brief, setBrief] = useState("");
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [exported, setExported] = useState<JuggleGameResult | null>(null);
  const [issues, setIssues] = useState<JuggleGameIssue[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [workspaceRoot, setWorkspaceRoot] = useState("");
  const [chatOpen, setChatOpen] = useState(true);
  // A drawer covers the canvas, so it never opens on its own.
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [compact, setCompact] = useState(false);
  const lease = useRef("");
  const viewport = useRef<HTMLDivElement>(null);
  const columns = useRef<HTMLDivElement>(null);
  const libraryTrigger = useRef<HTMLButtonElement>(null);
  const panelTrigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!enabled) { setError(t(isDesktopRuntime() ? "jugglegame.disabled" : "jugglegame.desktop")); setSelected(undefined); setProjects([]); setBusy(false); return; }
    const id = crypto.randomUUID();
    lease.current = id;
    setProjects([]); setSelected(undefined); setCreating(false); setError(""); setNotice(""); setBusy(true);
    void juggleGameOpen(props.workspaceId, id).then(async ({ projects: items, workspaceRoot: root }) => {
      if (lease.current !== id) return;
      setProjects(items);
      if (root) setWorkspaceRoot(root);
      const { templates: library } = await juggleGameAction(id, { kind: "templates" });
      if (lease.current === id && library?.length) { setTemplates(library); setTemplateId(library[0].id); }
      if (items.length) {
        // Returning from the session page must land on the same project, not the first one.
        const remembered = readLastProject(props.workspaceId);
        const target = items.find(item => item.id === remembered) ?? items[0];
        const { project } = await juggleGameAction(id, { kind: "open", id: target.id });
        if (lease.current === id && project) { setSelected(project); setSpeed(project.speed); }
      }
    }).catch(e => { if (lease.current === id) setError(String(e.message ?? e)); })
      .finally(() => { if (lease.current === id) setBusy(false); });
    const revoke = (event: WindowEventMap[typeof denSessionUpdatedEvent]) => {
      if (isDenCredentialAuthorityChange(event.detail)) {
        lease.current = ""; setSelected(undefined); setProjects([]); setBusy(false); setError(t("jugglegame.account_changed"));
        void juggleGameClose(id).catch(() => {});
      }
    };
    window.addEventListener(denSessionUpdatedEvent, revoke);
    return () => {
      window.removeEventListener(denSessionUpdatedEvent, revoke);
      lease.current = ""; void juggleGameClose(id).catch(() => {});
    };
  }, [props.workspaceId, attempt, enabled]);

  useEffect(() => {
    if (selected?.id) rememberLastProject(props.workspaceId, selected.id);
  }, [selected?.id, props.workspaceId]);

  // The window is resizable and the rail can collapse, so the surface itself decides the layout
  // instead of a viewport-level breakpoint that the shell would override.
  useEffect(() => {
    const frame = columns.current;
    if (!frame) return;
    const measure = () => setCompact(frame.clientWidth > 0 && frame.clientWidth < COMPACT_WIDTH);
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    measure();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const frame = viewport.current, id = lease.current;
    if (!frame || !id || !selected) return;
    const update = () => {
      const rect = frame.getBoundingClientRect();
      const overlay = hasCloudDocsOccluder(rect) || Array.from(document.querySelectorAll('[data-app-rail-tooltip], [data-jugglework-toast]')).some(el => {
        const r = el.getBoundingClientRect();
        return r.width && r.height && r.left < rect.right && r.right > rect.left && r.top < rect.bottom && r.bottom > rect.top;
      });
      void juggleGameLayout(id, overlay ? null : rect.toJSON()).catch(() => {});
    };
    const resize = new ResizeObserver(update); resize.observe(frame);
    const overlays = new MutationObserver(update);
    overlays.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "class", "data-state"] });
    window.addEventListener("resize", update); update();
    return () => {
      resize.disconnect(); overlays.disconnect(); window.removeEventListener("resize", update);
      void juggleGameLayout(id, null).catch(() => {});
    };
  }, [selected, creating]);

  useEffect(() => {
    if (!compact || (!libraryOpen && !panelOpen)) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (libraryOpen) closeLibrary();
      else if (panelOpen) closePanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [compact, libraryOpen, panelOpen]);

  async function bindSession(target: JuggleGameProject, sessionId: string) {
    await run({ kind: "bind", id: target.id, revision: target.revision, sessionId });
  }

  async function run(action: JuggleGameAction) {
    const id = lease.current;
    if (busy || !id) return;
    setBusy(true); setError(""); setNotice(""); setExported(null);
    try {
      const result = await juggleGameAction(id, action);
      if (lease.current !== id) return;
      if (result.projects) setProjects(result.projects);
      if (result.issues) setIssues(result.issues);
      if (result.project) { setSelected(result.project); setSpeed(result.project.speed); setCreating(false); }
      if (action.kind === "export") {
        if (result.exported) setExported(result);
        else if (result.canceled) setNotice(t("jugglegame.export_cancelled"));
      }
    } catch (e) {
      if (lease.current === id) setError(e instanceof Error ? e.message : String(e));
    } finally { if (lease.current === id) setBusy(false); }
  }

  function closeLibrary() {
    setLibraryOpen(false);
    libraryTrigger.current?.focus();
  }
  function closePanel() {
    setPanelOpen(false);
    panelTrigger.current?.focus();
  }

  const playtestBadge = juggleGamePlaytestBadge(selected?.checks?.playtest);
  const panelVisible = compact ? panelOpen : chatOpen;
  const showProject = Boolean(selected && !creating);
  const sidebarProps = {
    projects,
    selectedId: selected?.id,
    templates,
    templateId,
    busy,
    creating,
    onOpenProject: (id: string) => void run({ kind: "open", id }),
    onSelectTemplate: (candidate: JuggleGameTemplate) => { setTemplateId(candidate.id); setTitle(candidate.title); setCreating(true); setNotice(""); },
    onNew: () => { setCreating(true); setNotice(""); },
  };

  return (
    <div className="relative flex h-full min-h-0 w-full overflow-hidden bg-dls-sidebar mac:titlebar-drag" style={pageStyle} data-testid="jugglegame-surface">
      <AppNavigationRail {...props} />
      {!compact && <AppSecondarySidebarTopControls sidebarOpen={sidebarOpen} onToggleSidebar={toggleSidebar} />}
      <AppInsetSurface className="flex-col" testId="jugglegame-inset">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-dls-border px-5 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <h1 className="flex items-center gap-2 font-semibold"><Gamepad2 size={20} />{t("navigation.jugglegame")}</h1>
            {selected?.externalEdit && (
              <span className="rounded-full border border-amber-7 px-2 py-0.5 text-xs text-amber-11" data-testid="jugglegame-external-edit">
                {t("jugglegame.external_edit")}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {compact && (
              <button ref={libraryTrigger} className={button} aria-expanded={libraryOpen} aria-controls="jugglegame-library"
                onClick={() => { setPanelOpen(false); setLibraryOpen(open => !open); }}>
                {t("jugglegame.library")}
              </button>
            )}
            <button className={button} disabled={busy} onClick={() => { setCreating(true); setNotice(""); }}><Plus size={16} />{t("jugglegame.new")}</button>
            {showProject && (
              <button ref={panelTrigger} className={button} aria-pressed={panelVisible} aria-controls="jugglegame-panel"
                onClick={() => { if (compact) setLibraryOpen(false); if (compact) setPanelOpen(open => !open); else setChatOpen(open => !open); }}>
                <MessageSquare size={16} />{t("jugglegame.panel")}
              </button>
            )}
            {showProject && selected?.sessionId && (
              <button className={button} data-testid="jugglegame-open-session"
                onClick={() => navigate(workspaceSessionRoute(props.workspaceId, selected.sessionId))}>
                {t("jugglegame.open_session")}
              </button>
            )}
          </div>
        </header>
        {error && <div role="alert" className="flex items-center justify-between gap-3 px-5 py-2 text-sm text-destructive">
          {error}<button className={button} onClick={() => setAttempt(n => n + 1)}>{t("jugglegame.retry")}</button>
        </div>}
        {notice && <div role="status" className="px-5 py-2 text-sm">{notice}</div>}
        {exported?.exported && (
          <div role="status" data-testid="jugglegame-export-summary" className="space-y-1 border-b border-dls-border px-5 py-2 text-sm">
            <p>
              {t("jugglegame.export_summary", {
                files: exported.files ?? 0,
                size: juggleGameBytes(exported.bytes ?? 0),
                revision: (exported.revision ?? "").slice(0, 7),
                path: exported.path ?? "",
              })}
            </p>
            {exported.artifact === "backup" && <p className="text-muted-foreground">{t("jugglegame.export_backup_note")}</p>}
            {exported.revisionChanged && <p className="text-amber-11">{t("jugglegame.export_updated")}</p>}
          </div>
        )}
        <div ref={columns} className="relative flex min-h-0 flex-1 overflow-hidden" data-testid="jugglegame-columns">
          {compact && (libraryOpen || panelOpen) && (
            <button type="button" aria-label={t("jugglegame.close")} className="absolute inset-0 z-10 cursor-default bg-transparent"
              onClick={() => { if (libraryOpen) closeLibrary(); else closePanel(); }} />
          )}
          {compact ? (libraryOpen && (
            <div id="jugglegame-library" className="absolute inset-y-0 left-0 z-20 flex w-[min(320px,85%)] flex-col overflow-hidden border-r border-dls-border bg-[var(--app-secondary-sidebar-bg)] shadow-[var(--dls-shell-shadow)]">
              <JuggleGameSidebar {...sidebarProps} onNavigate={closeLibrary} />
            </div>
          )) : (
            <>
              <div className={`h-full shrink-0 overflow-hidden transition-[width] duration-200 ease-linear ${sidebarOpen ? "w-[var(--jugglework-left-sidebar-width)]" : "w-0"}`} data-app-secondary-sidebar-frame>
                {sidebarOpen ? <JuggleGameSidebar {...sidebarProps} /> : null}
              </div>
              {sidebarOpen ? <AppSecondarySidebarResizeHandle resizing={leftSidebarResizing} onPointerDown={startLeftSidebarResize} /> : null}
            </>
          )}
          <main className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-testid="jugglegame-main">
            {selected && !creating ? (
              <>
                <div className="flex flex-wrap items-center gap-3 border-b border-dls-border px-5 py-2">
                  {selected.remixOf === "tidebreaker" && (
                    <label className="flex items-center gap-2 text-sm">{t("jugglegame.speed")}
                      <input type="range" min="0.6" max="2" step="0.1" value={speed} disabled={busy} onChange={e => setSpeed(Number(e.target.value))} />
                      <output className="min-w-9 tabular-nums">{speed.toFixed(1)}×</output>
                    </label>
                  )}
                  <button className={button} disabled={busy || speed === selected.speed} hidden={selected.remixOf !== "tidebreaker"} onClick={() => void run({ kind: "tune", id: selected.id, revision: selected.revision, speed })}>{t("jugglegame.save")}</button>
                  <button className={button} disabled={busy} onClick={() => void run({ kind: "validate", id: selected.id })}>{t("jugglegame.validate")}</button>
                  <button className={button} disabled={busy} onClick={() => void run({ kind: "open", id: selected.id })}><RotateCw size={15} />{t("jugglegame.refresh")}</button>
                  <button className={button} disabled={busy} onClick={() => void run({ kind: "export", id: selected.id, revision: selected.revision, confirmExternal: selected.externalEdit === true })}><Download size={15} />{t(selected.externalEdit ? "jugglegame.export_confirm" : "jugglegame.export_package")}</button>
                  <button className={button} disabled={busy} onClick={() => void run({ kind: "export", id: selected.id, revision: selected.revision, format: "playable", confirmExternal: selected.externalEdit === true })}>{t("jugglegame.export_playable")}</button>
                  <button className={button} disabled={busy} onClick={() => void run({ kind: "export", id: selected.id, revision: selected.revision, artifact: "backup" })}>{t("jugglegame.export_backup")}</button>
                </div>
                {!!issues.length && (
                  <ul aria-label={t("jugglegame.issues")} className="space-y-1 border-t border-dls-border px-5 py-2 text-sm">
                    {issues.map((issue, index) => (
                      <li key={`${issue.code}-${index}`} className={issue.level === "error" ? "text-destructive" : "text-muted-foreground"}>
                        {issue.file ? `${issue.file}：` : ""}{issue.message}
                      </li>
                    ))}
                  </ul>
                )}
                <div ref={viewport} aria-label={selected.title} className="min-h-0 flex-1 bg-dls-surface-muted" />
                <div className="flex shrink-0 flex-wrap items-center gap-3 border-t border-dls-border px-5 py-2 text-xs text-dls-secondary" data-testid="jugglegame-statusbar">
                  <span data-testid="jugglegame-status">{t(`jugglegame.status.${selected.status}`)} · {t("jugglegame.revision")} {selected.revision.slice(0, 7)}</span>
                  {selected.checks?.validate && (
                    <span data-testid="jugglegame-checks">
                      {selected.checks.validate.stale
                        ? t("jugglegame.stale")
                        : selected.checks.validate.ok
                          ? t("jugglegame.checked")
                          : `${t("jugglegame.issues")} ${selected.checks.validate.errors}`}
                    </span>
                  )}
                  {playtestBadge && (
                    <span data-testid="jugglegame-playtest">
                      {playtestBadge === "stale"
                        ? t("jugglegame.playtest_stale")
                        : playtestBadge === "unverified"
                          ? t("jugglegame.playtest_unverified")
                          : playtestBadge === "passed"
                            ? t("jugglegame.playtest_ok")
                            : `${t("jugglegame.playtest_failed")} ${selected.checks?.playtest?.failures ?? 0}`}
                    </span>
                  )}
                  {busy && <span role="status">{t("jugglegame.working")}</span>}
                  {selected.brief && (
                    <span className="min-w-0 flex-1 truncate" title={selected.brief} data-testid="jugglegame-brief">{selected.brief}</span>
                  )}
                </div>
              </>
            ) : busy && !projects.length ? (
              <p role="status" className="p-6 text-muted-foreground">{t("jugglegame.loading")}</p>
            ) : (
              <div className="min-h-0 overflow-auto p-5 sm:p-8">
                <h2 className="mb-1 text-lg font-semibold">{t("jugglegame.new")}</h2>
                <p className="mb-4 max-w-xl text-sm text-muted-foreground">{t("jugglegame.choose_hint")}</p>
                <form className="max-w-xl space-y-4 rounded-xl border border-dls-border p-5"
                  onSubmit={e => {
                    e.preventDefault();
                    if (brief.trim()) void run({ kind: "create", brief: brief.trim(), templateId });
                    else void run({ kind: "remix", title, templateId });
                  }}>
                  {templates.find(candidate => candidate.id === templateId) && (
                    <div className="flex items-center gap-3" data-testid="jugglegame-chosen-template">
                      {juggleGameCover(templateId)
                        ? <img src={juggleGameCover(templateId)} alt="" className="h-12 w-20 rounded-lg border border-dls-border object-cover" />
                        : null}
                      <p className="text-sm text-muted-foreground">{titlesOf(templates, templateId)}</p>
                    </div>
                  )}
                  <label className="flex flex-col gap-1 text-sm">{t("jugglegame.brief")}
                    <textarea className="min-h-24 rounded-lg border border-dls-border bg-background px-3 py-2"
                      maxLength={4000} placeholder={t("jugglegame.brief_hint")} value={brief}
                      onChange={e => setBrief(e.target.value)} />
                  </label>
                  <label className="flex flex-col gap-1 text-sm">{t("jugglegame.name")}
                    <input className="rounded-lg border border-dls-border bg-background px-3 py-2" maxLength={100} value={title} onChange={e => setTitle(e.target.value)} />
                  </label>
                  <p className="text-sm text-muted-foreground">{t("jugglegame.intro")}</p>
                  <div className="flex flex-wrap gap-2">
                    <button className={primary} disabled={busy || !brief.trim()}><Plus size={15} />{t("jugglegame.start")}</button>
                    <button type="button" className={button} disabled={busy || !title.trim()} onClick={() => void run({ kind: "remix", title, templateId })}>
                      {t("jugglegame.remix")}
                    </button>
                  </div>
                </form>
              </div>
            )}
          </main>
          {selected && !creating && panelVisible && (
            <aside id="jugglegame-panel" aria-label={t("jugglegame.panel")} data-testid="jugglegame-chat"
              className={compact
                ? "absolute inset-y-0 right-0 z-20 flex w-[min(380px,90%)] flex-col overflow-hidden border-l border-dls-border bg-background shadow-[var(--dls-shell-shadow)]"
                : "flex w-[380px] shrink-0 flex-col overflow-hidden border-l border-dls-border"}>
              {workspaceRoot
                ? <JuggleGameConversation workspaceId={props.workspaceId} workspaceRoot={workspaceRoot}
                    sessionId={selected.sessionId} project={selected} visible
                    onOpenSession={selected.sessionId ? () => navigate(workspaceSessionRoute(props.workspaceId, selected.sessionId)) : undefined}
                    onBindSession={sessionId => bindSession(selected, sessionId)} />
                : <p role="status" className="p-4 text-sm text-muted-foreground">{t("jugglegame.chat_connecting")}</p>}
            </aside>
          )}
        </div>
      </AppInsetSurface>
    </div>
  );
}

function titlesOf(templates: JuggleGameTemplate[], id: string) {
  const found = templates.find(candidate => candidate.id === id);
  return found ? `${found.title} · ${found.description}` : "";
}
