import { WorkflowAttention } from "../domains/workflows/attention";
import { MeetingIcon } from "../domains/meeting/meeting-icons";
import { readMainWindowSessionIpc } from "../domains/session/sync/main-window-session-ipc";
import { MAIN_WINDOW_SESSION_WORKSPACE_ID } from "../domains/session/sync/product-session-ipc";
import { workspaceSessionRoute } from "./workspace-routes";
/** @jsxImportSource react */
import { useContext, useEffect, useId, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  CalendarDays,
  ArrowUpRight,
  Check,
  Coins,
  Download,
  Ellipsis,
  Globe,
  HelpCircle,
  LoaderCircle,
  LogOut,
  PackageCheck,
  Pin,
  RefreshCw,
  Settings,
  Sparkles,
  Bot,
} from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { currentLocale, t } from "@/i18n";
import { buildDenDashboardUrl, buildDenMembershipUpgradeUrl, readDenIMLoginBootstrap, readDenSettings } from "@/app/lib/den";
import { buildFeedbackUrl } from "@/app/lib/feedback";
import { useDenAuth } from "@/react-app/domains/cloud/den-auth-provider";
import { useJuggleChatStore } from "@/react-app/domains/jugglechat/store";
import { useUpdateCheckRequestStore } from "@/react-app/domains/settings/state/update-check-request";
import { useDesktopUpdateIndicatorStore } from "@/react-app/domains/settings/state/desktop-update-indicator-store";
import { isNotificationVisible, productTaskNotificationScopeKey, useNotificationStore } from "@/react-app/kernel/notification-store";
import { useCloudSession } from "@/react-app/domains/settings/cloud/cloud-session-provider";
import { DeviceConnectionMenuItem, useDeviceConnection } from "@/react-app/domains/settings/cloud/device-connection-menu-item";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { usePlatform } from "@/react-app/kernel/platform";
import { setTaskScope, useTaskScope, type TaskScope } from "@/react-app/domains/session/sidebar/task-scope-store";
import { useLocalWorkspaceIndicator } from "@/react-app/domains/session/sidebar/workspace-indicator-store";
import { SessionCircularProgress } from "@/react-app/domains/session/sidebar/session-circular-progress";
import type { WorkspaceSessionIndicator } from "@/react-app/domains/session/sidebar/utils";
import type { OpenCreateWorkspace } from "@/react-app/domains/workspace/types";
import { APP_PRIMARY_RAIL_ORDER } from "./app-navigation-order";
import {
  APP_NAVIGATION_DEV_UNPINS_STORAGE_KEY,
  APP_NAVIGATION_PINS_STORAGE_KEY,
  appNavigationPinsChangedEvent,
  readDesktopPluginNavigationUnpins,
  readPinnedAppNavigationItems,
  setAppNavigationItemPinned,
  setDesktopPluginNavigationPinned,
  type PinnableAppNavigationItem,
} from "./app-navigation-pins";
import { useDesktopPluginAvailability, type DesktopPluginView } from "./desktop-plugin-catalog";
import { LOCAL_AUTOMATION_ENABLED } from "@/react-app/domains/automations/automation-feature-flags";
import { useAutomationActivity } from "@/react-app/domains/automations/automation-activity-provider";
import { isIMNavigationVisible, visibleLocalWorkspaceIndicator } from "./app-navigation-status";
import { accountDisplayName, membershipTierLabel, membershipUpgradeContext, organizationMenuGroups } from "./account-menu-model";
import { ChatRailIcon, ContactsRailIcon, JuggleMotionRailIcon, LocalWorkspaceIcon, WorkflowRailIcon } from "@/react-app/design-system/navigation-rail-icons";
import { desktopPluginLogo } from "@/react-app/design-system/desktop-plugin-logo";
import { PluginOrbitIcon } from "@/react-app/design-system/plugin-orbit-icon";
import { useAppNavigationSidebarPreview, type AppNavigationSidebarPreviewTarget } from "./app-navigation-sidebar-preview";
import { useJuggleGameEnabled } from "./useJuggleGameEnabled";
import { parseWorkspaceAppPath, workspaceJuggleGameRoute, workspaceJuggleMotionRoute, workspaceToonFactoryRoute } from "./workspace-routes";
import { useDesktopPet } from "@/react-app/domains/pet/use-desktop-pet";

export { APP_PRIMARY_RAIL_ORDER } from "./app-navigation-order";

export const APP_NAVIGATION_RAIL_WIDTH = 48;

type AppNavigationRailProps = {
  /** Workspace used by workspace-bound destinations such as Toon Factory. */
  workspaceId: string;
  /** Home surface is the visible one — its rail button reflects the task scope. */
  homeActive?: boolean;
  appsActive?: boolean;
  settingsActive?: boolean;
  chatActive?: boolean;
  reviewsActive?: boolean;
  onOpenAccount: () => void;
  onOpenHome: () => void;
  onOpenApps: () => void;
  onOpenChat: () => void;
  onOpenReviews: () => void;
  onOpenSettings: () => void;
  /** Opens the cross-workspace task search dialog when the session shell owns it. */
  onOpenTaskSearch?: () => void;
  /** Opens the requested workspace creation flow when the session shell owns it. */
  onOpenCreateWorkspace?: OpenCreateWorkspace;
  onPreviewMenuChange?: (scope: TaskScope | null) => void;
};

type RailButtonProps = {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  children: React.ReactNode;
  testId?: string;
  badge?: number;
  badgeLabel?: string;
  statusIndicator?: WorkspaceSessionIndicator;
  tooltipLabel?: string;
  previewScope?: TaskScope;
  onPreviewMenuChange?: (scope: TaskScope | null) => void;
  onWorkspacePreviewOpen?: () => void;
  onWorkspacePreviewChange?: (target: TaskScope, open: boolean) => void;
  appPreviewTarget?: AppNavigationSidebarPreviewTarget;
  onAppPreviewChange?: (target: AppNavigationSidebarPreviewTarget, open: boolean) => void;
};

function AutomationRailIcon({ active }: { active: boolean }) {
  const detailColor = active ? "var(--dls-active)" : "currentColor";
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      data-automation-rail-icon
    >
      <circle cx="12" cy="13" r="8" fill={active ? "currentColor" : "none"} />
      <path d="M12 9v4l2 2" fill="none" stroke={detailColor} data-automation-clock-hands />
      <path d="M5 3 2 6" fill="none" />
      <path d="m22 6-3-3" fill="none" />
      <path d="M6.38 18.7 4 21" fill="none" />
      <path d="M17.64 18.67 20 21" fill="none" />
    </svg>
  );
}

function TaskRailIcon({ active }: { active: boolean }) {
  const detailColor = active ? "var(--dls-active)" : "currentColor";
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      data-task-rail-icon
    >
      <rect
        x="3"
        y="3"
        width="18"
        height="18"
        rx="3"
        fill={active ? "currentColor" : "none"}
        stroke={active ? "none" : "currentColor"}
      />
      <path
        d="m7.5 12 3 3 6.5-7"
        fill="none"
        stroke={detailColor}
        strokeWidth="2.15"
        data-task-rail-check
      />
    </svg>
  );
}

