import type {
  Message,
  Part,
  PermissionRequest as ApiPermissionRequest,
  PermissionV2Request,
  QuestionRequest,
  ProviderListResponse,
  Session,
} from "@opencode-ai/sdk/v2/client";
import type { createClient } from "./lib/opencode";
import type { OpencodeConfigFile, WorkspaceInfo } from "./lib/desktop-types";

export type Client = ReturnType<typeof createClient>;

export type ProviderListItem = ProviderListResponse["all"][number];

export type SidebarSessionItem = {
  id: string;
  title: string;
  slug?: string | null;
  status?: unknown;
  state?: unknown;
  runStatus?: unknown;
  parentID?: string | null;
  time?: {
    updated?: number | null;
    created?: number | null;
    archived?: number | null;
  };
  directory?: string | null;
};

export type WorkspaceSessionGroup = {
  workspace: WorkspaceInfo;
  sessions: SidebarSessionItem[];
  status: "idle" | "loading" | "ready" | "error";
  error?: string | null;
};

export type PlaceholderMessageInfo = {
  id: string;
  sessionID: string;
  role: "assistant" | "user";
  time: {
    created: number;
    completed?: number;
  };
  parentID: string;
  modelID: string;
  providerID: string;
  mode: string;
  agent: string;
  path: {
    cwd: string;
    root: string;
  };
  cost: number;
  tokens: {
    input: number;
    output: number;
    reasoning: number;
    cache: {
      read: number;
      write: number;
    };
  };
};

export type PlaceholderAssistantMessage = PlaceholderMessageInfo & {
  role: "assistant";
};

export type MessageInfo = Message | PlaceholderMessageInfo;

export type MessageWithParts = {
  info: MessageInfo;
  parts: Part[];
};

export type SessionErrorTurn = {
  id: string;
  text: string;
  afterMessageID: string | null;
  time: number;
};

export const SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX = "session-error:";
export const SYNTHETIC_RUN_DIAGNOSTIC_MESSAGE_PREFIX = "session-run-diagnostic:";

export type StepGroupMode = "exploration" | "standalone";

export type MessageGroup =
  | { kind: "text"; part: Part; segment: "intent" | "result" }
  | { kind: "steps"; id: string; parts: Part[]; segment: "execution"; mode: StepGroupMode };

export type PromptMode = "prompt" | "shell";

export type ComposerPart =
  | { type: "office-selection"; instruction: import("@jugglework/types/office").OfficeSelectionInstruction; references: import("@jugglework/types/office").OfficeSelectionReference[] }
  | { type: "text"; text: string }
  | { type: "agent"; name: string }
  | { type: "skill"; name: string }
  /** 通过输入框「工具」菜单插入的能力标签：云端技能、扩展、本地或 Cloud MCP 服务。 */
  | { type: "capability"; kind: "cloud-skill" | "extension" | "mcp" | "cloud-mcp"; name: string; prompt: string }
  | { type: "file"; path: string; label?: string }
  /** A macOS app targeted via Computer Use (composer "@App" mention). */
  | { type: "app"; name: string }
  | { type: "paste"; id: string; label: string; text: string; lines: number };

export type ComposerAttachment = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: "image" | "file";
  file: File;
  previewUrl?: string;
  /** 点击预览后复用工作区副本，发送时使用编辑后的同一文件。 */
  workspaceCopy?: { workspaceId: string; path: string };
  imageDigest?: string;
};

export type SlashCommandOption = {
  id: string;
  name: string;
  description?: string;
  source?: "command" | "mcp" | "skill";
  /** Metadata for a command provided by JuggleWork Connect rather than this workspace. */
  origin?: CapabilityOrigin;
  marketplaceName?: string;
  pluginName?: string;
  connectCapabilityName?: string;
  connectPluginId?: string;
};

