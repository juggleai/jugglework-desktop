/** @jsxImportSource react */
import { useMemo, useState } from "react";
import { LayoutGrid } from "lucide-react";
import type { JuggleGameProject } from "@jugglework/types/desktop-ipc";
import type { WorkspaceSessionGroup } from "@/app/types";
import { getDisplaySessionTitle } from "@/app/lib/session-title";
import { openDesktopPath, juggleworkServerInfo, type JuggleWorkServerInfo } from "@/app/lib/desktop";
import { readJuggleWorkServerSettings } from "@/app/lib/jugglework-server";
import { SidebarProvider } from "@/components/ui/sidebar";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AppSidebar } from "../domains/session/sidebar/app-sidebar";
import { workspaceLabel } from "../domains/session/sidebar/utils";
import { useShareWorkspaceState } from "../domains/workspace/share-workspace-state";
import { ShareWorkspaceModal } from "../domains/workspace/share-workspace-modal";
import { usePlatform } from "../kernel/platform";
import type { createSidebarSectionsStore } from "../domains/session/sidebar/sidebar-sections-store";
import type { createSessionManagementStore } from "../domains/session/sidebar/session-management-store";
import { gameFolderName, gameSessions, type GameGroup, type GameHistory } from "./juggleGameGroups";
import { t } from "@/i18n";

export type JuggleGameSidebarProps = {
  sectionStore: ReturnType<typeof createSidebarSectionsStore>;
  management: ReturnType<typeof createSessionManagementStore>;
  projects: (JuggleGameProject & { displayName?: string })[];
  history: GameHistory;
  selectedId?: string;
  selectedSession?: string;
  onOpen: (id: string, chat: boolean, session?: string | null, group?: string) => void;
  onMove: (sessionId: string, group: GameGroup) => void;
  onEditSession: (sessionId: string, title: string | null) => Promise<void>;
  onEditProject: (id: string, title: string | null) => Promise<void>;
  onReorder: (ids: string[]) => void;
  catalogActive: boolean;
  templateCount: number;
  busy: boolean;
  connected: boolean;
  onOpenCatalog: () => void;
  onNew: () => void;
  onNavigate?: () => void;
};

const noop = () => {};
type Action = "rename" | "remove" | "session" | "delete" | "group" | "search";
const labels = { rename: "workspace_list.edit_name", remove: "workspace_list.remove_workspace", session: "workspace_list.rename_session", delete: "session.delete_session_title", group: "session_management.new_group", search: "workspace_list.search_sessions" } as const;