function CalendarRailIcon({ active }: { active: boolean }) {
  // Selected: solid body with the header rule and date dots cut out in the active background color,
  // matching the other filled rail icons instead of a plain filled silhouette.
  const detailColor = active ? "var(--dls-active)" : "currentColor";
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      data-calendar-rail-icon
    >
      <path d="M8 2v4" fill="none" />
      <path d="M16 2v4" fill="none" />
      <rect
        x="3"
        y="4"
        width="18"
        height="18"
        rx="2.5"
        fill={active ? "currentColor" : "none"}
        stroke={active ? "none" : "currentColor"}
      />
      <path d="M3 10h18" fill="none" stroke={detailColor} data-calendar-rail-header />
      <g fill="none" stroke={detailColor} strokeWidth="2.4" data-calendar-rail-dates>
        <path d="M8 14h.01" />
        <path d="M12 14h.01" />
        <path d="M16 14h.01" />
        <path d="M8 18h.01" />
        <path d="M12 18h.01" />
        <path d="M16 18h.01" />
      </g>
    </svg>
  );
}

/** 云文档导航图标：默认线框，选中实心，内部线条透明镂空并跟随主题。 */
function CloudDocsRailIcon({ active }: { active: boolean }) {
  const maskId = useId();
  const cloud = "M13.1 21h6.15a3 3 0 0 0 .3-5.98 3.8 3.8 0 0 0-7.28-1.05A3.55 3.55 0 0 0 13.1 21Z";
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      data-cloud-docs-rail-icon
    >
      {active ? (
        <>
          <defs>
            {/* TIPS: 两个入口各用独立 mask；镂空真实透明，不依赖浅色背景填充。 */}
            <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
              <rect width="24" height="24" fill="white" stroke="none" />
              <path d="M14.5 4.8v2.7h2.7Z" fill="black" stroke="none" />
              <path d="M8 8h2M8 11h5" stroke="black" strokeWidth="1.6" />
              <path d={cloud} fill="black" stroke="black" strokeWidth="2.5" />
            </mask>
          </defs>
          <g fill="currentColor" stroke="none">
            <path d="M6 3h8l5 5v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" mask={`url(#${maskId})`} />
            <path d={cloud} />
          </g>
        </>
      ) : (
        <g strokeWidth="1.75">
          <path d="M9 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8l5 5v3M14 3v4a1 1 0 0 0 1 1h4M8 8h2M8 11h5" />
          <path d={cloud} />
        </g>
      )}
    </svg>
  );
}

