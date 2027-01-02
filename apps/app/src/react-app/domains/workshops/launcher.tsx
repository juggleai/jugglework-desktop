import { useCallback, useMemo, useState } from "react";
import { Blocks, ChevronDown, FolderOpen, Folders, Pencil, Plus } from "lucide-react";
import { t } from "@/i18n";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { openWorkshopTab, type PanelWorkshop } from "./session-projects";
import { createClient } from "@/app/lib/opencode";
import { useFilesPanelSession } from "../session/files/files-panel-store";

import { WorkshopBoundary, type ProjectAction, type Workspace } from "./runtime";
import { directoryServices, mediaServices } from "../../shell/workshop-services";

function scopeWorkspace(item: PanelWorkshop, props: Workspace) {
  const { workspaceId, sessionId, workspaceRoot, activePath, client, tree } = props;
  const services = mediaServices(item, client, workspaceId, sessionId);
  const directory = directoryServices(item, tree, workspaceRoot);
  if (!Object.keys(services).length && !directory) return undefined;
  return { workspaceId, sessionId, workspaceRoot, activePath, client: services, tree: directory };
}
// The split pane and expanded overlay use different DOM slots. Move the same
// portal host between them so WebGL, local files and undo history stay mounted.
export function useWorkshopPanelHost() {
  const [host] = useState(() => typeof document === "undefined" ? null : document.createElement("div"));
  const mount = useCallback((slot: HTMLDivElement | null) => {
    if (!slot || !host) return;
    host.className = "flex h-full min-h-0 min-w-0 flex-col";
    slot.appendChild(host);
  }, [host]);
  return { host, mount };
}

type SessionProps = Pick<Workspace, "workspaceRoot" | "sessionId"> & {
  item: PanelWorkshop; sample: boolean;
  client: Workspace["client"] | null; workspaceId: string | null; baseUrl: string; token: string;
};

type MenuProps = { item: PanelWorkshop; workspace: string; session: string };

export function WorkshopProjectMenu(props: MenuProps) {
  const { item, workspace, session } = props;
  if (!item.current || !item.api.ProjectPicker || !workspace || !session) return null;
  return <ProjectMenu key={JSON.stringify([item.id, item.version, workspace, session, item.current.id])} {...props} />;
}

function ProjectMenu({ item, workspace, session }: MenuProps) {
  const [action, setAction] = useState<ProjectAction | "all">();
  const Picker = item.api.ProjectPicker!;
  const actions = item.api.projectActions;
  const label = t("composer.workshop_manage", { name: item.label });
  const trigger = <Button type="button" variant="ghost" size="sm" data-workshop-projects={item.id}
    {...(!actions?.length ? { "aria-haspopup": "dialog" as const, onClick: () => setAction("all") } : {})}
    className="mac:titlebar-no-drag min-w-0 max-w-[40%] gap-1 px-2" title={label} aria-label={`${label} · ${item.current!.title}`}>
    <span className="truncate">{item.current!.title}</span><ChevronDown className="size-3.5 shrink-0" />
  </Button>;
  return <>
    {actions?.length ? <DropdownMenu>
      <DropdownMenuTrigger render={trigger} />
      <DropdownMenuContent align="end" className="w-48">
        {actions.includes("new") && <DropdownMenuItem onClick={() => setAction("new")}><Plus />{t("composer.workshop_project_new")}</DropdownMenuItem>}
        {actions.includes("switch") && <DropdownMenuItem onClick={() => setAction("switch")}><FolderOpen />{t("composer.workshop_project_switch")}</DropdownMenuItem>}
        {actions.includes("rename") && <DropdownMenuItem onClick={() => setAction("rename")}><Pencil />{t("composer.workshop_project_rename")}</DropdownMenuItem>}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => setAction("all")}><Folders />{t("composer.workshop_project_all")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu> : trigger}
    {action && <WorkshopBoundary workshop={item}>
      <Picker workspace={workspace} session={session} action={action === "all" ? undefined : action}
        close={() => setAction(undefined)} open={card => {
          const library = item.api.projects?.(item.api.snapshot?.(workspace));
          const current = library?.projects.find(p => p.id === library.sessions[session]);
          if (!current || current.id !== card.id) return;
          openWorkshopTab(item, workspace, session, current);
          setAction(undefined);
        }} />
    </WorkshopBoundary>}
  </>;
}

export function SessionWorkshopPanel({ item, sample, client, workspaceId, workspaceRoot, sessionId, baseUrl, token }: SessionProps) {
  const activePath = useFilesPanelSession(sessionId).activePath ?? undefined;
  const tree = useMemo(() => baseUrl ? createClient(baseUrl, workspaceRoot || undefined, { token, mode: "jugglework" }) : null,
    [baseUrl, workspaceRoot, token]);
  const full = useMemo(() => client && workspaceId ? scopeWorkspace(item, { client, workspaceId, workspaceRoot, sessionId, tree, activePath }) : undefined,
    [item, client, workspaceId, workspaceRoot, sessionId, tree, activePath]);
  return <section aria-label={item.label} className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
    <WorkshopBoundary workshop={item} key={`${item.id}:${item.version}`}><item.api.Studio workspaceId={workspaceId ?? ""} sessionId={sessionId}
      full={full} sample={sample} startSample={sample} projectScope={item.scope} /></WorkshopBoundary>
  </section>;
}

export function WorkshopLauncher({ item, sample, ...props }: Workspace & { item: PanelWorkshop; sample: boolean }) {
  return <Dialog>
    <DialogTrigger render={<Button variant="ghost" size="icon-sm" className="shrink-0 mac:titlebar-no-drag"
      aria-label={item.label} title={item.label}><Blocks /></Button>} />
    <DialogContent className="@container flex h-[94dvh] w-[96vw] max-w-[1600px] flex-col gap-0 rounded-2xl p-0 sm:max-w-[1600px]">
      <DialogTitle className="flex h-14 shrink-0 items-center gap-3 border-b px-5 pe-14">
        <Blocks className="size-5 text-teal-600 dark:text-teal-400" />{item.label}
        <span className="truncate text-xs font-normal text-muted-foreground" title={props.workspaceRoot}>{props.workspaceRoot}</span>
      </DialogTitle>
      <WorkshopBoundary workshop={item}><item.api.Studio workspaceId={props.workspaceId} sessionId={props.sessionId} full={scopeWorkspace(item, props)}
        sample={sample} startSample={false} projectScope={item.scope} /></WorkshopBoundary>
    </DialogContent>
  </Dialog>;
}
