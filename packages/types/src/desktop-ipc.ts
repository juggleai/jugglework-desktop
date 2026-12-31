/**
 * Shared contract for the Electron desktop IPC bridge.
 *
 * Producer: apps/desktop/electron/main.mjs — `desktopCommandHandlers`, typed
 * via JSDoc against `DesktopCommandHandlers` so missing/extra/renamed
 * commands fail `typecheck:electron`.
 * Consumer: apps/app/src/app/lib/desktop.ts — the `desktopBridge` Proxy and
 * its named exports derive per-command signatures from `DesktopCommandMap`.
 *
 * Every command sent over the `jugglework:desktop` channel has exactly one
 * entry here: `args` is the tuple the renderer passes, `result` what the
 * main process resolves. Results marked `unknown` are not yet modeled —
 * tighten them instead of widening call sites.
 */
import type { ConnectLinkVerifyFailure, ConnectLinkVerifyResult } from "./connect-link.js";
import type { DesktopRemoteFeatureGates } from "./desktop-remote-control.js";
import type { WorkspaceWire } from "./workspace.js";

// ---------------------------------------------------------------------------
// Payload shapes (moved from apps/app/src/app/lib/desktop-types.ts, which
// re-exports them — keep that file as the app-side import path).
// ---------------------------------------------------------------------------

export type OpencodeExecutionEnvEntry = {
  name: string;
  value: string;
  redacted: boolean;
};

export type OpencodeExecutionSnapshot = {
  command: string;
  args: string[];
  cwd: string;
  env: OpencodeExecutionEnvEntry[];
};

export type EngineInfo = {
  running: boolean;
  runtime: "direct";
  managedByServer: boolean;
  baseUrl: string | null;
  projectDir: string | null;
  hostname: string | null;
  port: number | null;
  opencodeUsername: string | null;
  opencodePassword: string | null;
  opencodeBinPath: string | null;
  opencodeBinSource: string | null;
  pid: number | null;
  lastStdout: string | null;
  lastStderr: string | null;
  execution: OpencodeExecutionSnapshot | null;
};

export type DesktopDocsNotificationAction = {
  type: "docs.open";
  contractVersion: 1;
  source: {
    server: string;
    userId: string;
    tenantId: string;
    authFingerprint: string;
  };
  payload: {
    contractVersion: 1;
    eventId: string;
    tenantId: string;
    pageId: string;
    commentId?: string;
    kind: string;
    occurredAt: string;
    part: "group" | "direct";
  };
  conversationId: string;
};

export type DesktopNotificationAction = DesktopDocsNotificationAction;

export type DesktopNotificationInput = {
  title: string;
  body?: string;
  href?: string;
  silent?: boolean;
  action?: DesktopNotificationAction;
};

export type DesktopNotificationResult =
  | { ok: true }
  | { ok: false; reason: string };

export type JuggleWorkServerInfo = {
  running: boolean;
  remoteAccessEnabled: boolean;
  host: string | null;
  port: number | null;
  baseUrl: string | null;
  connectUrl: string | null;
  mdnsUrl: string | null;
  lanUrl: string | null;
  clientToken: string | null;
  ownerToken: string | null;
  hostToken: string | null;
  managedOpencodeBinPath: string | null;
  managedOpencodeBinSource: string | null;
  pid: number | null;
  lastStdout: string | null;
  lastStderr: string | null;
  managedOpencodeExecution: OpencodeExecutionSnapshot | null;
};

export type RuntimeLifecycleState = "idle" | "cleaning" | "starting" | "healthy" | "error" | "stopping";

export type RuntimeStatus = {
  lifecycleState: RuntimeLifecycleState;
  engine: EngineInfo & { lifecycleState: RuntimeLifecycleState };
  juggleworkServer: JuggleWorkServerInfo;
};

export type WorkspaceActivateInput = {
  workspacePath: string;
  name?: string | null;
};

export type WorkspaceActivation = {
  id: string;
  path: string;
  name: string;
};

export type EngineDoctorResult = {
  found: boolean;
  inPath: boolean;
  resolvedPath: string | null;
  resolvedSource: string | null;
  version: string | null;
  supportsServe: boolean;
  notes: string[];
  serveHelpStatus: number | null;
  serveHelpStdout: string | null;
  serveHelpStderr: string | null;
};

export type WorkspaceList = {
  selectedId?: string;
  watchedId?: string | null;
  activeId?: string | null;
  workspaces: WorkspaceWire[];
};

export type WorkspaceExportSummary = {
  outputPath: string;
  included: number;
  excluded: string[];
};

export type BrandIconApplyResult = { ok: boolean; reason?: string };
export type BrandIconState = { applied: boolean; sourceUrl: string | null; reason: string | null };
export type EvalRelaunchResult = { ok: true };

export type OpencodeCommandDraft = {
  name: string;
  description?: string;
  template: string;
  agent?: string;
  model?: string;
  subtask?: boolean;
};

export type WorkspaceJuggleWorkConfig = {
  version: number;
  workspace?: {
    name?: string | null;
    createdAt?: number | null;
    preset?: string | null;
  } | null;
  authorizedRoots: string[];
  reload?: {
    auto?: boolean;
    resume?: boolean;
  } | null;
};

export type AppBuildInfo = {
  version: string;
  gitSha?: string | null;
  buildEpoch?: string | null;
  juggleworkDevMode?: boolean;
  os?: string | null;
  arch?: string | null;
};

/** Org + first-skill identity shared by the handoff and prepared records. */
export type DesktopBootstrapOrgSkill = {
  orgId: string;
  orgName: string;
  orgSlug: string;
  skillId: string;
  skillTitle: string;
};