export function JuggleGameSidebar(props: JuggleGameSidebarProps & { preview?: boolean }) {
  const [dialog, setDialog] = useState<{ action: Action; id: string; text: string }>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const groups = useMemo<WorkspaceSessionGroup[]>(() => props.projects.map(project => ({
    workspace: { id: project.id, name: project.displayName ?? gameFolderName(project), path: project.workspacePath ?? "", preset: "", workspaceType: "local" },
    status: "ready",
    sessions: gameSessions(project).map(({ sessionId: id }) => {
      const h = props.history[id];
      return { id, title: getDisplaySessionTitle(h?.title), directory: project.workspacePath,
        time: { updated: h?.time ?? 0, archived: h?.group === "archived" ? h.time || 1 : null } };
    }),
  })), [props.projects, props.history]);
  const platform = usePlatform();
  const [info, setInfo] = useState<JuggleWorkServerInfo | null>(null);
  const workspaces = useMemo(() => groups.map(({ workspace }, index) => ({ ...workspace, id: props.projects[index].gameWorkspaceId ?? workspace.id })), [groups, props.projects]);
  const share = useShareWorkspaceState({ workspaces, juggleworkServerHostInfo: info, juggleworkServerSettings: readJuggleWorkServerSettings(), engineInfo: null, exportWorkspaceBusy: false, openLink: platform.openLink, workspaceLabel });
  function prompt(action: Action, id: string, text = "") { setError(""); setDialog({ action, id, text }); }
  async function submit() {
    if (!dialog || saving) return;
    const { action, id, text } = dialog;
    setSaving(true);
    try {
      if (action === "group") props.management.getState().createGroup(id, text.trim());
      else if (action === "session" || action === "delete") await props.onEditSession(id, action === "delete" ? null : text.trim());
      else await props.onEditProject(id, action === "remove" ? null : text.trim());
      setDialog(undefined);
    } catch (e) { setError(String(e)); } finally { setSaving(false); }
  }
  function open(id: string, session: string | null, group?: string) {
    if (props.busy) return;
    props.onOpen(id, true, session, group); setDialog(undefined); props.onNavigate?.();
  }
  const removing = dialog?.action === "delete" || dialog?.action === "remove";
  return <aside aria-label={t("jugglegame.library")} className={`flex h-full min-h-0 flex-col overflow-hidden bg-[var(--app-secondary-sidebar-bg)] mac:titlebar-no-drag ${props.preview ? "rounded-[18px] border border-dls-border" : "border-r border-dls-border"}`} data-testid="jugglegame-library">
    <SidebarProvider open className="min-h-0 flex-1 overflow-hidden">
      <AppSidebar previewTaskScope="local" embeddedList={{ title: t("navigation.jugglegame"),
        stores: { useSidebarSectionsStore: props.sectionStore, useSessionManagementStore: props.management },
        beforeGroups: <div className="shrink-0 px-2">
          <button type="button" disabled={props.busy && props.connected} data-testid="jugglegame-catalog" aria-current={props.catalogActive ? "page" : undefined}
            className="flex h-8 w-full items-center gap-1.5 rounded-xl px-2.5 text-[14px] text-sidebar-foreground hover:bg-dls-hover aria-[current=page]:bg-dls-active"
            onClick={() => { props.onOpenCatalog(); props.onNavigate?.(); }}>
            <LayoutGrid className="size-4.5" aria-hidden />{t("jugglegame.catalog")}
            <span className="ml-auto text-xs tabular-nums text-dls-secondary">{props.templateCount}</span>
          </button>
        </div> }} workspaceSessionGroups={groups} selectedWorkspaceId={props.selectedId ?? ""} selectedSessionId={props.selectedSession ?? null}
        developerMode={false} showSessionActions connectingWorkspaceId={null} workspaceConnectionStateById={{}} newTaskDisabled={props.busy || !props.connected}
        onOpenSession={open} onCreateTaskInWorkspace={(id, group) => open(id, null, group)} onSelectWorkspace={noop}
        onOpenRenameSession={id => prompt("session", id, getDisplaySessionTitle(props.history[id]?.title))}
        onOpenDeleteSession={id => prompt("delete", id, getDisplaySessionTitle(props.history[id]?.title))}
        onArchiveSession={(id, archived) => props.onMove(id, archived ? "archived" : "recent")}
        onOpenCreateGroupModal={id => prompt("group", id)} onReorderWorkspaces={props.onReorder}
        onOpenRenameWorkspace={id => prompt("rename", id, groups.find(g => g.workspace.id === id)?.workspace.name)}
        onForgetWorkspace={id => prompt("remove", id, groups.find(g => g.workspace.id === id)?.workspace.name)}
        onRevealWorkspace={id => { const path = groups.find(g => g.workspace.id === id)?.workspace.path; if (path) void openDesktopPath(path); }}
        onShareWorkspace={async id => { const target = props.projects.find(p => p.id === id); if (!target?.gameWorkspaceId) return; setInfo(await juggleworkServerInfo()); share.openShareWorkspace(target.gameWorkspaceId); }}
        onOpenTaskSearch={() => prompt("search", "")} onOpenCreateLocalWorkspace={() => { if (props.connected && !props.busy) { props.onNew(); props.onNavigate?.(); } }}
        onRecoverWorkspace={noop} onTestWorkspaceConnection={noop} onEditWorkspaceConnection={noop} onOpenCreateWorkspace={props.onNew} onOpenConnectRemoteWorkspace={noop}
        onOpenAccount={noop} onOpenHome={noop} onOpenApps={noop} onOpenChat={noop} onOpenReviews={noop} onOpenSettings={noop} />
    </SidebarProvider>
    {share.shareWorkspaceOpen && <ShareWorkspaceModal open onClose={share.closeShareWorkspace} workspaceName={share.shareWorkspaceName} workspaceDetail={share.shareWorkspaceDetail} fields={share.shareFields} />}
    {dialog && <Dialog open onOpenChange={value => { if (!value && !saving) setDialog(undefined); }}>
      <DialogContent><DialogHeader><DialogTitle>{t(labels[dialog.action])}</DialogTitle></DialogHeader>
        {removing ? <p>{dialog.text} {dialog.action === "delete" && t("session.delete_session_generic")}</p> :
          <Input autoFocus value={dialog.text} onChange={e => setDialog({ ...dialog, text: e.target.value })} onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing && dialog.action !== "search" && dialog.text.trim()) void submit(); }} />}
        {error && <p role="alert">{error}</p>}
        {dialog.action === "search" ? <div className="max-h-80 overflow-y-auto">{groups.flatMap(g => g.sessions.filter(s => `${g.workspace.name} ${s.title}`.toLowerCase().includes(dialog.text.trim().toLowerCase())).map(s => <button key={s.id} className="block w-full truncate rounded-lg px-3 py-2 text-left hover:bg-dls-hover" onClick={() => open(g.workspace.id, s.id)}>{s.title} · {g.workspace.name}</button>))}</div> :
          <Button variant={removing ? "destructive" : "default"} disabled={saving || (!removing && !dialog.text.trim())} onClick={submit}>{removing ? t(dialog.action === "delete" ? "workspace_list.delete_session" : "workspace_list.remove_workspace") : t("common.save")}</Button>}
      </DialogContent>
    </Dialog>}
  </aside>;
}
