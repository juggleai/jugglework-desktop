import type {
  AgentPartInput,
  FilePartInput,
  Message,
  OutputFormat,
  Part,
  Session,
  SubtaskPartInput,
  TextPartInput,
  Todo,
} from "@opencode-ai/sdk/v2/client";
import type { SessionFileArtifacts } from "@jugglework/types/file-artifacts";
import type { MotionReferenceJob } from "@jugglework/types/motion-reference";
import type { OfficeCapabilities, OfficeDocumentSession } from "@jugglework/types/office";
import {
  agentContextDiagnosticsReportSchema,
  agentContextDiagnosticsRequestSchema,
  type AgentContextDiagnosticsReport,
  type AgentContextDiagnosticsRequest,
} from "@jugglework/types/agent-context-diagnostics";
import {
  AGENT_CONTEXT_DIAGNOSTICS_REQUEST_TIMEOUT_MS,
  requestAgentContextDiagnosticsPayload,
} from "./agent-context-diagnostics-transport";
import { desktopFetch, desktopFetchAgentContextDiagnostics, desktopFetchViaMain } from "./desktop";
import { isDesktopRuntime } from "./runtime-env";
import type { ExecResult, OpencodeConfigFile, WorkspaceInfo, WorkspaceList } from "./desktop";
import type { DenOrgMarketplace, DenOrgPluginResolved, DenResourceSnapshot } from "./den-types";
import {
  readCloudImportedPlugin,
  readCloudImportedPluginFiles,
  readCloudImportedPluginRepair,
  type CloudImportedMarketplace,
  type CloudImportedPlugin,
  type CloudImportedPluginFile,
} from "../cloud/import-state";
import type {
  AutomationDefinitionRecord,
  AutomationDraft,
  AutomationEventTrigger,
  AutomationListResponse,
  AutomationPromptPart,
  AutomationRun,
  AutomationRunListResponse,
  AutomationSyncMutation,
  AutomationSchedule,
  AutomationActiveRange,
} from "@jugglework/types/automation";
import type {
  SessionPermissionGrantRecord,
  SessionPermissionModeState,
  SessionPermissionModeUpdateRequest,
} from "@jugglework/types/session-permission-modes";
import type { ResponseLanguageSignal } from "@jugglework/types/response-language";
import {
  reviewChecksResponseSchema,
  reviewConnectionStatusSchema,
  reviewDetailSchema,
  reviewFilesResponseSchema,
  reviewListResponseSchema,
  reviewThreadsResponseSchema,
  reviewRunResponseSchema,
  reviewMutationResultSchema,
  reviewPullRequestActionResultSchema,
  type ReviewMutationInput,
  type ReviewPullRequestActionInput,
  type ReviewTaskInput,
  type ReviewFixInput,
  type ReviewChecksResponse,
  type ReviewConnectionStatus,
  type ReviewDetail,
  type ReviewFilesResponse,
  type ReviewListResponse,
  type ReviewRelationship,
  type ReviewThreadsResponse,
} from "@jugglework/types/reviews";

export type JuggleWorkServerCapabilities = {
  sessions?: { promptSuggestions?: boolean; editHistory?: boolean };
  skills: { read: boolean; write: boolean; source: "jugglework" | "opencode" };
  plugins: { read: boolean; write: boolean };
  mcp: { read: boolean; write: boolean };
  commands: { read: boolean; write: boolean };
  config: { read: boolean; write: boolean };
  hostMarketplacePlugins?: { read: boolean; write: boolean };
  sandbox?: { enabled: boolean; backend: "none" | "docker" | "container" };
  proxy?: { opencode: boolean };
  toolProviders?: {
    browser?: {
      enabled: boolean;
      placement: "in-sandbox" | "host-machine" | "client-machine" | "external";
      mode: "none" | "headless" | "interactive";
    };
    files?: {
      injection: boolean;
      outbox: boolean;
      inboxPath: string;
      outboxPath: string;
      maxBytes: number;
    };
  };
};

export type JuggleWorkServerStatus = "connected" | "disconnected" | "limited";

export type JuggleWorkHostMarketplaceIdentityScope = {
  controlPlaneOrigin: string;
  userId: string;
  organizationId: string;
};

export type JuggleWorkHostMarketplaceScope = JuggleWorkHostMarketplaceIdentityScope & {
  environmentId: string;
};

export type JuggleWorkHostMarketplaceEnvironment = {
  schemaVersion: number;
  environmentId: string;
  managed: boolean;
  readOnly: boolean;
  capability: { read: boolean; write: boolean };
};

export type JuggleWorkHostMarketplaceDelivery = "desktop" | "cloud";
export type JuggleWorkHostMarketplaceTextObjectType = "skill" | "agent" | "command" | "context" | "hook" | "tool";

export type JuggleWorkHostMarketplaceComponent =
  | {
      id: string;
      type: JuggleWorkHostMarketplaceTextObjectType;
      title: string;
      versionId: string;
      source: string;
      delivery: JuggleWorkHostMarketplaceDelivery;
    }
  | {
      id: string;
      type: "mcp";
      title: string;
      versionId: string;
      payload: Record<string, unknown>;
      delivery: JuggleWorkHostMarketplaceDelivery;
    }
  | {
      id: string;
      type: "custom";
      title: string;
      versionId: string;
      payload?: unknown;
      delivery: JuggleWorkHostMarketplaceDelivery;
    };

export type JuggleWorkHostMarketplacePackage = {
  pluginId: string;
  marketplaceId: string;
  name: string;
  description?: string | null;
  revision: string;
  confirmedExecutableRevision?: string;
  components: JuggleWorkHostMarketplaceComponent[];
};

export type JuggleWorkHostMarketplaceOwnedResource = {
  kind: "file" | "mcp";
  componentId: string;
  target: string;
  digest: string;
};

export type JuggleWorkHostMarketplaceRepair = {
  operation: "install" | "update" | "remove" | "activate" | "deactivate";
  cause: string;
  resources: string[];
  rollbackFailures?: Array<{ stage: string; message: string }>;
  recordedAt: number;
};

export type JuggleWorkHostMarketplaceInstallation = {
  pluginId: string;
  marketplaceId: string;
  name: string;
  description: string | null;
  packageRevision: string;
  packageDigest: string;
  status: "installed" | "repair_required";
  resources: JuggleWorkHostMarketplaceOwnedResource[];
  installedAt: number;
  updatedAt: number;
  repair?: JuggleWorkHostMarketplaceRepair;
};

export type JuggleWorkHostMarketplaceRegistryList = {
  schemaVersion: number;
  registryRevision: number;
  scope: JuggleWorkHostMarketplaceScope;
  active: boolean;
  installations: JuggleWorkHostMarketplaceInstallation[];
};

export type JuggleWorkHostMarketplaceMutationResult = {
  operation: "activate" | "deactivate" | "install" | "update" | "remove" | "cloud_only";
  changed: boolean;
  registryRevision: number;
  activeScope: JuggleWorkHostMarketplaceScope | null;
  installation: JuggleWorkHostMarketplaceInstallation | null;
  mcpOverlay: Record<string, Record<string, unknown>>;
};

export type JuggleWorkHostMarketplaceMutationInput = {
  scope: JuggleWorkHostMarketplaceIdentityScope;
  expectedRevision: number;
  idempotencyKey: string;
};

export type JuggleWorkHostMarketplaceMigrationResource = {
  kind: "file" | "mcp";
  target: string;
  digest: string;
};

export type JuggleWorkHostMarketplaceMigrationBlocker = {
  workspaceId: string;
  code: string;
  resource: string;
  message: string;
};

export type JuggleWorkHostMarketplaceMigrationWorkspacePlan = {
  workspaceId: string;
  label: string;
  path: string;
  recordDigest: string;
  resources: JuggleWorkHostMarketplaceMigrationResource[];
  blockers: Array<Omit<JuggleWorkHostMarketplaceMigrationBlocker, "workspaceId">>;
  migratable: boolean;
};

export type JuggleWorkHostMarketplaceMigrationPlan = {
  pluginId: string;
  packageDigest: string;
  registryRevision: number;
  workspaces: JuggleWorkHostMarketplaceMigrationWorkspacePlan[];
  blockers: JuggleWorkHostMarketplaceMigrationBlocker[];
  migratable: boolean;
  fingerprint: string;
  migrationToken: string;
};

export type JuggleWorkHostMarketplaceMigrationCommitInput = {
  scope: JuggleWorkHostMarketplaceIdentityScope;
  package: JuggleWorkHostMarketplacePackage;
  expectedRevision: number;
  idempotencyKey: string;
  workspaceCopies: Array<{ workspaceId: string; recordDigest: string }>;
  confirmed: true;
  fingerprint: string;
  migrationToken: string;
};

export type JuggleWorkHostMarketplaceMigrationResult = {
  operation: "migrate_workspace_copies";
  changed: true;
  migratedWorkspaces: string[];
  host: JuggleWorkHostMarketplaceMutationResult;
};

export type JuggleWorkServerDiagnostics = {
  ok: boolean;
  version: string;
  uptimeMs: number;
  readOnly: boolean;
  approval: { mode: "manual" | "auto"; timeoutMs: number };
  corsOrigins: string[];
  workspaceCount: number;
  activeWorkspaceId?: string | null;
  selectedWorkspaceId?: string | null;
  workspace: JuggleWorkWorkspaceInfo | null;
  authorizedRoots: string[];
  server: { host: string; port: number; configPath?: string | null };
  tokenSource: { client: string; host: string };
};

export type JuggleWorkServerSettings = {
  urlOverride?: string;
  portOverride?: number;
  token?: string;
  hostToken?: string;
  remoteAccessEnabled?: boolean;
};

// The shared WorkspaceWire contract now carries the opencode block; keep the
// historical name as an alias for the many existing imports.
export type JuggleWorkWorkspaceInfo = WorkspaceInfo;

export type JuggleWorkWorkspaceList = {
  items: JuggleWorkWorkspaceInfo[];
  workspaces?: WorkspaceInfo[];
  activeId?: string | null;
};

export type JuggleWorkSessionMessage = {
  info: Message;
  parts: Part[];
};

export type JuggleWorkSessionMessagePage =
  | { hasOlder: true; olderCursor: string }
  | { hasOlder: false; olderCursor: null };

export type JuggleWorkSessionMessagesResponse = {
  items: JuggleWorkSessionMessage[];
  page: JuggleWorkSessionMessagePage;
};

// Validate ownership before data can enter a shared transcript/query cache.
export function assertSessionMessagesScope(messages: JuggleWorkSessionMessage[] | undefined, sessionId: string) {
  if (!Array.isArray(messages) || messages.some(message => message?.info?.sessionID !== sessionId ||
    typeof message.info.id !== "string" || !Array.isArray(message.parts) ||
    message.parts.some(part => part?.sessionID !== sessionId || part.messageID !== message.info.id))) {
    throw new Error("Session transcript scope mismatch");
  }
}

export function assertSessionMessagePage(page: JuggleWorkSessionMessagePage) {
  if (page?.hasOlder === false && page.olderCursor === null) return;
  if (page?.hasOlder === true && typeof page.olderCursor === "string" && page.olderCursor.length > 0) return;
  throw new Error("Invalid session history page");
}

export type JuggleWorkSessionStatus =
  | { type: "idle" }
  | { type: "busy" }
  | { type: "retry"; attempt: number; message: string; next: number };

function assertSessionSnapshotStatus(status: JuggleWorkSessionStatus) {
  if (status?.type === "idle" || status?.type === "busy") return;
  if (status?.type === "retry" && Number.isFinite(status.attempt) && typeof status.message === "string" && Number.isFinite(status.next)) return;
  throw new Error("Invalid session snapshot status");
}

export type JuggleWorkSessionListItem = Session & {
  /** Added by current JuggleWork servers; optional for older remote workers. */
  status?: JuggleWorkSessionStatus;
};

export type JuggleWorkSessionSnapshot = {
  session: Session;
  messages: JuggleWorkSessionMessage[];
  /** Added by paginated servers; absence keeps older-server snapshots usable. */
  messagePage?: JuggleWorkSessionMessagePage;
  todos: Todo[];
  status: JuggleWorkSessionStatus;
  modelPreference?: JuggleWorkSessionModelPreference;
};

export function validateSessionSnapshot(value: unknown, sessionId: string) {
  const response = value as { item: JuggleWorkSessionSnapshot } | null;
  if (response?.item?.session?.id !== sessionId) throw new Error("Session snapshot scope mismatch");
  assertSessionMessagesScope(response.item.messages, sessionId);
  assertSessionSnapshotStatus(response.item.status);
  if (!Array.isArray(response.item.todos)) throw new Error("Invalid session snapshot todos");
  if (response.item.messagePage !== undefined) assertSessionMessagePage(response.item.messagePage);
  return response;
}

export type JuggleWorkSessionRunOrigin = "local-renderer" | "remote-control";
export type JuggleWorkSessionRunStatus = "starting" | "running" | "waiting" | "retrying" | "aborting";
export type JuggleWorkSessionRunObservation =
  | JuggleWorkSessionRunStatus
  | "idle"
  | "completed"
  | "failed"
  | "aborted";

export type JuggleWorkSessionRun = {
  workspaceId: string;
  sessionId: string;
  runId: string;
  generation: number;
  origin: JuggleWorkSessionRunOrigin;
  startCommandCorrelationId: string | null;
  abortCommandCorrelationId: string | null;
  status: JuggleWorkSessionRunStatus;
  observedActive: boolean;
  startedAt: number;
  updatedAt: number;
  activeObservedAt: number | null;
  abortRequestedAt: number | null;
};

export type JuggleWorkSessionStartResult =
  | { disposition: "started"; run: JuggleWorkSessionRun }
  | { disposition: "steered"; admissionId: string };

export type JuggleWorkVerifiedRunIdentity = {
  workspaceId: string;
  sessionId: string;
  runId: string;
  generation: number;
  requestId: string;
};

export type JuggleWorkVerifiedRunRead = JuggleWorkVerifiedRunIdentity & {
  messageId: string;
  startedAt: number;
  updatedAt: number;
  revision: number;
  state: "unconfirmed" | "admitted" | "delivered" | "completed" | "failed" | "aborted";
};

const verifiedRunId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const verifiedRunStates = new Set(["unconfirmed", "admitted", "delivered", "completed", "failed", "aborted"]);

export function isVerifiedSessionRunId(id: unknown): id is string {
  return typeof id === "string" && verifiedRunId.test(id);
}

export function validateVerifiedSessionRun(response: unknown, expected: JuggleWorkVerifiedRunIdentity) {
  const item = (response as { item?: JuggleWorkVerifiedRunRead } | null)?.item;
  const { workspaceId, sessionId, runId, generation, requestId } = expected;
  if (!item || item.workspaceId !== workspaceId || item.sessionId !== sessionId || item.runId !== runId ||
      item.generation !== generation || !Number.isSafeInteger(item.generation) || item.generation < 1 ||
      item.requestId !== requestId || !verifiedRunStates.has(item.state) ||
      typeof item.messageId !== "string" || !/^msg_[a-f0-9]{64}$/.test(item.messageId) ||
      !Number.isSafeInteger(item.revision) || item.revision < 1 || item.revision > 3 ||
      !Number.isSafeInteger(item.startedAt) || item.startedAt < 1 ||
      !Number.isSafeInteger(item.updatedAt) || item.updatedAt < item.startedAt) throw new Error("Invalid verified run evidence");
  return item;
}

export type JuggleWorkGoalStatus = "active" | "paused" | "blocked" | "completed" | "cancelled";
export type JuggleWorkGoalExecution = "idle" | "queued" | "running" | "waiting_user" | "retrying" | "usage_limited";
export type JuggleWorkGoalCriterion = {
  id: string;
  text: string;
  required: boolean;
  status: "pending" | "met" | "waived";
  evidence: string | null;
};
export type PersistentBudget = { minutes: number; tokenLimit?: number };
export type JuggleWorkSessionGoal = {
  persistent?: PersistentBudget & { retryCount?: number; since: number; deadline: number; wakeAt: number | null; tokens: number };
  id: string;
  workspaceId: string;
  sessionId: string;
  objective: string;
  criteria: JuggleWorkGoalCriterion[];
  status: JuggleWorkGoalStatus;
  execution: JuggleWorkGoalExecution;
  checkpoint: string | null;
  continuationTotal: number;
  continuationStreak: number;
  continuationCap: number;
  blockerReason: string | null;
  blockerCount: number;
  noProgressCount: number;
  /** Set when the system, not the model, stopped automatic continuation. */
  stopReason: JuggleWorkGoalStopReason | null;
  activeRunId: string | null;
  version: number;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
};
export type JuggleWorkGoalStopReason =
  | "time_budget"
  | "token_budget"
  | "usage_unknown"
  | "continuation_cap"
  | "no_progress"
  | "run_failed"
  | "run_aborted"
  | "run_lost"
  | "dispatch_failed"
  | "usage_limited";
export type JuggleWorkGoalCriterionInput = { id?: string; text: string; required?: boolean };
export type JuggleWorkGoalRunOptions = { model?: { providerID: string; modelID: string }; variant?: string };
export type JuggleWorkGoalStartResult = {
  item: JuggleWorkSessionGoal;
  run: { ordinal: number; runId: string | null } | null;
  /** Set when the goal was created but its first run could not start (for example, session busy). */
  startError?: { code: string };
};

export type JuggleWorkSessionPrompt = {
  /** 云文档引用与面板激活标签，只含定位信息。 */
  cloudDocTurn?: { currentTenantId: string | null; references: unknown[]; activeDoc?: unknown };
  officeSelectionRefs?: string[];
  officeInstructions?: import("@jugglework/types/office").OfficeSelectionInstruction[];
  messageID?: string;
  model?: { providerID: string; modelID: string };
  agent?: string;
  noReply?: boolean;
  tools?: Record<string, boolean>;
  format?: OutputFormat;
  system?: string;
  variant?: string;
  parts?: Array<TextPartInput | FilePartInput | AgentPartInput | SubtaskPartInput>;
  reasoning_effort?: string;
};

export type JuggleWorkPromptSuggestionInput = {
  turnKey: string;
  model: { providerID: string; modelID: string };
};

export type JuggleWorkPromptSuggestion = {
  turnKey: string;
  suggestion: string | null;
  reason?: "no_suggestion" | "ineligible_turn" | "context_unavailable" | "model_unavailable";
};

export type JuggleWorkSessionModelPreference = {
  workspaceId: string;
  sessionId: string;
  revision: number;
  mode: "auto" | "explicit";
  model: { providerID: string; modelID: string } | null;
  updatedAt: number;
};

export type JuggleWorkInteractionOrigin = "local-renderer" | "remote-control";
export type JuggleWorkPermissionResponse = "allow_once" | "always" | "reject";
export type JuggleWorkQuestionAnswer = { questionId: string; values: string[] };
export type JuggleWorkInteractionResolution = { interactionId: string; status: "resolved" };
export type JuggleWorkOwnedInteraction = {
  id: string;
  sessionID: string;
  protocol: "legacy" | "v2";
  targetSessionId: string;
  parentSessionId: string | null;
  rootSessionId: string;
  ancestryPath: string[];
} & Record<string, unknown>;
export type JuggleWorkInteractionSnapshot = {
  snapshotStartedAt: number;
  rootSessionId: string;
  includeDescendants: boolean;
  permissions: JuggleWorkOwnedInteraction[];
  questions: JuggleWorkOwnedInteraction[];
};
export type JuggleWorkPermissionReplyInput =
  | {
      origin: "local-renderer";
      commandCorrelationId: string | null;
      response: JuggleWorkPermissionResponse;
    }
  | {
      origin: "remote-control";
      commandCorrelationId: string | null;
      rootSessionId: string;
      response: Exclude<JuggleWorkPermissionResponse, "always">;
    };
export type JuggleWorkQuestionReplyInput =
  | {
      origin: "local-renderer";
      commandCorrelationId: string | null;
      answers: JuggleWorkQuestionAnswer[];
    }
  | {
      origin: "remote-control";
      commandCorrelationId: string | null;
      rootSessionId: string;
      answers: JuggleWorkQuestionAnswer[];
    };

export type JuggleWorkSessionPermissionModeRead = {
  state: SessionPermissionModeState | null;
  grants: SessionPermissionGrantRecord[];
  supported: boolean;
  profileVersion: number;
};
export type JuggleWorkSessionPermissionModeUpdateInput = SessionPermissionModeUpdateRequest;
export type JuggleWorkSessionPermissionModeUpdate = {
  state: SessionPermissionModeState;
  clearedGrantIds: string[];
};
export type JuggleWorkSessionPermissionGrantReply = {
  grant: SessionPermissionGrantRecord;
  state: SessionPermissionModeState | null;
};

export type JuggleWorkPluginItem = {
  spec: string;
  source: "config" | "dir.project" | "dir.global";
  scope: "project" | "global";
  path?: string;
};

export type JuggleWorkPluginWorkspacePolicy = {
  workspaceId: string;
  disabledPluginSpecs: string[];
  controllablePluginSpecs: string[];
  revision: number;
  updatedAt: number | null;
  enforcementReady: boolean;
};

export type JuggleWorkSkillItem = {
  name: string;
  path: string;
  description: string;
  scope: "project" | "global";
  trigger?: string;
  enabled?: boolean;
  ownerPluginId?: string;
  sourceKind?: "standalone" | "plugin" | "public";
};

export function parseJuggleWorkSkillItems(value: unknown): { items: JuggleWorkSkillItem[] } {
  if (!isJsonRecord(value) || !Array.isArray(value.items)) return { items: [] };
  return {
    items: value.items.flatMap((entry) => {
      if (!isJsonRecord(entry)
        || typeof entry.name !== "string"
        || typeof entry.path !== "string"
        || typeof entry.description !== "string"
        || (entry.scope !== "project" && entry.scope !== "global")) return [];
      return [{
        name: entry.name,
        path: entry.path,
        description: entry.description,
        scope: entry.scope,
        ...(typeof entry.trigger === "string" ? { trigger: entry.trigger } : {}),
        ...(typeof entry.enabled === "boolean" ? { enabled: entry.enabled } : {}),
        ...(typeof entry.ownerPluginId === "string" && entry.ownerPluginId.trim()
          ? { ownerPluginId: entry.ownerPluginId }
          : {}),
        ...(entry.sourceKind === "standalone" || entry.sourceKind === "plugin" || entry.sourceKind === "public"
          ? { sourceKind: entry.sourceKind }
          : {}),
      }];
    }),
  };
}