export type DesktopBootstrapConfig = {
  baseUrl: string;
  apiBaseUrl?: string | null;
  requireSignin: boolean;
  brandAppName?: string | null;
  brandLogoUrl?: string | null;
  brandIconUrl?: string | null;
  writtenAt?: string | null;
  fromFile?: boolean;
  claimLinks?: Array<{
    id: string;
    role: string;
    token?: string;
    url: string;
    expiresAt: string;
  }> | null;
  handoff?: (DesktopBootstrapOrgSkill & {
    grant: string;
    denBaseUrl: string;
    createdAt: string;
  }) | null;
  prepared?: (DesktopBootstrapOrgSkill & {
    skillsDir: string;
    skillPath: string;
    preparedAt: string;
  }) | null;
};

export type SandboxDetachedHost = {
  juggleworkUrl: string;
  token: string;
  ownerToken?: string | null;
  hostToken: string;
  port: number;
  /** "none" | "docker" | "microsandbox" today; kept open like WorkspaceWire. */
  sandboxBackend?: string | null;
  sandboxRunId?: string | null;
  sandboxContainerName?: string | null;
};

/** @deprecated Use SandboxDetachedHost. */
export type SandboxDoctorResult = {
  installed: boolean;
  daemonRunning: boolean;
  permissionOk: boolean;
  ready: boolean;
  clientVersion?: string | null;
  serverVersion?: string | null;
  error?: string | null;
  debug?: {
    candidates: string[];
    selectedBin?: string | null;
    versionCommand?: {
      status: number;
      stdout: string;
      stderr: string;
    } | null;
    infoCommand?: {
      status: number;
      stdout: string;
      stderr: string;
    } | null;
  } | null;
};

export type JuggleWorkDockerCleanupResult = {
  candidates: string[];
  removed: string[];
  errors: string[];
};

export type SandboxDebugProbeResult = {
  startedAt: number;
  finishedAt: number;
  runId: string;
  workspacePath: string;
  ready: boolean;
  doctor: SandboxDoctorResult;
  detachedHost?: SandboxDetachedHost | null;
  dockerInspect?: {
    status: number;
    stdout: string;
    stderr: string;
  } | null;
  dockerLogs?: {
    status: number;
    stdout: string;
    stderr: string;
  } | null;
  cleanup: {
    containerName?: string | null;
    containerRemoved: boolean;
    removeResult?: {
      status: number;
      stdout: string;
      stderr: string;
    } | null;
    workspaceRemoved: boolean;
    errors: string[];
  };
  error?: string | null;
};

export type ExecResult = {
  ok: boolean;
  status: number;
  stdout: string;
  stderr: string;
};

export type LocalSkillCard = {
  name: string;
  path: string;
  description?: string;
  trigger?: string;
  /** 技能来源：project=项目级（可管理），global=全局（只读）。 */
  scope?: "project" | "global";
};

/** SkillHub 技能市场检索返回的单个技能条目。 */
export type SkillHubSkill = {
  /** 技能目录提供的展示信息，旧版本或自建源可能缺失。 */
  catalog?: { id?: string; icon?: string; installs?: number; examples?: string[] };
  id: number;
  slug: string;
  displayName: string;
  summary?: string;
  namespace: string;
  downloadCount?: number;
  starCount?: number;
  ratingAvg?: number;
  updatedAt?: string;
  headlineVersion?: { version?: string } | null;
  resolutionMode?: string;
};

/** SkillHub 技能市场检索的分页结果。 */
export type SkillHubSearchResult = {
  items: SkillHubSkill[];
  total: number;
  page: number;
  size: number;
};

/** 技能目录下的单个文件条目。 */
export type SkillFileEntry = {
  /** 相对技能根目录的路径，如 `references/x.md`。 */
  relPath: string;
  /** 文件字节数。 */
  size: number;
};

/** SkillHub 技能安装结果。 */
export type SkillHubInstallResult = {
  ok: boolean;
  installedPath?: string;
  skippedEntries?: string[];
  stdout?: string;
  stderr?: string;
  status?: number;
  message?: string;
};

/**
 * npm 包 README 的查询结果，供渲染端提取环境变量键建议。
 * @param packageName 实际查询的包名
 * @param found 是否成功取到该包的 README
 * @param readme README 原文，超长时截断
 * @param homepage 包的 npm 页面地址，供 UI 提供「查看说明文档」直达入口
 */
export type NpmPackageReadme = {
  packageName: string;
  found: boolean;
  readme: string;
  homepage: string;
};

export type LocalSkillContent = {
  path: string;
  content: string;
};

export type OpencodeConfigFile = {
  path: string;
  exists: boolean;
  content: string | null;
};

export type UpdaterEnvironment = {
  supported: boolean;
  reason: string | null;
  executablePath: string | null;
  appBundlePath: string | null;
};

export type CacheResetResult = {
  removed: string[];
  missing: string[];
  errors: string[];
};

export type NukeManifestPreview = {
  deletePaths: string[];
  bootstrapPath: string;
  preserveBootstrapPath: string | null;
  partitions: string[];
};

export type NukeOptions = {
  preserveBootstrap: boolean;
};

export type NukeReceiptError = {
  path: string;
  message: string;
  code?: string;
};

export type NukeReceipt = {
  deleted: string[];
  pendingRetry: string[];
  errors: NukeReceiptError[];
  preservedBootstrap: boolean;
  relaunchMode: "cleanup_worker" | "direct";
  workerScheduled: boolean;
};

export type DesktopFetchInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  bodyBytes?: Uint8Array;
  timeoutMs?: number;
  agentContextDiagnostics?: {
    deadlineAtMs: number;
  };
};

export type DesktopFetchResult = {
  status: number;
  statusText: string;
  headers: [string, string][];
  /** 新宿主保留原始字节，字符串兼容旧宿主及诊断接口。 */
  body: string | ArrayBuffer;
};

export type WorkspaceCreateInput = {
  projectType?: "motion";
  motionProjectId?: string;
  /** Register a server-created workspace without changing desktop selection. */
  registerOnly?: boolean;
  folderPath: string;
  name?: string | null;
  preset?: string | null;
  workspaceId?: string | null;
};

