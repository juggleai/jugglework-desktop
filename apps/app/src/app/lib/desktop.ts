import type { CloudDocsBridge } from './cloud-docs-types';
import { nativeDeepLinkEvent } from "./deep-link-bridge";
import type { DesktopPetBridge } from "./desktop-pet-types";
export type TerminalMetadata = {
  terminalId: string;
  binding: { workspaceId: string; sessionId: string; initialCwd: string; bindingRevision: string; executionKind: "local"; environmentId: string };
  state: "running" | "terminating" | "exited";
  exitCode: number | null;
  stale: boolean;
};

export type * from "./desktop-types";
export type {
  EngineInfo,
  JuggleWorkServerInfo,
  EngineDoctorResult,
  WorkspaceInfo,
  WorkspaceList,
  WorkspaceExportSummary,
  OpencodeCommandDraft,
  WorkspaceJuggleWorkConfig,
  AppBuildInfo,
  BrandIconApplyResult,
  BrandIconState,
  DesktopBootstrapConfig,
  EvalRelaunchResult,
  SandboxDetachedHost,
  SandboxDoctorResult,
  JuggleWorkDockerCleanupResult,
  SandboxDebugProbeResult,
  ExecResult,
  LocalSkillCard,
  LocalSkillContent,
  NukeManifestPreview,
  NukeOptions,
  NukeReceipt,
  NukeReceiptError,
  OpencodeConfigFile,
  UpdaterEnvironment,
  CacheResetResult,
} from "./desktop-types";

import type {
  BrandIconApplyResult,
  BrandIconState,
  DesktopBootstrapConfig,
  DesktopCommandArgs,
  DesktopCommandInvokers,
  DesktopCommandName,
  DesktopCommandResult,
  DesktopNotificationAction,
  EvalRelaunchResult,
  NukeManifestPreview,
  NukeOptions,
  NukeReceipt,
  WorkspaceList,
} from "./desktop-types";
import type { BrowserPanelTab } from "./desktop-types";

export type BrowserStatePayload = {
  activeTabId?: string | null;
  tabs?: BrowserPanelTab[];
};

export type BrowserProxyState = {
  proxy: { rules: string; authenticated: boolean } | null;
};

export type DesktopPluginCatalog = {
  configured: boolean;
  remoteFailed?: boolean;
  entries: {
    id: string;
    name: string;
    version: string;
    installedVersion: string | null;
    /** Local package verification by Electron main, including for offline entries. */
    verifiedInstalled?: boolean;
    enabled?: boolean;
    workshop?: boolean;
    /** Derived locally from the verified declaration, not the remote listing. */
    capabilities?: string[];
    includesHyperFrames?: boolean;
  }[];
};

export type CodeReviewWorkbenchBounds = { x: number; y: number; width: number; height: number };
export type CodeReviewWorkbenchLayout = { sidebarOpen: boolean; sidebarWidth: number };
export type CodeReviewWorkbenchRequest = { mountId: string; requestId: string; input: unknown };

// ---------------------------------------------------------------------------
// Electron bridge surface
// ---------------------------------------------------------------------------