export type JuggleWorkSkillWorkspacePolicy = {
  workspaceId: string;
  disabledSkillNames: string[];
  revision: number;
  updatedAt: number | null;
  enforcementReady: boolean;
};

export type JuggleWorkSkillContent = {
  item: JuggleWorkSkillItem;
  content: string;
};

export type JuggleWorkSkillDetail = JuggleWorkSkillContent & {
  files: Array<{ relPath: string; size: number }>;
};

export type MotionExportJob = { revision: number; status: 'running' | 'completed' | 'failed' | 'cancelled'; progress: number; path?: string; error?: string };
export type MotionFont = 'sans' | 'serif' | 'mono';
export type MotionLayer = {id:string; text:string; x:number; y:number; font:MotionFont; size:number; color:string};
export type MotionImageLayer = {id:string; path:string; kind:'image'|'logo'|'watermark'; x:number; y:number; width:number; opacity:number; aboveText:boolean};
export type MotionComposition = {
  kind?: "html";
  workspaceId: string; projectId: string; sessionId: string; turnId: string; revision: number; sha256: string;
};
export type MotionCommand = { revision: number; projectId: string } & ({ undo: true } | {
  sceneId: string; composition: MotionComposition; media?: string; append: boolean; insertAfter?: true; duration: number;
} | {
  sceneId:string; operation:'insert'|'duplicate'|'delete'|'split'; atFrame?:number;
} | {
  titleFont?:MotionFont; titleSize?:number; titleColor?:string; layers?:MotionLayer[];
  images?:MotionImageLayer[];
  sceneId: string; title?: string; frames?: number; media?: string | null; audio?: string | null;
  moveTo?: number; titleX?: number; titleY?: number;
  aspectRatio?: '16:9' | '9:16' | '1:1'; resolution?: 720 | 1080;
  animation?: 'none' | 'fade' | 'rise'; transition?: 'cut' | 'fade'; volume?: number;
});
export type JuggleWorkWorkspaceFileContent = {
  path: string;
  content: string;
  bytes: number;
  updatedAt: number;
};

export type JuggleWorkWorkspaceFileWriteResult = {
  ok: boolean;
  path: string;
  bytes: number;
  updatedAt: number;
  revision?: string;
};

export type JuggleWorkWorkspaceFileDeleteResult = {
  ok: boolean;
  path: string;
  code?: string;
};

export type JuggleWorkAuthorizedFoldersResponse = {
  folders: string[];
  hiddenCount: number;
  workspaceRoot: string;
};

export type JuggleWorkAuthorizedFoldersUpdateResponse = {
  folders: string[];
  hiddenCount: number;
  updatedAt: number;
};

export type JuggleWorkRuntimeConfigMigrationResult = {
  migrated: boolean;
  keys: string[];
  legacyKeys: string[];
  userOpencodeKeys: string[];
  updatedAt: number | null;
  legacyError?: string | null;
};

export type JuggleWorkRuntimeDisabledProvidersResult = {
  ok: true;
  disabledProviders: string[];
  changed?: boolean;
};

export type JuggleWorkLegacyConfigSweepState = {
  version: 1;
  sweptAt: string;
  files: Array<{
    path: string;
    removedKeys: string[];
    backupPath: string | null;
  }>;
  error?: string;
};

export type JuggleWorkRuntimeConfigStatus = {
  runtime: Record<string, unknown>;
  runtimeKeys: string[];
  effectiveRuntime: Record<string, unknown>;
  managedFilePath: string;
  managedFileRebuiltAt: number | null;
  managedFileContentRedacted: string | null;
  sweep: JuggleWorkLegacyConfigSweepState | null;
  sources?: {
    projectOpencode: { path: string; exists: boolean; keys: string[]; config: Record<string, unknown> };
    globalOpencode: { path: string; exists: boolean; keys: string[]; config: Record<string, unknown> };
    runtimeDatabase: { keys: string[]; config: Record<string, unknown> };
    injected: { keys: string[]; config: Record<string, unknown> };
  };
  legacyJuggleWork: {
    path: string;
    keys: string[];
    error: string | null;
  };
  userOpencode: {
    path: string;
    exists: boolean;
    keys: string[];
    migratableKeys: string[];
  };
};

export type JuggleWorkDesktopCloudSyncChange = {
  id: string;
  kind: "new" | "modified" | "removed";
  resourceKind: "llmProvider" | "marketplace" | "plugin" | "configItem";
  changeVersion: number;
  marketplaceId?: string;
  pluginId?: string;
  previousLastUpdatedAt: string | null;
  nextLastUpdatedAt: string | null;
  queuedAt: number;
};

export type JuggleWorkDesktopCloudSyncState = {
  entries: Record<string, unknown>;
  updatedAt: number;
  version: 1 | 2;
};

export type JuggleWorkDesktopCloudSyncResult = {
  changes: JuggleWorkDesktopCloudSyncChange[];
  state: JuggleWorkDesktopCloudSyncState;
};

export type JuggleWorkCloudPluginInstallResult = {
  item: CloudImportedPlugin;
  warnings: string[];
  status?: "installed" | "partial" | "failed" | "repair_required";
  outcomes?: CloudImportedPlugin["files"];
  conflicts?: Array<{
    code: "file_ownership_conflict" | "mcp_ownership_conflict";
    configObjectId: string;
    resource: string;
    message: string;
  }>;
  refreshHints?: string[];
  changed?: boolean;
  current?: CloudImportedPlugin | null;
  operation?: "install" | "sync" | "remove";
  mutations?: JuggleWorkCloudPluginMutations;
  repair?: CloudImportedPlugin["repair"];
  resolvedRevision?: string;
  cause?: string;
  rollbackFailures?: Array<{ stage: string; message: string }>;
};

export type JuggleWorkCloudPluginMutations = {
  filesWritten: string[];
  filesRemoved: string[];
  mcpUpserted: string[];
  mcpRemoved: string[];
  installationRecordChanged: boolean;
  engineSynchronized: boolean;
};

export type JuggleWorkCloudPluginMutationErrorDetails = {
  status?: JuggleWorkCloudPluginInstallResult["status"];
  item?: CloudImportedPlugin;
  warnings?: string[];
  outcomes?: CloudImportedPluginFile[];
  conflicts?: NonNullable<JuggleWorkCloudPluginInstallResult["conflicts"]>;
  refreshHints?: string[];
  changed?: boolean;
  current?: CloudImportedPlugin | null;
  operation?: "install" | "sync" | "remove";
  mutations?: JuggleWorkCloudPluginMutations;
  repair?: CloudImportedPlugin["repair"];
  resolvedRevision?: string;
  cause?: string;
  rollbackFailures?: Array<{ stage: string; message: string }>;
};

export type JuggleWorkCloudPluginsResult = {
  marketplaces: Record<string, CloudImportedMarketplace>;
  plugins: Record<string, CloudImportedPlugin>;
};

export type JuggleWorkClaudePluginComponent = {
  type: "mcp" | "skill" | "command" | "agent";
  name: string;
  description: string | null;
};

export type JuggleWorkClaudePluginPreview = {
  pluginId: string;
  name: string;
  description: string | null;
  version: string | null;
  source: { owner: string; repo: string; ref: string; dir: string | null };
  components: JuggleWorkClaudePluginComponent[];
  warnings: string[];
};

