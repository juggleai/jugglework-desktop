import { toast } from "sonner";
import { t } from "@/i18n";
import { openCloudDocTab } from "@/app/lib/cloud-doc-tabs";
import { readDenSettings } from "@/app/lib/den";
import { dualMainWindowBridge } from "@/app/lib/main-window-bridge";
import { denSessionUpdatedEvent, type DenSessionUpdatedDetail } from "@/app/lib/den-session-events";
import { MeetingReminderHost } from "../domains/meeting/meeting-reminders";
import { CalendarReminderHost } from "../domains/calendar/calendar-reminder-host";
import { requestCalendarReminderNavigation } from "../domains/calendar/calendar-reminder-navigation";
import { MeetingPage } from "../domains/meeting/meeting-page";
import { MeetingRoomHost } from "../domains/meeting/meeting-room";
import { AppNavigationRail, APP_NAVIGATION_RAIL_WIDTH } from "./app-navigation-rail";
import { AppInsetSurface } from "./app-inset-surface";
/** @jsxImportSource react */
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Navigate, useLocation, useNavigate } from "react-router-dom";

import { JuggleGamePage } from "./juggleGamePage";
import { ToonFactoryPage } from "./toonFactoryPage";
import { AppsPage } from "./apps-page";
import { CloudDocsPage } from "../domains/cloud-docs/cloud-docs-page";
import { useCloudDocsWarmup } from "../domains/cloud-docs/use-cloud-docs-warmup";
import { ChatPage } from "./chat-page";
import { SessionRoute } from "./session-route";
import { MAIN_WINDOW_SESSION_WORKSPACE_ID } from "../domains/session/sync/product-session-ipc";
import { SettingsRoute } from "./settings-route";
import { AutomationPage } from "../domains/automations/automation-page";
import { appInsetSidebarCssWidth } from "./workspace-shell-layout";
import { useUiStateStore } from "./ui-state-store";
import { WorkflowPage } from "../domains/workflows/page";
import { useWorkflowClient } from "../domains/workflows/provider";
import { TaskPage } from "../domains/tasks/task-page";
import { CalendarPage } from "../domains/calendar/calendar-page";
import { DownloadedReviewWorkbench } from "../domains/reviews/downloaded-review-workbench";
import { AppNavigationSidebarPreviewProvider } from "./app-navigation-sidebar-preview";
import { useAppNavigationSidebarPreview } from "./app-navigation-sidebar-preview";
import { isDesktopPluginView, useDesktopPluginAvailability } from "./desktop-plugin-catalog";
import { readActiveWorkspaceId, readLastSessionFor } from "./session-memory";
import {
  WorkspaceShellActionsProvider,
  useWorkspaceShellActions,
} from "./workspace-shell-actions";
import {
  legacyJuggleGameWorkspaceId,
  legacySessionRoute,
  parseWorkspaceAppPath,
  workspaceAppsRoute,
  workspaceChatRoute,
  workspaceJuggleGameRoute,
  workspaceReviewsRoute,
  workspaceSessionRoute,
  workspaceSettingsRoute,
} from "./workspace-routes";

const SignedInSessionWorkspace = lazy(async () => ({
  default: (await import("./signed-in-session-workspace")).SignedInSessionWorkspace,
}));

type RetainedSessionTarget = {
  workspaceId: string;
  sessionId: string | null;
};

function readNavigationValue(state: unknown, key: "workspaceId" | "sessionId"): string | null {
  if (!state || typeof state !== "object") return null;
  const value = (state as Record<string, unknown>)[key];
  return typeof value === "string" ? value.trim() || null : null;
}

