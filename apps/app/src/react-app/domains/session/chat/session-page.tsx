/** @jsxImportSource react */
import { prepareWorkflowDraft } from "../surface/composer-state-store";
import { requestComposerFocus } from "../surface/composer/focus-request";
import { WorkflowRailIcon } from "@/react-app/design-system/navigation-rail-icons";
import { HyperFramesIcon } from "@/components/icons/hyperframes-icon";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Archive, ArchiveRestore, ArrowLeft, ArrowRight, Check, ChevronDown, Cloud, Columns2, Ellipsis, Mic2, PanelLeftIcon, PanelRight, Pencil, TextSearch, Trash2, X, Zap } from "lucide-react";
import { PendingGameBinding, SessionGamePanel, sessionGameProjectId } from "./session-game-panel";
import { savedStoryboards, storyboardKey } from "@/app/lib/session-storyboards";
import type { MotionComposition } from "@/app/lib/jugglework-server";
import { WorkspaceMotionPanel, sessionMotionProjectId } from "./session-motion-panel";
import { getHyperFramesSessionBridge, resolveHyperFramesSessionScope, useHyperFramesCanaryReady } from "../panel/hyperframes-session-bridge";
import { SessionHyperFramesPanel } from "../panel/session-hyperframes-panel";
import { GeneratedHyperFramesPreview, verifiedVideo } from "../panel/hyperframes-playback";
import type { HyperFramesResult } from "../panel/hyperframes-result";
import type { ShotTarget } from "../panel/storyboard-import";
import { HyperFramesStudio } from "../panel/hyperframes-studio";
import { clipFrames } from "../panel/animation-clip";
import { HyperFramesEpoch, projectPreview, type StudioValue } from "../panel/hyperframes-project";
import { useDesktopPluginAvailability } from "@/react-app/shell/desktop-plugin-catalog";
import { useSessionSurfaceVisible } from "../session-surface-visibility";
import { DesktopChatComputerUse } from "./windows-computer-use";
import { SessionReadiness, SessionWorkspaceLabel } from "./session-heading";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { isSessionArchived } from "../sidebar/utils";

import { resolveExtensionIconSrc } from "@/react-app/design-system/extension-icon-src";
import { t } from "../../../../i18n";
import { JUGGLEWORK_EXTENSION_CATALOG } from "../../../../app/constants";
import { buildDenAuthUrl, readDenBootstrapConfig, readDenSettings } from "../../../../app/lib/den";
import { type JuggleWorkServerClient } from "../../../../app/lib/jugglework-server";
import { getDisplaySessionTitle } from "../../../../app/lib/session-title";
import type { BootPhase } from "../../../../app/lib/startup-boot";
import { openDesktopPath, revealDesktopItemInDir, type WorkspaceInfo } from "../../../../app/lib/desktop";
import type {
  PendingPermission,
  PendingQuestion,
  ProviderListItem,
  WorkspaceConnectionState,
  WorkspaceSessionGroup,
} from "../../../../app/types";
import type { OpenCreateWorkspace, ShareWorkspaceModalProps } from "../../workspace/types";
import { isRemoteWorkerUnreachableState } from "../../workspace/remote-workspace-diagnostics";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ConfirmModal } from "../../../design-system/modals/confirm-modal";
import { usePlatform } from "../../../kernel/platform";
import { useDenAuth } from "../../cloud/den-auth-provider";
import { resolveJuggleWorkConnectStatus } from "../../connections/jugglework-connect-status";
import ProviderAuthModal, { type ProviderAuthModalProps } from "../../connections/provider-auth/provider-auth-modal";
import { RenameSessionModal } from "../modals/rename-session-modal";
import { AppSidebar } from "../sidebar/app-sidebar";
import { APP_NAVIGATION_RAIL_WIDTH, AppNavigationRail } from "../../../shell/app-navigation-rail";
import { useAppNavigationSidebarPreview } from "../../../shell/app-navigation-sidebar-preview";
import { useSessionManagementStore } from "../sidebar/session-management-store";
import type { TaskScope } from "../sidebar/task-scope-store";
import { SessionSurface, type SessionSurfaceProps } from "../surface/session-surface";
import { useManagedProviderEpoch } from "@/app/lib/managed-provider-scope";
import { AutomationSessionStatus } from "../../automations/automation-session-status";
import { useSessionFindStore } from "../surface/find-store";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { ShareWorkspaceModal } from "../../workspace/share-workspace-modal";
import type { SessionCloudMcpMaintenanceState } from "../../connections/use-session-mcp-maintenance";
import { OwDotTicker } from "../../../shell/dot-ticker";
import { useReactRenderWatchdog } from "../../../shell/react-render-watchdog";
import { useShellConfig } from "../../../shell/shell-config";
import { GLOBAL_VOICE_SIDE_PANEL_KEY, type SidePanelItem, useUiStateStore } from "../../../shell/ui-state-store";
import { DesignPanelHost, useDesignPreview } from "../../design/panel-bridge";

import { isElectronRuntime } from "../../../../app/utils";
import { desktopHostPlatform } from "../../../../app/lib/desktop";
import { isCollectibleArtifactTarget, isLocalhostBrowserTarget, isOpenableFileTarget, type OpenTarget } from "../artifacts/open-target";
import { allowsAutomaticFileOpen, type OpenTargetOptions } from "@/lib/target-provider";
import { VoicePanel } from "../voice/voice-panel";
import { SidePanel } from "../panel/side-panel";
import { ToolsLauncher } from "../panel/tools-launcher";
import { SessionWorkshopPanel, WorkshopProjectMenu, useWorkshopPanelHost } from "../../workshops/launcher";
import { useSessionWorkshops, workshopForTab } from "../../workshops/session-projects";
import { FilesPanel } from "../files/files-panel";
import { useFilesPanelStore } from "../files/files-panel-store";
import { TerminalDock } from "../terminal/terminal-dock";
import { useActivePanelTab, usePanelTabStore } from "../panel/panel-tab-store";
import { useWorkspaceShellLayout } from "../../../shell/workspace-shell-layout";
import { useControlAction, type JuggleWorkControlAction } from "../../../shell/control/control-provider";
import { getExtensionId, isJuggleWorkExtensionEnabled, JUGGLEWORK_EXTENSION_STATE_CHANGED } from "../../settings/extension-state";
import { cn } from "@/lib/utils";
import {
  canNavigateSelectedConversationHistory,
  createConversationTabHistory,
  navigateConversationTabHistory,
  removeConversationHistoryEntry,
  syncConversationTabHistory,
  type ConversationTabHistory,
  type ConversationHistoryDirection,
} from "./conversation-tab-history";
import { resolveWorkbenchActionSessionId, useWorkbenchStore, type WorkbenchSessionTab } from "./workbench-store";

const STARTUP_SKELETON_ROWS = [
  { id: "intro", titleWidth: "42%", bodyWidth: "88%" },
  { id: "middle", titleWidth: "56%", bodyWidth: "88%" },
  { id: "final", titleWidth: "36%", bodyWidth: "74%" },
];
// TIPS: 「项目设置」面板只放分组卡片（连接器/技能等明细都在弹窗里），
// 用独立的窄宽度，不跟随浏览器面板记忆的宽度，避免默认打开过宽。
const EMPTY_TRANSCRIPT_TARGETS: OpenTarget[] = [];
const EMPTY_SESSION_TABS: WorkbenchSessionTab[] = [];

export type OpenSessionTab = WorkbenchSessionTab;

type PendingConversationHistoryNavigation = {
  history: ConversationTabHistory;
  fromWorkspaceId: string;
  fromSessionId: string | null;
  targetSessionId: string;
};

type StatusBarOverrides = {
  loading?: boolean;
  reloadBusy?: boolean;
  reloadError?: string | null;
  juggleWorkConnectState?: SessionCloudMcpMaintenanceState;
};

type ReadinessTone = "ready" | "pending" | "unavailable";

export type SessionPageHistoryControls = {
  canUndo: boolean;
  canRedo: boolean;
  busyAction: "undo" | "redo" | null;
  onUndo: () => void | Promise<void>;
  onRedo: () => void | Promise<void>;
};

export type SessionPageSidebarProps = {
  workspaceSessionGroups: WorkspaceSessionGroup[];
  selectedWorkspaceId: string;
  selectedSessionId: string | null;
  developerMode: boolean;
  sessionStatusById: Record<string, string>;
  connectingWorkspaceId: string | null;
  workspaceConnectionStateById: Record<string, WorkspaceConnectionState>;
  newTaskDisabled: boolean;
  isTaskCreationPending?: (workspaceId: string) => boolean;
  sidebarHydratedFromCache: boolean;
  startupPhase: BootPhase;
  onSelectWorkspace: (workspaceId: string) => Promise<boolean> | boolean | void;
  onExpandWorkspace?: (workspaceId: string) => void;
  onOpenSession: (workspaceId: string, sessionId: string) => void;
  onPrefetchSession?: (workspaceId: string, sessionId: string) => void;
  onCreateTaskInWorkspace: (workspaceId: string, groupId?: string) => void;
  onCreateTaskWithPrompt?: (workspaceId: string, prompt: string) => void;
  onOpenRenameWorkspace: (workspaceId: string) => void;
  onShareWorkspace: (workspaceId: string) => void;
  onRevealWorkspace: (workspaceId: string) => void;
  onRecoverWorkspace: (workspaceId: string) => Promise<boolean> | boolean | void;
  onTestWorkspaceConnection: (workspaceId: string) => Promise<boolean> | boolean | void;
  onEditWorkspaceConnection: (workspaceId: string) => void;
  onForgetWorkspace: (workspaceId: string) => void;
  onOpenCreateWorkspace: OpenCreateWorkspace;
  onOpenCreateLocalWorkspace: () => void;
  onOpenConnectRemoteWorkspace: () => void;
  onOpenTaskSearch: () => void;
  onOpenAccount: () => void;
  onOpenHome: () => void;
  onOpenApps: () => void;
  onOpenChat: () => void;
  onOpenReviews: () => void;
  /** Opens the cross-session message search dialog (Cmd/Ctrl+Shift+F). */
  onReorderWorkspaces?: (workspaceIds: string[]) => void;
};

/** 模型相关的会话级 props：同一时刻可能有两个面板，各自展示/修改自己会话的模型 */
export type SessionModelSurfaceProps = Pick<
  SessionSurfaceProps,
  | "selectedModel"
  | "contextWindowTokens"
  | "modelLabel"
  | "modelUnavailable"
  | "promptSuggestionsProviderReady"
  | "taskSubmissionDisabled"
  | "modelVariant"
  | "modelVariantLabel"
  | "modelBehaviorOptions"
  | "modelPickerOpen"
  | "onModelPickerOpenChange"
  | "onModelClick"
  | "onModelChange"
  | "onChangeModel"
  | "onModelVariantChange"
>;

export type SessionPageSurfaceProps = Omit<
  SessionSurfaceProps,
  "client" | "workspaceId" | "sessionId" | "opencodeBaseUrl" | "juggleworkToken" | "isControlTarget"
> & {
  /**
   * 按面板所属会话计算模型相关 props
   * @param sessionId 该面板渲染的会话 id
   * @returns 覆盖到 SessionSurface 上的模型 props
   */
  resolveSessionModelProps?: (sessionId: string) => SessionModelSurfaceProps;
  /** Resolve agent controls for the session shown by each pane. */
  resolveSessionAgentProps?: (sessionId: string) => Pick<SessionSurfaceProps, "selectedAgent" | "agentLabel" | "onSelectAgent">;
};

export type SessionPageProps = {
  embedded?: boolean;
  computerUseKind: SessionSurfaceProps["computerUseKind"];
  animationIntent?: { workspaceId: string; sessionId: string } | null;
  onAnimationIntentConsumed?: () => void;
  animationTarget?: (MotionComposition & { shot?: ShotTarget }) | null;
  onAnimationTargetChange?: (source: (MotionComposition & { shot?: ShotTarget }) | null) => void;
  onReturnToShot?: (shot: ShotTarget) => void;
  motionEditorTarget?: { shot?: ShotTarget; workspaceId: string; projectId: string; sessionId: string } | null;
  onMotionEditorTargetConsumed?: () => void;
  selectedSessionId: string | null;
  selectedWorkspaceId: string;
  selectedWorkspaceDisplay: {
    id?: string;
    name?: string;
    displayName?: string;
    workspaceType?: WorkspaceInfo["workspaceType"];
  };
  selectedWorkspaceRoot: string;
  selectedWorkspaceError?: string | null;
  runtimeWorkspaceId: string | null;
  /**
   * Pre-built OpenCode SDK base URL for the selected workspace's owning
   * server. The parent route resolves this through `resolveWorkspaceEndpoint`
   * so we never compose `<baseUrl>/workspace/<id>/opencode` here.
   */
  opencodeBaseUrl?: string | null;
  workspaces: WorkspaceInfo[];
  clientConnected: boolean;
  juggleworkServerClient: JuggleWorkServerClient | null;
  environmentClient?: JuggleWorkServerClient | null;
  juggleworkServerToken?: string | null;
  developerMode: boolean;
  busyHint: string | null;
  startupPhase: BootPhase;
  providerConnectedIds: string[];
  hasUsableModel?: boolean;
  providers?: ProviderListItem[];
  onOpenSettings: () => void;
  sidebar: SessionPageSidebarProps;
  surface?: SessionPageSurfaceProps | null;
  history?: SessionPageHistoryControls | null;
  sessionLoadingById: (sessionId: string | null) => boolean;
  shareWorkspaceModal?: ShareWorkspaceModalProps | null;
  providerAuthModal?: ProviderAuthModalProps | null;
  activePermission?: PendingPermission | null;
  permissionReplyBusy?: boolean;
  respondPermission?: (requestID: string, reply: "once" | "always" | "reject") => void;
  safeStringify?: (value: unknown) => string;
  activeQuestion?: PendingQuestion | null;
  questionReplyBusy?: boolean;
  respondQuestion?: (requestID: string, answers: string[][]) => void;
  statusBar?: Partial<StatusBarOverrides>;
  notFoundMessage?: string | null;
  onOpenProviderAuth?: () => void;
  onRenameSession?: (sessionId: string, title: string) => Promise<void> | void;
  onDeleteSession?: (sessionId: string) => Promise<void> | void;
  onArchiveSession?: (sessionId: string, archived: boolean) => Promise<void> | void;
  onAccessibleTargetsChange?: (targets: OpenTarget[]) => void;
  /** 根据当前聚焦的会话渲染工作区设置，避免分屏时写入另一侧的草稿。 */
  settingsSlot?: (sessionId: string, close: () => void) => React.ReactNode;
  terminalOpen?: boolean;
  onTerminalOpenChange?: (open: boolean) => void;
  onSessionTabsChange?: (tabs: OpenSessionTab[]) => void;
};

function getSidebarInitialLoading(props: SessionPageSidebarProps) {
  if (props.workspaceSessionGroups.some((group) => group.sessions.length > 0)) {
    return false;
  }
  if (props.sidebarHydratedFromCache) return false;
  if (
    props.startupPhase !== "sessionIndexReady" &&
    props.startupPhase !== "firstSessionReady" &&
    props.startupPhase !== "ready"
  ) {
    return true;
  }
  return props.workspaceSessionGroups.some(
    (group) => group.status === "loading" || group.status === "idle",
  );
}

function sessionTitleForId(groups: WorkspaceSessionGroup[], id: string | null | undefined) {
  if (!id) return "";
  const sessionsById = new Map(groups.flatMap((group) => group.sessions.map((session) => [session.id, session] as const)));
  const match = sessionsById.get(id);
  return match ? getDisplaySessionTitle(match.title) : "";
}

function isTrackableAccessibleTarget(target: OpenTarget) {
  return isOpenableFileTarget(target) || isLocalhostBrowserTarget(target);
}

function absoluteWorkspacePath(root: string | null | undefined, value: string) {
  const target = value.trim();
  if (!target) return "";
  if (/^file:\/\//i.test(target)) {
    try {
      const pathname = new URL(target).pathname;
      return /^\/[a-zA-Z]:/.test(pathname) ? pathname.slice(1) : pathname;
    } catch {
      return target.replace(/^file:\/\//i, "");
    }
  }
  if (target.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(target)) return target;
  const cleanRoot = root?.trim().replace(/[/\\]+$/, "") ?? "";
  const cleanTarget = target.replace(/^[.][\\/]/, "");
  return cleanRoot ? `${cleanRoot}/${cleanTarget}` : cleanTarget;
}

function hiddenAccessibleTargetsStorageKey(workspaceId: string | null | undefined, sessionId: string | null | undefined) {
  if (!workspaceId || !sessionId) return null;
  return `jugglework.session.hiddenAccessibleTargets.v1:${workspaceId}:${sessionId}`;
}

function readHiddenAccessibleTargetIds(workspaceId: string | null | undefined, sessionId: string | null | undefined): Set<string> {
  const key = hiddenAccessibleTargetsStorageKey(workspaceId, sessionId);
  if (!key || typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === "string" && id.trim().length > 0));
  } catch {
    return new Set();
  }
}

