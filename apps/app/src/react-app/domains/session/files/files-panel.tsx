import { activateCloudDocTab, closeCloudDocTab, cloudDocTabKey, cloudDocTabsSnapshot, subscribeCloudDocTabs } from "@/app/lib/cloud-doc-tabs";
import { createDenClient, readDenSettings, readDenUserId } from "@/app/lib/den";
import { getOfficeDocumentKind } from "@jugglework/types/office";
/** @jsxImportSource react */
import * as React from "react";
import { Folders, Maximize2, Menu, Minimize2, Plus } from "lucide-react";

import type { JuggleWorkServerClient } from "@/app/lib/jugglework-server";
import { createClient } from "@/app/lib/opencode";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { t } from "../../../../i18n";
import { ChangesView } from "./changes-view";
import { TurnChangesView } from "./turn-changes-view";
import { CloudDocPanel } from "../../cloud-docs/cloud-doc-panel";
import { FileTabs } from "./file-tabs";
import { FileTree } from "./file-tree";
import { FileViewer } from "./file-viewer";
import { WorkshopBoundary } from "../../workshops/runtime";
import { mediaServices } from "../../../shell/workshop-services";
import { WorkshopLauncher } from "../../workshops/launcher";
import type { useSessionWorkshops } from "../../workshops/session-projects";
import { ArtifactActionsProvider } from "../artifacts/artifact-actions-provider";
import { useFilesPanelSession, useFilesPanelStore } from "./files-panel-store";
import { useRefreshWorkspaceChanges, useWorkspaceChanges, type WorkspaceChange } from "./use-workspace-changes";
import { createOfficeFile } from "./office-create";
import { OfficeCreateItems } from "./office-create-items";
import { useSessionSurfaceVisible } from "../session-surface-visibility";

type FilesPanelProps = {
  sessionId: string;
  client: JuggleWorkServerClient | null;
  workspaceId: string | null;
  workspaceRoot: string;
  opencodeBaseUrl: string;
  opencodeToken: string;
  /** 会话是否正在执行，用于在回合结束后刷新变更列表 */
  busy: boolean;
  /** 远程工作区不启用本机文件操作。 */
  isRemoteWorkspace?: boolean;
  showFullscreenButton?: boolean;
  workshops?: ReturnType<typeof useSessionWorkshops>;
};

/**
 * 会话右侧【文件】面板：工作区目录树 + 已打开文件 + 工作区变更 diff
 *
 * 独立使用时，全屏开关位于文件标签栏；嵌入工具面板时，由外层标签栏提供。工作区只要存在未提交改动，「变更」
 * 就会作为标签栏里的第一个标签出现，和打开的文件标签并列——无论改动是 agent 改的
 * 还是你在外部编辑器改的。
 *
 * @param sessionId 会话 id
 * @param client JuggleWork 服务端客户端，用于文件读写
 * @param workspaceId 运行时工作区 id
 * @param workspaceRoot 工作区根目录绝对路径
 * @param opencodeBaseUrl 引擎地址，用于目录树与会话变更
 * @param opencodeToken 引擎访问令牌
 * @param busy 会话是否正在执行
 */
