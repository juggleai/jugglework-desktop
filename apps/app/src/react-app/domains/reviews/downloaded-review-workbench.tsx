/** @jsxImportSource react */
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";

import { readDenSettings, readDenUserId } from "@/app/lib/den";
import { denSessionClearingEvent, denSessionRevokedEvent, denSessionUpdatedEvent, denSettingsChangedEvent, type DenSessionUpdatedDetail } from "@/app/lib/den-session-events";
import { workspaceBootstrap, workspaceSetSelected, type CodeReviewWorkbenchBounds, type CodeReviewWorkbenchLayout } from "@/app/lib/desktop";
import { JuggleWorkServerError } from "@/app/lib/jugglework-server";
import { isOrdinaryWorkspace } from "@/app/lib/workspace-visibility";
import { Button } from "@/components/ui/button";
import { currentLocale } from "@/i18n";
import { AppInsetSurface } from "@/react-app/shell/app-inset-surface";
import { AppSecondarySidebarTopControls } from "@/react-app/shell/app-secondary-sidebar-top-controls";
import { AppSecondarySidebarResizeHandle } from "@/react-app/shell/app-secondary-sidebar-resize-handle";
import { useUiStateStore } from "@/react-app/shell/ui-state-store";
import { APP_INSET_SIDEBAR_OFFSET, appInsetSidebarCssWidth, appInsetSidebarWidth, useWorkspaceShellLayout } from "@/react-app/shell/workspace-shell-layout";
import { APP_NAVIGATION_RAIL_WIDTH } from "@/react-app/shell/app-navigation-rail";
import { findPositionedRailHint, hasCloudDocsOccluder, intersectsCloudDocs } from "../cloud-docs/cloud-docs-visibility";
import { getResolvedThemeMode } from "@/app/theme";
import { createReviewWorkbenchDispatch, ReviewWorkbenchError, ReviewWorkbenchRevokedError } from "./review-workbench-dispatch";
import { useReviewWorkspaceEndpoint } from "./use-review-workspace-endpoint";

const text = (en: string, zh: string) => currentLocale() === "zh" ? zh : en;
const visible = () => typeof document === "undefined" || !document.hidden;
function subscribeVisibility(change: () => void) {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", change);
  return () => document.removeEventListener("visibilitychange", change);
}

function authority() {
  const { baseUrl, authToken, activeOrgId } = readDenSettings();
  return JSON.stringify([baseUrl, authToken, activeOrgId, readDenUserId()]);
}

function requestError(error: unknown) {
  if (error instanceof ReviewWorkbenchError) return error.message;
  if (error instanceof JuggleWorkServerError) {
    const code = /^[a-z][a-z0-9_]{0,79}$/.test(error.code) ? ` (${error.code})` : "";
    return `Code Review operation failed${code}. Refresh the review before retrying.`;
  }
  return error instanceof Error && error.message === "INVALID_REVIEW_PLUGIN_REQUEST"
    ? "Invalid or unsupported Code Review request." : "Code Review could not complete this request. Check your workspace and GitHub connection, then retry.";
}

function mountError(error: unknown) {
  if (error instanceof ReviewWorkbenchError) return error.message;
  const code = error instanceof Error ? error.message.match(/\bDESKTOP_PLUGIN_[A-Z_]+\b/)?.[0] : undefined;
  switch (code) {
    case "DESKTOP_PLUGIN_NOT_INSTALLED":
    case "DESKTOP_PLUGIN_UNSUPPORTED_REVIEW_BUNDLE":
    case "DESKTOP_PLUGIN_UNSUPPORTED_REVIEW_BRIDGE":
      return text("Install a compatible full Code Review package from Plugins, then retry.", "请在插件页面安装兼容的完整版代码审查，再重试。");
    case "DESKTOP_PLUGIN_WORKSPACE_DENIED":
    case "DESKTOP_PLUGIN_REVIEW_CONTEXT_REVOKED":
      return text("Code Review access changed. Select an authorized local workspace and retry.", "代码审查权限已变化。请选择已授权的本地工作区后重试。");
    default:
      return text("Could not open the signed Code Review workbench. Check the installation and retry.", "无法打开已签名的代码审查工作台。请检查安装后重试。") + (code ? ` (${code})` : "");
  }
}