export type WorkspaceCreateRemoteInput = {
  baseUrl: string;
  remoteType?: "jugglework" | "opencode" | null;
  directory?: string | null;
  displayName?: string | null;
  juggleworkHostUrl?: string | null;
  /** Bearer token for JuggleWork client routes. */
  juggleworkToken?: string | null;
  /** Legacy bearer/client token. */
  juggleworkClientToken?: string | null;
  /** Host-admin token; omission on update preserves the stored value. */
  juggleworkHostToken?: string | null;
  juggleworkWorkspaceId?: string | null;
  juggleworkWorkspaceName?: string | null;
  sandboxBackend?: string | null;
  sandboxRunId?: string | null;
  sandboxContainerName?: string | null;
};

export type WorkspaceUpdateRemoteInput = WorkspaceCreateRemoteInput & {
  workspaceId: string;
};

export type UiControlBridgeInfo = {
  baseUrl?: string;
  token?: string;
};

export type ComputerUsePermissions = {
  ok: boolean;
  accessibility: boolean;
  screenRecording: boolean;
  error?: string;
};

export type RunningAppsResult = {
  ok: boolean;
  apps: string[];
};

export type DesktopRemoteControlSettings = {
  schemaVersion: 1;
  enabled: boolean;
  /** 等待远程任务时阻止应用和系统进入空闲休眠，但允许显示器关闭。 */
  preventSleepWhileWaiting: boolean;
  backgroundMode: boolean;
  launchAtLogin: boolean;
  allowBusySessionSteer: boolean;
  allowBusySessionEnqueue: boolean;
};

export type DesktopRemoteControlAgentContext = {
  schemaVersion: 1;
  signedIn: boolean;
  controlPlaneBaseUrl: string | null;
  userId: string | null;
  organizationId: string | null;
  policyFresh: boolean;
  featureGates: DesktopRemoteFeatureGates;
  policyVersion: string | null;
  validatedAt: string | null;
};

export type DesktopRemoteControlAgentStatus = {
  schemaVersion: 1;
  state:
    | "stopped"
    | "disabled"
    | "waiting_for_context"
    | "unenrolled"
    | "connecting"
    | "awaiting_welcome"
    | "connected"
    | "backoff"
    | "verifying_revocation"
    | "revoked"
    | "error";
  started: boolean;
  connected: boolean;
  enrolled: boolean;
  revoked: boolean;
  revocationPending: boolean;
  locallyDisabled: boolean;
  localControlEnabled: boolean;
  activeControlSessionCount: number;
  /** Content-free count of in-flight remote commands. */
  remoteOperationCount: number;
  controllerDisplayNames: string[];
  lifecycleGeneration: number;
  connectionGeneration: number | null;
  lastErrorCode: string | null;
  enrollmentAuthorized: boolean;
  replacementPending: boolean;
  replacementStatus: "idle" | "succeeded" | "failed";
  replacementErrorCode: DesktopRemoteControlReregisterErrorCode | null;
  /** Content-free snapshot captured before replacement failure cleanup. */
  replacementFailure: DesktopRemoteControlReplacementFailure | null;
};

export type DesktopRemoteControlReplacementFailure = {
  stage: "eligibility" | "stop" | "enrollment" | "enable" | "startup" | "welcome" | "pending_policy";
  code: string;
  agentErrorCode: string | null;
  closeCode: number | null;
  lifecycleGeneration: number;
  connectionGeneration: number | null;
};

export type DesktopRemoteControlReregisterErrorCode =
  | "replacement_in_progress"
  | "not_eligible"
  | "stop_failed"
  | "enrollment_failed"
  | "enable_failed"
  | "startup_failed"
  | "cancelled";

export type DesktopRemoteControlReregisterError = {
  code: DesktopRemoteControlReregisterErrorCode;
  message: string;
  retryable: boolean;
};

export type DesktopRemoteControlReregisterResult =
  | {
      ok: true;
      status: DesktopRemoteControlAgentStatus;
      error: null;
    }
  | {
      ok: false;
      status: DesktopRemoteControlAgentStatus;
      error: DesktopRemoteControlReregisterError;
    };

export type DesktopRemoteControlPolicyScope = {
  controlPlaneBaseUrl: string;
  userId: string;
  organizationId: string;
};