export function FilesPanel({
  sessionId,
  client,
  workspaceId,
  workspaceRoot,
  opencodeBaseUrl,
  opencodeToken,
  busy,
  isRemoteWorkspace = false,
  showFullscreenButton = true,
  workshops,
}: FilesPanelProps) {
  const surfaceVisible = useSessionSurfaceVisible();
  const session = useFilesPanelSession(sessionId);
  const [cloudActionsTarget, setCloudActionsTarget] = React.useState<HTMLDivElement | null>(null);
  const cloudDocs = React.useSyncExternalStore(subscribeCloudDocTabs, () => cloudDocTabsSnapshot(sessionId));
  const cloudDocActive = session.activeKey === "cloud" && cloudDocs.tabs.some(tab => cloudDocTabKey(tab) === cloudDocs.active);
  // TIPS: 逐个取 action 而不是整包订阅 store —— 整包订阅会让任意会话的状态变化都触发本面板重渲染
  const setActiveKey = useFilesPanelStore((state) => state.setActiveKey);
  const openFile = useFilesPanelStore((state) => state.openFile);
  const closeFileTab = useFilesPanelStore((state) => state.closeFile);
  const selectFile = useFilesPanelStore((state) => state.selectFile);
  const toggleFullscreen = useFilesPanelStore((state) => state.toggleFullscreen);
  const toggleTreeCollapsed = useFilesPanelStore((state) => state.toggleTreeCollapsed);
  const selectChange = useFilesPanelStore((state) => state.selectChange);
  const clearTurnChanges = useFilesPanelStore((state) => state.clearTurnChanges);

  const opencodeClient = React.useMemo(
    () => (opencodeBaseUrl ? createClient(opencodeBaseUrl, workspaceRoot || undefined, { token: opencodeToken, mode: "jugglework" }) : null),
    [opencodeBaseUrl, opencodeToken, workspaceRoot],
  );

  const changesQuery = useWorkspaceChanges(opencodeClient, workspaceId, workspaceRoot, busy);
  const refreshChanges = useRefreshWorkspaceChanges(workspaceRoot);
  const changes = changesQuery.data?.changes ?? [];
  const turnChanges = session.turnChanges;
  const hasChanges = Boolean(turnChanges) || changes.length > 0;
  const vcsAvailable = changesQuery.data?.vcsAvailable !== false;

  const expandedDirs = React.useMemo(() => new Set(session.expandedDirs), [session.expandedDirs]);
  const dirtyPaths = React.useMemo(() => new Set(Object.keys(session.drafts)), [session.drafts]);
  const activeTab = session.tabs.find((tab) => tab.path === session.activePath) ?? null;
  const showingChanges = !cloudDocActive && session.activeKey === "changes" && hasChanges;
  // 全屏时目录树是可折叠的左栏；分栏模式宽度不够，还没打开任何内容时才让目录树占满面板
  const treeColumnVisible = session.fullscreen
    ? !session.treeCollapsed
    : session.tabs.length === 0 && !showingChanges && !cloudDocActive;

  // TIPS: 改动被清空（例如提交或回滚）时「变更」标签会消失，内容区必须退回文件，
  // 否则会停在一个已经不存在的标签上。
  React.useEffect(() => {
    if (session.activeKey === "changes" && !hasChanges && !changesQuery.isLoading) {
      setActiveKey(sessionId, "files");
    }
  }, [changesQuery.isLoading, hasChanges, session.activeKey, sessionId, setActiveKey]);

  const closeFile = async (path: string) => {
    if (!getOfficeDocumentKind(path) && workspaceId && window.__JUGGLEWORK_ELECTRON__?.fileEditor) {
      try {
        if (!await window.__JUGGLEWORK_ELECTRON__.fileEditor.close({ workspaceId, path })) return;
        closeFileTab(sessionId, path);
      } catch (error) { toast.error(String(error)); }
      return;
    }
    if (getOfficeDocumentKind(path) && client && workspaceId) {
      try {
        // TIPS: 关闭非活动标签只查自己的模型，不打开或改变当前另一个文档。
        const opened = await client.findOfficeDocument(workspaceId, sessionId, path);
        const native = window.__JUGGLEWORK_ELECTRON__?.office;
        if (opened.document && native && !await native.close(workspaceId, opened.document.documentId)) return;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t("office.open_failed"));
        return;
      }
    }
    if (dirtyPaths.has(path) && !window.confirm(t("session_files.close_dirty_confirm"))) {
      return;
    }

    closeFileTab(sessionId, path);
  };

  React.useEffect(() => window.__JUGGLEWORK_ELECTRON__?.office?.onClosed((input) => {
    if (input.workspaceId === workspaceId && input.sessionId === sessionId) closeFileTab(sessionId, input.path);
  }), [workspaceId, sessionId, closeFileTab]);

  const openChangeFile = (change: WorkspaceChange) => {
    openFile(sessionId, { path: change.path, name: change.path.split("/").pop() ?? change.path });
  };

  const createOffice = async (kind: "docx" | "pptx") => {
    const bridge = window.__JUGGLEWORK_ELECTRON__?.fileWindow;
    if (!bridge || !workspaceId) return;
    try {
      await createOfficeFile(
        bridge,
        { workspaceId, sessionId, kind },
        (file) => openFile(sessionId, file),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  const treeNode = (onOpened?: () => void, onContextMenuOpenChange?: (open: boolean) => void) => (
    <FileTree
      client={opencodeClient}
      sessionId={sessionId}
      workspaceRoot={workspaceRoot}
      activePath={showingChanges ? null : session.activePath}
      expandedDirs={expandedDirs}
      onOpenFile={(entry) => {
        openFile(sessionId, entry);
        onOpened?.();
      }}
      onContextMenuOpenChange={onContextMenuOpenChange}
    />
  );

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background">
      {/* TIPS: 标签、目录树开关、全屏开关共用这一行；全屏时它紧贴 macOS 的 hiddenInset
          标题栏，整行设为窗口拖拽区，里面的按钮各自标 titlebar-no-drag，既能拖窗口也点得动。 */}
      <div
        className={cn(
          // 与会话页头等高（.session-panel-header，见 styles/custom.css）
          "session-panel-header flex shrink-0 items-center gap-1 border-b border-border px-1.5 mac:bg-background/80 mac:backdrop-blur-2xl mac:backdrop-saturate-150",
          session.fullscreen && "mac:titlebar-drag",
        )}
      >
        {session.fullscreen ? (
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0 mac:titlebar-no-drag"
            aria-label={session.treeCollapsed ? t("session_files.expand_tree") : t("session_files.collapse_tree")}
            title={session.treeCollapsed ? t("session_files.expand_tree") : t("session_files.collapse_tree")}
            onClick={() => toggleTreeCollapsed(sessionId)}
          >
            <Folders className={cn("size-4", !session.treeCollapsed && "text-primary")} />
          </Button>
        ) : (
          <TreePopover
            label={t("session_files.browse_tree")}
            trigger={<Menu className="size-4" />}
            workspaceRoot={workspaceRoot}
          >
            {(close, onContextMenuOpenChange) => treeNode(close, onContextMenuOpenChange)}
          </TreePopover>
        )}
        {!isRemoteWorkspace && workspaceId ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0 mac:titlebar-no-drag"
                  aria-label={t("file_window.new")}
                  title={t("file_window.new")}
                />
              }
            >
              <Plus className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <OfficeCreateItems onCreate={(kind) => void createOffice(kind)} />
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {!isRemoteWorkspace && surfaceVisible && client && workspaceId && workshops?.items.map(item => item.api.Assets && (
          <WorkshopBoundary workshop={item} key={`${item.id}:${item.version}:${workspaceId}`}><item.api.Assets client={mediaServices(item, client, workspaceId)} workspaceId={workspaceId} activePath={activeTab?.path}
            onOpen={file => openFile(sessionId, file)} /></WorkshopBoundary>
        ))}
        {!isRemoteWorkspace && surfaceVisible && client && workspaceId && sessionId && workshops?.panels.map(item => (
          <WorkshopLauncher key={`${item.id}:${item.version}:${item.scope}`} item={item} sample={workshops.sample} client={client} workspaceId={workspaceId}
            workspaceRoot={workspaceRoot} sessionId={sessionId} tree={opencodeClient} activePath={activeTab?.path} />
        ))}
        <div className="min-w-0 flex-1 overflow-hidden">
          <FileTabs
            tabs={session.tabs}
            activePath={showingChanges || cloudDocActive ? null : session.activePath}
            dirtyPaths={dirtyPaths}
            changesTab={hasChanges ? {
              label: t("session_files.tab_changes"),
              count: turnChanges?.artifacts.length ?? changes.length,
              active: showingChanges,
              onSelect: () => setActiveKey(sessionId, "changes"),
              onClose: turnChanges ? () => clearTurnChanges(sessionId) : undefined,
            } : null}
            onSelect={(path) => selectFile(sessionId, path)}
            onClose={closeFile}
            cloudTabs={cloudDocs.tabs.map(tab => ({
              key: cloudDocTabKey(tab), title: tab.title || t("cloud_docs.untitled"),
              active: cloudDocActive && cloudDocTabKey(tab) === cloudDocs.active,
              onSelect: () => activateCloudDocTab(sessionId, cloudDocTabKey(tab)),
              onClose: () => void closeCloudDocTab(sessionId, cloudDocTabKey(tab)).then(closed => {
                if (!closed) toast.error(t("cloud_docs.close_save_pending"));
              }),
              onOpenWindow: () => void (async () => {
                const settings = readDenSettings(); const sourceUserId = readDenUserId();
                const bridge = window.__JUGGLEWORK_ELECTRON__?.fileWindow;
                if (!workspaceId || !sourceUserId || !settings.authToken || settings.activeOrgId !== tab.tenantId || !bridge?.openCloud) return;
                try {
                  const launch = await createDenClient({ baseUrl: settings.baseUrl, token: settings.authToken }).launchCloudDocs({ tenantId: tab.tenantId, target: { kind: 'page', workspaceId: tab.workspaceId, pageId: tab.docId }, presentation: { instanceId: crypto.randomUUID(), mode: 'product' } });
                  if (settings.authToken !== readDenSettings().authToken || settings.activeOrgId !== readDenSettings().activeOrgId) return;
                  await bridge.openCloud({ workspaceId, sessionId, document: tab, launch, sourceServerOrigin: settings.baseUrl, sourceUserId });
                } catch (error) { toast.error(error instanceof Error ? error.message : t('cloud_docs.connection_failed')); }
              })(),
            }))}
          />
        </div>
        <div ref={setCloudActionsTarget} className="flex shrink-0 items-center gap-1 empty:hidden mac:titlebar-no-drag" />
        {showFullscreenButton && <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0 mac:titlebar-no-drag"
          aria-label={session.fullscreen ? t("session_files.exit_fullscreen") : t("session_files.fullscreen")}
          title={session.fullscreen ? t("session_files.exit_fullscreen") : t("session_files.fullscreen")}
          onClick={() => toggleFullscreen(sessionId)}
        >
          {session.fullscreen ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
        </Button>}
      </div>

      <div className="relative flex min-h-0 flex-1">
        <CloudDocPanel sessionId={sessionId} surfaceVisible={surfaceVisible} />
        {/* TIPS: 本地原生编辑器只在本地标签激活时挂载；云文档保留实例但仅显示激活页。 */}
        {!cloudDocActive && <>
        {treeColumnVisible ? (
          <div
            className={cn(
              "flex min-h-0 flex-col",
              session.fullscreen ? "w-64 shrink-0 border-e border-border" : "flex-1",
            )}
          >
            <div className="shrink-0 truncate px-3 py-1.5 text-[11px] text-muted-foreground" title={workspaceRoot}>
              {workspaceRoot}
            </div>
            {treeNode()}
          </div>
        ) : null}
        {session.fullscreen || !treeColumnVisible ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {showingChanges && turnChanges && client && workspaceId ? (
              <ArtifactActionsProvider client={client} workspaceId={workspaceId} workspaceRoot={workspaceRoot} sessionId={sessionId} remote={isRemoteWorkspace} running={busy}>
                <TurnChangesView
                  key={turnChanges.turnId}
                  artifacts={turnChanges.artifacts}
                  selectedPath={session.selectedChangePath}
                  onSelect={(path) => selectChange(sessionId, path)}
                  onOpenFile={(artifact) => openFile(sessionId, {
                    path: artifact.legacy_target.value,
                    name: artifact.name,
                  })}
                  onWorkspaceChanges={() => clearTurnChanges(sessionId, true)}
                />
              </ArtifactActionsProvider>
            ) : showingChanges ? (
              <ArtifactActionsProvider client={client!} workspaceId={workspaceId!} workspaceRoot={workspaceRoot} sessionId={sessionId} remote={isRemoteWorkspace} running={busy} enabled={Boolean(client && workspaceId)}>
                <ChangesView
                  key={`${workspaceId}:${sessionId}`}
                  changes={changes}
                  loading={changesQuery.isLoading}
                  refreshing={changesQuery.isFetching}
                  error={changesQuery.isError ? (changesQuery.error instanceof Error ? changesQuery.error.message : t("session_files.load_failed")) : null}
                  vcsAvailable={vcsAvailable}
                  selectedPath={session.selectedChangePath}
                  onSelect={(path) => selectChange(sessionId, path)}
                  onOpenFile={openChangeFile}
                  onRefresh={refreshChanges}
                />
              </ArtifactActionsProvider>
            ) : activeTab && client && workspaceId ? (
              <ArtifactActionsProvider
                client={client}
                workspaceId={workspaceId}
                workspaceRoot={workspaceRoot}
                sessionId={sessionId}
                remote={isRemoteWorkspace}
                running={busy}
              >
                <FileViewer
                  workshops={!isRemoteWorkspace ? workshops?.items : undefined}
                  client={client}
                  workspaceId={workspaceId}
                  sessionId={sessionId}
                  path={activeTab.path}
                  name={activeTab.name}
                  draft={session.drafts[activeTab.path]}
                  cloudActionsTarget={cloudActionsTarget}
                />
              </ArtifactActionsProvider>
            ) : (
              <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-sm text-muted-foreground">
                {t("session_files.no_open_file")}
              </div>
            )}
          </div>
        ) : null}
        </>}
      </div>
    </div>
  );
}

type TreePopoverProps = {
  /** 无障碍标签，同时作为按钮 title */
  label: string;
  /** 触发按钮里的图标 */
  trigger: React.ReactNode;
  /** 工作区根目录绝对路径，展示在弹层顶部 */
  workspaceRoot: string;
  /** 弹层相对触发按钮的对齐方式 */
  align?: "start" | "end";
  /** 弹层内容；参数分别为收起弹层、同步右键菜单开关的回调 */
  children: (close: () => void, onContextMenuOpenChange: (open: boolean) => void) => React.ReactNode;
};

/**
 * 目录树悬浮弹层：鼠标移入即展开，点击可固定，选中文件后自动收起
 *
 * TIPS: base-ui 的 Popover 没有内置 openOnHover，这里自己接管 open 状态。
 * 关闭要留一段延迟，否则鼠标从按钮移到弹层的路上会先离开按钮把弹层收掉。
 *
 * @param label 无障碍标签
 * @param trigger 触发按钮里的图标
 * @param workspaceRoot 工作区根目录绝对路径
 * @param align 弹层对齐方式
 * @param children 弹层内容（目录树），接收收起弹层与右键菜单开关回调
 */
function TreePopover({ label, trigger, workspaceRoot, align = "start", children }: TreePopoverProps) {
  const [open, setOpen] = React.useState(false);
  const closeTimerRef = React.useRef<number | null>(null);
  const contextMenuOpenRef = React.useRef(false);

  const cancelClose = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const scheduleClose = () => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      if (!contextMenuOpenRef.current) setOpen(false);
    }, 220);
  };

  React.useEffect(() => cancelClose, []);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={(
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0 mac:titlebar-no-drag"
            aria-label={label}
            title={label}
            onMouseEnter={() => {
              cancelClose();
              setOpen(true);
            }}
            onMouseLeave={scheduleClose}
          >
            {trigger}
          </Button>
        )}
      />
      <PopoverContent
        align={align}
        sideOffset={6}
        className="w-80 gap-0 rounded-2xl p-0"
        onMouseEnter={cancelClose}
        onMouseLeave={scheduleClose}
      >
        <div className="shrink-0 truncate border-b border-border/60 px-3 py-2 text-[11px] text-muted-foreground" title={workspaceRoot}>
          {workspaceRoot}
        </div>
        <div className="flex max-h-96 min-h-0 flex-col overflow-hidden">
          {children(() => {
            cancelClose();
            setOpen(false);
          }, (nextOpen) => {
            contextMenuOpenRef.current = nextOpen;
            if (nextOpen) cancelClose();
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