function RailHint({ label, nativeLabel = label, children }: { label: string; nativeLabel?: string; children: React.ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent
        side="right"
        sideOffset={8}
        hideArrow
        positionerClassName="pointer-events-none z-[80]"
        data-app-rail-tooltip={nativeLabel}
      >
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

export function RailButton({
  label,
  active = false,
  disabled = false,
  onClick,
  children,
  testId,
  badge = 0,
  badgeLabel,
  statusIndicator = null,
  tooltipLabel,
  previewScope,
  onPreviewMenuChange,
  onWorkspacePreviewOpen,
  onWorkspacePreviewChange,
  appPreviewTarget,
  onAppPreviewChange,
}: RailButtonProps) {
  const resolvedBadgeLabel = badgeLabel ?? t("chat.unread_count", { count: badge });
  return (
    <RailHint label={tooltipLabel ?? label}>
      <button
        type="button"
        aria-label={badge > 0 ? `${label}, ${resolvedBadgeLabel}` : label}
        disabled={disabled}
        onClick={onClick}
        onMouseEnter={() => {
          if (previewScope) {
            onWorkspacePreviewOpen?.();
            onWorkspacePreviewChange?.(previewScope, true);
          }
          onPreviewMenuChange?.(previewScope ?? null);
          if (appPreviewTarget) onAppPreviewChange?.(appPreviewTarget, true);
        }}
        onMouseLeave={() => {
          onPreviewMenuChange?.(null);
          if (previewScope) onWorkspacePreviewChange?.(previewScope, false);
          if (appPreviewTarget) onAppPreviewChange?.(appPreviewTarget, false);
        }}
        onFocus={() => {
          if (appPreviewTarget) onAppPreviewChange?.(appPreviewTarget, true);
        }}
        onBlur={() => {
          if (appPreviewTarget) onAppPreviewChange?.(appPreviewTarget, false);
        }}
        data-testid={testId}
        data-app-rail-button
        data-active={active ? "true" : undefined}
        className={cn(
          "relative flex size-9 items-center justify-center rounded-xl text-dls-secondary/80 transition-[background-color,color,transform] duration-150 mac:titlebar-no-drag [&>svg]:size-5 [&>svg]:stroke-[1.85]",
          "hover:bg-dls-hover hover:text-dls-text active:scale-[0.96]",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dls-accent/35 focus-visible:ring-offset-1 focus-visible:ring-offset-dls-sidebar",
          active && "bg-dls-active [&>svg]:fill-current",
          disabled && "cursor-default opacity-40 hover:bg-transparent hover:text-dls-secondary active:scale-100",
        )}
      >
        {children}
        {statusIndicator ? (
          <span
            className={cn(
              "absolute flex items-center justify-center",
              statusIndicator === "running" ? "-right-0.5 -top-0.5 size-4" : "right-0 top-0 size-2.5",
            )}
            title={statusIndicator === "running" ? t("workspace_list.session_streaming") : t("workspace_list.session_completed_unseen")}
            aria-label={statusIndicator === "running" ? t("workspace_list.session_streaming") : t("workspace_list.session_completed_unseen")}
          >
            {statusIndicator === "running" ? (
              <SessionCircularProgress />
            ) : (
              <span className="relative size-2.5 rounded-full bg-green-9" />
            )}
          </span>
        ) : null}
        {badge > 0 ? (
          <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full border-2 border-dls-sidebar bg-red-9 px-1 text-[10px] font-semibold leading-none text-white" aria-hidden="true">
            {badge > 99 ? "99+" : badge}
          </span>
        ) : null}
      </button>
    </RailHint>
  );
}

export function AppNavigationRail(props: AppNavigationRailProps) {
  const pet = useDesktopPet();
  const navigate = useNavigate();
  const location = useLocation();
  const platform = usePlatform();
  const appSidebarPreview = useAppNavigationSidebarPreview();
  const {
    status: authStatus,
    user,
    organizations,
    activeOrganization,
    tenantAccount,
    accountBusy,
    accountError,
    signOutBusy,
    refreshAccount,
    switchOrganization,
    signOut,
  } = useDenAuth();
  const cloud = useCloudSession();
  const profileUser = user && cloud.user?.id === user.id ? cloud.user : user;
  const taskNotificationScopeKey = user?.id && activeOrganization?.id ? productTaskNotificationScopeKey(cloud.baseUrl, user.id, activeOrganization.id) : null;
  const taskScope = useTaskScope();
  const automationsActive = location.pathname.startsWith("/automations");
  const tasksActive = location.pathname.startsWith("/tasks");
  const pendingWorkflowPermissions = useContext(WorkflowAttention);
  const workflowsActive = parseWorkspaceAppPath(location.pathname)?.view === "workflows";
  const calendarActive = parseWorkspaceAppPath(location.pathname)?.view === "calendar";
  const meetingsActive = parseWorkspaceAppPath(location.pathname)?.view === "meetings";
  const { hasActiveRuns, hasUnreadCompletion } = useAutomationActivity();
  const localWorkspaceIndicator = useLocalWorkspaceIndicator();
  const chatView = useJuggleChatStore((state) => state.view);
  const totalUnreadCount = useJuggleChatStore((state) => state.totalUnreadCount);
  const notificationUnreadCount = useNotificationStore((state) => (
    state.notifications.reduce(
      (count, notification) => count + (notification.readAt === null && (notification.kind !== "tasks" || isNotificationVisible(notification, taskNotificationScopeKey)) ? 1 : 0),
      0,
    )
  ));
  const taskUnreadCount = useNotificationStore((state) => (
    state.notifications.reduce(
      (count, notification) => count + (notification.kind === "tasks" && notification.readAt === null && isNotificationVisible(notification, taskNotificationScopeKey) ? 1 : 0),
      0,
    )
  ));
  const desktopUpdateController = useDesktopUpdateIndicatorStore((state) => state.controller);
  const bootstrapChat = useJuggleChatStore((state) => state.bootstrap);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const desktopRuntime = isDesktopRuntime();
  const deviceConnection = useDeviceConnection({
    open: desktopRuntime && accountMenuOpen,
    onSignIn: () => { setAccountMenuOpen(false); props.onOpenAccount(); },
  });
  const [navigationMenuOpen, setNavigationMenuOpen] = useState(false);
  const [pinnedNavigationItems, setPinnedNavigationItems] = useState<PinnableAppNavigationItem[]>(
    readPinnedAppNavigationItems,
  );
  const [desktopPluginUnpins, setDesktopPluginUnpins] = useState(readDesktopPluginNavigationUnpins);
  const desktopPlugins = useDesktopPluginAvailability();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncPinnedItems = (event: Event) => {
      if (event.type === "storage") {
        const storageEvent = event as StorageEvent;
        if (storageEvent.key === APP_NAVIGATION_PINS_STORAGE_KEY) setPinnedNavigationItems(readPinnedAppNavigationItems());
        if (storageEvent.key === APP_NAVIGATION_DEV_UNPINS_STORAGE_KEY) setDesktopPluginUnpins(readDesktopPluginNavigationUnpins());
        return;
      }
      const detail = event instanceof CustomEvent
        ? event.detail as PinnableAppNavigationItem[] | undefined
        : undefined;
      setPinnedNavigationItems(detail ?? readPinnedAppNavigationItems());
      setDesktopPluginUnpins(readDesktopPluginNavigationUnpins());
    };
    window.addEventListener("storage", syncPinnedItems);
    window.addEventListener(appNavigationPinsChangedEvent, syncPinnedItems);
    return () => {
      window.removeEventListener("storage", syncPinnedItems);
      window.removeEventListener(appNavigationPinsChangedEvent, syncPinnedItems);
    };
  }, []);

  useEffect(() => {
    cloud.setUser(user);
  }, [cloud.setUser, user]);

  useEffect(() => {
    void bootstrapChat(profileUser);
  }, [bootstrapChat, profileUser]);

  /** The workspace Rail opens the local task scope. */
  const openLocalTaskScope = () => {
    setTaskScope("local");
    props.onOpenHome();
  };
  const openChatView = (view: "conversations" | "contacts") => {
    useJuggleChatStore.getState().setView(view);
    if (!props.chatActive) props.onOpenChat();
  };
  const workspaceId = props.workspaceId.trim();
  const appPath = parseWorkspaceAppPath(location.pathname);
  const cloudDocsActive = location.pathname.startsWith("/cloud-docs/");
  const cloudDocsPinned = pinnedNavigationItems.includes("cloud-docs");
  const openCloudDocs = () => {
    const tenantId = readDenSettings().activeOrgId;
    setNavigationMenuOpen(false);
    if (tenantId) navigate(`/cloud-docs/${encodeURIComponent(tenantId)}`);
    else props.onOpenAccount();
  };
  const toggleCloudDocsPinned = () => {
    setPinnedNavigationItems(setAppNavigationItemPinned("cloud-docs", !cloudDocsPinned));
  };
  const pluginPinned = (view: DesktopPluginView) => desktopPlugins.development
    ? !desktopPluginUnpins.includes(view)
    : pinnedNavigationItems.includes(view);
  const togglePluginPin = (view: DesktopPluginView, pinned: boolean) => {
    if (desktopPlugins.development) setDesktopPluginNavigationPinned(view, !pinned);
    else setPinnedNavigationItems(setAppNavigationItemPinned(view, !pinned));
  };
  const juggleGameEnabled = useJuggleGameEnabled();
  const motionEnabled = desktopPlugins.allows("jugglemotion");
  const motionActive = motionEnabled && appPath?.view === "jugglemotion" && appPath.workspaceId === workspaceId;
  const motionPinned = motionEnabled && pinnedNavigationItems.includes("jugglemotion");
  const openMotion = () => {
    if (!motionEnabled || !workspaceId) return;
    setNavigationMenuOpen(false);
    navigate(workspaceJuggleMotionRoute(workspaceId));
  };
  const juggleGameActive = (!desktopPlugins.development || juggleGameEnabled) && appPath?.view === "jugglegame" && appPath.workspaceId === workspaceId;
  const juggleGamePinned = juggleGameEnabled && pluginPinned("jugglegame");
  const juggleGame = () => {
    if (!workspaceId) return;
    setNavigationMenuOpen(false);
    navigate(workspaceJuggleGameRoute(workspaceId));
  };
  const toggleJuggleGamePinned = () => togglePluginPin("jugglegame", juggleGamePinned);
  const toonFactoryEnabled = desktopPlugins.allows("toon-factory");
  const toonFactoryActive = toonFactoryEnabled && appPath?.view === "toon-factory" && appPath.workspaceId === workspaceId;
  const toonFactoryPinned = toonFactoryEnabled && pluginPinned("toon-factory");
  const openToonFactory = () => {
    if (!workspaceId) return;
    setNavigationMenuOpen(false);
    navigate(workspaceToonFactoryRoute(workspaceId));
  };
  const toggleToonFactoryPinned = () => togglePluginPin("toon-factory", toonFactoryPinned);
  const tasksPinned = pinnedNavigationItems.includes("tasks");
  const openTasks = () => {
    setNavigationMenuOpen(false);
    navigate("/tasks");
  };
  const toggleTasksPinned = () => setPinnedNavigationItems(setAppNavigationItemPinned("tasks", !tasksPinned));
  const workflowsPinned = pinnedNavigationItems.includes("workflows");
  const openWorkflows = () => {
    setNavigationMenuOpen(false);
    navigate("/workflows");
  };
  const toggleWorkflowsPinned = () => setPinnedNavigationItems(setAppNavigationItemPinned("workflows", !workflowsPinned));
  const calendarPinned = pinnedNavigationItems.includes("calendar");
  const openCalendar = () => {
    setNavigationMenuOpen(false);
    navigate("/calendar");
  };
  const toggleCalendarPinned = () => setPinnedNavigationItems(setAppNavigationItemPinned("calendar", !calendarPinned));
  const meetingsPinned = pinnedNavigationItems.includes("meetings");
  const openMeetings = () => {
    setNavigationMenuOpen(false);
    navigate("/meetings");
  };
  const toggleMeetingsPinned = () => setPinnedNavigationItems(setAppNavigationItemPinned("meetings", !meetingsPinned));
  const reviewsEnabled = desktopPlugins.allows("reviews");
  const reviewsPinned = reviewsEnabled && pluginPinned("reviews");
  const openReviews = () => {
    setNavigationMenuOpen(false);
    props.onOpenReviews();
  };
  const toggleReviewsPinned = () => {
    togglePluginPin("reviews", reviewsPinned);
  };
  const identity = accountDisplayName(profileUser);
  const initial = identity.slice(0, 1).toLocaleUpperCase();
  const tier = tenantAccount?.tier ?? activeOrganization?.tier ?? null;
  const tierLabel = membershipTierLabel(tier);
  const organizationLabel = activeOrganization?.name ?? readDenSettings().activeOrgName?.trim() ?? t("account_menu.no_organization");
  const organizationGroups = organizationMenuGroups(organizations);
  const upgradeContext = membershipUpgradeContext(tenantAccount, activeOrganization);
  const imNavigationVisible = isIMNavigationVisible({
    authStatus,
    activeOrganizationId: activeOrganization?.id,
    im: readDenIMLoginBootstrap(),
  });
  const balanceLabel = tenantAccount
    ? new Intl.NumberFormat(currentLocale()).format(tenantAccount.points.available)
    : accountBusy
      ? t("account_menu.loading")
      : "—";

  const openUpgrade = () => {
    if (!upgradeContext) return;
    setAccountMenuOpen(false);
    platform.openLink(buildDenMembershipUpgradeUrl(readDenSettings().baseUrl, upgradeContext));
  };
  const openBillingDashboard = () => platform.openLink(buildDenDashboardUrl(readDenSettings().baseUrl));
  const openManagementConsole = () => platform.openLink(buildDenDashboardUrl(readDenSettings().baseUrl));
  const checkForUpdates = () => {
    useUpdateCheckRequestStore.getState().requestUpdateCheck();
    navigate("/settings/updates");
  };
  const openHelpAndFeedback = () => platform.openLink(buildFeedbackUrl({ entrypoint: "account-menu" }));
  const changeOrganization = async (organizationId: string) => {
    try {
      await switchOrganization(organizationId);
    } catch (nextError) {
      toast.error(nextError instanceof Error ? nextError.message : t("account_menu.switch_failed"));
    }
  };
  const handleSignOut = async () => {
    setAccountMenuOpen(false);
    try {
      await signOut();
    } catch (nextError) {
      toast.error(nextError instanceof Error ? nextError.message : t("den.error_signout_failed"));
    }
  };
  const desktopUpdateState = desktopUpdateController?.status?.state ?? "idle";
  const desktopUpdateVersion = desktopUpdateController?.status?.version ?? "";
  const desktopUpdateVisible = desktopUpdateState === "available"
    || desktopUpdateState === "downloading"
    || desktopUpdateState === "ready";
  const desktopUpdateLabel = desktopUpdateState === "ready"
    ? `${t("settings.update_ready_version", undefined, { version: desktopUpdateVersion })} · ${t("settings.update_install_button")}`
    : desktopUpdateState === "downloading"
      ? t("settings.update_downloading")
      : `${t("settings.update_available_version", undefined, { version: desktopUpdateVersion })} · ${t("settings.update_download_button")}`;
  const activateDesktopUpdate = () => {
    if (!desktopUpdateController) return;
    if (desktopUpdateState === "available") {
      void desktopUpdateController.downloadUpdate();
      return;
    }
    if (desktopUpdateState === "ready") {
      void desktopUpdateController.installUpdateAndRestart();
    }
  };

  const moreActive = navigationMenuOpen || (tasksActive && !tasksPinned) || (workflowsActive && !workflowsPinned) || (calendarActive && !calendarPinned)
    || (imNavigationVisible && meetingsActive && !meetingsPinned) || (cloudDocsActive && !cloudDocsPinned)
    || (props.reviewsActive && !reviewsPinned) || (juggleGameActive && !juggleGamePinned)
    || (motionActive && !motionPinned) || (toonFactoryActive && !toonFactoryPinned);

  return (
    <aside
      aria-label={t("navigation.primary")}
      data-app-navigation-rail
      className="flex h-full w-12 shrink-0 flex-col items-center bg-dls-sidebar px-1 pb-2.5 pt-2 windows:max-md:pt-9 windows:md:pt-[calc(var(--session-shell-top-inset,44px)+7px)] mac:titlebar-drag mac:pt-[52px]"
    >
      <nav className="flex flex-col items-center gap-2" data-rail-order={APP_PRIMARY_RAIL_ORDER.join(",")}>
        <RailButton
          label={t("navigation.local_workspace")}
          active={props.homeActive && taskScope === "local"}
          onClick={openLocalTaskScope}
          testId="app-rail-home"
          statusIndicator={visibleLocalWorkspaceIndicator(localWorkspaceIndicator, props.homeActive, taskScope)}
          previewScope="local"
          onPreviewMenuChange={props.onPreviewMenuChange}
          onWorkspacePreviewOpen={appSidebarPreview.closePreview}
          onWorkspacePreviewChange={appSidebarPreview.onWorkspaceTriggerChange}
        >
          <LocalWorkspaceIcon active={Boolean(props.homeActive && taskScope === "local")} />
        </RailButton>
        {readMainWindowSessionIpc().kind === "dual" && <RailButton
          label="V2" testId="app-rail-v2"
          onClick={() => navigate(workspaceSessionRoute(MAIN_WINDOW_SESSION_WORKSPACE_ID))}
        >V2</RailButton>}
        {LOCAL_AUTOMATION_ENABLED ? <RailButton
          label={t("navigation.automations")}
          tooltipLabel={t("automation.tabs.tasks")}
          active={automationsActive}
          onClick={() => navigate("/automations")}
          testId="app-rail-automations"
          statusIndicator={automationsActive ? null : hasActiveRuns ? "running" : hasUnreadCompletion ? "completed" : null}
          onPreviewMenuChange={props.onPreviewMenuChange}
          appPreviewTarget="automation"
          onAppPreviewChange={appSidebarPreview.onTriggerChange}
        >
          <AutomationRailIcon active={automationsActive} />
        </RailButton> : null}
        <RailButton
          label={t("project_extensions.group_plugin")}
          active={props.appsActive}
          onClick={props.onOpenApps}
          testId="app-rail-plugins"
          onPreviewMenuChange={props.onPreviewMenuChange}
          appPreviewTarget="plugins"
          onAppPreviewChange={appSidebarPreview.onTriggerChange}
        >
          <PluginOrbitIcon active={Boolean(props.appsActive)} />
        </RailButton>
        {imNavigationVisible ? (
          <>
            <RailButton
              label={t("navigation.chat")}
              active={props.chatActive && chatView !== "contacts"}
              onClick={() => openChatView("conversations")}
              testId="app-rail-chat"
              onPreviewMenuChange={props.onPreviewMenuChange}
              badge={totalUnreadCount}
            >
              <ChatRailIcon active={Boolean(props.chatActive && chatView !== "contacts")} />
            </RailButton>
            <RailButton
              label={t("navigation.contacts")}
              active={props.chatActive && chatView === "contacts"}
              onClick={() => openChatView("contacts")}
              testId="app-rail-contacts"
              onPreviewMenuChange={props.onPreviewMenuChange}
            >
              <ContactsRailIcon active={Boolean(props.chatActive && chatView === "contacts")} />
            </RailButton>
          </>
        ) : null}
        <DropdownMenu open={navigationMenuOpen} onOpenChange={setNavigationMenuOpen}>
          <RailHint label={t("navigation.more")}>
            <DropdownMenuTrigger
              render={(
                <button
                  type="button"
                  aria-label={t("navigation.more")}
                  data-testid="app-rail-more"
                  data-app-rail-button
                  data-active={moreActive ? "true" : undefined}
                  className={cn(
                    "relative flex size-9 items-center justify-center rounded-xl text-dls-secondary/80 transition-[background-color,color,transform] duration-150 mac:titlebar-no-drag",
                    "hover:bg-dls-hover hover:text-dls-text active:scale-[0.96]",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dls-accent/35 focus-visible:ring-offset-1 focus-visible:ring-offset-dls-sidebar",
                    "data-popup-open:bg-dls-active data-popup-open:text-dls-text",
                    moreActive && "bg-dls-active text-dls-text",
                  )}
                >
                  <Ellipsis className="size-5" strokeWidth={2} />
                  {!workflowsPinned && pendingWorkflowPermissions > 0 && <span className="absolute right-0 top-0 size-2.5 rounded-full border-2 border-dls-sidebar bg-red-9" />}
                  {!tasksPinned && taskUnreadCount > 0 ? (
                    <span
                      className="absolute right-0 top-0 size-2.5 rounded-full border-2 border-dls-sidebar bg-red-9"
                      aria-hidden="true"
                      data-task-menu-unread-dot
                    />
                  ) : null}
                </button>
              )}
            />
          </RailHint>
          <DropdownMenuContent
            side="right"
            align="start"
            sideOffset={10}
            className="w-[180px] rounded-2xl bg-popover/95 p-0.5 shadow-[0_18px_48px_rgba(0,0,0,0.20)] ring-1 ring-foreground/10 backdrop-blur-2xl"
            data-testid="app-navigation-more-menu"
          >
            <div
              className="group flex items-center gap-1 rounded-2xl transition-colors hover:bg-accent focus-within:bg-accent"
              data-testid="app-navigation-more-cloud-docs-row"
            >
              <DropdownMenuItem
                onClick={openCloudDocs}
                className="min-w-0 flex-1 bg-transparent py-[5px] focus:bg-transparent! data-highlighted:bg-transparent!"
                data-testid="app-navigation-more-cloud-docs"
              >
                <CloudDocsRailIcon active={cloudDocsActive} />
                <span className="truncate">{t("cloud_docs.title")}</span>
              </DropdownMenuItem>
              <button
                type="button"
                aria-label={cloudDocsPinned ? t("navigation.unpin_item") : t("navigation.pin_item")}
                title={cloudDocsPinned ? t("navigation.unpin_item") : t("navigation.pin_item")}
                tabIndex={0}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  toggleCloudDocsPinned();
                }}
                className={cn(
                  "flex size-8 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-[background-color,color,opacity,transform] duration-150",
                  "hover:text-popover-foreground active:scale-[0.94]",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dls-accent/35",
                  cloudDocsPinned
                    ? "text-popover-foreground opacity-100"
                    : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus:pointer-events-auto focus:opacity-100",
                )}
                data-testid="app-navigation-pin-cloud-docs"
                data-pinned={cloudDocsPinned ? "true" : undefined}
              >
                <Pin className={cn("size-4", cloudDocsPinned && "fill-current")} />
              </button>
            </div>
            <div
              className="group flex items-center gap-1 rounded-2xl transition-colors hover:bg-accent focus-within:bg-accent"
              data-testid="app-navigation-more-tasks-row"
            >
              <DropdownMenuItem
                onClick={openTasks}
                className="min-w-0 flex-1 bg-transparent py-[5px] focus:bg-transparent! data-highlighted:bg-transparent! [&>svg]:size-5"
                data-testid="app-navigation-more-tasks"
              >
                <TaskRailIcon active={tasksActive} />
                <span className="min-w-0 flex-1 truncate">{t("navigation.tasks")}</span>
                {taskUnreadCount > 0 ? (
                  <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-red-9 px-1 text-[10px] font-semibold leading-none text-white" aria-hidden="true">
                    {taskUnreadCount > 99 ? "99+" : taskUnreadCount}
                  </span>
                ) : null}
              </DropdownMenuItem>
              <button
                type="button"
                aria-label={tasksPinned ? t("navigation.unpin_item") : t("navigation.pin_item")}
                title={tasksPinned ? t("navigation.unpin_item") : t("navigation.pin_item")}
                tabIndex={0}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  toggleTasksPinned();
                }}
                className={cn(
                  "flex size-8 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-[background-color,color,opacity,transform] duration-150",
                  "hover:text-popover-foreground active:scale-[0.94]",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dls-accent/35",
                  tasksPinned
                    ? "text-popover-foreground opacity-100"
                    : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus:pointer-events-auto focus:opacity-100",
                )}
                data-testid="app-navigation-pin-tasks"
                data-pinned={tasksPinned ? "true" : undefined}
              >
                <Pin className={cn("size-4", tasksPinned && "fill-current")} />
              </button>
            </div>
            <div
              className="group flex items-center gap-1 rounded-2xl transition-colors hover:bg-accent focus-within:bg-accent"
              data-testid="app-navigation-more-workflows-row"
            >
              <DropdownMenuItem
                onClick={openWorkflows}
                className="min-w-0 flex-1 bg-transparent py-[5px] focus:bg-transparent! data-highlighted:bg-transparent!"
                data-testid="app-navigation-more-workflows"
                data-active={workflowsActive ? "true" : undefined}
                aria-current={workflowsActive ? "page" : undefined}
              >
                <WorkflowRailIcon active={workflowsActive} />
                <span className="truncate">{t("navigation.workflows")}</span>
                {pendingWorkflowPermissions > 0 && <span className="rounded-full bg-red-9 px-1.5 text-xs text-white">{pendingWorkflowPermissions}</span>}
              </DropdownMenuItem>
              <button
                type="button"
                aria-label={workflowsPinned ? t("navigation.unpin_item") : t("navigation.pin_item")}
                title={workflowsPinned ? t("navigation.unpin_item") : t("navigation.pin_item")}
                aria-pressed={workflowsPinned}
                tabIndex={0}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  toggleWorkflowsPinned();
                }}
                className={cn(
                  "flex size-8 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-[background-color,color,opacity,transform] duration-150",
                  "hover:text-popover-foreground active:scale-[0.94]",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dls-accent/35",
                  workflowsPinned
                    ? "text-popover-foreground opacity-100"
                    : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus:pointer-events-auto focus:opacity-100",
                )}
                data-testid="app-navigation-pin-workflows"
                data-pinned={workflowsPinned ? "true" : undefined}
              >
                <Pin className={cn("size-4", workflowsPinned && "fill-current")} />
              </button>
            </div>
            <div
              className="group flex items-center gap-1 rounded-2xl transition-colors hover:bg-accent focus-within:bg-accent"
              data-testid="app-navigation-more-calendar-row"
            >
              <DropdownMenuItem
                onClick={openCalendar}
                className="min-w-0 flex-1 bg-transparent py-[5px] focus:bg-transparent! data-highlighted:bg-transparent!"
                data-testid="app-navigation-more-calendar"
                data-active={calendarActive ? "true" : undefined}
                aria-current={calendarActive ? "page" : undefined}
              >
                <CalendarDays />
                <span className="truncate">{t("navigation.calendar")}</span>
              </DropdownMenuItem>
              <button
                type="button"
                aria-label={calendarPinned ? t("navigation.unpin_item") : t("navigation.pin_item")}
                title={calendarPinned ? t("navigation.unpin_item") : t("navigation.pin_item")}
                aria-pressed={calendarPinned}
                tabIndex={0}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  toggleCalendarPinned();
                }}
                className={cn(
                  "flex size-8 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-[background-color,color,opacity,transform] duration-150",
                  "hover:text-popover-foreground active:scale-[0.94]",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dls-accent/35",
                  calendarPinned
                    ? "text-popover-foreground opacity-100"
                    : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus:pointer-events-auto focus:opacity-100",
                )}
                data-testid="app-navigation-pin-calendar"
                data-pinned={calendarPinned ? "true" : undefined}
              >
                <Pin className={cn("size-4", calendarPinned && "fill-current")} />
              </button>
            </div>
            {imNavigationVisible ? (
              <div
                className="group flex items-center gap-1 rounded-2xl transition-colors hover:bg-accent focus-within:bg-accent"
                data-testid="app-navigation-more-meetings-row"
              >
                <DropdownMenuItem
                  onClick={openMeetings}
                  className="min-w-0 flex-1 bg-transparent py-[5px] focus:bg-transparent! data-highlighted:bg-transparent!"
                  data-testid="app-navigation-more-meetings"
                  data-active={meetingsActive ? "true" : undefined}
                  aria-current={meetingsActive ? "page" : undefined}
                >
                  <MeetingIcon />
                  <span className="truncate">{t("navigation.meetings")}</span>
                </DropdownMenuItem>
                <button
                  type="button"
                  aria-label={meetingsPinned ? t("navigation.unpin_item") : t("navigation.pin_item")}
                  title={meetingsPinned ? t("navigation.unpin_item") : t("navigation.pin_item")}
                  aria-pressed={meetingsPinned}
                  tabIndex={0}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    toggleMeetingsPinned();
                  }}
                  className={cn(
                    "flex size-8 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-[background-color,color,opacity,transform] duration-150",
                    "hover:text-popover-foreground active:scale-[0.94]",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dls-accent/35",
                    meetingsPinned
                      ? "text-popover-foreground opacity-100"
                      : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus:pointer-events-auto focus:opacity-100",
                  )}
                  data-testid="app-navigation-pin-meetings"
                  data-pinned={meetingsPinned ? "true" : undefined}
                >
                  <Pin className={cn("size-4", meetingsPinned && "fill-current")} />
                </button>
              </div>
            ) : null}
            {reviewsEnabled ? <div
              className="group flex items-center gap-1 rounded-2xl transition-colors hover:bg-accent focus-within:bg-accent"
              data-testid="app-navigation-more-reviews-row"
            >
              <DropdownMenuItem
                onClick={openReviews}
                className="min-w-0 flex-1 bg-transparent py-[5px] focus:bg-transparent! data-highlighted:bg-transparent!"
                data-testid="app-navigation-more-reviews"
              >
                 {desktopPluginLogo("code-review", "size-4")}
                <span className="truncate">{t("navigation.reviews")}</span>
              </DropdownMenuItem>
              <button
                type="button"
                aria-label={reviewsPinned ? t("navigation.unpin_item") : t("navigation.pin_item")}
                title={reviewsPinned ? t("navigation.unpin_item") : t("navigation.pin_item")}
                tabIndex={reviewsPinned ? 0 : -1}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  toggleReviewsPinned();
                }}
                className={cn(
                  "flex size-8 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-[background-color,color,opacity,transform] duration-150",
                  "hover:text-popover-foreground active:scale-[0.94]",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dls-accent/35",
                  reviewsPinned
                    ? "text-popover-foreground opacity-100"
                    : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100",
                )}
                data-testid="app-navigation-pin-reviews"
                data-pinned={reviewsPinned ? "true" : undefined}
              >
                <Pin className={cn("size-4", reviewsPinned && "fill-current")} />
              </button>
            </div> : null}
            {toonFactoryEnabled ? <div
              className="group flex items-center gap-1 rounded-2xl transition-colors hover:bg-accent focus-within:bg-accent"
              data-testid="app-navigation-more-toon-factory-row"
            >
              <DropdownMenuItem
                onClick={openToonFactory}
                disabled={!workspaceId}
                className="min-w-0 flex-1 bg-transparent py-[5px] focus:bg-transparent! data-highlighted:bg-transparent!"
                data-testid="app-navigation-more-toon-factory"
              >
                {desktopPluginLogo("toon-factory", "size-4 [&>img]:grayscale dark:[&>img]:invert")}
                <span className="truncate">{t("navigation.toon_factory")}</span>
              </DropdownMenuItem>
              <button
                type="button"
                aria-label={toonFactoryPinned ? t("navigation.unpin_item") : t("navigation.pin_item")}
                title={toonFactoryPinned ? t("navigation.unpin_item") : t("navigation.pin_item")}
                tabIndex={0}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  toggleToonFactoryPinned();
                }}
                className={cn(
                  "flex size-8 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-[background-color,color,opacity,transform] duration-150",
                  "hover:text-popover-foreground active:scale-[0.94]",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dls-accent/35",
                  toonFactoryPinned
                    ? "text-popover-foreground opacity-100"
                    : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus:opacity-100 focus:pointer-events-auto",
                )}
                data-testid="app-navigation-pin-toon-factory"
                data-pinned={toonFactoryPinned ? "true" : undefined}
              >
                <Pin className={cn("size-4", toonFactoryPinned && "fill-current")} />
              </button>
            </div> : null}
            {([
              { id: "jugglemotion", enabled: motionEnabled, label: t("navigation.jugglemotion"), icon: <JuggleMotionRailIcon active={false} />, pinned: motionPinned, open: openMotion },
              { id: "jugglegame", enabled: juggleGameEnabled, label: t("navigation.jugglegame"), icon: juggleGameEnabled ? desktopPluginLogo("jugglegame", "size-4") : null, pinned: juggleGamePinned, open: juggleGame },
            ] as const).map(({ id, enabled, label, icon, pinned, open }) => enabled && (
            <div
              key={id}
              className="group flex items-center gap-1 rounded-2xl transition-colors hover:bg-accent focus-within:bg-accent"
              data-testid={`app-navigation-more-${id}-row`}
            >
              <DropdownMenuItem
                onClick={open}
                disabled={!workspaceId}
                className="min-w-0 flex-1 bg-transparent py-[5px] focus:bg-transparent! data-highlighted:bg-transparent!"
                data-testid={`app-navigation-more-${id}`}
              >
                {icon}
                <span className="truncate">{label}</span>
              </DropdownMenuItem>
              <button
                type="button"
                aria-label={pinned ? t("navigation.unpin_item") : t("navigation.pin_item")}
                title={pinned ? t("navigation.unpin_item") : t("navigation.pin_item")}
                tabIndex={0}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (id === "jugglegame") toggleJuggleGamePinned();
                  else setPinnedNavigationItems(setAppNavigationItemPinned(id, !pinned));
                }}
                className={cn(
                  "flex size-8 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-[background-color,color,opacity,transform] duration-150",
                  "hover:text-popover-foreground active:scale-[0.94]",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dls-accent/35",
                  pinned
                    ? "text-popover-foreground opacity-100"
                    : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus:opacity-100 focus:pointer-events-auto",
                )}
                data-testid={`app-navigation-pin-${id}`}
                data-pinned={pinned ? "true" : undefined}
              >
                <Pin className={cn("size-4", pinned && "fill-current")} />
              </button>
            </div>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {tasksPinned || workflowsPinned || calendarPinned || (imNavigationVisible && meetingsPinned) || cloudDocsPinned || reviewsPinned || toonFactoryPinned || juggleGamePinned || motionPinned ? (
          <div className="mt-0.5 flex flex-col items-center gap-2" data-app-navigation-pinned-items>
            <div
              className="h-px w-6 rounded-full bg-dls-secondary/20"
              aria-hidden="true"
              data-testid="app-navigation-pinned-separator"
            />
            {cloudDocsPinned ? (
            <RailButton
              label={t("cloud_docs.title")}
              active={cloudDocsActive}
              onClick={openCloudDocs}
              testId="app-rail-pinned-cloud-docs"
              onPreviewMenuChange={props.onPreviewMenuChange}
            >
              <CloudDocsRailIcon active={cloudDocsActive} />
            </RailButton>
            ) : null}
            {tasksPinned ? (
            <RailButton
              label={t("navigation.tasks")}
              active={tasksActive}
              onClick={openTasks}
              testId="app-rail-pinned-tasks"
              badge={taskUnreadCount}
              onPreviewMenuChange={props.onPreviewMenuChange}
              appPreviewTarget={tasksActive ? "tasks" : undefined}
              onAppPreviewChange={appSidebarPreview.onTriggerChange}
            >
              <TaskRailIcon active={tasksActive} />
            </RailButton>
            ) : null}
            {workflowsPinned ? (
            <RailButton
              label={t("navigation.workflows")}
              active={workflowsActive}
              onClick={openWorkflows}
              testId="app-rail-pinned-workflows"
              onPreviewMenuChange={props.onPreviewMenuChange}
            >
              <WorkflowRailIcon active={workflowsActive} />
              {pendingWorkflowPermissions > 0 && <span className="absolute right-0 top-0 size-2.5 rounded-full bg-red-9" />}
            </RailButton>
            ) : null}
            {calendarPinned ? (
            <RailButton
              label={t("navigation.calendar")}
              active={calendarActive}
              onClick={openCalendar}
              testId="app-rail-pinned-calendar"
              onPreviewMenuChange={props.onPreviewMenuChange}
            >
              <CalendarRailIcon active={calendarActive} />
            </RailButton>
            ) : null}
            {imNavigationVisible && meetingsPinned ? (
            <RailButton
              label={t("navigation.meetings")}
              tooltipLabel={t("calendar.video_conference")}
              active={meetingsActive}
              onClick={openMeetings}
              testId="app-rail-pinned-meetings"
              onPreviewMenuChange={props.onPreviewMenuChange}
            >
              <MeetingIcon />
            </RailButton>
            ) : null}
            {reviewsPinned ? (
            <RailButton
              label={t("navigation.reviews")}
              active={props.reviewsActive}
              onClick={props.onOpenReviews}
              testId="app-rail-pinned-reviews"
              onPreviewMenuChange={props.onPreviewMenuChange}
            >
               {desktopPluginLogo("code-review", "size-5")}
            </RailButton>
            ) : null}
            {motionPinned ? (
              <RailButton label={t("navigation.jugglemotion")} active={motionActive} disabled={!workspaceId}
                onClick={openMotion} testId="app-rail-pinned-jugglemotion" onPreviewMenuChange={props.onPreviewMenuChange}>
                <JuggleMotionRailIcon active={motionActive} />
              </RailButton>
            ) : null}
            {juggleGamePinned ? (
              <RailButton label={t("navigation.jugglegame")} active={juggleGameActive} disabled={!workspaceId}
                onClick={juggleGame} testId="app-rail-pinned-jugglegame" onPreviewMenuChange={props.onPreviewMenuChange}
                appPreviewTarget={juggleGameActive ? "jugglegame" : undefined}
                onAppPreviewChange={appSidebarPreview.onTriggerChange}>
                 {desktopPluginLogo("jugglegame", "size-5", juggleGameActive)}
              </RailButton>
            ) : null}
            {toonFactoryPinned ? (
            <RailButton
              label={t("navigation.toon_factory")}
              active={toonFactoryActive}
              disabled={!workspaceId}
              onClick={openToonFactory}
              testId="app-rail-pinned-toon-factory"
              onPreviewMenuChange={props.onPreviewMenuChange}
              appPreviewTarget={toonFactoryActive ? "toon-factory" : undefined}
              onAppPreviewChange={appSidebarPreview.onTriggerChange}
            >
              {desktopPluginLogo("toon-factory", "size-5 [&>img]:grayscale dark:[&>img]:invert")}
            </RailButton>
            ) : null}
          </div>
        ) : null}
      </nav>

      <div className="mt-auto flex w-full flex-col items-center gap-2 mac:titlebar-no-drag">
        {desktopUpdateVisible ? (
          <RailButton
            label={desktopUpdateLabel}
            disabled={desktopUpdateState === "downloading"}
            onClick={activateDesktopUpdate}
            testId="app-rail-desktop-update"
          >
            <span
              className={cn(
                "flex size-7 items-center justify-center rounded-full ring-1",
                desktopUpdateState === "ready"
                  ? "bg-green-3 text-green-11 ring-green-7/50"
                  : "bg-blue-3 text-blue-11 ring-blue-7/50",
              )}
              data-desktop-update-state={desktopUpdateState}
            >
              {desktopUpdateState === "downloading" ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : desktopUpdateState === "ready" ? (
                <PackageCheck className="size-4" />
              ) : (
                <Download className="size-4" />
              )}
            </span>
          </RailButton>
        ) : null}
        <div className="relative flex h-9 w-full items-center justify-center">
        <DropdownMenu open={accountMenuOpen} onOpenChange={(open) => { setAccountMenuOpen(open); if (open) void refreshAccount(); }}>
          <RailHint label={identity} nativeLabel={t("account_menu.open")}>
            <DropdownMenuTrigger
              render={(
                <button
                  type="button"
                  aria-label={t("account_menu.open")}
                  data-testid="app-rail-account-menu"
                  data-app-rail-button
                  className={cn(
                    "relative flex size-9 items-center justify-center rounded-xl transition-[background-color,transform] duration-150",
                    "hover:bg-dls-hover active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dls-accent/35 focus-visible:ring-offset-1 focus-visible:ring-offset-dls-sidebar",
                    "data-popup-open:bg-dls-active",
                    props.settingsActive && "bg-dls-active",
                  )}
                >
                  <Avatar size="lg" className="size-7 bg-background ring-1 ring-dls-border/70">
                    {profileUser?.avatar ? <AvatarImage src={profileUser.avatar} alt={identity} /> : null}
                    <AvatarFallback className="bg-dls-hover font-semibold text-dls-text">{initial}</AvatarFallback>
                    {notificationUnreadCount > 0 ? (
                      <span className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border-2 border-dls-sidebar bg-red-9" aria-hidden="true" data-rail-unread-dot />
                    ) : null}
                  </Avatar>
                </button>
              )}
            />
          </RailHint>
          <DropdownMenuContent
            side="right"
            align="end"
            sideOffset={10}
            className="w-[328px] rounded-[22px] bg-popover/95 p-2 shadow-[0_20px_64px_rgba(0,0,0,0.22)] ring-1 ring-foreground/10 backdrop-blur-2xl"
            data-testid="account-menu"
          >
            <div className="flex items-center gap-3 px-3 py-2.5" role="presentation">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[14px] font-semibold leading-5 text-popover-foreground">{identity}</div>
                <div className="mt-0.5 truncate text-[12px] leading-4 text-muted-foreground">{tierLabel} · {organizationLabel}</div>
              </div>
              {upgradeContext ? (
                <button
                  type="button"
                  onClick={(event) => { event.stopPropagation(); openUpgrade(); }}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-dls-accent px-3 text-xs font-semibold text-white transition-opacity hover:opacity-90 active:scale-[0.98]"
                  data-testid="account-menu-upgrade"
                >
                  <Sparkles className="size-3.5" />
                  {t("account_menu.upgrade")}
                </button>
              ) : null}
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={props.onOpenSettings} data-testid="account-menu-settings">
              <Settings />
              {t("navigation.settings")}
              {notificationUnreadCount > 0 ? <span className="ms-auto size-2 rounded-full bg-red-9" aria-hidden="true" /> : null}
            </DropdownMenuItem>
            {desktopRuntime ? <DeviceConnectionMenuItem {...deviceConnection} /> : null}
            <DropdownMenuItem onClick={openBillingDashboard} data-testid="account-menu-balance">
              <Coins />
              <span>{t("account_menu.balance")}</span>
              <span className="ms-auto tabular-nums text-xs text-muted-foreground">{balanceLabel}</span>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={checkForUpdates} data-testid="account-menu-check-updates">
              <RefreshCw />
              {t("account_menu.check_updates")}
            </DropdownMenuItem>
            {pet.bridge ? <DropdownMenuItem
              data-testid="account-menu-toggle-pet"
              onClick={() => void pet.bridge?.setVisible(!pet.snapshot?.visible).catch((error) => toast.error(error instanceof Error ? error.message : t("pet.unavailable")))}
            >
              <Bot />
              {t(pet.snapshot?.visible ? "pet.hide" : "pet.show")}
            </DropdownMenuItem> : null}
            <DropdownMenuItem onClick={openHelpAndFeedback} data-testid="account-menu-help-feedback">
              <HelpCircle />
              {t("account_menu.help_feedback")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger data-testid="account-menu-switch-organization">
                <Globe />
                {t("account_menu.switch_organization")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent side="right" align="end" sideOffset={8} className="w-[248px]">
                {organizationGroups.personal.map((organization) => (
                  <DropdownMenuItem
                    key={organization.id}
                    disabled={accountBusy}
                    onClick={() => void changeOrganization(organization.id)}
                    className="items-start py-2.5"
                    aria-current={organization.id === activeOrganization?.id || undefined}
                    data-testid={`account-menu-organization-${organization.id}`}
                  >
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-foreground/5 text-xs font-semibold">
                      {organization.name.trim().slice(0, 1).toLocaleUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{organization.name}</span>
                      <span className="block truncate text-[11px] font-normal text-muted-foreground">{membershipTierLabel(organization.tier)}</span>
                    </span>
                    {organization.id === activeOrganization?.id ? <Check aria-hidden className="mt-1 size-4 text-popover-foreground" strokeWidth={2.5} /> : null}
                  </DropdownMenuItem>
                ))}
                {organizationGroups.personal.length > 0 && organizationGroups.others.length > 0 ? <DropdownMenuSeparator /> : null}
                {organizationGroups.others.map((organization) => (
                  <DropdownMenuItem
                    key={organization.id}
                    disabled={accountBusy}
                    onClick={() => void changeOrganization(organization.id)}
                    className="items-start py-2.5"
                    aria-current={organization.id === activeOrganization?.id || undefined}
                    data-testid={`account-menu-organization-${organization.id}`}
                  >
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-foreground/5 text-xs font-semibold">
                      {organization.name.trim().slice(0, 1).toLocaleUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{organization.name}</span>
                      <span className="block truncate text-[11px] font-normal text-muted-foreground">{membershipTierLabel(organization.tier)}</span>
                    </span>
                    {organization.id === activeOrganization?.id ? <Check aria-hidden className="mt-1 size-4 text-popover-foreground" strokeWidth={2.5} /> : null}
                  </DropdownMenuItem>
                ))}
                {organizations.length === 0 ? (
                  <DropdownMenuItem disabled>{accountBusy ? t("account_menu.loading") : t("account_menu.no_organization")}</DropdownMenuItem>
                ) : null}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem onClick={openManagementConsole} data-testid="account-menu-management-console">
              <ArrowUpRight />
              {t("account_menu.management_console")}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={() => void handleSignOut()} disabled={signOutBusy || authStatus === "signed_out"} data-testid="account-menu-sign-out">
              <LogOut />
              {t("den.sign_out")}
            </DropdownMenuItem>
            {accountError ? <div className="px-3 pb-1 pt-2 text-[11px] leading-4 text-destructive">{accountError}</div> : null}
          </DropdownMenuContent>
        </DropdownMenu>
        </div>
      </div>
    </aside>
  );
}