function arrayBufferToBase64(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

export type JuggleWorkCommandItem = {
  name: string;
  description?: string;
  template: string;
  agent?: string;
  model?: string | null;
  subtask?: boolean;
  scope: "workspace" | "global";
};

export type JuggleWorkMcpItem = {
  name: string;
  config: Record<string, unknown>;
  source: "config.project" | "config.global" | "config.remote";
  disabledByTools?: boolean;
};

export type JuggleWorkMcpEngineSync = {
  status: "ok" | "failed";
  at: number;
  failures: Array<{ name: string; status?: number; message?: string }>;
};

export type JuggleWorkCloudMcpProviderModelContext = {
  provider: string;
  model: string;
};

export type JuggleWorkCloudMcpFailureStage =
  | "prerequisites"
  | "token_mint"
  | "desired_config"
  | "engine_delivery"
  | "transport_auth"
  | "tool_registration"
  | "provider_projection"
  | "plugin_load"
  | "steering"
  | "desired"
  | "workspace"
  | "configuration"
  | "registration"
  | "engine_status"
  | "tool_ids"
  | "plugin_canary";

export type JuggleWorkCloudMcpFailureCode =
  | "cloud_desired_missing"
  | "cloud_mcp_missing"
  | "cloud_mcp_disabled"
  | "cloud_endpoint_invalid"
  | "cloud_token_org_mismatch"
  | "cloud_mcp_needs_auth"
  | "invalid_mcp_token"
  | "mcp_session_revoked"
  | "mcp_membership_revoked"
  | "insufficient_mcp_scope"
  | "wrong_mcp_resource"
  | "workspace_directory_ambiguous"
  | "opencode_unconfigured"
  | "opencode_engine_unreachable"
  | "opencode_unreachable"
  | "cloud_status_missing"
  | "cloud_disabled"
  | "jugglework_cloud_auth_required"
  | "jugglework_cloud_auth_invalid"
  | "jugglework_cloud_token_expired"
  | "jugglework_cloud_membership_required"
  | "jugglework_cloud_scope_missing"
  | "jugglework_cloud_resource_forbidden"
  | "jugglework_cloud_resource_not_found"
  | "jugglework_cloud_client_registration_required"
  | "cloud_connection_failed"
  | "cloud_registration_failed"
  | "cloud_tools_denied"
  | "opencode_tool_ids_unsupported"
  | "opencode_tool_ids_unavailable"
  | "cloud_tools_missing"
  | "provider_projection_unavailable"
  | "provider_projection_missing"
  | "extensions_plugin_missing"
  | string;

export type JuggleWorkCloudMcpFailure = {
  code: JuggleWorkCloudMcpFailureCode;
  stage: JuggleWorkCloudMcpFailureStage | string;
  retryable: boolean;
  recommendedAction: string;
  message: string;
  aliases?: string[];
  requestId?: string;
  referenceId?: string;
  details?: unknown;
};

export type JuggleWorkCloudMcpCompatibility = {
  jugglework: {
    serverVersion: string | null;
    app: Record<string, string | number | boolean | null> | null;
  };
  opencode: {
    expectedVersion: string | null;
    actualVersion: string | null;
    probe: "ok" | "unavailable" | "not_checked" | string;
    error?: unknown;
  };
  pluginFileHashes: Array<{
    name: string;
    sha256: string | null;
    error?: string;
  }>;
  supportedFeatures: {
    dynamicMcp: boolean;
    directoryScoping: boolean;
    toolIds: boolean;
    providerToolProjection: boolean;
    pluginCanaries: boolean;
  };
  experimentalToolIds: {
    checked: boolean;
    expected: string[];
    present: string[];
    missing: string[];
    includesMcpTools: boolean | null;
    limitation?: string;
    error?: unknown;
  };
  experimentalProviderTools: {
    checked: boolean;
    provider?: string;
    model?: string;
    expected: string[];
    present: string[];
    missing: string[];
    includesMcpTools: boolean | null;
    limitation?: string;
    error?: unknown;
  };
};

export type JuggleWorkCloudMcpHealthPhase =
  | "missing_desired"
  | "workspace_ambiguous"
  | "engine_unconfigured"
  | "engine_unreachable"
  | "engine_missing"
  | "engine_disabled"
  | "engine_needs_auth"
  | "engine_needs_client_registration"
  | "engine_failed"
  | "registration_failed"
  | "denied_by_tools"
  | "tool_ids_unsupported"
  | "cloud_tools_missing"
  | "provider_projection_missing"
  | "extensions_plugin_missing"
  | "ready"
  | string;

export type JuggleWorkCloudMcpDeliverySnapshot = {
  state: "not_desired" | "pending" | "registering" | "ready" | "failed" | "stale" | string;
  desiredRevision: string | null;
  appliedRevision: string | null;
  updatedAt: number | null;
  appliedAt: number | null;
  lastAttemptAt: number | null;
  trigger?: string;
  failure?: JuggleWorkCloudMcpFailure;
};

export type JuggleWorkCloudMcpProbeStep = {
  step: "initialize" | "initialized_notice" | "tools_list" | string;
  ok: boolean;
  httpStatus?: number;
  latencyMs: number;
  error?: unknown;
};

export type JuggleWorkCloudMcpProbeTrace = {
  endpoint: string | null;
  startedAt: string;
  latencyMs: number;
  protocolVersion: string | null;
  serverInfo: { name: string | null; version: string | null } | null;
  steps: JuggleWorkCloudMcpProbeStep[];
};

export type JuggleWorkCloudMcpEngineRefreshStep = {
  step: "engine_disconnect" | "reapply" | string;
  ok: boolean;
  latencyMs: number;
  detail?: unknown;
};

export type JuggleWorkCloudMcpEngineRefresh = {
  performed: boolean;
  reason?: "desired_missing" | string;
  trigger: string;
  startedAt: string;
  finishedAt: string;
  steps: JuggleWorkCloudMcpEngineRefreshStep[];
};

export type JuggleWorkCloudMcpEngineRefreshResult = {
  refresh: JuggleWorkCloudMcpEngineRefresh;
  health: JuggleWorkCloudMcpHealth;
};

export type JuggleWorkCloudMcpHealth = {
  schemaVersion: 1;
  phase: JuggleWorkCloudMcpHealthPhase;
  usable: boolean;
  usableByCurrentModel: boolean | null;
  connectCatalogEnabled: boolean;
  workspace: {
    id: string;
    type: string;
    directory: string | null;
    path: string;
  };
  desired: {
    present: boolean;
    name: "jugglework-cloud";
    revision: string | null;
    config: Record<string, unknown> | null;
    token: {
      present: boolean;
      metadata: Record<string, string | number | boolean | null>;
    };
    org?: Record<string, string | number | boolean | null>;
    app?: Record<string, string | number | boolean | null>;
    updatedAt?: number;
  };
  delivery: JuggleWorkCloudMcpDeliverySnapshot;
  engine: {
    status: "not_checked" | "missing" | "connected" | "disabled" | "failed" | "needs_auth" | "needs_client_registration" | "unreachable" | "unknown" | string;
    error?: unknown;
  };
  /** The engine's own view of every MCP server it tracks (older servers omit this). */
  engineInspection?: {
    checked: boolean;
    cloudPresent?: boolean;
    serverCount?: number;
    servers?: Array<{ name: string; status: string; error?: string }>;
  };
  tools: {
    expected: string[];
    present: string[];
    missing: string[];
    direct: {
      checked: boolean;
      source: "mcp_tools_list" | string;
      expected: string[];
      present: string[];
      missing: string[];
      trace?: JuggleWorkCloudMcpProbeTrace;
      error?: unknown;
      failure?: JuggleWorkCloudMcpFailure;
    };
    providerProjection: {
      checked: boolean;
      provider?: string;
      model?: string;
      source?: "experimental_tool" | "provider_capability" | string;
      limitation?: string;
      modelExists?: boolean;
      toolCalling?: boolean | null;
      present: string[];
      missing: string[];
      error?: unknown;
    };
  };
  pluginCanaries: {
    expected: string[];
    present: string[];
    missing: string[];
  };
  compatibility: JuggleWorkCloudMcpCompatibility;
  toolDenies: unknown[];
  firstFailure: JuggleWorkCloudMcpFailure | null;
  checkedAt: string;
  durationMs?: number;
};

export type JuggleWorkCloudMcpReconcilePayload = {
  workspaceId: string;
  name: "jugglework-cloud";
  config: Record<string, unknown>;
  tokenMetadata?: Record<string, string | number | boolean | null>;
  org?: Record<string, string | number | boolean | null>;
  app?: Record<string, string | number | boolean | null>;
  appVersion?: string;
  buildSha?: string;
  connectCatalogEnabled?: boolean;
  trigger?: string;
  provider?: string;
  model?: string;
  /**
   * 账号级目录配置（不带 workspaceKey 的目录令牌）。只在目录令牌缺失或临近过期时
   * 附带；省略时服务端保留 host 级已有的那一份，不会被工作区执行令牌顶替。
   */
  catalog?: { config: Record<string, unknown> };
};

export type JuggleWorkCloudMcpWorkspaceKey = {
  workspaceId: string;
  workspaceKey: string;
};

export type JuggleWorkWorkspaceExport = {
  workspaceId: string;
  exportedAt: number;
  opencode?: Record<string, unknown>;
  jugglework?: Record<string, unknown>;
  skills?: Array<{ name: string; description?: string; trigger?: string; content: string }>;
  commands?: Array<{ name: string; description?: string; template?: string }>;
  files?: Array<{ path: string; content: string }>;
};

export type JuggleWorkWorkspaceImportChange = {
  kind: "opencode" | "jugglework" | "skill" | "command" | "file";
  action: "create" | "update" | "replace" | "delete" | "unchanged";
  label: string;
  path: string;
};

export type JuggleWorkWorkspaceImportPreview = {
  fingerprint: string;
  summary: {
    total: number;
    create: number;
    update: number;
    replace: number;
    delete: number;
    unchanged: number;
  };
  changes: JuggleWorkWorkspaceImportChange[];
};

export type JuggleWorkWorkspaceExportSensitiveMode = "auto" | "include" | "exclude";

export type JuggleWorkWorkspaceExportWarning = {
  id: string;
  label: string;
  detail: string;
};

export type JuggleWorkBlueprintSessionsMaterializeResult = {
  ok: boolean;
  created: Array<{ templateId: string; sessionId: string; title: string }>;
  existing: Array<{ templateId: string; sessionId: string }>;
  openSessionId: string | null;
};

export type JuggleWorkArtifactItem = {
  id: string;
  name?: string;
  path?: string;
  size?: number;
  createdAt?: number;
  updatedAt?: number;
  mime?: string;
};

export type JuggleWorkArtifactList = {
  items: JuggleWorkArtifactItem[];
};

export type GoogleWorkspaceAccount = {
  accountId: string | null;
  email: string | null;
  name: string | null;
  picture: string | null;
  sub: string | null;
  scopes?: string[];
  connectedAt?: string | null;
};

export type GoogleWorkspaceAuthStatus = {
  configured: boolean;
  missing: string[];
  customClient: boolean;
  vault: "encrypted" | "plaintext-dev" | "unavailable";
  connected: boolean;
  account: GoogleWorkspaceAccount | null;
  accounts: GoogleWorkspaceAccount[];
  activeAccountId: string | null;
  scopes: string[];
  connectedAt: string | null;
  error: string | null;
  testStatus: string | null;
  smokeTest: {
    driveFileId: string | null;
    driveFileName: string | null;
    gmailDraftId: string | null;
  } | null;
  connect?: {
    enabled: true;
    cloudMcpPresent: boolean;
    guidance: string;
  };
};

export type JuggleWorkConnectState = {
  ok: true;
  schemaVersion: 1;
  connectEnabled: boolean;
  cloudMcpPresent: boolean;
  googleWorkspace: { legacyConfigured: boolean };
};

export type GoogleWorkspaceConnectStart = {
  flowId: string;
  authUrl: string;
  expiresAt: number;
};

export type GoogleWorkspaceConnectStatus = {
  flowId: string;
  status: "pending" | "connected" | "failed" | "expired";
  expiresAt: number;
  error: string | null;
  googleWorkspace: GoogleWorkspaceAuthStatus | null;
};

export type JuggleWorkExtensionActionCall = {
  extensionId: string;
  action: string;
  args?: Record<string, unknown>;
  context?: Record<string, unknown>;
};

export type JuggleWorkExtensionActionResult =
  | {
    ok: true;
    extensionId: string;
    action: string;
    result: unknown;
    context?: Record<string, unknown>;
  }
  | {
    ok: false;
    error: string;
    message: string;
  };

export type JuggleWorkResolvedArtifactTarget = {
  id: string;
  kind: "file" | "url";
  value: string;
  name: string;
  preview: "browser" | "markdown" | "sheet" | "slides" | "image" | "video" | "pdf" | "html" | "text" | "external";
  confidence: number;
  reason: string;
  exists?: boolean;
  size?: number;
  updatedAt?: number;
  contentType?: string;
};

export type JuggleWorkWorkspaceFileStat = {
  ok: boolean;
  path: string;
  exists: boolean;
  kind?: "file" | "dir" | "other";
  size?: number;
  updatedAt?: number;
};

export type JuggleWorkInboxItem = {
  id: string;
  name?: string;
  path?: string;
  size?: number;
  updatedAt?: number;
};

export type JuggleWorkInboxList = {
  items: JuggleWorkInboxItem[];
};

export type JuggleWorkInboxUploadResult = {
  ok: boolean;
  path: string;
  bytes: number;
};

export type JuggleWorkUserEnvItem = {
  key: string;
  updatedAt: number;
  hasValue: boolean;
  value?: string;
};

export type JuggleWorkActor = {
  type: "remote" | "host";
  clientId?: string;
  tokenHash?: string;
};

export type JuggleWorkAuditEntry = {
  id: string;
  workspaceId: string;
  actor: JuggleWorkActor;
  action: string;
  target: string;
  summary: string;
  timestamp: number;
};

export type JuggleWorkReloadTrigger = {
  type: "skill" | "plugin" | "config" | "mcp" | "agent" | "command";
  name?: string;
  action?: "added" | "removed" | "updated";
  path?: string;
};

export type JuggleWorkReloadEvent = {
  id: string;
  seq: number;
  workspaceId: string;
  reason: "plugins" | "skills" | "mcp" | "config" | "agents" | "commands";
  trigger?: JuggleWorkReloadTrigger;
  timestamp: number;
};

export type JuggleWorkSessionGroupDefinition = {
  id: string;
  label: string;
};

export type JuggleWorkSessionGroupState = {
  groups: JuggleWorkSessionGroupDefinition[];
  assignments: Record<string, string>;
};

/** Pinned sessions of one workspace, newest pin first. `pinnedAt` is epoch ms. */
export type JuggleWorkSessionPinState = {
  pins: { sessionId: string; pinnedAt: number }[];
};

export type JuggleWorkSessionGroupEvent = {
  id: string;
  seq: number;
  workspaceId: string;
  type: "session_groups.updated";
  action: "created" | "updated" | "deleted" | "assigned" | "reordered" | "imported" | "pinned" | "unpinned";
  groupId?: string;
  sessionId?: string;
  timestamp: number;
};

// Fallback for explicit server-mode URL derivation. Desktop local workers replace this
// with the persisted runtime-discovered port once the host reports it.
export const DEFAULT_JUGGLEWORK_SERVER_PORT = 8787;

const STORAGE_URL_OVERRIDE = "jugglework.server.urlOverride";
const STORAGE_PORT_OVERRIDE = "jugglework.server.port";
const STORAGE_TOKEN = "jugglework.server.token";
const STORAGE_HOST_AUTH_KEY = "jugglework.server.hostToken";
const STORAGE_REMOTE_ACCESS = "jugglework.server.remoteAccessEnabled";

export function normalizeJuggleWorkServerUrl(input: string) {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const withProtocol = /^https?:\/\//.test(trimmed) ? trimmed : `http://${trimmed}`;
  return withProtocol.replace(/\/+$/, "");
}

export function isLoopbackJuggleWorkServerUrl(input: string) {
  const normalized = normalizeJuggleWorkServerUrl(input) ?? "";
  if (!normalized) return false;
  try {
    const hostname = new URL(normalized).hostname.toLowerCase();
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

export function parseJuggleWorkWorkspaceIdFromUrl(input: string) {
  const normalized = normalizeJuggleWorkServerUrl(input) ?? "";
  if (!normalized) return null;

  try {
    const url = new URL(normalized);
    const segments = url.pathname.split("/").filter(Boolean);
    const legacyIndex = segments.indexOf("w");
    if (legacyIndex >= 0 && segments[legacyIndex + 1]) {
      return decodeURIComponent(segments[legacyIndex + 1]);
    }
    const workspaceIndex = segments.indexOf("workspace");
    if (workspaceIndex >= 0 && segments[workspaceIndex + 1]) {
      return decodeURIComponent(segments[workspaceIndex + 1]);
    }
    return null;
  } catch {
    const match = normalized.match(/\/(?:w|workspace)\/([^/?#]+)/);
    if (!match?.[1]) return null;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
}

export function buildJuggleWorkWorkspaceBaseUrl(hostUrl: string, workspaceId?: string | null) {
  const normalized = normalizeJuggleWorkServerUrl(hostUrl) ?? "";
  if (!normalized) return null;

  try {
    const url = new URL(normalized);
    const segments = url.pathname.split("/").filter(Boolean);
    const workspaceIndex = segments.indexOf("workspace");
    const legacyIndex = segments.indexOf("w");
    const mountIndex = workspaceIndex >= 0 ? workspaceIndex : legacyIndex;
    if (mountIndex >= 0 && segments[mountIndex + 1]) {
      const prefix = segments.slice(0, mountIndex).join("/");
      url.pathname = `${prefix ? `/${prefix}` : ""}/workspace/${encodeURIComponent(
        decodeURIComponent(segments[mountIndex + 1]),
      )}`;
      return url.toString().replace(/\/+$/, "");
    }

    const id = (workspaceId ?? "").trim();
    if (!id) return url.toString().replace(/\/+$/, "");

    const basePath = url.pathname.replace(/\/+$/, "");
    url.pathname = `${basePath}/workspace/${encodeURIComponent(id)}`;
    return url.toString().replace(/\/+$/, "");
  } catch {
    const id = (workspaceId ?? "").trim();
    if (!id) return normalized;
    return `${normalized.replace(/\/+$/, "")}/workspace/${encodeURIComponent(id)}`;
  }
}

const JUGGLEWORK_INVITE_PARAM_URL = "ow_url";
const JUGGLEWORK_INVITE_PARAM_TOKEN = "ow_token";
const JUGGLEWORK_INVITE_PARAM_STARTUP = "ow_startup";
const JUGGLEWORK_INVITE_PARAM_AUTO_CONNECT = "ow_auto_connect";

export type JuggleWorkConnectInvite = {
  url: string;
  token?: string;
  startup?: "server";
  autoConnect?: boolean;
};

export function readJuggleWorkConnectInviteFromSearch(input: string | URLSearchParams) {
  const search =
    typeof input === "string"
      ? new URLSearchParams(input.startsWith("?") ? input.slice(1) : input)
      : input;

  const rawUrl = search.get(JUGGLEWORK_INVITE_PARAM_URL)?.trim() ?? "";
  const url = normalizeJuggleWorkServerUrl(rawUrl);
  if (!url) return null;

  const token = search.get(JUGGLEWORK_INVITE_PARAM_TOKEN)?.trim() ?? "";
  const startupRaw = search.get(JUGGLEWORK_INVITE_PARAM_STARTUP)?.trim() ?? "";
  const startup = startupRaw === "server" ? "server" : undefined;
  const autoConnect = search.get(JUGGLEWORK_INVITE_PARAM_AUTO_CONNECT)?.trim() === "1";

  return {
    url,
    token: token || undefined,
    startup,
    autoConnect: autoConnect || undefined,
  } satisfies JuggleWorkConnectInvite;
}

export function stripJuggleWorkConnectInviteFromUrl(input: string) {
  try {
    const url = new URL(input);
    url.searchParams.delete(JUGGLEWORK_INVITE_PARAM_URL);
    url.searchParams.delete(JUGGLEWORK_INVITE_PARAM_TOKEN);
    url.searchParams.delete(JUGGLEWORK_INVITE_PARAM_STARTUP);
    url.searchParams.delete(JUGGLEWORK_INVITE_PARAM_AUTO_CONNECT);
    return url.toString();
  } catch {
    return input;
  }
}

export function readJuggleWorkServerSettings(): JuggleWorkServerSettings {
  if (typeof window === "undefined") return {};
  try {
    const urlOverride = normalizeJuggleWorkServerUrl(
      window.localStorage.getItem(STORAGE_URL_OVERRIDE) ?? "",
    );
    const portRaw = window.localStorage.getItem(STORAGE_PORT_OVERRIDE) ?? "";
    const portOverride = portRaw ? Number(portRaw) : undefined;
    const token = window.localStorage.getItem(STORAGE_TOKEN) ?? undefined;
    const hostToken = window.localStorage.getItem(STORAGE_HOST_AUTH_KEY) ?? undefined;
    const remoteAccessRaw = window.localStorage.getItem(STORAGE_REMOTE_ACCESS) ?? "";
    return {
      urlOverride: urlOverride ?? undefined,
      portOverride: Number.isNaN(portOverride) ? undefined : portOverride,
      token: token?.trim() || undefined,
      hostToken: hostToken?.trim() || undefined,
      remoteAccessEnabled: remoteAccessRaw === "1",
    };
  } catch {
    return {};
  }
}

export function writeJuggleWorkServerSettings(next: JuggleWorkServerSettings): JuggleWorkServerSettings {
  if (typeof window === "undefined") return next;
  try {
    const urlOverride = normalizeJuggleWorkServerUrl(next.urlOverride ?? "");
    const portOverride = typeof next.portOverride === "number" ? next.portOverride : undefined;
    const token = next.token?.trim() || undefined;
    const hostToken = next.hostToken?.trim() || undefined;
    const remoteAccessEnabled = next.remoteAccessEnabled === true;

    if (urlOverride) {
      window.localStorage.setItem(STORAGE_URL_OVERRIDE, urlOverride);
    } else {
      window.localStorage.removeItem(STORAGE_URL_OVERRIDE);
    }

    if (typeof portOverride === "number" && !Number.isNaN(portOverride)) {
      window.localStorage.setItem(STORAGE_PORT_OVERRIDE, String(portOverride));
    } else {
      window.localStorage.removeItem(STORAGE_PORT_OVERRIDE);
    }

    if (token) {
      window.localStorage.setItem(STORAGE_TOKEN, token);
    } else {
      window.localStorage.removeItem(STORAGE_TOKEN);
    }

    if (hostToken) {
      window.localStorage.setItem(STORAGE_HOST_AUTH_KEY, hostToken);
    } else {
      window.localStorage.removeItem(STORAGE_HOST_AUTH_KEY);
    }

    if (remoteAccessEnabled) {
      window.localStorage.setItem(STORAGE_REMOTE_ACCESS, "1");
    } else {
      window.localStorage.removeItem(STORAGE_REMOTE_ACCESS);
    }

    return readJuggleWorkServerSettings();
  } catch {
    return next;
  }
}

export function hydrateJuggleWorkServerSettingsFromEnv() {
  if (typeof window === "undefined") return;

  const envUrl = typeof import.meta.env?.VITE_JUGGLEWORK_URL === "string"
    ? import.meta.env.VITE_JUGGLEWORK_URL.trim()
    : "";
  const envPort = typeof import.meta.env?.VITE_JUGGLEWORK_PORT === "string"
    ? import.meta.env.VITE_JUGGLEWORK_PORT.trim()
    : "";
  const envToken = typeof import.meta.env?.VITE_JUGGLEWORK_TOKEN === "string"
    ? import.meta.env.VITE_JUGGLEWORK_TOKEN.trim()
    : "";
  const envHostToken = typeof import.meta.env?.VITE_JUGGLEWORK_HOST_TOKEN === "string"
    ? import.meta.env.VITE_JUGGLEWORK_HOST_TOKEN.trim()
    : "";

  if (!envUrl && !envPort && !envToken && !envHostToken) return;

  try {
    const current = readJuggleWorkServerSettings();
    const next: JuggleWorkServerSettings = { ...current };
    let changed = false;

    if (!current.urlOverride && envUrl) {
      next.urlOverride = normalizeJuggleWorkServerUrl(envUrl) ?? undefined;
      changed = true;
    }

    if (!current.portOverride && envPort) {
      const parsed = Number(envPort);
      if (Number.isFinite(parsed) && parsed > 0) {
        next.portOverride = parsed;
        changed = true;
      }
    }

    if (!current.token && envToken) {
      next.token = envToken;
      changed = true;
    }

    if (!current.hostToken && envHostToken) {
      next.hostToken = envHostToken;
      changed = true;
    }

    if (changed) {
      writeJuggleWorkServerSettings(next);
    }
  } catch {
    // ignore
  }
}

export function clearJuggleWorkServerSettings() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_URL_OVERRIDE);
    window.localStorage.removeItem(STORAGE_PORT_OVERRIDE);
    window.localStorage.removeItem(STORAGE_TOKEN);
    window.localStorage.removeItem(STORAGE_HOST_AUTH_KEY);
    window.localStorage.removeItem(STORAGE_REMOTE_ACCESS);
  } catch {
    // ignore
  }
}

export type DesignSummary = { id: string; title: string; revision: number; thumbnail: string; updatedAt: number };
type DesignDocument = import('../../react-app/domains/design/project').DesignProject;
type RevisionAPI = import('../../react-app/domains/design/revision-plan').RevisionClient['reviseDesign'];
export class JuggleWorkServerError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * The shared engine is still owned by an active task. This is a temporary
 * reload fence, not a failed engine: callers should keep the reload pending
 * and retry after task activity settles.
 */
export function isEngineReloadDeferredError(error: unknown): error is JuggleWorkServerError {
  return error instanceof JuggleWorkServerError
    && error.code === "engine_reload_blocked_active_runs";
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function invalidHostMarketplaceResponse(message: string): never {
  throw new Error(`Invalid host Marketplace response: ${message}`);
}

function hostMarketplaceRecord(value: unknown, label: string): Record<string, unknown> {
  return isJsonRecord(value) ? value : invalidHostMarketplaceResponse(`${label} must be an object.`);
}

function hostMarketplaceString(value: unknown, label: string): string {
  return typeof value === "string" ? value : invalidHostMarketplaceResponse(`${label} must be a string.`);
}

function hostMarketplaceNumber(value: unknown, label: string): number {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : invalidHostMarketplaceResponse(`${label} must be a finite number.`);
}

function hostMarketplaceBoolean(value: unknown, label: string): boolean {
  return typeof value === "boolean" ? value : invalidHostMarketplaceResponse(`${label} must be a boolean.`);
}

function parseHostMarketplaceScope(value: unknown, label = "scope"): JuggleWorkHostMarketplaceScope {
  const scope = hostMarketplaceRecord(value, label);
  return {
    environmentId: hostMarketplaceString(scope.environmentId, `${label}.environmentId`),
    controlPlaneOrigin: hostMarketplaceString(scope.controlPlaneOrigin, `${label}.controlPlaneOrigin`),
    userId: hostMarketplaceString(scope.userId, `${label}.userId`),
    organizationId: hostMarketplaceString(scope.organizationId, `${label}.organizationId`),
  };
}

function parseHostMarketplaceRepair(value: unknown): JuggleWorkHostMarketplaceRepair {
  const repair = hostMarketplaceRecord(value, "repair");
  const operation = repair.operation;
  if (operation !== "install" && operation !== "update" && operation !== "remove" && operation !== "activate" && operation !== "deactivate") {
    invalidHostMarketplaceResponse("repair.operation is unsupported.");
  }
  if (!Array.isArray(repair.resources)) invalidHostMarketplaceResponse("repair.resources must be an array.");
  const rollbackFailures = repair.rollbackFailures === undefined
    ? undefined
    : Array.isArray(repair.rollbackFailures)
      ? repair.rollbackFailures.map((entry, index) => {
          const failure = hostMarketplaceRecord(entry, `repair.rollbackFailures[${index}]`);
          return {
            stage: hostMarketplaceString(failure.stage, `repair.rollbackFailures[${index}].stage`),
            message: hostMarketplaceString(failure.message, `repair.rollbackFailures[${index}].message`),
          };
        })
      : invalidHostMarketplaceResponse("repair.rollbackFailures must be an array.");
  return {
    operation,
    cause: hostMarketplaceString(repair.cause, "repair.cause"),
    resources: repair.resources.map((entry, index) => hostMarketplaceString(entry, `repair.resources[${index}]`)),
    ...(rollbackFailures ? { rollbackFailures } : {}),
    recordedAt: hostMarketplaceNumber(repair.recordedAt, "repair.recordedAt"),
  };
}

function parseHostMarketplaceInstallation(value: unknown, index?: number): JuggleWorkHostMarketplaceInstallation {
  const label = index === undefined ? "installation" : `installations[${index}]`;
  const installation = hostMarketplaceRecord(value, label);
  if (installation.status !== "installed" && installation.status !== "repair_required") {
    invalidHostMarketplaceResponse(`${label}.status is unsupported.`);
  }
  if (!Array.isArray(installation.resources)) invalidHostMarketplaceResponse(`${label}.resources must be an array.`);
  const resources: JuggleWorkHostMarketplaceOwnedResource[] = installation.resources.map((entry, resourceIndex) => {
    const resource = hostMarketplaceRecord(entry, `${label}.resources[${resourceIndex}]`);
    if (resource.kind !== "file" && resource.kind !== "mcp") {
      invalidHostMarketplaceResponse(`${label}.resources[${resourceIndex}].kind is unsupported.`);
    }
    return {
      kind: resource.kind as JuggleWorkHostMarketplaceOwnedResource["kind"],
      componentId: hostMarketplaceString(resource.componentId, `${label}.resources[${resourceIndex}].componentId`),
      target: hostMarketplaceString(resource.target, `${label}.resources[${resourceIndex}].target`),
      digest: hostMarketplaceString(resource.digest, `${label}.resources[${resourceIndex}].digest`),
    };
  });
  return {
    pluginId: hostMarketplaceString(installation.pluginId, `${label}.pluginId`),
    marketplaceId: hostMarketplaceString(installation.marketplaceId, `${label}.marketplaceId`),
    name: hostMarketplaceString(installation.name, `${label}.name`),
    description: installation.description === null
      ? null
      : hostMarketplaceString(installation.description, `${label}.description`),
    packageRevision: hostMarketplaceString(installation.packageRevision, `${label}.packageRevision`),
    packageDigest: hostMarketplaceString(installation.packageDigest, `${label}.packageDigest`),
    status: installation.status,
    resources,
    installedAt: hostMarketplaceNumber(installation.installedAt, `${label}.installedAt`),
    updatedAt: hostMarketplaceNumber(installation.updatedAt, `${label}.updatedAt`),
    ...(installation.repair === undefined ? {} : { repair: parseHostMarketplaceRepair(installation.repair) }),
  };
}

export function parseJuggleWorkHostMarketplaceEnvironment(value: unknown): JuggleWorkHostMarketplaceEnvironment {
  const environment = hostMarketplaceRecord(value, "environment");
  const capability = hostMarketplaceRecord(environment.capability, "environment.capability");
  return {
    schemaVersion: hostMarketplaceNumber(environment.schemaVersion, "environment.schemaVersion"),
    environmentId: hostMarketplaceString(environment.environmentId, "environment.environmentId"),
    managed: hostMarketplaceBoolean(environment.managed, "environment.managed"),
    readOnly: hostMarketplaceBoolean(environment.readOnly, "environment.readOnly"),
    capability: {
      read: hostMarketplaceBoolean(capability.read, "environment.capability.read"),
      write: hostMarketplaceBoolean(capability.write, "environment.capability.write"),
    },
  };
}

export function parseJuggleWorkHostMarketplaceRegistryList(value: unknown): JuggleWorkHostMarketplaceRegistryList {
  const registry = hostMarketplaceRecord(value, "registry");
  if (!Array.isArray(registry.installations)) invalidHostMarketplaceResponse("registry.installations must be an array.");
  return {
    schemaVersion: hostMarketplaceNumber(registry.schemaVersion, "registry.schemaVersion"),
    registryRevision: hostMarketplaceNumber(registry.registryRevision, "registry.registryRevision"),
    scope: parseHostMarketplaceScope(registry.scope),
    active: hostMarketplaceBoolean(registry.active, "registry.active"),
    installations: registry.installations.map((entry, index) => parseHostMarketplaceInstallation(entry, index)),
  };
}

export function parseJuggleWorkHostMarketplaceMutationResult(value: unknown): JuggleWorkHostMarketplaceMutationResult {
  const result = hostMarketplaceRecord(value, "mutation result");
  const operation = result.operation;
  if (operation !== "activate" && operation !== "deactivate" && operation !== "install" && operation !== "update" && operation !== "remove" && operation !== "cloud_only") {
    invalidHostMarketplaceResponse("mutation result.operation is unsupported.");
  }
  const overlay = hostMarketplaceRecord(result.mcpOverlay, "mutation result.mcpOverlay");
  for (const [name, config] of Object.entries(overlay)) hostMarketplaceRecord(config, `mutation result.mcpOverlay.${name}`);
  return {
    operation,
    changed: hostMarketplaceBoolean(result.changed, "mutation result.changed"),
    registryRevision: hostMarketplaceNumber(result.registryRevision, "mutation result.registryRevision"),
    activeScope: result.activeScope === null ? null : parseHostMarketplaceScope(result.activeScope, "activeScope"),
    installation: result.installation === null ? null : parseHostMarketplaceInstallation(result.installation),
    mcpOverlay: overlay as Record<string, Record<string, unknown>>,
  };
}

function parseHostMarketplaceMigrationResource(value: unknown, label: string): JuggleWorkHostMarketplaceMigrationResource {
  const resource = hostMarketplaceRecord(value, label);
  if (resource.kind !== "file" && resource.kind !== "mcp") {
    invalidHostMarketplaceResponse(`${label}.kind is unsupported.`);
  }
  return {
    kind: resource.kind as JuggleWorkHostMarketplaceMigrationResource["kind"],
    target: hostMarketplaceString(resource.target, `${label}.target`),
    digest: hostMarketplaceString(resource.digest, `${label}.digest`),
  };
}

function parseHostMarketplaceMigrationBlocker(
  value: unknown,
  label: string,
  workspaceId?: string,
): JuggleWorkHostMarketplaceMigrationBlocker {
  const blocker = hostMarketplaceRecord(value, label);
  return {
    workspaceId: workspaceId ?? hostMarketplaceString(blocker.workspaceId, `${label}.workspaceId`),
    code: hostMarketplaceString(blocker.code, `${label}.code`),
    resource: hostMarketplaceString(blocker.resource, `${label}.resource`),
    message: hostMarketplaceString(blocker.message, `${label}.message`),
  };
}

export function parseJuggleWorkHostMarketplaceMigrationPlan(value: unknown): JuggleWorkHostMarketplaceMigrationPlan {
  const plan = hostMarketplaceRecord(value, "migration plan");
  if (!Array.isArray(plan.workspaces)) invalidHostMarketplaceResponse("migration plan.workspaces must be an array.");
  if (!Array.isArray(plan.blockers)) invalidHostMarketplaceResponse("migration plan.blockers must be an array.");
  const workspaces = plan.workspaces.map((entry, index) => {
    const label = `migration plan.workspaces[${index}]`;
    const workspace = hostMarketplaceRecord(entry, label);
    const workspaceId = hostMarketplaceString(workspace.workspaceId, `${label}.workspaceId`);
    if (!Array.isArray(workspace.resources)) invalidHostMarketplaceResponse(`${label}.resources must be an array.`);
    if (!Array.isArray(workspace.blockers)) invalidHostMarketplaceResponse(`${label}.blockers must be an array.`);
    return {
      workspaceId,
      label: hostMarketplaceString(workspace.label, `${label}.label`),
      path: hostMarketplaceString(workspace.path, `${label}.path`),
      recordDigest: hostMarketplaceString(workspace.recordDigest, `${label}.recordDigest`),
      resources: workspace.resources.map((resource, resourceIndex) =>
        parseHostMarketplaceMigrationResource(resource, `${label}.resources[${resourceIndex}]`)),
      blockers: workspace.blockers.map((blocker, blockerIndex) => {
        const { workspaceId: _workspaceId, ...parsed } = parseHostMarketplaceMigrationBlocker(
          blocker,
          `${label}.blockers[${blockerIndex}]`,
          workspaceId,
        );
        return parsed;
      }),
      migratable: hostMarketplaceBoolean(workspace.migratable, `${label}.migratable`),
    };
  });
  return {
    pluginId: hostMarketplaceString(plan.pluginId, "migration plan.pluginId"),
    packageDigest: hostMarketplaceString(plan.packageDigest, "migration plan.packageDigest"),
    registryRevision: hostMarketplaceNumber(plan.registryRevision, "migration plan.registryRevision"),
    workspaces,
    blockers: plan.blockers.map((blocker, index) =>
      parseHostMarketplaceMigrationBlocker(blocker, `migration plan.blockers[${index}]`)),
    migratable: hostMarketplaceBoolean(plan.migratable, "migration plan.migratable"),
    fingerprint: hostMarketplaceString(plan.fingerprint, "migration plan.fingerprint"),
    migrationToken: hostMarketplaceString(plan.migrationToken, "migration plan.migrationToken"),
  };
}

export function parseJuggleWorkHostMarketplaceMigrationResult(value: unknown): JuggleWorkHostMarketplaceMigrationResult {
  const result = hostMarketplaceRecord(value, "migration result");
  if (result.operation !== "migrate_workspace_copies") {
    invalidHostMarketplaceResponse("migration result.operation is unsupported.");
  }
  if (!Array.isArray(result.migratedWorkspaces)) {
    invalidHostMarketplaceResponse("migration result.migratedWorkspaces must be an array.");
  }
  if (result.changed !== true) invalidHostMarketplaceResponse("migration result.changed must be true.");
  return {
    operation: "migrate_workspace_copies",
    changed: true,
    migratedWorkspaces: result.migratedWorkspaces.map((workspaceId, index) =>
      hostMarketplaceString(workspaceId, `migration result.migratedWorkspaces[${index}]`)),
    host: parseJuggleWorkHostMarketplaceMutationResult(result.host),
  };
}

function hostMarketplaceDeliveryMetadata(value: unknown): JuggleWorkHostMarketplaceDelivery | null {
  if (!isJsonRecord(value)) return null;
  return value.delivery === "cloud" || value.delivery === "desktop" ? value.delivery : null;
}

function hostMarketplaceMcpDelivery(
  resolved: DenOrgPluginResolved,
  configObjectId: string,
  payload: Record<string, unknown>,
): JuggleWorkHostMarketplaceDelivery {
  const declared = resolved.plugin.cloudReadiness?.components?.filter((component) => component.configObjectId === configObjectId) ?? [];
  const connected = resolved.plugin.cloudReadiness?.connections.some((connection) =>
    connection.configObjectId === configObjectId && Boolean(connection.id || connection.url.trim()),
  ) === true;
  if (connected || declared.some((component) => component.delivery === "cloud" && Boolean(component.connectionId || component.url?.trim()))) {
    return "cloud";
  }
  const servers = isJsonRecord(payload.mcp) ? payload.mcp : isJsonRecord(payload.mcpServers) ? payload.mcpServers : null;
  const configs = servers ? Object.values(servers) : [payload];
  if (configs.some((config) => isJsonRecord(config) && typeof config.url === "string" && config.url.trim())) return "cloud";
  if (configs.some((config) => isJsonRecord(config) && (
    (Array.isArray(config.command) && config.command.length > 0)
    || (typeof config.command === "string" && config.command.trim())
  ))) return "desktop";
  if (declared.some((component) => component.delivery === "desktop")) return "desktop";
  if (declared.length > 0) return "cloud";
  return "cloud";
}

function hostMarketplaceObjectDelivery(
  resolved: DenOrgPluginResolved,
  membership: DenOrgPluginResolved["memberships"][number],
): JuggleWorkHostMarketplaceDelivery {
  const object = membership.configObject!;
  const declared = hostMarketplaceDeliveryMetadata(membership)
    ?? hostMarketplaceDeliveryMetadata(object)
    ?? hostMarketplaceDeliveryMetadata(object.latestVersion)
    ?? hostMarketplaceDeliveryMetadata(object.latestVersion?.normalizedPayloadJson);
  if (declared) return declared;
  if (resolved.plugin.cloudReadiness?.hasInstructional === true
    && resolved.plugin.cloudReadiness.state !== "not_synced") return "cloud";
  const sourceFormat = resolved.extension?.sourceFormat ?? resolved.plugin.extension?.sourceFormat;
  if (sourceFormat === "claude-plugin" || sourceFormat === "opencode-plugin" || sourceFormat === "mcp-directory") {
    return "desktop";
  }
  return resolved.plugin.cloudReadiness?.state === "not_synced" ? "desktop" : "cloud";
}

/** Convert a resolved Den plugin to the exact package accepted by the host routes. */
export function hostMarketplacePackageFromDenResolved(
  marketplaceId: string,
  resolved: DenOrgPluginResolved,
  options: { confirmedExecutableRevision?: string } = {},
): JuggleWorkHostMarketplacePackage {
  const components = resolved.memberships.flatMap<JuggleWorkHostMarketplaceComponent>((membership) => {
    const object = membership.configObject;
    const version = object?.latestVersion;
    if (!object || object.status !== "active" || !version) return [];
    if (object.objectType === "mcp") {
      const payload = version.normalizedPayloadJson;
      if (!payload) throw new Error(`MCP component "${object.title}" has no normalized payload.`);
      return [{
        id: object.id,
        type: "mcp",
        title: object.title,
        versionId: version.id,
        payload,
        delivery: hostMarketplaceMcpDelivery(resolved, object.id, payload),
      }];
    }
    if (object.objectType === "custom") {
      return [{
        id: object.id,
        type: "custom",
        title: object.title,
        versionId: version.id,
        delivery: hostMarketplaceObjectDelivery(resolved, membership),
        ...(version.normalizedPayloadJson === null ? {} : { payload: version.normalizedPayloadJson }),
      }];
    }
    if (version.rawSourceText === null) throw new Error(`Component "${object.title}" has no source text.`);
    return [{
      id: object.id,
      type: object.objectType,
      title: object.title,
      versionId: version.id,
      source: version.rawSourceText,
      delivery: hostMarketplaceObjectDelivery(resolved, membership),
    }];
  });
  if (components.length === 0) throw new Error(`Marketplace plugin "${resolved.plugin.name}" has no active versioned components.`);
  const revision = resolved.plugin.updatedAt?.trim()
    || components.map((component) => `${component.id}:${component.versionId}`).sort().join("|");
  return {
    pluginId: resolved.plugin.id,
    marketplaceId,
    name: resolved.plugin.name,
    description: resolved.plugin.description,
    revision,
    ...(options.confirmedExecutableRevision ? { confirmedExecutableRevision: options.confirmedExecutableRevision } : {}),
    components,
  };
}

export function hostMarketplacePackageRequiresInstallation(
  marketplaceId: string,
  resolved: DenOrgPluginResolved,
): boolean {
  try {
    const packageInput = hostMarketplacePackageFromDenResolved(marketplaceId, resolved);
    return packageInput.components.some((component) => {
      if (component.type === "mcp") return component.delivery === "desktop";
      if (component.type === "custom") return false;
      return component.delivery === "desktop";
    });
  } catch {
    return false;
  }
}

export function hostMarketplacePackageRequiresExecutableConfirmation(
  marketplaceId: string,
  resolved: DenOrgPluginResolved,
): boolean {
  try {
    return hostMarketplacePackageFromDenResolved(marketplaceId, resolved).components.some(
      (component) => component.delivery !== "cloud" && (
        component.type === "hook"
        || component.type === "tool"
        || component.type === "mcp"
      ),
    );
  } catch {
    return false;
  }
}

function readCloudPluginOperationStatus(value: unknown): JuggleWorkCloudPluginInstallResult["status"] {
  return value === "installed" || value === "partial" || value === "failed" || value === "repair_required"
    ? value
    : undefined;
}

function readCloudPluginStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((entry) => typeof entry === "string" && entry.trim() ? [entry.trim()] : []);
}

function readCloudPluginConflicts(value: unknown): JuggleWorkCloudPluginMutationErrorDetails["conflicts"] {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((entry) => {
    if (!isJsonRecord(entry)) return [];
    if (entry.code !== "file_ownership_conflict" && entry.code !== "mcp_ownership_conflict") return [];
    const configObjectId = typeof entry.configObjectId === "string" ? entry.configObjectId.trim() : "";
    const resource = typeof entry.resource === "string" ? entry.resource.trim() : "";
    const message = typeof entry.message === "string" ? entry.message.trim() : "";
    return configObjectId && resource && message
      ? [{ code: entry.code, configObjectId, resource, message }]
      : [];
  });
}

function readCloudPluginMutations(value: unknown): JuggleWorkCloudPluginMutations | undefined {
  if (!isJsonRecord(value)) return undefined;
  const filesWritten = readCloudPluginStringArray(value.filesWritten);
  const filesRemoved = readCloudPluginStringArray(value.filesRemoved);
  const mcpUpserted = readCloudPluginStringArray(value.mcpUpserted);
  const mcpRemoved = readCloudPluginStringArray(value.mcpRemoved);
  if (!filesWritten || !filesRemoved || !mcpUpserted || !mcpRemoved
    || typeof value.installationRecordChanged !== "boolean" || typeof value.engineSynchronized !== "boolean") return undefined;
  return {
    filesWritten,
    filesRemoved,
    mcpUpserted,
    mcpRemoved,
    installationRecordChanged: value.installationRecordChanged,
    engineSynchronized: value.engineSynchronized,
  };
}

/**
 * 解析插件安装或移除失败响应中的结构化结果。
 * @param error 服务端请求错误
 */
export function readJuggleWorkCloudPluginMutationError(
  error: unknown,
): JuggleWorkCloudPluginMutationErrorDetails | null {
  if (!(error instanceof JuggleWorkServerError) || !isJsonRecord(error.details)) return null;
  const details = error.details;
  const currentItem = readCloudImportedPlugin(details.current);
  const item = readCloudImportedPlugin(details.item) ?? currentItem;
  const repair = readCloudImportedPluginRepair(details.repair);
  const rollbackFailures = Array.isArray(details.rollbackFailures)
    ? details.rollbackFailures.flatMap((entry) => {
        if (!isJsonRecord(entry)) return [];
        const stage = typeof entry.stage === "string" ? entry.stage.trim() : "";
        const message = typeof entry.message === "string" ? entry.message.trim() : "";
        return stage && message ? [{ stage, message }] : [];
      })
    : undefined;
  const resolvedRevision = typeof details.resolvedRevision === "string"
    ? details.resolvedRevision.trim() || undefined
    : undefined;
  const resolvedItem = item ? {
    ...item,
    ...(repair ? { repair } : {}),
    ...(resolvedRevision !== undefined ? { resolvedRevision } : {}),
  } : undefined;
  return {
    status: readCloudPluginOperationStatus(details.status),
    item: resolvedItem,
    warnings: readCloudPluginStringArray(details.warnings),
    outcomes: Array.isArray(details.outcomes) ? readCloudImportedPluginFiles(details.outcomes) : undefined,
    conflicts: readCloudPluginConflicts(details.conflicts),
    refreshHints: readCloudPluginStringArray(details.refreshHints),
    changed: typeof details.changed === "boolean" ? details.changed : undefined,
    current: details.current === null ? null : currentItem ?? undefined,
    operation: details.operation === "install" || details.operation === "sync" || details.operation === "remove"
      ? details.operation
      : undefined,
    mutations: readCloudPluginMutations(details.mutations),
    repair,
    resolvedRevision,
    cause: typeof details.cause === "string" ? details.cause.trim() || undefined : undefined,
    rollbackFailures,
  };
}

function buildHeaders(
  token?: string,
  hostToken?: string,
  extra?: Record<string, string>,
) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (hostToken) {
    headers["X-JuggleWork-Host-Token"] = hostToken;
  }
  if (extra) {
    Object.assign(headers, extra);
  }
  return headers;
}

function buildAuthHeaders(token?: string, hostToken?: string, extra?: Record<string, string>) {
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (hostToken) {
    headers["X-JuggleWork-Host-Token"] = hostToken;
  }
  if (extra) {
    Object.assign(headers, extra);
  }
  return headers;
}

// Use Tauri's fetch when running in the desktop app to avoid CORS issues.
// Stream URLs (SSE) bypass the plugin because its `fetch_read_body` IPC call
// blocks until the body closes — that freezes the webview for infinite bodies.
const JUGGLEWORK_STREAM_URL_RE = /\/events(\b|\?)|\/event-stream\b|\/stream\b/;

function isStreamUrl(url: string): boolean {
  return JUGGLEWORK_STREAM_URL_RE.test(url);
}

const resolveFetch = (url?: string) => {
  if (!isDesktopRuntime()) return globalThis.fetch;
  if (url && isStreamUrl(url)) {
    return typeof window !== "undefined" ? window.fetch.bind(window) : globalThis.fetch;
  }
  return desktopFetch;
};

const resolveNativeFetch = () =>
  typeof window !== "undefined" && typeof window.fetch === "function" ? window.fetch.bind(window) : globalThis.fetch;

const DEFAULT_JUGGLEWORK_SERVER_TIMEOUT_MS = 10_000;
const ENGINE_RELOAD_TIMEOUT_MS = 60_000;

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return fetchImpl(url, init);
  }

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeoutSignal = controller?.signal;
  const signal = timeoutSignal && init.signal && typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function"
    ? AbortSignal.any([timeoutSignal, init.signal])
    : init.signal ?? timeoutSignal;
  const initWithSignal = signal ? { ...init, signal } : init;

  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      try {
        controller?.abort();
      } catch {
        // ignore
      }
      reject(new Error("Request timed out."));
    }, timeoutMs);
  });

  try {
    const fetchPromise = fetchImpl === desktopFetch
      ? desktopFetchViaMain(url, initWithSignal, timeoutMs)
      : fetchImpl(url, initWithSignal);
    return await Promise.race([fetchPromise, timeoutPromise]);
  } catch (error) {
    const name = (error && typeof error === "object" && "name" in error ? (error as any).name : "") as string;
    if (name === "AbortError" && !init.signal?.aborted) {
      throw new Error("Request timed out.");
    }
    throw error;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

async function requestJson<T>(
  baseUrl: string,
  path: string,
  options: { method?: string; token?: string; hostToken?: string; body?: unknown; timeoutMs?: number; signal?: AbortSignal; cancellable?: boolean; localSessionRead?: boolean } = {},
): Promise<T> {
  const url = `${baseUrl}${path}`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_JUGGLEWORK_SERVER_TIMEOUT_MS;
  // __fetch IPC only rejects the renderer's wait on abort; it cannot cancel
  // main-process I/O. Cancellable side requests use the native transport through
  // this same authenticated client, just as event streams do.
  const fetchImpl = options.cancellable || options.localSessionRead
    ? resolveNativeFetch()
    : resolveFetch(url);
  const headers = buildHeaders(options.token, options.hostToken);
  let response: Response;
  let localReadSignal: AbortSignal | undefined;
  if (options.localSessionRead) {
    // Keep the deadline active through body consumption, and never send this
    // request (including the host header) to a redirect target.
    const deadline = AbortSignal.timeout(timeoutMs);
    localReadSignal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    response = await fetchImpl(url, {
      method: "GET", headers, signal: localReadSignal,
      redirect: "error", cache: "no-store", credentials: "omit",
    });
  } else {
    response = await fetchWithTimeout(fetchImpl, url, {
      method: options.method ?? "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    }, timeoutMs);
  }
  return readJsonResponse<T>(response, localReadSignal);
}

async function readJsonResponse<T>(response: Response, localReadSignal?: AbortSignal): Promise<T> {
  const text = await response.text();
  localReadSignal?.throwIfAborted();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; }
  catch (error) { if (response.ok) throw error; }

  if (!response.ok) {
    const code = typeof json?.code === "string" ? json.code : "request_failed";
    const message = typeof json?.message === "string" ? json.message : response.statusText;
    throw new JuggleWorkServerError(response.status, code, message, json?.details);
  }

  return json as T;
}

async function requestAgentContextDiagnosticsJson(
  baseUrl: string,
  path: string,
  options: {
    token?: string;
    hostToken?: string;
    body: AgentContextDiagnosticsRequest;
    timeoutMs: number;
  },
): Promise<unknown> {
  const url = `${baseUrl}${path}`;
  const result = await requestAgentContextDiagnosticsPayload({
    url,
    init: {
      method: "POST",
      headers: buildHeaders(options.token, options.hostToken),
      body: JSON.stringify(options.body),
    },
    timeoutMs: options.timeoutMs,
    fetchImpl: (input, init, deadlineAtMs) => isDesktopRuntime()
      ? desktopFetchAgentContextDiagnostics(input, init, deadlineAtMs)
      : globalThis.fetch(input, init),
  });

  if (!result.response.ok) {
    const payload = result.payload;
    const code = payload && typeof payload === "object" && "code" in payload && typeof payload.code === "string"
      ? payload.code
      : "request_failed";
    const message = payload && typeof payload === "object" && "message" in payload && typeof payload.message === "string"
      ? payload.message
      : result.response.statusText;
    const details = payload && typeof payload === "object" && "details" in payload
      ? payload.details
      : undefined;
    throw new JuggleWorkServerError(result.response.status, code, message, details);
  }

  return result.payload;
}

async function requestMultipartRaw(
  baseUrl: string,
  path: string,
  options: { method?: string; token?: string; hostToken?: string; body?: FormData | Blob; timeoutMs?: number } = {},
): Promise<{ ok: boolean; status: number; text: string }>{
  const url = `${baseUrl}${path}`;
  const fetchImpl = resolveFetch(url);
  const response = await fetchWithTimeout(
    fetchImpl,
    url,
    {
      method: options.method ?? "POST",
      headers: buildAuthHeaders(options.token, options.hostToken),
      body: options.body,
    },
    options.timeoutMs ?? DEFAULT_JUGGLEWORK_SERVER_TIMEOUT_MS,
  );
  const text = await response.text();
  return { ok: response.ok, status: response.status, text };
}

async function requestBinary(
  baseUrl: string,
  path: string,
  options: { method?: string; token?: string; hostToken?: string; timeoutMs?: number } = {},
): Promise<{ data: ArrayBuffer; contentType: string | null; filename: string | null }>{
  const url = `${baseUrl}${path}`;
  const fetchImpl = resolveFetch(url);
  const response = await fetchWithTimeout(
    fetchImpl,
    url,
    {
      method: options.method ?? "GET",
      headers: buildAuthHeaders(options.token, options.hostToken),
    },
    options.timeoutMs ?? DEFAULT_JUGGLEWORK_SERVER_TIMEOUT_MS,
  );

  if (!response.ok) {
    const text = await response.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    const code = typeof json?.code === "string" ? json.code : "request_failed";
    const message = typeof json?.message === "string" ? json.message : response.statusText;
    throw new JuggleWorkServerError(response.status, code, message, json?.details);
  }

  const contentType = response.headers.get("content-type");
  const disposition = response.headers.get("content-disposition") ?? "";
  // TIPS: 服务端常先给出 ASCII 回退名，再给出 UTF-8 文件名；必须优先读取后者以保留中文。
  const extendedName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const fallbackName = disposition.match(/filename="?([^";]+)"?/i)?.[1] ?? null;
  let filename = fallbackName;
  if (extendedName) {
    try { filename = decodeURIComponent(extendedName); }
    catch { /* 无效扩展名保留服务器回退名，不阻断文件下载。 */ }
  }
  const data = await response.arrayBuffer();
  return { data, contentType, filename };
}

/**
 * §4.10 的 (automationId, entityRef) → 会话归属记录，跟 apps/server 的
 * `EntitySessionMapping`（automation/repository.ts）一一对应——渲染进程和本地服务是
 * 两个不同进程，这里镜像 JSON 形状，不跨进程边界导入内部类型。
 */
export type AutomationEntitySessionMapping = {
  automationId: string;
  entityRef: string;
  workspaceId: string;
  sessionId: string;
  status: "active" | "closed" | "invalid";
  invalidReason?: string;
  createdAt: number;
  lastUsedAt: number;
};

export type NativeActionProposalView = {
  id: string;
  turnId: string;
  action: "calendar.create" | "meeting.create" | "im.send";
  preview: Record<string, unknown>;
  createdAt: string;
  expiresAt: string;
  state: "pending" | "running" | "succeeded" | "partial" | "failed" | "unknown" | "cancelled" | "expired";
  steps: Array<{ name: string; status: "succeeded" | "failed" | "unknown" | "skipped"; error?: string; result?: Record<string, unknown> }>;
};

export type { MotionReferenceJob } from "@jugglework/types/motion-reference";

const motionReferencePath = (id: string) => `/motion-reference/${encodeURIComponent(id)}`;

export function createJuggleWorkServerClient(options: { baseUrl: string; token?: string; hostToken?: string }) {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const token = options.token;
  const hostToken = options.hostToken;
  let promptSuggestionsUnsupported = false;

  const timeouts = {
    health: 3_000,
    capabilities: 6_000,
    listWorkspaces: 8_000,
    activateWorkspace: 10_000,
    automationCreate: 30_000,
    deleteWorkspace: 10_000,
    deleteSession: 12_000,
    sessionRead: 12_000,
    status: 6_000,
    diagnostics: AGENT_CONTEXT_DIAGNOSTICS_REQUEST_TIMEOUT_MS,
    config: 10_000,
    cloudMcpHealth: 12_000,
    cloudMcpProbeHealth: 30_000,
    cloudMcpReconcile: 60_000,
    reviews: 30_000,
    workspaceExport: 30_000,
    workspaceImport: 30_000,
    binary: 60_000,
  };

  return {
    baseUrl,
    token,
    reviseDesign: (workspace:string, body:Parameters<RevisionAPI>[1], signal:AbortSignal) =>
      requestJson<Awaited<ReturnType<RevisionAPI>>>(baseUrl, `/workspace/${encodeURIComponent(workspace)}/designs/revise`, {token, hostToken, method:'POST', body, signal, timeoutMs:110000}),
    planDesign: (workspace: string, body: import('../../react-app/domains/design/layout').PlanRequest, signal: AbortSignal) =>
      requestJson<{plan: import('../../react-app/domains/design/layout').Plan}>(baseUrl, `/workspace/${encodeURIComponent(workspace)}/designs/plan`, {token, hostToken, method:'POST', body, signal, timeoutMs:110000}),
    listDesigns: (workspace: string, session: string, signal?: AbortSignal) =>
      requestJson<{items: DesignSummary[]}>(baseUrl, `/workspace/${encodeURIComponent(workspace)}/designs?sessionId=${encodeURIComponent(session)}`, {token, hostToken, signal}),
    readDesign: (workspace: string, session: string, id: string) =>
      requestJson<{summary: DesignSummary; project: DesignDocument}>(baseUrl, `/workspace/${encodeURIComponent(workspace)}/designs/${encodeURIComponent(id)}?sessionId=${encodeURIComponent(session)}`, {token, hostToken}),
    saveDesign: (workspace: string, id: string, body: {sessionId:string; expectedRevision:number; project:DesignDocument; thumbnail:string}) =>
      requestJson<{summary: DesignSummary}>(baseUrl, `/workspace/${encodeURIComponent(workspace)}/designs/${encodeURIComponent(id)}`, {token, hostToken, method:'POST', body, timeoutMs:60000}),
    health: () =>
      requestJson<{ ok: boolean; version: string; uptimeMs: number }>(baseUrl, "/health", { token, hostToken, timeoutMs: timeouts.health }),
    status: () => requestJson<JuggleWorkServerDiagnostics>(baseUrl, "/status", { token, hostToken, timeoutMs: timeouts.status }),
    capabilities: () => requestJson<JuggleWorkServerCapabilities>(baseUrl, "/capabilities", { token, hostToken, timeoutMs: timeouts.capabilities }),
    supportsPromptSuggestions: () => !promptSuggestionsUnsupported,
    getPromptSuggestion: async (workspaceId: string, sessionId: string, input: JuggleWorkPromptSuggestionInput, requestOptions: { signal: AbortSignal }): Promise<JuggleWorkPromptSuggestion> => {
      if (promptSuggestionsUnsupported) return { turnKey: input.turnKey, suggestion: null, reason: "model_unavailable" };
      const controller = new AbortController();
      const abort = () => controller.abort();
      if (requestOptions.signal.aborted) abort();
      requestOptions.signal.addEventListener("abort", abort, { once: true });
      // Keep the deadline alive through response.text(), not just headers.
      const deadline = setTimeout(abort, 8_000);
      try {
        const result = await requestJson<JuggleWorkPromptSuggestion>(baseUrl,
          `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/prompt-suggestions`, {
            token, hostToken, method: "POST", cancellable: true, signal: controller.signal, timeoutMs: 0,
            body: { turnKey: input.turnKey, model: { providerID: input.model.providerID, modelID: input.model.modelID } },
          });
        controller.signal.throwIfAborted();
        if (result?.turnKey !== input.turnKey || (result.suggestion !== null &&
          (typeof result.suggestion !== "string" || !result.suggestion.trim() || result.suggestion.length > 240 || /[\r\n]/.test(result.suggestion)))) {
          throw new Error("Invalid prompt suggestion response.");
        }
        return result;
      } catch (error) {
        if (error instanceof JuggleWorkServerError && (error.status === 404 || error.status === 501)) {
          promptSuggestionsUnsupported = true;
        }
        throw error;
      } finally {
        clearTimeout(deadline);
        requestOptions.signal.removeEventListener("abort", abort);
      }
    },
    getHostMarketplaceEnvironment: async () => parseJuggleWorkHostMarketplaceEnvironment(
      await requestJson<unknown>(baseUrl, "/host/marketplace-plugins/environment", {
        token,
        hostToken,
        timeoutMs: timeouts.capabilities,
      }),
    ),
    setHostMarketplaceScope: async (input: JuggleWorkHostMarketplaceMutationInput & { active: boolean }) =>
      parseJuggleWorkHostMarketplaceMutationResult(await requestJson<unknown>(baseUrl, "/host/marketplace-plugins/scope", {
        token,
        hostToken,
        method: "PUT",
        body: input,
        timeoutMs: timeouts.config,
      })),
    /** 通过宿主令牌访问本机工作流，主体标识随每次请求校验。 */
    workflow: <T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal) =>
      requestJson<T>(baseUrl, path, { token, hostToken, method, body, signal, timeoutMs: 150000 }),
    /** 仅使用本机宿主凭证读取当前主体的工作流交付文件。 */
    workflowFile: (scope: string, run: string, key: string) =>
      requestBinary(baseUrl, `/workflow-runs/${encodeURIComponent(run)}/files/${encodeURIComponent(key)}?scope=${encodeURIComponent(scope)}`,
        { token, hostToken, timeoutMs: 150000 }),
    listHostMarketplacePlugins: async (scope: JuggleWorkHostMarketplaceIdentityScope) => {
      const query = new URLSearchParams(scope);
      return parseJuggleWorkHostMarketplaceRegistryList(await requestJson<unknown>(
        baseUrl,
        `/host/marketplace-plugins?${query.toString()}`,
        { token, hostToken, timeoutMs: timeouts.config },
      ));
    },
    putHostMarketplacePlugin: async (
      input: JuggleWorkHostMarketplaceMutationInput & { package: JuggleWorkHostMarketplacePackage },
    ) => parseJuggleWorkHostMarketplaceMutationResult(await requestJson<unknown>(
      baseUrl,
      `/host/marketplace-plugins/${encodeURIComponent(input.package.pluginId)}`,
      { token, hostToken, method: "PUT", body: input, timeoutMs: timeouts.config },
    )),
    planHostMarketplacePluginMigration: async (input: {
      scope: JuggleWorkHostMarketplaceIdentityScope;
      package: JuggleWorkHostMarketplacePackage;
    }) => parseJuggleWorkHostMarketplaceMigrationPlan(await requestJson<unknown>(
      baseUrl,
      `/host/marketplace-plugins/${encodeURIComponent(input.package.pluginId)}/migration-plan`,
      { token, hostToken, method: "POST", body: input, timeoutMs: timeouts.config },
    )),
    migrateHostMarketplacePluginWorkspaceCopies: async (
      input: JuggleWorkHostMarketplaceMigrationCommitInput,
    ) => parseJuggleWorkHostMarketplaceMigrationResult(await requestJson<unknown>(
      baseUrl,
      `/host/marketplace-plugins/${encodeURIComponent(input.package.pluginId)}/migrate-workspace-copies`,
      { token, hostToken, method: "POST", body: input, timeoutMs: ENGINE_RELOAD_TIMEOUT_MS },
    )),
    deleteHostMarketplacePlugin: async (
      pluginId: string,
      input: JuggleWorkHostMarketplaceMutationInput,
    ) => parseJuggleWorkHostMarketplaceMutationResult(await requestJson<unknown>(
      baseUrl,
      `/host/marketplace-plugins/${encodeURIComponent(pluginId)}`,
      { token, hostToken, method: "DELETE", body: input, timeoutMs: timeouts.config },
    )),
    googleWorkspaceStatus: () => requestJson<GoogleWorkspaceAuthStatus>(baseUrl, "/experimental/google-workspace/status", { token, hostToken, timeoutMs: timeouts.status }),
    setConnectState: (connectEnabled: boolean) => requestJson<JuggleWorkConnectState>(baseUrl, "/experimental/connect/state", { token, hostToken, method: "PUT", body: { connectEnabled }, timeoutMs: timeouts.config }),

    managedProviderRevision: () => requestJson<{ revision: string }>(baseUrl, "/managed-provider-authority", { hostToken, timeoutMs: timeouts.config }),
    fenceManagedProviderAuthority: (revision?: string) => requestJson<{ revision: string | null }>(baseUrl, `/managed-provider-authority${revision ? `?revision=${encodeURIComponent(revision)}` : ""}`, { hostToken, method: "DELETE", timeoutMs: timeouts.config }),
    confirmManagedProviderAuthority: (input: { revision: string; deployment: string; userId: string; organizationId: string; session: string }) =>
      requestJson<{ id: string }>(baseUrl, "/managed-provider-authority", { hostToken, method: "PUT", body: input, timeoutMs: timeouts.config }),
    setManagedProviderReadiness: (workspaceId: string, authorityId: string, ready: boolean, providerIds?: string[]) =>
      requestJson<{ ok: boolean }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/managed-provider-readiness`, { hostToken, method: "PUT", body: { authorityId, ready, providerIds }, timeoutMs: timeouts.config }),
    managedProviderInventory: (workspaceId: string) =>
      requestJson<import("@opencode-ai/sdk/v2/client").ProviderListResponse>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/managed-provider-inventory`, { hostToken, timeoutMs: timeouts.config }),
    // TIPS: 这是 GitHub 事件触发自动化 resolveAuth 的真实生产落点——apps/server 自己
    // 从来没有登录态，渲染进程本来就持有真实的云端 session，登录/刷新后把它转发进
    // apps/server 的内存，别的什么都不用做。cloudBaseUrl 是云端 API 根地址（不是这个
    // client 自己的 baseUrl——那个指向本地 apps/server），cloudToken 是云端 session
    // bearer。设备身份（deviceId）不走这条路径——那是 apps/server 自己在本地生成、持久化
    // 的路由 key，跟渲染进程的登录态、跟远程控制都无关，见 apps/server 的
    // automation/device-identity.ts 和 jugglework-server design.md 决策 12。
    // accountId（任务 6.1）是可选的账号切换检测信号——传了才能在账号变化时拦下事件订阅
    // 的静默改写，见 apps/server 的 subscription-sync.ts；不传时那套检测退化成"不知道账号"，
    // 不影响这个方法原有的凭据转发行为。
    pushGithubEventAuth: (input: { cloudBaseUrl: string; cloudToken: string; accountId?: string }) =>
      requestJson<{ ok: boolean }>(baseUrl, "/automations/github-event-auth", {
        token, hostToken, method: "PUT",
        body: { baseUrl: input.cloudBaseUrl, token: input.cloudToken, ...(input.accountId ? { accountId: input.accountId } : {}) },
        timeoutMs: timeouts.config,
      }),
    /** 渲染进程登出时调用，清掉 apps/server 内存里那份凭据。 */
    clearGithubEventAuth: () =>
      requestJson<{ ok: boolean }>(baseUrl, "/automations/github-event-auth", { token, hostToken, method: "DELETE", timeoutMs: timeouts.config }),
    // TIPS: 任务 6.1——列表/编辑器用它决定要不要渲染"账号已变化"横幅。
    getAutomationSubscriptionAccountStatus: (automationId: string) =>
      requestJson<{ state: "ok" | "unknown" } | { state: "mismatch"; confirmedAccountId: string; currentAccountId: string }>(
        baseUrl, `/automations/${encodeURIComponent(automationId)}/subscription-account`, { token, hostToken, timeoutMs: timeouts.status },
      ),
    /** 用户在横幅里确认"继续使用当前账号"。 */
    confirmAutomationSubscriptionAccount: (automationId: string) =>
      requestJson<{ ok: boolean }>(baseUrl, `/automations/${encodeURIComponent(automationId)}/subscription-account-confirm`, {
        token, hostToken, method: "POST", timeoutMs: timeouts.config,
      }),
    // TIPS: jugglework-server 在生成一条事件投递记录后，会顺手推一条 IM 系统消息
    // （`jw:automation-event-delivery`）到这台设备登录的 IM 账号——渲染进程本来就是
    // 唯一真正连着 IM 的一方（apps/server 从没建立过 IM 连接），收到这条消息就转发到这里，
    // 让本地轮询器跳过剩余的等待、立刻发起一轮真实拉取（见 jugglechat/store.ts 的消息订阅
    // 和 apps/server 的 event-poller.ts `pollNow()`）。这条推送不带投递内容，只是个信号——
    // 请求体留空，真正的数据仍然来自这一轮轮询自己去拉。
    notifyGithubEventPushReceived: () =>
      requestJson<{ ok: boolean }>(baseUrl, "/automations/github-event-poll-now", { token, hostToken, method: "POST", timeoutMs: timeouts.config }),
    googleWorkspaceConnectStart: (options?: { gmailRead?: boolean; features?: string[] }) => requestJson<GoogleWorkspaceConnectStart>(baseUrl, "/experimental/google-workspace/connect/start", { token, hostToken, method: "POST", body: { gmailRead: options?.gmailRead === true, features: options?.features ?? [] }, timeoutMs: timeouts.status }),
    googleWorkspaceConnectStatus: (flowId: string) => requestJson<GoogleWorkspaceConnectStatus>(baseUrl, `/experimental/google-workspace/connect/status/${encodeURIComponent(flowId)}`, { token, hostToken, timeoutMs: timeouts.status }),
    googleWorkspaceDisconnect: (accountId?: string | null) => requestJson<GoogleWorkspaceAuthStatus>(baseUrl, "/experimental/google-workspace/disconnect", { token, hostToken, method: "POST", body: accountId ? { accountId } : {}, timeoutMs: timeouts.status }),
    googleWorkspaceSetActiveAccount: (accountId: string) => requestJson<GoogleWorkspaceAuthStatus>(baseUrl, "/experimental/google-workspace/active-account", { token, hostToken, method: "POST", body: { accountId }, timeoutMs: timeouts.status }),
    googleWorkspaceTestConnection: () => requestJson<GoogleWorkspaceAuthStatus>(baseUrl, "/experimental/google-workspace/test", { token, hostToken, method: "POST", timeoutMs: 60_000 }),
    googleWorkspaceRunScopeSmokeTest: () => requestJson<GoogleWorkspaceAuthStatus>(baseUrl, "/experimental/google-workspace/smoke-test", { token, hostToken, method: "POST", timeoutMs: 120_000 }),
    callExtensionAction: (payload: JuggleWorkExtensionActionCall) =>
      requestJson<JuggleWorkExtensionActionResult>(baseUrl, "/experimental/extensions/call", {
        token,
        hostToken,
        method: "POST",
        body: payload,
        timeoutMs: timeouts.binary,
      }),
    listWorkspaces: () => requestJson<JuggleWorkWorkspaceList>(baseUrl, "/workspaces", { token, hostToken, timeoutMs: timeouts.listWorkspaces }),
    getWorkspace: async (workspaceId: string) => {
      const list = await requestJson<JuggleWorkWorkspaceList>(baseUrl, `/w/${encodeURIComponent(workspaceId)}/workspaces`, { token, hostToken, timeoutMs: timeouts.listWorkspaces });
      return list.items.find((workspace) => workspace.id === workspaceId) ?? null;
    },
    getReviewConnection: async (workspaceId: string, requestOptions?: { signal?: AbortSignal }): Promise<ReviewConnectionStatus> => {
      const payload = await requestJson<unknown>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/reviews/connection`, { token, hostToken, timeoutMs: timeouts.reviews, signal: requestOptions?.signal });
      return reviewConnectionStatusSchema.parse(payload);
    },
    listReviews: async (workspaceId: string, input: { relationship?: ReviewRelationship; query?: string; cursor?: string; limit?: number } = {}, requestOptions?: { signal?: AbortSignal }): Promise<ReviewListResponse> => {
      const params = new URLSearchParams();
      if (input.relationship) params.set("relationship", input.relationship);
      if (input.query?.trim()) params.set("query", input.query.trim());
      if (input.cursor) params.set("cursor", input.cursor);
      if (input.limit) params.set("limit", String(input.limit));
      const suffix = params.size ? `?${params.toString()}` : "";
      const payload = await requestJson<unknown>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/reviews${suffix}`, { token, hostToken, timeoutMs: timeouts.reviews, signal: requestOptions?.signal });
      return reviewListResponseSchema.parse(payload);
    },
    getReview: async (workspaceId: string, reviewId: string, requestOptions?: { signal?: AbortSignal }): Promise<ReviewDetail> => {
      const payload = await requestJson<unknown>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/reviews/${encodeURIComponent(reviewId)}`, { token, hostToken, timeoutMs: timeouts.reviews, signal: requestOptions?.signal });
      return reviewDetailSchema.parse(payload);
    },
    listReviewFiles: async (workspaceId: string, reviewId: string, input: { cursor?: string; limit?: number } = {}, requestOptions?: { signal?: AbortSignal }): Promise<ReviewFilesResponse> => {
      const params = new URLSearchParams();
      if (input.cursor) params.set("cursor", input.cursor);
      if (input.limit) params.set("limit", String(input.limit));
      const suffix = params.size ? `?${params.toString()}` : "";
      const payload = await requestJson<unknown>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/reviews/${encodeURIComponent(reviewId)}/files${suffix}`, { token, hostToken, timeoutMs: timeouts.reviews, signal: requestOptions?.signal });
      return reviewFilesResponseSchema.parse(payload);
    },
    getReviewChecks: async (workspaceId: string, reviewId: string, requestOptions?: { signal?: AbortSignal }): Promise<ReviewChecksResponse> => {
      const payload = await requestJson<unknown>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/reviews/${encodeURIComponent(reviewId)}/checks`, { token, hostToken, timeoutMs: timeouts.reviews, signal: requestOptions?.signal });
      return reviewChecksResponseSchema.parse(payload);
    },
    listReviewThreads: async (workspaceId: string, reviewId: string, input: { cursor?: string; limit?: number } = {}, requestOptions?: { signal?: AbortSignal }): Promise<ReviewThreadsResponse> => {
      const params = new URLSearchParams();
      if (input.cursor) params.set("cursor", input.cursor);
      if (input.limit) params.set("limit", String(input.limit));
      const suffix = params.size ? `?${params.toString()}` : "";
      const payload = await requestJson<unknown>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/reviews/${encodeURIComponent(reviewId)}/threads${suffix}`, { token, hostToken, timeoutMs: timeouts.reviews, signal: requestOptions?.signal });
      return reviewThreadsResponseSchema.parse(payload);
    },
    getReviewRun: async (workspaceId: string, reviewId: string, options?: { signal?: AbortSignal }) => reviewRunResponseSchema.parse(await requestJson<unknown>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/reviews/${encodeURIComponent(reviewId)}/ai-review`, { token, hostToken, timeoutMs: timeouts.reviews, signal: options?.signal })),
    startReviewRun: async (workspaceId: string, reviewId: string, input: ReviewTaskInput) => reviewRunResponseSchema.parse(await requestJson<unknown>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/reviews/${encodeURIComponent(reviewId)}/ai-review`, { token, hostToken, method: "POST", body: input, timeoutMs: timeouts.reviews })),
    cancelReviewRun: async (workspaceId: string, reviewId: string) => reviewRunResponseSchema.parse(await requestJson<unknown>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/reviews/${encodeURIComponent(reviewId)}/ai-review/cancel`, { token, hostToken, method: "POST", timeoutMs: timeouts.reviews })),
    publishReview: async (workspaceId: string, reviewId: string, input: ReviewMutationInput) => reviewMutationResultSchema.parse(await requestJson<unknown>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/reviews/${encodeURIComponent(reviewId)}/publish`, { token, hostToken, method: "POST", body: input, timeoutMs: timeouts.reviews })),
    mutatePullRequest: async (workspaceId: string, reviewId: string, input: ReviewPullRequestActionInput) => reviewPullRequestActionResultSchema.parse(await requestJson<unknown>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/reviews/${encodeURIComponent(reviewId)}/action`, { token, hostToken, method: "POST", body: input, timeoutMs: timeouts.reviews })),
    createReviewFix: (workspaceId: string, reviewId: string, input: ReviewFixInput) => requestJson<{ sessionId: string }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/reviews/${encodeURIComponent(reviewId)}/fix`, { token, hostToken, method: "POST", body: input, timeoutMs: timeouts.reviews }),
    resolveReviewUrl: async (workspaceId: string, url: string) => reviewDetailSchema.parse(await requestJson<unknown>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/reviews/resolve/url?${new URLSearchParams({ url })}`, { token, hostToken, timeoutMs: timeouts.reviews })),
    /** 分页读取本机自动化任务。 */
    listAutomations: (options?: { cursor?: string; limit?: number }) => {
      const query = new URLSearchParams();
      if (options?.cursor) query.set("cursor", options.cursor);
      if (options?.limit) query.set("limit", String(options.limit));
      return requestJson<AutomationListResponse>(baseUrl, `/automations${query.size ? `?${query}` : ""}`, {
        token, hostToken, timeoutMs: timeouts.config,
      });
    },
    /** 将某个任务的结果型运行标记为已查看；查看旧结果不会清除更新结果的未读状态。 */
    markAutomationResultViewed: (automationId: string, runId: string) => requestJson<{ hasUnreadResult: boolean }>(
      baseUrl, `/automations/${encodeURIComponent(automationId)}/viewed-result`, {
        token, hostToken, method: "POST", body: { runId }, timeoutMs: timeouts.config,
      },
    ),
    /** 读取指定本机工作空间当前可用于自动化的模型、Agent 和技能。 */
    /**
     * 读取自动化可选依赖。
     * @param workspaceId 工作空间 ID；留空时服务端回落到第一个本机工作空间，便于未选工作空间时也能展示列表
     */
    listAutomationDependencies: (workspaceId?: string) => requestJson<{
      models: Array<{ providerId: string; providerName: string; providerSource?: string; modelId: string; modelName: string; variants: string[] }>;
      agents: Array<{ id: string; name: string; description: string }>;
      skills: Array<{ id: string; name: string; description: string }>;
      connectors?: Array<{ id: string; label: string; ready: boolean }>;
    }>(baseUrl, `/automations/dependencies${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ""}`, {
      token, hostToken, timeoutMs: timeouts.config,
    }),
    /** 校验频率并返回与 Embedded Server 一致的摘要及下一次运行。 */
    previewAutomationSchedule: (schedule: AutomationSchedule, activeRange?: AutomationActiveRange) =>
      requestJson<{ summary: string; nextRunAt: number | null }>(baseUrl, "/automations/preview", {
        token, hostToken, method: "POST", body: { schedule, activeRange, locale: "zh-CN" }, timeoutMs: timeouts.config,
      }),
    /**
     * 列出可用于事件触发的已绑定 GitHub 仓库。
     * TIPS: 本机路由把这个请求代理到 jugglework-server（add-github-event-trigger-relay）；
     * 那一侧的端点还没实现前，请求会失败，调用方（EventTriggerEditor）据此展示空列表而不是崩溃。
     */
    listGithubEventRepositories: () => requestJson<{ items: Array<{ connectorId: string; owner: string; name: string; visibility: "public" | "private" }> }>(
      baseUrl, "/automations/github-repositories", { token, hostToken, timeoutMs: timeouts.config },
    ).then((response) => response.items),
    /** 探测某个仓库的事件触发就绪态（未连接/待配置/已连接），见服务端 PRD §4.4。 */
    checkGithubEventReadiness: (repo: { owner: string; name: string }) => requestJson<{ state: "not_connected" | "pending_configuration" | "ready" }>(
      baseUrl, `/automations/github-readiness?owner=${encodeURIComponent(repo.owner)}&name=${encodeURIComponent(repo.name)}`,
      { token, hostToken, timeoutMs: timeouts.config },
    ).then((response) => response.state).catch(() => "unknown" as const),
    /**
     * 生成一条 GitHub App 安装请求，通知组织管理员，见服务端 PRD §2.3。
     * TIPS: 服务端只有一个"就绪请求"端点覆盖"未连接"和"待绑定"两种情况，都要求带上目标
     * 仓库（见 jugglework-server `AutomationReadinessRequestService.RequestInstall`），
     * 不存在"不针对具体仓库"的安装请求。
     */
    requestGithubAppInstall: (repo: { owner: string; name: string }) => requestJson<{ ok: true }>(baseUrl, "/automations/github-install-request", {
      token, hostToken, method: "POST", body: repo, timeoutMs: timeouts.config,
    }).then(() => undefined),
    /** 请求把目标仓库绑定为事件触发可用的连接器实例。 */
    requestGithubRepositoryBind: (repo: { owner: string; name: string }) => requestJson<{ ok: true }>(baseUrl, "/automations/github-repository-bind", {
      token, hostToken, method: "POST", body: repo, timeoutMs: timeouts.config,
    }).then(() => undefined),
    /** 基于仓库近期活动量估算事件触发的预计每周触发次数，见桌面 PRD 4.7。 */
    estimateGithubEventFrequency: (trigger: AutomationEventTrigger) => requestJson<{ perWeek: number | null }>(baseUrl, "/automations/github-event-frequency", {
      token, hostToken, method: "POST", body: trigger, timeoutMs: timeouts.config,
    }).then((response) => response.perWeek).catch(() => null),
    /**
     * "模拟测试"（任务 5.2）：给一个历史 PR/Issue 链接，看看真实触发时会组装出什么 prompt，
     * 不创建任何运行或会话——本机这一步只读，本身就没有能创建运行的调用。
     */
    previewGithubEventPrompt: (input: { url: string; promptParts: AutomationPromptPart[] }) =>
      requestJson<{ entityRef: string; entityUrl: string; promptParts: AutomationPromptPart[] }>(baseUrl, "/automations/preview-event-prompt", {
        token, hostToken, method: "POST", body: input, timeoutMs: timeouts.config,
      }),
    /** 按 ID 读取本机自动化任务。 */
    getAutomation: (automationId: string) => requestJson<{ item: AutomationDefinitionRecord }>(
      baseUrl, `/automations/${encodeURIComponent(automationId)}`, { token, hostToken, timeoutMs: timeouts.config },
    ),
    /** 打开或准备任务会话，不触发运行，也不发送提示词。 */
    prepareAutomationSession: (automationId: string) => requestJson<{ item: { workspaceId: string; sessionId: string } }>(
      baseUrl, `/automations/${encodeURIComponent(automationId)}/session`, {
        token, hostToken, method: "POST", body: {}, timeoutMs: timeouts.activateWorkspace,
      },
    ),
    /**
     * §4.10 的"打开会话"用它——按 (automationId, entityRef) 实时解析当前归属会话，不用
     * 消息里的快照。`item` 为 null 表示这个实体从没触发过（自动化还在，只是没有归属记录）；
     * 自动化本身已被删除会走 404（`JuggleWorkServerError`），调用方两种情况都提示
     * "该会话已不存在"，不需要区分原因——见 PRD §4.10 的 Exception。
     */
    getAutomationEntitySession: (automationId: string, entityRef: string) =>
      requestJson<{ item: AutomationEntitySessionMapping | null }>(
        baseUrl, `/automations/${encodeURIComponent(automationId)}/entity-session?entityRef=${encodeURIComponent(entityRef)}`,
        { token, hostToken, timeoutMs: timeouts.config },
      ),
    /** 创建本机自动化任务并准备首个会话。 */
    createAutomation: (draft: AutomationDraft, locale?: string) => requestJson<{
      item: AutomationDefinitionRecord;
      session?: { workspaceId: string; sessionId: string };
    }>(
      baseUrl, "/automations", {
        token,
        hostToken,
        method: "POST",
        body: { draft, ...(locale ? { locale } : {}) },
        timeoutMs: timeouts.automationCreate,
      },
    ),
    /** 以乐观锁更新本机自动化任务。 */
    updateAutomation: (automationId: string, baseRevision: number, draft: AutomationDraft) =>
      requestJson<{ item: AutomationDefinitionRecord }>(baseUrl, `/automations/${encodeURIComponent(automationId)}`, {
        token, hostToken, method: "PUT", body: { baseRevision, draft }, timeoutMs: timeouts.config,
      }),
    /** 暂停或恢复本机自动化任务。 */
    setAutomationPaused: (automationId: string, baseRevision: number, paused: boolean) =>
      requestJson<{ item: AutomationDefinitionRecord }>(baseUrl, `/automations/${encodeURIComponent(automationId)}/${paused ? "pause" : "resume"}`, {
        token, hostToken, method: "POST", body: { baseRevision }, timeoutMs: timeouts.config,
      }),
    /** 读取去除权限确认、默认暂停的复制草稿。 */
    duplicateAutomation: (automationId: string) => requestJson<{ draft: AutomationDraft; sourceAutomationId: string }>(
      baseUrl, `/automations/${encodeURIComponent(automationId)}/duplicate`, {
        token, hostToken, method: "POST", body: {}, timeoutMs: timeouts.config,
      },
    ),
    /** 立即创建一次手动运行。 */
    runAutomation: (automationId: string) => requestJson<{ item: AutomationRun }>(
      baseUrl, `/automations/${encodeURIComponent(automationId)}/run`, {
        token, hostToken, method: "POST", body: {}, timeoutMs: timeouts.config,
      },
    ),
    /** 创建任务墓碑并保留运行历史。 */
    deleteAutomation: (automationId: string, baseRevision: number) => requestJson<{ item: AutomationDefinitionRecord }>(
      baseUrl, `/automations/${encodeURIComponent(automationId)}`, {
        token, hostToken, method: "DELETE", body: { baseRevision }, timeoutMs: timeouts.config,
      },
    ),
    /** 分页读取本机自动化运行记录。 */
    listAutomationRuns: (options?: { cursor?: string; limit?: number; automationId?: string; workspaceId?: string; sessionId?: string; status?: string; trigger?: string; scheduledFrom?: number; scheduledTo?: number }) => {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(options ?? {})) if (value !== undefined) query.set(key, String(value));
      return requestJson<AutomationRunListResponse>(baseUrl, `/automation-runs${query.size ? `?${query}` : ""}`, {
        token, hostToken, timeoutMs: timeouts.config,
      });
    },
    /** 读取到期的自动化云同步 outbox。 */
    readAutomationOutbox: (limit = 20) => requestJson<{ items: AutomationSyncMutation[] }>(
      baseUrl, `/automation-sync/outbox?limit=${limit}`, { token, hostToken, timeoutMs: timeouts.config },
    ),
    /** 确认云端已经接受完全匹配的本地版本。 */
    acknowledgeAutomationOutbox: (mutation: Pick<AutomationSyncMutation, "mutationId" | "entityId" | "localRevision">) =>
      requestJson<{ ok: true }>(baseUrl, "/automation-sync/ack", {
        token, hostToken, method: "POST", body: mutation, timeoutMs: timeouts.config,
      }),
    /** 持久化同步失败和退避截止时间。 */
    failAutomationOutbox: (input: { mutationId: string; errorCode: string; errorMessage: string; nextAttemptAt: number }) =>
      requestJson<{ ok: true }>(baseUrl, "/automation-sync/fail", {
        token, hostToken, method: "POST", body: input, timeoutMs: timeouts.config,
      }),
    createLocalWorkspace: (payload: import("./local-workspace-create").LocalWorkspaceCreateInput) =>
      requestJson<WorkspaceList>(baseUrl, "/workspaces/local", {
        token,
        hostToken,
        method: "POST",
        body: payload,
        timeoutMs: timeouts.activateWorkspace,
      }),
    createSessionStoryboard: (workspaceId: string, payload: import("./motion-chat-plan").MotionChatRequest) =>
      requestJson<{ activeId: string; projectId: string; persisted: boolean }>(
        baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/motion-chat`, {
          token, hostToken, method: "POST", body: { ...payload, reuseWorkspace: true }, timeoutMs: 120_000,
        },
      ),
    createMotionChatWorkspace: (workspaceId: string, payload: import("./motion-chat-plan").MotionChatRequest) =>
      requestJson<{ activeId: string; workspaces: WorkspaceInfo[]; persisted: boolean }>(
        baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/motion-chat`, {
          token, hostToken, method: "POST", body: payload, timeoutMs: 120_000,
        },
      ),
    createRemoteWorkspace: (payload: {
      baseUrl: string;
      juggleworkHostUrl?: string | null;
      juggleworkToken?: string | null;
      juggleworkWorkspaceId?: string | null;
      juggleworkWorkspaceName?: string | null;
      displayName?: string | null;
      directory?: string | null;
      remoteType?: "jugglework" | "opencode";
      sandboxBackend?: string | null;
      sandboxRunId?: string | null;
      sandboxContainerName?: string | null;
    }) =>
      requestJson<WorkspaceList>(baseUrl, "/workspaces/remote", {
        token,
        hostToken,
        method: "POST",
        body: payload,
        timeoutMs: timeouts.activateWorkspace,
      }),
    updateWorkspaceDisplayName: (workspaceId: string, displayName: string | null) =>
      requestJson<WorkspaceList>(baseUrl, `/workspaces/${encodeURIComponent(workspaceId)}/display-name`, {
        token,
        hostToken,
        method: "PATCH",
        body: { displayName },
        timeoutMs: timeouts.activateWorkspace,
      }),
    activateWorkspace: (workspaceId: string, options?: { persist?: boolean }) => {
      const query = options?.persist ? "?persist=true" : "";
      return requestJson<{ activeId: string; workspace: JuggleWorkWorkspaceInfo; persisted: boolean }>(
        baseUrl,
        `/workspaces/${encodeURIComponent(workspaceId)}/activate${query}`,
        { token, hostToken, method: "POST", timeoutMs: timeouts.activateWorkspace },
      );
    },
    setProviderAuth: (workspaceId: string, providerId: string, auth: { type: "api"; key: string; metadata?: Record<string, string> }) =>
      requestJson<{ ok: true }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/provider-auth/${encodeURIComponent(providerId)}`,
        { hostToken, method: "PUT", body: auth, timeoutMs: timeouts.config },
      ),
    removeProviderAuth: (workspaceId: string, providerId: string) =>
      requestJson<{ ok: true }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/provider-auth/${encodeURIComponent(providerId)}`,
        { hostToken, method: "DELETE", timeoutMs: timeouts.config },
      ),
    deleteWorkspace: (workspaceId: string) =>
      requestJson<{ ok: boolean; deleted: boolean; persisted: boolean; activeId: string | null; items: JuggleWorkWorkspaceInfo[]; workspaces?: WorkspaceInfo[] }>(
        baseUrl,
        `/workspaces/${encodeURIComponent(workspaceId)}`,
        { token, hostToken, method: "DELETE", timeoutMs: timeouts.deleteWorkspace },
      ),
    deleteSession: (workspaceId: string, sessionId: string) =>
      requestJson<{ ok: boolean }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}`,
        { token, hostToken, method: "DELETE", timeoutMs: timeouts.deleteSession },
      ),
    listSessions: (
      workspaceId: string,
      options?: { roots?: boolean; start?: number; search?: string; limit?: number; signal?: AbortSignal },
    ) => {
      const query = new URLSearchParams();
      if (typeof options?.roots === "boolean") query.set("roots", String(options.roots));
      if (typeof options?.start === "number") query.set("start", String(options.start));
      if (options?.search?.trim()) query.set("search", options.search.trim());
      if (typeof options?.limit === "number") query.set("limit", String(options.limit));
      const suffix = query.size ? `?${query.toString()}` : "";
      return requestJson<{ items: JuggleWorkSessionListItem[] }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions${suffix}`,
        { token, hostToken, timeoutMs: timeouts.sessionRead, signal: options?.signal },
      );
    },
    getSessionGroups: (workspaceId: string) =>
      requestJson<{ state: JuggleWorkSessionGroupState; updatedAt: number | null }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/session-groups`,
        { token, hostToken, timeoutMs: timeouts.sessionRead },
      ),
    putSessionGroups: (workspaceId: string, state: JuggleWorkSessionGroupState) =>
      requestJson<{ state: JuggleWorkSessionGroupState; updatedAt: number }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/session-groups`,
        { token, hostToken, method: "PUT", body: { state }, timeoutMs: timeouts.config },
      ),
    createSessionGroup: (workspaceId: string, input: { id?: string; label: string }) =>
      requestJson<{ state: JuggleWorkSessionGroupState; updatedAt: number }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/session-groups`,
        { token, hostToken, method: "POST", body: input, timeoutMs: timeouts.config },
      ),
    reorderSessionGroups: (workspaceId: string, groupIds: string[]) =>
      requestJson<{ state: JuggleWorkSessionGroupState; updatedAt: number }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/session-groups/reorder`,
        { token, hostToken, method: "PATCH", body: { groupIds }, timeoutMs: timeouts.config },
      ),
    assignSessionGroup: (workspaceId: string, sessionId: string, groupId: string | null) =>
      requestJson<{ state: JuggleWorkSessionGroupState; updatedAt: number }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/session-groups/assignments/${encodeURIComponent(sessionId)}`,
        { token, hostToken, method: "PATCH", body: { groupId }, timeoutMs: timeouts.config },
      ),
    renameSessionGroup: (workspaceId: string, groupId: string, label: string) =>
      requestJson<{ state: JuggleWorkSessionGroupState; updatedAt: number }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/session-groups/${encodeURIComponent(groupId)}`,
        { token, hostToken, method: "PATCH", body: { label }, timeoutMs: timeouts.config },
      ),
    removeSessionGroup: (workspaceId: string, groupId: string, destinationGroupId: string | null = null) =>
      requestJson<{ state: JuggleWorkSessionGroupState; updatedAt: number }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/session-groups/${encodeURIComponent(groupId)}${destinationGroupId ? `?destinationGroupId=${encodeURIComponent(destinationGroupId)}` : ""}`,
        { token, hostToken, method: "DELETE", timeoutMs: timeouts.config },
      ),
    getSessionPins: (workspaceId: string) =>
      requestJson<JuggleWorkSessionPinState>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/session-pins`,
        { token, hostToken, timeoutMs: timeouts.sessionRead },
      ),
    setSessionPinned: (workspaceId: string, sessionId: string, pinned: boolean) =>
      requestJson<JuggleWorkSessionPinState>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/session-pins/${encodeURIComponent(sessionId)}`,
        { token, hostToken, method: pinned ? "PUT" : "DELETE", timeoutMs: timeouts.config },
      ),
    importSessionPins: (workspaceId: string, sessionIds: string[]) =>
      requestJson<JuggleWorkSessionPinState>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/session-pins/import`,
        { token, hostToken, method: "POST", body: { sessionIds }, timeoutMs: timeouts.config },
      ),
    listSessionGroupEvents: (workspaceId: string, options?: { since?: number }) => {
      const query = typeof options?.since === "number" ? `?since=${options.since}` : "";
      return requestJson<{ items: JuggleWorkSessionGroupEvent[]; cursor?: number }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/session-groups/events${query}`,
        { token, hostToken },
      );
    },
    getSession: (workspaceId: string, sessionId: string, requestOptions?: { signal?: AbortSignal }) =>
      requestJson<{ item: Session }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}`,
        { token, hostToken, timeoutMs: timeouts.sessionRead, signal: requestOptions?.signal },
      ),
    getSessionTaskIndex: (workspaceId: string, sessionId: string, signal?: AbortSignal) =>
      requestJson<{ items: { messageId: string; preview: string }[] }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/task-index`,
        { token, hostToken, timeoutMs: timeouts.sessionRead, signal },
      ),
    getSessionReadCapabilities: async (workspaceId: string, signal: AbortSignal): Promise<{ mode: "product-snapshot" } | null> => {
      let result: { mode?: unknown } | null;
      try {
        result = await requestJson<{ mode?: unknown } | null>(
          baseUrl,
          `/workspace/${encodeURIComponent(workspaceId)}/session-read-capabilities`,
          { token, hostToken, timeoutMs: timeouts.capabilities, signal, localSessionRead: true },
        );
      } catch (error) {
        if (!signal.aborted && error instanceof JuggleWorkServerError && error.status === 404) return null;
        throw error;
      }
      if (result?.mode !== "product-snapshot") throw new Error("Invalid session read capabilities");
      return { mode: result.mode };
    },
    getSessionMessages: async (workspaceId: string, sessionId: string, options?: { limit?: number; before?: string; signal?: AbortSignal }) => {
      const query = new URLSearchParams();
      if (typeof options?.limit === "number") query.set("limit", String(options.limit));
      if (typeof options?.before === "string") query.set("before", options.before);
      const suffix = query.size ? `?${query.toString()}` : "";
      // Older workers return only { items }; only a paginated read can require page metadata.
      const response = await requestJson<{ items: JuggleWorkSessionMessage[]; page?: JuggleWorkSessionMessagePage }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/messages${suffix}`,
        { token, hostToken, timeoutMs: timeouts.sessionRead, signal: options?.signal },
      );
      assertSessionMessagesScope(response?.items, sessionId);
      if (response.page !== undefined) assertSessionMessagePage(response.page);
      return response;
    },
    getSessionSnapshot: async (workspaceId: string, sessionId: string, options?: { limit?: number; signal?: AbortSignal; localSessionRead?: boolean }) => {
      const query = new URLSearchParams();
      if (typeof options?.limit === "number") query.set("limit", String(options.limit));
      const suffix = query.size ? `?${query.toString()}` : "";
      const response = await requestJson<{ item: JuggleWorkSessionSnapshot }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/snapshot${suffix}`,
        { token, hostToken, timeoutMs: timeouts.sessionRead, signal: options?.signal, localSessionRead: options?.localSessionRead },
      );
      return validateSessionSnapshot(response, sessionId);
    },
    forkSession: (workspaceId: string, sessionId: string, input: { messageId?: string }) =>
      requestJson<{ item: Session }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/fork`,
        { token, hostToken, method: "POST", body: input, timeoutMs: timeouts.sessionRead },
      ),
    getSessionModelPreference: (workspaceId: string, sessionId: string, requestOptions?: { signal?: AbortSignal }) =>
      requestJson<{ item: JuggleWorkSessionModelPreference }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/model-preference`, { token, hostToken, signal: requestOptions?.signal }),
    putSessionModelPreference: (workspaceId: string, sessionId: string, input: { expectedRevision: number } & ({ mode: "auto"; model: null } | { mode: "explicit"; model: { providerID: string; modelID: string } }), requestOptions?: { signal?: AbortSignal }) =>
      requestJson<{ item: JuggleWorkSessionModelPreference }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/model-preference`, { token, hostToken, method: "PUT", body: input, signal: requestOptions?.signal }),
    listSessionModelEvents: (workspaceId: string, since = 0, requestOptions?: { signal?: AbortSignal }) =>
      requestJson<{ items: Array<JuggleWorkSessionModelPreference & { seq: number; type: "session.model.updated" }>; cursor: number }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/session-model-events?since=${encodeURIComponent(String(since))}`, { token, hostToken, signal: requestOptions?.signal }),
    sessionImageJobs: (workspaceId: string, sessionId: string) =>
      requestJson<{ items: import("@jugglework/types/media-generation").SessionImageTurn[] }>(baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/image-jobs`,
        { token, hostToken, timeoutMs: timeouts.config }),
    submitImageJob: (workspaceId: string, sessionId: string, input: import("@jugglework/types/media-generation").SessionImageRequest) =>
      requestJson<{ jobId: string }>(baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/image-jobs`,
        { token, hostToken, method: "POST", body: input, timeoutMs: 0 }),
    startSessionRun: (
      workspaceId: string,
      sessionId: string,
      input: {
        origin: JuggleWorkSessionRunOrigin;
        editHistory?: { messageId: string; lastMessageId: string };
        startCommandCorrelationId: string | null;
        prompt: JuggleWorkSessionPrompt;
        responseLanguage?: ResponseLanguageSignal;
        whenBusy?: "reject" | "steer";
      },
      requestOptions?: { signal?: AbortSignal },
    ) => requestJson<JuggleWorkSessionStartResult>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/runs/start`, {
      token,
      hostToken,
      method: "POST",
      body: input,
      timeoutMs: 0,
      signal: requestOptions?.signal,
    }),
    getVerifiedSessionRun: async (expected: JuggleWorkVerifiedRunIdentity, signal: AbortSignal) => {
      const { workspaceId, sessionId, runId } = expected;
      if (!isLoopbackJuggleWorkServerUrl(baseUrl) || !isVerifiedSessionRunId(runId)) throw new Error("Invalid verified run read target");
      const result = await requestJson<unknown>(
        baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/runs/${runId}`,
        { token, timeoutMs: timeouts.sessionRead, signal, localSessionRead: true },
      );
      return validateVerifiedSessionRun(result, expected);
    },
    getSessionGoal: (workspaceId: string, sessionId: string, requestOptions?: { signal?: AbortSignal }) =>
      requestJson<{ item: JuggleWorkSessionGoal | null }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/goal`, { token, hostToken, signal: requestOptions?.signal }),
    createSessionGoal: (workspaceId: string, sessionId: string, input: { objective: string; criteria: JuggleWorkGoalCriterionInput[]; persistent?: PersistentBudget; start?: boolean; run?: JuggleWorkGoalRunOptions }) =>
      requestJson<JuggleWorkGoalStartResult>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/goal`, { token, hostToken, method: "POST", body: input, timeoutMs: 0 }),
    editSessionGoal: (workspaceId: string, sessionId: string, goalId: string, input: { expectedVersion: number; objective?: string; criteria?: JuggleWorkGoalCriterionInput[] }) =>
      requestJson<{ item: JuggleWorkSessionGoal }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/goal/${encodeURIComponent(goalId)}`, { token, hostToken, method: "PATCH", body: input }),
    updateSessionGoalLifecycle: (workspaceId: string, sessionId: string, goalId: string, action: "pause" | "resume" | "cancel" | "complete", input: { expectedVersion: number; override?: boolean }) =>
      requestJson<{ item: JuggleWorkSessionGoal }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/goal/${encodeURIComponent(goalId)}/${action}`, { token, hostToken, method: "POST", body: input }),
    continueSessionGoal: (workspaceId: string, sessionId: string, goalId: string, input: { expectedVersion: number; run?: JuggleWorkGoalRunOptions }) =>
      requestJson<JuggleWorkGoalStartResult>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/goal/${encodeURIComponent(goalId)}/continue`, { token, hostToken, method: "POST", body: input, timeoutMs: 0 }),
    abortSessionRun: (
      workspaceId: string,
      sessionId: string,
      runId: string,
      input: { abortCommandCorrelationId: string | null },
    ) =>
      requestJson<{ run: JuggleWorkSessionRun; abortRequested: true }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}/abort`,
        { token, hostToken, method: "POST", body: input, timeoutMs: timeouts.sessionRead },
      ),
    abortDelegatedSession: (
      workspaceId: string,
      parentSessionId: string,
      childSessionId: string,
      input: { abortCommandCorrelationId: string | null },
    ) =>
      requestJson<{
        childSessionId: string;
        abortRequested: boolean;
        status: "idle" | "aborting";
      }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(parentSessionId)}/delegated-sessions/${encodeURIComponent(childSessionId)}/abort`,
        { token, hostToken, method: "POST", body: input, timeoutMs: timeouts.sessionRead },
      ),
    observeSessionRun: (
      workspaceId: string,
      sessionId: string,
      runId: string,
      input: { status: JuggleWorkSessionRunObservation },
    ) => requestJson<{
      cleared: boolean;
      run: JuggleWorkSessionRun | null;
      terminalStatus: "completed" | "failed" | "aborted" | null;
    }>(
      baseUrl,
      `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}/observations`,
      { token, hostToken, method: "POST", body: input, timeoutMs: timeouts.sessionRead },
    ),
    listActiveSessionRuns: (workspaceId: string) => requestJson<{
      items: Array<JuggleWorkSessionRun & { checkingStatus?: boolean }>;
    }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/session-runs`, {
      token,
      hostToken,
      timeoutMs: timeouts.sessionRead,
    }),
    getInteractionSnapshot: (workspaceId: string, rootSessionId: string) =>
      requestJson<{ item: JuggleWorkInteractionSnapshot }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(rootSessionId)}/interactions/snapshot?includeDescendants=true`,
        { token, hostToken, timeoutMs: timeouts.sessionRead },
      ),
    replyPermissionInteraction: (
      workspaceId: string,
      sessionId: string,
      interactionId: string,
      input: JuggleWorkPermissionReplyInput,
    ) => requestJson<JuggleWorkInteractionResolution>(
      baseUrl,
      `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(interactionId)}/permission/reply`,
      { token, hostToken, method: "POST", body: input, timeoutMs: timeouts.sessionRead },
    ),
    replyQuestionInteraction: (
      workspaceId: string,
      sessionId: string,
      interactionId: string,
       input: JuggleWorkQuestionReplyInput,
    ) => requestJson<JuggleWorkInteractionResolution>(
      baseUrl,
      `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(interactionId)}/question/reply`,
      { token, hostToken, method: "POST", body: input, timeoutMs: timeouts.sessionRead },
    ),
    getSessionPermissionMode: (workspaceId: string, rootSessionId: string) =>
      requestJson<JuggleWorkSessionPermissionModeRead>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(rootSessionId)}/permission-mode`,
        { token, hostToken, timeoutMs: timeouts.sessionRead },
      ),
    updateSessionPermissionMode: (
      workspaceId: string,
      rootSessionId: string,
      input: JuggleWorkSessionPermissionModeUpdateInput,
    ) => requestJson<JuggleWorkSessionPermissionModeUpdate>(
      baseUrl,
      `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(rootSessionId)}/permission-mode`,
      { token, hostToken, method: "PUT", body: input, timeoutMs: timeouts.sessionRead },
    ),
    clearSessionPermissionGrants: (workspaceId: string, rootSessionId: string) =>
      requestJson<JuggleWorkSessionPermissionModeUpdate>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(rootSessionId)}/permission-mode/grants/clear`,
        { token, hostToken, method: "POST", body: {}, timeoutMs: timeouts.sessionRead },
      ),
    replyPermissionSessionGrant: (
      workspaceId: string,
      sessionId: string,
      interactionId: string,
    ) => requestJson<JuggleWorkSessionPermissionGrantReply>(
      baseUrl,
      `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(interactionId)}/permission/grant-reply`,
      { token, hostToken, method: "POST", body: {}, timeoutMs: timeouts.sessionRead },
    ),
    exportWorkspace: (
      workspaceId: string,
      options?: { sensitiveMode?: JuggleWorkWorkspaceExportSensitiveMode },
    ) => {
      const query = new URLSearchParams();
      if (options?.sensitiveMode) {
        query.set("sensitive", options.sensitiveMode);
      }
      const suffix = query.size ? `?${query.toString()}` : "";
      return requestJson<JuggleWorkWorkspaceExport>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/export${suffix}`, {
        token,
        hostToken,
        timeoutMs: timeouts.workspaceExport,
      });
    },
    importWorkspace: (workspaceId: string, payload: Record<string, unknown>) =>
      requestJson<{ ok: boolean; preview?: JuggleWorkWorkspaceImportPreview }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/import`, {
        token,
        hostToken,
        method: "POST",
        body: payload,
        timeoutMs: timeouts.workspaceImport,
      }),
    previewWorkspaceImport: (workspaceId: string, payload: Record<string, unknown>) =>
      requestJson<JuggleWorkWorkspaceImportPreview>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/import/preview`,
        {
          token,
          hostToken,
          method: "POST",
          body: payload,
          timeoutMs: timeouts.workspaceImport,
        },
      ),
    materializeBlueprintSessions: (workspaceId: string) =>
      requestJson<JuggleWorkBlueprintSessionsMaterializeResult>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/blueprint/sessions/materialize`,
        {
          token,
          hostToken,
          method: "POST",
          timeoutMs: timeouts.workspaceImport,
        },
      ),
    getConfig: (workspaceId: string) =>
      requestJson<{ opencode: Record<string, unknown>; jugglework: Record<string, unknown>; updatedAt?: number | null }>(
        baseUrl,
        `/workspace/${workspaceId}/config`,
        { token, hostToken, timeoutMs: timeouts.config },
      ),
    listAuthorizedFolders: (workspaceId: string) =>
      requestJson<JuggleWorkAuthorizedFoldersResponse>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/authorized-folders`,
        { token, hostToken, timeoutMs: timeouts.config },
      ),
    setAuthorizedFolders: (workspaceId: string, folders: string[]) =>
      requestJson<JuggleWorkAuthorizedFoldersUpdateResponse>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/authorized-folders`,
        {
          token,
          hostToken,
          method: "PUT",
          body: { folders },
          timeoutMs: timeouts.config,
        },
      ),
    migrateRuntimeConfig: (workspaceId: string) =>
      requestJson<JuggleWorkRuntimeConfigMigrationResult>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/runtime-config/migrate`,
        {
          token,
          hostToken,
          method: "POST",
          timeoutMs: timeouts.config,
        },
      ),
    setRuntimeDisabledProviders: (workspaceId: string, providers: string[]) =>
      requestJson<JuggleWorkRuntimeDisabledProvidersResult>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/runtime-config/disabled-providers`,
        {
          token,
          hostToken,
          method: "POST",
          body: { providers },
          timeoutMs: timeouts.config,
        },
      ),
    getRuntimeConfigStatus: (workspaceId: string) =>
      requestJson<JuggleWorkRuntimeConfigStatus>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/runtime-config`,
        { token, hostToken, timeoutMs: timeouts.config },
      ),
    patchConfig: (workspaceId: string, payload: { opencode?: Record<string, unknown>; jugglework?: Record<string, unknown> }) =>
      requestJson<{ updatedAt?: number | null }>(baseUrl, `/workspace/${workspaceId}/config`, {
        token,
        hostToken,
        method: "PATCH",
        body: payload,
      }),
    getDesktopCloudSync: (workspaceId: string) =>
      requestJson<JuggleWorkDesktopCloudSyncState>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/desktop-cloud-sync`, {
        token,
        hostToken,
        timeoutMs: timeouts.config,
      }),
    syncDesktopCloud: (workspaceId: string, snapshot: DenResourceSnapshot) =>
      requestJson<JuggleWorkDesktopCloudSyncResult>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/desktop-cloud-sync`, {
        token,
        hostToken,
        method: "POST",
        body: { snapshot },
        timeoutMs: timeouts.config,
      }),
    listCloudPlugins: (workspaceId: string) =>
      requestJson<JuggleWorkCloudPluginsResult>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/cloud-plugins`, {
        token,
        hostToken,
        timeoutMs: timeouts.config,
      }),
    installCloudPlugin: (workspaceId: string, payload: { marketplaceId: string | null; marketplace?: DenOrgMarketplace | null; resolved: DenOrgPluginResolved }) =>
      requestJson<JuggleWorkCloudPluginInstallResult>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/cloud-plugins`, {
        token,
        hostToken,
        method: "POST",
        body: payload,
        timeoutMs: timeouts.config,
      }),
    removeCloudPlugin: (workspaceId: string, pluginId: string) =>
      requestJson<JuggleWorkCloudPluginInstallResult>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/cloud-plugins/${encodeURIComponent(pluginId)}`, {
        token,
        hostToken,
        method: "DELETE",
        timeoutMs: timeouts.config,
      }),
    previewClaudePlugin: (workspaceId: string, payload: { url: string; ref?: string }) =>
      requestJson<{ preview: JuggleWorkClaudePluginPreview }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/claude-plugins`, {
        token,
        hostToken,
        method: "POST",
        body: { ...payload, dryRun: true },
        timeoutMs: timeouts.config,
      }),
    installClaudePlugin: (workspaceId: string, payload: { url: string; ref?: string }) =>
      requestJson<JuggleWorkCloudPluginInstallResult & { preview: JuggleWorkClaudePluginPreview }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/claude-plugins`, {
        token,
        hostToken,
        method: "POST",
        body: payload,
        timeoutMs: timeouts.config,
      }),
    readOpencodeConfigFile: (workspaceId: string, scope: "project" | "global" = "project") => {
      const query = `?scope=${scope}`;
      return requestJson<OpencodeConfigFile>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/opencode-config${query}`, {
        token,
        hostToken,
      });
    },
    writeOpencodeConfigFile: (workspaceId: string, scope: "project" | "global", content: string) =>
      requestJson<ExecResult>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/opencode-config`, {
        token,
        hostToken,
        method: "POST",
        body: { scope, content },
      }),
    listReloadEvents: (workspaceId: string, options?: { since?: number }) => {
      const query = typeof options?.since === "number" ? `?since=${options.since}` : "";
      return requestJson<{ items: JuggleWorkReloadEvent[]; cursor?: number }>(
        baseUrl,
        `/workspace/${workspaceId}/events${query}`,
        { token, hostToken },
      );
    },
    reloadEngine: (workspaceId: string, options?: { scope?: "workspace" | "global" }) => {
      const query = options?.scope === "global" ? "?scope=global" : "";
      return requestJson<{ ok: boolean; reloadedAt?: number }>(baseUrl, `/workspace/${workspaceId}/engine/reload${query}`, {
        token,
        hostToken,
        method: "POST",
        timeoutMs: ENGINE_RELOAD_TIMEOUT_MS,
      });
    },
    listPlugins: (workspaceId: string, options?: { includeGlobal?: boolean }) => {
      const query = options?.includeGlobal ? "?includeGlobal=true" : "";
      return requestJson<{ items: JuggleWorkPluginItem[]; loadOrder: string[] }>(
        baseUrl,
        `/workspace/${workspaceId}/plugins${query}`,
        { token, hostToken },
      );
    },
    getPluginPolicy: (workspaceId: string) =>
      requestJson<JuggleWorkPluginWorkspacePolicy>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/plugin-policy`, { token, hostToken }),
    setPluginPolicy: (workspaceId: string, disabledPluginSpecs: string[]) =>
      requestJson<JuggleWorkPluginWorkspacePolicy>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/plugin-policy`, {
        token, hostToken, method: "PUT", body: { disabledPluginSpecs },
      }),
    addPlugin: (workspaceId: string, spec: string) =>
      requestJson<{ items: JuggleWorkPluginItem[]; loadOrder: string[] }>(
        baseUrl,
        `/workspace/${workspaceId}/plugins`,
        { token, hostToken, method: "POST", body: { spec } },
      ),
    removePlugin: (workspaceId: string, name: string) =>
      requestJson<{ items: JuggleWorkPluginItem[]; loadOrder: string[] }>(
        baseUrl,
        `/workspace/${workspaceId}/plugins/${encodeURIComponent(name)}`,
        { token, hostToken, method: "DELETE" },
      ),
    listSkills: async (workspaceId: string, options?: { includeGlobal?: boolean; scope?: "global" }) => {
      const query = new URLSearchParams();
      if (options?.includeGlobal) query.set("includeGlobal", "true");
      if (options?.scope) query.set("scope", options.scope);
      return parseJuggleWorkSkillItems(await requestJson<unknown>(
        baseUrl,
        `/workspace/${workspaceId}/skills${query.size ? `?${query}` : ""}`,
        { token, hostToken },
      ));
    },
    getSkillPolicy: (workspaceId: string) =>
      requestJson<JuggleWorkSkillWorkspacePolicy>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/skill-policy`, { token, hostToken }),
    setSkillPolicy: (workspaceId: string, disabledSkillNames: string[]) =>
      requestJson<JuggleWorkSkillWorkspacePolicy>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/skill-policy`, {
        token, hostToken, method: "PUT", body: { disabledSkillNames },
      }),
    getSkill: (workspaceId: string, name: string, options?: { includeGlobal?: boolean }) => {
      const query = options?.includeGlobal ? "?includeGlobal=true" : "";
      return requestJson<JuggleWorkSkillContent>(
        baseUrl,
        `/workspace/${workspaceId}/skills/${encodeURIComponent(name)}${query}`,
        { token, hostToken },
      );
    },
    getSkillDetail: (workspaceId: string, input: { path: string; scope: "global" }) => {
      const query = new URLSearchParams({ scope: input.scope, path: input.path });
      return requestJson<JuggleWorkSkillDetail>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/skills/detail?${query.toString()}`,
        { token, hostToken },
      );
    },
    upsertSkill: (workspaceId: string, payload: { name: string; content: string; description?: string }) =>
      requestJson<JuggleWorkSkillItem>(baseUrl, `/workspace/${workspaceId}/skills`, {
        token,
        hostToken,
        method: "POST",
        body: payload,
      }),
    /**
     * 删除技能
     * @param workspaceId 工作区 ID
     * @param name 技能名
     * @param options.scope 作用域，`global` 删除全局技能目录下的技能，缺省为工作区
     */
    deleteSkill: (workspaceId: string, name: string, options?: { scope?: "project" | "global" }) => {
      const query = options?.scope === "global" ? "?scope=global" : "";
      return requestJson<{ path: string }>(
        baseUrl,
        `/workspace/${workspaceId}/skills/${encodeURIComponent(name)}${query}`,
        {
          token,
          hostToken,
          method: "DELETE",
        },
      );
    },
    listMcp: (workspaceId: string) =>
      requestJson<{ items: JuggleWorkMcpItem[]; engineSync?: JuggleWorkMcpEngineSync | null }>(
        baseUrl,
        `/workspace/${workspaceId}/mcp`,
        { token, hostToken },
      ),
    getJuggleWorkCloudMcpHealth: (
      workspaceId: string,
      providerModel?: JuggleWorkCloudMcpProviderModelContext,
      options?: { probe?: boolean },
    ) => {
      const query = new URLSearchParams();
      if (providerModel?.provider.trim() && providerModel.model.trim()) {
        query.set("provider", providerModel.provider.trim());
        query.set("model", providerModel.model.trim());
      }
      // probe=1 verifies the Cloud endpoint directly from the JuggleWork server
      // (initialize + tools/list), independent of the engine's own connection.
      if (options?.probe) query.set("probe", "1");
      const suffix = query.size ? `?${query.toString()}` : "";
      return requestJson<JuggleWorkCloudMcpHealth>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/mcp/jugglework-cloud/health${suffix}`,
        { token, hostToken, timeoutMs: options?.probe ? timeouts.cloudMcpProbeHealth : timeouts.cloudMcpHealth },
      );
    },
    /**
     * 读取该工作区稳定的 workspaceKey（由 JuggleWork 服务端生成并持久化）。
     *
     * TIPS：不在客户端派生——同一工作区在多个窗口里必须拿到同一个键，否则云端
     * 会把它们当成不同工作区，策略与令牌都会分叉。
     */
    getCloudMcpWorkspaceKey: (workspaceId: string) =>
      requestJson<JuggleWorkCloudMcpWorkspaceKey>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/mcp/jugglework-cloud/workspace-key`,
        { token, hostToken },
      ),
    reconcileJuggleWorkCloudMcp: (workspaceId: string, payload: JuggleWorkCloudMcpReconcilePayload) =>
      requestJson<JuggleWorkCloudMcpHealth>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/mcp/jugglework-cloud/reconcile`,
        {
          token,
          hostToken,
          method: "POST",
          body: payload,
          timeoutMs: timeouts.cloudMcpReconcile,
        },
      ),
    refreshJuggleWorkCloudMcpEngine: (
      workspaceId: string,
      payload?: { provider?: string; model?: string; trigger?: string },
    ) =>
      requestJson<JuggleWorkCloudMcpEngineRefreshResult>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/mcp/jugglework-cloud/engine-refresh`,
        {
          token,
          hostToken,
          method: "POST",
          body: payload ?? {},
          timeoutMs: timeouts.cloudMcpReconcile,
        },
      ),
    runAgentContextDiagnostics: async (
      workspaceId: string,
      input: AgentContextDiagnosticsRequest,
    ): Promise<AgentContextDiagnosticsReport> => {
      const body = agentContextDiagnosticsRequestSchema.parse(input);
      const payload = await requestAgentContextDiagnosticsJson(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/diagnostics/agent-context`,
        {
          token,
          hostToken,
          body,
          timeoutMs: timeouts.diagnostics,
        },
      );
      return agentContextDiagnosticsReportSchema.parse(payload);
    },
    addMcp: (workspaceId: string, payload: {
      name: string;
      config: Record<string, unknown>;
      preserveEnabled?: boolean;
      mergeExisting?: boolean;
      expectedCommand?: string[];
      expectedEnabled?: boolean;
      expectedType?: string;
    }) =>
      requestJson<{ items: JuggleWorkMcpItem[] }>(baseUrl, `/workspace/${workspaceId}/mcp`, {
        token,
        hostToken,
        method: "POST",
        body: payload,
      }),
    removeMcp: (workspaceId: string, name: string) =>
      requestJson<{ items: JuggleWorkMcpItem[] }>(baseUrl, `/workspace/${workspaceId}/mcp/${encodeURIComponent(name)}`, {
        token,
        hostToken,
        method: "DELETE",
      }),
    setMcpEnabled: (workspaceId: string, name: string, enabled: boolean) =>
      requestJson<{ items: JuggleWorkMcpItem[] }>(
        baseUrl,
        `/workspace/${workspaceId}/mcp/${encodeURIComponent(name)}/enabled`,
        {
          token,
          hostToken,
          method: "POST",
          body: { enabled },
        },
      ),
    getMcpToolPolicy: (workspaceId: string) =>
      requestJson<{ workspaceId: string; disabledServerNames: string[]; revision: number; updatedAt: number | null; enforcementReady: boolean; toolPrefixes: string[] }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/mcp-tool-policy`,
        { token, hostToken },
      ),
    setMcpToolPolicy: (workspaceId: string, disabledServerNames: string[]) =>
      requestJson<{ workspaceId: string; disabledServerNames: string[]; revision: number; updatedAt: number | null }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/mcp-tool-policy`,
        { token, hostToken, method: "PUT", body: { disabledServerNames } },
      ),

    logoutMcpAuth: (workspaceId: string, name: string) =>
      requestJson<{ ok: true }>(baseUrl, `/workspace/${workspaceId}/mcp/${encodeURIComponent(name)}/auth`, {
        token,
        hostToken,
        method: "DELETE",
      }),

    listCommands: (workspaceId: string, scope: "workspace" | "global" = "workspace") =>
      requestJson<{ items: JuggleWorkCommandItem[] }>(
        baseUrl,
        `/workspace/${workspaceId}/commands?scope=${scope}`,
        { token, hostToken },
      ),
    listAudit: (workspaceId: string, limit = 50) =>
      requestJson<{ items: JuggleWorkAuditEntry[] }>(
        baseUrl,
        `/workspace/${workspaceId}/audit?limit=${limit}`,
        { token, hostToken },
      ),
    upsertCommand: (
      workspaceId: string,
      payload: { name: string; description?: string; template: string; agent?: string; model?: string | null; subtask?: boolean },
    ) =>
      requestJson<{ items: JuggleWorkCommandItem[] }>(baseUrl, `/workspace/${workspaceId}/commands`, {
        token,
        hostToken,
        method: "POST",
        body: payload,
      }),
    deleteCommand: (workspaceId: string, name: string) =>
      requestJson<{ ok: boolean }>(baseUrl, `/workspace/${workspaceId}/commands/${encodeURIComponent(name)}`, {
        token,
        hostToken,
        method: "DELETE",
      }),
    uploadInbox: async (workspaceId: string, file: File, options?: { path?: string }) => {
      const id = workspaceId.trim();
      if (!id) throw new Error("workspaceId is required");
      if (!file) throw new Error("file is required");
      const form = new FormData();
      form.append("file", file);
      if (options?.path?.trim()) {
        form.append("path", options.path.trim());
      }

      const result = await requestMultipartRaw(baseUrl, `/workspace/${encodeURIComponent(id)}/inbox`, {
        token,
        hostToken,
        method: "POST",
        body: form,
        timeoutMs: timeouts.binary,
      });

      if (!result.ok) {
        let message = result.text.trim();
        try {
          const json = message ? JSON.parse(message) : null;
          if (json && typeof json.message === "string") {
            message = json.message;
          }
        } catch {
          // ignore
        }
        throw new JuggleWorkServerError(
          result.status,
          "request_failed",
          message || "Shared folder upload failed",
        );
      }

      const body = result.text.trim();
      if (body) {
        try {
          const parsed = JSON.parse(body) as Partial<JuggleWorkInboxUploadResult>;
          if (typeof parsed.path === "string" && parsed.path.trim()) {
            return {
              ok: parsed.ok ?? true,
              path: parsed.path.trim(),
              bytes: typeof parsed.bytes === "number" ? parsed.bytes : file.size,
            } satisfies JuggleWorkInboxUploadResult;
          }
        } catch {
          // ignore invalid JSON and fall back
        }
      }

      return {
        ok: true,
        path: options?.path?.trim() || file.name,
        bytes: file.size,
      } satisfies JuggleWorkInboxUploadResult;
    },

    listInbox: (workspaceId: string) =>
      requestJson<JuggleWorkInboxList>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/inbox`, {
        token,
        hostToken,
      }),

    downloadInboxItem: (workspaceId: string, inboxId: string) =>
      requestBinary(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/inbox/${encodeURIComponent(inboxId)}`,
        { token, hostToken, timeoutMs: timeouts.binary },
      ),

    motionReferenceCreate: async (input: { url: string } | File, signal?: AbortSignal) => {
      if ("url" in input) {
        return requestJson<{ id: string }>(baseUrl, "/motion-reference", {
          token, hostToken, method: "POST", body: input, signal, cancellable: true,
        });
      }
      // Send the file directly. The desktop IPC fetch only serializes text and multipart bodies.
      const response = await fetchWithTimeout(resolveNativeFetch(), `${baseUrl}/motion-reference`, {
        method: "POST", headers: buildAuthHeaders(token, hostToken, { "Content-Type": "application/octet-stream" }),
        body: input, signal,
      }, 90_000);
      return readJsonResponse<{ id: string }>(response);
    },
    motionReferenceList: (signal?: AbortSignal) =>
      requestJson<{ jobs: MotionReferenceJob[] }>(baseUrl, "/motion-reference", { token, hostToken, signal, cancellable: true }),
    motionReferenceGet: (id: string, signal?: AbortSignal) =>
      requestJson<MotionReferenceJob>(baseUrl, motionReferencePath(id), { token, hostToken, signal, cancellable: true }),
    motionReferenceCancel: (id: string, signal?: AbortSignal) =>
      requestJson<unknown>(baseUrl, motionReferencePath(id), { token, hostToken, signal, cancellable: true, method: "DELETE" }),
    motionReferenceSaveCuts: (id: string, body: { revision: number; cuts: number[] }, signal?: AbortSignal) =>
      requestJson<MotionReferenceJob>(baseUrl, `${motionReferencePath(id)}/cuts`, {
        token, hostToken, signal, cancellable: true, method: "POST", body,
      }),
    motionReferenceMedia: async (id: string, name: string, signal?: AbortSignal) => {
      if (!name || name === "." || name === ".." || /[/\\]/.test(name)) throw new Error("无效的参考媒体名称。");
      const response = await fetchWithTimeout(resolveNativeFetch(),
        `${baseUrl}${motionReferencePath(id)}/media?name=${encodeURIComponent(name)}`, {
          headers: buildAuthHeaders(token, hostToken), signal,
        }, timeouts.binary);
      if (!response.ok) await readJsonResponse<never>(response);
      return response.blob();
    },
    motionAssets: (id: string, scope?: string) => requestJson<{paths:string[]}>(baseUrl, `/workspace/${encodeURIComponent(id)}/motion/assets${scope ? "?project=" + encodeURIComponent(scope) : ""}`, {token,hostToken}),
    motionBlob: async (id:string, path:string, scope?: string) => {
      const response = await requestBinary(baseUrl, `/workspace/${encodeURIComponent(id)}/motion/assets?path=${encodeURIComponent(path)}${scope ? "&project=" + encodeURIComponent(scope) : ""}`, {token,hostToken,timeoutMs:60000});
      return new Blob([response.data], {type:response.contentType || 'application/octet-stream'});
    },
    motionImportAnimation: async (id: string, path: string, sha256: string, scope?: string) => {
      try {
        const result = await requestJson<{ path: string }>(baseUrl,
          `/workspace/${encodeURIComponent(id)}/motion/assets/animation${scope ? "?project=" + encodeURIComponent(scope) : ""}`,
          { token, hostToken, method: "POST", body: { path, sha256 }, timeoutMs: 90000 });
        return result.path;
      } catch (error) {
        // Older embedded servers lack this route. Never bypass validation failures.
        if (error instanceof JuggleWorkServerError && (error.status === 404 || error.status === 501)) return undefined;
        throw error;
      }
    },
    motionImport: async (id:string, file:File, scope?: string):Promise<string> => {
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      if (file.size > 64*1024*1024) throw Error('单个素材不能超过 64 MiB');
      const result = await requestMultipartRaw(baseUrl, `/workspace/${encodeURIComponent(id)}/motion/assets?ext=${encodeURIComponent(ext)}${scope ? "&project=" + encodeURIComponent(scope) : ""}`, {token,hostToken,body:file,timeoutMs:90000});
      if (!result.ok) throw Error('导入失败，请检查素材格式与工程权限');
      return JSON.parse(result.text).path;
    },
    motionProject: (id: string, command?: MotionCommand, scope?: string) => requestJson<unknown>(baseUrl,
      `/workspace/${encodeURIComponent(id)}/motion${command ? '/edit' : ''}${scope ? "?project=" + encodeURIComponent(scope) : ""}`,
      { token, hostToken, ...(command ? { method: 'POST' as const, body: command } : {}) }),
    motionExport: (id: string, command?: { action: 'start' | 'cancel'; revision: number; projectId: string }, scope?: string) =>
      requestJson<{ job: MotionExportJob | null; outputs?: {path:string; revision:number; bytes:number}[] }>(baseUrl, `/workspace/${encodeURIComponent(id)}/motion/export${scope ? "?project=" + encodeURIComponent(scope) : ""}`,
        { token, hostToken, ...(command ? {method: 'POST' as const, body: command} : {}) }),
    readWorkspaceFile: (workspaceId: string, path: string) =>
      requestJson<JuggleWorkWorkspaceFileContent>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/files/content?path=${encodeURIComponent(path)}`,
        { token, hostToken },
      ),

    statWorkspaceFile: (workspaceId: string, path: string) =>
      requestJson<JuggleWorkWorkspaceFileStat>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/files/stat?path=${encodeURIComponent(path)}`,
        { token, hostToken },
      ),

    writeWorkspaceFile: (
      workspaceId: string,
      payload: { path: string; content: string; baseUpdatedAt?: number | null; force?: boolean },
    ) =>
      requestJson<JuggleWorkWorkspaceFileWriteResult>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/files/content`,
        {
          token,
          hostToken,
          method: "POST",
          body: payload,
        },
      ),

    deleteWorkspaceFiles: async (
      workspaceId: string,
      files: Array<{ path: string; recursive?: boolean }>,
    ): Promise<JuggleWorkWorkspaceFileDeleteResult[]> => {
      if (files.length === 0) return [];
      const created = await requestJson<{ session: { id: string } }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/files/sessions`,
        { token, hostToken, method: "POST", body: { write: true } },
      );
      const sessionId = created.session.id;
      try {
        const result = await requestJson<{ items: Array<{ ok?: boolean; path?: string; code?: string }> }>(
          baseUrl,
          `/files/sessions/${encodeURIComponent(sessionId)}/ops`,
          {
            token,
            hostToken,
            method: "POST",
            body: {
              operations: files.map((file) => ({
                type: "delete",
                path: file.path,
                recursive: file.recursive === true,
              })),
            },
          },
        );
        return result.items.map((item, index) => ({
          ok: item.ok === true,
          path: typeof item.path === "string" ? item.path : files[index]?.path ?? "",
          ...(typeof item.code === "string" ? { code: item.code } : {}),
        }));
      } finally {
        await requestJson<{ ok: boolean }>(baseUrl, `/files/sessions/${encodeURIComponent(sessionId)}`, {
          token,
          hostToken,
          method: "DELETE",
        }).catch(() => undefined);
      }
    },

    writeWorkspaceBinaryFile: (
      workspaceId: string,
      payload: { path: string; data: ArrayBuffer; baseUpdatedAt?: number | null; force?: boolean },
    ) =>
      requestJson<JuggleWorkWorkspaceFileWriteResult>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/files/raw`,
        {
          token,
          hostToken,
          method: "POST",
          body: {
            path: payload.path,
            dataBase64: arrayBufferToBase64(payload.data),
            baseUpdatedAt: payload.baseUpdatedAt,
            force: payload.force,
          },
        },
      ),

    downloadWorkspaceFile: (workspaceId: string, path: string) =>
      requestBinary(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/files/raw?path=${encodeURIComponent(path)}`,
        { token, hostToken, timeoutMs: timeouts.binary },
      ),

    listArtifacts: (workspaceId: string) =>
      requestJson<JuggleWorkArtifactList>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/artifacts`, {
        token,
        hostToken,
      }),

    /** 查询本机 Word 编辑资源，不触发引擎启动。 */
    officeCapabilities: (workspaceId: string) => requestJson<OfficeCapabilities>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/office/capabilities`, { token, hostToken }),
    /** 云文档：一次获取会话所有轮次汇总，不包含逐块正文。 */
    cloudDocsSessionChanges: (workspaceId: string, sessionId: string) => requestJson<{ turns: Array<{ messageId: string; documents: Array<{ tenantId: string; workspaceId: string; docId: string; title: string; replaced: number; inserted: number; deleted: number }>; undone: boolean }> }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/cloud-docs/session-changes?sessionId=${encodeURIComponent(sessionId)}`, { token, hostToken }),
    /** 云文档：按用户 messageId 查询所属轮次的变更汇总。 */
    cloudDocsChanges: (workspaceId: string, sessionId: string, messageId: string) => requestJson<{ documents: Array<{ tenantId: string; workspaceId: string; docId: string; title: string; replaced: number; inserted: number; deleted: number }>; changes: Array<{ workspaceId: string; docId: string; blockId: string; before?: string; after?: string; blocks: Array<{ blockId: string }> }>; undone: boolean }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/cloud-docs/changes?sessionId=${encodeURIComponent(sessionId)}&messageId=${encodeURIComponent(messageId)}`, { token, hostToken }),
    /** 原生能力：会话内所有待确认/已执行的写操作提案。 */
    nativeActionProposals: (workspaceId: string, sessionId: string) => requestJson<{ items: NativeActionProposalView[] }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/native-actions/proposals?sessionId=${encodeURIComponent(sessionId)}`, { token, hostToken }),
    /** 原生能力：host 凭据领取一次性提案；返回冻结的执行参数。 */
    nativeActionClaim: (workspaceId: string, sessionId: string, proposalId: string) => requestJson<{ proposal: NativeActionProposalView; scope: { baseUrl: string; userId: string; organizationId: string }; execution: Record<string, unknown> }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/native-actions/proposals/${encodeURIComponent(proposalId)}/claim`, { hostToken, method: "POST", body: { sessionId } }),
    nativeActionCancel: (workspaceId: string, sessionId: string, proposalId: string) => requestJson<NativeActionProposalView>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/native-actions/proposals/${encodeURIComponent(proposalId)}/cancel`, { hostToken, method: "POST", body: { sessionId } }),
    nativeActionComplete: (workspaceId: string, sessionId: string, proposalId: string, steps: NativeActionProposalView["steps"]) => requestJson<NativeActionProposalView>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/native-actions/proposals/${encodeURIComponent(proposalId)}/complete`, { hostToken, method: "POST", body: { sessionId, steps } }),
    /** 云文档：只撤销指定 messageId 的写入，已变化的块跳过。 */
    cloudDocsUndo: (workspaceId: string, sessionId: string, messageId: string) => requestJson<{ restored: number; conflicts: number }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/cloud-docs/undo`, { token, hostToken, method: "POST", body: { sessionId, messageId } }),
    /** 发送或入队前核对固定引用，不重读当前光标。 */
    validateOfficeSelections: (workspaceId: string, sessionId: string, referenceIds: string[]) => requestJson<{ ok: boolean }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/office/selection-references/validate`, { token, hostToken, method: "POST", body: { sessionId, referenceIds } }),
    /** 只释放未发送登记，已接收任务持有独立快照。 */
    releaseOfficeSelections: (workspaceId: string, sessionId: string, referenceIds: string[]) => requestJson<{ ok: boolean }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/office/selection-references/release`, { token, hostToken, method: "POST", body: { sessionId, referenceIds } }),
    /** 打开页面编辑会话，模型就绪由后续状态查询确认。 */
    openOfficeDocument: (workspaceId: string, sessionId: string, path: string) => requestJson<{ document: OfficeDocumentSession; created: boolean }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/office/open`, { token, hostToken, method: "POST", body: { sessionId, path } }),
    /** 查询指定文档及实际模型状态。 */
    getOfficeDocument: (workspaceId: string, documentId: string) => requestJson<{ document: OfficeDocumentSession }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/office/${encodeURIComponent(documentId)}`, { token, hostToken }),
    /** 读取所属聊天的当前文档，不借用其他聊天焦点。 */
    currentOfficeDocument: (workspaceId: string, sessionId: string) => requestJson<{ document: OfficeDocumentSession | null }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/office/current?sessionId=${encodeURIComponent(sessionId)}`, { token, hostToken }),
    /** 查找已打开的文件，不切换文档焦点或建立新模型。 */
    findOfficeDocument: (workspaceId: string, sessionId: string, path: string) => requestJson<{ document: OfficeDocumentSession | null }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/office/by-path?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(path)}`, { token, hostToken }),
    /** 保存模型绑定的原文件，不允许另传文件路径。 */
    saveOfficeDocument: (workspaceId: string, documentId: string) => requestJson<{ document: OfficeDocumentSession }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/office/${encodeURIComponent(documentId)}/save`, { token, hostToken, method: "POST", body: {} }),
    /** 按用户的保存、放弃或取消决定关闭模型。 */
    closeOfficeDocument: (workspaceId: string, documentId: string, decision: "save" | "discard" | "cancel") => requestJson<{ document: OfficeDocumentSession }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/office/${encodeURIComponent(documentId)}/close`, { token, hostToken, method: "POST", body: { decision } }),
    /** 文件复制、附件或外部打开前完成模型保存。 */
    prepareOfficeFile: (workspaceId: string, sessionId: string, path: string, external = false) => requestJson<{ ok: boolean; document?: OfficeDocumentSession | null }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/office/prepare-file`, { token, hostToken, method: "POST", body: { sessionId, path, external } }),
    /** 用户确认外部已保存关闭后，重新导入原路径并建立新模型。 */
    reopenOfficeDocument: (workspaceId: string, sessionId: string, path: string) => requestJson<{ document: OfficeDocumentSession }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/office/reopen`, { token, hostToken, method: "POST", body: { sessionId, path } }),

    /** 查询服务端记录的轮次交付，历史快照与文件当前状态分别返回。 */
    listFileDeliveries: (workspaceId: string, sessionId: string) =>
      requestJson<SessionFileArtifacts>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/file-deliveries`, { token, hostToken }),

    /** 引擎空闲时恢复交付确认，不执行生成命令。 */
    syncFileDeliveries: (workspaceId: string, sessionId: string) =>
      requestJson<SessionFileArtifacts>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/file-deliveries/sync`, { token, hostToken, method: "POST" }),

    /** 仅重试指定轮次的保存及文件校验。 */
    retryFileDelivery: (workspaceId: string, sessionId: string, turnId: string) =>
      requestJson<SessionFileArtifacts>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/file-deliveries/retry`, { token, hostToken, method: "POST", body: { turnId } }),

    resolveArtifacts: (
      workspaceId: string,
      targets: Array<{
        kind: "file" | "url";
        value: string;
        name?: string;
        preview?: string;
        confidence?: number;
        reason?: string;
      }>,
    ) =>
      requestJson<{ items: JuggleWorkResolvedArtifactTarget[] }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/artifacts/resolve`,
        { token, hostToken, method: "POST", body: { targets } },
      ),

    downloadArtifact: (workspaceId: string, artifactId: string) =>
      requestBinary(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}`,
        { token, hostToken, timeoutMs: timeouts.binary },
      ),

    // User-level env vars (host-auth only — desktop shell is the sole caller).
    // See apps/server/src/env-file.ts and apps/app/pr/environment-variables.md.
    listUserEnvKeys: () =>
      requestJson<{ keys: string[] }>(
        baseUrl,
        "/env/keys",
        { token, hostToken, timeoutMs: timeouts.config },
      ),

    getUserEnvStatus: (runtimeKey?: string | null) => {
      const params = new URLSearchParams();
      if (runtimeKey?.trim()) params.set("runtimeKey", runtimeKey.trim());
      const query = params.size ? `?${params.toString()}` : "";
      return requestJson<{ runtimeKey: string; pendingChanges: boolean }>(
        baseUrl,
        `/env/status${query}`,
        { token, hostToken, timeoutMs: timeouts.config },
      );
    },

    setUserEnvPendingChanges: (pendingChanges: boolean, runtimeKey?: string | null) =>
      requestJson<{ runtimeKey: string; pendingChanges: boolean }>(baseUrl, "/env/status", {
        token,
        hostToken,
        method: "PUT",
        body: { pendingChanges, runtimeKey: runtimeKey?.trim() || undefined },
        timeoutMs: timeouts.config,
      }),

    listUserEnv: () =>
      requestJson<{ items: JuggleWorkUserEnvItem[] }>(
        baseUrl,
        "/env?includeValues=false",
        { token, hostToken, timeoutMs: timeouts.config },
      ),

    getUserEnv: (key: string) =>
      requestJson<{ item: JuggleWorkUserEnvItem & { value: string } }>(
        baseUrl,
        `/env/${encodeURIComponent(key)}`,
        { token, hostToken, timeoutMs: timeouts.config },
      ),

    upsertUserEnv: (entries: Array<{ key: string; value: string }>) =>
      requestJson<{ ok: true; count: number }>(baseUrl, "/env", {
        token,
        hostToken,
        method: "PUT",
        body: { entries },
        timeoutMs: timeouts.config,
      }),

    deleteUserEnv: (key: string) =>
      requestJson<{ ok: true }>(baseUrl, `/env/${encodeURIComponent(key)}`, {
        token,
        hostToken,
        method: "DELETE",
        timeoutMs: timeouts.config,
      }),

    setCloudProviderMirror: (workspaceId: string, cloudProviderId: string, organizationId: string, value: string) =>
      requestJson<{ ok: true; mirror: { workspaceId?: string; organizationId: string; cloudProviderId: string; key: string } }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/cloud-provider-mirror/${encodeURIComponent(cloudProviderId)}`,
        { token, hostToken, method: "PUT", body: { organizationId, value }, timeoutMs: timeouts.config },
      ),

    removeCloudProviderMirror: (workspaceId: string, cloudProviderId: string) =>
      requestJson<{ ok: true }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/cloud-provider-mirror/${encodeURIComponent(cloudProviderId)}`,
        { token, hostToken, method: "DELETE", timeoutMs: timeouts.config },
      ),

    createVoiceRealtimeSession: (payload?: {
      purpose?: "assistant" | "dictation";
      model?: string;
      sessionContext?: string;
    }) =>
      requestJson<{
        ok: true;
        clientSecret: string;
        expiresAt: number | null;
        model: string;
        transcriptionModel: string;
        tools: string[];
        source?: string;
      }>(baseUrl, "/voice/realtime/session", {
        token,
        hostToken,
        method: "POST",
        body: payload ?? {},
        timeoutMs: timeouts.config,
      }),

    getVoiceRealtimeStatus: () =>
      requestJson<{
        configured: boolean;
        source: "jugglework-models" | "openai" | null;
      }>(baseUrl, "/voice/realtime/status", {
        token,
        hostToken,
        timeoutMs: timeouts.config,
      }),
  };
}

export type JuggleWorkServerClient = ReturnType<typeof createJuggleWorkServerClient>;
