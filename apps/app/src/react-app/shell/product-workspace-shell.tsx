import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { HashRouter, useLocation, useNavigate } from "react-router-dom";
import { Folder, Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sidebar, SidebarContent, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { t } from "@/i18n";
import type { MainWindowSessionIpc } from "../domains/session/sync/main-window-session-ipc";
import { MAIN_WINDOW_SESSION_WORKSPACE_ID as workspaceId, type ProductSessionListItem } from "../domains/session/sync/product-session-ipc";
import { BoundProductSessionRoute, useMainWindowSessionConnection } from "./session-route-runtime-boundary";
import { ProductSessionSurface } from "../domains/session/surface/product-session-surface";
import { ListPanelHeader } from "./list-panel-header";
import { parseWorkspaceAppPath, workspaceSessionRoute } from "./workspace-routes";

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

export function ProductSessionWorkspace({ connection, target }: {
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

  useLayoutEffect(() => { routeKey.current = location.key; }, [location.key]);
  useEffect(() => {
    if (!target && !inWorkspace) navigate(workspaceSessionRoute(workspaceId), { replace: true });
  }, [target, inWorkspace, navigate]);

  async function refresh() {
    if (listFlight.current || createFlight.current || hostSignal.aborted) return;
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
  }, [connection]);

  async function createTask() {
    if (listFlight.current || createFlight.current || createFailed || listFailed || hostSignal.aborted) return;
    createFlight.current = true;
    const startingRoute = routeKey.current;
    setCreating(true);
    setCreateFailed(false);
    try {
      const item = await connection.createSession(t("session.new_task"));
      if (hostSignal.aborted) return;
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