export type ComposerDraft = {
  /** 创建或入队时固定的云文档范围；不随活动会话改变。 */
  cloudDocTurn?: import("./lib/cloud-doc-turn").CloudDocTurnInput;
  mode: PromptMode;
  parts: ComposerPart[];
  attachments: ComposerAttachment[];
  /** Editor-visible text (may include collapsed paste placeholders). */
  text: string;
  /**
   * Resolved text to send to the model.
   * When a paste is collapsed into a placeholder (e.g. "[pasted text 1]"),
   * this includes the full pasted text instead.
   */
  resolvedText?: string;
  /** Optional image-generation mode selected in the composer. */
  imageGeneration?: ComposerImageGenerationOptions;
  /** Optional video-generation mode selected in the composer. */
  videoGeneration?: ComposerVideoGenerationOptions;
  /** When set, draft is a slash command invocation */
  command?: { name: string; arguments: string } | undefined;
};

export type ComposerImageAspectRatio = "auto" | "1:1" | "3:2" | "2:3";

export type ComposerImageStyle = "auto" | "photographic" | "illustration" | "anime" | "3d";

export type ComposerImageGenerationOptions = {
  sessionImageJobs?: boolean;
  pendingReferences?: string[];
  requestId?: string;
  messageId?: string;
  model: ModelRef;
  managedScope?: string;
  modelName: string;
  providerName: string;
  aspectRatio: ComposerImageAspectRatio;
  style: ComposerImageStyle;
};

export type ComposerVideoAspectRatio = "auto" | "3:4" | "4:3" | "9:16" | "16:9" | "1:1" | "21:9";

export type ComposerVideoGenerationOptions = {
  model: ModelRef;
  managedScope?: string;
  modelName: string;
  providerName: string;
  aspectRatio: ComposerVideoAspectRatio;
  durationSeconds: number;
};

export type ComposerSubmissionOptions = { claimId?: string } & (
  | {
      delivery?: "start";
      /** Stable user-message identity for workflows that observe exact-turn delivery. */
      messageID?: string;
      editHistory?: { messageId: string; lastMessageId: string };
      intent?: "presentation-creation";
      /** Extra model guidance, excluded from the user-visible message. */
      syntheticText?: string;
    }
  | { delivery: "steer"; admissionId: string });

export type ArtifactItem = {
  id: string;
  name: string;
  path?: string;
  kind: "file" | "text";
  size?: string;
  messageId?: string;
};

export type OpencodeEvent = {
  type: string;
  properties?: unknown;
};

export type SessionCompactionState = {
  running: boolean;
  startedAt: number | null;
  finishedAt: number | null;
  mode: "auto" | "manual" | null;
  messageID: string | null;
};

export type View = "settings" | "session" | "signin";

export type StartupPreference = "local" | "server";

/**
 * Release channel the desktop app is subscribed to.
 *
 * - "stable": default. Auto-updates from the rolling stable GitHub release.
 * - "alpha": macOS-only. Auto-updates from the rolling alpha release that
 *   every merge to `dev` publishes to.
 *
 * See `apps/app/src/app/lib/release-channels.ts` for URL resolution.
 */
export type ReleaseChannel = "stable" | "alpha";

export type EngineRuntime = "direct";

export type OnboardingStep = "welcome" | "local" | "server" | "connecting";

export const SETTINGS_TAB_VALUES = [
  "general",
  "notifications",
  "ai",
  "preferences",
  "permissions",
  "shell",
  "cloud-account",
  "connect",
  "cloud-marketplaces",
  "cloud-providers",
  "skills",
  "connectors",
  "memory",
  "extensions",
  "environment",
  "advanced",
  "appearance",
  "updates",
  "recovery",
  "debug",
] as const;

export type SettingsTab = (typeof SETTINGS_TAB_VALUES)[number];

export type WorkspacePreset = "starter" | "automation" | "minimal";

export type WorkspaceConnectionStatus = "idle" | "connecting" | "connected" | "error";

/**
 * Why a remote connection check failed. `worker_unreachable` means the worker
 * endpoint could not be reached at all (gateway 404 "sandbox route is
 * unavailable", DNS failure, refused connection). Redeployed cloud workers get
 * a new URL, so this is presented as "the workspace may have been redeployed —
 * update the connection".
 */