export function DownloadedReviewWorkbench(props: {
  workspaceId: string;
  reviewId: string | null;
  onOpenConnection: () => void;
  onOpenReviewSession: (sessionId: string, workspaceId: string) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const visibleDocument = useSyncExternalStore(subscribeVisibility, visible, visible);
  return visibleDocument ? <ReviewWorkbenchMount key={attempt} {...props} retry={() => setAttempt(value => value + 1)} /> : null;
}

function ReviewWorkbenchMount({ workspaceId, reviewId, onOpenConnection, onOpenReviewSession, retry }: Parameters<typeof DownloadedReviewWorkbench>[0] & { retry: () => void }) {
  const element = useRef<HTMLDivElement>(null);
  const sidebarOpen = useUiStateStore(state => state.sidebarOpen);
  const toggleSidebar = useUiStateStore(state => state.toggleSidebar);
  const { leftSidebarWidth, leftSidebarResizing, startLeftSidebarResize } = useWorkspaceShellLayout({ expandedRightWidth: 520 });
  const layoutRef = useRef<CodeReviewWorkbenchLayout>({ sidebarOpen, sidebarWidth: appInsetSidebarWidth(leftSidebarWidth) });
  const scheduleBounds = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    layoutRef.current = { sidebarOpen, sidebarWidth: appInsetSidebarWidth(leftSidebarWidth) };
    scheduleBounds.current?.();
  }, [sidebarOpen, leftSidebarWidth]);
  const actions = useRef({ onOpenConnection, onOpenReviewSession });
  useLayoutEffect(() => { actions.current = { onOpenConnection, onOpenReviewSession }; }, [onOpenConnection, onOpenReviewSession]);
  const { endpoint, loading, error: workspaceError } = useReviewWorkspaceEndpoint(workspaceId, true);
  const [failure, setFailure] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const bridge = window.__JUGGLEWORK_ELECTRON__;
  const { codeReviewWorkbenchMount: mount, codeReviewWorkbenchBounds: setBounds, codeReviewWorkbenchClose: close,
    codeReviewWorkbenchOnRequest: onRequest, codeReviewWorkbenchReply: reply } = bridge ?? {};
  const supported = Boolean(mount && setBounds && close && onRequest && reply);

  useLayoutEffect(() => {
    const host = element.current;
    if (!host || loading || workspaceError || !endpoint || endpoint.isRemote || endpoint.workspaceId !== workspaceId ||
        !mount || !setBounds || !close || !onRequest || !reply) return;
    setReady(false);
    setFailure(null);
    const mountId = crypto.randomUUID();
    const lifetime = new AbortController();
    const { signal } = lifetime;
    const initialAuthority = authority();
    let unsubscribe: (() => void) | undefined;
    let started = false;
    let mounted = false;
    let frame = 0;
    let mountTimeout: number | undefined;
    let navigating = false;
    let previousBounds: CodeReviewWorkbenchBounds | undefined;
    let previousLayout: CodeReviewWorkbenchLayout | undefined;
    const sendRailHint = window.__JUGGLEWORK_ELECTRON__?.codeReviewWorkbenchRailHint;
    let hintKey = "";
    let mirroredHint: HTMLElement | undefined;
    const syncRailHint = (rect?: DOMRect) => {
      if (!sendRailHint) return;
      const node = rect ? findPositionedRailHint() : undefined;
      const target = node && rect && intersectsCloudDocs(node, rect) && node.dataset.appRailTooltip ? node : undefined;
      if (target !== mirroredHint) {
        mirroredHint?.removeAttribute("data-review-mirrored-rail-hint");
        target?.setAttribute("data-review-mirrored-rail-hint", "");
        mirroredHint = target;
      }
      const box = target?.getBoundingClientRect();
      const hint = target && box && rect ? {
        label: target.dataset.appRailTooltip!, centerY: Math.round(box.top + box.height / 2 - rect.top),
        dark: getResolvedThemeMode() === "dark",
      } : null;
      const key = hint ? JSON.stringify(hint) : "";
      if (key === hintKey) return;
      hintKey = key;
      void sendRailHint(mountId, hint).catch(() => {});
    };
    const pending = new Set<string>();

    function dispose() {
      if (signal.aborted) return;
      syncRailHint();
      lifetime.abort();
      window.clearTimeout(mountTimeout);
      unsubscribe?.();
      if (started) void close!(mountId).catch(() => {});
    }
    function fail(error: unknown) {
      if (signal.aborted) return;
      dispose();
      setFailure(mountError(error));
    }
    const revoke = () => fail(new Error("DESKTOP_PLUGIN_REVIEW_CONTEXT_REVOKED"));
    const checkIdentity = () => { if (authority() !== initialAuthority) revoke(); };
    const checkSession = (event: Event) => {
      const { reason } = (event as CustomEvent<DenSessionUpdatedDetail>).detail ?? {};
      if (reason === "account_switched" || reason === "organization_switched" || reason === "signed_out") revoke();
      else checkIdentity();
    };
    const assertCurrent = () => {
      checkIdentity();
      signal.throwIfAborted();
      if (document.hidden || !host.isConnected) throw new ReviewWorkbenchError("Code Review is not visible.");
    };
    async function verifyWorkspace(syncSelection = false) {
      const state = await workspaceBootstrap();
      assertCurrent();
      if (!state.workspaces.some(workspace => workspace.id === workspaceId && workspace.workspaceType === "local" && isOrdinaryWorkspace(workspace))) {
        revoke();
        signal.throwIfAborted();
      }
      if (state.selectedId === workspaceId) return;
      // Synchronize only on explicit route entry, never on a guest request.
      if (syncSelection) {
        await workspaceSetSelected(workspaceId);
        assertCurrent();
        await verifyWorkspace();
        return;
      }
      revoke();
      signal.throwIfAborted();
    }

    const dispatch = createReviewWorkbenchDispatch({ endpoint, initialReviewId: reviewId, signal, assertCurrent, verifyWorkspace: () => verifyWorkspace() });
    const syncBounds = () => {
      if (signal.aborted || frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        if (signal.aborted) return;
        const rect = host.getBoundingClientRect();
        const x = Math.max(0, Math.round(rect.left));
        const y = Math.max(0, Math.round(rect.top));
        const bounds = { x, y, width: Math.max(0, Math.round(Math.min(rect.right, window.innerWidth)) - x), height: Math.max(0, Math.round(Math.min(rect.bottom, window.innerHeight)) - y) };
        const layout = { ...layoutRef.current, sidebarWidth: Math.round(Math.min(layoutRef.current.sidebarWidth, Math.max(156, window.innerWidth - 320))) };
        if (document.hidden || hasCloudDocsOccluder(rect)) { bounds.width = 0; bounds.height = 0; }
        syncRailHint(mounted && bounds.width && bounds.height ? rect : undefined);
        if (!started && bounds.width && bounds.height) {
          started = true;
          previousBounds = bounds;
          previousLayout = layout;
          mountTimeout = window.setTimeout(() => fail(new ReviewWorkbenchError(text(
            "Opening Code Review timed out. Check the package installation and retry.", "打开代码审查超时。请检查插件安装后重试。",
          ))), 60_000);
          void verifyWorkspace(true).then(() => {
            assertCurrent();
            return mount({ mountId, workspaceId, reviewId, bounds, layout });
          }).then(() => {
            window.clearTimeout(mountTimeout);
            if (signal.aborted) { void close(mountId).catch(() => {}); return; }
            mounted = true;
            setReady(true);
            syncBounds();
          }, fail);
        } else if (mounted && previousBounds && (bounds.x !== previousBounds.x || bounds.y !== previousBounds.y ||
          bounds.width !== previousBounds.width || bounds.height !== previousBounds.height ||
          layout.sidebarOpen !== previousLayout?.sidebarOpen || layout.sidebarWidth !== previousLayout?.sidebarWidth)) {
          previousBounds = bounds;
          previousLayout = layout;
          void setBounds(mountId, bounds, layout).catch(fail);
        }
      });
    };

    // Install the scoped dispatcher before mount: the guest may call during load.
    try {
      unsubscribe = onRequest(request => {
        if (signal.aborted || !started || request?.mountId !== mountId || typeof request.requestId !== "string" ||
            !request.requestId || request.requestId.length > 256 || pending.has(request.requestId)) return;
        const { requestId } = request;
        pending.add(requestId);
        void (async () => {
          try {
            if (navigating) throw new ReviewWorkbenchError("Code Review is closing.");
            const { result, navigation } = await dispatch(request.input);
            assertCurrent();
            if (navigating) throw new ReviewWorkbenchError("Code Review is closing.");
            if (navigation) navigating = true;
            try {
              await reply({ mountId, requestId, result });
              if (navigation) assertCurrent();
            } catch (error) {
              fail(error);
              return;
            }
            if (navigation) {
              dispose();
              if (navigation.type === "connect") actions.current.onOpenConnection();
              else actions.current.onOpenReviewSession(navigation.sessionId, navigation.workspaceId);
            }
          } catch (error) {
            if (error instanceof ReviewWorkbenchRevokedError) fail(error);
            else if (!signal.aborted) await reply({ mountId, requestId, error: requestError(error) }).catch(fail);
          } finally {
            pending.delete(requestId);
          }
        })();
      });
    } catch (error) { fail(error); return; }

    const resize = new ResizeObserver(syncBounds);
    resize.observe(host);
    const overlays = new MutationObserver(syncBounds);
    overlays.observe(document.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ["data-state", "data-open", "data-closed", "aria-modal", "hidden", "class", "style", "data-theme"] });
    window.addEventListener("resize", syncBounds);
    document.addEventListener("visibilitychange", syncBounds);
    window.addEventListener(denSettingsChangedEvent, checkIdentity);
    window.addEventListener("storage", checkIdentity);
    window.addEventListener(denSessionUpdatedEvent, checkSession);
    window.addEventListener(denSessionClearingEvent, revoke);
    window.addEventListener(denSessionRevokedEvent, revoke);
    scheduleBounds.current = syncBounds;
    syncBounds();
    return () => {
      scheduleBounds.current = undefined;
      dispose();
      if (frame) window.cancelAnimationFrame(frame);
      resize.disconnect();
      overlays.disconnect();
      window.removeEventListener("resize", syncBounds);
      document.removeEventListener("visibilitychange", syncBounds);
      window.removeEventListener(denSettingsChangedEvent, checkIdentity);
      window.removeEventListener("storage", checkIdentity);
      window.removeEventListener(denSessionUpdatedEvent, checkSession);
      window.removeEventListener(denSessionClearingEvent, revoke);
      window.removeEventListener(denSessionRevokedEvent, revoke);
    };
  }, [close, endpoint, loading, mount, onRequest, reply, reviewId, setBounds, workspaceError, workspaceId]);

  const message = !supported ? text("This desktop build does not support the downloaded Code Review workbench. Update the desktop app.", "此桌面版本不支持下载版代码审查工作台，请更新桌面应用。")
    : failure ?? (loading ? null : endpoint?.isRemote ? text("Downloaded Code Review requires a local workspace.", "下载版代码审查需要本地工作区。")
      : workspaceError || !endpoint || endpoint.workspaceId !== workspaceId ? text("The workspace server is unavailable. Open a local workspace and retry.", "工作区服务不可用。请打开本地工作区后重试。") : null);
  return <div className="flex min-h-0 min-w-0 flex-1" style={{
    "--jugglework-left-sidebar-width": appInsetSidebarCssWidth(leftSidebarWidth),
  } as CSSProperties}>
    <AppSecondarySidebarTopControls sidebarOpen={sidebarOpen} onToggleSidebar={toggleSidebar} />
    {sidebarOpen && <div className="absolute top-0 z-50 hidden h-11 w-0 md:block" style={{ left: APP_NAVIGATION_RAIL_WIDTH + APP_INSET_SIDEBAR_OFFSET }}>
      <AppSecondarySidebarResizeHandle resizing={leftSidebarResizing} onPointerDown={startLeftSidebarResize} />
    </div>}
    <AppInsetSurface testId="review-inset-surface">
      <div ref={element} className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center" data-testid="downloaded-review-workbench">
        {message ? <div className="max-w-lg space-y-4 p-6 text-center">
          <p role="alert" className="text-sm text-dls-secondary">{message}</p>
          {supported && <Button variant="outline" onClick={retry}>{text("Retry", "重试")}</Button>}
        </div> : !ready && <p role="status" className="text-sm text-dls-secondary">{text("Opening signed Code Review…", "正在打开已签名的代码审查…")}</p>}
      </div>
    </AppInsetSurface>
  </div>;
}