export type JuggleGameStatus = "draft" | "building" | "ready" | "failed";
/** One row of the workshop's file panel: what the preview ships, by name and size, never bytes. */
export type JuggleGameFileEntry = { name: string; bytes: number };
export type JuggleGameTemplate = {
  cached?: boolean;
  version?: string;
  genre?: string;
  coverSha256?: string;
  bytes?: number;
  sha256?: string;
  id: string;
  title: string;
  description: string;
  orientation: "portrait" | "landscape";
  kind: "template" | "kit";
  logic: boolean;
  license: string;
};
export type JuggleGameChecks = {
  validate?: { ok: boolean; errors: number; warnings: number; stale: boolean };
  playtest?: { ok: boolean; verified: boolean; via?: "human" | "auto"; stale: boolean; failures: number; ms?: number };
  /** Rules evidence: it answers "do the rules terminate and agree", never "does the game play". */
  simulate?: {
    ok: boolean;
    over: boolean;
    winners: string[];
    tick: number | null;
    scripts?: string | string[] | null;
    stale: boolean;
    ms?: number;
    at?: string;
  };
  cover?: { orientation: "landscape" | "portrait"; width: number; height: number; file: string; stale: boolean; at?: string };
};
export type JuggleGameInitialized = { workspaceId: string; sessionId: string; gameProjectId: string };
export type JuggleGameProject = {
  gameWorkspaceId?: string;
  workspacePath?: string;
  sessionIds?: string[];
  id: string;
  title: string;
  status: JuggleGameStatus;
  revision: string;
  speed: number;
  /** Present only while the playable files still match the initial template. */
  starterTitle?: string;
  starterUnchanged?: boolean;
  remixOf?: string;
  sessionId?: string;
  brief?: string;
  /** The project ships a rules module, so simulation is meaningful and playtesting is not the only evidence. */
  logic?: boolean;
  externalEdit?: boolean;
  checks?: JuggleGameChecks;
  cover?: string;
  /** Set only when the card came from a newer app: it can be read and exported, not edited. */
  formatVersion?: number;
  readOnly?: boolean;
};
export type JuggleGameIssue = { level: "error" | "warning"; code: string; message: string; file?: string; hint?: string };
export type JuggleGameFile = { name: string; content?: string; base64?: string };
/** A runnable package is not a backup: one goes to a player, the other goes back into the workshop. */
export type JuggleGameArtifact = "runtime" | "backup";
export type JuggleGameExportFormat = "zip" | "playable";
export type JuggleGameAction =
  | { kind: "create"; brief: string; templateId?: string }
  | { kind: "remix"; title: string; templateId?: string }
  | { kind: "templates" }
  | { kind: "remote-catalog"; cacheOnly?: boolean }
  | { kind: "remote-cover"; templateId: string; version: string }
  | { kind: "pick-workspace-folder"; templateId: string }
  | { kind: "create-workspace"; selectedFolder?: string; version?: string; draft: { kind: "remix"; title: string; templateId?: string } | { kind: "create"; brief: string; templateId?: string } }
  | { kind: "try-template"; templateId: string; version?: string }
  | { kind: "stop-template" }
  | { kind: "open"; id: string; revision?: string; confirmExternal?: boolean }
  | { kind: "export"; id: string; revision?: string; confirmExternal?: boolean; artifact?: JuggleGameArtifact; format?: JuggleGameExportFormat }
  | { kind: "validate"; id: string }
  | { kind: "bind"; id: string; revision: string; sessionId: string }
  | { kind: "status"; id: string; status: JuggleGameStatus }
  | { kind: "tune"; id: string; revision: string; speed: number }
  | { kind: "files"; id: string }
  | { kind: "file"; id: string; path: string }
  | { kind: "write"; id: string; revision: string; files: JuggleGameFile[]; deletePaths?: string[]; replaceAll?: boolean };
export type JuggleGameResult = {
  coverUrl?: string;
  gameWorkspaceId?: string;
  workspaceRoot?: string;
  projects?: JuggleGameProject[];
  templates?: JuggleGameTemplate[];
  project?: JuggleGameProject;
  exported?: boolean;
  /** The save dialog was dismissed: nothing was written and nothing failed. */
  canceled?: boolean;
  artifact?: JuggleGameArtifact;
  format?: JuggleGameExportFormat;
  /** Files, bytes and the revision the artifact was built from: what the summary needs to show. */
  files?: number;
  bytes?: number;
  path?: string;
  /** True when the project moved on while the artifact was being written. */
  revisionChanged?: boolean;
  legacyDirectory?: boolean;
  /** The file panel's inventory, sent by `{ kind: "files" }`. */
  listing?: JuggleGameFileEntry[];
  /** A single read file, sent by `{ kind: "file" }`; binary answers with base64 instead of text. */
  name?: string;
  text?: string;
  base64?: string;
  binary?: boolean;
  ok?: boolean;
  issues?: JuggleGameIssue[];
  warnings?: JuggleGameIssue[];
  revision?: string;
};

export type ToonFactoryStatus = {
  running: boolean;
  workspaceId: string | null;
  error: string | null;
};

export type ToonFactoryBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
  clipLeft?: number;
  borderRadius?: number;
};

export type ToonFactoryProject = {
  directory: string;
  name: string;
  lastOpenedAt: number;
};

export type ToonFactoryProjectState = {
  projects: ToonFactoryProject[];
  currentDirectory: string | null;
};

export type ToonFactoryProjectOpenResult = ToonFactoryProjectState & {
  mode: "created" | "imported";
};

// ---------------------------------------------------------------------------
// The command map
// ---------------------------------------------------------------------------

export type MeetingWindowShareTarget = {
  kind: "window";
  captureId: string;
  sourceId: string;
  pid: number;
} & ({ platform?: "darwin"; windowId: number } | {
  platform: "win32";
  windowId: string;
  processStartedAt: string;
});

export type MeetingScreenSource = {
  id: string;
  kind: "screen" | "window";
  /** 当前应用主窗口，固定排在列表首位。 */
  isMainWindow?: boolean;
  name: string;
  thumbnail: string;
  appIcon: string;
  appKey: string;
};

export type MeetingSemanticPointerBatch = { sessionId: string; epoch: number; inputSeq: number; phase: "down" | "move" | "up" | "cancel"; points: { x: number; y: number }[] };
export type MeetingSemanticKey = { captureId: string; annotationId: string; nativeSessionId: string; generation: number };
export type MeetingSemanticTool =
  { tool: "pointer"; color: string; size: number } |
  { tool: "laser" | "pen" | "highlighter" | "rectangle" | "ellipse" | "arrow" | "eraser"; color: string; size: number };
export type MeetingSemanticSceneElement =
  { type: "stroke"; id: string; color: string; size: number; highlight: boolean; points: number[] } |
  { type: "shape"; id: string; kind: "rectangle" | "ellipse" | "arrow"; color: string; size: number; x1: number; y1: number; x2: number; y2: number };
export type MeetingSemanticScene = { size: { width: number; height: number }; elements: MeetingSemanticSceneElement[]; lasers: [] };
/** The identity and unscaled coordinate space of the annotation presenter. */
export type MeetingAnnotationDrawingSpace = { id: string; size: MeetingSemanticScene["size"] };
/** Semantic pre-open state. These codes never contain source identity or native diagnostics. */
export type MeetingAnnotationPreparationReason =
  | "not-published" | "missing-window-identity" | "native-unavailable" | "unsupported-environment"
  | "compositor-failed" | "invalid-compositor-size" | "waiting-for-geometry" | "geometry-rejected" | "geometry-timeout";