export type WorkspaceConnectionFailureReason =
  | "worker_unreachable"
  | "token_rejected"
  | "workspace_missing"
  | "unknown";

export type WorkspaceConnectionState = {
  status: WorkspaceConnectionStatus;
  message?: string | null;
  checkedAt?: number | null;
  reason?: WorkspaceConnectionFailureReason | null;
};

export type ResetJuggleWorkMode = "onboarding" | "all";

export type WorkspaceBlueprintStarterKind = "prompt" | "session" | "action";

export type WorkspaceBlueprintStarterAction = "connect-openai";

export type WorkspaceBlueprintStarter = {
  id?: string | null;
  kind?: WorkspaceBlueprintStarterKind | null;
  title?: string | null;
  description?: string | null;
  prompt?: string | null;
  action?: WorkspaceBlueprintStarterAction | null;
};

export type WorkspaceBlueprintSessionMessageRole = "assistant" | "user";

export type WorkspaceBlueprintSessionMessage = {
  role?: WorkspaceBlueprintSessionMessageRole | null;
  text?: string | null;
};

export type WorkspaceBlueprintSessionTemplate = {
  id?: string | null;
  title?: string | null;
  messages?: WorkspaceBlueprintSessionMessage[] | null;
  openOnFirstLoad?: boolean | null;
};

export type WorkspaceBlueprintMaterializedSession = {
  templateId?: string | null;
  sessionId?: string | null;
};

export type WorkspaceBlueprintMaterializedSessions = {
  hydratedAt?: number | null;
  items?: WorkspaceBlueprintMaterializedSession[] | null;
};

export type WorkspaceBlueprintEmptyState = {
  title?: string | null;
  body?: string | null;
  starters?: WorkspaceBlueprintStarter[] | null;
};

export type WorkspaceBlueprint = {
  emptyState?: WorkspaceBlueprintEmptyState | null;
  sessions?: WorkspaceBlueprintSessionTemplate[] | null;
  materialized?: {
    sessions?: WorkspaceBlueprintMaterializedSessions | null;
  } | null;
};

export type WorkspaceJuggleWorkConfig = {
  version: number;
  workspace?: {
    name?: string | null;
    createdAt?: number | null;
    preset?: string | null;
  } | null;
  authorizedRoots: string[];
  media?: {
    defaultVideoModel?: ModelRef | null;
  } | null;
  blueprint?: WorkspaceBlueprint | null;
  reload?: {
    auto?: boolean;
    resume?: boolean;
  } | null;
};

export type CapabilityOrigin = "local" | "jugglework-connect";

export type SkillCard = {
  name: string;
  path: string;
  description?: string;
  trigger?: string;
  origin?: CapabilityOrigin;
  scope?: "project" | "global";
  marketplaceName?: string;
  pluginName?: string;
  connectCapabilityName?: string;
  ownerPluginId?: string;
  sourceKind?: "standalone" | "plugin" | "public";
};

export type PluginInstallStep = {
  title: string;
  description: string;
  command?: string;
  url?: string;
  path?: string;
  note?: string;
};

export type SuggestedPlugin = {
  name: string;
  packageName: string;
  description: string;
  tags: string[];
  aliases?: string[];
  installMode?: "simple" | "guided";
  steps?: PluginInstallStep[];
};

export type PluginScope = "project" | "global";

export type McpServerSource = "config.project" | "config.global" | "config.remote";

export type McpServerConfig = {
  type: "remote" | "local";
  url?: string;
  command?: string[];
  enabled?: boolean;
  headers?: Record<string, string>;
  environment?: Record<string, string>;
  cwd?: string;
  oauth?: Record<string, string> | false;
  timeout?: number;
};

export type McpServerEntry = {
  id?: string;
  name: string;
  config: McpServerConfig;
  source?: McpServerSource;
  origin?: CapabilityOrigin;
  /** stdio 型云端能力落到本地配置时使用的 server 名，用于判断本工作区是否已安装。 */
  localServerName?: string;
  marketplaceName?: string;
  pluginName?: string;
  /** Connect 能力搜索提示或连接前缀；执行时仍须采用搜索返回的完整名称。 */
  connectCapabilityName?: string;
  /** 当前工作区是否允许选择和执行；false 时 transport 仍可能保持连接。 */
  workspaceEnabled?: boolean;
};

