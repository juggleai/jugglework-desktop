/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties } from "react";
import { gameFolderName, gameSessions, historyKey, readGameHistory, type GameGroup, type GameHistory } from "./juggleGameGroups";
import { createSessionManagementStore } from "../domains/session/sidebar/session-management-store";
import { useJuggleWorkServer } from "../domains/connections/jugglework-server-provider";
import { createWorkspaceServerClientResolver } from "../infra/workspace-server-client";
import { createClient, unwrap } from "@/app/lib/opencode";
import { applyManualOrder } from "../domains/session/sidebar/utils";
import { getDisplaySessionTitle } from "@/app/lib/session-title";
import { createSidebarSectionsStore } from "../domains/session/sidebar/sidebar-sections-store";
import type { JuggleGameAction, JuggleGameIssue, JuggleGameProject, JuggleGameResult, JuggleGameTemplate } from "@jugglework/types/desktop-ipc";
import { ChevronLeft, ChevronRight, Download, FileCode2, Maximize, MessageSquare, Minimize, RotateCw, X, Sparkles, Play } from "lucide-react";
import { createFromTemplate, gameCatalog, gameGenre, gameGenreLabel, markCached, type CatalogCategory } from "./jugglegameCatalog";
import { useAppNavigationSidebarPreview } from "./app-navigation-sidebar-preview";
import { juggleGameOpen, juggleGameClose, juggleGameAction, juggleGameLayout } from "@/app/lib/desktop";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { denSessionUpdatedEvent } from "@/app/lib/den-session-events";
import { isDenCredentialAuthorityChange } from "@/app/lib/toon-factory-auth-lifecycle";
import { t } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { AppNavigationRail, APP_NAVIGATION_RAIL_WIDTH } from "./app-navigation-rail";
import { APP_INSET_SIDEBAR_OFFSET } from "./workspace-shell-layout";
import { SessionWorkspaceLabel } from "../domains/session/chat/session-heading";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CreateWorkspaceModal } from "../domains/workspace/create-workspace-modal";
import { AppInsetSurface } from "./app-inset-surface";
import { AppSecondarySidebarResizeHandle } from "./app-secondary-sidebar-resize-handle";
import { AppSecondarySidebarTopControls } from "./app-secondary-sidebar-top-controls";
import { useUiStateStore } from "./ui-state-store";
import { appInsetSidebarCssWidth, useWorkspaceShellLayout } from "./workspace-shell-layout";
import { hasCloudDocsOccluder } from "../domains/cloud-docs/cloud-docs-visibility";
import { useJuggleGameEnabled } from "./useJuggleGameEnabled";
import { useWorkspaceShellActions } from "./workspace-shell-actions";
import { readLastSessionFor } from "./session-memory";
import { JuggleGameConversation } from "./juggleGameConversation";
import { cancelDraft, draftAction, emptyDraft, startDraft, type JuggleGameDraft } from "./jugglegameDraft";
import { juggleGameIsCompact, juggleGameOccluded } from "./jugglegameLayout";
import { JUGGLEGAME_DEVICE_CHIPS, juggleGameDeviceById, juggleGameStageRect, type JuggleGameDeviceId } from "./jugglegameDevice";
import { JuggleGameFilePanel } from "./jugglegameFilesPanel";
import { JuggleGameCheckPanel, JuggleGameCreatePanel } from "./jugglegamePanel";
import { JuggleGameSidebar } from "./jugglegameSidebar";
import { JuggleGameIntro } from "./juggleGameIntro";
import { readCatalogCount, remoteCovers, requestCatalog, saveCatalogCount } from "./jugglegameRemote";
import { TemplateCover } from "./jugglegameTemplateCover";
import { juggleGameBytes, juggleGamePlaytestBadge } from "./juggleGameHandoff";