export type MeetingWindowShareReadyInput = { captureId: string } & (
  { ready: boolean; pixelSize?: MeetingSemanticScene["size"]; reason?: never; resizeAnnotationId?: never } |
  { ready: false; reason: "compositor-failed"; pixelSize?: never; resizeAnnotationId?: never } |
  /** Composited frame after a resize close or startup resize-frame request, correlated to its ID. */
  { ready: true; pixelSize: MeetingSemanticScene["size"]; resizeAnnotationId: string; reason?: never }
);
export type MeetingSemanticLaser = { stroke: Extract<MeetingSemanticSceneElement, { type: "stroke" }>; opacity: number };
export type MeetingSemanticCapabilities = {
  backend: "windows-semantic";
  selected: true;
  tools: ["pointer", "laser", "pen", "highlighter", "ellipse", "rectangle", "arrow", "eraser"];
  history: ["undo", "clear"];
};
/** DOM event `jugglework:meeting:annotation-collab` on the main window. */
export type MeetingAnnotationCollabEvent = { collabId: string } & (
  { kind: "op"; op: { kind: "stroke"; element: Extract<MeetingSemanticSceneElement, { type: "stroke" }> | Extract<MeetingSemanticSceneElement, { type: "shape" }> } |
    { kind: "erase"; ids: string[] } | { kind: "undo" } | { kind: "clear" } } |
  { kind: "closed" }
);

export type MeetingSemanticNativeEvent = MeetingSemanticKey & { seq: number } & (
  { kind: "opened"; size: { width: number; height: number }; capabilities: MeetingSemanticCapabilities } |
  { kind: "pointer"; batch: MeetingSemanticPointerBatch } |
  { kind: "state"; state: "active" | "minimized" | "resized" | "unknown" | "closed" | "unsupported-dpi"; epoch: number; input: boolean; visible: boolean } |
  { kind: "toolbar"; command: { type: "tool"; tool: MeetingSemanticTool } | { type: "undo" | "clear" } } |
  { kind: "closed"; reason: "manual" | "resized" | "target-closed" | "tracking-lost" | "native-write-failed" | "toolbar-gone" | "renderer-gone" | "unsupported-dpi" }
);

export type WindowsComputerUseControl = { task: string; text?: string };
export type WindowsComputerUsePlan = {
  id: string; task: string; targetId?: string;
  dynamic?: boolean; resume?: boolean; segment?: number;
  composite?: boolean; maxWrites?: number;
  steps: Array<{ op: string; label: string }>;
} & (
  | { app: "notepad" | "calculator" | "checklist" | "request"; semantic?: boolean; targetTitle?: string }
  | { app: "capability"; semantic: true; targetTitle: string; targetApp: string }
);
export type WindowsComputerUseRequest = { action: "list" | "status" | "revoke" } |
  { action: "approve-plan"; id: string; planId: string; code: string; image: boolean } |
  (WindowsComputerUseControl & { action: "approve-control"; id: string; code: string; image: boolean; seconds: number }) |
  { action: "approve-text"; id: string; code: string; preview: string; image: boolean } |
  { action: "notepad-test"; code: string } |
  { action: "grant"; id: string; image: boolean; code: string };
export type WindowsComputerUseSnapshot = {
  disabled?: boolean;
  windows?: { id: string; title: string; app: string }[];
  active?: {
    title: string; image: boolean; expires: number; task?: string; remainingActions?: number; planId?: string; running?: boolean;
    totalSteps?: number; verifiedSteps?: number; currentOp?: string;
  };
  lastPlan?: {
    paused?: boolean;
    ok: boolean; verified: number; total: number; reason?: string; phase?: string; failedStep?: number; mayHaveExecuted?: boolean;
  };
  paired: boolean;
  preview?: string;
  control?: WindowsComputerUseControl;
  plan?: WindowsComputerUsePlan;
  expires?: number;
  audit?: { at: number; code: string }[];
  code?: string;
};