export type McpStatus =
  | { status: "connected" }
  | { status: "disabled" }
  /** stdio 型能力尚未安装到本工作区，装上前不可用。 */
  | { status: "not_installed" }
  /** 云端能力所需的组织连接尚未建立，需管理员配置后才能调用。 */
  | { status: "not_configured" }
  | { status: "failed"; error: string }
  | { status: "needs_auth" }
  | { status: "needs_client_registration"; error: string };

export type McpStatusMap = Record<string, McpStatus>;

export type { ReloadReason } from "./extensions";

export type OpencodeConnectStatus = {
  at: number;
  baseUrl: string;
  directory?: string | null;
  reason?: string | null;
  status: "connecting" | "connected" | "error";
  error?: string | null;
  metrics?: {
    healthyMs?: number;
    loadSessionsMs?: number;
    pendingPermissionsMs?: number;
    providersMs?: number;
    totalMs?: number;
  };
};

export type ReloadTrigger = {
  type: "skill" | "plugin" | "config" | "mcp" | "agent" | "command";
  name?: string;
  action?: "added" | "removed" | "updated";
  path?: string;
  /** Global config caches require `/global/dispose`, not one directory's instance dispose. */
  scope?: "workspace" | "global";
};

export type PendingPermission = Omit<ApiPermissionRequest, "always"> & {
  always: unknown;
  receivedAt: number;
  interactionRevision: number;
  protocol: "legacy" | "v2";
  v2?: Pick<PermissionV2Request, "action" | "resources" | "save">;
  targetSessionId: string;
  parentSessionId: string | null;
  rootSessionId: string | null;
  ancestryPath: string[];
};

export type PendingQuestion = QuestionRequest & {
  receivedAt: number;
  interactionRevision: number;
  protocol: "legacy" | "v2";
  targetSessionId: string;
  parentSessionId: string | null;
  rootSessionId: string | null;
  ancestryPath: string[];
};

export type TodoItem = {
  id: string;
  content: string;
  status: string;
  priority: string;
};

export type ModelRef = {
  providerID: string;
  modelID: string;
};

export type ModelBehaviorOption = {
  value: string | null;
  label: string;
  description: string;
};

export type ModelOption = {
  providerID: string;
  modelID: string;
  title: string;
  description?: string;
  footer?: string;
  behaviorTitle: string;
  behaviorLabel: string;
  behaviorDescription: string;
  behaviorValue: string | null;
  behaviorOptions?: ModelBehaviorOption[];
  disabled?: boolean;
  isFree: boolean;
  isConnected: boolean;
  isRecommended?: boolean;
  /** "cloud" for org-managed providers (lpr_*), undefined for local. */
  source?: "cloud";
  /**
   * Engine-reported source of the owning provider ("config" when the user
   * declared it in an OpenCode config file). Restriction filters need it to
   * tell a locally configured provider from a models.dev catalog entry.
   */
  providerSource?: ProviderListItem["source"];
  capabilities?: import("@jugglework/types/media-generation").NormalizedModelCapabilities;
};

export type SelectedSessionSnapshot = {
  session: Session | null;
  status: string;
  modelLabel: string;
};

export type WorkspaceState = {
  active: WorkspaceInfo | null;
  path: string;
  root: string;
};

export type PluginState = {
  scope: PluginScope;
  config: OpencodeConfigFile | null;
  list: string[];
};

export type WorkspaceDisplay = WorkspaceInfo & {
  name: string;
};

export type UpdateHandle = {
  available: boolean;
  currentVersion: string;
  version: string;
  date?: string;
  body?: string;
  rawJson: Record<string, unknown>;
  close: () => Promise<void>;
  download: (onEvent?: (event: any) => void) => Promise<void>;
  install: () => Promise<void>;
  downloadAndInstall: (onEvent?: (event: any) => void) => Promise<void>;
};