const button = "inline-flex items-center justify-center gap-2 rounded-lg border border-dls-border px-3 py-2 text-sm hover:bg-dls-active disabled:opacity-50";
function GameGenreStrip({ counts, category, onSelect }: {
  counts: ReturnType<typeof gameCatalog>["counts"];
  category: CatalogCategory;
  onSelect: (category: CatalogCategory) => void;
}) {
  const locale = useLocale();
  const strip = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  function measure() {
    const el = strip.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 1;
    setEdges(current => current.left === left && current.right === right ? current : { left, right });
  }
  useEffect(() => {
    if (!strip.current || !track.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(strip.current);
    observer.observe(track.current);
    measure();
    return () => observer.disconnect();
  }, []);
  function move(direction: -1 | 1) {
    const el = strip.current;
    if (!el) return;
    el.scrollBy({ left: direction * Math.max(64, el.clientWidth - 56), behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }
  const edgeButton = "absolute inset-y-0 flex w-10 items-center justify-center text-foreground focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-primary";
  return (
    <div className="relative min-w-0">
      <div ref={strip} onScroll={measure} className="overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label={t("jugglegame.genre.label")}>
        <div ref={track} className="flex w-max gap-2 py-1">
          {counts.map(({ key, count }) => (
            <button key={key} type="button" aria-pressed={category === key} onClick={() => onSelect(key)}
              className="flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-dls-border px-4 font-semibold hover:bg-dls-hover aria-pressed:bg-foreground aria-pressed:text-background">
              {gameGenreLabel(key, locale)}<span className="text-xs font-normal tabular-nums opacity-70">{count}</span>
            </button>
          ))}
        </div>
      </div>
      <button type="button" aria-label={t("jugglegame.genre.previous")} disabled={!edges.left} onClick={() => move(-1)}
        className={`${edgeButton} left-0 justify-start bg-gradient-to-r from-background from-50% to-transparent pl-1 disabled:invisible`}><ChevronLeft size={17} aria-hidden /></button>
      <button type="button" aria-label={t("jugglegame.genre.next")} disabled={!edges.right} onClick={() => move(1)}
        className={`${edgeButton} right-0 justify-end bg-gradient-to-l from-background from-50% to-transparent pr-1 disabled:invisible`}><ChevronRight size={17} aria-hidden /></button>
    </div>
  );
}

const lastProjectKey = (workspaceId: string) => `jugglegame:last:${workspaceId}`;
function readLastProject(workspaceId: string) {
  try { return sessionStorage.getItem(lastProjectKey(workspaceId)) ?? ""; } catch { return ""; }
}
function rememberLastProject(workspaceId: string, id: string) {
  try { sessionStorage.setItem(lastProjectKey(workspaceId), id); } catch { /* storage can be unavailable */ }
}

export function JuggleGamePage(props: ComponentProps<typeof AppNavigationRail>) {
  const enabled = useJuggleGameEnabled();
  const shell = useWorkspaceShellActions();
  const [games, setGames] = useState<{id:string;project:string;title:string}[]>([]);
  const [gameId, setGameId] = useState("");
  const sectionStore = useMemo(() => createSidebarSectionsStore(`jugglegame:sections:v1:${gameId || props.workspaceId}`), [gameId, props.workspaceId]);
  const [history, setHistory] = useState<GameHistory>({});
  const server = useJuggleWorkServer();
  const management = useMemo(() => createSessionManagementStore(`jugglegame:management:v1:${gameId || props.workspaceId}`,
    Object.entries(readGameHistory(gameId)).filter(([, h]) => h.group === "pinned").map(([id]) => id)), [gameId, props.workspaceId]);
  const pendingGroup = useRef<{ id: string; group: string } | undefined>(undefined);
  const [listPrefs, setListPrefs] = useState<{ names: Record<string, string>; removed: string[]; deleted: string[]; order: string[] }>({ names: {}, removed: [], deleted: [], order: [] });
  useEffect(() => {
    if (!gameId) return;
    const empty = { names: {}, removed: [], deleted: [], order: [] };
    try { setListPrefs(JSON.parse(localStorage.getItem(`jugglegame:list:${gameId}`) || "null") ?? empty); } catch { setListPrefs(empty); }
  }, [gameId]);
  const updateList = useCallback((patch: Partial<typeof listPrefs>) => {
    const next = { ...listPrefs, ...patch };
    localStorage.setItem(`jugglegame:list:${gameId}`, JSON.stringify(next));
    setListPrefs(next);
  }, [gameId, listPrefs]);
  const [wideChat, setWideChat] = useState(false);
  const sidebarOpen = useUiStateStore(state => state.sidebarOpen);
  const toggleSidebar = useUiStateStore(state => state.toggleSidebar);
  const { leftSidebarResizing, leftSidebarWidth, startLeftSidebarResize } = useWorkspaceShellLayout({ expandedRightWidth: 520 });
  const pageStyle = { "--jugglework-left-sidebar-width": appInsetSidebarCssWidth(leftSidebarWidth) } as CSSProperties;
  const [allProjects, setProjects] = useState<JuggleGameProject[]>([]);
  const projects = useMemo(() => applyManualOrder(allProjects.filter(p => !listPrefs.removed.includes(p.id)).map(p => {
    const sessionIds = gameSessions(p).map(s => s.sessionId).filter(id => !listPrefs.deleted.includes(id));
    return { ...p, displayName: listPrefs.names[p.id], sessionIds, sessionId: sessionIds.at(-1) };
  }), listPrefs.order, p => p.id), [allProjects, listPrefs]);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [selected, setSelected] = useState<JuggleGameProject>();
  const [remote, setRemote] = useState<{ lease: string; templates: JuggleGameTemplate[] }>();
  const [templateCount, setTemplateCount] = useState(readCatalogCount);
  const [catalogFailedLease, setCatalogFailedLease] = useState("");
  const templates = useMemo(() => remote?.templates ?? [], [remote]);
  const rememberPack = useCallback((lease: string, id: string | undefined, version: string) => {
    setRemote(current => current?.lease === lease ? { lease, templates: markCached(current.templates, id, version) } : current);
  }, []);
  const [downloading, setDownloading] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CatalogCategory>("all");
  const locale = useLocale();
  const [sort, setSort] = useState("default");
  const catalog = useMemo(() => gameCatalog(templates, query, category, sort), [templates, query, category, sort]);
  const [draft, setDraft] = useState<JuggleGameDraft>(emptyDraft);
  const [speed, setSpeed] = useState(1);
  const creating = draft.open;
  const [busy, setBusy] = useState(true);
  const [trial, setTrial] = useState<JuggleGameTemplate>();
  const [remix, setRemix] = useState<JuggleGameTemplate>();
  const [trialMaximized, setTrialMaximized] = useState(false);
  const [editor, setEditor] = useState<{ id: string; root: string }>();
  const [conversationKey, setConversationKey] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [statusTarget, setStatusTarget] = useState<HTMLSpanElement | null>(null);
  const editing = !!editor && !!selected && !creating;
  const preview = editing && previewOpen ? selected : trial;
  const viewerOnly = !!preview && trialMaximized;
  const [trialReady, setTrialReady] = useState(false);
  const [trialError, setTrialError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [exported, setExported] = useState<JuggleGameResult | null>(null);
  const [issues, setIssues] = useState<JuggleGameIssue[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [workspaceRoot, setWorkspaceRoot] = useState("");
  const { publishGameSidebar, closePreview } = useAppNavigationSidebarPreview();
  const [panelOpen, setPanelOpen] = useState(false);
  const [compact, setCompact] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  // "fit" means no device frame: the whole stage is the game's viewport, as before.
  const [device, setDevice] = useState<"fit" | JuggleGameDeviceId>("fit");
  const [stage, setStage] = useState({ width: 0, height: 0, scale: 0 });
  const lease = useRef("");
  const observeCover = useMemo(() => remoteCovers(remote?.lease ?? "", juggleGameAction), [remote?.lease]);
  const viewport = useRef<HTMLDivElement>(null);
  const stageArea = useRef<HTMLDivElement>(null);
  const filesTrigger = useRef<HTMLButtonElement>(null);
  const columns = useRef<HTMLDivElement>(null);
  const panelTrigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setEditor(undefined); setPreviewOpen(false);
    setRemote(undefined); setCategory("all"); setDownloading(false);
    setGameId(""); setWorkspaceRoot(""); setTrial(undefined); setTrialReady(false); setTrialMaximized(false);
    setRemix(undefined);
    if (!enabled) { setError(""); setSelected(undefined); setProjects([]); setBusy(false); return; }
    const id = crypto.randomUUID();
    lease.current = id;
    setProjects([]); setSelected(undefined); setDraft(cancelDraft()); setError(""); setNotice(""); setBusy(true);
    void juggleGameOpen(props.workspaceId, id).then(async ({ projects: items, workspaceRoot: root, gameWorkspaceId }) => {
      if (lease.current !== id) return;
      if (!gameWorkspaceId || !root) {
        void juggleGameClose(id).catch(() => {});
        throw new Error(t("jugglegame.workspace_not_ready"));
      }
      setGameId(gameWorkspaceId);
      setHistory(readGameHistory(gameWorkspaceId));
      setProjects(items);
      void shell.refreshGames?.().then(() => {
        if (lease.current === id) setGames(shell.gameWorkspaces?.() ?? []);
      });
      if (root) setWorkspaceRoot(root);
    }).catch(e => { if (lease.current === id) setError(String(e.message ?? e)); })
      .finally(() => { if (lease.current === id) setBusy(false); });
    const revoke = (event: WindowEventMap[typeof denSessionUpdatedEvent]) => {
      if (isDenCredentialAuthorityChange(event.detail)) {
        setRemote(undefined); setCategory("all"); setDownloading(false); setDraft(cancelDraft());
        setRemix(undefined);
        lease.current = ""; setGameId(""); setWorkspaceRoot(""); setTrial(undefined); setTrialReady(false); setTrialMaximized(false); setSelected(undefined); setProjects([]); setBusy(false); setError(t("jugglegame.account_changed"));
        void juggleGameClose(id).catch(() => {});
      }
    };
    window.addEventListener(denSessionUpdatedEvent, revoke);
    return () => {
      window.removeEventListener(denSessionUpdatedEvent, revoke);
      lease.current = ""; void juggleGameClose(id).catch(() => {});
    };
  }, [props.workspaceId, attempt, enabled, shell]);

  useEffect(() => {
    const id = lease.current;
    if (!gameId || !id || catalogFailedLease === id) return;
    return requestCatalog(id, juggleGameAction, templates => {
      if (lease.current !== id) return;
      setRemote({ lease: id, templates });
      setTemplateCount(templates.length);
      saveCatalogCount(templates.length);
    }, () => { if (lease.current === id) setCatalogFailedLease(id); });
  }, [gameId, catalogFailedLease, props.workspaceId, attempt]);

  useEffect(() => {
    if (selected?.id && gameId) rememberLastProject(gameId, selected.id);
  }, [selected?.id, gameId]);

  const moveSession = useCallback((sessionId: string, group?: GameGroup) => {
    if (!gameId) return;
    setHistory(current => ({ ...current, [sessionId]: { ...current[sessionId], group: group ?? current[sessionId]?.group ?? "recent", time: current[sessionId]?.time ?? Date.now() } }));
  }, [gameId]);
  useEffect(() => {
    if (!gameId) return;
    try { localStorage.setItem(historyKey(gameId), JSON.stringify(history)); } catch { /* memory only */ }
  }, [gameId, history]);
  const sessionUpdated = useCallback((id: string, time: number, title?: string) => {
    setHistory(current => current[id]?.time === time && current[id]?.title === title ? current : {
      ...current, [id]: { group: current[id]?.group ?? "recent", time, title },
    });
  }, []);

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
    if (!frame || !id || (!selected && !trialReady)) return;
    const update = () => {
      const rect = frame.getBoundingClientRect();
      const overlays = Array.from(document.querySelectorAll("[data-app-rail-tooltip], [data-jugglework-toast]"))
        .map(el => el.getBoundingClientRect().toJSON());
      const covered = hasCloudDocsOccluder(rect) || juggleGameOccluded(rect.toJSON(), overlays, compact && !editing && (panelOpen || filesOpen));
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
  }, [selected, creating, compact, panelOpen, device, filesOpen, trialReady, viewerOnly, previewOpen]);

  useEffect(() => {
    if (remix || !compact || (!panelOpen && !filesOpen)) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // An unstarted draft is cancellable from the keyboard too: closing the panel is cancelling.
      if (creating && panelOpen) cancelCreate();
      else if (filesOpen) closeFiles();
      else if (panelOpen) closePanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [compact, panelOpen, filesOpen, creating, remix]);

  async function bindSession(target: JuggleGameProject, sessionId: string) {
    const bound = await run({ kind: "bind", id: target.id, revision: target.revision, sessionId });
    if (!bound) throw new Error(t("jugglegame.chat_bind_failed"));
    if (pendingGroup.current?.id === target.id) {
      management.getState().assignGroup(target.id, sessionId, pendingGroup.current.group);
      pendingGroup.current = undefined;
    }
  }

  const run = useCallback(async (action: JuggleGameAction, session?: string | null) => {
    const id = lease.current;
    if (busy || !id || !gameId) return;
    setBusy(true); setError(""); setNotice(""); setExported(null);
    setDownloading(action.kind === "create-workspace" && !!action.version && !templates.some(item => item.id === action.draft.templateId && item.version === action.version && item.cached));
    try {
      const result = await juggleGameAction(id, action);
      if (lease.current !== id) return;
      if (result.canceled && action.kind === "create-workspace") return;
      if (action.kind === "create-workspace" && action.version && result.project) rememberPack(id, action.draft.templateId, action.version);
      if (result.project && result.gameWorkspaceId && result.workspaceRoot &&
          (action.kind === "create-workspace" || action.kind === "open") && shell.navigateToGameSession) {
        const target = result.gameWorkspaceId;
        const project = result.project;
        const directory = result.workspaceRoot;
        if (result.projects) setProjects(result.projects);
        setDraft(cancelDraft());
        await shell.refreshGames?.();
        if (lease.current !== id) return;
        const registered = shell.gameWorkspaces?.() ?? [];
        setGames(registered);
        if (!registered.some(g => g.id === target && g.project === project.id)) throw new Error(t("jugglegame.workspace_not_ready"));
        const { juggleworkServerBaseUrl: baseUrl, juggleworkServerAuth: auth } = server.getSnapshot();
        const endpoint = createWorkspaceServerClientResolver({ baseUrl, token: auth.token, hostToken: auth.hostToken })({ id: target, workspaceType: "local" });
        if (!endpoint?.opencodeBaseUrl) throw new Error(t("jugglegame.workspace_not_ready"));
        const sdk = createClient(endpoint.opencodeBaseUrl, directory, { mode: "jugglework", token: endpoint.token });
        let sessionId = session === undefined ? readLastSessionFor(target) || project.sessionId : session;
        if (sessionId) {
          const existing = unwrap(await sdk.session.get({ sessionID: sessionId, directory }));
          if (existing.id !== sessionId || existing.directory.replaceAll("\\", "/") !== directory.replaceAll("\\", "/")) throw new Error(t("jugglegame.chat_missing"));
        } else {
          sessionId = unwrap(await sdk.session.create({ directory })).id;
          if (lease.current !== id) return;
          await juggleGameAction(id, {kind:"bind", id:project.id, revision:project.revision, sessionId});
        }
        if (lease.current !== id) return;
        rememberLastProject(gameId, project.id);
        shell.navigateToGameSession(target, sessionId);
        return project;
      }
      if (result.project && result.gameWorkspaceId) {
        const independent = result.gameWorkspaceId !== gameId && !!result.workspaceRoot;
        setEditor(independent ? { id: result.gameWorkspaceId, root: result.workspaceRoot! } : undefined);
        if (independent) setPanelOpen(false);
        if (action.kind === "create-workspace" || selected?.id !== result.project.id) setPreviewOpen(false);
      }
      if (result.projects) setProjects(result.projects);
      if (result.issues) setIssues(result.issues);
      if (result.project) {
        if (session !== undefined) {
          setConversationKey(value => value + 1);
          setPreviewOpen(false);
          setTrialMaximized(false);
        }
        setTrial(undefined); setTrialReady(false);
        if (selected?.id !== result.project.id) setTrialMaximized(false);
        const project = result.project;
        setSelected(previous => {
          if (session !== undefined) return { ...project, sessionId: session ?? undefined };
          if (action.kind === "open" && previous?.id === project.id) return { ...project, sessionId: previous.sessionId };
          return project;
        });
        setSpeed(result.project.speed); setDraft(cancelDraft());
      }
      if (action.kind === "export") {
        if (result.exported) setExported(result);
        else if (result.canceled) setNotice(t("jugglegame.export_cancelled"));
      }
      return result.project;
    } catch (e) {
      if (lease.current === id) setError(e instanceof Error ? e.message : String(e));
    } finally { if (lease.current === id) { setBusy(false); setDownloading(false); } }
  }, [busy, gameId, selected?.id, shell, server, templates, rememberPack]);

  const stopTrial = useCallback(() => {
    if (!trial) return;
    const id = lease.current;
    setTrial(undefined); setTrialReady(false); setTrialMaximized(false); setTrialError("");
    if (id) {
      void juggleGameLayout(id, null).catch(() => {});
      void juggleGameAction(id, { kind: "stop-template" }).catch(() => {});
    }
  }, [trial]);

  async function playTemplate(template: JuggleGameTemplate) {
    const id = lease.current;
    if (!id || !gameId || busy) return;
    setBusy(true); setTrial(template); setTrialReady(false); setTrialError("");
    try {
      await juggleGameAction(id, { kind: "try-template", templateId: template.id, version: template.version });
      if (lease.current === id) {
        if (template.version && !template.cached) {
          rememberPack(id, template.id, template.version);
          setTrial(current => current === template ? { ...template, cached: true } : current);
        }
        setTrialReady(true);
      }
    } catch {
      if (lease.current === id) setTrialError(t("jugglegame.trial_failed"));
    } finally {
      if (lease.current === id) setBusy(false);
    }
  }
  function closePanel() {
    setWideChat(false);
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
  const startCreate = useCallback((template?: JuggleGameTemplate) => {
    stopTrial();
    setWideChat(false);
    setDraft(current => startDraft(templates, template?.id ?? (current.templateId || undefined)));
    setNotice("");
    setFilesOpen(false);
    setPanelOpen(true);
  }, [templates, stopTrial]);

  function cancelCreate() {
    setDraft(cancelDraft());
    setNotice("");
    closePanel();
  }

  /** One submit path for the form, the copy button and the keyboard: the draft decides the action. */
  function submitDraft(options?: { remix?: boolean }) {
    const action = draftAction(options?.remix ? { ...draft, brief: "" } : draft);
    if (action?.kind === "create" || action?.kind === "remix") {
      void run(createFromTemplate(templates, action));
    }
  }

  const playtestBadge = juggleGamePlaytestBadge(selected?.checks?.playtest);
  const sidebarProps = useMemo(() => ({
    projects: projects.filter(p => !p.workspacePath), games, history, sectionStore, management, selectedId: creating ? undefined : selected?.id, selectedSession: creating ? undefined : selected?.sessionId, connected: !!gameId,
    onNavigateToGame: (target: string) => {
      const known = projects.find(p => p.gameWorkspaceId === target);
      const last = readLastSessionFor(target) || known?.sessionId;
      if (last) shell.navigateToGameSession?.(target, last);
      else if (known) void run({kind:"open",id:known.id});
      else shell.selectGameWorkspace?.(target);
    },
    onReorder: (order: string[]) => updateList({ order }),
    onEditProject: async (id: string, title: string | null) => {
      if (title !== null) updateList({ names: { ...listPrefs.names, [id]: title } });
      else {
        updateList({ removed: [...listPrefs.removed, id] });
        management.getState().forgetWorkspace(id);
        if (selected?.id === id) { setSelected(undefined); setEditor(undefined); setPreviewOpen(false); }
      }
    },
    onEditSession: async (sessionID: string, title: string | null) => {
      const p = projects.find(project => project.sessionIds.includes(sessionID));
      if (!p) throw new Error(t("jugglegame.chat_missing"));
      const directory = p.workspacePath ?? workspaceRoot;
      const id = p.workspacePath ? p.gameWorkspaceId : gameId;
      if (!directory || !id) throw new Error(t("jugglegame.workspace_not_ready"));
      const { juggleworkServerBaseUrl: baseUrl, juggleworkServerAuth: auth } = server.getSnapshot();
      const endpoint = createWorkspaceServerClientResolver({ baseUrl, token: auth.token, hostToken: auth.hostToken })({ id, workspaceType: "local" });
      if (!endpoint?.opencodeBaseUrl) throw new Error(t("jugglegame.workspace_not_ready"));
      const sdk = createClient(endpoint.opencodeBaseUrl, directory, { mode: "jugglework", token: endpoint.token });
      const session = unwrap(await sdk.session.get({ sessionID, directory }));
      if (session.id !== sessionID || session.directory.replaceAll("\\", "/") !== directory.replaceAll("\\", "/")) throw new Error(t("jugglegame.chat_missing"));
      if (title === null) {
        unwrap(await sdk.session.delete({ sessionID, directory }));
        updateList({ deleted: [...listPrefs.deleted, sessionID] });
        if (selected?.sessionId === sessionID) { setSelected(undefined); setEditor(undefined); setPreviewOpen(false); }
      } else {
        const result = unwrap(await sdk.session.update({ sessionID, directory, title }));
        sessionUpdated(sessionID, result.time.updated, title);
      }
    },
    onMove: moveSession,
    onOpen: async (id: string, chat: boolean, session?: string | null, group?: string) => {
      pendingGroup.current = group ? { id, group } : undefined;
      setWideChat(false);
      setFilesOpen(false);
      setPanelOpen(false);
      const opened = await run({ kind: "open", id }, session);
      if (chat && opened?.id === id && !opened.workspacePath) setPanelOpen(true);
    },
    catalogActive: catalogOpen && !selected && !creating,
    templateCount,
    busy,
    onOpenCatalog: () => {
      setSelected(undefined);
      setDraft(cancelDraft());
      setPanelOpen(false);
      setCatalogOpen(true);
      setEditor(undefined); setPreviewOpen(false); setTrialMaximized(false);
      setWideChat(false);
      setFilesOpen(false);
      setNotice("");
      setExported(null);
    },
    onNew: () => startCreate(),
  }), [projects, games, shell, history, gameId, sectionStore, management, listPrefs, updateList, server, workspaceRoot, sessionUpdated, moveSession, run, catalogOpen, selected, templateCount, busy, creating, startCreate]);
  useEffect(() => {
    if (sidebarOpen) return;
    publishGameSidebar({ ...sidebarProps, onNavigate: closePreview });
    return () => publishGameSidebar(null);
  }, [sidebarOpen, sidebarProps, publishGameSidebar, closePreview]);

  return (
    <div className="relative flex h-full min-h-0 w-full overflow-hidden bg-dls-sidebar mac:titlebar-drag" style={pageStyle} data-testid="jugglegame-surface">
      <AppNavigationRail {...props} />
      {remix && (
        <CreateWorkspaceModal open initialScreen="local" submitting={busy} localError={error}
          onClose={() => { if (!busy) { setRemix(undefined); setError(""); } }}
          onPickFolder={async () => {
            const id = lease.current;
            if (!id || busy) return null;
            setError("");
            try {
              const result = await juggleGameAction(id, { kind: "pick-workspace-folder", templateId: remix.id });
              return lease.current === id ? result.workspaceRoot ?? null : null;
            } catch (reason) {
              if (lease.current === id) setError(reason instanceof Error ? reason.message : String(reason));
              return null;
            }
          }}
          onConfirm={async (_, folder) => {
            if (!folder || busy || !gameId) return;
            const project = await run({
              ...createFromTemplate(templates, { kind: "remix", title: remix.title, templateId: remix.id }),
              selectedFolder: folder,
            });
            if (project) setRemix(undefined);
          }}
        />
      )}
      <AppSecondarySidebarTopControls sidebarOpen={sidebarOpen} onToggleSidebar={toggleSidebar} />
      {editing && selected && editor && (
        <div data-session-shell-topbar className="absolute top-0 right-4 z-40 flex h-11 min-w-0 items-center justify-between gap-3 windows:right-[138px]"
          style={{ left: sidebarOpen ? `calc(${APP_NAVIGATION_RAIL_WIDTH + APP_INSET_SIDEBAR_OFFSET + 16}px + var(--jugglework-left-sidebar-width))` : "calc(var(--workspace-brand-end, 76px) + 48px)" }}>
          <div className="flex min-w-0 items-center gap-3" data-session-topbar-title>
            <span ref={setStatusTarget} className="contents" />
            <h1 className="truncate text-[15px] font-semibold text-dls-text">{getDisplaySessionTitle(history[selected.sessionId ?? ""]?.title)}</h1>
            <SessionWorkspaceLabel name={listPrefs.names[selected.id] ?? gameFolderName(selected)} root={editor.root} />
          </div>
          <Tooltip>
            <TooltipTrigger render={<button type="button" disabled={busy} aria-label={t("jugglegame.game_preview")} aria-pressed={previewOpen}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-xl text-dls-secondary hover:bg-dls-hover hover:text-dls-text aria-pressed:bg-dls-active disabled:opacity-50 mac:titlebar-no-drag"
              style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
              onClick={() => { setTrialMaximized(false); setPreviewOpen(!previewOpen); if (!previewOpen) void run({ kind: "open", id: selected.id }); }}>
              <Play size={17} aria-hidden />
            </button>} />
            <TooltipContent side="bottom">{t("jugglegame.game_preview")}</TooltipContent>
          </Tooltip>
        </div>
      )}
      <AppInsetSurface className="flex-col" testId="jugglegame-inset">
        <div ref={columns} className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden" data-testid="jugglegame-columns">
          <div className={`h-full shrink-0 overflow-hidden transition-[width] duration-200 ease-linear ${sidebarOpen ? "w-[var(--jugglework-left-sidebar-width)]" : "w-0"}`} data-app-secondary-sidebar-frame>
            {sidebarOpen ? <JuggleGameSidebar {...sidebarProps} /> : null}
          </div>
          {sidebarOpen ? <AppSecondarySidebarResizeHandle resizing={leftSidebarResizing} onPointerDown={startLeftSidebarResize} /> : null}
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {!viewerOnly && error && <div role="alert" className="flex items-center justify-between gap-3 px-5 py-2 text-sm text-destructive">
          {error}<button className={button} onClick={() => setAttempt(n => n + 1)}>{t("jugglegame.retry")}</button>
        </div>}
        {!viewerOnly && notice && <div role="status" className="px-5 py-2 text-sm">{notice}</div>}
        {downloading && <div role="status" className="px-5 py-2 text-sm">{t("jugglegame.downloading")}</div>}
        {!viewerOnly && exported?.exported && (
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
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {compact && panelOpen && !editing && (creating || selected) && (
            <button type="button" aria-label={t("jugglegame.close")} className="absolute inset-0 z-10 cursor-default bg-transparent"
              onClick={creating ? cancelCreate : closePanel} />
          )}
           <main className={`relative min-h-0 min-w-0 flex-1 flex-col ${viewerOnly ? "hidden" : "flex"}`} data-testid="jugglegame-main">
            {!enabled ? (
              // Nothing here works without the local service, so no shelf and no canvas: just why.
              <p role="status" className="p-6 text-sm text-muted-foreground" data-testid="jugglegame-blocked">
                {t(isDesktopRuntime() ? "jugglegame.disabled" : "jugglegame.desktop")}
              </p>
            ) : editing && selected && editor ? (
              <>
                <div className="min-h-0 flex-1 overflow-hidden">
                  <JuggleGameConversation key={`${editor.id}:${selected.id}:${conversationKey}`} autoStart statusTarget={statusTarget} workspaceId={editor.id} workspaceRoot={editor.root}
                    sessionId={selected.sessionId} project={selected} visible={!viewerOnly}
                    onSessionUpdated={sessionUpdated} onBindSession={sessionId => bindSession(selected, sessionId)} />
                </div>
              </>
            ) : selected && !creating ? (
              <>
                <div className="flex flex-wrap items-center gap-3 border-b border-dls-border px-5 py-2">
                  {selected.externalEdit && <span className="rounded-full border border-amber-7 px-2 py-0.5 text-xs text-amber-11" data-testid="jugglegame-external-edit">{t("jugglegame.external_edit")}</span>}
                  <button ref={panelTrigger} className={button} aria-pressed={panelOpen} aria-controls="jugglegame-panel"
                    aria-label={t("jugglegame.panel")} title={t("jugglegame.panel")} onClick={() => setPanelOpen(open => !open)}>
                    <MessageSquare size={16} />
                  </button>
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
            ) : !catalogOpen && !creating ? (
              <JuggleGameIntro busy={busy || !gameId} projects={projects} lastId={readLastProject(gameId)}
                onNew={sidebarProps.onNew} onOpen={id => void run({ kind: "open", id })} />
            ) : busy && !projects.length && !templates.length ? (
              <p role="status" className="p-6 text-muted-foreground">{t("jugglegame.loading")}</p>
            ) : (
              <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-5 pb-6 mac:titlebar-no-drag" data-testid="jugglegame-library-canvas">
                <div className={`sticky top-0 z-10 flex gap-3 bg-background py-5 text-sm ${trial ? "flex-col" : "flex-wrap items-center"}`}>
                  <div className={trial ? "min-w-0" : "min-w-0 flex-[1_0_min(100%,22rem)]"}>
                    <GameGenreStrip counts={catalog.counts} category={category} onSelect={setCategory} />
                  </div>
                  <div className={`grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,35%)] gap-3 ${trial ? "w-full" : "ml-auto w-80 max-w-full"}`}>
                    <input type="search" className="h-10 min-w-0 rounded-lg border border-dls-border bg-background px-3 outline-none focus:border-primary" aria-label={t("jugglegame.search")} placeholder={t("jugglegame.search")} value={query} onChange={event => setQuery(event.target.value)} />
                    <select className="h-10 min-w-0 rounded-lg border border-dls-border bg-background px-2" aria-label={t("tasks.sort")} value={sort} onChange={event => setSort(event.target.value)}>
                      <option value="default">{t("jugglegame.default_sort")}</option>
                      <option value="title">{t("jugglegame.title_sort")}</option>
                    </select>
                  </div>
                </div>
                {!remote && <div role="status" className="mb-3 text-sm text-dls-secondary">
                  {catalogFailedLease && catalogFailedLease === lease.current ? <>
                    {t("jugglegame.catalog_unavailable")}
                    <button type="button" className="ms-2 underline" onClick={() => setCatalogFailedLease("")}>{t("jugglegame.catalog_retry")}</button>
                  </> : t("jugglegame.catalog_loading")}
                </div>}
                {!catalog.items.length && (remote || catalogFailedLease === lease.current && !!catalogFailedLease) && <p role="status" className="py-12 text-center text-sm text-dls-secondary">{t("jugglegame.no_results")}</p>}
                <ul className="gap-4 [column-width:17rem] [column-count:4]" aria-label={t("jugglegame.templates")} data-testid="jugglegame-template-cards">
                  {catalog.items.map(candidate => {
                    const active = creating && candidate.id === draft.templateId;
                    return (
                      <li key={candidate.id} className="group/card relative mb-4 break-inside-avoid">
                        <button type="button" aria-pressed={creating ? active : trial?.id === candidate.id} data-testid={`jugglegame-card-${candidate.id}`}
                          aria-label={creating ? candidate.title : `${t("jugglegame.try_template")}：${candidate.title}`}
                          title={candidate.description}
                          className={`group relative block w-full overflow-hidden rounded-2xl bg-dls-surface-muted text-left ${candidate.orientation === "portrait" ? "aspect-[3/4]" : "aspect-video"} ${active || trial?.id === candidate.id ? "ring-2 ring-inset ring-primary" : ""}`}
                          disabled={busy || !gameId}
                          onClick={() => creating ? startCreate(candidate) : void playTemplate(candidate)}>
                          <TemplateCover template={candidate} observe={observeCover} />
                          {!candidate.cached && candidate.version && candidate.bytes && <span className="absolute left-3 top-3 flex items-center gap-1 rounded-full bg-background px-2 py-1 text-xs">
                            {trial?.id === candidate.id && !trialReady && !trialError ? <RotateCw className="animate-spin" size={12} /> : <Download size={12} />}
                            {juggleGameBytes(candidate.bytes)}
                          </span>}
                          <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-transparent pl-4 pr-24 pb-4 pt-12 text-white">
                            <span className="block truncate text-base font-semibold">{candidate.title}</span>
                            <span className="mt-1 block truncate text-xs opacity-80">{gameGenreLabel(gameGenre(candidate), locale)} · {t(candidate.orientation === "landscape" ? "jugglegame.landscape" : "jugglegame.portrait", locale)}</span>
                          </span>
                          {!creating && <span className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-full bg-background px-3 py-2 text-xs font-semibold text-foreground opacity-0 shadow-sm transition-opacity group-hover/card:opacity-100 group-focus-within/card:opacity-100 group-aria-pressed:opacity-100 pointer-coarse:opacity-100">
                            <Play size={13} fill="currentColor" aria-hidden />{t(trial?.id === candidate.id && trialReady ? "jugglegame.try_playing" : "jugglegame.try_template")}
                          </span>}
                        </button>
                        {!creating && <button type="button" data-testid={`jugglegame-remix-${candidate.id}`}
                          aria-label={`${t("jugglegame.remix_template")}：${candidate.title}`} disabled={busy || !gameId}
                          onClick={() => { setError(""); setRemix(candidate); }}
                          className="absolute right-3 top-3 flex items-center gap-1 rounded-full bg-background px-3 py-2 text-xs font-medium shadow-sm transition-opacity opacity-0 group-hover/card:opacity-100 group-focus-within/card:opacity-100 pointer-coarse:opacity-100">
                          <Sparkles size={14} aria-hidden />{t("jugglegame.remix_template")}
                        </button>}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </main>
          {preview && !creating && (
             <aside aria-label={t("jugglegame.try_template")} data-testid="jugglegame-trial" className={`relative flex min-w-0 flex-col overflow-hidden bg-background ${viewerOnly ? "flex-1" : "w-[64%] shrink-0 border-l border-dls-border"}`}>
            <div className="flex h-12 shrink-0 items-center gap-2 border-b border-dls-border px-2 sm:px-4">
                <span className="min-w-0 flex-1 truncate text-sm font-medium" title={preview.title}>{preview.title}</span>
                <button type="button" className={button} disabled={busy} aria-label={t("jugglegame.refresh")} title={t("jugglegame.refresh")} onClick={() => trial ? void playTemplate(trial) : void run({ kind: "open", id: preview.id })}><RotateCw size={15} /></button>
                <button type="button" className={button} aria-pressed={viewerOnly} data-testid="jugglegame-trial-maximize"
                  aria-label={t(viewerOnly ? "jugglegame.trial_restore" : "jugglegame.trial_maximize")}
                  title={t(viewerOnly ? "jugglegame.trial_restore" : "jugglegame.trial_maximize")}
                  onClick={() => { closePreview(); setTrialMaximized(value => !value); }}>
                  {viewerOnly ? <Minimize size={15} aria-hidden /> : <Maximize size={15} aria-hidden />}
                </button>
                <button type="button" className={button} disabled={busy} aria-label={t("jugglegame.close")} title={t("jugglegame.close")} onClick={() => { setPreviewOpen(false); setTrialMaximized(false); stopTrial(); }}><X size={16} /></button>
              </div>
              <div className="relative min-h-0 flex-1 overflow-hidden bg-dls-surface-muted">
                <div className="absolute inset-3 flex items-center justify-center [container-type:size]">
                {editing || trialReady ? (
                  <div ref={viewport} className="aspect-[var(--trial-aspect)] max-h-full rounded-xl bg-background"
                    style={{ "--trial-aspect": (trial ?? templates.find(item => item.id === selected?.remixOf))?.orientation === "portrait" ? 9 / 16 : 16 / 9, width: "min(100cqw, calc(100cqh * var(--trial-aspect)))" } as CSSProperties} />
                ) : <p role={trialError ? "alert" : "status"} className="px-3 text-center text-sm text-foreground">{trialError || t(trial?.version && !trial.cached ? "jugglegame.downloading" : "jugglegame.trial_loading")}</p>}
                </div>
              </div>
            </aside>
          )}
          {(creating || (!editing && selected && panelOpen)) && (
            <aside id="jugglegame-panel" aria-label={t("jugglegame.panel")} data-testid="jugglegame-chat"
              className={compact
                ? "absolute inset-y-0 right-0 z-20 flex w-[min(380px,90%)] flex-col overflow-hidden border-l border-dls-border bg-background shadow-[var(--dls-shell-shadow)] aria-[expanded=true]:w-full"
                : `flex ${wideChat ? "w-[75%]" : "w-[380px]"} shrink-0 flex-col overflow-hidden border-l border-dls-border`} aria-expanded={wideChat}>
              {creating ? (
                <JuggleGameCreatePanel
                  templates={templates}
                  observeCover={observeCover}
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
                    <button className={button} aria-pressed={wideChat} onClick={() => setWideChat(value => !value)}
                      disabled={!selected.sessionId} data-testid="jugglegame-panel-open-session">
                      {t("jugglegame.open_session")}
                    </button>
                    <button className={button} aria-label={t("jugglegame.close")} onClick={closePanel}><X size={15} /></button>
                  </div>
                  <JuggleGameCheckPanel project={selected} checks={selected.checks} />
                  <div className="min-h-0 flex-1 overflow-hidden">
                    {workspaceRoot
                      ? <JuggleGameConversation key={`${gameId}:${selected.id}`} workspaceId={gameId} workspaceRoot={workspaceRoot}
                          sessionId={selected.sessionId} project={selected} visible
                          onSessionUpdated={sessionUpdated}
                          onBindSession={sessionId => bindSession(selected, sessionId)} />
                      : <p role="status" className="p-4 text-sm text-muted-foreground">{t("jugglegame.chat_connecting")}</p>}
                  </div>
                </>
              )}
            </aside>
          )}
        </div>
          </div>
        </div>
      </AppInsetSurface>
    </div>
  );
}