export type DesktopCommandMap = {
  windowsComputerUse: { args: [request: WindowsComputerUseRequest]; result: WindowsComputerUseSnapshot };
  meetingScreenSources: { args: [requestId: string]; result: MeetingScreenSource[] };
  meetingScreenChoose: { args: [requestId: string, sourceId: string | null]; result: boolean };
  meetingMediaPermission: { args: [kind: "camera" | "microphone" | "screen", prompt?: boolean]; result: { granted: boolean; status: string; newlyGranted?: boolean } };
  meetingPrivacySettings: { args: [kind: "camera" | "microphone" | "screen"]; result: void };
  meetingMiniReady: { args: []; result: void };
  meetingShareCaptureId: { args: []; result: string | null };
  meetingShareCaptureRelease: { args: [captureId: string]; result: void };
  meetingSharePresentation: { args: [sharing: boolean, captureId?: string, keepMeetingVisible?: boolean]; result: void };
  meetingWindowState: { args: []; result: { compact: boolean } };
  meetingDiagnosticsGet: { args: []; result: { storageAvailable: boolean; records: unknown[] } };
  /** collabAnnotation: packaged clients may check server support; unpackaged clients require JUGGLEWORK_MEETING_COLLAB_ANNOTATION=1. */
  meetingConfigGet: { args: []; result: { enabled: boolean; appId: number; filePath: string; collabAnnotation?: boolean } };
  meetingWindowFocus: { args: [target: "main" | "meeting"]; result: void };
  meetingWhiteboardOpen: { args: [input: { meetingId: string }]; result: { whiteboardId: string; scene: string | null } };
  meetingWhiteboardSave: { args: [input: { meetingId: string; whiteboardId: string; content: string }]; result: void };
  meetingWhiteboardExport: { args: [input: { title?: string; kind: "png" | "excalidraw"; data: string }]; result: { saved: boolean } };
  /** selected: the Windows semantic overlay handles this share (otherwise the canvas does). */
  meetingAnnotationState: { args: []; result: { available: boolean; active: boolean; preparing?: boolean; preparationReason?: MeetingAnnotationPreparationReason; selected?: boolean; lastExitReason?: string; lastExitDetail?: string; drawingSpace?: MeetingAnnotationDrawingSpace } };
  meetingWindowShareTarget: { args: []; result: MeetingWindowShareTarget | null };
  meetingWindowShareReady: { args: [input: MeetingWindowShareReadyInput]; result: void };
  meetingAnnotationOpen: { args: [expectedSpace?: MeetingAnnotationDrawingSpace]; result: void };
  meetingAnnotationClose: { args: [input?: { shareStopped?: boolean }]; result: void };
  meetingSemanticAnnotationWrite: { args: [input: MeetingSemanticKey & (
    { command: "mode"; mode: "pointer" } |
    { command: "mode"; mode: "draw"; style: { tool: "laser" | "pen" | "highlighter" | "rectangle" | "ellipse" | "arrow" | "eraser"; color: string; size: number; highlight: boolean } } |
    { command: "abort" } |
    { command: "apply-preview"; previewRevision: number; epoch: number; hiddenElementIds: string[]; scene: MeetingSemanticScene } |
    { command: "apply-lasers"; laserRevision: number; epoch: number; lasers: MeetingSemanticLaser[] } |
    { command: "apply-scene"; sceneRevision: number; scene: MeetingSemanticScene; history: { canUndo: boolean; canClear: boolean } }
  )]; result: { ok: boolean; reason?: string } };
  /** Collaborative mode for the whole-screen / macOS window canvas. Requires an open annotation session. */
  meetingAnnotationCollabStart: { args: [expectedSpace?: MeetingAnnotationDrawingSpace]; result: { collabId: string } };
  /** Resolves ok once the canvas has drawn exactly this revision. */
  meetingAnnotationCollabScene: { args: [input: { collabId: string; revision: number; scene: MeetingSemanticScene;
    history: { canUndo: boolean; canClear: boolean } }]; result: { ok: boolean; reason?: string } };
  juggleGameOpen: { args: [workspaceId: string, lease: string]; result: { gameWorkspaceId: string; projects: JuggleGameProject[]; legacyDirectory?: boolean; workspaceRoot?: string } };
  juggleGameAction: { args: [lease: string, action: JuggleGameAction]; result: JuggleGameResult };
  juggleGameLayout: { args: [lease: string, bounds: { x: number; y: number; width: number; height: number } | null]; result: void };
  juggleGameClose: { args: [lease?: string]; result: void };
  toonFactoryOpen: { args: [workspaceId: string]; result: ToonFactoryStatus };
  toonFactoryHide: { args: []; result: void };
  toonFactoryClose: { args: []; result: void };
  toonFactoryCloseAndClearGrants: { args: []; result: void };
  toonFactoryRestart: { args: [workspaceId: string]; result: ToonFactoryStatus };
  toonFactoryLayout: { args: [bounds: ToonFactoryBounds | null]; result: void };
  toonFactorySnapshot: { args: []; result: string };
  toonFactoryStatus: { args: []; result: ToonFactoryStatus };
  toonFactoryProjectState: { args: []; result: ToonFactoryProjectState };
  toonFactoryEnter: { args: []; result: ToonFactoryProjectState };
  toonFactoryChooseProject: { args: []; result: ToonFactoryProjectOpenResult | null };
  toonFactoryOpenProject: { args: [directory: string]; result: ToonFactoryProjectOpenResult };
  toonFactoryAuthorizeProject: { args: [directory: string]; result: ToonFactoryProjectOpenResult };
  toonFactoryRenameProject: { args: [directory: string, name: string]; result: ToonFactoryProjectState };
  toonFactoryRemoveProject: { args: [directory: string]; result: ToonFactoryProjectState };
  // Workspace state
  workspaceBootstrap: { args: []; result: WorkspaceList };
  workspaceSetSelected: { args: [workspaceId: string]; result: WorkspaceList };
  workspaceSetRuntimeActive: { args: [workspaceId: string | null]; result: WorkspaceList };
  workspaceCreate: { args: [input: WorkspaceCreateInput]; result: WorkspaceList };
  workspaceCreateRemote: { args: [input: WorkspaceCreateRemoteInput]; result: WorkspaceList };
  workspaceUpdateRemote: { args: [input: WorkspaceUpdateRemoteInput]; result: WorkspaceList };
  workspaceUpdateDisplayName: {
    args: [input: { workspaceId: string; displayName?: string | null }];
    result: WorkspaceList;
  };
  workspaceForget: { args: [workspaceId: string]; result: WorkspaceList };
  workspaceAddAuthorizedRoot: {
    args: [input: { workspacePath: string; folderPath?: string; authorizedRoot?: string }];
    result: unknown;
  };
  workspaceJuggleWorkRead: {
    args: [input: { workspacePath: string }];
    result: WorkspaceJuggleWorkConfig;
  };
  workspaceJuggleWorkWrite: {
    args: [input: { workspacePath: string; config: WorkspaceJuggleWorkConfig }];
    result: unknown;
  };
  workspaceExportConfig: {
    args: [input: { workspaceId: string; outputPath: string }];
    result: WorkspaceExportSummary;
  };
  workspaceImportConfig: {
    args: [input: { archivePath: string; targetDir: string; name?: string | null }];
    result: unknown;
  };

  // Opencode custom commands
  opencodeCommandList: {
    args: [input: { scope: string; projectDir?: string }];
    result: string[];
  };
  opencodeCommandWrite: {
    args: [input: { scope: string; projectDir?: string; command: OpencodeCommandDraft }];
    result: unknown;
  };
  opencodeCommandDelete: {
    args: [input: { scope: string; projectDir?: string; name: string }];
    result: unknown;
  };

  // Engine / runtime lifecycle
  engineStart: { args: [projectDir: string, options?: Record<string, unknown>]; result: EngineInfo };
  prepareFreshRuntime: { args: []; result: unknown };
  runtimeBootstrap: { args: []; result: unknown };
  runtimeStatus: { args: []; result: RuntimeStatus };
  workspaceActivate: { args: [input: WorkspaceActivateInput]; result: WorkspaceActivation };
  engineStop: { args: []; result: EngineInfo };
  engineDispose: { args: [workspacePath: string]; result: boolean };
  engineRestart: { args: [options?: Record<string, unknown>]; result: EngineInfo };
  engineInfo: { args: []; result: EngineInfo };
  engineDoctor: { args: [projectDir?: string]; result: EngineDoctorResult };
  engineInstall: { args: []; result: unknown };
  sandboxStart: {
    args: [input?: Record<string, unknown>];
    result: SandboxDetachedHost;
  };

  // App / bridge info
  appBuildInfo: { args: []; result: AppBuildInfo };
  desktopNotificationShow: {
    args: [input: DesktopNotificationInput];
    result: DesktopNotificationResult;
  };
  getUiControlBridgeInfo: { args: []; result: UiControlBridgeInfo | null };
  getJuggleWorkUiMcpCommand: { args: []; result: string[] };
  getComputerUseMcpCommand: { args: []; result: string[] };
  getJuggleWorkUiMcpEnvironment: { args: []; result: Record<string, string> };

  // Main-owned remote-control opt-in. Renderer state is never authoritative.
  desktopRemoteControlSettingsRead: { args: []; result: DesktopRemoteControlSettings };
  desktopRemoteControlSettingsUpdate: {
    args: [input: Partial<Omit<DesktopRemoteControlSettings, "schemaVersion">>];
    result: DesktopRemoteControlSettings;
  };
  desktopRemoteControlStopAll: { args: []; result: DesktopRemoteControlSettings };
  desktopRemoteControlContextSync: {
    args: [input: DesktopRemoteControlAgentContext];
    result: DesktopRemoteControlAgentStatus;
  };
  desktopRemoteControlEnroll: {
    args: [input: { grant: string }];
    result: DesktopRemoteControlAgentStatus;
  };
  desktopRemoteControlReregisterAndEnable: {
    args: [input: { grant: string; scope: DesktopRemoteControlPolicyScope }];
    result: DesktopRemoteControlReregisterResult;
  };
  desktopRemoteControlCredentialDelete: { args: []; result: DesktopRemoteControlAgentStatus };
  desktopRemoteControlStatusRead: { args: []; result: DesktopRemoteControlAgentStatus };

  // Computer use
  checkComputerUsePermissions: { args: []; result: ComputerUsePermissions };
  listRunningApps: { args: []; result: RunningAppsResult };
  openComputerUsePermissionSetup: { args: []; result: ComputerUsePermissions };
  openComputerUsePermissionSettings: { args: []; result: unknown };

  // Bootstrap config
  getDesktopBootstrapConfig: { args: []; result: DesktopBootstrapConfig };
  /** 主窗口同步文件模式所需的非凭据策略，外部文件窗口不可调用。 */
  syncFileWindowDesktopConfig: {
    args: [input: { baseUrl: string; signedIn: boolean; userId: string | null; organizationId: string | null; config: unknown; localSession?: boolean }];
    result: void;
  };
  invalidateFileWindowProviderCatalog: { args: []; result: void };
  debugDesktopBootstrapConfig: { args: []; result: unknown };
  clearDesktopBootstrapConfig: { args: []; result: unknown };
  setDesktopBootstrapConfig: {
    args: [config: Partial<DesktopBootstrapConfig>];
    result: DesktopBootstrapConfig;
  };

  // Connect links use a short-lived HTTPS exchange by default and can use an
  // embedded-key signed token when explicitly enabled. The renderer relays
  // only the raw URL. `connectLinkAccept` resolves it again after confirmation,
  // enforces one-time use, and persists the target as desktop bootstrap config.
  connectLinkVerify: { args: [rawUrl: string]; result: ConnectLinkVerifyResult };
  connectLinkAccept: {
    args: [rawUrl: string];
    result: { ok: true; config: DesktopBootstrapConfig } | ConnectLinkVerifyFailure;
  };
  nukeJuggleWorkAndOpencodeConfigPreview: { args: [options?: NukeOptions]; result: NukeManifestPreview };
  nukeJuggleWorkAndOpencodeConfigAndExit: { args: [options?: NukeOptions]; result: NukeReceipt };

  // Sandbox
  sandboxDoctor: { args: []; result: SandboxDoctorResult };
  sandboxStop: { args: [containerName: string]; result: unknown };
  sandboxCleanupJuggleWorkContainers: { args: []; result: JuggleWorkDockerCleanupResult };
  sandboxDebugProbe: { args: []; result: SandboxDebugProbeResult };

  // JuggleWork server sidecar
  juggleworkServerInfo: { args: []; result: JuggleWorkServerInfo };
  juggleworkServerRestart: {
    args: [options?: Record<string, unknown>];
    result: JuggleWorkServerInfo;
  };

  // Dialogs
  pickDirectory: {
    args: [options?: { title?: string; defaultPath?: string; multiple?: boolean }];
    result: string | string[] | null;
  };
  /** 核验当前账号的运行成果，在内置文件浏览器打开或定位不支持的文件。 */
  openWorkflowResult: { args: [input: { scope: string; runId: string; key: string }]; result: void };
  /** 读取原生选择的工作流文件，返回受限的 Base64。 */
  pickWorkflow: { args: []; result: string | null };
  pickFile: {
    args: [
      options?: {
        title?: string;
        defaultPath?: string;
        multiple?: boolean;
        filters?: { name: string; extensions: string[] }[];
      },
    ];
    result: string | string[] | null;
  };
  saveFile: {
    args: [options?: { title?: string; defaultPath?: string; filters?: { name: string; extensions: string[] }[] }];
    result: string | null;
  };
  saveFileContent: {
    args: [options: {
      atomic?: boolean;
      title?: string;
      defaultPath?: string;
      filters?: { name: string; extensions: string[] }[];
      dataBase64: string;
    }];
    result: string | null;
  };
  /** 导出已保存的工作区文件副本，不改变原文件路径或编辑身份。 */
  saveArtifactCopy: {
    args: [options: { workspaceRoot: string; relativePath: string; title?: string }];
    result: string | null;
  };

  // Skills
  importSkill: {
    args: [projectDir: string, sourceDir: string, options?: { overwrite?: boolean; scope?: "project" | "global" }];
    result: ExecResult;
  };
  installSkillTemplate: {
    args: [projectDir: string, name: string, content: string, options?: { overwrite?: boolean }];
    result: ExecResult;
  };
  listLocalSkills: { args: [projectDir: string]; result: LocalSkillCard[] };
  readLocalSkill: { args: [projectDir: string, skillName: string]; result: LocalSkillContent };
  writeLocalSkill: {
    args: [projectDir: string, skillName: string, content: string];
    result: ExecResult;
  };
  uninstallSkill: { args: [projectDir: string, skillName: string]; result: ExecResult };
  listSkillFiles: { args: [skillPath: string]; result: { files: SkillFileEntry[] } };
  skillhubSearch: {
    args: [params: { q?: string; sort?: string; namespace?: string; label?: string; page?: number; size?: number }];
    result: SkillHubSearchResult;
  };
  /** 按本地技能的真实路径读取已安装版本的 SkillHub 展示信息。 */
  skillhubInstalled: {
    args: [projectDir: string, skills: Pick<LocalSkillCard, "name" | "path" | "scope">[]];
    result: { path: string; skill: SkillHubSkill }[];
  };
  skillhubInstall: {
    args: [params: { projectDir?: string; namespace: string; slug: string; version?: string; scope?: "project" | "global"; skill?: SkillHubSkill }];
    result: SkillHubInstallResult;
  };

  /** 取 npm 包 README 原文，渲染端据此提取自定义 MCP 的环境变量 key 建议 */
  npmPackageReadme: {
    args: [params: { packageName: string }];
    result: NpmPackageReadme;
  };
  readProjectInstructions: {
    args: [projectDir: string];
    result: { path: string; exists: boolean; content: string };
  };
  writeProjectInstructions: { args: [projectDir: string, content: string]; result: ExecResult };

  /** 获取项目目录的 git 分支名称：分离 HEAD 时返回短 commit id，非 git 目录返回空字符串 */
  getGitBranch: { args: [projectDir: string]; result: string };

  // Updater / config / resets
  updaterEnvironment: { args: []; result: UpdaterEnvironment };
  readOpencodeConfig: { args: [scope: string, projectDir?: string]; result: OpencodeConfigFile };
  writeOpencodeConfig: {
    args: [scope: string, projectDir: string, content: string];
    result: ExecResult;
  };
  /**
   * The renderer passes its reset-modal mode, but the main process currently
   * IGNORES it and always removes workspace state + bootstrap config; only
   * the renderer's localStorage cleanup is mode-scoped. Follow-up: decide
   * whether "onboarding" should preserve desktop workspace state.
   */
  resetJuggleWorkState: { args: [mode?: "onboarding" | "all"]; result: unknown };
  resetOpencodeCache: { args: []; result: CacheResetResult };
  opencodeMcpAuth: { args: [action: string, name: string]; result: ExecResult };
  setWindowDecorations: { args: [decorated: boolean]; result: unknown };

  // Window / OS utilities (dunder commands)
  __openPath: { args: [target: string]; result: unknown };
  __revealItemInDir: { args: [target: string]; result: unknown };
  __getFileIcon: { args: [target: string, size?: "small" | "normal" | "large"]; result: string | null };
  __applyBrandAppName: { args: [appName: string | null]; result: { ok: true; appName: string } };
  __applyBrandIcon: { args: [url: string | null]; result: BrandIconApplyResult };
  __getBrandIconState: { args: []; result: BrandIconState };
  __evalRelaunch: { args: []; result: EvalRelaunchResult };
  __getApplicationsForFile: { args: [target: string]; result: { name: string; appPath: string; icon: string | null }[] };
  __openWithApp: { args: [target: string, appPath: string]; result: unknown };
  __fetch: { args: [url: string, init?: DesktopFetchInit]; result: DesktopFetchResult };
  __homeDir: { args: []; result: string };
  __joinPath: { args: [...segments: string[]]; result: string };
  __setZoomFactor: { args: [factor: number]; result: boolean };
  __setNativeTheme: { args: [theme: string]; result: unknown };
  __setApplicationMenuVisible: { args: [visible: boolean]; result: unknown };
};