declare global {
  interface Window {
    __JUGGLEWORK_ELECTRON__?: {
      desktopPluginDevelopment?: true;
      hyperframesPluginStatus?: () => Promise<{ verifiedInstalled: boolean; installedVersion: string | null }>;
      hyperframesChatEnabled?: boolean;
      desktopPluginCatalog?: () => Promise<DesktopPluginCatalog>;
      videoWorkshopStatus?: () => Promise<{ verifiedInstalled: boolean; installedVersion: string | null }>;
      ollamaStatus?: () => Promise<{ installed: boolean; automatic: boolean; managedLinux?: boolean }>;
      ollamaInstall?: () => Promise<"installed" | "external">;
      desktopPluginInstall?: (id: string, version: string) => Promise<void>;
      desktopPluginSetEnabled?: (id: string, enabled: boolean) => Promise<void>;
      workshopModule?: (id: string, version: string, name: "studio.mjs" | "parser.mjs") => Promise<string>;
      workshopGameAssets?: (id: string, version: string, input: unknown) => Promise<unknown>;
      desktopPluginUninstall?: (id: string) => Promise<void>;
      codeReviewPluginAvailable?: (workspaceId: string) => Promise<boolean>;
      codeReviewPluginOpen?: (workspaceId: string, snapshot: import("@jugglework/types/reviews").ReviewWorkbenchSnapshot) => Promise<void>;
      codeReviewWorkbenchMount?: (scope: { mountId: string; workspaceId: string; reviewId: string | null; bounds: CodeReviewWorkbenchBounds; layout: CodeReviewWorkbenchLayout }) => Promise<void>;
      codeReviewWorkbenchBounds?: (mountId: string, bounds: CodeReviewWorkbenchBounds, layout: CodeReviewWorkbenchLayout) => Promise<void>;
      codeReviewWorkbenchRailHint?: (mountId: string, hint: { label: string; centerY: number; dark: boolean } | null) => Promise<void>;
      codeReviewWorkbenchClose?: (mountId: string) => Promise<void>;
      codeReviewWorkbenchOnRequest?: (listener: (request: CodeReviewWorkbenchRequest) => void) => () => void;
      codeReviewWorkbenchReply?: (reply: { mountId: string; requestId: string; result?: unknown; error?: string }) => Promise<void>;
      onGameInitialized?: (callback: (event: import("@jugglework/types/desktop-ipc").JuggleGameInitialized) => void) => () => void;
      cloudDocs?: CloudDocsBridge;
      nativeActions?: import("../../react-app/domains/native-actions/types").NativeActionsBridge;
      desktopNotifications?: {
        /** 订阅主进程已校验的系统通知动作。 */
        onAction?: (callback: (action: DesktopNotificationAction) => void) => () => void;
      };
      pet?: DesktopPetBridge;
      invokeDesktop?: <C extends DesktopCommandName>(
        command: C,
        ...args: DesktopCommandArgs<C>
      ) => Promise<DesktopCommandResult<C>>;
      shell?: {
        openExternal?: (url: string) => Promise<{ ok: boolean; error?: string } | void>;
        relaunch?: () => Promise<void>;
      };
      system?: {
        getArchitectureInfo?: () => Promise<{
          appArch: string;
          appArchLabel: string;
          systemArch: string;
          systemArchLabel: string;
          mismatch: boolean;
          platform: "darwin" | "linux" | "windows";
          version: string;
          downloadUrl: string | null;
          releaseUrl: string | null;
        }>;
        getMicrophoneStatus?: () => Promise<{
          platform: string;
          status: string;
        }>;
        askMicrophoneAccess?: () => Promise<{
          platform: string;
          before?: string;
          after?: string;
          status?: string;
          granted: boolean;
        }>;
      };
      migration?: {
        readSnapshot?: () => Promise<unknown>;
        ackSnapshot?: () => Promise<{ ok: boolean; moved: boolean }>;
      };
      brandIcon?: {
        apply?: (url: string | null) => Promise<BrandIconApplyResult>;
        getState?: () => Promise<BrandIconState>;
      };
      dev?: {
        evalRelaunch?: () => Promise<EvalRelaunchResult>;
      };
      nuke?: {
        preview?: (options?: NukeOptions) => Promise<NukeManifestPreview>;
        execute?: (options?: NukeOptions) => Promise<NukeReceipt>;
      };
      updater?: {
        getChannel?: () => Promise<{
          channel: "stable" | "alpha";
          feedUrl: string;
          manifestUrl: string;
          currentVersion: string;
        }>;
        setChannel?: (channel: "stable" | "alpha") => Promise<{
          channel: "stable" | "alpha";
          feedUrl: string;
          manifestUrl: string;
          currentVersion: string;
        }>;
        check?: (channel?: "stable" | "alpha", targetVersion?: string) => Promise<{
          available: boolean;
          currentVersion?: string;
          latestVersion?: string | null;
          releaseDate?: string | null;
          releaseNotes?: unknown;
          channel?: "stable" | "alpha";
          feedUrl?: string;
          reason?: string;
          code?: string;
          statusCode?: number;
          manifestUrl?: string;
          updateId?: string | null;
          candidate?: {
            updateId: string;
            version: string;
            targetVersion: string | null;
            channel: "stable" | "alpha";
            feedUrl: string;
            manifestUrl: string;
            arch: string;
            artifactUrl: string | null;
            sha512: string | null;
          } | null;
        }>;
        download?: (updateId: string) => Promise<{
          ok: boolean;
          reason?: string;
          code?: string;
          updateId?: string;
        }>;
        installAndRestart?: (updateId: string) => Promise<{
          ok: boolean;
          reason?: string;
          code?: string;
          updateId?: string;
        }>;
        onDownloadProgress?: (callback: (data: {
          updateId: string | null;
          transferred: number;
          total: number;
          percent: number;
          bytesPerSecond: number;
          delta: number;
        }) => void) => () => void;
      };
      fileWindow?: import("@jugglework/types/file-window").FileWindowBridge;
      fileEditor?: import("@jugglework/types/file-editor").FileEditorBridge;
      office?: {
        /** 用于文件 tab、产物、正文及附件的统一切文件检查。 */
        confirmFileSwitch?: (input: { workspaceId: string; sessionId: string; path: string }) => Promise<boolean>;
        /** 释放未发送引用，不能改变已接收轮次。 */
        releaseReferences?: (input: { workspaceId: string; sessionId: string; referenceIds: string[] }) => Promise<unknown>;
        /** 定位仍有效的草稿选区，不用文字搜索替代坐标。 */
        revealSelection?: (input: { workspaceId: string; sessionId: string; referenceId: string }) => Promise<unknown>;
        /** 接收原生文档发往所属聊天草稿的有限请求。 */
        onComposerRequest?: (callback: (input: import("@jugglework/types/office").OfficeComposerRequest) => Promise<unknown>) => () => void;
        /** 当前字体请求状态；目录中尚未使用的字体不计为缺失。 */
        resources?: (documentId?: string) => Promise<{ fontFailures?: number; coreFailures?: number; readyOnReopen?: boolean; retryableFonts?: number } | null>;
        /** 预取缺失字体，下次打开生效；不刷新模型或改变文档声明。 */
        retryFonts?: (documentId: string) => Promise<void>;
        /** 订阅文档资源状态变化。 */
        onResourcesChanged?: (callback: (input: { documentId: string | null }) => void) => () => void;
        show: (input: { workspaceId: string; documentId: string; bounds: { x: number; y: number; width: number; height: number }; activate?: boolean }) => Promise<{ here: boolean } | void>;
        snapshot?: (documentId: string) => Promise<string | null>;
        hide: (documentId: string, snapshot?: boolean) => Promise<string | void>;
        close: (workspaceId: string, documentId: string) => Promise<boolean>;
        destroy: (documentId: string) => Promise<void>;
        /** 原生确认后重新打开故障文档的已保存版本；取消返回 null。 */
        recover?: (workspaceId: string, documentId: string) => Promise<import("@jugglework/types/office").OfficeDocumentSession | null>;
        /** 同步文档故障及恢复结果，保留文件标签身份。 */
        onDocumentChanged?: (callback: (document: import("@jugglework/types/office").OfficeDocumentSession) => void) => () => void;
        onClosed: (callback: (input: { documentId: string; workspaceId: string; path: string; sessionId: string }) => void) => () => void;
        /** 宿主恢复前台时重新上报当前文件区域，避免旧原生视图残留。 */
        onLayoutInvalidated?: (callback: () => void) => () => void;
        onLocation?: (callback: (input: { documentId: string; here: boolean }) => void) => () => void;
      };
      browser?: {
        show?: (bounds: { x: number; y: number; width: number; height: number }, context?: { tabId: string; workspaceId: string | null; sessionId: string; local: boolean }) => Promise<void>;
        hide?: () => Promise<void>;
        openUrl?: (url: string, provider?: "auto" | "builtin" | "external") => Promise<{
          provider: "builtin";
          browser_url: string;
          target_id: string;
          tab_id: string;
          url: string;
        }>;
        navigate?: (url: string) => Promise<void>;
        openLocalPreview?: (url: string, context: { tabId: string; workspaceId: string | null; sessionId: string; local: boolean }, fromLauncher?: boolean) => Promise<{ tabId: string }>;
        back?: () => Promise<void>;
        forward?: () => Promise<void>;
        reload?: () => Promise<void>;
        setBounds?: (bounds: { x: number; y: number; width: number; height: number }) => Promise<void>;
        getState?: () => Promise<BrowserStatePayload | null>;
        ensureTab?: () => Promise<BrowserStatePayload>;
        createTab?: (url?: string, launcherId?: string) => Promise<{ tabId: string }>;
        closeTab?: (tabId: string) => Promise<string | null>;
        closeAllTabs?: () => Promise<string[]>;
        selectTab?: (tabId: string) => Promise<string>;
        reorderTabs?: (tabIds: string[]) => Promise<BrowserPanelTab[]>;
        listTabs?: () => Promise<BrowserPanelTab[]>;
        setProxy?: (proxy?: string | null) => Promise<BrowserProxyState>;
        getProxy?: () => Promise<BrowserProxyState>;
        showTabContextMenu?: (tabId: string, point?: { x: number; y: number }) => Promise<void>;
        destroy?: () => Promise<void>;
        onStateChange?: (callback: (state: BrowserStatePayload) => void) => () => void;
        onPanelOpened?: (callback: () => void) => () => void;
        onPanelClosed?: (callback: () => void) => () => void;
      };
      terminal?: {
        open: (target: { workspaceId: string; sessionId: string }) => Promise<TerminalMetadata>;
        read: (terminalId: string, cursor: number) => Promise<TerminalMetadata & { data: string; cursor: number; gap: boolean }>;
        write?: (terminalId: string, data: string) => Promise<void>;
        resize?: (terminalId: string, cols: number, rows: number) => Promise<void>;
        terminate: (terminalId: string) => Promise<TerminalMetadata>;
        restart: (terminalId: string) => Promise<TerminalMetadata>;
      };
      juggleChat?: {
        setSkillEvent?: (callback: (payload: {
          requestId: string;
          source: string;
          module: string;
          action: string;
          args?: Record<string, unknown>;
          meta?: Record<string, unknown>;
        }) =>
          | { ok: true; data?: unknown }
          | { ok: false; error?: { code?: string; message: string }; message?: string }
          | Promise<
              | { ok: true; data?: unknown }
              | { ok: false; error?: { code?: string; message: string }; message?: string }
            >) => () => void;
      };
      meta?: {
        desktopBootstrap?: DesktopBootstrapConfig | null;
        initialDeepLinks?: string[];
        platform?: "darwin" | "linux" | "windows";
        version?: string;
      };
    };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function invokeElectronHelper<C extends DesktopCommandName>(
  command: C,
  ...args: DesktopCommandArgs<C>
): Promise<DesktopCommandResult<C>> {
  const invokeDesktop = window.__JUGGLEWORK_ELECTRON__?.invokeDesktop;
  if (!invokeDesktop) {
    throw new Error(`Electron desktop helper is unavailable: ${command}`);
  }
  return (await invokeDesktop(command, ...args)) as DesktopCommandResult<C>;
}

// Pure utility — resolves the selected workspace ID from a workspace list
// payload, handling legacy fields.
export function resolveWorkspaceListSelectedId(
  list: Pick<WorkspaceList, "selectedId" | "activeId"> & Partial<Pick<WorkspaceList, "workspaces">> | null | undefined,
): string {
  const selectedId = list?.selectedId?.trim() || "";
  const activeId = list?.activeId?.trim() || "";
  if (!Array.isArray(list?.workspaces)) return selectedId || activeId;

  const workspaces = list.workspaces.filter((workspace) => !workspace.fileAssistantManaged && !workspace.hidden);
  const workspaceIds = new Set(
    workspaces.map((workspace) => workspace.id?.trim()).filter((id): id is string => Boolean(id)),
  );
  if (selectedId && workspaceIds.has(selectedId)) return selectedId;
  if (activeId && workspaceIds.has(activeId)) return activeId;
  return workspaces.find((workspace) => workspace.id?.trim())?.id?.trim() || "";
}

// ---------------------------------------------------------------------------
// Desktop bridge (Electron IPC proxy)
// ---------------------------------------------------------------------------

// All bridge methods are implemented via invokeDesktop IPC. The Proxy
// automatically maps property access to `invokeDesktop(propertyName, ...args)`.
// Per-command signatures come from the shared DesktopCommandMap contract
// (packages/types/src/desktop-ipc.ts), so every destructured export below is
// precisely typed against what the Electron main process implements.

type DesktopBridge = DesktopCommandInvokers & {
  resolveWorkspaceListSelectedId: typeof resolveWorkspaceListSelectedId;
};

type DesktopBridgeFn = (...args: unknown[]) => Promise<unknown>;

const electronBridge: Record<string, DesktopBridgeFn> = {};

// The cast is inherent to the Proxy pattern: the target is an empty cache and
// members are fabricated on access. The contract typing above is what keeps
// it honest (command names + signatures are checked on both sides).
export const desktopBridge = new Proxy(electronBridge, {
  get(target, prop) {
    if (typeof prop !== "string") return undefined;

    // resolveWorkspaceListSelectedId is a pure function, not an IPC call
    if (prop === "resolveWorkspaceListSelectedId") {
      return resolveWorkspaceListSelectedId;
    }

    const cached = target[prop];
    if (cached) return cached;

    const fn = async (...args: unknown[]) => {
      const invokeDesktop = window.__JUGGLEWORK_ELECTRON__?.invokeDesktop;
      if (!invokeDesktop) {
        throw new Error(`Electron desktop helper is unavailable: ${prop}`);
      }
      // The Proxy is the one dynamic point in the bridge: `prop` is whatever
      // property was accessed, already constrained by the DesktopBridge
      // surface this Proxy is exported as.
      return invokeDesktop(
        prop as DesktopCommandName,
        ...(args as DesktopCommandArgs<DesktopCommandName>),
      );
    };
    target[prop] = fn;
    return fn;
  },
}) as unknown as DesktopBridge;

// ---------------------------------------------------------------------------
// desktopFetch — proxies requests through the Electron main process. In recent
// Electron versions renderer fetch can stall on a loopback HTTP server hosted
// by the same app, so main selects Node fetch for loopback URLs and Electron's
// network stack for external traffic.
// ---------------------------------------------------------------------------

type DesktopFetchMainOptions = {
  timeoutMs?: number;
  agentContextDiagnosticsDeadlineAtMs?: number;
};

async function desktopFetchThroughMain(
  input: RequestInfo | URL,
  init?: RequestInit,
  options: DesktopFetchMainOptions = {},
): Promise<Response> {
  // Extract method/headers/body from either a Request object or the (input, init)
  // pair. The OpenCode SDK calls fetch(request) (no init), so reading these only
  // from `init` would silently drop the Authorization header and the POST body
  // — the remote would then reject every request with "Invalid bearer token".
  let url: string;
  let method: string | undefined;
  let headers: Record<string, string> | undefined;
  let body: string | undefined;
  let bodyBytes: Uint8Array | undefined;

  if (typeof Request !== "undefined" && input instanceof Request) {
    url = input.url;
    method = init?.method ?? input.method;
    const headersSource = init?.headers ? new Headers(init.headers) : input.headers;
    headers = Object.fromEntries(headersSource.entries());
    if (typeof init?.body === "string") {
      body = init.body;
    } else if (init?.body instanceof FormData || init?.body instanceof Blob) {
      const request = new Request(url, { method, headers, body: init.body });
      headers = Object.fromEntries(request.headers.entries());
      bodyBytes = new Uint8Array(await request.arrayBuffer());
    } else if (input.body) {
      // Binary media and multipart bodies cannot round-trip through UTF-8.
      const contentType = headersSource.get("content-type") ?? "";
      if (/^(?:multipart\/form-data|video\/|audio\/|image\/|application\/octet-stream)/i.test(contentType)) {
        bodyBytes = new Uint8Array(await input.clone().arrayBuffer());
      } else {
        body = await input.clone().text();
      }
    }
  } else {
    url = typeof input === "string" ? input : input.toString();
    method = init?.method;
    headers = init?.headers ? Object.fromEntries(new Headers(init.headers).entries()) : undefined;
    body = typeof init?.body === "string" ? init.body : undefined;
    if (init?.body instanceof FormData || init?.body instanceof Blob) {
      // Let Request supply the boundary: manually setting Content-Type here
      // would make it disagree with the serialized form body.
      const request = new Request(url, { method: method ?? "POST", headers, body: init.body });
      headers = Object.fromEntries(request.headers.entries());
      bodyBytes = new Uint8Array(await request.arrayBuffer());
    }
  }

  const diagnosticsDeadlineAtMs = options.agentContextDiagnosticsDeadlineAtMs;
  const signal = init?.signal ?? (typeof Request !== "undefined" && input instanceof Request ? input.signal : undefined);
  if (signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
  const request = invokeElectronHelper("__fetch", url, {
    method,
    headers,
    body,
    bodyBytes,
    timeoutMs: options.timeoutMs,
    agentContextDiagnostics: diagnosticsDeadlineAtMs === undefined
      ? undefined
      : { deadlineAtMs: diagnosticsDeadlineAtMs },
  });
  const result = signal
    ? await new Promise<Awaited<typeof request>>((resolve, reject) => {
        const onAbort = () => reject(new DOMException("The operation was aborted.", "AbortError"));
        signal.addEventListener("abort", onAbort, { once: true });
        request.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
      })
    : await request;

  // Response constructor rejects bodies for null-body status codes, so we
  // must pass null instead of an empty string for those.
  const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
  const responseBody = NULL_BODY_STATUSES.has(result.status) ? null : result.body;

  return new Response(responseBody, {
    status: result.status,
    statusText: result.statusText,
    headers: result.headers,
  });
}

export const desktopFetch: typeof globalThis.fetch = async (input, init) => {
  return desktopFetchThroughMain(input, init);
};

export async function desktopFetchViaMain(input: RequestInfo | URL, init?: RequestInit, timeoutMs?: number): Promise<Response> {
  return desktopFetchThroughMain(input, init, { timeoutMs });
}

export async function desktopFetchAgentContextDiagnostics(
  input: RequestInfo | URL,
  init: RequestInit,
  deadlineAtMs: number,
): Promise<Response> {
  return desktopFetchThroughMain(input, init, {
    agentContextDiagnosticsDeadlineAtMs: deadlineAtMs,
  });
}

// ---------------------------------------------------------------------------
// Convenience wrappers
// ---------------------------------------------------------------------------

export async function openDesktopUrl(url: string): Promise<void> {
  const openExternal = window.__JUGGLEWORK_ELECTRON__?.shell?.openExternal;
  if (openExternal) {
    const result = await openExternal(url);
    if (result && result.ok === false) {
      throw new Error(result.error ?? "Failed to open browser");
    }
    return;
  }
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export async function openDesktopPath(target: string): Promise<void> {
  const result = await invokeElectronHelper("__openPath", target);
  if (typeof result === "string" && result.trim()) {
    throw new Error(result);
  }
}

/**
 * 用原生对话框导出工作区文件副本；取消不产生文件。
 * @param workspaceRoot 本机工作区根目录
 * @param relativePath 已确认文件的相对路径
 * @param title 对话框标题
 */
export async function saveDesktopArtifactCopy(workspaceRoot: string, relativePath: string, title: string): Promise<string | null> {
  return invokeElectronHelper("saveArtifactCopy", { workspaceRoot, relativePath, title });
}

export async function revealDesktopItemInDir(target: string): Promise<void> {
  const result = await invokeElectronHelper("__revealItemInDir", target);
  if (typeof result === "string" && result.trim()) {
    throw new Error(result);
  }
}

export async function getDesktopFileIcon(target: string, size?: "small" | "normal" | "large"): Promise<string | null> {
  return invokeElectronHelper("__getFileIcon", target, size);
}

export async function applyBrandAppName(appName: string | null): Promise<string> {
  const result = await invokeElectronHelper("__applyBrandAppName", appName);
  return result.appName;
}

export async function applyBrandIcon(url: string | null): Promise<BrandIconApplyResult> {
  const apply = typeof window !== "undefined" ? window.__JUGGLEWORK_ELECTRON__?.brandIcon?.apply : undefined;
  if (!apply) return { ok: false, reason: "bridge-unavailable" };
  return apply(url);
}

export async function getBrandIconState(): Promise<BrandIconState | null> {
  const getState = typeof window !== "undefined" ? window.__JUGGLEWORK_ELECTRON__?.brandIcon?.getState : undefined;
  return getState ? getState() : null;
}

export async function evalRelaunchDesktopApp(): Promise<EvalRelaunchResult> {
  const relaunch = typeof window !== "undefined" ? window.__JUGGLEWORK_ELECTRON__?.dev?.evalRelaunch : undefined;
  if (!relaunch) {
    throw new Error("Electron eval relaunch helper is unavailable.");
  }
  return relaunch();
}

export type DesktopApplication = {
  name: string;
  appPath: string;
  icon: string | null;
};

export async function getDesktopApplicationsForFile(target: string): Promise<DesktopApplication[]> {
  return invokeElectronHelper("__getApplicationsForFile", target);
}

export async function openDesktopWithApp(target: string, appPath: string): Promise<void> {
  const result = await invokeElectronHelper("__openWithApp", target, appPath);
  if (typeof result === "string" && result.trim()) {
    throw new Error(result);
  }
}

export async function relaunchDesktopApp(): Promise<void> {
  await window.__JUGGLEWORK_ELECTRON__?.shell?.relaunch?.();
}

export async function getDesktopHomeDir(): Promise<string> {
  return invokeElectronHelper("__homeDir");
}

export async function joinDesktopPath(...parts: string[]): Promise<string> {
  return invokeElectronHelper("__joinPath", ...parts);
}

export async function setDesktopZoomFactor(value: number): Promise<boolean> {
  return invokeElectronHelper("__setZoomFactor", value);
}

export async function subscribeDesktopDeepLinks(
  handler: (urls: string[]) => void,
): Promise<() => void> {
  const listener = (event: Event) => {
    const customEvent = event as CustomEvent<string[]>;
    if (Array.isArray(customEvent.detail)) {
      handler(customEvent.detail);
    }
  };
  window.addEventListener(nativeDeepLinkEvent, listener as EventListener);
  const initialUrls = window.__JUGGLEWORK_ELECTRON__?.meta?.initialDeepLinks;
  if (Array.isArray(initialUrls) && initialUrls.length > 0) {
    handler(initialUrls);
  }
  return () => {
    window.removeEventListener(nativeDeepLinkEvent, listener as EventListener);
  };
}

/**
 * Host operating system reported by the Electron preload, or null on web.
 * Callers use this to tell apart branding that the running process can apply
 * from branding the startup path owns.
 */
export function desktopHostPlatform(): "darwin" | "linux" | "windows" | null {
  if (typeof window === "undefined") return null;
  return window.__JUGGLEWORK_ELECTRON__?.meta?.platform ?? null;
}

export function readInitialDesktopBootstrapConfig(): DesktopBootstrapConfig | null | undefined {
  if (typeof window === "undefined") return undefined;
  return window.__JUGGLEWORK_ELECTRON__?.meta?.desktopBootstrap;
}

// ---------------------------------------------------------------------------
// Re-export bridge methods as named functions (preserves existing import API)
// ---------------------------------------------------------------------------

const {
  engineStart,
  runtimeStatus,
  workspaceActivate,
  workspaceBootstrap,
  workspaceSetSelected,
  workspaceSetRuntimeActive,
  workspaceCreate,
  workspaceCreateRemote,
  workspaceUpdateRemote,
  workspaceUpdateDisplayName,
  workspaceForget,
  workspaceAddAuthorizedRoot,
  workspaceExportConfig,
  workspaceImportConfig,
  workspaceJuggleWorkRead,
  workspaceJuggleWorkWrite,
  opencodeCommandList,
  opencodeCommandWrite,
  opencodeCommandDelete,
  engineStop,
  engineDispose,
  engineRestart,
  appBuildInfo,
  getDesktopBootstrapConfig,
  debugDesktopBootstrapConfig,
  clearDesktopBootstrapConfig,
  setDesktopBootstrapConfig,
  connectLinkVerify,
  connectLinkAccept,
  nukeJuggleWorkAndOpencodeConfigPreview,
  nukeJuggleWorkAndOpencodeConfigAndExit,
  sandboxStart,
  sandboxDoctor,
  sandboxStop,
  sandboxCleanupJuggleWorkContainers,
  sandboxDebugProbe,
  juggleworkServerInfo,
  juggleworkServerRestart,
  runtimeBootstrap,
  engineInfo,
  engineDoctor,
  pickDirectory,
  pickWorkflow,
  openWorkflowResult,
  pickFile,
  saveFile,
  saveFileContent,
  engineInstall,
  desktopNotificationShow,
  importSkill,
  installSkillTemplate,
  listLocalSkills,
  readLocalSkill,
  writeLocalSkill,
  uninstallSkill,
  listSkillFiles,
  skillhubInstalled,
  skillhubSearch,
  skillhubInstall,
  npmPackageReadme,
  readProjectInstructions,
  writeProjectInstructions,
  getGitBranch,
  updaterEnvironment,
  readOpencodeConfig,
  writeOpencodeConfig,
  resetJuggleWorkState,
  resetOpencodeCache,
  opencodeMcpAuth,
  setWindowDecorations,
  desktopRemoteControlSettingsRead,
  desktopRemoteControlSettingsUpdate,
  desktopRemoteControlStopAll,
  desktopRemoteControlContextSync,
  desktopRemoteControlEnroll,
  desktopRemoteControlReregisterAndEnable,
  desktopRemoteControlCredentialDelete,
  desktopRemoteControlStatusRead,
  juggleGameOpen,
  juggleGameAction,
  juggleGameLayout,
  juggleGameClose,
  toonFactoryOpen,
  toonFactoryHide,
  toonFactoryClose,
  toonFactoryCloseAndClearGrants,
  toonFactoryRestart,
  toonFactoryLayout,
  toonFactorySnapshot,
  toonFactoryStatus,
  toonFactoryProjectState,
  toonFactoryEnter,
  toonFactoryChooseProject,
  toonFactoryOpenProject,
  toonFactoryAuthorizeProject,
  toonFactoryRenameProject,
  toonFactoryRemoveProject,
} = desktopBridge;

export {
  juggleGameOpen,
  juggleGameAction,
  juggleGameLayout,
  juggleGameClose,
  toonFactoryOpen,
  toonFactoryHide,
  toonFactoryClose,
  toonFactoryCloseAndClearGrants,
  toonFactoryRestart,
  toonFactoryLayout,
  toonFactorySnapshot,
  toonFactoryStatus,
  toonFactoryProjectState,
  toonFactoryEnter,
  toonFactoryChooseProject,
  toonFactoryOpenProject,
  toonFactoryAuthorizeProject,
  toonFactoryRenameProject,
  toonFactoryRemoveProject,
  engineStart,
  runtimeStatus,
  workspaceActivate,
  workspaceBootstrap,
  workspaceSetSelected,
  workspaceSetRuntimeActive,
  workspaceCreate,
  workspaceCreateRemote,
  workspaceUpdateRemote,
  workspaceUpdateDisplayName,
  workspaceForget,
  workspaceAddAuthorizedRoot,
  workspaceExportConfig,
  workspaceImportConfig,
  workspaceJuggleWorkRead,
  workspaceJuggleWorkWrite,
  opencodeCommandList,
  opencodeCommandWrite,
  opencodeCommandDelete,
  engineStop,
  engineDispose,
  engineRestart,
  appBuildInfo,
  getDesktopBootstrapConfig,
  debugDesktopBootstrapConfig,
  clearDesktopBootstrapConfig,
  setDesktopBootstrapConfig,
  connectLinkVerify,
  connectLinkAccept,
  nukeJuggleWorkAndOpencodeConfigPreview,
  nukeJuggleWorkAndOpencodeConfigAndExit,
  sandboxStart,
  sandboxDoctor,
  sandboxStop,
  sandboxCleanupJuggleWorkContainers,
  sandboxDebugProbe,
  juggleworkServerInfo,
  juggleworkServerRestart,
  runtimeBootstrap,
  engineInfo,
  engineDoctor,
  pickDirectory,
  pickWorkflow,
  openWorkflowResult,
  pickFile,
  saveFile,
  saveFileContent,
  engineInstall,
  desktopNotificationShow,
  importSkill,
  installSkillTemplate,
  listLocalSkills,
  readLocalSkill,
  writeLocalSkill,
  uninstallSkill,
  listSkillFiles,
  skillhubInstalled,
  skillhubSearch,
  skillhubInstall,
  npmPackageReadme,
  readProjectInstructions,
  writeProjectInstructions,
  getGitBranch,
  updaterEnvironment,
  readOpencodeConfig,
  writeOpencodeConfig,
  resetJuggleWorkState,
  resetOpencodeCache,
  opencodeMcpAuth,
  setWindowDecorations,
  desktopRemoteControlSettingsRead,
  desktopRemoteControlSettingsUpdate,
  desktopRemoteControlStopAll,
  desktopRemoteControlContextSync,
  desktopRemoteControlEnroll,
  desktopRemoteControlReregisterAndEnable,
  desktopRemoteControlCredentialDelete,
  desktopRemoteControlStatusRead,
};

export function focusMeetingWindow(target: "main" | "meeting"): Promise<void> {
  return invokeElectronHelper("meetingWindowFocus", target);
}

export function readMeetingDesktopConfig() {
  return invokeElectronHelper("meetingConfigGet");
}

export async function requestMeetingDevicePermission(kind: "camera" | "microphone" | "screen", prompt = true) {
  if (!window.__JUGGLEWORK_ELECTRON__?.invokeDesktop) return { granted: true, status: "browser-managed" };
  return invokeElectronHelper("meetingMediaPermission", kind, prompt);
}
export function openMeetingPrivacySettings(kind: "camera" | "microphone" | "screen") {
  return invokeElectronHelper("meetingPrivacySettings", kind);
}

export function readMeetingWindowState() {
  return invokeElectronHelper("meetingWindowState");
}

export function markMeetingMiniReady() {
  return invokeElectronHelper("meetingMiniReady");
}
export function readMeetingShareCaptureId() {
  return invokeElectronHelper("meetingShareCaptureId");
}
export function releaseMeetingShareCapture(captureId: string) {
  return invokeElectronHelper("meetingShareCaptureRelease", captureId);
}
export function setMeetingSharePresentation(sharing: boolean, captureId?: string, keepMeetingVisible = false) {
  return invokeElectronHelper("meetingSharePresentation", sharing, captureId, keepMeetingVisible);
}

export function listMeetingScreenSources(requestId: string) {
  return invokeElectronHelper("meetingScreenSources", requestId);
}
export function chooseMeetingScreenSource(requestId: string, sourceId: string | null) {
  return invokeElectronHelper("meetingScreenChoose", requestId, sourceId);
}

export function openMeetingWhiteboard(input: { meetingId: string }) {
  return invokeElectronHelper("meetingWhiteboardOpen", input);
}
export function saveMeetingWhiteboard(input: { meetingId: string; whiteboardId: string; content: string }) {
  return invokeElectronHelper("meetingWhiteboardSave", input);
}
export function exportMeetingWhiteboard(input: { title?: string; kind: "png" | "excalidraw"; data: string }) {
  return invokeElectronHelper("meetingWhiteboardExport", input);
}
export function readMeetingAnnotationState() {
  return invokeElectronHelper("meetingAnnotationState");
}
export function readMeetingWindowShareTarget() {
  return invokeElectronHelper("meetingWindowShareTarget");
}
export function setMeetingWindowShareReady(input: DesktopCommandArgs<"meetingWindowShareReady">[0]) {
  return invokeElectronHelper("meetingWindowShareReady", input);
}
export function writeMeetingSemanticAnnotation(input: import("@jugglework/types/desktop-ipc").MeetingSemanticKey & (
  { command: "mode"; mode: "pointer" } | { command: "mode"; mode: "draw"; style: { tool: "laser" | "pen" | "highlighter" | "rectangle" | "ellipse" | "arrow" | "eraser"; color: string; size: number; highlight: boolean } } |
  { command: "abort" } | { command: "apply-preview"; previewRevision: number; epoch: number; hiddenElementIds: string[];
    scene: import("@jugglework/types/desktop-ipc").MeetingSemanticScene } | { command: "apply-lasers"; laserRevision: number; epoch: number;
    lasers: import("@jugglework/types/desktop-ipc").MeetingSemanticLaser[] } | { command: "apply-scene"; sceneRevision: number;
    scene: import("@jugglework/types/desktop-ipc").MeetingSemanticScene; history: { canUndo: boolean; canClear: boolean } })) {
  return invokeElectronHelper("meetingSemanticAnnotationWrite", input);
}
export function openMeetingAnnotation(expectedSpace?: import("@jugglework/types/desktop-ipc").MeetingAnnotationDrawingSpace) {
  return invokeElectronHelper("meetingAnnotationOpen", expectedSpace);
}
export function startMeetingAnnotationCollab(expectedSpace?: import("@jugglework/types/desktop-ipc").MeetingAnnotationDrawingSpace) {
  return invokeElectronHelper("meetingAnnotationCollabStart", expectedSpace);
}
export function writeMeetingAnnotationCollabScene(input: { collabId: string; revision: number;
  scene: import("@jugglework/types/desktop-ipc").MeetingSemanticScene; history: { canUndo: boolean; canClear: boolean } }) {
  return invokeElectronHelper("meetingAnnotationCollabScene", input);
}
export function closeMeetingAnnotation(input?: { shareStopped?: boolean }) {
  return invokeElectronHelper("meetingAnnotationClose", input);
}
