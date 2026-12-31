import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { HashRouter, useLocation, useNavigate } from "react-router-dom";
import { Folder, Plus, RefreshCw, SquarePen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sidebar, SidebarContent, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { t } from "@/i18n";
import type { MainWindowSessionIpc } from "../domains/session/sync/main-window-session-ipc";
import { MAIN_WINDOW_SESSION_WORKSPACE_ID as workspaceId, type ProductSessionListItem } from "../domains/session/sync/product-session-ipc";
import { BoundProductSessionRoute, useMainWindowSessionConnection } from "./session-route-runtime-boundary";
import { ProductSessionSurface } from "../domains/session/surface/product-session-surface";
import { ListPanelHeader } from "./list-panel-header";
import type { SessionModels } from "./signed-in-session-workspace";
import { AppSidebar } from "../domains/session/sidebar/app-sidebar";
import { SessionStarters } from "../domains/session/chat/session-starters";
import { useComposerStateStore } from "../domains/session/surface/composer-state-store";
import { SessionSearchDialog } from "./session-search-dialog";
import { useWorkspaceShellLayout } from "./workspace-shell-layout";
import { useUiStateStore } from "./ui-state-store";
import { parseWorkspaceAppPath, workspaceSettingsRoute, workspaceSessionRoute } from "./workspace-routes";

export function createProductWorkspaceShell(bridge: MainWindowSessionIpc | null) {
  return bridge ? <HashRouter><ProductWorkspaceShell bridge={bridge} /></HashRouter> : <Unavailable />;
}

function Unavailable() {
  return <main className="p-6" role="alert">The local session workspace is unavailable.</main>;
}

export function ProductWorkspaceShell({ bridge }: { bridge: MainWindowSessionIpc }) {
  const connection = useMainWindowSessionConnection(bridge);
  return connection ? <ProductSessionWorkspace connection={connection} /> : <Unavailable />;
}

type Connection = NonNullable<ReturnType<typeof useMainWindowSessionConnection>>;

export function ProductSessionWorkspace({ connection, target, models, startup }: {
  startup?: ReactNode;
  models?: SessionModels;
  connection: Connection;
  /** The signed-in shell owns navigation, including retained/hidden routes. */
  target?: { sessionId: string | null };
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const path = parseWorkspaceAppPath(location.pathname);
  const inWorkspace = path?.view === "session" && path.workspaceId === workspaceId;
  const requestedId = target ? target.sessionId : inWorkspace ? path.sessionId : null;
  const [sessions, setSessions] = useState<ProductSessionListItem[] | null>(null);
  const [reading, setReading] = useState(true);
  const [listFailed, setListFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createFailed, setCreateFailed] = useState(false);
  const listFlight = useRef(false);
  const createFlight = useRef(false);
  const routeKey = useRef(location.key);
  const { hostSignal } = connection.binding;
  const waitingForModel = !!target && !models;

  useLayoutEffect(() => { routeKey.current = location.key; }, [location.key]);
  useEffect(() => {
    if (!target && !inWorkspace) navigate(workspaceSessionRoute(workspaceId), { replace: true });
  }, [target, inWorkspace, navigate]);

  async function refresh() {
    if (waitingForModel || listFlight.current || createFlight.current || hostSignal.aborted) return;
    listFlight.current = true;
    setReading(true);
    setListFailed(false);
    try {
      const items = await connection.listSessions();
      if (!hostSignal.aborted) {
        setSessions(items);
        setCreateFailed(false);
      }
    } catch {
      if (!hostSignal.aborted) setListFailed(true);
    } finally {
      listFlight.current = false;
      if (!hostSignal.aborted) setReading(false);
    }
  }

  useEffect(() => {
    // StrictMode may replay mount effects. Start only the committed read.
    let current = true;
    queueMicrotask(() => { if (current) void refresh(); });
    return () => { current = false; };
  }, [connection, waitingForModel]);

  async function createTask(prompt = "") {
    if (waitingForModel || listFlight.current || createFlight.current || createFailed || listFailed || hostSignal.aborted) return;
    createFlight.current = true;
    const startingRoute = routeKey.current;
    setCreating(true);
    setCreateFailed(false);
    try {
      const item = await connection.createSession(t("session.new_task"));
      if (hostSignal.aborted) return;
      if (prompt) useComposerStateStore.getState().setDraft(workspaceId + ":" + item.id, prompt);
      setSessions(previous => [item, ...(previous ?? []).filter(({ id }) => id !== item.id)]);
      if (routeKey.current === startingRoute) navigate(workspaceSessionRoute(workspaceId, item.id));
    } catch {
      if (!hostSignal.aborted) setCreateFailed(true);
    } finally {
      createFlight.current = false;
      if (!hostSignal.aborted) setCreating(false);
    }
  }

  const selected = sessions?.find(({ id }) => id === requestedId);
  const openWorkspace = () => navigate(workspaceSessionRoute(workspaceId));
  if (target) return <SignedInLayout startup={startup} connection={connection} sessions={sessions} selected={selected}
    models={models} reading={reading} creating={creating} failed={listFailed || createFailed}
    refresh={refresh} createTask={createTask} />;
  return <SidebarProvider defaultOpen className="h-dvh min-h-0 overflow-hidden">
    <Sidebar>
      <ListPanelHeader title={t("navigation.local_workspace")} titleOnly titleEnd={
        <Button type="button" variant="ghost" size="icon-sm" aria-label={t("common.refresh")} disabled={reading || creating} onClick={() => void refresh()}><RefreshCw /></Button>
      } />
      <SidebarContent>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton isActive={inWorkspace && !requestedId} onClick={openWorkspace}><Folder />{t("navigation.local_workspace")}</SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton disabled={creating || reading || listFailed || createFailed} onClick={() => void createTask()}><Plus />{t("session.new_task")}</SidebarMenuButton>
          </SidebarMenuItem>
          {sessions?.map(session => <SidebarMenuItem key={session.id}>
            <SidebarMenuButton isActive={session.id === selected?.id} onClick={() => navigate(workspaceSessionRoute(workspaceId, session.id))}>
              <span>{session.title || t("session.new_task")}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>)}
        </SidebarMenu>
        {listFailed && <p className="px-3 text-sm" role="alert">Could not refresh sessions.</p>}
        {createFailed && <p className="px-3 text-sm" role="alert">Session creation was not confirmed. Refresh the list before retrying.</p>}
      </SidebarContent>
    </Sidebar>
    <SidebarInset className="min-w-0 overflow-hidden">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-dls-border px-3">
        <SidebarTrigger />
        <h1 className="truncate text-sm font-medium">{selected?.title || t("navigation.local_workspace")}</h1>
      </header>
      <BoundProductSessionRoute connection={connection} sessionId={selected?.id ?? null}
        renderSession={scope => <ProductSessionSurface key={scope.sessionId} {...scope} />} />
      {!selected && <p className="p-6 text-sm text-dls-secondary" role="status">{
        reading ? t("workspace.loading_tasks") : listFailed && !sessions ? "Refresh the session list to continue." : requestedId ? "Session not found in this workspace." :
          sessions?.length ? "Select a task from the sidebar." : t("workspace.no_tasks")
      }</p>}
    </SidebarInset>
  </SidebarProvider>;
}

const noop = () => {};
function SignedInLayout({ connection, sessions, selected, models, startup, reading, creating, failed, refresh, createTask }: {
  connection: Connection;
  sessions: ProductSessionListItem[] | null;
  selected?: ProductSessionListItem;
  models?: SessionModels;
  startup?: ReactNode;
  reading: boolean;
  creating: boolean;
  failed: boolean;
  refresh(): Promise<void>;
  createTask(prompt?: string): Promise<void>;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const open = useUiStateStore(state => state.sidebarOpen);
  const setOpen = useUiStateStore(state => state.setSidebarOpen);
  const { leftSidebarWidth, startLeftSidebarResize } = useWorkspaceShellLayout({ expandedRightWidth: 520 });
  const [search, setSearch] = useState(false);
  const title = t("navigation.local_workspace");
  const disabled = !models || reading || creating || failed;
  const openSession = (_: string, id?: string) => navigate(workspaceSessionRoute(workspaceId, id));
  const settings = () => navigate(workspaceSettingsRoute(workspaceId, "preferences"), {
    state: { workspaceId, sessionId: selected?.id, returnPath: location.pathname },
  });
  const groups = useMemo(() => [{
    workspace: { id: workspaceId, name: title, path: "", workspaceType: "local" as const, preset: "starter" },
    sessions: sessions ?? [], status: reading ? "loading" as const : "ready" as const,
  }], [sessions, title, reading]);
  const searchable = useMemo(() => (sessions ?? []).map(({ id, title: label, time }) => ({
    workspaceId, sessionId: id, title: label, workspaceTitle: title, updatedAt: time?.updated ?? 0,
  })), [sessions, title]);
  const fetchMessages = useCallback(async (_: string, id: string) => {
    const client = connection.binding.productClient;
    return (await client.getSessionSnapshot(workspaceId, id, {})).item.messages;
  }, [connection]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (parseWorkspaceAppPath(location.pathname)?.view !== "session" || !(event.metaKey || event.ctrlKey)) return;
      if (event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setSearch(true);
      } else if (!event.shiftKey && event.key.toLowerCase() === "n") {
        event.preventDefault();
        if (!disabled) void createTask();
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [location.pathname, createTask, disabled]);

  return <SidebarProvider open={open} onOpenChange={setOpen}
    style={{ "--sidebar-width": leftSidebarWidth + "px", "--session-shell-top-inset": "44px" } as CSSProperties}
    className="relative h-full min-h-0 bg-dls-sidebar">
    <AppSidebar fixedWorkspace workspaceSessionGroups={groups} selectedWorkspaceId={workspaceId}
      selectedSessionId={selected?.id ?? null} developerMode={false} showInitialLoading={reading && !sessions}
      connectingWorkspaceId={null} workspaceConnectionStateById={{ [workspaceId]: { status: "connected" } }}
      newTaskDisabled={disabled} onOpenSession={openSession} onSelectWorkspace={() => void openSession(workspaceId)}
      onCreateTaskInWorkspace={() => void createTask()} onStartResize={startLeftSidebarResize}
      onOpenTaskSearch={() => setSearch(true)}
      onOpenRenameWorkspace={noop} onShareWorkspace={noop} onRevealWorkspace={noop} onRecoverWorkspace={noop}
      onTestWorkspaceConnection={noop} onEditWorkspaceConnection={noop} onForgetWorkspace={noop}
      onOpenCreateLocalWorkspace={noop} />
    <SidebarInset className="min-h-0 min-w-0 overflow-hidden bg-dls-sidebar">
      <header className={`flex h-11 shrink-0 items-center gap-2 px-3 mac:titlebar-drag windows:titlebar-drag ${open ? "" : "mac:pl-9"}`}>
        <SidebarTrigger className="mac:titlebar-no-drag windows:titlebar-no-drag" />
        <h1 className="min-w-0 flex-1 truncate text-sm font-medium">{selected?.title || title}</h1>
        <Button variant="ghost" size="icon-sm" className="mac:titlebar-no-drag windows:titlebar-no-drag"
          title={t("session.new_task")} aria-label={t("session.new_task")} disabled={disabled} onClick={() => void createTask()}>
          <SquarePen />
        </Button>
      </header>
      <div className={`relative mb-1.5 mr-1.5 flex min-h-0 flex-1 flex-col overflow-hidden border border-dls-border bg-dls-surface shadow-sm ${open ? "rounded-r-[18px]" : "ml-1 rounded-[18px]"}`}>
        {failed && <div className="flex items-center justify-center gap-2 p-3 text-sm" role="alert">
          会话列表未同步，请刷新后重试。<Button variant="outline" onClick={() => void refresh()}>{t("common.refresh")}</Button>
        </div>}
        {models ? <BoundProductSessionRoute connection={connection} sessionId={selected?.id ?? null}
          renderSession={scope => <ProductSessionSurface key={scope.sessionId} {...scope} models={models} />} /> : startup}
        {models && !selected && !failed && (reading ? <p role="status" className="p-6 text-sm">{t("workspace.loading_tasks")}</p> :
          <div className="min-h-0 overflow-y-auto"><div className="mx-auto max-w-[800px] px-6 pt-10">
            <SessionStarters connected onPrompt={prompt => void createTask(prompt)} onSettings={settings} />
          </div></div>)}
      </div>
    </SidebarInset>
    {search && <SessionSearchDialog open onClose={() => setSearch(false)} sessions={searchable}
      fetchMessages={fetchMessages} onOpenSession={openSession} />}
  </SidebarProvider>;
}