function initialSessionTarget(pathname: string, navigationState: unknown): RetainedSessionTarget {
  const appPath = parseWorkspaceAppPath(pathname);
  if (appPath?.view === "session") {
    return { workspaceId: appPath.workspaceId, sessionId: appPath.sessionId };
  }
  if (dualMainWindowBridge() && !appPath?.workspaceId) {
    return { workspaceId: MAIN_WINDOW_SESSION_WORKSPACE_ID, sessionId: null };
  }

  const navigationWorkspaceId = readNavigationValue(navigationState, "workspaceId");
  const navigationSessionId = readNavigationValue(navigationState, "sessionId");
  const workspaceId = appPath?.workspaceId
    ? appPath.workspaceId
    : navigationWorkspaceId ?? readActiveWorkspaceId() ?? "";
  const sessionId = workspaceId && workspaceId === navigationWorkspaceId
    ? navigationSessionId ?? readLastSessionFor(workspaceId)
    : readLastSessionFor(workspaceId);
  return { workspaceId, sessionId };
}

/**
 * Keeps the task workspace mounted while full-page app surfaces such as
 * Settings are visible. Route changes therefore switch visible surfaces
 * without reconnecting the active session, refetching its transcript, or
 * resetting transient composer/model state.
 */
function WorkspaceAppRouteContent() {
  const location = useLocation();
  const navigate = useNavigate();
  const workspaceShellActions = useWorkspaceShellActions();
  const navigationPreview = useAppNavigationSidebarPreview();
  const requestedPath = useMemo(
    () => parseWorkspaceAppPath(location.pathname),
    [location.pathname],
  );
  const desktopPlugins = useDesktopPluginAvailability();
  const reviewsEnabled = desktopPlugins.allows("reviews");
  const blockedWorkspaceId = requestedPath && isDesktopPluginView(requestedPath.view) && !desktopPlugins.allows(requestedPath.view)
    ? requestedPath.workspaceId ?? ""
    : null;
  const blockedSessionId = blockedWorkspaceId ? readLastSessionFor(blockedWorkspaceId) : null;
  // Keep the session mounted while waiting for the catalog, or when an active module is uninstalled.
  const appPath = blockedWorkspaceId === null ? requestedPath : {
    view: "session" as const, workspaceId: blockedWorkspaceId, sessionId: blockedSessionId,
  };
  useCloudDocsWarmup(Boolean(appPath));
  const workflowConnection = useWorkflowClient();
  const sidebarWidth = useUiStateStore(state => state.workspaceLeftSidebarWidth);
  const [retainedSession, setRetainedSession] = useState<RetainedSessionTarget>(() => (
    initialSessionTarget(location.pathname, location.state)
  ));
  const [retainedSettings, setRetainedSettings] = useState(() => {
    const initial = initialSessionTarget(location.pathname, location.state);
    const initialPath = parseWorkspaceAppPath(location.pathname);
    const workspaceId = initialPath?.view === "settings"
      ? initialPath.workspaceId
      : initial.workspaceId || null;
    return {
      workspaceId,
      routePath: initialPath?.view === "settings"
        ? location.pathname
        : workspaceId
          ? workspaceSettingsRoute(workspaceId, "preferences")
          : "/settings/preferences",
    };
  });
  const [appsMounted, setAppsMounted] = useState(() => appPath?.view === "apps");
  // The settings surface normally bootstraps the legacy workspace as soon as it mounts.
  const [settingsMounted, setSettingsMounted] = useState(() => !dualMainWindowBridge());
  const [retainedDocs, setRetainedDocs] = useState<{ tenantId: string; search: string } | null>(() => appPath?.view === "cloud-docs" ? { tenantId: appPath.tenantId, search: location.search } : null);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const changed = (event: Event) => {
      const { reason } = (event as CustomEvent<DenSessionUpdatedDetail>).detail ?? {};
      if (reason !== "organization_switched" && reason !== "account_switched" && reason !== "signed_out") return;
      // TIPS: 授权切换会关闭原生页；必须同时丢弃旧租户路由和页面定位，否则重试仍请求旧空间。
      setRetainedDocs(null);
      const settings = readDenSettings();
      if (reason !== "signed_out" && appPath?.view === "cloud-docs" && settings.authToken && settings.activeOrgId) {
        navigate(`/cloud-docs/${encodeURIComponent(settings.activeOrgId)}`, { replace: true });
      }
    };
    window.addEventListener(denSessionUpdatedEvent, changed);
    return () => window.removeEventListener(denSessionUpdatedEvent, changed);
  }, [appPath?.view, navigate]);
  const [automationSession, setAutomationSession] = useState<RetainedSessionTarget | null>(null);
  const [automationSessionHost, setAutomationSessionHost] = useState<HTMLDivElement | null>(null);
  const retainedSessionHost = useRef<HTMLDivElement>(null);
  const [motionHost, setMotionHost] = useState<HTMLDivElement | null>(null);
  // Keep one session runtime and a stable portal container. Moving the container between
  // hosts preserves its React instance instead of mounting a second set of global controls.
  const [sessionContainer] = useState(() => typeof document === "undefined" ? null : document.createElement("div"));
  const automationSessionVisible = appPath?.view === "automations" && automationSession !== null;
  useLayoutEffect(() => {
    if (!sessionContainer) return;
    const host = automationSessionVisible ? automationSessionHost : retainedSessionHost.current;
    if (!host) return;
    sessionContainer.className = "h-full min-h-0";
    host.appendChild(sessionContainer);
    return () => { sessionContainer.remove(); };
  }, [automationSessionHost, automationSessionVisible, sessionContainer]);
  const openAutomationSession = useCallback((workspaceId: string, sessionId: string | null) => {
    setAutomationSession(workspaceId && sessionId ? { workspaceId, sessionId } : null);
  }, []);
  const clearAutomationSession = useCallback(() => setAutomationSession(null), []);

  const currentSession = appPath?.view === "session"
    ? { workspaceId: appPath.workspaceId, sessionId: appPath.sessionId }
    : null;
  const settingsWorkspaceId = appPath?.view === "settings" ? appPath.workspaceId : null;
  const chatWorkspaceId = appPath?.view === "chat" ? appPath.workspaceId : null;
  const appsWorkspaceId = appPath?.view === "apps" ? appPath.workspaceId : null;
  const reviewsWorkspaceId = appPath?.view === "reviews" ? appPath.workspaceId : null;
  const toonFactoryWorkspaceId = appPath?.view === "toon-factory" ? appPath.workspaceId : null;
  const gameWorkspaceId = appPath?.view === "jugglegame" ? appPath.workspaceId : null;
  const motionWorkspaceId = appPath?.view === "jugglemotion" ? appPath.workspaceId : null;
  const surfaceWorkspaceId = settingsWorkspaceId ?? chatWorkspaceId ?? appsWorkspaceId ?? reviewsWorkspaceId ?? toonFactoryWorkspaceId ?? gameWorkspaceId ?? motionWorkspaceId;

  useEffect(() => {
    const next = currentSession ?? (
      surfaceWorkspaceId && surfaceWorkspaceId !== retainedSession.workspaceId
        ? {
            workspaceId: surfaceWorkspaceId,
            sessionId: readLastSessionFor(surfaceWorkspaceId),
          }
        : null
    );
    if (!next) return;
    setRetainedSession((current) => (
      current.workspaceId === next.workspaceId && current.sessionId === next.sessionId
        ? current
        : next
    ));
  }, [currentSession?.sessionId, currentSession?.workspaceId, retainedSession.workspaceId, surfaceWorkspaceId]);

  useEffect(() => {
    if (appPath?.view === "apps") setAppsMounted(true);
  }, [appPath?.view]);

  useEffect(() => {
    if (appPath?.view === "cloud-docs") setRetainedDocs({ tenantId: appPath.tenantId, search: location.search });
  }, [appPath?.view, appPath?.view === "cloud-docs" ? appPath.tenantId : null, location.search]);

  useEffect(() => {
    if (appPath?.view !== "settings") return;
    setSettingsMounted(true);
    setRetainedSettings((current) => (
      current.workspaceId === appPath.workspaceId && current.routePath === location.pathname
        ? current
        : { workspaceId: appPath.workspaceId, routePath: location.pathname }
    ));
  }, [appPath, location.pathname]);

  if (!appPath) {
    const legacyGameWorkspaceId = legacyJuggleGameWorkspaceId(location.pathname);
    if (legacyGameWorkspaceId) {
      return <Navigate to={workspaceJuggleGameRoute(legacyGameWorkspaceId)} replace />;
    }
    return <Navigate to="/session" replace />;
  }
  if (appPath.view === "toon-factory" && !appPath.workspaceId.trim()) {
    return <Navigate to="/session" replace />;
  }

  const activeSession = currentSession ?? retainedSession;
  const meetingsVisible = appPath.view === "meetings";
  const settingsVisible = appPath.view === "settings";
  const chatVisible = appPath.view === "chat";
  const appsVisible = appPath.view === "apps";
  const automationsVisible = appPath.view === "automations";
  const workflowsVisible = appPath.view === "workflows";
  const tasksVisible = appPath.view === "tasks";
  const reviewsVisible = appPath.view === "reviews";
  const juggleGameVisible = appPath.view === "jugglegame";
  const toonFactoryVisible = appPath.view === "toon-factory";
  const calendarVisible = appPath.view === "calendar";
  const cloudDocsVisible = appPath.view === "cloud-docs";
  const dedicatedSurface = appPath.view !== "session";
  const sessionPath = activeSession.workspaceId
    ? workspaceSessionRoute(activeSession.workspaceId, activeSession.sessionId)
    : legacySessionRoute(activeSession.sessionId);
  const displayedSession = automationSessionVisible ? automationSession! : activeSession;
  const sessionSurface = displayedSession.workspaceId === MAIN_WINDOW_SESSION_WORKSPACE_ID ? (
    <div className="flex h-full min-h-0">
      {!automationSessionVisible && <AppNavigationRail
        workspaceId={displayedSession.workspaceId} homeActive
        onOpenHome={() => navigate(sessionPath)}
        onOpenAccount={() => openSurfaceSettings("cloud-account", sessionPath)}
        onOpenSettings={() => openSurfaceSettings("preferences", sessionPath)}
        onOpenApps={() => navigate(workspaceAppsRoute(displayedSession.workspaceId))}
        onOpenReviews={() => navigate(workspaceReviewsRoute(displayedSession.workspaceId))}
        onOpenChat={() => navigate(workspaceChatRoute(displayedSession.workspaceId))}
      />}
      {/* Contain the fixed session sidebar so it cannot cover the account rail. */}
      <div className="min-w-0 flex-1 [contain:paint]">
        <Suspense fallback={<p role="status" className="p-6 text-sm">{t("workspace.loading_tasks")}</p>}>
          <SignedInSessionWorkspace target={displayedSession} />
        </Suspense>
      </div>
    </div>
  ) : (
    <SessionRoute
      routeWorkspaceId={displayedSession.workspaceId}
      routeSessionId={displayedSession.sessionId}
      embedded={automationSessionVisible}
      onSessionTargetChange={automationSessionVisible ? openAutomationSession : undefined}
      surfaceVisible={automationSessionVisible || !dedicatedSurface}
      motionHost={motionWorkspaceId ? motionHost : null}
    />
  );

  const openSurfaceSettings = (
    tab: "cloud-account" | "preferences" | "connect",
    returnPath: string,
  ) => {
    const target = activeSession.workspaceId
      ? workspaceSettingsRoute(activeSession.workspaceId, tab)
      : `/settings/${tab}`;
    navigate(target, {
      state: {
        workspaceId: activeSession.workspaceId || null,
        sessionId: activeSession.sessionId,
        returnPath,
      },
    });
  };

  return (
    <div className="relative h-dvh min-h-screen w-full overflow-hidden windows:[--workspace-brand-end:120px]">
      {blockedWorkspaceId !== null && !desktopPlugins.pending ? (
        <Navigate to={blockedWorkspaceId ? workspaceSessionRoute(blockedWorkspaceId, blockedSessionId) : "/session"} replace />
      ) : null}
      {/* Reserve the wordmark width plus a gap before collapsed title-bar controls. */}
      <span
        className="absolute left-4 top-3 z-[55] hidden w-max whitespace-nowrap text-[15px] leading-5 font-semibold tracking-tight text-black windows:block windows:titlebar-drag dark:text-white"
        data-workspace-product-name
      >
        JuggleWork
      </span>
      <div
        ref={retainedSessionHost}
        className={dedicatedSurface
          ? navigationPreview.workspaceTarget
            ? "invisible absolute inset-0 z-50 h-full min-h-0 pointer-events-none [&_[data-session-list-preview=true]]:visible [&_[data-session-list-preview=true]]:pointer-events-auto [&_[data-session-preview-title-hover-guard]]:visible"
            : "hidden"
          : "h-full min-h-0"}
        aria-hidden={dedicatedSurface && !navigationPreview.workspaceTarget || undefined}
        data-testid="retained-session-surface"
      >
        {/* surfaceVisible gates behavior, not paint. Only the preview list and
            its transparent title hover guard may escape inherited invisibility. */}
        {sessionContainer ? createPortal(sessionSurface, sessionContainer) : sessionSurface}
      </div>

      {/*
        TIPS: 隐藏态必须用 display:none，不能用 visibility:hidden。
        设置页（尤其是「扩展」这类长页面）一旦滚动过，其滚动容器会被提升为独立合成层；
        visibility:hidden 只是让它不可见，布局盒与合成层仍然保留，并且它是绝对定位、盖在
        会话面板之上的。切回本地工作区时旧图层来不及失效，就会在工作区页面上残留「扩展」
        页的内容。display:none 直接把它移出布局与合成，切换一帧到位。
        组件本身仍然挂载（React 状态、路由解析、请求都不丢），只是不参与排版。
      */}
      <div
        className={settingsVisible ? "absolute inset-0 z-10 bg-background" : "hidden"}
        aria-hidden={!settingsVisible || undefined}
        data-testid="workspace-settings-surface"
      >
        {(settingsMounted || settingsVisible) && <SettingsRoute
          active={settingsVisible}
          workspaceId={(settingsVisible ? appPath.workspaceId : retainedSettings.workspaceId) ?? undefined}
          routePath={settingsVisible ? location.pathname : retainedSettings.routePath}
        />}
      </div>

      <MeetingRoomHost />
      <MeetingReminderHost />
      <CalendarReminderHost onOpen={(target) => {
        requestCalendarReminderNavigation(target);
        if (!calendarVisible) navigate("/calendar");
      }} />
      <div className={appPath.view === "meetings" ? "absolute inset-0 z-10 flex bg-dls-sidebar" : "hidden"} aria-hidden={appPath.view !== "meetings" || undefined}>
        <div style={{ width: APP_NAVIGATION_RAIL_WIDTH }} className="h-full shrink-0">
          <AppNavigationRail workspaceId={activeSession.workspaceId} onOpenAccount={() => openSurfaceSettings("cloud-account", "/meetings")} onOpenHome={() => navigate(sessionPath)} onOpenApps={() => navigate(workspaceAppsRoute(activeSession.workspaceId))} onOpenChat={() => navigate(workspaceChatRoute(activeSession.workspaceId))} onOpenReviews={() => navigate(workspaceReviewsRoute(activeSession.workspaceId))} onOpenSettings={() => openSurfaceSettings("preferences", "/meetings")} onOpenTaskSearch={workspaceShellActions.openTaskSearch} onOpenCreateWorkspace={workspaceShellActions.openCreateWorkspace}/>
        </div><div className="h-full min-w-0 flex-1"><MeetingPage active={meetingsVisible} /></div>
      </div>

      {/* Keep Chat mounted from startup so the React runtime initializes the IM
          SDK and desktop skill bridge before the user first opens the surface. */}
      <div
        className={chatVisible
          ? "visible absolute inset-0 z-10 bg-background"
          : "invisible pointer-events-none absolute inset-0 z-0 bg-background"}
        aria-hidden={!chatVisible || undefined}
        data-testid="workspace-chat-surface"
      >
        <ChatPage
          workspaceId={activeSession.workspaceId}
          onOpenAccount={() => openSurfaceSettings("cloud-account", workspaceChatRoute(activeSession.workspaceId))}
          onOpenHome={() => navigate(sessionPath)}
          onOpenApps={() => navigate(workspaceAppsRoute(activeSession.workspaceId))}
          onOpenReviews={() => navigate(workspaceReviewsRoute(activeSession.workspaceId))}
          onToggleChat={() => navigate(sessionPath)}
          onOpenSettings={() => openSurfaceSettings("preferences", workspaceChatRoute(activeSession.workspaceId))}
          onOpenTaskSearch={workspaceShellActions.openTaskSearch}
          onOpenCreateWorkspace={workspaceShellActions.openCreateWorkspace}
        />
      </div>

      {appsMounted || appsVisible ? (
        <div
          className={appsVisible ? "absolute inset-0" : "hidden"}
          aria-hidden={!appsVisible || undefined}
          data-testid="workspace-apps-surface"
        >
          <AppsPage
            workspaceId={activeSession.workspaceId}
            active={appsVisible}
            onOpenAccount={() => openSurfaceSettings("cloud-account", workspaceAppsRoute(activeSession.workspaceId))}
            onOpenHome={() => navigate(sessionPath)}
            onOpenChat={() => navigate(workspaceChatRoute(activeSession.workspaceId))}
            onOpenReviews={() => navigate(workspaceReviewsRoute(activeSession.workspaceId))}
            onOpenSettings={() => openSurfaceSettings("preferences", workspaceAppsRoute(activeSession.workspaceId))}
            onOpenTaskSearch={workspaceShellActions.openTaskSearch}
            onOpenCreateWorkspace={workspaceShellActions.openCreateWorkspace}
          />
        </div>
      ) : null}

      {reviewsEnabled && reviewsVisible ? (
        <div className="absolute inset-0 flex bg-dls-sidebar mac:titlebar-drag" data-testid="workspace-reviews-surface">
          <AppNavigationRail
            workspaceId={appPath.workspaceId}
            reviewsActive
            onOpenAccount={() => openSurfaceSettings("cloud-account", location.pathname)}
            onOpenHome={() => navigate(sessionPath)}
            onOpenApps={() => navigate(workspaceAppsRoute(appPath.workspaceId))}
            onOpenChat={() => navigate(workspaceChatRoute(appPath.workspaceId))}
            onOpenReviews={() => undefined}
            onOpenSettings={() => openSurfaceSettings("preferences", location.pathname)}
            onOpenTaskSearch={workspaceShellActions.openTaskSearch}
            onOpenCreateWorkspace={workspaceShellActions.openCreateWorkspace}
          />
          {!navigationPreview.workspaceTarget && <DownloadedReviewWorkbench
            key={JSON.stringify([appPath.workspaceId, appPath.reviewId, desktopPlugins.reviewVersion])}
            workspaceId={appPath.workspaceId}
            reviewId={appPath.reviewId}
            onOpenConnection={() => navigate(workspaceSettingsRoute(appPath.workspaceId, "connect"), {
              state: { workspaceId: appPath.workspaceId, sessionId: readLastSessionFor(appPath.workspaceId), returnPath: location.pathname },
            })}
            onOpenReviewSession={(sessionId, workspaceId) => navigate(workspaceSessionRoute(workspaceId, sessionId) + (workspaceId === appPath.workspaceId ? "" : "?exact=1"))}
          />}
        </div>
      ) : null}

      {cloudDocsVisible || retainedDocs ? (
        <div className={cloudDocsVisible ? "absolute inset-0" : "hidden"} aria-hidden={!cloudDocsVisible || undefined}>
          <CloudDocsPage
            tenantId={cloudDocsVisible ? appPath.tenantId : retainedDocs!.tenantId}
            targetSearch={cloudDocsVisible ? location.search : retainedDocs!.search}
            active={cloudDocsVisible}
            workspaceId={activeSession.workspaceId}
            onAiReference={reference => {
              const sessionId = activeSession.workspaceId === MAIN_WINDOW_SESSION_WORKSPACE_ID ? null : activeSession.sessionId;
              if (!sessionId) { toast.info(t("cloud_docs.select_session")); navigate(sessionPath); return; }
              // TIPS：会话面板保持挂载，先向指定会话插入引用，再显示该会话，不能扩大其他会话的范围。
              window.dispatchEvent(new CustomEvent("jugglework:cloud-doc-reference", { detail: { sessionId, reference } }));
              openCloudDocTab(sessionId, { tenantId: reference.tenantId, workspaceId: reference.workspaceId, docId: reference.docId, title: reference.title }, reference.blockIds);
              navigate(sessionPath);
            }}
            onOpenAccount={() => openSurfaceSettings("cloud-account", location.pathname)}
            onOpenHome={() => navigate(sessionPath)}
            onOpenApps={() => navigate(workspaceAppsRoute(activeSession.workspaceId))}
            onOpenChat={() => navigate(workspaceChatRoute(activeSession.workspaceId))}
            onOpenReviews={() => navigate(workspaceReviewsRoute(activeSession.workspaceId))}
            onOpenSettings={() => openSurfaceSettings("preferences", location.pathname)}
          />
        </div>
      ) : null}

      {motionWorkspaceId ? (
        <div className="relative flex h-full min-h-0 w-full overflow-hidden bg-dls-sidebar mac:titlebar-drag" data-testid="jugglemotion-surface">
          <AppNavigationRail workspaceId={motionWorkspaceId}
            onOpenAccount={() => openSurfaceSettings("cloud-account", location.pathname)}
            onOpenHome={() => navigate(sessionPath)}
            onOpenApps={() => navigate(workspaceAppsRoute(motionWorkspaceId))}
            onOpenChat={() => navigate(workspaceChatRoute(motionWorkspaceId))}
            onOpenReviews={() => navigate(workspaceReviewsRoute(motionWorkspaceId))}
            onOpenSettings={() => openSurfaceSettings("connect", location.pathname)}
            onOpenTaskSearch={workspaceShellActions.openTaskSearch}
            onOpenCreateWorkspace={workspaceShellActions.openCreateWorkspace} />
          <AppInsetSurface>
            {/* SessionRoute owns the live project list and dialogs; render outside its hidden host. */}
            <div ref={setMotionHost} className="min-h-0 min-w-0 flex-1" />
          </AppInsetSurface>
        </div>
      ) : null}

      {juggleGameVisible ? (
        <JuggleGamePage key={appPath.workspaceId} workspaceId={appPath.workspaceId}
          onOpenAccount={() => openSurfaceSettings("cloud-account", location.pathname)}
          onOpenHome={() => navigate(sessionPath)}
          onOpenApps={() => navigate(workspaceAppsRoute(activeSession.workspaceId))}
          onOpenChat={() => navigate(workspaceChatRoute(activeSession.workspaceId))}
          onOpenReviews={() => navigate(workspaceReviewsRoute(activeSession.workspaceId))}
          onOpenSettings={() => openSurfaceSettings("connect", location.pathname)}
          onOpenTaskSearch={workspaceShellActions.openTaskSearch} />
      ) : null}

      {toonFactoryVisible ? (
        <ToonFactoryPage workspaceId={appPath.workspaceId}
          onOpenAccount={() => openSurfaceSettings("cloud-account", location.pathname)}
          onOpenHome={() => navigate(sessionPath)}
          onOpenApps={() => navigate(workspaceAppsRoute(activeSession.workspaceId))}
          onOpenChat={() => navigate(workspaceChatRoute(activeSession.workspaceId))}
          onOpenReviews={() => navigate(workspaceReviewsRoute(activeSession.workspaceId))}
          onOpenSettings={() => openSurfaceSettings("connect", location.pathname)}
          onOpenTaskSearch={workspaceShellActions.openTaskSearch} />
      ) : null}

      {automationsVisible ? (
        <div className="absolute inset-0" data-testid="workspace-automations-surface">
          <AutomationPage
            onOpenSession={openAutomationSession}
            onSessionHostChange={setAutomationSessionHost}
            onClearSession={clearAutomationSession}
            sessionSelected={automationSessionVisible}
            workspaceId={activeSession.workspaceId}
            sessionPath={sessionPath}
            onOpenAccount={() => openSurfaceSettings("cloud-account", location.pathname)}
            onOpenApps={() => navigate(workspaceAppsRoute(activeSession.workspaceId))}
            onOpenChat={() => navigate(workspaceChatRoute(activeSession.workspaceId))}
            onOpenReviews={() => navigate(workspaceReviewsRoute(activeSession.workspaceId))}
            onOpenSettings={() => openSurfaceSettings("preferences", location.pathname)}
            onOpenTaskSearch={workspaceShellActions.openTaskSearch}
            onOpenCreateWorkspace={workspaceShellActions.openCreateWorkspace}
          />
        </div>
      ) : null}

      {workflowsVisible ? (
        <div className="absolute inset-0 flex bg-dls-sidebar mac:titlebar-drag" data-testid="workspace-workflows-surface" style={{ "--jugglework-left-sidebar-width": appInsetSidebarCssWidth(sidebarWidth) } as React.CSSProperties}>
          <AppNavigationRail workspaceId={activeSession.workspaceId} onOpenAccount={() => openSurfaceSettings("cloud-account", location.pathname)} onOpenHome={() => navigate(sessionPath)} onOpenApps={() => navigate(workspaceAppsRoute(activeSession.workspaceId))} onOpenChat={() => navigate(workspaceChatRoute(activeSession.workspaceId))} onOpenReviews={() => navigate(workspaceReviewsRoute(activeSession.workspaceId))} onOpenSettings={() => openSurfaceSettings("preferences", location.pathname)} onOpenTaskSearch={workspaceShellActions.openTaskSearch} onOpenCreateWorkspace={workspaceShellActions.openCreateWorkspace}/>
          <AppInsetSurface testId="workflow-inset-surface">
            <WorkflowPage key={workflowConnection?.client?.scope} {...workflowConnection} />
          </AppInsetSurface>
        </div>
      ) : null}
      {tasksVisible ? (
        <div className="absolute inset-0" data-testid="workspace-tasks-surface">
          <TaskPage
            routeTaskId={appPath.view === "tasks" ? appPath.taskId : null}
            workspaceId={activeSession.workspaceId}
            sessionPath={sessionPath}
            onOpenAccount={() => openSurfaceSettings("cloud-account", location.pathname)}
            onOpenApps={() => navigate(workspaceAppsRoute(activeSession.workspaceId))}
            onOpenChat={() => navigate(workspaceChatRoute(activeSession.workspaceId))}
            onOpenReviews={() => navigate(workspaceReviewsRoute(activeSession.workspaceId))}
            onOpenSettings={() => openSurfaceSettings("preferences", location.pathname)}
            onOpenTaskSearch={workspaceShellActions.openTaskSearch}
            onOpenCreateWorkspace={workspaceShellActions.openCreateWorkspace}
          />
        </div>
      ) : null}

      {calendarVisible ? (
        <div className="absolute inset-0" data-testid="workspace-calendar-surface">
          <CalendarPage
            workspaceId={activeSession.workspaceId}
            sessionPath={sessionPath}
            onOpenAccount={() => openSurfaceSettings("cloud-account", location.pathname)}
            onOpenApps={() => navigate(workspaceAppsRoute(activeSession.workspaceId))}
            onOpenChat={() => navigate(workspaceChatRoute(activeSession.workspaceId))}
            onOpenReviews={() => navigate(workspaceReviewsRoute(activeSession.workspaceId))}
            onOpenSettings={() => openSurfaceSettings("preferences", location.pathname)}
            onOpenTaskSearch={workspaceShellActions.openTaskSearch}
          />
        </div>
      ) : null}
    </div>
  );
}

export function WorkspaceAppRoute() {
  return (
    <WorkspaceShellActionsProvider>
      <AppNavigationSidebarPreviewProvider>
        <WorkspaceAppRouteContent />
      </AppNavigationSidebarPreviewProvider>
    </WorkspaceShellActionsProvider>
  );
}