function writeHiddenAccessibleTargetIds(workspaceId: string | null | undefined, sessionId: string | null | undefined, ids: Set<string>) {
  const key = hiddenAccessibleTargetsStorageKey(workspaceId, sessionId);
  if (!key || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(Array.from(ids)));
  } catch {
    // ignore storage failures
  }
}

function controlObjectArg(args: unknown) {
  return args && typeof args === "object" && !Array.isArray(args) ? args : null;
}

function controlStringArg(args: unknown, key: string) {
  const object = controlObjectArg(args);
  const value = object ? Reflect.get(object, key) : null;
  return typeof value === "string" ? value.trim() : "";
}

/** 会话正在执行的状态集合，用于在回合结束后刷新【文件】面板的变更列表 */
const ACTIVE_SESSION_STATUSES = new Set(["thinking", "responding", "compacting"]);

export function SessionPage(props: SessionPageProps) {
  // SessionSurface owns the media queries; rerender it to use the new scope
  // without remounting the editor or losing drafts and submitted tasks.
  useManagedProviderEpoch();
  const { config: shellConfig } = useShellConfig();
  const platform = usePlatform();
  const denAuth = useDenAuth();
  const workbenchWorkspaceId = useWorkbenchStore((state) => state.workspaceId);
  const workbenchPrimarySessionId = useWorkbenchStore((state) => state.primarySessionId);
  const workbenchTabs = useWorkbenchStore((state) => state.tabs);
  const workbenchSplitSessionId = useWorkbenchStore((state) => state.splitSessionId);
  const focusedWorkbenchPane = useWorkbenchStore((state) => props.embedded ? "primary" : state.focusedPane);
  const sessionTabs = workbenchWorkspaceId === props.selectedWorkspaceId ? workbenchTabs : EMPTY_SESSION_TABS;
  const splitSessionId = !props.embedded && workbenchWorkspaceId === props.selectedWorkspaceId ? workbenchSplitSessionId : null;
  const actionSessionId = props.embedded ? props.selectedSessionId : resolveWorkbenchActionSessionId({
    workspaceId: props.selectedWorkspaceId,
    selectedSessionId: props.selectedSessionId,
    workbenchWorkspaceId,
    primarySessionId: workbenchPrimarySessionId,
    splitSessionId,
    focusedPane: focusedWorkbenchPane,
    tabs: sessionTabs,
  });
  const sidebarOpen = useUiStateStore((state) => state.sidebarOpen);
  const setSidebarOpen = useUiStateStore((state) => state.setSidebarOpen);
  const voiceSidePanelOpen = useUiStateStore((state) => state.sidePanelState[GLOBAL_VOICE_SIDE_PANEL_KEY] === "voice");
  const setSidePanelState = useUiStateStore((state) => state.setSidePanelState);
  const toggleSidePanelState = useUiStateStore((state) => state.toggleSidePanelState);
  const openTab = usePanelTabStore((state) => state.openTab);
  const closeTab = usePanelTabStore((state) => state.closeTab);
  const selectTab = usePanelTabStore((state) => state.selectTab);
  const transcriptTargets = usePanelTabStore((state) => (
    actionSessionId ? state.transcriptArtifactTargets[actionSessionId] ?? EMPTY_TRANSCRIPT_TARGETS : EMPTY_TRANSCRIPT_TARGETS
  ));
  const browserOpenRevision = useRef(0);
  useLayoutEffect(() => () => { browserOpenRevision.current++; }, [actionSessionId, props.selectedWorkspaceId]);
  const [hiddenTargetRevision, setHiddenTargetRevision] = useState(0);
  const [, setExtensionStateVersion] = useState(0);
  const hiddenAccessibleTargetIds = useMemo(
    () => readHiddenAccessibleTargetIds(props.selectedWorkspaceId, actionSessionId),
    [actionSessionId, props.selectedWorkspaceId, hiddenTargetRevision],
  );
  const accessibleTargets = useMemo(
    () => transcriptTargets.filter((target) => isTrackableAccessibleTarget(target) && !hiddenAccessibleTargetIds.has(target.id)),
    [hiddenAccessibleTargetIds, transcriptTargets],
  );
  const artifactFileTargets = useMemo(() => accessibleTargets.filter(isCollectibleArtifactTarget), [accessibleTargets]);
  const artifactTargetCount = artifactFileTargets.length;
  const hasArtifactTargets = artifactTargetCount > 0;
  const isLocalWorkspace = props.selectedWorkspaceDisplay.workspaceType !== "remote";
  const gameProjectId = !props.embedded && isLocalWorkspace && isElectronRuntime()
    ? sessionGameProjectId(props.workspaces.find(item => item.id === props.selectedWorkspaceId)
        ?? props.sidebar.workspaceSessionGroups.find(group => group.workspace.id === props.selectedWorkspaceId)?.workspace)
    : undefined;
  const surfaceVisible = useSessionSurfaceVisible();
  const hyperFramesBridge = getHyperFramesSessionBridge();
  const pluginAvailability = useDesktopPluginAvailability();
  const workshopsEnabled = !props.embedded && isLocalWorkspace && !props.surface?.isRemoteWorkspace && !props.surface?.isSandboxWorkspace &&
    isElectronRuntime() && !!props.runtimeWorkspaceId && (!!props.juggleworkServerClient || pluginAvailability.localWorkshopSample);
  const workshops = useSessionWorkshops(workshopsEnabled ? props.runtimeWorkspaceId : null, actionSessionId);
  useEffect(() => {
    if (!actionSessionId || !surfaceVisible || workshops.loading || !props.runtimeWorkspaceId) return;
    const tabs = usePanelTabStore.getState().sessions[actionSessionId]?.tabs ?? [];
    for (const tab of tabs) {
      if (tab.type === "workshop" && !workshopForTab(workshops.panels, tab)) closeTab(actionSessionId, tab.id);
    }
  }, [actionSessionId, surfaceVisible, workshops.loading, props.runtimeWorkspaceId, workshops.panels, closeTab]);
  const installed = pluginAvailability.allows("hyperframes");
  const chatEnabled = installed && typeof window !== "undefined" && window.__JUGGLEWORK_ELECTRON__?.hyperframesChatEnabled === true;
  const hyperFramesScope = surfaceVisible ? resolveHyperFramesSessionScope({
    workspace: props.workspaces.find(workspace => workspace.id === props.selectedWorkspaceId),
    runtimeWorkspaceId: props.runtimeWorkspaceId,
    sessionId: focusedWorkbenchPane === "secondary" && splitSessionId ? splitSessionId : props.selectedSessionId,
    workspaceSessions: props.sidebar.workspaceSessionGroups.find(group => group.workspace.id === props.selectedWorkspaceId)?.sessions,
    embedded: props.embedded,
    isRemoteWorkspace: props.surface?.isRemoteWorkspace,
  }) : null;
  const { readiness: hyperFramesReady } = useHyperFramesCanaryReady(hyperFramesBridge, hyperFramesScope);
  const generationWorkspace = installed ? hyperFramesScope?.workspaceId : undefined;
  const generationSession = hyperFramesScope?.sessionId === actionSessionId ? hyperFramesScope?.sessionId : undefined;
  const generationScopeKey = generationWorkspace && generationSession ? JSON.stringify([generationWorkspace, generationSession]) : null;
  const generationEpoch = useRef<HyperFramesEpoch | null>(null);
  const [studioMode, setStudioMode] = useState(false);
  const [appliedShot, setAppliedShot] = useState<ShotTarget>();
  const [shotTarget, setShotTarget] = useState<ShotTarget | undefined>();
  const [editRequest, setEditRequest] = useState<{scope: string; serial: number} | null>(null);
  const [generatedPreview, setGeneratedPreview] = useState<({ scope: string; projectKey: string } &
    ({ value: StudioValue } | { video: Blob } | { pending: HyperFramesResult; failed: boolean })) | null>(null);
  useLayoutEffect(() => {
    generationEpoch.current = generationScopeKey ? new HyperFramesEpoch(generationScopeKey) : null;
    setGeneratedPreview(null);
    setShotTarget(undefined);
    setAppliedShot(undefined);
    setStudioMode(false);
    return () => { generationEpoch.current = null; };
  }, [generationScopeKey]);
  // Only the separate, explicit smoke-test entry can show a reference MP4.
  const canaryScopeKey = !chatEnabled && hyperFramesReady?.hasProject && !hyperFramesReady.canCreate && hyperFramesScope
    ? JSON.stringify([hyperFramesScope.workspaceId, hyperFramesScope.sessionId]) : null;
  const generatedScopeKey = generatedPreview && generatedPreview.scope === generationScopeKey
    ? generatedPreview.projectKey : null;
  const hyperFramesScopeKey = generatedScopeKey ?? canaryScopeKey;
  const hyperFramesLabel = generatedScopeKey && generatedPreview && !("video" in generatedPreview) ? t("hyperframes.title") : t("session.hyperframes_preview");
  const gameKey = gameProjectId && props.selectedSessionId && JSON.stringify([props.selectedWorkspaceId, gameProjectId, props.selectedSessionId]);
  const motionEnabled = pluginAvailability.allows("jugglemotion");
  const rootMotionId = motionEnabled && !props.embedded && isLocalWorkspace && isElectronRuntime()
    ? sessionMotionProjectId(props.workspaces.find(item => item.id === props.selectedWorkspaceId)
        ?? props.sidebar.workspaceSessionGroups.find(group => group.workspace.id === props.selectedWorkspaceId)?.workspace)
    : undefined;
  const sidePanelSessionId = actionSessionId ?? (rootMotionId ? `motion:${JSON.stringify([props.selectedWorkspaceId, rootMotionId])}` : null);
  const previewDesign=useDesignPreview(props.runtimeWorkspaceId,sidePanelSessionId);
  const activePanelTab = useActivePanelTab(sidePanelSessionId ?? "", props.runtimeWorkspaceId);
  const scopeKey = storyboardKey(props.selectedWorkspaceId ?? "", actionSessionId ?? "");
  const target = props.motionEditorTarget;
  const requestedId = target && target.workspaceId === props.selectedWorkspaceId && target.sessionId === actionSessionId
    ? target.projectId : undefined;
  const requested = requestedId === rootMotionId ? undefined : requestedId;
  const projects = useMemo(() => savedStoryboards(scopeKey), [scopeKey, requested]);
  const rootTab = rootMotionId && activePanelTab?.type === "motion" &&
    activePanelTab.projectKey === JSON.stringify([props.selectedWorkspaceId, rootMotionId]);
  const sessionProject = !(requestedId && requestedId === rootMotionId) && (!rootTab || requested) && motionEnabled && !props.embedded && isLocalWorkspace && isElectronRuntime() && actionSessionId
    ? requested ?? projects.find(id => activePanelTab?.type === "motion" &&
      activePanelTab.projectKey === JSON.stringify([props.selectedWorkspaceId, id])) ?? projects[0] : undefined;
  const motionId = sessionProject ?? rootMotionId;
  const motionKey = motionId && JSON.stringify([props.selectedWorkspaceId, motionId]);
  const sessionSidePanel = useUiStateStore((state) => sidePanelSessionId ? state.sidePanelState[sidePanelSessionId] ?? null : null);
  const canOpenTerminal = isLocalWorkspace && Boolean(actionSessionId && props.runtimeWorkspaceId) && isElectronRuntime();
  const activeSidePanel = voiceSidePanelOpen ? "voice" : sessionSidePanel;
  const panelRailActive = activeSidePanel === "panel";
  const filesRailActive = panelRailActive && activePanelTab?.type === "files";
  const voiceRailActive = activeSidePanel === "voice";
  const motionOpen = surfaceVisible && panelRailActive && activePanelTab?.type === "motion" && Boolean(motionKey && activePanelTab.projectKey === motionKey);
  const gameOpen = surfaceVisible && panelRailActive && activePanelTab?.type === "game" && Boolean(gameKey && activePanelTab.projectKey === gameKey);
  const workshopOpen = surfaceVisible && panelRailActive && workshopForTab(workshops.panels, activePanelTab);
  const { host: workshopHost, mount: mountWorkshopHost } = useWorkshopPanelHost();
  const [motionHost] = useState(() => typeof document === "undefined" ? null : document.createElement("div"));
  const mountMotionHost = useCallback((slot: HTMLDivElement | null) => {
    if (!slot || !motionHost) return;
    motionHost.className = "h-full min-h-0";
    slot.appendChild(motionHost);
  }, [motionHost]);
  const [gameHost] = useState(() => typeof document === "undefined" ? null : document.createElement("div"));
  const mountGameHost = useCallback((slot: HTMLDivElement | null) => {
    if (!slot || !gameHost) return;
    gameHost.className = "h-full min-h-0";
    slot.appendChild(gameHost);
  }, [gameHost]);
  const openFileInPanel = useFilesPanelStore((state) => state.openFile);
  const setFilesPanelFullscreen = useFilesPanelStore((state) => state.setFullscreen);
  const filesPanelFullscreen = useFilesPanelStore((state) => (
    sidePanelSessionId ? state.sessions[sidePanelSessionId]?.fullscreen ?? false : false
  ));
  const filesPanelExpanded = filesRailActive && filesPanelFullscreen && Boolean(sidePanelSessionId);
  const [expandedBrowserSession, setExpandedBrowserSession] = useState<string>();
  const browserPanelExpanded = panelRailActive && (activePanelTab?.type === "launcher" || activePanelTab?.type === "browser"
    || activePanelTab?.type === "design" || activePanelTab?.type === "terminal" || activePanelTab?.type === "extensions" || motionOpen || gameOpen || !!workshopOpen || (activePanelTab?.type === "hyperframes" && !!generatedScopeKey?.startsWith("generated:project:")))
    && !!sidePanelSessionId && expandedBrowserSession === sidePanelSessionId;
  useEffect(() => {
    if (!browserPanelExpanded) setExpandedBrowserSession(undefined);
  }, [browserPanelExpanded, sidePanelSessionId]);
  const selectedSessionBusy = actionSessionId
    ? ACTIVE_SESSION_STATUSES.has(props.sidebar.sessionStatusById[actionSessionId] ?? "")
    : false;
  // 全屏时面板改为覆盖层渲染，右侧分栏不再占位
  const sidePanelOpen = activeSidePanel !== null && !filesPanelExpanded && !browserPanelExpanded;
  const voiceExtension = useMemo(
    () => JUGGLEWORK_EXTENSION_CATALOG.find((entry) => getExtensionId(entry) === "jugglework-voice") ?? null,
    [],
  );
  const voiceExtensionEnabled = voiceExtension ? isJuggleWorkExtensionEnabled(voiceExtension) : false;
  const connectStatus = resolveJuggleWorkConnectStatus(
    denAuth.isSignedIn
      || (denAuth.status === "checking" && Boolean(readDenSettings().authToken?.trim())),
    props.statusBar?.juggleWorkConnectState,
  );
  // A failed/deferred config reload does not invalidate the running engine.
  // Only the short in-flight reload window blocks task submission.
  const taskReady = props.clientConnected && !props.statusBar?.loading && !props.statusBar?.reloadBusy;
  const connectReady = connectStatus?.state === "ready";
  const taskTone: ReadinessTone = taskReady
    ? "ready"
    : props.statusBar?.loading || props.statusBar?.reloadBusy
      ? "pending"
      : "unavailable";
  const connectTone: ReadinessTone = connectReady
    ? "ready"
    : connectStatus?.state === "checking" || denAuth.status === "checking"
      ? "pending"
      : "unavailable";
  const connectStatusLabel = connectStatus?.label ?? (denAuth.status === "checking" ? "Checking" : "Not ready");
  const showCloudSignIn = shellConfig.cloudSignin && !denAuth.isSignedIn && denAuth.status !== "checking";
  const openCloudSignIn = useCallback(() => {
    const baseUrl = readDenBootstrapConfig().baseUrl;
    // Label stays "Sign in"; opens the sign-up tab so new users aren't defaulted into sign-in.
    platform.openLink(buildDenAuthUrl(baseUrl, "sign-up"));
  }, [platform]);

  useReactRenderWatchdog("SessionPage", {
    selectedSessionId: props.selectedSessionId,
    selectedWorkspaceId: props.selectedWorkspaceId,
    clientConnected: props.clientConnected,
    startupPhase: props.startupPhase,
    hasSurface: Boolean(props.surface),
    workspaceCount: props.workspaces.length,
  });

  const [renameOpen, setRenameOpen] = useState(false);
  const [renameTitle, setRenameTitle] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [sidebarPreviewScope, setSidebarPreviewScope] = useState<TaskScope | null>(null);
  const [sidebarPreviewMotionDisabled, setSidebarPreviewMotionDisabled] = useState(false);
  const sidebarPreviewCloseTimerRef = useRef<number | null>(null);
  const sidebarPreviewMotionFrameRef = useRef<number | null>(null);
  const sidebarPreviewPointerInsideRef = useRef(false);
  const appSidebarPreview = useAppNavigationSidebarPreview();
  const [sessionActionId, setSessionActionId] = useState<string | null>(null);
  const syncWorkbench = useWorkbenchStore((state) => state.sync);
  const juggleWorkbenchTab = useWorkbenchStore((state) => state.openTab);
  const closeWorkbenchTab = useWorkbenchStore((state) => state.closeTab);
  const setWorkbenchSplit = useWorkbenchStore((state) => state.setSplit);
  const focusWorkbenchPane = useWorkbenchStore((state) => state.focusPane);
  useLayoutEffect(() => {
    if (!props.embedded) return;
    const { revision, workspaceId, workspaceTitle, primarySessionId, tabs, splitSessionId, focusedPane } = useWorkbenchStore.getState();
    // The embedded runtime owns the global control target temporarily; restore the
    // ordinary workspace's tabs/split/focus when returning to its retained surface.
    setWorkbenchSplit(null);
    return () => useWorkbenchStore.setState((current) => ({
      revision: Math.max(current.revision, revision) + 1,
      workspaceId, workspaceTitle, primarySessionId, tabs, splitSessionId, focusedPane,
    }));
  }, [props.embedded, setWorkbenchSplit]);
  const [conversationHistory, setConversationHistory] = useState(() => (
    createConversationTabHistory(props.selectedWorkspaceId, props.selectedSessionId)
  ));
  const [pendingConversationHistoryNavigation, setPendingConversationHistoryNavigation] = useState<PendingConversationHistoryNavigation | null>(null);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [createGroupLabel, setCreateGroupLabel] = useState("");
  const [createGroupWorkspaceId, setCreateGroupWorkspaceId] = useState<string | null>(null);
  const preserveSidePanelOnPanelOpenRef = useRef(false);
  const changeTerminalOpen = props.onTerminalOpenChange;
  useLayoutEffect(() => { changeTerminalOpen?.(false); }, [actionSessionId, props.runtimeWorkspaceId, changeTerminalOpen]);

  const setCurrentSidePanel = useCallback((panel: SidePanelItem | null) => {
    changeTerminalOpen?.(false);
    setSidePanelState(GLOBAL_VOICE_SIDE_PANEL_KEY, panel === "voice" ? "voice" : null);
    if (panel === "voice") return;
    setSidePanelState(sidePanelSessionId, panel);
  }, [sidePanelSessionId, setSidePanelState, changeTerminalOpen]);

  const prepareHyperFrames = chatEnabled && generationScopeKey && sidePanelSessionId === generationSession
    ? async (sessionId: string, turnId: string) => {
      const epoch = generationEpoch.current;
      if (sessionId !== generationSession || epoch?.key !== generationScopeKey) throw new Error(t("composer.hyperframes_generation_unavailable"));
      const context = await epoch.editContext().catch(() => { throw new Error(t("session.hyperframes_source_failed")); });
      if (epoch !== generationEpoch.current) throw new Error(t("composer.hyperframes_generation_unavailable"));
      return { context, start: () => epoch.start(turnId) };
    } : undefined;
  const openHyperFramesResult = useCallback(async (result: HyperFramesResult, auto: boolean, linked?: ShotTarget, pinned?: MotionComposition) => {
      const epoch = generationEpoch.current;
      if (!generationScopeKey || epoch?.key !== generationScopeKey || !generationSession || !generationWorkspace ||
          sidePanelSessionId !== generationSession) {
        if (!auto) toast.error(t("session.hyperframes_restore_failed"));
        return;
      }
      const current = epoch.open(result, auto, generationWorkspace, generationSession, !!pinned);
      if (!current) return;
      const active = () => generationEpoch.current === epoch && current();
      const { turnId, projectId, revision } = result;
      const project = result.kind === "hyperframes-project";
      const projectKey = project ? `generated:project:${projectId}` : `generated:${turnId}`;
      const show = () => {
        const old = usePanelTabStore.getState().sessions[generationSession]?.tabs.filter(tab => tab.type === "hyperframes" && tab.projectKey?.startsWith("generated:"));
        for (const tab of old ?? []) if (tab.id !== `hyperframes:${projectKey}`) closeTab(generationSession, tab.id);
        if (project && motionKey) {
          const target = linked ?? (auto ? shotTarget : undefined);
          const inFilm = target?.workspaceId === generationWorkspace && target.sessionId === generationSession;
          if (!auto) setShotTarget(linked);
          setStudioMode(!inFilm);
          const key = inFilm ? JSON.stringify([generationWorkspace, target.projectId]) : motionKey;
          const existing = usePanelTabStore.getState().sessions[generationSession]?.tabs.find(t => t.type === "motion" && t.projectKey === key);
          openTab(generationSession, existing ?? { id: `motion:${crypto.randomUUID()}`, type: "motion", label: t("jugglemotion.editor"), projectKey: key });
          setCurrentSidePanel("panel");
          return;
        }
        openTab(generationSession, { id: `hyperframes:${projectKey}`, type: "hyperframes", label: project ? t("hyperframes.title") : t("session.hyperframes_preview"), projectKey });
        setCurrentSidePanel("panel");
      };
      if (project && !auto) {
        setEditRequest(previous => ({ scope: generationScopeKey, serial: (previous?.serial ?? 0) + 1 }));
        setGeneratedPreview({ scope: generationScopeKey, projectKey, pending: result, failed: false });
        show();
      }
      try {
        const client = props.juggleworkServerClient;
        if (!project && !client) throw new Error('Missing workspace client');
        const preview = project
          ? { value: pinned ? await clipFrames(pinned) : await projectPreview({ workspaceId: generationWorkspace, sessionId: generationSession, turnId, projectId, revision }, active) }
          : { video: await verifiedVideo((await client!.downloadWorkspaceFile(generationWorkspace, result.path)).data, result) };
        if (!active()) return;
        setGeneratedPreview({ scope: generationScopeKey, projectKey, ...preview });
        if (auto || !project) show();
      } catch {
        if (active() && project && !auto) {
          if (linked) {
            setShotTarget(undefined);
            toast.error(t("session.hyperframes_project_failed"));
          }
          setGeneratedPreview({ scope: generationScopeKey, projectKey, pending: result, failed: true });
          return;
        }
        if (active()) toast.error(t(result.kind === "hyperframes-project" ? "session.hyperframes_project_failed" : "session.hyperframes_restore_failed"));
      }
    }, [generationScopeKey, generationSession, generationWorkspace, props.juggleworkServerClient, sidePanelSessionId, closeTab, openTab, setCurrentSidePanel, motionKey, shotTarget]);

  useEffect(() => {
    if (!generationScopeKey || !generationSession || !generationWorkspace) return;
    const sync = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      const epoch = generationEpoch.current;
      if (epoch?.key !== generationScopeKey || detail?.sessionId !== generationSession || detail.workspaceId !== generationWorkspace) return;
      const target = detail.current && { ...detail.current, sessionId: generationSession, workspaceId: generationWorkspace };
      epoch.restore(target ?? undefined);
      if (!generatedScopeKey?.startsWith('generated:project:')) return;
      if (!target) {
        closeTab(generationSession, `hyperframes:${generatedScopeKey}`);
        setGeneratedPreview(null);
        return;
      }
      const pending = { ...detail.current, kind: 'hyperframes-project' as const };
      const current = epoch.open(pending, false, generationWorkspace, generationSession);
      const active = () => generationEpoch.current === epoch && !!current?.();
      const base = {scope:generationScopeKey, projectKey:generatedScopeKey};
      setGeneratedPreview({...base, pending, failed:false});
      void projectPreview(target,active).then(value => {
        if (active()) setGeneratedPreview({...base,value});
      }).catch(() => { if (active()) setGeneratedPreview({...base,pending,failed:true}); });
    };
    window.addEventListener('hyperframes-history-sync', sync);
    return () => window.removeEventListener('hyperframes-history-sync', sync);
  }, [generationScopeKey, generationSession, generationWorkspace, generatedScopeKey, closeTab]);

  // Existing file entry points (including cloud documents) request the Files surface.
  // Route those requests to one Files tab without replacing any other tab.
  useLayoutEffect(() => {
    if (sessionSidePanel !== "files" || !sidePanelSessionId) return;
    const existing = usePanelTabStore.getState().sessions[sidePanelSessionId]?.tabs.find(tab => tab.type === "files");
    openTab(sidePanelSessionId, existing ?? { id: `files:${crypto.randomUUID()}`, type: "files", label: t("session_files.entry") });
    setCurrentSidePanel("panel");
  }, [sessionSidePanel, sidePanelSessionId, openTab, setCurrentSidePanel]);

  useLayoutEffect(() => {
    if (!props.terminalOpen) return;
    changeTerminalOpen?.(false);
    if (!canOpenTerminal || !actionSessionId) return;
    if (panelRailActive && activePanelTab?.type === "terminal") {
      closeTab(actionSessionId, activePanelTab.id);
      if (!usePanelTabStore.getState().sessions[actionSessionId]?.tabs.length) setCurrentSidePanel(null);
      return;
    }
    const existing = usePanelTabStore.getState().sessions[actionSessionId]?.tabs.find(tab => tab.type === "terminal");
    openTab(actionSessionId, existing ?? { id: `terminal:${crypto.randomUUID()}`, type: "terminal", label: t("terminal.title") });
    setCurrentSidePanel("panel");
  }, [props.terminalOpen, changeTerminalOpen, canOpenTerminal, actionSessionId, panelRailActive, activePanelTab, closeTab, openTab, setCurrentSidePanel]);

  useLayoutEffect(() => {
    const intent = props.animationIntent;
    if (!intent || !surfaceVisible || !generationScopeKey || !chatEnabled) return;
    props.onAnimationIntentConsumed?.();
    if (intent.workspaceId === generationWorkspace && intent.sessionId === generationSession) {
      setEditRequest(previous => ({ scope: generationScopeKey, serial: (previous?.serial ?? 0) + 1 }));
    }
  }, [props.animationIntent, props.onAnimationIntentConsumed, surfaceVisible, generationScopeKey, generationWorkspace, generationSession, chatEnabled]);

  useLayoutEffect(() => {
    const target = props.animationTarget;
    if (!target || !chatEnabled || !surfaceVisible || generationSession !== target.sessionId ||
        generationWorkspace !== target.workspaceId || sidePanelSessionId !== generationSession) return;
    setShotTarget(target.shot);
    props.onAnimationTargetChange?.(null);
    const { projectId, revision, turnId } = target;
    void openHyperFramesResult({ kind: "hyperframes-project", projectId, revision, turnId }, false, target.shot, target.kind === "html" ? target : undefined);
  }, [props.animationTarget, props.onAnimationTargetChange, chatEnabled, surfaceVisible, generationSession,
    generationWorkspace, sidePanelSessionId, openHyperFramesResult]);

  useEffect(() => {
    const target = props.motionEditorTarget;
    if (!surfaceVisible || !target || target.sessionId !== sidePanelSessionId || target.workspaceId !== props.selectedWorkspaceId || target.projectId !== motionId || !motionKey || !sidePanelSessionId) return;
    setStudioMode(false);
    setAppliedShot(target.shot);
    setShotTarget(undefined);
    const existing = usePanelTabStore.getState().sessions[sidePanelSessionId]?.tabs.find(tab => tab.type === "motion" && tab.projectKey === motionKey);
    openTab(sidePanelSessionId, existing ?? { id: `motion:${crypto.randomUUID()}`, type: "motion", label: t("jugglemotion.editor"), projectKey: motionKey });
    setCurrentSidePanel("panel");
    props.onMotionEditorTargetConsumed?.();
  }, [motionId, motionKey, openTab, props.motionEditorTarget, props.onMotionEditorTargetConsumed, props.selectedWorkspaceId, setCurrentSidePanel, sidePanelSessionId, surfaceVisible]);

  useEffect(() => window.__JUGGLEWORK_ELECTRON__?.fileWindow?.onOpenInPanel?.((file) => {
    props.sidebar.onOpenSession(file.workspaceId, file.sessionId);
    openFileInPanel(file.sessionId, { path: file.path, name: file.path.split("/").pop() ?? file.path });
    setSidePanelState(file.sessionId, "files");
  }), [props.sidebar.onOpenSession, openFileInPanel, setSidePanelState]);

  const toggleCurrentSidePanel = useCallback((panel: SidePanelItem) => {
    changeTerminalOpen?.(false);
    if (panel === "voice") {
      toggleSidePanelState(GLOBAL_VOICE_SIDE_PANEL_KEY, "voice");
      return;
    }
    setSidePanelState(GLOBAL_VOICE_SIDE_PANEL_KEY, null);
    toggleSidePanelState(sidePanelSessionId, panel);
  }, [sidePanelSessionId, setSidePanelState, toggleSidePanelState, changeTerminalOpen]);

  // When the agent calls a built-in browser tool, the main process opens
  // the WebContentsView and sends panel-opened; when hide_browser is called
  // it sends panel-closed. Without this listener the React UI never knows
  // the panel opened and doesn't render the unified panel chrome.
  useEffect(() => {
    if (!isElectronRuntime()) return;
    const browser = (window as Window).__JUGGLEWORK_ELECTRON__?.browser;
    if (!browser) return;
    const unsubOpen = browser.onPanelOpened?.(() => {
      if (preserveSidePanelOnPanelOpenRef.current) {
        preserveSidePanelOnPanelOpenRef.current = false;
        return;
      }
      setCurrentSidePanel("panel");
    });
    const unsubClose = browser.onPanelClosed?.(() => {
      if (!actionSessionId) return;
      const store = usePanelTabStore.getState();
      store.syncBrowserTabs(actionSessionId, [], null);
      if (panelRailActive && !usePanelTabStore.getState().sessions[actionSessionId]?.tabs.length) {
        setCurrentSidePanel(null);
      }
    });
    return () => { unsubOpen?.(); unsubClose?.(); };
  }, [actionSessionId, panelRailActive, setCurrentSidePanel]);
  const {
    leftSidebarResizing,
    leftSidebarWidth,
    startLeftSidebarResize,
  } = useWorkspaceShellLayout({ expandedRightWidth: 520 });
  const sidebarProviderStyle: CSSProperties & Record<"--sidebar-width", string> = {
    "--sidebar-width": `${leftSidebarWidth + APP_NAVIGATION_RAIL_WIDTH}px`,
    "--session-shell-top-inset": "44px",
  };
  const sidebarRailPreviewOpen = !props.embedded && shellConfig.sidebar && !sidebarOpen && sidebarPreviewScope !== null;
  const cancelSidebarPreviewClose = useCallback(() => {
    if (sidebarPreviewCloseTimerRef.current === null) return;
    window.clearTimeout(sidebarPreviewCloseTimerRef.current);
    sidebarPreviewCloseTimerRef.current = null;
  }, []);
  const keepSidebarPreviewMotionDisabledThroughPaint = useCallback(() => {
    setSidebarPreviewMotionDisabled(true);
    if (sidebarPreviewMotionFrameRef.current !== null) {
      window.cancelAnimationFrame(sidebarPreviewMotionFrameRef.current);
    }
    sidebarPreviewMotionFrameRef.current = window.requestAnimationFrame(() => {
      sidebarPreviewMotionFrameRef.current = window.requestAnimationFrame(() => {
        sidebarPreviewMotionFrameRef.current = null;
        setSidebarPreviewMotionDisabled(false);
      });
    });
  }, []);
  const scheduleSidebarPreviewClose = useCallback(() => {
    cancelSidebarPreviewClose();
    sidebarPreviewCloseTimerRef.current = window.setTimeout(() => {
      if (sidebarPreviewPointerInsideRef.current) {
        sidebarPreviewCloseTimerRef.current = null;
        return;
      }
      // Keep the off-canvas container transition disabled until the hidden
      // position has painted. This makes workspace previews appear/disappear
      // like Automation and Plugins instead of sliding horizontally.
      keepSidebarPreviewMotionDisabledThroughPaint();
      setSidebarPreviewScope(null);
      sidebarPreviewCloseTimerRef.current = null;
    }, 120);
  }, [cancelSidebarPreviewClose, keepSidebarPreviewMotionDisabledThroughPaint]);
  const handleSidebarPreviewMenuChange = useCallback((scope: TaskScope | null) => {
    if (scope) {
      cancelSidebarPreviewClose();
      appSidebarPreview.closePreview();
      setSidebarPreviewMotionDisabled(true);
      setSidebarPreviewScope(scope);
      return;
    }
    scheduleSidebarPreviewClose();
  }, [appSidebarPreview.closePreview, cancelSidebarPreviewClose, scheduleSidebarPreviewClose]);
  useLayoutEffect(() => {
    if (!appSidebarPreview.target) return;
    cancelSidebarPreviewClose();
    sidebarPreviewPointerInsideRef.current = false;
    keepSidebarPreviewMotionDisabledThroughPaint();
    setSidebarPreviewScope(null);
  }, [appSidebarPreview.target, cancelSidebarPreviewClose, keepSidebarPreviewMotionDisabledThroughPaint]);
  useLayoutEffect(() => {
    if (!appSidebarPreview.workspaceTarget) return;
    cancelSidebarPreviewClose();
    setSidebarPreviewMotionDisabled(true);
    setSidebarPreviewScope(appSidebarPreview.workspaceTarget);
  }, [appSidebarPreview.workspaceTarget, cancelSidebarPreviewClose]);
  useEffect(() => () => {
    cancelSidebarPreviewClose();
    if (sidebarPreviewMotionFrameRef.current !== null) {
      window.cancelAnimationFrame(sidebarPreviewMotionFrameRef.current);
    }
  }, [cancelSidebarPreviewClose]);
  useEffect(() => {
    if (!sidebarOpen) return;
    cancelSidebarPreviewClose();
    if (sidebarPreviewMotionFrameRef.current !== null) {
      window.cancelAnimationFrame(sidebarPreviewMotionFrameRef.current);
      sidebarPreviewMotionFrameRef.current = null;
    }
    sidebarPreviewPointerInsideRef.current = false;
    setSidebarPreviewMotionDisabled(false);
    setSidebarPreviewScope(null);
  }, [sidebarOpen, cancelSidebarPreviewClose]);
  useEffect(() => {
    props.onAccessibleTargetsChange?.(accessibleTargets);
  }, [accessibleTargets, props.onAccessibleTargetsChange]);
  const browserUrlForTarget = useCallback((target: OpenTarget) => {
    if (/^wss?:\/\//i.test(target.value)) return target.value.replace(/^ws:/i, "http:").replace(/^wss:/i, "https:");
    return target.value;
  }, []);
  const downloadOpenTarget = useCallback(async (target: Pick<OpenTarget, 'kind' | 'value' | 'name'>) => {
    if (target.kind !== "file" || !props.juggleworkServerClient || !props.runtimeWorkspaceId) {
      return;
    }

    const result = await props.juggleworkServerClient.downloadWorkspaceFile(props.runtimeWorkspaceId, target.value);
    const url = URL.createObjectURL(new Blob([result.data], { type: result.contentType ?? "application/octet-stream" }));
    const anchor = document.createElement("a");

    anchor.href = url;
    anchor.download = target.name;
    anchor.click();

    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [props.juggleworkServerClient, props.runtimeWorkspaceId]);
  const openTarget = useCallback((target: OpenTarget, options?: OpenTargetOptions, sourceSessionId?: string) => {
    // TIPS: 生成产物不抢占用户正在查看的文件；只有显式点击才打开文件 tab。
    if (target.kind === "file" && !allowsAutomaticFileOpen(options)) return;
    if (target.kind === "url" || target.preview === "browser") {
      const url = browserUrlForTarget(target);
      if (isElectronRuntime()) {
        setCurrentSidePanel("panel");
        void window.__JUGGLEWORK_ELECTRON__?.browser?.createTab?.(url);
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
      return;
    }
    if (options?.external && target.kind === "file" && props.selectedWorkspaceDisplay.workspaceType !== "remote") {
      const path = absoluteWorkspacePath(props.selectedWorkspaceRoot, target.value);
      if (path && isElectronRuntime()) {
        void (async () => {
          try {
            if (options.reveal) {
              await revealDesktopItemInDir(path);
            } else {
              const sessionId = sourceSessionId ?? actionSessionId;
              if (target.value.toLowerCase().endsWith(".docx") && sessionId && props.juggleworkServerClient && props.runtimeWorkspaceId) {
                const prepared = await props.juggleworkServerClient.prepareOfficeFile(props.runtimeWorkspaceId, sessionId, target.value, true);
                if (prepared.document) await window.__JUGGLEWORK_ELECTRON__?.office?.destroy(prepared.document.documentId);
                useFilesPanelStore.getState().setExternal(sessionId, target.value, true);
              }
              await openDesktopPath(path);
            }
          } catch (error) {
            toast.error(error instanceof Error ? error.message : t("office.open_failed"));
          }
        })();
      }
      return;
    }

    const sessionId = sourceSessionId ?? actionSessionId;

    // TIPS: 本地工作区的文件一律在【文件】面板里以文件标签打开（产物列表入口已并入该面板）；
    // 远程工作区仍走下载/系统打开的旧路径。
    if (target.kind === "file" && sessionId && props.selectedWorkspaceDisplay.workspaceType !== "remote") {
      openFileInPanel(sessionId, {
        path: target.value,
        name: target.name || target.value.split("/").pop() || target.value,
      });
      preserveSidePanelOnPanelOpenRef.current = true;
      setCurrentSidePanel("files");
      return;
    }

    if (!isCollectibleArtifactTarget(target)) {
      if (isOpenableFileTarget(target)) {
        if (props.selectedWorkspaceDisplay.workspaceType === "remote") {
          void downloadOpenTarget(target).catch(() => undefined);
        } else if (isElectronRuntime()) {
          void openDesktopPath(absoluteWorkspacePath(props.selectedWorkspaceRoot, target.value)).catch(() => undefined);
        }
      }
      return;
    }

    if (!sessionId) return;
    if (options?.auto && activePanelTab?.id === target.id) return;
    openTab(sessionId, {
      id: target.id,
      type: "artifact",
      label: target.name,
      preview: target.preview,
    });
    preserveSidePanelOnPanelOpenRef.current = true;
    setCurrentSidePanel("panel");
  }, [actionSessionId, activePanelTab?.id, browserUrlForTarget, downloadOpenTarget, openFileInPanel, openTab, props.selectedWorkspaceDisplay.workspaceType, props.selectedWorkspaceRoot, props.juggleworkServerClient, props.runtimeWorkspaceId, setCurrentSidePanel]);
  const closeRightPane = useCallback(() => {
    setCurrentSidePanel(null);
  }, [setCurrentSidePanel]);
  const openBrowserFromLauncher = async (launcherId: string, url: string) => {
    if (!actionSessionId) throw new Error("No active session");
    const revision = browserOpenRevision.current;
    const browser = window.__JUGGLEWORK_ELECTRON__?.browser;
    const context = {
      tabId: launcherId, workspaceId: props.runtimeWorkspaceId, sessionId: actionSessionId,
      local: isLocalWorkspace && props.surface?.isRemoteWorkspace !== true,
    };
    const created = /^file:/i.test(url)
      ? await browser?.openLocalPreview?.(url, context, true)
      : await browser?.createTab?.(url, launcherId);
    if (!created) throw new Error("Browser tab unavailable");
    try {
      const state = await browser?.getState?.();
      const tab = state?.tabs?.find(tab => tab.id === created.tabId);
      if (!tab) throw new Error("Browser tab unavailable");
      const store = usePanelTabStore.getState();
      if (revision !== browserOpenRevision.current || !store.sessions[actionSessionId]?.tabs.some(entry => entry.id === launcherId && entry.type === "launcher")) {
        void browser?.closeTab?.(created.tabId);
        return;
      }
      store.replaceLauncher(actionSessionId, launcherId, tab);
      if (usePanelTabStore.getState().sessions[actionSessionId]?.activeTabId === tab.id) await browser?.selectTab?.(tab.id);
    } catch (error) {
      void browser?.closeTab?.(created.tabId);
      throw error;
    }
  };
  const openBrowserUrlControlAction = useMemo<JuggleWorkControlAction>(() => ({
    id: "browser.open_url",
    label: "Open URL in built-in browser",
    description: "Create or select a JuggleWork built-in browser tab, navigate it to a URL, and return the CDP handle for browser automation.",
    sideEffect: "navigation",
    requiresArgs: true,
    args: [
      { name: "url", type: "string", required: true, description: "The website URL to open." },
      { name: "provider", type: "string", description: "Browser provider. Use builtin or auto. External is reserved for future support." },
    ],
    previewArgs: { url: "https://example.com", provider: "builtin" },
    disabled: !isElectronRuntime(),
    execute: async (args) => {
      const url = controlStringArg(args, "url");
      if (!url) return { ok: false, error: "Missing URL." };
      const provider = controlStringArg(args, "provider") || "builtin";
      if (provider !== "auto" && provider !== "builtin") {
        return { ok: false, error: `Browser provider is not available yet: ${provider}` };
      }
      setCurrentSidePanel("panel");
      return window.__JUGGLEWORK_ELECTRON__?.browser?.openUrl?.(url, provider);
    },
  }), [setCurrentSidePanel]);
  useControlAction(openBrowserUrlControlAction);
  const setBrowserProxyControlAction = useMemo<JuggleWorkControlAction>(() => ({
    id: "browser.set_proxy",
    label: "Set built-in browser proxy",
    description: "Route all built-in browser traffic through an HTTP/SOCKS proxy (e.g. to browse from another location). Applies to every built-in browser tab until cleared. Pass an empty proxy to restore system network settings.",
    sideEffect: "mutation",
    args: [
      { name: "proxy", type: "string", description: "Proxy URL like http://user:pass@host:8080 or socks5://host:1080, env:NAME to use the JUGGLEWORK_BROWSER_PROXY_NAME environment variable, or empty to clear." },
    ],
    previewArgs: { proxy: "env:DE" },
    disabled: !isElectronRuntime(),
    execute: async (args) => {
      const proxy = controlStringArg(args, "proxy") || "";
      const setProxy = window.__JUGGLEWORK_ELECTRON__?.browser?.setProxy;
      if (!setProxy) return { ok: false, error: "Built-in browser is not available." };
      return setProxy(proxy);
    },
  }), []);
  useControlAction(setBrowserProxyControlAction);
  const toggleBrowserFullscreen = () => setExpandedBrowserSession(browserPanelExpanded ? undefined : sidePanelSessionId ?? undefined);
  // TIPS: 全屏是覆盖层，没有系统级 Esc 行为可用；输入控件内的 Esc 留给编辑器自己处理。
  useEffect(() => {
    if (!filesPanelExpanded && !browserPanelExpanded) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.fullscreenElement) return;

      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;

      if (tag === "INPUT" || tag === "TEXTAREA" || target?.isContentEditable) return;

      event.preventDefault();
      if (browserPanelExpanded) setExpandedBrowserSession(undefined);
      else if (sidePanelSessionId) setFilesPanelFullscreen(sidePanelSessionId, false);
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [sidePanelSessionId, browserPanelExpanded, filesPanelExpanded, setFilesPanelFullscreen]);
  const openVoiceRailPane = useCallback(() => {
    toggleCurrentSidePanel("voice");
  }, [toggleCurrentSidePanel]);
  const removeAccessibleTarget = useCallback((target: OpenTarget) => {
    const nextHiddenIds = new Set(hiddenAccessibleTargetIds);
    nextHiddenIds.add(target.id);
    writeHiddenAccessibleTargetIds(props.selectedWorkspaceId, actionSessionId, nextHiddenIds);
    setHiddenTargetRevision((value) => value + 1);
    if (actionSessionId) {
      closeTab(actionSessionId, target.id);
    }
  }, [actionSessionId, closeTab, hiddenAccessibleTargetIds, props.selectedWorkspaceId]);
  useEffect(() => {
    const open = (event: Event) => {
      const requested = (event as CustomEvent<OpenTarget>).detail;
      const target = accessibleTargets.find((item) => item.id === requested?.id || item.value === requested?.value) ?? (
        requested?.kind && requested?.value ? requested : null
      );
      if (target) openTarget(target);
    };
    const hide = (event: Event) => {
      const requested = (event as CustomEvent<OpenTarget>).detail;
      const target = accessibleTargets.find((item) => item.id === requested?.id || item.value === requested?.value);
      if (target) removeAccessibleTarget(target);
    };
    window.addEventListener("jugglework-open-accessible-target", open);
    window.addEventListener("jugglework-hide-accessible-target", hide);
    return () => {
      window.removeEventListener("jugglework-open-accessible-target", open);
      window.removeEventListener("jugglework-hide-accessible-target", hide);
    };
  }, [accessibleTargets, openTarget, removeAccessibleTarget]);
  useEffect(() => {
    const handler = () => setCurrentSidePanel(null);
    window.addEventListener("jugglework-close-right-pane", handler);
    return () => window.removeEventListener("jugglework-close-right-pane", handler);
  }, [setCurrentSidePanel]);
  useEffect(() => {
    const refresh = () => setExtensionStateVersion((value) => value + 1);
    window.addEventListener(JUGGLEWORK_EXTENSION_STATE_CHANGED, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(JUGGLEWORK_EXTENSION_STATE_CHANGED, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  useEffect(() => {
    if (activeSidePanel === "voice" && !voiceExtensionEnabled) {
      setCurrentSidePanel(null);
    }
  }, [activeSidePanel, setCurrentSidePanel, voiceExtensionEnabled]);

  const openVoicePanelControlAction = useMemo<JuggleWorkControlAction | null>(() => (
    voiceExtensionEnabled ? {
      id: "voice.panel.open",
      label: "Open Voice Mode",
      description: "Open the sticky Voice Mode right-side panel.",
      effects: { data: "none", ui: "layout", external: false },
      sideEffect: "none",
      execute: () => {
        setCurrentSidePanel("voice");
        return { open: true };
      },
    } : null
  ), [setCurrentSidePanel, voiceExtensionEnabled]);
  useControlAction(openVoicePanelControlAction);

  const closeVoicePanelControlAction = useMemo<JuggleWorkControlAction | null>(() => (
    voiceExtensionEnabled && activeSidePanel === "voice" ? {
      id: "voice.panel.close",
      label: "Close Voice Mode",
      description: "Close the Voice Mode right-side panel.",
      effects: { data: "none", ui: "layout", external: false },
      sideEffect: "none",
      execute: () => {
        setCurrentSidePanel(null);
        return { open: false };
      },
    } : null
  ), [activeSidePanel, setCurrentSidePanel, voiceExtensionEnabled]);
  useControlAction(closeVoicePanelControlAction);
  const [showDelayedSessionLoadingState, setShowDelayedSessionLoadingState] = useState(false);

  const selectedSessionTitle = useMemo(
    () => sessionTitleForId(props.sidebar.workspaceSessionGroups, props.selectedSessionId),
    [props.selectedSessionId, props.sidebar.workspaceSessionGroups],
  );
  const workspaceName =
    props.selectedWorkspaceDisplay.displayName?.trim() ||
    props.selectedWorkspaceDisplay.name?.trim() ||
    t("session.workspace_fallback");
  // 会话头部的 git 分支信息：只有桌面端的本地工作区可读，远程工作区路径不在本机
  useEffect(() => {
    if (pendingConversationHistoryNavigation) {
      if (
        pendingConversationHistoryNavigation.history.workspaceId === props.selectedWorkspaceId &&
        pendingConversationHistoryNavigation.targetSessionId === props.selectedSessionId
      ) {
        setConversationHistory(pendingConversationHistoryNavigation.history);
        setPendingConversationHistoryNavigation(null);
        return;
      }
      if (
        pendingConversationHistoryNavigation.fromWorkspaceId === props.selectedWorkspaceId &&
        pendingConversationHistoryNavigation.fromSessionId === props.selectedSessionId
      ) {
        return;
      }
      setPendingConversationHistoryNavigation(null);
    }

    setConversationHistory((current) => syncConversationTabHistory(
      current,
      props.selectedWorkspaceId,
      props.selectedSessionId,
    ));
  }, [pendingConversationHistoryNavigation, props.selectedSessionId, props.selectedWorkspaceId]);
  useEffect(() => {
    if (!pendingConversationHistoryNavigation) return undefined;
    const id = window.setTimeout(() => {
      setPendingConversationHistoryNavigation((current) => current === pendingConversationHistoryNavigation ? null : current);
    }, 5000);
    return () => window.clearTimeout(id);
  }, [pendingConversationHistoryNavigation]);
  useEffect(() => {
    const workspaceGroup = props.sidebar.workspaceSessionGroups.find(
      (group) => group.workspace.id === props.selectedWorkspaceId,
    );
    syncWorkbench({
      workspaceId: props.selectedWorkspaceId,
      workspaceTitle: workspaceName,
      primarySessionId: props.selectedSessionId,
      sessionsKnown: workspaceGroup?.status === "ready",
      sessions: (workspaceGroup?.sessions ?? []).map((session) => ({
        workspaceId: props.selectedWorkspaceId,
        sessionId: session.id,
        title: getDisplaySessionTitle(session.title),
      })),
    });
  }, [
    props.selectedSessionId,
    props.selectedWorkspaceId,
    props.sidebar.workspaceSessionGroups,
    syncWorkbench,
    workspaceName,
  ]);
  useEffect(() => {
    props.onSessionTabsChange?.(sessionTabs);
  }, [sessionTabs, props.onSessionTabsChange]);
  const sessionActionTitle = useMemo(
    () => sessionTitleForId(props.sidebar.workspaceSessionGroups, sessionActionId),
    [props.sidebar.workspaceSessionGroups, sessionActionId],
  );
  const providerCount = props.hasUsableModel ? 1 : props.providerConnectedIds.length;
  const messageCountVisible = props.selectedSessionId ? 1 : 0;
  const showWorkspaceSetupEmptyState = props.workspaces.length === 0 && !props.selectedSessionId;
  const showStartupSkeleton =
    !props.selectedSessionId &&
    !props.clientConnected &&
    props.startupPhase !== "sessionIndexReady" &&
    props.startupPhase !== "firstSessionReady" &&
    props.startupPhase !== "ready";
  const showSessionLoadingState =
    Boolean(props.selectedSessionId) && props.sessionLoadingById(props.selectedSessionId) && !showWorkspaceSetupEmptyState;
  const sidebarInitialLoading = useMemo(() => getSidebarInitialLoading(props.sidebar), [props.sidebar]);
  // Derive the main-pane error from the same data the sidebar uses so the two
  // panes can never disagree. We check (in priority order):
  // 1. selectedWorkspaceError (errorsByWorkspaceId[selectedWorkspaceId])
  // 2. workspaceConnectionStateById[selectedWorkspaceId].message (covers test/recover paths)
  // 3. group.error from workspaceSessionGroups (the same source the sidebar reads)
  const selectedWorkspaceConnectionMessage = (() => {
    const state = props.sidebar.workspaceConnectionStateById[props.selectedWorkspaceId];
    if (state?.status === "error") return state.message?.trim() ?? "";
    return "";
  })();
  const selectedWorkspaceGroupError = (() => {
    const group = props.sidebar.workspaceSessionGroups.find(
      (item) => item.workspace.id === props.selectedWorkspaceId,
    );
    return group?.error?.trim() ?? "";
  })();
  const selectedWorkspaceErrorMessage =
    props.selectedWorkspaceError?.trim() ||
    selectedWorkspaceConnectionMessage ||
    selectedWorkspaceGroupError ||
    "";
  const showSelectedWorkspaceError = Boolean(selectedWorkspaceErrorMessage);
  // Redeployed cloud workers get a new URL; when the saved endpoint cannot be
  // reached at all, present the "update connection" prompt instead of a
  // generic remote-unavailable card.
  const selectedWorkspaceRebuilt =
    props.selectedWorkspaceDisplay.workspaceType === "remote" &&
    isRemoteWorkerUnreachableState(
      props.sidebar.workspaceConnectionStateById[props.selectedWorkspaceId],
    );
  const selectedWorkspaceErrorTitle = props.selectedWorkspaceDisplay.workspaceType === "remote"
    ? selectedWorkspaceRebuilt
      ? t("workspace_list.remote_worker_rebuilt_title")
      : "Remote workspace unavailable"
    : "OpenCode unavailable";

  const reactSessionBaseUrl = props.opencodeBaseUrl?.trim() ?? "";
  const reactSessionToken =
    props.juggleworkServerToken?.trim() ||
    props.juggleworkServerClient?.token?.trim() ||
    "";
  const canRenderReactSurface = Boolean(
    props.selectedSessionId &&
      props.runtimeWorkspaceId &&
      props.juggleworkServerClient &&
      reactSessionBaseUrl &&
      reactSessionToken &&
      props.surface,
  );
  const canRenderSplitSurface = Boolean(canRenderReactSurface && splitSessionId && splitSessionId !== props.selectedSessionId);
  const findButtonSessionId = actionSessionId;
  const canGoBackInConversationHistory = !pendingConversationHistoryNavigation && canNavigateSelectedConversationHistory(
    conversationHistory,
    props.selectedWorkspaceId,
    props.selectedSessionId,
    "back",
  );
  const canGoForwardInConversationHistory = !pendingConversationHistoryNavigation && canNavigateSelectedConversationHistory(
    conversationHistory,
    props.selectedWorkspaceId,
    props.selectedSessionId,
    "forward",
  );

  const openSessionTab = useCallback((workspaceId: string, sessionId: string) => {
    juggleWorkbenchTab({
      workspaceId,
      sessionId,
      title: sessionTitleForId(props.sidebar.workspaceSessionGroups, sessionId),
    });
    focusWorkbenchPane("primary");
    props.sidebar.onOpenSession(workspaceId, sessionId);
  }, [focusWorkbenchPane, juggleWorkbenchTab, props.sidebar]);

  const focusWorkbenchSessionControlAction = useMemo<JuggleWorkControlAction>(() => ({
    id: "workbench.session.focus",
    label: "Focus an open session",
    description: "Focus a session already visible in either split-screen pane, or reuse its existing tab without opening a duplicate.",
    effects: { data: "none", ui: "navigate", external: false },
    sideEffect: "navigation",
    requiresArgs: true,
    args: [{
      name: "sessionId",
      type: "string",
      required: true,
      description: "Session id from the JuggleWork context resources or conversation tabs.",
    }],
    execute: (args) => {
      if (!args || typeof args !== "object" || !("sessionId" in args) || typeof args.sessionId !== "string") {
        return { ok: false, error: "sessionId is required" };
      }
      const sessionId = args.sessionId.trim();
      if (!sessionId) return { ok: false, error: "sessionId is required" };
      if (sessionId === props.selectedSessionId) {
        focusWorkbenchPane("primary");
        return { ok: true, sessionId, reused: "primary-pane" };
      }
      if (sessionId === splitSessionId) {
        focusWorkbenchPane("secondary");
        return { ok: true, sessionId, reused: "secondary-pane" };
      }
      const tab = sessionTabs.find((entry) => entry.sessionId === sessionId);
      if (tab) {
        focusWorkbenchPane("primary");
        props.sidebar.onOpenSession(tab.workspaceId, tab.sessionId);
        return { ok: true, sessionId, reused: "tab" };
      }
      const workspace = props.sidebar.workspaceSessionGroups.find((group) => (
        group.sessions.some((session) => session.id === sessionId)
      ));
      if (!workspace) return { ok: false, error: `Session is unavailable: ${sessionId}` };
      openSessionTab(workspace.workspace.id, sessionId);
      return { ok: true, sessionId, reused: "new-tab" };
    },
  }), [
    focusWorkbenchPane,
    openSessionTab,
    props.selectedSessionId,
    props.sidebar,
    sessionTabs,
    splitSessionId,
  ]);
  useControlAction(focusWorkbenchSessionControlAction);

  const closeSessionTab = useCallback((sessionId: string) => {
    const nextTab = sessionTabs.find((tab) => tab.sessionId !== sessionId && tab.workspaceId === props.selectedWorkspaceId);
    closeWorkbenchTab(sessionId);
    setPendingConversationHistoryNavigation(null);
    setConversationHistory((current) => removeConversationHistoryEntry(current, props.selectedWorkspaceId, sessionId));
    if (sessionId !== props.selectedSessionId) return;

    if (nextTab) {
      props.sidebar.onOpenSession(nextTab.workspaceId, nextTab.sessionId);
      return;
    }
    props.sidebar.onSelectWorkspace(props.selectedWorkspaceId);
  }, [closeWorkbenchTab, props.selectedSessionId, props.selectedWorkspaceId, props.sidebar, sessionTabs]);

  const navigateConversationHistory = useCallback((direction: ConversationHistoryDirection) => {
    if (!canNavigateSelectedConversationHistory(
      conversationHistory,
      props.selectedWorkspaceId,
      props.selectedSessionId,
      direction,
    )) return;
    const next = navigateConversationTabHistory(conversationHistory, direction);
    if (!next.sessionId) return;
    setPendingConversationHistoryNavigation({
      history: next.history,
      fromWorkspaceId: props.selectedWorkspaceId,
      fromSessionId: props.selectedSessionId,
      targetSessionId: next.sessionId,
    });
    props.sidebar.onOpenSession(next.history.workspaceId, next.sessionId);
  }, [conversationHistory, props.selectedSessionId, props.selectedWorkspaceId, props.sidebar]);

  useEffect(() => {
    if (!showSessionLoadingState) {
      setShowDelayedSessionLoadingState(false);
      return;
    }
    const id = window.setTimeout(() => {
      setShowDelayedSessionLoadingState(true);
    }, 1000);
    return () => window.clearTimeout(id);
  }, [showSessionLoadingState]);

  useEffect(() => {
    setRenameOpen(false);
    setDeleteOpen(false);
    setRenameBusy(false);
    setDeleteBusy(false);
    setSessionActionId(null);
  }, [props.selectedSessionId]);

  const openRenameModal = (sessionId: string) => {
    if (!props.onRenameSession) return;
    setSessionActionId(sessionId);
    setRenameTitle(sessionTitleForId(props.sidebar.workspaceSessionGroups, sessionId));
    setRenameOpen(true);
  };

  const submitRename = async () => {
    const sessionId = sessionActionId;
    const nextTitle = renameTitle.trim();
    if (!sessionId || !props.onRenameSession || !nextTitle || nextTitle === sessionActionTitle.trim()) return;
    setRenameBusy(true);
    try {
      await props.onRenameSession(sessionId, nextTitle);
      setRenameOpen(false);
    } finally {
      setRenameBusy(false);
    }
  };

  const confirmDelete = async () => {
    const sessionId = sessionActionId;
    if (!sessionId || !props.onDeleteSession) return;
    setDeleteBusy(true);
    try {
      await props.onDeleteSession(sessionId);
      setDeleteOpen(false);
    } finally {
      setDeleteBusy(false);
    }
  };

  const useWorkspaceToolbar = !motionKey && !props.embedded && isElectronRuntime() && desktopHostPlatform() === "windows";
  const titleSession = useMemo(() => {
    if (!useWorkspaceToolbar || showWorkspaceSetupEmptyState || !props.selectedSessionId) return;
    for (const group of props.sidebar.workspaceSessionGroups) {
      const session = group.sessions.find(s => s.id === props.selectedSessionId);
      if (session) return session;
    }
  }, [useWorkspaceToolbar, showWorkspaceSetupEmptyState, props.selectedSessionId, props.sidebar.workspaceSessionGroups]);
  const archived = titleSession ? isSessionArchived(titleSession) : false;
  const openDeleteModal = (id: string) => {
    setSessionActionId(id);
    setDeleteOpen(true);
  };
  const heading = showWorkspaceSetupEmptyState ? t("session.create_or_connect_workspace") : selectedSessionTitle || t("session.default_title");
  const sessionTitle = (
    <>
        {!props.embedded && shellConfig.sidebar && !sidebarOpen ? (
          <span
            aria-hidden="true"
            className="absolute left-0 top-0 h-[var(--session-shell-top-inset)] w-[76px] mac:titlebar-drag"
            style={{ WebkitAppRegion: "drag" } as CSSProperties}
            data-session-collapsed-drag-region
          />
        ) : null}
        <div className="flex min-w-0 items-center gap-3 windows:max-md:min-w-9 windows:max-md:gap-1" data-session-topbar-title>
        {props.embedded && !sidebarOpen ? (
          <div
            className="flex shrink-0 items-center gap-0 mac:titlebar-no-drag"
            style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
            data-embedded-session-collapsed-controls
          >
            <Button
              variant="ghost"
              size="icon-sm"
              className="pointer-events-auto border-none mac:titlebar-no-drag"
              onClick={() => setSidebarOpen(true)}
              title={t("sidebar.expand")}
              aria-label={t("sidebar.expand")}
              data-embedded-session-sidebar-toggle
            >
              <PanelLeftIcon className="size-3.5 rtl:rotate-180" />
            </Button>
          </div>
        ) : null}
        {!props.embedded && shellConfig.sidebar ? <SidebarTrigger className="mac:hidden windows:md:hidden windows:titlebar-no-drag" /> : null}
        {!props.embedded && shellConfig.sidebar && !sidebarOpen ? (
          <div
            className="hidden shrink-0 items-center gap-0 mac:flex windows:md:flex mac:titlebar-no-drag"
            style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
            data-session-collapsed-sidebar-controls
          >
            <SidebarTrigger
              className="pointer-events-auto mac:titlebar-no-drag"
              style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
              data-session-collapsed-sidebar-toggle
            />
          </div>
        ) : null}
        <SessionReadiness task={taskTone} connect={connectTone} connectLabel={connectStatusLabel} />
        <h1 className="truncate text-[15px] font-semibold text-dls-text">
          {titleSession ? (
            <DropdownMenu key={titleSession.id}>
              <DropdownMenuTrigger className="flex max-w-full items-center gap-1 rounded-lg py-1 text-left hover:bg-dls-hover aria-expanded:bg-dls-hover windows:titlebar-no-drag">
                <span className="truncate">{heading}</span>
                <ChevronDown size={14} className="shrink-0 text-dls-secondary transition-transform in-aria-expanded:rotate-180" aria-hidden />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-56" sideOffset={6}>
                {props.onRenameSession && <DropdownMenuItem onClick={() => openRenameModal(titleSession.id)}><Pencil />{t("session.rename_title")}</DropdownMenuItem>}
                <DropdownMenuItem onClick={() => useSessionFindStore.getState().openFind({ sessionId: titleSession.id })}>
                  <TextSearch />{t("session.find_in_conversation")}<kbd className="ml-auto text-xs opacity-70">Ctrl+F</kbd>
                </DropdownMenuItem>
                {isLocalWorkspace && !archived && (
                  <DropdownMenuItem onClick={() => {
                    prepareWorkflowDraft(titleSession.id);
                    requestAnimationFrame(() => requestComposerFocus(titleSession.id, "control"));
                  }}>
                    <WorkflowRailIcon active={false} size={16} />提取为工作流
                  </DropdownMenuItem>
                )}
                {(props.onArchiveSession || props.onDeleteSession) && <DropdownMenuSeparator />}
                {props.onArchiveSession && <DropdownMenuItem onClick={() => void props.onArchiveSession?.(titleSession.id, !archived)}>
                  {archived ? <ArchiveRestore /> : <Archive />}
                  {archived ? t("session_management.unarchive_session") : t("session_management.archive_session")}
                </DropdownMenuItem>}
                {props.onDeleteSession && <DropdownMenuItem variant="destructive" onClick={() => openDeleteModal(titleSession.id)}><Trash2 />{t("session.delete")}</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : heading}
        </h1>
        {props.embedded && props.juggleworkServerClient && props.runtimeWorkspaceId && props.selectedSessionId ? (
          <AutomationSessionStatus
            client={props.juggleworkServerClient}
            workspaceId={props.runtimeWorkspaceId}
            sessionId={props.selectedSessionId}
            showBadge={false}
          />
        ) : null}
        <SessionWorkspaceLabel name={props.embedded ? undefined : workspaceName} root={props.selectedWorkspaceDisplay.workspaceType === "remote" ? undefined : props.selectedWorkspaceRoot} />
        {props.busyHint ? (
          <span className="hidden text-[12px] text-dls-secondary lg:inline">
            {props.busyHint}
          </span>
        ) : null}
      </div>

    </>
  );

  const findActive = useSessionFindStore(state => useWorkspaceToolbar && state.open && state.sessionId === findButtonSessionId);
  const addToolsTab = () => {
    if (!sidePanelSessionId) return;
    openTab(sidePanelSessionId, { id: `launcher:${crypto.randomUUID()}`, type: "launcher", label: t("session.tools_new_tab") });
    if (!panelRailActive) setCurrentSidePanel("panel");
  };
  const toolsPanelActive = panelRailActive;
  const toolsToggle = <Button variant="ghost" size="icon-sm" className="shrink-0 rounded-xl mac:titlebar-no-drag aria-pressed:bg-primary/10"
    aria-label={t("session.tools_panel")} title={t("session.tools_panel")} aria-pressed={toolsPanelActive}
    onClick={toolsPanelActive ? closeRightPane : () => setCurrentSidePanel("panel")} data-session-tools-toggle><PanelRight size={17} aria-hidden /></Button>;
  const findTools = findButtonSessionId ? [{ label: t("session.find_in_conversation"), icon: TextSearch, run: () => useSessionFindStore.getState().openFind({ sessionId: findButtonSessionId }), shortcut: "Ctrl+F", pressed: findActive }] : [];
  const workspaceTools = [
    ...findTools,
  ];
  const moreTools = [
    ...(voiceExtensionEnabled ? [{ label: t("session.voice_tool"), icon: Mic2, run: openVoiceRailPane, pressed: voiceRailActive }] : []),
    ...(showCloudSignIn ? [{ label: t("den.signin_title"), icon: Cloud, run: openCloudSignIn, pressed: false }] : []),
  ];
  const toolButtonClass = "rounded-xl hover:bg-muted hover:text-foreground aria-pressed:bg-primary/10 aria-pressed:text-primary";
  const workspaceActions = useWorkspaceToolbar && (
    <div className={cn("flex h-12 shrink-0 items-center justify-end gap-1 bg-dls-surface px-4 text-gray-10", sidePanelOpen && "h-auto min-h-12 flex-wrap py-2")} data-workspace-tools>
      {(sidePanelOpen ? [...workspaceTools, ...moreTools] : workspaceTools).map((tool) => (
        <Tooltip key={tool.label}>
          <TooltipTrigger delay={350} render={
            <Button variant="ghost" size="icon-sm" aria-label={tool.label} onClick={tool.run}
              aria-pressed={tool.pressed} className={cn(toolButtonClass, "shrink-0")}>
              <tool.icon size={17} aria-hidden />
            </Button>
          } />
          <TooltipContent side="bottom" sideOffset={8}>{tool.label}{"shortcut" in tool && typeof tool.shortcut === "string" && ` (${tool.shortcut})`}</TooltipContent>
        </Tooltip>
      ))}
      {!sidePanelOpen && moreTools.length > 0 && <DropdownMenu>
        <Tooltip>
          <TooltipTrigger delay={350} render={
            <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" />}
              aria-label={t("navigation.more")} className={cn(toolButtonClass, "aria-expanded:bg-muted", moreTools.some(tool => tool.pressed) && "bg-primary/10 text-primary")}>
              <Ellipsis size={17} aria-hidden />
            </DropdownMenuTrigger>
          } />
          <TooltipContent side="bottom" sideOffset={8}>{t("navigation.more")}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent side="bottom" align="end" sideOffset={8} className="w-56">
          {moreTools.map(tool => (
            <DropdownMenuItem key={tool.label} onClick={tool.run} className={cn(tool.pressed && "bg-primary/10 text-primary")}>
              <tool.icon aria-hidden />{tool.label}
              <span className="ml-auto flex items-center gap-2">
                {"shortcut" in tool && typeof tool.shortcut === "string" && <kbd className="text-xs opacity-70">{tool.shortcut}</kbd>}
                {tool.pressed && <Check size={15} aria-hidden />}
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>}
      {sidePanelSessionId && toolsToggle}
    </div>
  );

  const filesContent = sidePanelSessionId ? <FilesPanel
    sessionId={sidePanelSessionId}
    workshops={workshopsEnabled ? workshops : undefined}
    showFullscreenButton={false}
    client={props.juggleworkServerClient}
    workspaceId={props.runtimeWorkspaceId}
    workspaceRoot={props.selectedWorkspaceRoot}
    opencodeBaseUrl={reactSessionBaseUrl}
    opencodeToken={reactSessionToken}
    busy={selectedSessionBusy}
    isRemoteWorkspace={!isLocalWorkspace}
  /> : null;
  useEffect(() => {
    if (!motionOpen || !sidePanelSessionId) return;
    const tabs = usePanelTabStore.getState().sessions[sidePanelSessionId]?.tabs ?? [];
    for (const tab of tabs) {
      if (tab.type === "hyperframes" && tab.projectKey?.startsWith("generated:project:")) closeTab(sidePanelSessionId, tab.id);
    }
  }, [motionOpen, sidePanelSessionId, closeTab, generatedScopeKey]);
  const renderStudio = () => {
          if (generatedScopeKey && generatedPreview && 'pending' in generatedPreview) return (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-sm" role="status">
              <HyperFramesIcon className="size-10" />
              <strong>{t("hyperframes.title")}</strong>
              {generatedPreview.failed ? <>
                <p>{t('session.hyperframes_project_failed')}</p>
                <button type="button" className="rounded-lg bg-gray-3 px-3 py-2" onClick={() => void openHyperFramesResult(generatedPreview.pending, false)}>{t('session.hyperframes_retry')}</button>
              </> : t('session.hyperframes_loading')}
            </div>
          );
          if (generatedScopeKey && generatedPreview && !('pending' in generatedPreview)) return "value" in generatedPreview
            ? <HyperFramesStudio value={generatedPreview.value} expanded={browserPanelExpanded} initial={shotTarget}
                onEdit={chatEnabled && generationScopeKey ? () => {
                  setExpandedBrowserSession(undefined);
                  setEditRequest(previous => ({ scope: generationScopeKey, serial: (previous?.serial ?? 0) + 1 }));
                } : undefined}
                onApplied={shot => {
                  if (!sidePanelSessionId) return;
                  if (shot.workspaceId !== props.selectedWorkspaceId || shot.sessionId !== generationSession) {
                    if (shotTarget?.key === shot.key && props.onReturnToShot) {
                      props.onReturnToShot(shot);
                      props.sidebar.onOpenSession(shot.workspaceId, shot.sessionId);
                    }
                    return;
                  }
                  setStudioMode(false);
                  setShotTarget(undefined);
                  setAppliedShot(shot);
                  const { projectId } = shot;
                  const projectKey = JSON.stringify([props.selectedWorkspaceId, projectId]);
                  const tabs = usePanelTabStore.getState().sessions[sidePanelSessionId]?.tabs;
                  openTab(sidePanelSessionId, tabs?.find(tab => tab.type === "motion" && tab.projectKey === projectKey)
                    ?? { id: `motion:${crypto.randomUUID()}`, type: "motion", label: t("jugglemotion.editor"), projectKey });
                }}
                client={motionEnabled ? props.juggleworkServerClient : null} workspaces={props.workspaces} />
            : <GeneratedHyperFramesPreview key={generatedScopeKey} video={generatedPreview.video} />;
    return null;
  };
  const browserSidePanel = sidePanelSessionId ? (
    <SidePanel
      key={sidePanelSessionId}
      sessionId={sidePanelSessionId}
      client={props.juggleworkServerClient}
      workspaceId={props.runtimeWorkspaceId}
      workspaceRoot={props.selectedWorkspaceRoot}
      isRemoteWorkspace={props.surface?.isRemoteWorkspace ?? false}
      hyperFramesScopeKey={hyperFramesScopeKey}
      workshopMenu={workshopOpen && props.runtimeWorkspaceId && <WorkshopProjectMenu item={workshopOpen}
        workspace={props.runtimeWorkspaceId} session={sidePanelSessionId} />}
      onClose={closeRightPane}
      fullscreen={filesPanelExpanded || browserPanelExpanded}
      onToggleFullscreen={filesRailActive
        ? () => setFilesPanelFullscreen(sidePanelSessionId, !filesPanelExpanded)
        : toggleBrowserFullscreen}
      onNewTab={addToolsTab}
      renderTool={(tab) => {
        const closeTool = () => {
          closeTab(sidePanelSessionId, tab.id);
          if (!usePanelTabStore.getState().sessions[sidePanelSessionId]?.tabs.length) closeRightPane();
        };
        if (tab.type === "design") return surfaceVisible ? <DesignPanelHost tab={tab} /> : null;
        if (tab.type === "files") return <div className="min-h-0 flex-1 overflow-hidden">{filesContent}</div>;
        if (tab.type === "workshop") {
          if (!surfaceVisible || !panelRailActive) return null;
          if (!workshopForTab(workshops.panels, tab)) return null;
          return <div className="min-h-0 min-w-0 flex-1 overflow-hidden" ref={mountWorkshopHost} />;
        }
        if (tab.type === "terminal") return canOpenTerminal && actionSessionId && <div className="min-h-0 flex-1 overflow-hidden"><TerminalDock
          workspaceId={props.runtimeWorkspaceId ?? ""}
          sessionId={actionSessionId}
          isRemoteWorkspace={false}
        /></div>;
        if (tab.type === "extensions") return <div className="min-h-0 flex-1 overflow-y-auto">{actionSessionId && props.settingsSlot?.(actionSessionId, closeTool)}</div>;
        if (tab.type === "motion") return motionOpen ? <div className="min-h-0 flex-1 overflow-hidden" ref={mountMotionHost} /> : null;
        if (tab.type === "game") return gameOpen ? <div className="min-h-0 flex-1 overflow-hidden" ref={mountGameHost} /> : null;
        if (tab.type === "hyperframes") {
          if (!panelRailActive || !hyperFramesScopeKey || tab.projectKey !== hyperFramesScopeKey) return null;
          if (generatedScopeKey) return renderStudio();
          return hyperFramesBridge && hyperFramesScope ? <SessionHyperFramesPanel bridge={hyperFramesBridge} {...hyperFramesScope} /> : null;
        }
        return null;
      }}
      renderLauncher={(tabId, empty) => {
        const ensureLauncher = () => {
          if (!empty ||
            usePanelTabStore.getState().sessions[sidePanelSessionId]?.tabs.some(tab => tab.id === tabId)) return;
          openTab(sidePanelSessionId, { id: tabId, type: "launcher", label: t("session.tools_new_tab") });
        };
        const replace = (type: "files" | "extensions" | "terminal" | "motion" | "game" | "hyperframes", label: string, projectKey?: string) => {
          ensureLauncher();
          const id = type === "hyperframes" ? `hyperframes:${projectKey}` : tabId;
          usePanelTabStore.getState().replaceLauncher(sidePanelSessionId, tabId, { id, type, label, projectKey });
        };
        return <ToolsLauncher
          onDesignPreview={previewDesign ? async()=>{
            if(await previewDesign() && !empty && usePanelTabStore.getState().sessions[sidePanelSessionId]?.tabs.some(tab=>tab.id===tabId&&tab.type==='launcher'))closeTab(sidePanelSessionId,tabId);
          }:undefined}
          onOpenUrl={actionSessionId && isElectronRuntime() && window.__JUGGLEWORK_ELECTRON__?.browser?.createTab ? url => {
            ensureLauncher();
            return openBrowserFromLauncher(tabId, url);
          } : undefined}
          allowLocalHtml={Boolean(props.runtimeWorkspaceId) && isLocalWorkspace && props.surface?.isRemoteWorkspace !== true}
          onFiles={isLocalWorkspace ? () => replace("files", t("session_files.entry")) : undefined}
          onTerminal={canOpenTerminal ? () => replace("terminal", t("terminal.title")) : undefined}
          onExtensions={props.settingsSlot && actionSessionId ? () => replace("extensions", t("extensions.title")) : props.onOpenSettings}
          onMotion={motionKey ? () => replace("motion", t("jugglemotion.editor"), motionKey) : undefined}
          onGame={gameKey ? () => replace("game", t("jugglegame.try_template"), gameKey) : undefined}
          workshops={workshops.tools(tabId)}
          hyperFramesLabel={hyperFramesLabel}
          onHyperFrames={motionKey && generatedScopeKey?.startsWith("generated:project:") ? undefined : hyperFramesScopeKey ? () => replace("hyperframes", hyperFramesLabel, hyperFramesScopeKey) : undefined}
        />;
      }}
    />
  ) : null;

  const sessionActions = (
      <div
        className={cn(
          "flex shrink-0 items-center gap-1.5 text-gray-10 windows:max-md:gap-0 mac:titlebar-no-drag",
          "windows:mr-[138px]",
        )}
        style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
        data-session-topbar-actions
      >
        {findButtonSessionId ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="rounded-xl text-gray-10 transition-colors hover:bg-muted hover:text-foreground mac:titlebar-no-drag"
                  aria-label="Find in conversation"
                  onClick={() => useSessionFindStore.getState().openFind({ sessionId: findButtonSessionId })}
                >
                  <TextSearch size={17} />
                </Button>
              }
            />
            <TooltipContent>Find in conversation ({useWorkspaceToolbar ? "Ctrl+F" : "⌘F"})</TooltipContent>
          </Tooltip>
        ) : null}
        {showCloudSignIn ? (
          <Button
            variant="secondary"
            size="sm"
            className="windows:max-md:size-8 windows:max-md:px-0 mac:titlebar-no-drag"
            onClick={openCloudSignIn}
            title={t("den.signin_title")}
            aria-label={t("den.signin_title")}
          >
            <Cloud className="size-3.5" />
            <span className="windows:max-md:hidden">{t("den.signin_button")}</span>
          </Button>
        ) : null}
        <div className="mx-0.5 hidden h-4 w-px bg-border sm:block mac:hidden windows:max-md:hidden" aria-hidden="true" />
        {voiceExtensionEnabled ? (
          <Button
            variant="ghost"
            size="icon-sm"
            className={cn(
              "rounded-xl transition-colors hover:bg-muted hover:text-foreground mac:titlebar-no-drag",
              voiceRailActive && "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary",
            )}
            onClick={openVoiceRailPane}
            title="Voice Mode"
            aria-label="Voice Mode"
            aria-pressed={voiceRailActive}
          >
            <Mic2 size={17} />
          </Button>
        ) : null}
        {sidePanelSessionId && toolsToggle}
      </div>
  );

  const sessionTopBar = (
    <header
      className={cn(
        "z-10 flex h-[var(--session-shell-top-inset)] min-h-[var(--session-shell-top-inset)] shrink-0 items-center justify-between border-b border-dls-border/70 bg-dls-sidebar px-4 md:px-6 mac:titlebar-drag",
        useWorkspaceToolbar ? "windows:pr-[138px]" : "windows:pr-0",
        !props.embedded && !shellConfig.sidebar && "windows:pl-[var(--workspace-brand-end,76px)]",
        !props.embedded && shellConfig.sidebar && "windows:max-md:pl-[var(--workspace-brand-end,76px)]",
        !props.embedded && shellConfig.sidebar && !sidebarOpen && "mac:pl-[76px] windows:pl-[var(--workspace-brand-end,76px)]",
      )}
      style={{ WebkitAppRegion: "drag" } as CSSProperties}
      data-session-shell-topbar
    >
      {sessionTitle}
      {!useWorkspaceToolbar && sessionActions}
    </header>
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-dls-sidebar text-dls-text" data-session-shell-chrome>
      <SidebarProvider
        open={!props.embedded && sidebarOpen}
        onOpenChange={props.embedded ? undefined : setSidebarOpen}
        className={cn(
          "relative min-h-0 flex-1 bg-dls-sidebar",
          leftSidebarResizing &&
            "**:data-[slot=sidebar-container]:transition-none **:data-[slot=sidebar-gap]:transition-none",
          !shellConfig.sidebar && "**:data-[slot=sidebar-container]:hidden **:data-[slot=sidebar-gap]:hidden",
        )}
        style={sidebarProviderStyle}
      >
        {!props.embedded ? <AppSidebar
          workspaceSessionGroups={props.sidebar.workspaceSessionGroups}
          selectedWorkspaceId={props.sidebar.selectedWorkspaceId}
          developerMode={props.sidebar.developerMode}
          selectedSessionId={props.sidebar.selectedSessionId}
          visibleSessionIds={splitSessionId ? [props.sidebar.selectedSessionId, splitSessionId].filter(Boolean) as string[] : undefined}
          showInitialLoading={sidebarInitialLoading}
          showSessionActions={Boolean(props.onRenameSession || props.onDeleteSession || props.onArchiveSession)}
          sessionStatusById={props.sidebar.sessionStatusById}
          connectingWorkspaceId={props.sidebar.connectingWorkspaceId}
          workspaceConnectionStateById={props.sidebar.workspaceConnectionStateById}
          newTaskDisabled={props.sidebar.newTaskDisabled}
          isTaskCreationPending={props.sidebar.isTaskCreationPending}
          onSelectWorkspace={props.sidebar.onSelectWorkspace}
          onExpandWorkspace={props.sidebar.onExpandWorkspace}
          onOpenSession={openSessionTab}
          onPrefetchSession={props.sidebar.onPrefetchSession}
          onCreateTaskInWorkspace={props.sidebar.onCreateTaskInWorkspace}
          onOpenRenameSession={props.onRenameSession ? openRenameModal : undefined}
          onOpenDeleteSession={props.onDeleteSession ? openDeleteModal : undefined}
          onArchiveSession={props.onArchiveSession ? (sessionId, archived) => {
            void props.onArchiveSession?.(sessionId, archived);
          } : undefined}
          onOpenCreateGroupModal={(workspaceId) => {
            setCreateGroupWorkspaceId(workspaceId);
            setCreateGroupLabel("");
            setCreateGroupOpen(true);
          }}
          onOpenRenameWorkspace={props.sidebar.onOpenRenameWorkspace}
          onShareWorkspace={props.sidebar.onShareWorkspace}
          onRevealWorkspace={props.sidebar.onRevealWorkspace}
          onRecoverWorkspace={props.sidebar.onRecoverWorkspace}
          onTestWorkspaceConnection={props.sidebar.onTestWorkspaceConnection}
          onEditWorkspaceConnection={props.sidebar.onEditWorkspaceConnection}
          onForgetWorkspace={props.sidebar.onForgetWorkspace}
          onOpenCreateWorkspace={props.sidebar.onOpenCreateWorkspace}
          onOpenCreateLocalWorkspace={props.sidebar.onOpenCreateLocalWorkspace}
          onOpenConnectRemoteWorkspace={props.sidebar.onOpenConnectRemoteWorkspace}
          onOpenTaskSearch={props.sidebar.onOpenTaskSearch}
          onOpenAccount={props.sidebar.onOpenAccount}
          onOpenHome={props.sidebar.onOpenHome}
          onOpenApps={props.sidebar.onOpenApps}
          onOpenChat={props.sidebar.onOpenChat}
          onOpenReviews={props.sidebar.onOpenReviews}
          onOpenSettings={props.onOpenSettings}
          onReorderWorkspaces={props.sidebar.onReorderWorkspaces}
          onStartResize={startLeftSidebarResize}
          railPreviewActive={sidebarRailPreviewOpen}
          railPreviewMotionDisabled={sidebarPreviewMotionDisabled}
          previewTaskScope={sidebarRailPreviewOpen ? sidebarPreviewScope ?? undefined : undefined}
          onRailPreviewEnter={() => {
            sidebarPreviewPointerInsideRef.current = true;
            cancelSidebarPreviewClose();
            appSidebarPreview.onPreviewEnter();
          }}
          onRailPreviewLeave={() => {
            sidebarPreviewPointerInsideRef.current = false;
            scheduleSidebarPreviewClose();
            appSidebarPreview.onPreviewLeave();
          }}
        /> : null}
        {!props.embedded && shellConfig.sidebar && !sidebarOpen ? (
          <div
            className="absolute inset-y-0 left-0 z-40 w-12 overflow-hidden mac:titlebar-no-drag"
            data-session-rail-preview-trigger
          >
            <AppNavigationRail
              workspaceId={props.sidebar.selectedWorkspaceId}
              homeActive
              onOpenTaskSearch={props.sidebar.onOpenTaskSearch}
              onOpenCreateWorkspace={props.sidebar.onOpenCreateWorkspace}
              onOpenAccount={props.sidebar.onOpenAccount}
              onOpenHome={props.sidebar.onOpenHome}
              onOpenApps={props.sidebar.onOpenApps}
              onOpenChat={props.sidebar.onOpenChat}
              onOpenReviews={props.sidebar.onOpenReviews}
              onOpenSettings={props.onOpenSettings}
              onPreviewMenuChange={handleSidebarPreviewMenuChange}
            />
          </div>
        ) : null}
        {!props.embedded && shellConfig.sidebar && sidebarOpen ? (
          <>
            <span
              aria-hidden="true"
              className="absolute left-12 top-0 z-20 hidden h-[var(--session-shell-top-inset)] w-[calc(var(--sidebar-width)-7rem)] mac:block windows:md:block mac:titlebar-drag"
              style={{ WebkitAppRegion: "drag" } as CSSProperties}
              data-session-expanded-drag-region
            />
            <div
              className="pointer-events-auto absolute left-[calc(var(--sidebar-width)-2rem)] top-1.5 z-30 hidden items-center gap-0 mac:flex windows:md:flex mac:titlebar-no-drag"
              style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
              data-session-sidebar-controls
            >
              <SidebarTrigger
                className="pointer-events-auto mac:titlebar-no-drag"
                style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
                data-session-sidebar-toggle
              />
            </div>
          </>
        ) : null}
        <SidebarInset className="min-h-0 overflow-hidden bg-dls-sidebar md:peer-data-[state=expanded]:before:absolute md:peer-data-[state=expanded]:before:left-0 md:peer-data-[state=expanded]:before:top-2 md:peer-data-[state=expanded]:before:z-20 md:peer-data-[state=expanded]:before:h-7 md:peer-data-[state=expanded]:before:w-px md:peer-data-[state=expanded]:before:bg-dls-border md:peer-data-[state=expanded]:before:content-['']">
          {sessionTopBar}
          <div
            className={cn(
              "relative mb-1.5 mr-1.5 flex min-h-0 flex-1 overflow-hidden border border-dls-border bg-background shadow-[0_1px_2px_rgba(0,0,0,0.04)]",
              props.embedded && (sidebarOpen
                ? "rounded-l-none rounded-r-[18px] border-l-0"
                : "rounded-[18px]"),
              !props.embedded && (shellConfig.sidebar && sidebarOpen
                ? "ml-1.5 rounded-[18px] md:ml-0 md:rounded-l-none md:rounded-r-[18px] md:border-l-0"
                : "ml-[52px] rounded-[18px]"),
            )}
            data-session-work-surface
          >
          {!props.embedded && shellConfig.sidebar && sidebarOpen ? (
            <span
              aria-hidden="true"
              className="absolute -inset-y-px left-0 z-30 hidden w-px bg-dls-border md:block"
              data-session-content-divider
            />
          ) : null}
          <ResizablePanelGroup
            orientation="horizontal"
            className="min-h-0 flex-1"
          >
             <ResizablePanel minSize={sidePanelOpen ? "30%" : "360px"} className="min-w-0">
              <main className={cn("flex h-full min-w-0 flex-col overflow-hidden", useWorkspaceToolbar && "[--session-message-top:0px]")}>
                {workspaceActions}
          <ResizablePanelGroup orientation="vertical" className="min-h-0 flex-1 overflow-hidden">
            <ResizablePanel minSize="180px" className="min-h-0">
            <div className="relative h-full min-w-0 overflow-hidden bg-dls-surface mac:bg-dls-surface/85 mac:backdrop-blur-2xl mac:backdrop-saturate-150">
              {showStartupSkeleton ? (
                <div className="px-6 py-14" role="status" aria-live="polite">
                  <div className="mx-auto max-w-2xl space-y-6">
                    <div className="space-y-2">
                      <div className="h-4 w-32 animate-pulse rounded-full bg-dls-hover/80" />
                      <div className="h-3 w-64 animate-pulse rounded-full bg-dls-hover/60" />
                    </div>
                    <div className="space-y-3">
                      {STARTUP_SKELETON_ROWS.map((row) => (
                        <div key={row.id} className="rounded-2xl border border-dls-border bg-dls-hover/40 p-4">
                          <div
                            className="mb-3 h-3 animate-pulse rounded-full bg-dls-hover/80"
                            style={{ width: row.titleWidth }}
                          />
                          <div className="space-y-2">
                            <div className="h-2.5 animate-pulse rounded-full bg-dls-hover/70" />
                            <div
                              className="h-2.5 animate-pulse rounded-full bg-dls-hover/60"
                              style={{ width: row.bodyWidth }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : null}

              {showDelayedSessionLoadingState ? (
                <div className="px-6 py-16">
                  <div
                    className="mx-auto flex max-w-[320px] flex-col items-center gap-3 text-center"
                    role="status"
                    aria-live="polite"
                  >
                    <OwDotTicker size="md" />
                    <div className="text-[12px] leading-5 text-dls-secondary">
                      {t("session.loading_detail")}
                    </div>
                  </div>
                </div>
              ) : null}

              {!showDelayedSessionLoadingState && canRenderReactSurface ? (
                <div className="flex h-full min-h-0 flex-col">
                  {!props.embedded && sessionTabs.length > 0 ? (
                    <div className="hidden h-10 shrink-0 items-center gap-1 border-b border-border bg-background/80 px-2 mac:backdrop-blur-xl">
                      <div className="flex shrink-0 items-center gap-0.5 pr-1" role="group" aria-label="Conversation history controls">
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                className="rounded-lg text-dls-secondary transition-colors hover:bg-dls-hover hover:text-dls-text disabled:opacity-40"
                                aria-label="Back in conversation history"
                                title="Back in conversation history"
                                data-conversation-history-control="back"
                                disabled={!canGoBackInConversationHistory}
                                onClick={() => navigateConversationHistory("back")}
                              >
                                <ArrowLeft size={14} />
                              </Button>
                            }
                          />
                          <TooltipContent>Back in conversation history</TooltipContent>
                        </Tooltip>
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                className="rounded-lg text-dls-secondary transition-colors hover:bg-dls-hover hover:text-dls-text disabled:opacity-40"
                                aria-label="Forward in conversation history"
                                title="Forward in conversation history"
                                data-conversation-history-control="forward"
                                disabled={!canGoForwardInConversationHistory}
                                onClick={() => navigateConversationHistory("forward")}
                              >
                                <ArrowRight size={14} />
                              </Button>
                            }
                          />
                          <TooltipContent>Forward in conversation history</TooltipContent>
                        </Tooltip>
                      </div>
                      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                        {sessionTabs.map((tab) => {
                          const title = sessionTitleForId(props.sidebar.workspaceSessionGroups, tab.sessionId) || t("session.default_title");
                          const active = tab.sessionId === props.selectedSessionId;
                          const split = tab.sessionId === splitSessionId;
                          return (
                            <div
                              key={tab.sessionId}
                              data-session-tab-id={tab.sessionId}
                              data-session-tab-active={active ? "true" : undefined}
                              className={cn(
                                "group flex max-w-56 shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-xs transition-colors",
                                active
                                  ? "border-border bg-dls-surface text-dls-text"
                                  : "border-transparent text-dls-secondary hover:bg-dls-hover hover:text-dls-text",
                                split && "border-primary/30 bg-primary/10 text-primary",
                              )}
                            >
                              <button
                                type="button"
                                className="min-w-0 flex-1 truncate text-left"
                                onClick={() => openSessionTab(tab.workspaceId, tab.sessionId)}
                                title={title}
                              >
                                {title}
                              </button>
                              <button
                                type="button"
                                className="rounded p-0.5 text-dls-secondary hover:bg-dls-hover hover:text-dls-text disabled:pointer-events-none disabled:opacity-40"
                                onClick={() => setWorkbenchSplit(split ? null : tab.sessionId)}
                                disabled={active}
                                title={split ? "Close split" : "Open in split view"}
                                aria-label={split ? "Close split" : "Open in split view"}
                              >
                                <Columns2 size={13} />
                              </button>
                              <button
                                type="button"
                                className="rounded p-0.5 text-dls-secondary opacity-80 hover:bg-dls-hover hover:text-dls-text group-hover:opacity-100"
                                onClick={() => closeSessionTab(tab.sessionId)}
                                title="Close tab"
                                aria-label="Close tab"
                              >
                                <X size={13} />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                  <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
                    <div
                      className={cn("min-h-0 min-w-0 flex-1", canRenderSplitSurface && "lg:border-r lg:border-border")}
                      data-workbench-pane="primary"
                      data-workbench-pane-focused={focusedWorkbenchPane === "primary" ? "true" : undefined}
                      onPointerDown={() => focusWorkbenchPane("primary")}
                      onFocusCapture={() => focusWorkbenchPane("primary")}
                    >
                      <SessionSurface
                        // Spread `surface` first so the explicit per-workspace
                        // routing props below CAN'T be silently overridden by
                        // anything that leaks into `surface`. SessionSurface's
                        // server target (client/workspaceId/sessionId/opencodeBaseUrl/juggleworkToken)
                        // must come from the resolved workspace endpoint passed by
                        // SessionRoute, not from anything in `surface`.
                        {...props.surface!}
                        {...(props.surface!.resolveSessionModelProps?.(props.selectedSessionId!) ?? {})}
                        {...(props.surface!.resolveSessionAgentProps?.(props.selectedSessionId!) ?? {})}
                         client={props.juggleworkServerClient!}
                          workshopsEnabled={workshopsEnabled && surfaceVisible}
                         environmentClient={props.environmentClient}
                        workspaceId={props.runtimeWorkspaceId!}
                        sessionId={props.selectedSessionId!}
                        isControlTarget={focusedWorkbenchPane === "primary"}
                        computerUseKind={props.computerUseKind}
                        hyperFramesModeAvailable={hyperFramesReady?.canCreate && hyperFramesScope?.sessionId === props.selectedSessionId}
                         hyperFramesEditRequest={generationSession === props.selectedSessionId && editRequest?.scope === generationScopeKey ? editRequest?.serial : undefined}
                         prepareHyperFrames={generationSession === props.selectedSessionId ? prepareHyperFrames : undefined}
                        onHyperFramesResult={generationSession === props.selectedSessionId ? openHyperFramesResult : undefined}
                        opencodeBaseUrl={reactSessionBaseUrl}
                        juggleworkToken={reactSessionToken}
                        activePermission={props.activePermission}
                        permissionReplyBusy={props.permissionReplyBusy}
                        respondPermission={props.respondPermission}
                        activeQuestion={props.activeQuestion}
                        questionReplyBusy={props.questionReplyBusy}
                        respondQuestion={props.respondQuestion}
                        safeStringify={props.safeStringify}
                        onOpenTarget={openTarget}
                        quickNavigationLeftOffset={8}
                      />
                    </div>
                    {canRenderSplitSurface ? (
                      <div
                        className="min-h-0 min-w-0 flex-1 border-t border-border lg:border-t-0"
                        data-workbench-pane="secondary"
                        data-workbench-pane-focused={focusedWorkbenchPane === "secondary" ? "true" : undefined}
                        onPointerDown={() => focusWorkbenchPane("secondary")}
                        onFocusCapture={() => focusWorkbenchPane("secondary")}
                      >
                        <SessionSurface
                          {...props.surface!}
                          {...(props.surface!.resolveSessionModelProps?.(splitSessionId!) ?? {})}
                          {...(props.surface!.resolveSessionAgentProps?.(splitSessionId!) ?? {})}
                           client={props.juggleworkServerClient!}
                            workshopsEnabled={workshopsEnabled && surfaceVisible}
                           environmentClient={props.environmentClient}
                          workspaceId={props.runtimeWorkspaceId!}
                          sessionId={splitSessionId!}
                          isControlTarget={focusedWorkbenchPane === "secondary"}
                          computerUseKind={props.computerUseKind}
                          hyperFramesModeAvailable={hyperFramesReady?.canCreate && hyperFramesScope?.sessionId === splitSessionId}
                           hyperFramesEditRequest={generationSession === splitSessionId && editRequest?.scope === generationScopeKey ? editRequest?.serial : undefined}
                           prepareHyperFrames={generationSession === splitSessionId ? prepareHyperFrames : undefined}
                          onHyperFramesResult={generationSession === splitSessionId ? openHyperFramesResult : undefined}
                          opencodeBaseUrl={reactSessionBaseUrl}
                          juggleworkToken={reactSessionToken}
                          onOpenTarget={openTarget}
                          quickNavigationLeftOffset={8}
                        />
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {!showDelayedSessionLoadingState && !canRenderReactSurface && !showStartupSkeleton ? (
                <div className={`mx-auto h-full max-w-[800px] overflow-y-auto px-6 ${showWorkspaceSetupEmptyState ? "pt-20" : "pt-10"}`}>
                  {props.notFoundMessage ? (
                    <div className="px-6 py-16 text-center">
                      <div className="mx-auto max-w-md rounded-2xl border border-dls-border bg-dls-card px-5 py-6 shadow-[var(--dls-card-shadow)]">
                        <h3 className="text-base font-medium text-dls-text">Workspace or session not found</h3>
                        <p className="mt-2 text-sm leading-6 text-dls-secondary">{props.notFoundMessage}</p>
                      </div>
                    </div>
                  ) : showWorkspaceSetupEmptyState ? (
                    <div className="space-y-6 px-6 text-center">
                      {!props.embedded && isLocalWorkspace && (!props.selectedWorkspaceId || props.computerUseKind === "desktop") && (
                        <DesktopChatComputerUse key={props.selectedWorkspaceId} />
                      )}
                      <div className="mx-auto flex size-16 items-center justify-center rounded-3xl border border-dls-border bg-dls-hover">
                        <Zap className="text-dls-secondary" />
                      </div>
                      <div className="space-y-2">
                        <h3 className="text-xl font-medium">{t("session.create_or_connect_workspace")}</h3>
                        <p className="mx-auto max-w-sm text-sm text-dls-secondary">
                          {t("workspace.empty_state_body")}
                        </p>
                      </div>
                      <div className="flex justify-center">
                        <Button onClick={() => props.sidebar.onOpenCreateWorkspace()}>{t("workspace.create_workspace")}</Button>
                      </div>
                    </div>
                  ) : showSelectedWorkspaceError ? (
                    <div className="px-6 py-16">
                      <div className="mx-auto max-w-lg rounded-2xl border border-red-7/35 bg-red-1/40 p-5 text-left shadow-[var(--dls-card-shadow)]">
                        <div className="text-sm font-medium text-red-11">{selectedWorkspaceErrorTitle}</div>
                        <p className="mt-2 whitespace-pre-wrap wrap-anywhere text-sm leading-6 text-red-11/90">
                          {selectedWorkspaceRebuilt
                            ? t("workspace_list.remote_worker_rebuilt_hint")
                            : selectedWorkspaceErrorMessage}
                        </p>
                        <div className="mt-4 flex flex-wrap gap-2">
                          {selectedWorkspaceRebuilt ? (
                            <Button
                              size="sm"
                              onClick={() => props.sidebar.onEditWorkspaceConnection(props.selectedWorkspaceId)}
                            >
                              {t("workspace_list.update_connection")}
                            </Button>
                          ) : null}
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => props.sidebar.onCreateTaskInWorkspace(props.selectedWorkspaceId)}
                          >
                            Retry
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void Promise.resolve(props.sidebar.onTestWorkspaceConnection(props.selectedWorkspaceId))}
                          >
                            {t("workspace_list.test_connection")}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => props.sidebar.onEditWorkspaceConnection(props.selectedWorkspaceId)}
                          >
                            {t("workspace_list.edit_connection")}
                          </Button>
                          {props.sidebar.workspaceConnectionStateById[props.selectedWorkspaceId]?.status === "error" ? (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => void Promise.resolve(props.sidebar.onRecoverWorkspace(props.selectedWorkspaceId))}
                            >
                              {t("workspace_list.recover")}
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  ) : props.selectedSessionId ? (
                    <div className="px-6 py-16 text-center text-sm text-dls-secondary">
                      {t("session.loading_detail")}
                    </div>
                  ) : (
                    <div className="flex flex-1 items-center justify-center px-6 py-16">
                      <div className="w-full max-w-md space-y-6">
                        {props.computerUseKind === 'desktop' && <DesktopChatComputerUse key={props.selectedWorkspaceId} />}
                        <div className="space-y-1 text-center">
                          <h2 className="text-lg font-semibold text-dls-text">
                            {providerCount === 0
                              ? t("session.connect_model_to_start")
                              : t("session.select_or_create_session")}
                          </h2>
                          <p className="text-xs text-dls-secondary">
                            {providerCount === 0
                              ? t("session.new_session_provider_hint")
                              : t("session.new_session_starter_hint")}
                          </p>
                        </div>
                        <div className="space-y-2">
                          {providerCount === 0 ? (
                            <button
                              type="button"
                              className="flex w-full items-start gap-3 rounded-xl border border-blue-7/50 bg-blue-2/40 p-3.5 text-left transition-colors hover:bg-blue-3/50"
                              onClick={() => props.onOpenProviderAuth?.()}
                            >
                              <Zap className="mt-0.5 size-5 shrink-0 text-blue-10" />
                              <div>
                                <div className="text-[13px] font-medium text-dls-text">{t("session.new_session_connect_provider_title")}</div>
                                <div className="mt-0.5 text-[11px] text-dls-secondary">
                                  {t("session.new_session_connect_provider_desc")}
                                </div>
                              </div>
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="flex w-full items-start gap-3 rounded-xl border border-dls-border bg-dls-surface p-3.5 text-left transition-colors hover:bg-dls-hover"
                            onClick={() => {
                              props.sidebar.onCreateTaskWithPrompt?.(
                                props.selectedWorkspaceId,
                                t("session.new_session_csv_prompt"),
                              );
                            }}
                          >
                            <img src="https://cdn.simpleicons.org/googlesheets" alt="" width={20} height={20} className="mt-0.5 shrink-0" />
                            <div>
                              <div className="text-[13px] font-medium text-dls-text">{t("session.new_session_csv_title")}</div>
                              <div className="mt-0.5 text-[11px] text-dls-secondary">{t("session.new_session_csv_desc")}</div>
                            </div>
                          </button>
                          <button
                            type="button"
                            className="flex w-full items-start gap-3 rounded-xl border border-dls-border bg-dls-surface p-3.5 text-left transition-colors hover:bg-dls-hover"
                            onClick={() => {
                              props.sidebar.onCreateTaskWithPrompt?.(
                                props.selectedWorkspaceId,
                                t("session.new_session_browser_prompt"),
                              );
                            }}
                          >
                            <img src={resolveExtensionIconSrc("/jugglework-logo.png")} alt="" width={20} height={20} className="mt-0.5 shrink-0" />
                            <div>
                              <div className="text-[13px] font-medium text-dls-text">{t("session.new_session_browser_title")}</div>
                              <div className="mt-0.5 text-[11px] text-dls-secondary">{t("session.new_session_browser_desc")}</div>
                            </div>
                          </button>
                          <button
                            type="button"
                            className="flex w-full items-start gap-3 rounded-xl border border-dls-border bg-dls-surface p-3.5 text-left transition-colors hover:bg-dls-hover"
                            onClick={() => {
                              props.onOpenSettings?.();
                            }}
                          >
                            <img src="https://cdn.simpleicons.org/hackthebox" alt="" width={20} height={20} className="mt-0.5 shrink-0" />
                            <div>
                              <div className="text-[13px] font-medium text-dls-text">{t("session.new_session_extension_title")}</div>
                              <div className="mt-0.5 text-[11px] text-dls-secondary">{t("session.new_session_extension_desc")}</div>
                            </div>
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ) : null}
            </div>
            </ResizablePanel>
          </ResizablePanelGroup>

              </main>
            </ResizablePanel>
              {sidePanelOpen ? (
              <>
                 <ResizableHandle withHandle className="hidden lg:flex" />
                 <ResizablePanel
                   id="session-tools"
                   defaultSize="50%"
                   minSize="25%"
                  maxSize="70%"
                  className="min-h-0 overflow-hidden lg:flex lg:flex-col"
                >
                   {activeSidePanel === "voice" ? (
                    <VoicePanel
                      client={props.juggleworkServerClient}
                      workspaceId={props.runtimeWorkspaceId}
                      sessionId={actionSessionId}
                      onClose={closeRightPane}
                    />
                    ) : panelRailActive ? browserSidePanel : null}
                </ResizablePanel>
              </>
            ) : null}
          </ResizablePanelGroup>
          </div>
        </SidebarInset>
         {filesPanelExpanded || browserPanelExpanded ? (
          // TIPS: 全屏是圆角工作区内的覆盖层而不是真窗口全屏。侧栏展开时，
          // 覆盖层从完整的本地工作区侧栏右边开始；侧栏收起时才从应用导航栏
          // 右边开始，避免展开文件时遮住用户当前可见的工作区和会话列表。
          // macOS 顶部是 hiddenInset 系统标题栏：面板头部本身就是拖拽区，
          // 头部里的按钮单独标 titlebar-no-drag，仍可正常点击。
          <div
            className={cn(
              "absolute bottom-1.5 right-1.5 top-11 z-40 flex flex-col overflow-hidden rounded-[18px] border border-dls-border bg-background shadow-[0_1px_2px_rgba(0,0,0,0.04)] mac:titlebar-no-drag",
              browserPanelExpanded && "rounded-tl-none",
            )}
            style={props.embedded
              ? { left: 0 }
              : shellConfig.sidebar && sidebarOpen
                ? { left: "var(--sidebar-width)" }
                : { left: `${APP_NAVIGATION_RAIL_WIDTH + 4}px` }}
            data-files-fullscreen-surface={filesPanelExpanded ? "" : undefined}
            data-browser-fullscreen-surface={browserPanelExpanded ? "" : undefined}
          >
            <div className="flex min-h-0 flex-1 flex-col">
               {browserSidePanel}
            </div>
          </div>
        ) : null}
        {workshopOpen && workshopHost && sidePanelSessionId && createPortal(
          <SessionWorkshopPanel key={workshopOpen.id} item={workshopOpen} sample={workshops.sample} client={props.juggleworkServerClient} sessionId={sidePanelSessionId}
            workspaceId={props.runtimeWorkspaceId} workspaceRoot={props.selectedWorkspaceRoot}
            baseUrl={reactSessionBaseUrl} token={reactSessionToken} />, workshopHost,
        )}
        {motionOpen && motionId && motionHost && createPortal(
           <>
           {projects.length > 0 && (rootMotionId || projects.length > 1) && <select
             className="mx-3 my-1 max-w-full bg-transparent text-sm" aria-label="选择分镜工程"
             value={motionId} onChange={event => {
               if (!sidePanelSessionId) return;
               const projectKey = JSON.stringify([props.selectedWorkspaceId, event.currentTarget.value]);
               const tabs = usePanelTabStore.getState().sessions[sidePanelSessionId]?.tabs;
               openTab(sidePanelSessionId, tabs?.find(tab => tab.type === "motion" && tab.projectKey === projectKey)
                 ?? { id: `motion:${crypto.randomUUID()}`, type: "motion", label: t("jugglemotion.editor"), projectKey });
             }}>
             {rootMotionId && <option value={rootMotionId}>工作区工程</option>}
             {projects.map((id, i) => <option key={id} value={id}>分镜 {projects.length - i} · {id.slice(0, 8)}</option>)}
           </select>}
           {studioMode && generatedScopeKey?.startsWith("generated:project:") ?
             <div className="flex h-full min-h-0 flex-col">
               <button className="self-start px-3 py-1 text-sm" onClick={() => { setStudioMode(false); setShotTarget(undefined); }}>← 返回分镜</button>
               <div className="min-h-0 flex-1">{renderStudio()}</div>
             </div> :
           <WorkspaceMotionPanel sessionId={actionSessionId ?? undefined} scope={sessionProject}
             editing={shotTarget?.projectId === motionId ? shotTarget : undefined}
             onFinish={() => setShotTarget(undefined)}
             onStandalone={() => { setStudioMode(true); setShotTarget(undefined); }} key={JSON.stringify([activePanelTab?.id, motionKey, props.runtimeWorkspaceId, sidePanelSessionId])}
             sessionBusy={selectedSessionBusy} expanded={browserPanelExpanded}
            initialScene={appliedShot?.projectId === motionId ? appliedShot.sceneId : undefined}
            animation={chatEnabled && generatedScopeKey && generatedPreview && "value" in generatedPreview ? generatedPreview.value : undefined}
            onCreateAnimation={chatEnabled && generationScopeKey ? async (sceneId, revision) => {
              const epoch = generationEpoch.current;
              const host = window.__JUGGLEWORK_ELECTRON__ as { ensureHyperframesRuntime?: () => Promise<boolean> };
              if (!await host.ensureHyperframesRuntime?.().catch(() => false)) {
                toast.error(t("composer.hyperframes_install_failed"));
                return;
              }
              if (generationEpoch.current !== epoch) return;
              setExpandedBrowserSession(undefined);
              setGeneratedPreview(null);
              setShotTarget({ workspaceId: props.selectedWorkspaceId!, sessionId: sidePanelSessionId!, key: sessionProject ? "project:" + sessionProject : props.selectedWorkspaceId!, projectId: motionId, sceneId, revision, insert: true });
              setEditRequest(previous => ({ scope: generationScopeKey, serial: (previous?.serial ?? 0) + 1 }));
              toast.info("请在会话中描述动效，预览后可插入当前镜头之后。");
            } : undefined}
            onOpenComposition={chatEnabled && actionSessionId ? (source, sceneId, revision) => {
              const origin = props.sidebar.workspaceSessionGroups.find(group => group.workspace.id === source.workspaceId);
              if (origin?.workspace.workspaceType !== "local" || !origin.sessions.some(session => session.id === source.sessionId)) {
                toast.info("原动效会话当前不可用，已导入的镜头仍可剪辑和导出。");
                return;
              }
              setExpandedBrowserSession(undefined);
              props.onAnimationTargetChange?.({ ...source, shot: {
                workspaceId: props.selectedWorkspaceId!, sessionId: sidePanelSessionId!,
                key: sessionProject ? "project:" + sessionProject : props.selectedWorkspaceId!, projectId: motionId, sceneId, revision,
              } });
              if (source.workspaceId !== generationWorkspace || source.sessionId !== generationSession) {
                props.sidebar.onOpenSession(source.workspaceId, source.sessionId);
              }
            } : undefined}
            client={props.juggleworkServerClient} workspaceId={props.runtimeWorkspaceId} projectId={motionId}
            download={path => downloadOpenTarget({kind: 'file', value: sessionProject ? `artifacts/motion-${sessionProject}/${path}` : path, name: path.split('/').pop()!})} />}</>,
          motionHost,
         )}
         {gameOpen && gameProjectId && gameHost && createPortal(
           <SessionGamePanel key={JSON.stringify([activePanelTab?.id, gameKey])} workspaceId={props.selectedWorkspaceId}
             projectId={gameProjectId} sessionBusy={selectedSessionBusy} />,
           gameHost,
         )}
      </SidebarProvider>

      {props.providerAuthModal ? <ProviderAuthModal {...props.providerAuthModal} /> : null}
      {surfaceVisible && gameProjectId && !gameOpen && <PendingGameBinding workspaceId={props.selectedWorkspaceId} projectId={gameProjectId} />}

      {props.onRenameSession ? (
        <RenameSessionModal
          open={renameOpen}
          title={renameTitle}
          busy={renameBusy}
          canSave={renameTitle.trim().length > 0 && renameTitle.trim() !== sessionActionTitle.trim()}
          onClose={() => {
            if (!renameBusy) setRenameOpen(false);
          }}
          onSave={() => void submitRename()}
          onTitleChange={setRenameTitle}
        />
      ) : null}

      {props.onDeleteSession ? (
        <ConfirmModal
          open={deleteOpen}
          title={t("session.delete_session_title")}
          message={
            sessionActionTitle.trim()
              ? t("session.delete_named_session_message", { title: sessionActionTitle.trim() })
              : t("session.delete_session_generic")
          }
          confirmLabel={deleteBusy ? t("session.deleting") : t("session.delete")}
          cancelLabel={t("common.cancel")}
          variant="danger"
          onConfirm={() => void confirmDelete()}
          onCancel={() => {
            if (!deleteBusy) setDeleteOpen(false);
          }}
        />
      ) : null}

      <Dialog open={createGroupOpen} onOpenChange={(open) => { if (!open) setCreateGroupOpen(false); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("session_management.new_group")}</DialogTitle>
          </DialogHeader>
          <Input
            type="text"
            value={createGroupLabel}
            onChange={(e) => setCreateGroupLabel(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && createGroupLabel.trim()) {
                if (createGroupWorkspaceId) useSessionManagementStore.getState().createGroup(createGroupWorkspaceId, createGroupLabel.trim());
                setCreateGroupOpen(false);
              }
            }}
            placeholder={t("session_management.new_group_prompt")}
          />
          <DialogFooter>
            <DialogClose render={<Button variant="outline" type="button" />}>{t("common.cancel")}</DialogClose>
            <Button
              type="button"
              disabled={!createGroupLabel.trim()}
              onClick={() => {
                if (createGroupWorkspaceId) useSessionManagementStore.getState().createGroup(createGroupWorkspaceId, createGroupLabel.trim());
                setCreateGroupOpen(false);
              }}
            >
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {props.shareWorkspaceModal ? <ShareWorkspaceModal {...props.shareWorkspaceModal} /> : null}

      {/* Cloud provider notifications are now handled globally by CloudProvidersToast in app-root.tsx */}
    </div>
  );
}
