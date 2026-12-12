/** @jsxImportSource react */
import { useCallback, useEffect, useRef, useState, type ComponentProps, type CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import type { JuggleGameAction, JuggleGameIssue, JuggleGameProject, JuggleGameResult, JuggleGameTemplate } from "@jugglework/types/desktop-ipc";
import { Download, FileCode2, Gamepad2, MessageSquare, Plus, RotateCw } from "lucide-react";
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
import { cancelDraft, draftAction, emptyDraft, startDraft, type JuggleGameDraft } from "./jugglegameDraft";
import { juggleGameIsCompact, juggleGameOccluded } from "./jugglegameLayout";
import { JUGGLEGAME_DEVICE_CHIPS, juggleGameDeviceById, juggleGameStageRect, type JuggleGameDeviceId } from "./jugglegameDevice";
import { JuggleGameFilePanel } from "./jugglegameFilesPanel";
import { JuggleGameCheckPanel, JuggleGameCreatePanel } from "./jugglegamePanel";
import { JuggleGameSidebar, juggleGameCover } from "./jugglegameSidebar";
import { juggleGameBytes, juggleGamePlaytestBadge } from "./juggleGameHandoff";
import { workspaceSessionRoute } from "./workspace-routes";

const button = "inline-flex items-center justify-center gap-2 rounded-lg border border-dls-border px-3 py-2 text-sm hover:bg-dls-active disabled:opacity-50";
const primary = "inline-flex items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50";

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
  const [draft, setDraft] = useState<JuggleGameDraft>(emptyDraft);
  const [speed, setSpeed] = useState(1);
  const creating = draft.open;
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
  const [filesOpen, setFilesOpen] = useState(false);
  // "fit" means no device frame: the whole stage is the game's viewport, as before.
  const [device, setDevice] = useState<"fit" | JuggleGameDeviceId>("fit");
  const [stage, setStage] = useState({ width: 0, height: 0, scale: 0 });
  const lease = useRef("");
  const viewport = useRef<HTMLDivElement>(null);
  const stageArea = useRef<HTMLDivElement>(null);
  const filesTrigger = useRef<HTMLButtonElement>(null);
  const columns = useRef<HTMLDivElement>(null);
  const libraryTrigger = useRef<HTMLButtonElement>(null);
  const panelTrigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!enabled) { setError(t(isDesktopRuntime() ? "jugglegame.disabled" : "jugglegame.desktop")); setSelected(undefined); setProjects([]); setBusy(false); return; }
    const id = crypto.randomUUID();
    lease.current = id;
    setProjects([]); setSelected(undefined); setDraft(cancelDraft()); setError(""); setNotice(""); setBusy(true);
    void juggleGameOpen(props.workspaceId, id).then(async ({ projects: items, workspaceRoot: root }) => {
      if (lease.current !== id) return;
      setProjects(items);
      if (root) setWorkspaceRoot(root);
      const { templates: library } = await juggleGameAction(id, { kind: "templates" });
      if (lease.current === id && library?.length) setTemplates(library);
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

  // the device frame is the rectangle the sandbox is given, so its size is computed from the space
  // available rather than by scaling a picture: the game itself believes it is a phone.
  useEffect(() => {
    const area = stageArea.current;
    if (!area) return;
    const preset = juggleGameDeviceById(device);
    const measure = () => {
      const rect = area.getBoundingClientRect();
      setStage(current => {
        const next = juggleGameStageRect({ width: rect.width, height: rect.height }, preset);
        return next.width === current.width && next.height === current.height && next.scale === current.scale ? current : next;
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    measure();
    return () => observer.disconnect();
  }, [device, compact, selected?.id, creating]);

  // The window is resizable and the rail can collapse, so the surface itself decides the layout
  // instead of a viewport-level breakpoint that the shell would override.
  useEffect(() => {
    const frame = columns.current;
    if (!frame) return;
    const measure = () => setCompact(juggleGameIsCompact(frame.clientWidth));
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
      const overlays = Array.from(document.querySelectorAll("[data-app-rail-tooltip], [data-jugglework-toast]"))
        .map(el => el.getBoundingClientRect().toJSON());
      const covered = hasCloudDocsOccluder(rect) || juggleGameOccluded(rect.toJSON(), overlays, compact && (libraryOpen || panelOpen || filesOpen));
      void juggleGameLayout(id, covered ? null : rect.toJSON()).catch(() => {});
    };
    const resize = new ResizeObserver(update); resize.observe(frame);
    const overlays = new MutationObserver(update);
    overlays.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "class", "data-state"] });
    window.addEventListener("resize", update); update();
    return () => {
      resize.disconnect(); overlays.disconnect(); window.removeEventListener("resize", update);
      void juggleGameLayout(id, null).catch(() => {});
    };
  }, [selected, creating, compact, libraryOpen, panelOpen, device, filesOpen]);

  useEffect(() => {
    if (!compact || (!libraryOpen && !panelOpen && !filesOpen)) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // An unstarted draft is cancellable from the keyboard too: closing the panel is cancelling.
      if (creating && panelOpen) cancelCreate();
      else if (filesOpen) closeFiles();
      else if (libraryOpen) closeLibrary();
      else if (panelOpen) closePanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [compact, libraryOpen, panelOpen, filesOpen, creating]);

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
      if (result.project) { setSelected(result.project); setSpeed(result.project.speed); setDraft(cancelDraft()); }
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
  function closeFiles() {
    setFilesOpen(false);
    filesTrigger.current?.focus();
  }

  /** The file panel is a reader over the lease, so it goes through the same action as everything else. */
  const filesProjectId = selected?.id ?? "";
  const listFiles = useCallback(async () => {
    const id = lease.current;
    if (!id || !filesProjectId) return {};
    const result = await juggleGameAction(id, { kind: "files", id: filesProjectId });
    return { listing: result.listing ?? [] };
  }, [filesProjectId]);
  const readFile = useCallback(async (path: string) => {
    const id = lease.current;
    if (!id || !filesProjectId) throw new Error(t("jugglegame.files_unavailable"));
    return await juggleGameAction(id, { kind: "file", id: filesProjectId, path });
  }, [filesProjectId]);

  /** Starting a game is only useful next to the brief, so the panel opens with the form. */
  function startCreate(template?: JuggleGameTemplate) {
    setDraft(current => startDraft(templates, template?.id ?? (current.templateId || undefined)));
    setNotice("");
    if (compact) { setLibraryOpen(false); setPanelOpen(true); }
    else setChatOpen(true);
  }

  function cancelCreate() {
    setDraft(cancelDraft());
    setNotice("");
    if (compact) closePanel();
    else panelTrigger.current?.focus();
  }

  /** One submit path for the form, the copy button and the keyboard: the draft decides the action. */
  function submitDraft(options?: { remix?: boolean }) {
    const action = draftAction(options?.remix ? { ...draft, brief: "" } : draft);
    if (action) void run(action);
  }

  const playtestBadge = juggleGamePlaytestBadge(selected?.checks?.playtest);
  const panelVisible = compact ? panelOpen : chatOpen;
  const showProject = Boolean(selected && !creating);
  const sidebarProps = {
    projects,
    selectedId: selected?.id,
    templates,
    templateId: draft.templateId,
    busy,
    creating,
    onOpenProject: (id: string) => void run({ kind: "open", id }),
    onSelectTemplate: (candidate: JuggleGameTemplate) => startCreate(candidate),
    onNew: () => startCreate(),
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
            <button className={button} disabled={busy} onClick={() => startCreate()}><Plus size={16} />{t("jugglegame.new")}</button>
            {(showProject || creating) && (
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
            {!enabled ? (
              // Nothing here works without the local service, so no shelf and no canvas: just why.
              <p role="status" className="p-6 text-sm text-muted-foreground" data-testid="jugglegame-blocked">
                {t(isDesktopRuntime() ? "jugglegame.disabled" : "jugglegame.desktop")}
              </p>
            ) : selected && !creating ? (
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
                  <button ref={filesTrigger} className={button} aria-pressed={filesOpen} aria-controls="jugglegame-files"
                    data-testid="jugglegame-files-toggle" disabled={busy} onClick={() => setFilesOpen(open => !open)}>
                    <FileCode2 size={15} />{t("jugglegame.files")}
                  </button>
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
                <div className="flex flex-wrap items-center gap-2 border-t border-dls-border px-5 py-2" data-testid="jugglegame-device"
                  role="group" aria-label={t("jugglegame.device")}>
                  {JUGGLEGAME_DEVICE_CHIPS.map(chip => (
                    <button key={chip.id} type="button" aria-pressed={device === chip.id} disabled={busy}
                      className={`rounded-full border px-3 py-1 text-xs ${device === chip.id ? "border-primary bg-dls-active" : "border-dls-border hover:bg-dls-hover"}`}
                      onClick={() => setDevice(chip.id)}>{t(chip.label)}</button>
                  ))}
                  <span className="text-xs tabular-nums text-dls-secondary" data-testid="jugglegame-device-size">
                    {juggleGameDeviceById(device) ? `${juggleGameDeviceById(device)!.width} × ${juggleGameDeviceById(device)!.height}` : t("jugglegame.device_fit")}
                  </span>
                </div>
                <div className="flex min-h-0 flex-1 overflow-hidden">
                  <div ref={stageArea} className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-dls-surface-muted">
                    <div ref={viewport} aria-label={selected.title} data-testid="jugglegame-viewport"
                      className="overflow-hidden rounded-xl border border-dls-border bg-dls-surface-muted shadow-[var(--dls-shell-shadow)]"
                      style={{ width: stage.width, height: stage.height }} />
                  </div>
                  {filesOpen && !compact && (
                    <JuggleGameFilePanel projectId={selected.id} revision={selected.revision} listFiles={listFiles} readFile={readFile}
                      onClose={closeFiles} className="w-[340px] shrink-0 border-l" />
                  )}
                </div>
                {filesOpen && compact && (
                  <JuggleGameFilePanel projectId={selected.id} revision={selected.revision} listFiles={listFiles} readFile={readFile}
                    onClose={closeFiles}
                    className="absolute inset-y-0 right-0 z-20 w-[min(360px,90%)] border-l shadow-[var(--dls-shell-shadow)]" />
                )}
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
            ) : busy && !projects.length && !templates.length ? (
              <p role="status" className="p-6 text-muted-foreground">{t("jugglegame.loading")}</p>
            ) : (
              <div className="min-h-0 overflow-auto p-5 sm:p-8" data-testid="jugglegame-library-canvas">
                <h2 className="mb-1 text-lg font-semibold">{t(creating ? "jugglegame.new" : "jugglegame.my_games")}</h2>
                <p className="mb-4 max-w-xl text-sm text-muted-foreground">{t("jugglegame.choose_hint")}</p>
                {!creating && (
                  <button className={primary} disabled={busy} onClick={() => startCreate()}><Plus size={15} />{t("jugglegame.new")}</button>
                )}
                <ul className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label={t("jugglegame.templates")} data-testid="jugglegame-template-cards">
                  {templates.map(candidate => {
                    const active = creating && candidate.id === draft.templateId;
                    const cover = juggleGameCover(candidate.id);
                    return (
                      <li key={candidate.id}>
                        <button type="button" aria-pressed={active} data-testid={`jugglegame-card-${candidate.id}`}
                          className={`flex w-full flex-col gap-2 rounded-xl border p-2 text-left transition-colors ${active ? "border-primary bg-dls-active" : "border-dls-border hover:bg-dls-hover"}`}
                          disabled={busy}
                          onClick={() => startCreate(candidate)}>
                          {cover
                            ? <img src={cover} alt="" className="aspect-video w-full rounded-lg border border-dls-border object-cover" />
                            : <span className="aspect-video w-full rounded-lg border border-dls-border bg-dls-surface-muted" aria-hidden />}
                          <span className="min-w-0 px-1">
                            <span className="block truncate text-sm font-medium text-dls-text">{candidate.title}</span>
                            <span className="block truncate text-xs text-dls-secondary">{candidate.description}</span>
                            <span className="mt-1 flex flex-wrap gap-1 text-[11px] text-dls-secondary">
                              <span className="rounded-full border border-dls-border px-2 py-0.5">{t(candidate.kind === "kit" ? "jugglegame.kind_kit" : "jugglegame.kind_template")}</span>
                              <span className="rounded-full border border-dls-border px-2 py-0.5">{t(candidate.orientation === "landscape" ? "jugglegame.landscape" : "jugglegame.portrait")}</span>
                              {candidate.logic && <span className="rounded-full border border-dls-border px-2 py-0.5">{t("jugglegame.has_logic")}</span>}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </main>
          {(creating || (selected && panelVisible)) && (
            <aside id="jugglegame-panel" aria-label={t("jugglegame.panel")} data-testid="jugglegame-chat"
              className={compact
                ? "absolute inset-y-0 right-0 z-20 flex w-[min(380px,90%)] flex-col overflow-hidden border-l border-dls-border bg-background shadow-[var(--dls-shell-shadow)]"
                : "flex w-[380px] shrink-0 flex-col overflow-hidden border-l border-dls-border"}>
              {creating ? (
                <JuggleGameCreatePanel
                  templates={templates}
                  templateId={draft.templateId}
                  brief={draft.brief}
                  title={draft.title}
                  busy={busy}
                  onBrief={value => setDraft(current => ({ ...current, brief: value }))}
                  onTitle={value => setDraft(current => ({ ...current, title: value }))}
                  onSelectTemplate={(id: string) => setDraft(current => startDraft(templates, id))}
                  onStart={() => submitDraft()}
                  onRemix={() => submitDraft({ remix: true })}
                  onCancel={cancelCreate}
                />
              ) : selected && (
                <>
                  <div className="flex h-[54px] shrink-0 items-center gap-2 border-b border-dls-border px-4">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-dls-text">{t("jugglegame.panel")}</p>
                      <p className="truncate text-xs text-dls-secondary" data-testid="jugglegame-session-state">
                        {selected.sessionId ? t("jugglegame.session_bound") : t("jugglegame.session_unbound")}
                        {busy ? ` · ${t("jugglegame.working")}` : ""}
                      </p>
                    </div>
                    <button className={button} onClick={() => navigate(workspaceSessionRoute(props.workspaceId, selected.sessionId ?? ""))}
                      disabled={!selected.sessionId} data-testid="jugglegame-panel-open-session">
                      {t("jugglegame.open_session")}
                    </button>
                  </div>
                  <JuggleGameCheckPanel project={selected} checks={selected.checks} />
                  <div className="min-h-0 flex-1 overflow-hidden">
                    {workspaceRoot
                      ? <JuggleGameConversation workspaceId={props.workspaceId} workspaceRoot={workspaceRoot}
                          sessionId={selected.sessionId} project={selected} visible
                          onOpenSession={selected.sessionId ? () => navigate(workspaceSessionRoute(props.workspaceId, selected.sessionId)) : undefined}
                          onBindSession={sessionId => bindSession(selected, sessionId)} />
                      : <p role="status" className="p-4 text-sm text-muted-foreground">{t("jugglegame.chat_connecting")}</p>}
                  </div>
                </>
              )}
            </aside>
          )}
        </div>
      </AppInsetSurface>
    </div>
  );
}