export type DesktopCommandName = keyof DesktopCommandMap;

export type DesktopCommandArgs<C extends DesktopCommandName> = DesktopCommandMap[C]["args"];

export type DesktopCommandResult<C extends DesktopCommandName> = DesktopCommandMap[C]["result"];

/**
 * Main-process handler registry shape. `Event` is electron's
 * IpcMainInvokeEvent (kept generic so this package does not depend on
 * electron types).
 *
 * Args are deliberately loose (`any[]`) on this side: IPC input crosses a
 * trust boundary, so handlers validate/normalize whatever arrives with
 * defensive dynamic access (`String(args[0] ?? "")`, `input.foo ?? null`)
 * rather than assuming the renderer's tuple. `unknown[]` would force ~50
 * narrowing rewrites in the plain-JS main process for no runtime gain.
 * Key parity and result types are still enforced.
 */
type DesktopCommandHandler<Event, C extends DesktopCommandName> = (
  event: Event,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ...args: any[]
) => Promise<DesktopCommandResult<C>>;

export type DesktopCommandHandlers<Event = unknown> = {
  [C in Exclude<DesktopCommandName, "__evalRelaunch">]: DesktopCommandHandler<Event, C>;
} & {
  __evalRelaunch?: DesktopCommandHandler<Event, "__evalRelaunch">;
};

/** Renderer-side bridge: one async function per command. */
export type DesktopCommandInvokers = {
  [C in DesktopCommandName]: (...args: DesktopCommandArgs<C>) => Promise<DesktopCommandResult<C>>;
};
