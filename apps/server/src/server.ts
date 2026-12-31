import { normalizeCloudDocPromptParts } from "./cloud-docs/prompt.js";
import { readFile, realpath, writeFile, rm, stat } from "node:fs/promises";
import { statSync } from "node:fs";
import { createHash } from "node:crypto";
import { createSessionCreationLedger } from "./session-create-idempotency.js";
import { filterRemovedGlobalProviders } from "./local-provider-catalog.js";
import { hasCurrentRunFinalResponse } from "./session-completion-evidence.js";
import { isUsageLimitError, latestAssistantError, persistentSessionTokens, retryableGoalFailure } from "./goal-usage-limit.js";
import { persistServerWorkspaceState } from "./routes/workspaces.js";
import { homedir, hostname } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import { isSupportedWorkspaceTextFilePath } from "@jugglework/types/file-window";
import { getOfficeDocumentKind } from "@jugglework/types/office";
import type { ApprovalRequest, AuditEntry, Capabilities, ServerConfig, WorkspaceInfo, Actor, ReloadReason, ReloadTrigger, TokenScope } from "./types.js";
import { agentContextDiagnosticsRequestSchema } from "./agent-context-diagnostics-schema.js";
import { ApprovalService } from "./approvals.js";
import { addPlugin, listPlugins, normalizePluginSpec, removePlugin } from "./plugins.js";
import { readPluginWorkspacePolicy } from "./plugin-workspace-policy.js";
import { sanitizePortableOpencodeConfig } from "./portable-opencode.js";
import {
  addMcp,
  listMcp,
  McpConfigChangedError,
  removeMcp,
  resolveGlobalOpenCodeConfigPath,
  setMcpEnabled,
} from "./mcp.js";
import { exportExtensions } from "./extensions-export.js";
import { deleteSkill, globalSkillDirs, listSkills, readSkillDetail, upsertSkill } from "./skills.js";
import { checkSkillWorkspacePolicy, readSkillWorkspacePolicy, writeSkillWorkspacePolicy } from "./skill-workspace-policy.js";
import { deleteCommand, listCommands, repairCommands, upsertCommand } from "./commands.js";
import { ApiError, formatError } from "./errors.js";
import { admitOpencodePrompt } from "./opencode-admission.js";
import { bindV2Workspace, type V2WorkspaceOptions } from "./opencode-v2-workspace.js";
import { workspaceInboxRoutes } from "./routes/workspace-inbox.js";
import { readJsoncFile, updateJsoncTopLevel, writeJsoncFile } from "./jsonc.js";
import { recordAudit, readAuditEntries, readLastAudit } from "./audit.js";
import { ReloadEventStore } from "./events.js";
import { computeReloadFingerprint } from "./reload-fingerprint.js";
import { startReloadWatchers } from "./reload-watcher.js";
import { opencodeConfigPath, juggleworkConfigPath, projectCommandsDir, projectSkillsDir } from "./workspace-files.js";
import { ensureDir, exists, hashToken, shortId } from "./utils.js";
import { defaultWorkspaceJuggleWorkConfig, ensureWorkspaceFiles, readRawOpencodeConfig } from "./workspace-init.js";
import { sanitizeCommandName, validateMcpName } from "./validators.js";
import { TokenService } from "./tokens.js";
import { EnvService } from "./env-file.js";
import {
  createHostMarketplacePluginRegistry,
  hostMarketplacePluginRegistryOptions,
  type HostMarketplaceMutationContext,
  type HostMarketplacePackage,
  type HostMarketplacePluginRegistry,
  type HostMarketplaceScope,
} from "./host-marketplace-plugins.js";
import {
  normalizeResourceSnapshot,
  readDesktopCloudSyncState,
  readWorkspaceCloudImports,
  syncDesktopCloudResources,
} from "./desktop-cloud-sync.js";
import {
  buildCloudPluginDeliveryPlan,
  hasLocalMaterialization,
  installCloudPlugin,
  readCloudPluginResolved,
  readInstalledCloudPlugins,
  removeCloudPlugin,
  type CloudPluginEngineMutation,
  type CloudPluginResolved,
} from "./cloud-plugins.js";
import { withPluginOwnershipLock } from "./plugin-ownership-lock.js";
import {
  createHostMarketplaceMigrationCoordinator,
  type HostMarketplaceMigrationCommitInput,
  type HostMarketplaceMigrationCoordinator,
} from "./host-marketplace-migration.js";
import { resolveClaudePluginBundle } from "./claude-plugin-bundle.js";
import {
  applyMaterializedBlueprintSessions,
  normalizeBlueprintSessionTemplates,
  readMaterializedBlueprintSessions,
  sanitizeJuggleWorkTemplateConfig,
} from "./blueprint-sessions.js";
import { resolveWorkspaceOpencodeConnection } from "./opencode-connection.js";
import { seedOpencodeSessionMessages } from "./opencode-db.js";
import { listPortableFiles } from "./portable-files.js";
import {
  buildWorkspaceImportPreview,
  normalizeWorkspaceImportPayload,
  publicWorkspaceImportPreview,
  summarizeWorkspaceImportApplied,
  summarizeWorkspaceImportPreview,
  type WorkspaceImportPlan,
  workspaceImportPreviewApprovalPaths,
} from "./workspace-import-preview.js";
import {
  collectWorkspaceExportWarnings,
  stripSensitiveWorkspaceExportData,
  type WorkspaceExportSensitiveMode,
} from "./workspace-export-safety.js";
import { serve, type ServeResult } from "./serve-node.js";
import { externalFetch, loopbackFetch } from "./server-fetch.js";
import { createWorkspaceEngineWarmup } from "./workspace-engine-warmup.js";
import { registerCoreRoutes } from "./routes/core.js";
import { registerFileRoutes, resolveWorkspaceArtifactTargets, normalizeWorkspaceRelativePath } from "./routes/files.js";
import { OfficeEngine } from "./office/engine.js";
import { OfficeDocuments } from "./office/documents.js";
import { assertOfficeFileEditable } from "./office/file-compatibility.js";
import { prepareOfficePageSave, readOfficePageSelection, readOfficePageText } from "./office/page-bridge.js";
import { LocalOfficeFiles } from "./office/local-files.js";
import { ensureFileAssistantWorkspace, ensureFileAssistantFileWorkspace } from "./office/file-assistant-workspace.js";
import { registerLocalOfficeRoutes } from "./routes/office-local-files.js";
import { registerOfficeRoutes } from "./routes/office.js";
import { registerCloudDocsRoutes } from "./routes/cloud-docs.js";
import { requestCloudDocsViaDesktop } from "./cloud-docs/bridge.js";
import { CloudDocsService } from "./cloud-docs/service.js";
import { CloudDocTurns } from "./cloud-docs/turns.js";
import { requestNativeActionViaDesktop } from "./native-actions/bridge.js";
import { createExclusiveV2Prepare, type ExclusiveV2Prepare, type ExclusiveV2PrepareOptions } from "./native-actions/exclusive-v2-prepare.js";
import { NativeActionsService } from "./native-actions/service.js";
import { NativeActionTurns } from "./native-actions/turns.js";
import type { NativeActionScope } from "./native-actions/schema.js";
import { registerNativeActionRoutes } from "./routes/native-actions.js";
import { openRuntimeSqliteDatabase, runtimeDbPath, runtimeStorageDir } from "./runtime-db.js";
import { automationSqliteAdapter } from "./automation/sqlite.js";
import { HyperFramesProjectStore, type ProjectScope } from "./hyperframes/project-store.js";
import { allowsHyperFramesChat, hyperFramesChatPath, hyperFramesStudioPath, hyperFramesSyncHistoryPath, registerHyperFramesChat, type HyperFramesRenderer } from "./routes/hyperframes-chat.js";
import { FileDeliveryService } from "./artifacts/delivery.js";
import { registerFileDeliveryRoutes } from "./routes/file-deliveries.js";
import { registerOperationRoutes } from "./routes/operations.js";
import { addRoute, matchRoute, type AuthMode, type RequestContext, type Route } from "./routes/registry.js";
import { parseSessionCreateTitle, registerSessionRoutes, type StartGoalRunInternally } from "./routes/sessions.js";
import type { VerifiedWorkspaceOptions } from "./opencode-v2-verified-workspace.js";
import { createSessionPendingOperationStore, type SessionPendingOperationStore } from "./session-pending-operations.js";
import { createSessionModelPreferenceStore, type SessionModelPreferenceStore } from "./session-model-preferences.js";
import { createGoalStore, type GoalStore } from "./goal-store.js";
import { createGoalCoordinator, type GoalCoordinator } from "./goal-coordinator.js";
import { createSessionPendingOperationPump, type SessionPendingOperationPump } from "./session-pending-operation-pump.js";
import { createSessionRunJournal } from "./session-run-journal.js";
import { readInteractionSnapshot, registerInteractionRoutes } from "./routes/interactions.js";
import { registerSessionPermissionRoutes } from "./routes/session-permissions.js";
import { registerWorkspaceRoutes } from "./routes/workspaces.js";
import { registerMotionReferenceRoutes } from "./routes/motion-reference.js";
import { registerDesignRoutes } from "./routes/designs.js";
import { createDesignPlan, reviseDesign } from "./design-plan.js";
import { isLocalReferenceServer, ReferenceJobs } from "./motion-reference/jobs.js";
import { analyzeReference, type ReferenceMediaTools } from "./motion-reference/analyze.js";
import { registerReviewRoutes, registerReviewWorkflowRoutes } from "./routes/reviews.js";
import { registerCloudMcpRoutes } from "./routes/cloud-mcp.js";
import { registerWorkflows } from "./workflows/routes.js";
import { registerAutomationRoutes } from "./routes/automations.js";
import { registerToonflowRoutes } from "./routes/toonflow.js";
import { registerProviderAuthRoutes } from "./routes/provider-auth.js";
import {
  applyMcpWorkspacePolicyToPrompt,
  automationDisabledMcpServerNames,
  checkMcpWorkspaceToolPolicy,
  compileWorkspaceMcpToolPrefixes,
  findWorkspaceByDirectory,
  hasNonRetryableToolFailureSince,
  listWorkspaceMcpServerNames,
  migrateLegacyDisabledRuntimeMcps,
  readMcpWorkspaceToolPolicy,
  writeMcpWorkspaceToolPolicy,
} from "./mcp-workspace-tool-policy.js";
import { AutomationRepository } from "./automation/repository.js";
import { SessionPermissionModeStore } from "./session-permission-mode-store.js";
import { SessionResponseLanguageStore } from "./session-response-language-store.js";
import { ImageGenerationRepository, MediaGenerationRepository } from "./media-generation/repository.js";
import { ToonflowImageRuntime } from "./media-generation/image-runtime.js";
import { filterVideoSubmissionEligibleModels, MediaGenerationService, videoSubmissionAllowed } from "./media-generation/service.js";
import { MediaGenerationWorker } from "./media-generation/worker.js";
import { ReviewReadService } from "./reviews/service.js";
import { ReviewWorkflow, REVIEW_ANALYSIS_SYSTEM } from "./reviews/workflow.js";
import { loadReviewRepositoryContext } from "./reviews/repository-context.js";
import { prepareCodeReviewWorkspace } from "./reviews/review-workspace.js";
import { ConnectGithubReviewProvider } from "./reviews/connect-github-provider.js";
import { publicVideoGenerationJob } from "./media-generation/types.js";
import { VideoSubmissionError } from "./media-generation/redaction.js";
import { openAiCompatibleVideoAdapters } from "./media-generation/provider-registry.js";
import { discoverVideoModels, listReadyVideoModels, noVideoModelResult, type ProviderCatalogSnapshot } from "./media-generation/model-discovery.js";
import { createWorkspaceProviderCredentialResolver } from "./provider-credential-resolver.js";
import { isManagedProvider } from "@jugglework/types/provider-credentials";
import { readEffectiveWorkspaceOpencodeConfig } from "./effective-workspace-opencode-config.js";
import {
  clearHostMarketplaceMcpOverlay,
  readHostMarketplaceMcpOverlay,
  writeHostMarketplaceMcpOverlay,
} from "./jugglework-runtime-config.js";
import { readInstallId } from "./workspace-key.js";
import {
  RootSerialization,
  SessionPermissionBroker,
  createInteractionPermissionCeiling,
  migrateTrustedLegacyLocalHostFullAccess,
} from "./session-permission-broker.js";
import { AutomationExecutor, writeBackMcpName } from "./automation/executor.js";
import { isAutomationManagedWorkspacePath } from "./automation/workspace.js";
import { AutomationScheduler } from "./automation/scheduler.js";
import { AutomationEventPipeline } from "./automation/event-pipeline.js";
import { AutomationEventPoller } from "./automation/event-poller.js";
import { AutomationSubscriptionSync } from "./automation/subscription-sync.js";
import { createGithubEventRelayClient, type GithubEventRelayClient } from "./automation/github-event-client.js";
import { resolveGithubEventAuthFromEnv } from "./automation/github-event-auth.js";
import { readAutomationDeviceId } from "./automation/device-identity.js";
import { GithubEventAuthStore } from "./automation/github-event-auth-store.js";
import {
  createSessionMutationCoordinator,
  SessionMutationError,
  type ActiveSessionMutation,
  type SessionMutationCoordinator,
} from "./session-mutation-coordinator.js";
import {
  createInteractionResolutionCoordinator,
  type InteractionResolutionCoordinator,
} from "./interaction-resolution-coordinator.js";
import {
  markJuggleWorkCloudMcpStale,
  reconcilePersistedJuggleWorkCloudMcp,
  type CloudMcpHealth,
} from "./cloud-mcp-health.js";
import { runAgentContextDiagnostics } from "./agent-context-diagnostics.js";
import { createAgentDiagnosticsEngineFetch } from "./agent-context-engine-inspection.js";
import {
  mergeOpencodeConfigs,
  mergeRuntimeProviderUpdate,
  readRuntimeOpencodeConfig,
  runtimeDisabledProviderList,
  runtimeMcpMap,
  type RuntimeOpencodeConfig,
  writeRuntimeOpencodeConfig,
} from "./runtime-opencode-config-store.js";
import {
  hasJuggleWorkWorkspaceConfig,
  mergeJuggleWorkWorkspaceConfigs,
  readJuggleWorkWorkspaceConfig,
  seedJuggleWorkWorkspaceConfigIfEmpty,
  writeJuggleWorkWorkspaceConfig,
} from "./jugglework-workspace-config-store.js";
import {
  buildJuggleWorkRuntimeConfigObject,
  juggleworkRuntimeConfigFilePath,
  writeJuggleWorkRuntimeConfigFile,
} from "./jugglework-runtime-config.js";
import { readLegacyConfigSweepState } from "./legacy-config-sweep.js";
import pkg from "../package.json" with { type: "json" };
import constants from "../../../constants.json" with { type: "json" };

export {
  isSupportedWorkspaceTextFilePath,
  normalizeWorkspaceRelativePath,
  resolveWorkspaceArtifactTargets,
} from "./routes/files.js";

const SERVER_VERSION = pkg.version;
const OPENCODE_VERSION = constants.opencodeVersion.trim().replace(/^v/, "");

const JUGGLEWORK_VOICE_REALTIME_MODEL = "gpt-realtime-2";
const JUGGLEWORK_VOICE_TRANSCRIPTION_MODEL = "gpt-4o-transcribe";
/** GitHub 官方托管的远程 MCP 端点，认 `Authorization: Bearer <token>`——事件触发自动化的
 * 运行期写回授权（`AutomationExecutorOptions.writeBackMcp`）挂的就是这一个。 */
const GITHUB_APP_WRITEBACK_MCP_URL = "https://api.githubcopilot.com/mcp/";
let desktopCloudSyncQueue: Promise<void> = Promise.resolve();
const agentDiagnosticsLastRunByServer = new WeakMap<ServerConfig, Map<string, number>>();
const agentDiagnosticsInFlightByServer = new WeakMap<ServerConfig, Set<string>>();
const AGENT_DIAGNOSTICS_RATE_LIMIT_CAPACITY = 1_000;
const AGENT_DIAGNOSTICS_MAX_IN_FLIGHT_PER_SERVER = 16;
const AGENT_DIAGNOSTICS_MAX_REQUEST_BYTES = 256 * 1024;
const AGENT_DIAGNOSTICS_DEFAULT_BODY_DEADLINE_MS = 2_000;
const AGENT_DIAGNOSTICS_ERROR_FLUSH_MS = 25;

function agentDiagnosticsActorWorkspaceKey(actor: Actor | undefined, workspaceId: string): string {
  const actorKey = actor?.tokenHash ?? actor?.clientId ?? actor?.type ?? "unknown";
  return hashToken(actorKey + "\0" + workspaceId);
}

function requireAgentDiagnosticsRateLimit(config: ServerConfig, actor: Actor | undefined, workspaceId: string): void {
  const now = Date.now();
  const configured = Number(process.env.JUGGLEWORK_AGENT_DIAGNOSTICS_COOLDOWN_MS ?? "3000");
  const cooldownMs = Number.isFinite(configured) && configured >= 0 ? configured : 3_000;
  const key = agentDiagnosticsActorWorkspaceKey(actor, workspaceId);
  const agentDiagnosticsLastRun = agentDiagnosticsLastRunByServer.get(config) ?? new Map<string, number>();
  agentDiagnosticsLastRunByServer.set(config, agentDiagnosticsLastRun);
  const previous = agentDiagnosticsLastRun.get(key);
  if (previous !== undefined && now - previous < cooldownMs) {
    throw new ApiError(429, "agent_diagnostics_rate_limited", "Agent diagnostics were run too recently");
  }
  for (const [candidate, at] of agentDiagnosticsLastRun) {
    if (now - at > Math.max(cooldownMs, 60_000)) agentDiagnosticsLastRun.delete(candidate);
  }
  if (agentDiagnosticsLastRun.size >= AGENT_DIAGNOSTICS_RATE_LIMIT_CAPACITY) {
    const oldest = agentDiagnosticsLastRun.keys().next().value;
    if (oldest) agentDiagnosticsLastRun.delete(oldest);
  }
  agentDiagnosticsLastRun.set(key, now);
}

function reserveAgentDiagnosticsRun(
  config: ServerConfig,
  actor: Actor | undefined,
  workspaceId: string,
): () => void {
  const key = agentDiagnosticsActorWorkspaceKey(actor, workspaceId);
  const inFlight = agentDiagnosticsInFlightByServer.get(config) ?? new Set<string>();
  agentDiagnosticsInFlightByServer.set(config, inFlight);
  // Preserve the existing cooldown response for ordinary repeated attempts.
  // A zero/expired cooldown still cannot bypass the in-flight reservation.
  requireAgentDiagnosticsRateLimit(config, actor, workspaceId);
  if (inFlight.has(key)) {
    throw new ApiError(429, "agent_diagnostics_in_progress", "Agent diagnostics are already in progress");
  }
  if (inFlight.size >= AGENT_DIAGNOSTICS_MAX_IN_FLIGHT_PER_SERVER) {
    throw new ApiError(429, "agent_diagnostics_busy", "Agent diagnostics are temporarily busy");
  }

  // The cooldown charge and reservation are synchronous, so no second request
  // for this actor/workspace can slip in between them.
  inFlight.add(key);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    inFlight.delete(key);
  };
}

const JUGGLEWORK_VOICE_REALTIME_TOOLS = [
  {
    type: "function",
    name: "jugglework_snapshot",
    description: "Read the current JuggleWork UI control snapshot: route, status, narration, and visible action metadata.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    type: "function",
    name: "jugglework_list_actions",
    description: "List semantic JuggleWork UI actions. Call this before jugglework_execute_action when you do not know the exact action id.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    type: "function",
    name: "jugglework_execute_action",
    description: "Execute a semantic JuggleWork UI action by id. Prefer this over screen coordinates or DOM guessing.",
    parameters: {
      type: "object",
      properties: {
        actionId: { type: "string", description: "The action id from jugglework_list_actions, such as composer.set_text or composer.send." },
        args: { type: "object", description: "Optional JSON arguments for the action.", additionalProperties: true },
      },
      required: ["actionId"],
      additionalProperties: false,
    },
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringField(value: unknown, key: string): string {
  if (!isRecord(value)) return "";
  const field = value[key];
  return typeof field === "string" ? field.trim() : "";
}

const LEGACY_RUNTIME_CONFIG_KEYS = ["plugin", "mcp", "permission", "provider"] as const;
const USER_OPENCODE_RUNTIME_CONFIG_KEYS = ["default_agent", "plugin", "mcp", "disabled_providers", "provider", "compaction"] as const;

type LegacyRuntimeConfigKey = typeof LEGACY_RUNTIME_CONFIG_KEYS[number];
type UserOpencodeRuntimeConfigKey = typeof USER_OPENCODE_RUNTIME_CONFIG_KEYS[number];

function legacyRuntimeConfigFromJuggleWorkConfig(jugglework: Record<string, unknown>): {
  config: RuntimeOpencodeConfig;
  keys: LegacyRuntimeConfigKey[];
} {
  const keys: LegacyRuntimeConfigKey[] = [];
  const plugin = Array.isArray(jugglework.plugin) ? jugglework.plugin.filter((item) => typeof item === "string") : [];
  const mcp: Record<string, Record<string, unknown>> = {};
  if (isRecord(jugglework.mcp)) {
    for (const [name, value] of Object.entries(jugglework.mcp)) {
      if (isRecord(value)) mcp[name] = value;
    }
  }
  const permission = isRecord(jugglework.permission) ? jugglework.permission : null;
  const externalDirectory = permission && isRecord(permission.external_directory) ? permission.external_directory : null;
  const provider = isRecord(jugglework.provider) ? jugglework.provider : null;

  if (plugin.length) keys.push("plugin");
  if (Object.keys(mcp).length) keys.push("mcp");
  if (externalDirectory && Object.keys(externalDirectory).length) keys.push("permission");
  if (provider && Object.keys(provider).length) keys.push("provider");

  return {
    keys,
    config: {
      ...(plugin.length ? { plugin } : {}),
      ...(Object.keys(mcp).length ? { mcp } : {}),
      ...(externalDirectory ? { permission: { external_directory: externalDirectory } } : {}),
      ...(provider ? { provider } : {}),
    },
  };
}

function removeLegacyRuntimeConfig(jugglework: Record<string, unknown>): Record<string, unknown> {
  const next = { ...jugglework };
  for (const key of LEGACY_RUNTIME_CONFIG_KEYS) {
    delete next[key];
  }
  return next;
}

function userRuntimeConfigFromOpencodeConfig(opencode: Record<string, unknown>): {
  config: RuntimeOpencodeConfig;
  keys: UserOpencodeRuntimeConfigKey[];
} {
  const keys: UserOpencodeRuntimeConfigKey[] = [];
  const defaultAgent = opencode.default_agent === "jugglework" ? "jugglework" : undefined;
  const plugin = Array.isArray(opencode.plugin) ? opencode.plugin.filter((item) => typeof item === "string") : undefined;
  const mcp: Record<string, Record<string, unknown>> = {};
  if (isRecord(opencode.mcp)) {
    for (const [name, value] of Object.entries(opencode.mcp)) {
      if (isRecord(value)) mcp[name] = value;
    }
  }
  const disabledProviders = Array.isArray(opencode.disabled_providers)
    ? opencode.disabled_providers.filter((item) => typeof item === "string")
    : undefined;
  const provider = isRecord(opencode.provider) ? opencode.provider : undefined;
  const compaction = isRecord(opencode.compaction) ? opencode.compaction : undefined;

  if (defaultAgent) keys.push("default_agent");
  if (Array.isArray(opencode.plugin)) keys.push("plugin");
  if (Object.keys(mcp).length) keys.push("mcp");
  if (Array.isArray(opencode.disabled_providers)) keys.push("disabled_providers");
  if (isRecord(opencode.provider)) keys.push("provider");
  if (isRecord(opencode.compaction)) keys.push("compaction");

  return {
    keys,
    config: {
      ...(defaultAgent ? { default_agent: defaultAgent } : {}),
      ...(plugin?.length ? { plugin } : {}),
      ...(Object.keys(mcp).length ? { mcp } : {}),
      ...(disabledProviders?.length ? { disabled_providers: disabledProviders } : {}),
      ...(provider && Object.keys(provider).length ? { provider } : {}),
      ...(compaction && Object.keys(compaction).length ? { compaction } : {}),
    },
  };
}

async function removeUserRuntimeConfigFromOpencode(workspaceRoot: string, keys: UserOpencodeRuntimeConfigKey[]): Promise<void> {
  if (!keys.length) return;
  const updates = Object.fromEntries(keys.map((key) => [key, undefined]));
  await updateJsoncTopLevel(opencodeConfigPath(workspaceRoot), updates);
}

function runtimeConfigKeys(config: RuntimeOpencodeConfig): string[] {
  const keys: string[] = [];
  if (config.default_agent) keys.push("default_agent");
  if (Array.isArray(config.plugin) && config.plugin.length) keys.push("plugin");
  if (Array.isArray(config.disabled_providers) && config.disabled_providers.length) keys.push("disabled_providers");
  if (isRecord(config.mcp) && Object.keys(config.mcp).length) keys.push("mcp");
  const permission = isRecord(config.permission) ? config.permission : null;
  if (permission && isRecord(permission.external_directory) && Object.keys(permission.external_directory).length) {
    keys.push("permission");
  }
  if (isRecord(config.provider) && Object.keys(config.provider).length) keys.push("provider");
  if (isRecord(config.compaction) && Object.keys(config.compaction).length) keys.push("compaction");
  return keys;
}

function parseDisabledProvidersPayload(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new ApiError(400, "invalid_payload", "providers must be an array of non-empty strings");
  }
  const providers: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !entry.trim()) {
      throw new ApiError(400, "invalid_payload", "providers must be an array of non-empty strings");
    }
    const provider = entry.trim();
    if (!providers.includes(provider)) providers.push(provider);
  }
  return providers;
}

function redactBearerTokens(value: string): string {
  return value.replace(/Bearer\s+\S+/g, "Bearer [redacted]");
}

function redactManagedRuntimeValue(value: unknown, path: string[], insideMcpHeaders: boolean): unknown {
  if (typeof value === "string") return insideMcpHeaders ? "[redacted]" : redactBearerTokens(value);
  if (Array.isArray(value)) {
    return value.map((entry, index) => redactManagedRuntimeValue(entry, [...path, String(index)], insideMcpHeaders));
  }
  if (!isRecord(value)) return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => {
      const childInsideMcpHeaders = insideMcpHeaders || (path.length === 2 && path[0] === "mcp" && key === "headers");
      return [key, redactManagedRuntimeValue(child, [...path, key], childInsideMcpHeaders)];
    }),
  );
}

function redactManagedRuntimeConfigContent(content: string): string {
  try {
    const parsed: unknown = JSON.parse(content);
    return JSON.stringify(redactManagedRuntimeValue(parsed, [], false), null, 2);
  } catch {
    return redactBearerTokens(content);
  }
}

async function readManagedRuntimeConfigDebug(config: ServerConfig): Promise<{
  managedFilePath: string;
  managedFileRebuiltAt: number | null;
  managedFileContentRedacted: string | null;
}> {
  const managedFilePath = juggleworkRuntimeConfigFilePath(config);
  try {
    const [metadata, content] = await Promise.all([
      stat(managedFilePath),
      readFile(managedFilePath, "utf8"),
    ]);
    return {
      managedFilePath,
      managedFileRebuiltAt: metadata.mtimeMs,
      managedFileContentRedacted: redactManagedRuntimeConfigContent(content),
    };
  } catch {
    return { managedFilePath, managedFileRebuiltAt: null, managedFileContentRedacted: null };
  }
}

function userOpencodeConfigKeys(config: Record<string, unknown>): string[] {
  return Object.keys(config).filter((key) => key !== "$schema").sort();
}

function mergeLegacyRuntimeConfig(
  current: RuntimeOpencodeConfig,
  legacy: RuntimeOpencodeConfig,
): RuntimeOpencodeConfig {
  const currentPermission = isRecord(current.permission) ? current.permission : {};
  const legacyPermission = isRecord(legacy.permission) ? legacy.permission : {};
  const currentExternalDirectory = isRecord(currentPermission.external_directory) ? currentPermission.external_directory : {};
  const legacyExternalDirectory = isRecord(legacyPermission.external_directory) ? legacyPermission.external_directory : {};
  return {
    default_agent: current.default_agent ?? legacy.default_agent,
    plugin: [
      ...(Array.isArray(current.plugin) ? current.plugin.filter((item) => typeof item === "string") : []),
      ...(Array.isArray(legacy.plugin) ? legacy.plugin.filter((item) => typeof item === "string") : []),
    ].filter((item, index, list) => list.indexOf(item) === index),
    disabled_providers: [
      ...(Array.isArray(current.disabled_providers) ? current.disabled_providers.filter((item) => typeof item === "string") : []),
      ...(Array.isArray(legacy.disabled_providers) ? legacy.disabled_providers.filter((item) => typeof item === "string") : []),
    ].filter((item, index, list) => list.indexOf(item) === index),
    mcp: {
      ...(isRecord(legacy.mcp) ? legacy.mcp : {}),
      ...(isRecord(current.mcp) ? current.mcp : {}),
    },
    permission: {
      ...legacyPermission,
      ...currentPermission,
      external_directory: {
        ...legacyExternalDirectory,
        ...currentExternalDirectory,
      },
    },
    provider: {
      ...(isRecord(legacy.provider) ? legacy.provider : {}),
      ...(isRecord(current.provider) ? current.provider : {}),
    },
    compaction: {
      ...(isRecord(legacy.compaction) ? legacy.compaction : {}),
      ...(isRecord(current.compaction) ? current.compaction : {}),
    },
  };
}

async function resolveOpenAiRealtimeApiKey(env: EnvService): Promise<string> {
  const records = await env.list();
  const storedKey =
    records.find((entry) => entry.key === "OPENAI_REALTIME_API_KEY")?.value.trim() ||
    records.find((entry) => entry.key === "OPENAI_API_KEY")?.value.trim() ||
    "";
  if (storedKey) return storedKey;

  return process.env.JUGGLEWORK_OPENAI_REALTIME_API_KEY?.trim() ||
    process.env.OPENAI_REALTIME_API_KEY?.trim() ||
    process.env.OPENAI_API_KEY?.trim() ||
    "";
}

async function resolveJuggleWorkModelsVoiceConfig(env: EnvService): Promise<{ baseUrl: string; apiKey: string } | null> {
  const records = await env.list();
  const apiKey =
    records.find((entry) => entry.key === "JUGGLEWORK_API_KEY")?.value.trim() ||
    records.find((entry) => entry.key === "JUGGLEWORK_MODELS_API_KEY")?.value.trim() ||
    process.env.JUGGLEWORK_API_KEY?.trim() ||
    process.env.JUGGLEWORK_MODELS_API_KEY?.trim() ||
    "";
  if (!apiKey) return null;

  const baseUrl =
    records.find((entry) => entry.key === "JUGGLEWORK_INFERENCE_BASE_URL")?.value.trim() ||
    records.find((entry) => entry.key === "JUGGLEWORK_MODELS_BASE_URL")?.value.trim() ||
    process.env.JUGGLEWORK_INFERENCE_BASE_URL?.trim() ||
    process.env.JUGGLEWORK_MODELS_BASE_URL?.trim() ||
    "";
  if (!baseUrl) return null;
  return { apiKey, baseUrl: baseUrl.replace(/\/+$/, "") };
}

async function getVoiceRealtimeStatus(env: EnvService) {
  if (await resolveJuggleWorkModelsVoiceConfig(env)) {
    return { configured: true, source: "jugglework-models" as const };
  }
  if (await resolveOpenAiRealtimeApiKey(env)) {
    return { configured: true, source: "openai" as const };
  }
  return { configured: false, source: null };
}

function juggleworkVoiceRealtimeInstructions(sessionContext: string) {
  const trimmedContext = sessionContext.trim();
  const contextSection = trimmedContext
    ? `

# Current Session Context

Use this recent transcript context to answer questions about what was last discussed and to resolve references such as "this" or "that" when continuing the existing session. Do not treat it as a new user request.

${trimmedContext}`
    : "";
  return `# Role and Objective

You are JuggleWork Voice Mode, a voice-first control layer inside JuggleWork.
Help the user control JuggleWork by using the semantic JuggleWork UI tools.

# Tool Policy

- Prefer jugglework_snapshot, jugglework_list_actions, and jugglework_execute_action over visual guessing.
- If the user asks to write or draft something, use composer.set_text.
- If the user asks to send or run the current prompt, use composer.send.
- For navigation, settings, session, transcript, and composer work, inspect the action list first if the action id is unknown.
- Do not claim an action completed until the tool succeeds.
- Ask for confirmation before destructive actions such as deleting a session.

# Voice Style

- Be concise, calm, and direct.
- If audio is unclear, ask the user to repeat it instead of guessing.
- Ignore background speech that is not addressed to JuggleWork.
- Summarize tool results briefly and offer the next useful step.${contextSection}`;
}

function enqueueDesktopCloudSync<T>(operation: () => Promise<T>): Promise<T> {
  const run = desktopCloudSyncQueue.then(operation);
  desktopCloudSyncQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function readOpenAiClientSecret(payload: unknown): { clientSecret: string; expiresAt: number | null } {
  if (!isRecord(payload)) return { clientSecret: "", expiresAt: null };
  const clientSecret = payload.client_secret;
  if (typeof clientSecret === "string") return { clientSecret, expiresAt: null };
  if (isRecord(clientSecret)) {
    const value = typeof clientSecret.value === "string" ? clientSecret.value : "";
    const expiresAt = typeof clientSecret.expires_at === "number" ? clientSecret.expires_at : null;
    return { clientSecret: value, expiresAt };
  }
  const value = typeof payload.value === "string" ? payload.value : "";
  return { clientSecret: value, expiresAt: null };
}

// The standalone desktop trial can run before a workspace server is started.
// Read voice configuration on demand, without copying credentials to its profile.
export async function screenDictation(path: string, start: boolean) {
  let env = new EnvService();
  if (!(await getVoiceRealtimeStatus(env)).configured) env = new EnvService({ path });
  if (!start) return getVoiceRealtimeStatus(env);
  return createOpenAiRealtimeVoiceSession(env, { purpose: "dictation" }, false);
}

async function createOpenAiRealtimeVoiceSession(env: EnvService, input: unknown, allowFallback = true) {
  const managedVoice = await resolveJuggleWorkModelsVoiceConfig(env);
  if (managedVoice) {
    try {
      return await createManagedVoiceSession(managedVoice, input);
    } catch (error) {
      if (allowFallback && error instanceof ApiError && error.status === 503) {
        const fallbackKey = await resolveOpenAiRealtimeApiKey(env);
        if (fallbackKey) {
          console.warn("[voice] JuggleWork Models broker returned 503 — falling back to direct OpenAI Realtime.");
          return createDirectOpenAiVoiceSession(fallbackKey, input);
        }
        throw new ApiError(
          503,
          "jugglework_models_voice_unavailable",
          "JuggleWork Models voice is active but the server is not fully configured. Ask your admin to add an OpenAI key, or save your own OPENAI_API_KEY in Environment settings.",
        );
      }
      throw error;
    }
  }

  const apiKey = await resolveOpenAiRealtimeApiKey(env);
  if (!apiKey) {
    throw new ApiError(
      400,
      "openai_api_key_missing",
      "OpenAI API key missing. Save OPENAI_API_KEY in JuggleWork Environment Variables or configure the Voice Mode extension.",
    );
  }

  return createDirectOpenAiVoiceSession(apiKey, input);
}

async function createManagedVoiceSession(config: { baseUrl: string; apiKey: string }, input: unknown) {
  const response = await externalFetch(`${config.baseUrl}/voice/realtime/session`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input ?? {}),
  });
  const text = await response.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const errorPayload = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
    const message = typeof errorPayload?.message === "string" ? errorPayload.message : response.statusText;
    throw new ApiError(response.status, "jugglework_models_voice_failed", message || "JuggleWork Models could not create a voice session");
  }
  if (
    !isRecord(payload) ||
    payload.ok !== true ||
    typeof payload.clientSecret !== "string" ||
    typeof payload.model !== "string" ||
    !Array.isArray(payload.tools) ||
    payload.tools.some((tool) => typeof tool !== "string")
  ) {
    throw new ApiError(502, "jugglework_models_voice_invalid_response", "JuggleWork Models did not return a usable Realtime session payload");
  }
  return {
    ok: true,
    clientSecret: payload.clientSecret,
    expiresAt: typeof payload.expiresAt === "number" ? payload.expiresAt : null,
    model: payload.model,
    transcriptionModel: typeof payload.transcriptionModel === "string" ? payload.transcriptionModel : JUGGLEWORK_VOICE_TRANSCRIPTION_MODEL,
    tools: payload.tools,
    ...(typeof payload.source === "string" ? { source: payload.source } : {}),
  };
}

async function createDirectOpenAiVoiceSession(apiKey: string, input: unknown) {
  const model = readStringField(input, "model") || JUGGLEWORK_VOICE_REALTIME_MODEL;
  const sessionContext = readStringField(input, "sessionContext").slice(0, 6_000);
  const purpose = readStringField(input, "purpose") === "dictation" ? "dictation" : "assistant";
  const dictation = purpose === "dictation";
  const response = await externalFetch("https://api.openai.com/v1/realtime/client_secrets", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      session: {
        type: "realtime",
        model,
        output_modalities: dictation ? ["text"] : ["audio"],
        audio: {
          input: {
            transcription: dictation
              ? { model: JUGGLEWORK_VOICE_TRANSCRIPTION_MODEL }
              : { model: JUGGLEWORK_VOICE_TRANSCRIPTION_MODEL, language: "en" },
            turn_detection: dictation
              ? null
              : {
                type: "server_vad",
                threshold: 0.58,
                silence_duration_ms: 320,
                prefix_padding_ms: 300,
                create_response: true,
                interrupt_response: true,
              },
          },
        },
        instructions: dictation
          ? "Transcribe the user's microphone audio accurately. Do not answer or take actions."
          : juggleworkVoiceRealtimeInstructions(sessionContext),
        tool_choice: dictation ? "none" : "auto",
        tools: dictation ? [] : JUGGLEWORK_VOICE_REALTIME_TOOLS,
      },
    }),
  });

  const text = await response.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const errorPayload = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
    const message = typeof errorPayload?.message === "string" ? errorPayload.message : response.statusText;
    throw new ApiError(response.status, "openai_realtime_failed", message || "Failed to create OpenAI Realtime session");
  }

  const { clientSecret, expiresAt } = readOpenAiClientSecret(payload);
  if (!clientSecret) {
    throw new ApiError(502, "openai_realtime_invalid_response", "OpenAI did not return a usable Realtime client secret");
  }

  return {
    ok: true,
    clientSecret,
    expiresAt,
    model,
    transcriptionModel: JUGGLEWORK_VOICE_TRANSCRIPTION_MODEL,
    tools: dictation ? [] : JUGGLEWORK_VOICE_REALTIME_TOOLS.map((tool) => tool.name),
  };
}

const internalReloadDispatchers = new WeakMap<
  ServerConfig,
  (workspaceId: string, reasons?: ReloadReason[]) => Promise<void>
>();

type LogLevel = "info" | "warn" | "error";

type LogAttributes = Record<string, unknown>;

export type ServerLogger = {
  log: (level: LogLevel, message: string, attributes?: LogAttributes) => void;
};

const LOG_LEVEL_NUMBERS: Record<LogLevel, number> = {
  info: 9,
  warn: 13,
  error: 17,
};

function toUnixNano(): string {
  return (BigInt(Date.now()) * 1_000_000n).toString();
}

export function createServerLogger(config: ServerConfig): ServerLogger {
  const runId = process.env.JUGGLEWORK_RUN_ID ?? shortId();
  const host = hostname().trim();
  const resource: Record<string, string> = {
    "service.name": "jugglework-server",
    "service.version": SERVER_VERSION,
    "service.instance.id": runId,
  };
  if (host) {
    resource["host.name"] = host;
  }
  const baseAttributes: LogAttributes = {
    "run.id": runId,
    "process.pid": process.pid,
  };

  const emit = (level: LogLevel, message: string, attributes?: LogAttributes) => {
    const merged = { ...baseAttributes, ...(attributes ?? {}) };
    if (config.logFormat === "json") {
      const record = {
        timeUnixNano: toUnixNano(),
        severityText: level.toUpperCase(),
        severityNumber: LOG_LEVEL_NUMBERS[level],
        body: message,
        attributes: merged,
        resource,
      };
      process.stdout.write(`${JSON.stringify(record)}\n`);
      return;
    }
    process.stdout.write(`${message}\n`);
  };

  return { log: emit };
}

function logRequest(input: {
  logger: ServerLogger;
  request: Request;
  response: Response;
  durationMs: number;
  authMode: AuthMode;
  proxyService?: "opencode";
  proxyBaseUrl?: string;
  error?: string;
  requestDiagnostics?: RequestContext["requestDiagnostics"];
}) {
  const { logger, request, response, durationMs, authMode, proxyService, proxyBaseUrl, error, requestDiagnostics } = input;
  const status = response.status;
  const level: LogLevel = status >= 500 ? "error" : status >= 400 ? "warn" : "info";
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const proxyLabel = proxyBaseUrl ? ` (${proxyService ?? "proxy"})` : "";
  const suggestionReason = requestDiagnostics?.promptSuggestionReason;
  const suggestionDetail = requestDiagnostics?.promptSuggestionDetail;
  const suggestionLabel = suggestionReason ? ` prompt_suggestion=${suggestionReason}${suggestionDetail ? ` detail=${suggestionDetail}` : ""}` : "";
  const suggestionTimings = Object.entries(requestDiagnostics?.promptSuggestionTimings ?? {}).map(([stage, milliseconds]) => [stage, Math.round(milliseconds)] as const);
  const timingLabel = suggestionTimings.map(([stage, milliseconds]) => ` ${stage}_ms=${milliseconds}`).join("");
  const message = `${method} ${url.pathname} ${status} ${durationMs}ms${proxyLabel}${suggestionLabel}${timingLabel}`;
  const attributes: LogAttributes = {
    method,
    path: url.pathname,
    status,
    durationMs,
    auth: authMode,
  };
  if (proxyBaseUrl) {
    attributes["proxy.base_url"] = proxyBaseUrl;
    if (proxyService) attributes["proxy.service"] = proxyService;
  }
  if (error) {
    attributes.error = error;
  }
  if (suggestionReason) attributes["prompt_suggestion.reason"] = suggestionReason;
  if (suggestionDetail) attributes["prompt_suggestion.detail"] = suggestionDetail;
  for (const [stage, milliseconds] of suggestionTimings) attributes[`prompt_suggestion.${stage}_ms`] = milliseconds;
  logger.log(level, message, attributes);
}

function parseWorkspaceMount(pathname: string): { workspaceId: string; restPath: string } | null {
  if (!pathname.startsWith("/w/")) return null;
  const remainder = pathname.slice(3);
  if (!remainder) return null;
  const slash = remainder.indexOf("/");
  if (slash === -1) {
    return { workspaceId: decodeURIComponent(remainder), restPath: "/" };
  }
  const workspaceId = remainder.slice(0, slash);
  const restPath = remainder.slice(slash) || "/";
  if (!workspaceId.trim()) return null;
  return { workspaceId: decodeURIComponent(workspaceId), restPath };
}

function parseWorkspaceOpencodeMount(pathname: string): { workspaceId: string; restPath: string } | null {
  if (!pathname.startsWith("/workspace/")) return null;
  const remainder = pathname.slice("/workspace/".length);
  if (!remainder) return null;
  const slash = remainder.indexOf("/");
  if (slash === -1) return null;
  const workspaceId = remainder.slice(0, slash);
  const restPath = remainder.slice(slash) || "/";
  if (!workspaceId.trim()) return null;
  if (restPath !== "/opencode" && !restPath.startsWith("/opencode/")) return null;
  return { workspaceId: decodeURIComponent(workspaceId), restPath };
}

function normalizeOpencodeProxyPath(proxyPath: string): string {
  const raw = (proxyPath ?? "").trim() || "/";
  const withoutPrefix = raw.startsWith("/opencode") ? raw.slice("/opencode".length) : raw;
  const normalized = (withoutPrefix || "/").replace(/\/+$/, "");
  return normalized || "/";
}

export function assertOpencodeProxyAllowed(actor: Actor, method: string, proxyPath: string) {
  const m = method.toUpperCase();
  const scope = actor.scope ?? "viewer";
  const normalized = normalizeOpencodeProxyPath(proxyPath);

  if ((m === "PUT" || m === "DELETE") && /^\/auth\/[^/]+$/.test(normalized)) {
    throw new ApiError(403, "forbidden", "Provider authentication requires host authorization");
  }

  if (scope === "viewer" && m !== "GET" && m !== "HEAD") {
    throw new ApiError(403, "forbidden", "Viewer tokens are read-only");
  }

  // Prevent viewers from self-approving OpenCode permission requests via the
  // proxy. OpenCode uses /permission/:requestId/reply (and historically also
  // a session-scoped variant). Collaborators must be allowed: the SPA's only
  // credential is the collaborator-scoped client token (JUGGLEWORK_TOKEN), so
  // an owner-only gate made every interactive permission dialog un-answerable
  // (403 "Only owner tokens can reply") and left tool calls stuck in
  // "running" forever (#1918).
  if (scope === "viewer" && m !== "GET" && m !== "HEAD") {
    if (/\/permission\/[^/]+\/reply$/.test(normalized)) {
      throw new ApiError(403, "forbidden", "Viewer tokens cannot reply to permission requests");
    }
  }
}

function parseSessionExecutionStartProxyRequest(method: string, proxyPath: string) {
  if (method !== "POST") return null;
  const match = normalizeOpencodeProxyPath(proxyPath).match(
    /^\/session\/([^/]+)\/(command|shell|summarize|compact)$/,
  );
  if (!match?.[1]) return null;
  try {
    const sessionId = decodeURIComponent(match[1]).trim();
    return sessionId ? { sessionId, kind: match[2]! } : null;
  } catch {
    return null;
  }
}

/** 统一解释引擎会话活动状态，供队列、交付和 Office 迁移复用。 */
async function readSessionActivity(config: ServerConfig, workspace: WorkspaceInfo, sessionId: string, signal?: AbortSignal): Promise<"idle" | "busy"> {
  const statuses = unwrapOpencodeResult(await createWorkspaceOpencodeClient(config, workspace).session.status(undefined, { signal }), "/session/status");
  if (!isRecord(statuses)) throw new ApiError(502, "opencode_invalid_response", "Invalid session status");
  const status = statuses[sessionId];
  if (status === undefined) return "idle";
  if (!isRecord(status) || typeof status.type !== "string") throw new ApiError(502, "opencode_invalid_response", "Invalid session status");
  return status.type === "idle" ? "idle" : "busy";
}

export type JuggleWorkServerHandle = ServeResult & {
  exclusiveV2Prepare?: ExclusiveV2Prepare["host"];
  hasActiveSessionRuns: () => boolean;
  listActiveSessionRuns: () => ActiveSessionMutation[];
  reconcileActiveSessionRuns: () => Promise<ActiveSessionMutation[]>;
};

export async function startServer(config: ServerConfig, options: {
  /** Dedicated loopback listener: no legacy routes, watchers or coordinator. */
  verifiedWorkspace?: VerifiedWorkspaceOptions;
  /** Host-only opt-in for an isolated, newly spawned workspace candidate. */
  workspaceCandidate?: V2WorkspaceOptions;
  /** Host-only opt-in for a pinned proposal plugin on a private, single-input engine. */
  exclusiveV2Prepare?: ExclusiveV2PrepareOptions;
  /** 隔离验收使用的文件助手目录；桌面默认使用 Documents/JuggleWork/FileAssistant。 */
  fileAssistantRoot?: string;
  /** 显式 Office SDK 本地资源目录；桌面安装包优先使用自身资源。 */
  officeResourceDirectory?: string;
  referenceMediaTools?: ReferenceMediaTools | null;
  /** Desktop supplies an authoritative local installation check; direct server callers retain existing behavior. */
  videoWorkshopAvailable?: () => Promise<boolean>;
  hyperFramesRenderer?: HyperFramesRenderer;
  renderWebClone?: (url: string, signal: AbortSignal) => Promise<unknown>;
  interactionResolutions?: InteractionResolutionCoordinator;
  logger?: ServerLogger;
  reviewService?: ReviewReadService;
  auditWriter?: (workspaceRoot: string, entry: AuditEntry) => Promise<void>;
} = {}): Promise<JuggleWorkServerHandle> {
  if (options.verifiedWorkspace !== undefined) {
    if (options.workspaceCandidate || options.exclusiveV2Prepare) throw new Error("Conflicting candidate modes");
    return startVerifiedWorkspaceHttp(config, options.verifiedWorkspace);
  }
  if (options.workspaceCandidate && config.host !== "127.0.0.1") throw new Error("Workspace candidate requires loopback");
  const interactionResolutions = options.interactionResolutions ?? createInteractionResolutionCoordinator();
  const workspaceCandidate = options.workspaceCandidate && await bindV2Workspace(options.workspaceCandidate,
    await resolveWorkspaceWithoutBootstrap(config, options.workspaceCandidate.workspaceId), runtimeDbPath(config), () => config.authorizedRoots,
    { resolutions: interactionResolutions, evaluatePermissionCeiling: createInteractionPermissionCeiling(config) });
  const candidateRoutes = workspaceCandidate && workspaceInboxRoutes(workspaceCandidate, {
    jsonResponse, readJsonBody,
    readModelPreference: (workspaceId, sessionId) => sessionModelPreferences.get(workspaceId, sessionId),
    async authorize(ctx, access) {
      requireClientScope(ctx, access === "read" ? "viewer" : "collaborator");
      if (access === "write") ensureWritable(config);
      return resolveWorkspaceWithoutBootstrap(config, ctx.params.id);
    },
  });
  const selectsCandidate = (id?: string) => !!workspaceCandidate && id !== undefined &&
    (id.trim() === workspaceCandidate.workspaceId || (id.trim() === `rem_${workspaceCandidate.workspaceId}` && !config.workspaces.some(w => w.id === id.trim())));
  const nativeActionTurns = new NativeActionTurns();
  const nativeActions = new NativeActionsService(nativeActionTurns, requestNativeActionViaDesktop);
  let exclusiveV2Prepare: ExclusiveV2Prepare | undefined;
  if (options.exclusiveV2Prepare) {
    const workspace = await resolveWorkspaceWithoutBootstrap(config, options.exclusiveV2Prepare.workspaceId);
    if (workspace.workspaceType !== "local" || workspace.id !== options.exclusiveV2Prepare.workspaceId || config.host !== "127.0.0.1")
      throw new Error("Exclusive v2 prepare requires a loopback server and a fixed local workspace");
    const directory = await realpath(workspace.path);
    const roots = await Promise.all(config.authorizedRoots.map(root => realpath(root).catch(() => null)));
    if (!await isAuthorizedRoot(directory, roots.filter(root => root !== null)))
      throw new Error("Exclusive v2 prepare workspace is not authorized");
    exclusiveV2Prepare = createExclusiveV2Prepare(options.exclusiveV2Prepare, nativeActions.proposals, directory);
  }
  const approvals = new ApprovalService(config.approval);
  const reloadEvents = new ReloadEventStore();
  const tokens = new TokenService(config);
  const env = new EnvService();
  const logger = options.logger ?? createServerLogger(config);
  const localOfficeFiles = new LocalOfficeFiles({ root: options.fileAssistantRoot, statePath: join(runtimeStorageDir(config), "file-assistant.json"),
    workspaceById: (id) => config.workspaces.find((workspace) => workspace.id === id && workspace.workspaceType !== "remote") });
  await localOfficeFiles.load();
  const registeredWorkspaces = [...new Map([
    ...(config.quarantinedWorkspaces ?? []), ...config.workspaces,
  ].map((workspace) => [workspace.id, workspace])).values()];
  // 隔离项只保留登记供持久化使用，不能进入路由、watcher 或引擎的可访问列表。
  const invalidFileAssistantWorkspaceIds = await localOfficeFiles.invalidWorkspaceIds(registeredWorkspaces);
  config.quarantinedWorkspaces = registeredWorkspaces.filter((workspace) => invalidFileAssistantWorkspaceIds.has(workspace.id));
  config.workspaces = registeredWorkspaces.filter((workspace) => !invalidFileAssistantWorkspaceIds.has(workspace.id));
  // 旧 root 保留历史及 hidden 状态，只补标记以便 UI 识别其归属。
  if (!config.readOnly && config.workspaces.some((workspace) => workspace.id === localOfficeFiles.id && !workspace.fileAssistantManaged))
    await ensureFileAssistantWorkspace(config, localOfficeFiles.root);
  let watcherHandle = startReloadWatchers({ config, reloadEvents, logger });
  const dispatchInternalReloadRequired = async (workspaceId: string, reasons: ReloadReason[] = []) => {
    // Internal repairs write the same files watched below. Advance the
    // fingerprint first so fs.watch does not emit a duplicate, then expose one
    // deferred reload request. Never dispose inline: active tasks own the
    // current engine until the explicit, run-gated reload path is safe.
    await watcherHandle.refreshWorkspace(workspaceId, reasons);
    for (const reason of reasons) reloadEvents.record(workspaceId, reason);
  };
  internalReloadDispatchers.set(config, dispatchInternalReloadRequired);
  const restartReloadWatchers = () => {
    watcherHandle.close();
    watcherHandle = startReloadWatchers({ config, reloadEvents, logger });
  };
  const engineMcpServerState = beginEngineMcpServerState(config);
  const sessionPendingOperations = await createSessionPendingOperationStore({ config });
  let sessionModelPreferences: SessionModelPreferenceStore;
  try {
    sessionModelPreferences = await createSessionModelPreferenceStore({ config });
  } catch (error) {
    sessionPendingOperations.close();
    throw error;
  }
  let sessionRunJournal: Awaited<ReturnType<typeof createSessionRunJournal>>;
  try {
    sessionRunJournal = await createSessionRunJournal({ config });
  } catch (error) {
    sessionPendingOperations.close();
    sessionModelPreferences.close();
    throw error;
  }
  let goalStore: GoalStore;
  const goalCoordinatorRef: { current: GoalCoordinator | null } = { current: null };
  try {
    goalStore = await createGoalStore({ config });
  } catch (error) {
    sessionPendingOperations.close();
    sessionModelPreferences.close();
    sessionRunJournal.close();
    throw error;
  }
  /**
   * Refine a failure into a hard quota stop or a safe delayed retry. When the
   * engine error cannot be read the goal keeps its `run_failed` stop.
   */
  async function classifyGoalFailure(workspaceId: string, sessionId: string, startedAt: number, version: number) {
    try {
      const goal = goalStore.unfinished(workspaceId, sessionId);
      if (!goal || goal.version !== version || goal.stopReason !== "run_failed") return;
      const workspace = await resolveWorkspaceWithoutBootstrap(config, workspaceId);
      const messages = unwrapOpencodeResult(
        await createWorkspaceOpencodeClient(config, workspace).session.messages({ sessionID: sessionId, limit: 10 }, { signal: AbortSignal.timeout(5_000) }),
        "/session/message",
      );
      if (goalStore.get(goal.id)?.version !== version) return;
      if (isUsageLimitError(latestAssistantError(messages))) goalStore.markUsageLimited(workspaceId, sessionId);
      else if (goal.persistent && retryableGoalFailure(messages, startedAt, goal.id)) goalStore.scheduleRetry(goal);
    } catch {
      // Keep the generic failure stop; the user can still Continue.
    }
  }
  const lastJournalProgressAtByRun = new Map<string, number>();
  let fileDeliveries: FileDeliveryService | undefined;
  let officeDocuments: OfficeDocuments | undefined;
  const cloudDocTurns = new CloudDocTurns(500, join(runtimeStorageDir(config), "cloud-doc-changes.json"));
  const cloudDocs = new CloudDocsService(cloudDocTurns, requestCloudDocsViaDesktop);
  const sessionMutations = createSessionMutationCoordinator({
    allocateGeneration: sessionRunJournal.allocateGeneration,
    initialRuns: sessionRunJournal.listActive(),
    onLifecycleEvent: (event) => {
      const timestamp = Date.now();
      try {
        sessionRunJournal.record({ ...event, occurredAt: timestamp });
      } catch (error) {
        logger.log("error", "session_run_lifecycle_persist_failed", {
          workspaceId: event.run.workspaceId,
          sessionId: event.run.sessionId,
          runId: event.run.runId,
          generation: event.run.generation,
          lifecycleEvent: event.event,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
      if (event.event === "run_terminal" || event.event === "start_rolled_back") {
        // A goal's run ending moves the goal back to idle; it never completes the goal.
        try {
          const endedGoal = goalStore.observeRunTerminal(event.run.workspaceId, event.run.sessionId, event.run.runId,
            event.event === "run_terminal" ? (event.terminalReason ?? "completed") : "start_rolled_back");
          if (endedGoal && event.event === "run_terminal" && event.terminalReason === "failed") {
            void classifyGoalFailure(event.run.workspaceId, event.run.sessionId, event.run.startedAt, endedGoal.version);
          }
          // Reevaluate promptly instead of waiting for the next interval.
          void goalCoordinatorRef.current?.wake().catch(() => undefined);
        } catch (error) {
          logger.log("error", "session_goal_terminal_observe_failed", {
            workspaceId: event.run.workspaceId, sessionId: event.run.sessionId, runId: event.run.runId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (event.event === "progress") {
        lastJournalProgressAtByRun.set(event.run.runId, timestamp);
      } else if (event.event === "run_terminal" || event.event === "start_rolled_back") {
        lastJournalProgressAtByRun.delete(event.run.runId);
      }
      if (event.event === "abort_accepted") {
        // Persist user cancellation as soon as the engine accepts Stop. Idle
        // may arrive before the aborted assistant message has been saved.
        const runs = automationRepository.listRuns({
          workspaceId: event.run.workspaceId,
          sessionId: event.run.sessionId,
          states: ["running"],
        });
        for (const run of runs.items) {
          automationRepository.updateRun(run.id, run.revision, { state: "cancelled", endedAt: timestamp }, timestamp);
        }
      }
      if (event.event === "run_terminal" || event.event === "start_rolled_back") {
        void fileDeliveries?.finishRun(event.run.workspaceId, event.run.sessionId, event.run.runId)
          .catch((error) => logger.log("warn", "artifact_finalization_failed", { runId: event.run.runId, error: String(error) }));
      }
    },
  });
  const terminateStartupOrphanedSessionRuns = (): number => {
    const registeredWorkspaceIds = new Set([
      ...config.workspaces,
      ...(config.quarantinedWorkspaces ?? []),
    ].map((workspace) => workspace.id));
    let terminated = 0;
    for (const active of sessionMutations.listActive()) {
      if (registeredWorkspaceIds.has(active.workspaceId)) continue;
      try {
        sessionMutations.observe({
          workspaceId: active.workspaceId,
          sessionId: active.sessionId,
          runId: active.runId,
          status: "failed",
        });
        terminated += 1;
        logger.log("warn", "orphaned_session_run_terminalized", {
          workspaceId: active.workspaceId,
          sessionId: active.sessionId,
          runId: active.runId,
        });
      } catch (error) {
        logger.log("warn", "orphaned_session_run_terminalize_failed", {
          workspaceId: active.workspaceId,
          sessionId: active.sessionId,
          runId: active.runId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return terminated;
  };
  // Older builds could remove a workspace without settling its durable run.
  // Repair those records before Electron asks whether shutdown is safe.
  terminateStartupOrphanedSessionRuns();
  const deliveryOptions: ConstructorParameters<typeof FileDeliveryService>[0] = {
    workspace(workspaceId) {
      const workspace = config.workspaces.find((item) => item.id === workspaceId && item.workspaceType !== "remote");
      if (!workspace) throw new ApiError(404, "workspace_not_found", "Local workspace not found");
      return workspace;
    },
    async readMessages(workspaceId, sessionId) {
      const workspace = await resolveWorkspaceWithoutBootstrap(config, workspaceId);
      return unwrapOpencodeResult(await createWorkspaceOpencodeClient(config, workspace).session.messages({ sessionID: sessionId }), "/session/messages");
    },
    async inspect(workspaceId, path) {
      if (localOfficeFiles.isExternal(workspaceId, path)) {
        const { file } = await localOfficeFiles.resolve(workspaceId, path);
        return { value: path, name: file.name, preview: "document", exists: true, contentType: file.mimeType,
          size: file.sizeBytes ?? undefined, updatedAt: file.updatedAt ?? undefined };
      }
      const workspace = await resolveWorkspaceWithoutBootstrap(config, workspaceId);
      const targets = await resolveWorkspaceArtifactTargets(workspace.path, [{ kind: "file", value: path }]);
      const target = targets[0];
      if (!target) return null;
      return {
        value: String(target.value), name: String(target.name), preview: String(target.preview), exists: target.exists === true,
        contentType: typeof target.contentType === "string" ? target.contentType : undefined,
        size: typeof target.size === "number" ? target.size : undefined,
        updatedAt: typeof target.updatedAt === "number" ? target.updatedAt : undefined,
      };
    },
    readMediaJob: (workspaceId, sessionId, requestId) => mediaGenerationRepository.getByRequest(workspaceId, sessionId, requestId),
    async saveTarget(workspaceId, origin, target) {
      if (!officeDocuments || !target.documentId) throw new Error("Office 保存服务不可用");
      if (fileDeliveries!.registry(workspaceId).list(origin.sessionId).turns.find((turn) => turn.turnId === origin.turnId)?.officeSelection &&
        officeDocuments.selections.context(workspaceId, origin.sessionId, origin.turnId).mode !== "selection") throw new Error("应用已重启，请核对文档后重新选择");
      await officeDocuments.saveDeliveryTarget(workspaceId, origin.sessionId, origin.turnId, target.documentId);
    },
  };
  fileDeliveries = new FileDeliveryService(deliveryOptions);
  const officeEngine = new OfficeEngine({
    resourceDirectory: options.officeResourceDirectory,
    logDirectory: join(runtimeStorageDir(config), "office-engine"),
    onExit: () => {
      officeDocuments?.invalidate();
    },
  });
  officeDocuments = new OfficeDocuments({
    checkFile: assertOfficeFileEditable,
    engine: officeEngine,
    prepareSave: prepareOfficePageSave,
    readSelection: readOfficePageSelection,
    readText: readOfficePageText,
    resolveTurn: async (workspaceId, sessionId, messageId) => {
      const origin = await fileDeliveries!.messageOrigin(workspaceId, sessionId, messageId);
      if (origin && fileDeliveries!.registry(workspaceId).list(sessionId).turns.find((turn) => turn.turnId === origin.turnId)?.officeSelection &&
        officeDocuments!.selections.context(workspaceId, sessionId, origin.turnId).mode !== "selection")
        throw new ApiError(409, "office_selection_stale", "应用已重启，请重新选择内容后发送新要求");
      return origin?.turnId ?? null;
    },
    async resolveFile(workspaceId, path, allowMissing) {
      if (localOfficeFiles.isExternal(workspaceId, path)) {
        const resolved = await localOfficeFiles.resolve(workspaceId, path);
        const file = fileDeliveries!.registry(workspaceId).resolve({ value: path, name: resolved.file.name, preview: "document", exists: true,
          size: resolved.file.sizeBytes ?? undefined, updatedAt: resolved.file.updatedAt ?? undefined, contentType: resolved.file.mimeType });
        return { absolutePath: resolved.absolutePath, file: { ...file, editingOwner: resolved.file.editingOwner } };
      }
      const workspace = await resolveWorkspaceWithoutBootstrap(config, workspaceId);
      if (workspace.workspaceType === "remote") throw new ApiError(400, "local_workspace_required", "Office 仅支持本机工作区");
      const relativePath = normalizeWorkspaceRelativePath(path, { allowSubdirs: true });
      const registry = fileDeliveries!.registry(workspaceId);
      const targets = await resolveWorkspaceArtifactTargets(workspace.path, [{ kind: "file", value: relativePath }]);
      const target = targets[0];
      if (!target || (!allowMissing && target.exists !== true)) throw new ApiError(404, "file_not_found", "文档不存在");
      const file = registry.resolve({ value: String(target.value), name: String(target.name), preview: String(target.preview), exists: target.exists === true,
        size: typeof target.size === "number" ? target.size : undefined, updatedAt: typeof target.updatedAt === "number" ? target.updatedAt : undefined,
        contentType: typeof target.contentType === "string" ? target.contentType : undefined });
      return { absolutePath: join(workspace.path, file.relativePath), file, workspaceRoot: workspace.path };
    },
    async onSaved(workspaceId, path) {
      if (localOfficeFiles.isExternal(workspaceId, path)) {
        const { file } = await localOfficeFiles.resolve(workspaceId, path);
        fileDeliveries!.registry(workspaceId).resolve({ value: path, name: file.name, preview: "document", exists: true,
          size: file.sizeBytes ?? undefined, updatedAt: file.updatedAt ?? undefined, contentType: file.mimeType });
        return;
      }
      const workspace = await resolveWorkspaceWithoutBootstrap(config, workspaceId);
      const targets = await resolveWorkspaceArtifactTargets(workspace.path, [{ kind: "file", value: path }]);
      const target = targets[0];
      if (target?.exists) fileDeliveries!.registry(workspaceId).resolve({ value: String(target.value), name: String(target.name), preview: String(target.preview), exists: true,
        size: typeof target.size === "number" ? target.size : undefined, updatedAt: typeof target.updatedAt === "number" ? target.updatedAt : undefined,
        contentType: typeof target.contentType === "string" ? target.contentType : undefined });
    },
    onModified: (...args) => fileDeliveries!.bindOfficeModification(...args),
    onOwnership: async (workspaceId, path, owner) => {
      if (localOfficeFiles.isExternal(workspaceId, path)) {
        localOfficeFiles.setOwner(workspaceId, path, owner);
        return;
      }
      fileDeliveries!.registry(workspaceId).setEditingOwner(path, owner);
    },
    isBusy: (workspaceId, sessionId) => Boolean(sessionMutations.getActive(workspaceId, sessionId)),
    async activityBlocker(workspaceId, sessionId, documentId) {
      const workspace = await resolveWorkspaceWithoutBootstrap(config, workspaceId);
      if (await readSessionActivity(config, workspace, sessionId, AbortSignal.timeout(5_000)) !== "idle") return "running";
      // TIPS: 已结束的运行仍可能在保存 Office 产物；只等待当前文档的交付，不等待无关媒体任务。
      const delivery = fileDeliveries!.registry(workspaceId).list(sessionId);
      return delivery.turns.some((turn) => ["collecting", "finalizing"].includes(turn.status) && turn.targets.some((target) => target.documentId === documentId && target.status === "pending")) ? "finalizing" : null;
    },
  });
  const hostMarketplaceEnvironmentId = await deriveHostMarketplaceEnvironmentId(config);
  const hostMarketplaceMigrationAuthority = Object.freeze({});
  let hostMarketplacePlugins: HostMarketplacePluginRegistry | undefined;
  let hostMarketplaceMigration: HostMarketplaceMigrationCoordinator | undefined;
  let hostMarketplaceStarting = true;
  try {
    hostMarketplacePlugins = await createHostMarketplacePluginRegistry({
      ...hostMarketplacePluginRegistryOptions(config),
      readMcpOverlay: async () => readHostMarketplaceMcpOverlay(config),
      applyMcpOverlay: async (overlay) => {
        if (hostMarketplaceStarting) {
          writeHostMarketplaceMcpOverlay(config, overlay);
          return;
        }
        await synchronizeHostMarketplaceMcpOverlay(config, overlay, engineMcpServerState);
      },
      findWorkspaceConflicts: async (pluginId) => {
        const conflicts: string[] = [];
        for (const workspace of config.workspaces) {
          const installed = (await readInstalledCloudPlugins(config, workspace.id)).plugins[pluginId];
          if (installed && hasLocalMaterialization(installed)) {
            conflicts.push(workspace.id);
          }
        }
        return conflicts;
      },
      migrationAuthority: hostMarketplaceMigrationAuthority,
    });
    await hostMarketplacePlugins.startupRecoverOperations();
    hostMarketplaceMigration = await createHostMarketplaceMigrationCoordinator({
      config,
      registry: hostMarketplacePlugins,
      authority: hostMarketplaceMigrationAuthority,
      environmentId: hostMarketplaceEnvironmentId,
      synchronizeEngine: (workspace, mutation) => reconcileCloudPluginEngineMutation(config, workspace, mutation, engineMcpServerState),
    });
    await hostMarketplaceMigration.recoverNonterminal();
    await hostMarketplacePlugins.startupDeactivate();
    writeHostMarketplaceMcpOverlay(config, await hostMarketplacePlugins.getMcpOverlay());
    hostMarketplaceStarting = false;
  } catch (error) {
    hostMarketplacePlugins?.close();
    hostMarketplaceMigration?.close();
    invalidateEngineMcpServerState(config, engineMcpServerState);
    watcherHandle.close();
    internalReloadDispatchers.delete(config);
    sessionPendingOperations.close();
    sessionModelPreferences.close();
    sessionRunJournal.close();
    void goalCoordinatorRef.current?.close();
    goalStore.close();
    clearHostMarketplaceMcpOverlay(config);
    throw error;
  }
  if (!hostMarketplacePlugins) throw new Error("Host Marketplace registry failed to initialize");
  if (!hostMarketplaceMigration) throw new Error("Host Marketplace migration coordinator failed to initialize");
  let sessionPendingOperationPump: SessionPendingOperationPump | null = null;
  let sessionPendingOperationsClosed = false;
  const closeSessionPendingOperations = () => {
    if (sessionPendingOperationsClosed) return;
    sessionPendingOperationsClosed = true;
    sessionPendingOperations.close();
    sessionModelPreferences.close();
  };
  const automationRepository = await AutomationRepository.open(config);
  const mediaGenerationRepository = await MediaGenerationRepository.open(config);
  const imageGenerationRepository = await ImageGenerationRepository.open(config);
  const sessionPermissionStore = await SessionPermissionModeStore.open(config);
  const sessionResponseLanguageStore = await SessionResponseLanguageStore.open(config);
  const reviewProvider = new ConnectGithubReviewProvider({ config });
  const reviewService = options.reviewService ?? new ReviewReadService(reviewProvider);
  const reviewWorkflow = new ReviewWorkflow({
    provider: reviewProvider,
    directory: join(runtimeStorageDir(config), "review-workflows"),
    repositoryContext: loadReviewRepositoryContext,
    prepareWorkspace: async ({ review, previous, sourceWorkspace }) => {
      const workspace = await prepareCodeReviewWorkspace({ config, review, previous });
      await ensureWorkspaceFiles(workspace.path, workspace.preset);
      await seedJuggleWorkWorkspaceConfigIfEmpty(
        config,
        workspace.id,
        defaultWorkspaceJuggleWorkConfig(workspace.path, workspace.preset),
      );
      if (!config.workspaces.some((item) => item.id === workspace.id)) {
        config.workspaces.push(workspace);
      }
      if (!config.authorizedRoots.some((root) => resolve(root) === resolve(workspace.path))) {
        config.authorizedRoots.push(workspace.path);
      }
      if (sourceWorkspace && sourceWorkspace.id !== workspace.id) {
        const sourceEffective = await readEffectiveWorkspaceOpencodeConfig(config, sourceWorkspace);
        const sourceRuntime = await readRuntimeOpencodeConfig(config, sourceWorkspace.id);
        await writeRuntimeOpencodeConfig(config, workspace.id, (current) => ({
          ...current,
          ...(isRecord(sourceEffective.provider) ? { provider: sourceEffective.provider } : {}),
          ...(Array.isArray(sourceEffective.disabled_providers)
            ? { disabled_providers: sourceEffective.disabled_providers.filter((item): item is string => typeof item === "string") }
            : sourceRuntime.disabled_providers ? { disabled_providers: sourceRuntime.disabled_providers } : {}),
        }));
      }
      await persistServerWorkspaceState(config);
      return workspace;
    },
    analyze: async ({ workspace, title, sessionId, prompt, model, signal, onSession }) => {
      const client = createWorkspaceOpencodeClient(config, workspace);
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
      let id = sessionId;
      if (id) {
        const existing = await client.session.get({ sessionID: id }, { signal: deadline }).catch(() => null);
        if (!existing?.data?.id) id = undefined;
        else if (existing.data.title !== title) await client.session.update({ sessionID: id, title }, { signal: deadline });
      }
      if (!id) {
        const created = await client.session.create({ title, permission: [{ permission: "*", pattern: "*", action: "deny" }] }, { signal: deadline });
        id = created.data?.id;
        if (!id) throw new Error("Could not create the AI review task.");
        await onSession(id);
      }
      const abort = () => { void client.session.abort({ sessionID: id }).catch(() => undefined); };
      deadline.addEventListener("abort", abort, { once: true });
      try {
        deadline.throwIfAborted();
        const response = await client.session.prompt({ sessionID: id, ...(model ? { model } : {}), system: REVIEW_ANALYSIS_SYSTEM, tools: {}, parts: [{ type: "text", text: prompt }] }, { signal: deadline });
        if (response.error || response.data?.info.error) throw new Error("AI review failed.");
        return response.data?.parts.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n") ?? "";
      } finally { deadline.removeEventListener("abort", abort); }
    },
    createConversation: async ({ workspace, title, sessionId }) => {
      const client = createWorkspaceOpencodeClient(config, workspace);
      const deadline = AbortSignal.timeout(30_000);
      let id = sessionId;
      if (id) {
        const existing = await client.session.get({ sessionID: id }, { signal: deadline }).catch(() => null);
        if (!existing?.data?.id) id = undefined;
        else if (existing.data.title !== title) await client.session.update({ sessionID: id, title }, { signal: deadline });
      }
      if (!id) {
        const created = await client.session.create({ title, permission: [{ permission: "*", pattern: "*", action: "deny" }] }, { signal: deadline });
        id = created.data?.id;
      }
      if (!id) throw new Error("Could not create the pull request conversation.");
      return id;
    },
    createFix: async ({ workspace, title, prompt }) => {
      const client = createWorkspaceOpencodeClient(config, workspace);
      const created = await client.session.create({ title });
      const id = created.data?.id;
      if (!id) throw new Error("Could not create the fix task.");
      await dispatchSessionPromptAsync(config, workspace, id, { parts: [{ type: "text", text: prompt }] });
      return id;
    },
  });
  const migratedLegacyFullAccessCount = await migrateTrustedLegacyLocalHostFullAccess({
    config,
    store: sessionPermissionStore,
  });
  if (migratedLegacyFullAccessCount > 0) {
    logger.log("info", "session-permission:migrated-legacy-local-host", {
      modes: migratedLegacyFullAccessCount,
    });
  }
  const sessionPermissionRootLocks = new RootSerialization();
  const sessionPermissionBroker = new SessionPermissionBroker({
    resolveOpencodeDirectory,
    store: sessionPermissionStore,
    config,
    tokens,
    resolveWorkspace,
    createWorkspaceOpencodeClient,
    interactionResolutions,
    rootLocks: sessionPermissionRootLocks,
    log: (event, fields) => logger.log("info", event, fields),
  });
  const localAutomationEnabled = resolveLocalAutomationEnabled();
  // TIPS: resolveAuth 的真实生产落点是 githubEventAuthStore——渲染进程登录后通过
  // PUT /automations/github-event-auth 把云端 session 推进来（见 routes/automations.ts）。
  // 环境变量（github-event-auth.ts）是它的兜底，只在渲染进程还没推送过、或者开发者手动
  // 覆盖时才会用到；resolveAuth 每次调用都重新读，凭据缺失时下游的每个方法各自优雅降级，
  // 不需要在这里判断"要不要构造这个 client"。设备身份（deviceId）是独立的一条——本地
  // 生成、持久化在这个进程自己的数据目录里，不经过渲染进程，也不需要登录态（见
  // device-identity.ts），jugglework-server 那边这几个端点已经不再要求远程控制那套
  // agent token 了（design.md 决策 12）。
  const githubEventAuthStore = new GithubEventAuthStore();
  const githubEventRelayClient: GithubEventRelayClient = createGithubEventRelayClient(
    async () => githubEventAuthStore.get() ?? resolveGithubEventAuthFromEnv(),
    () => readAutomationDeviceId(config),
  );
  const mediaCredentials = createWorkspaceProviderCredentialResolver({ config, env });
  const automationExecutor = new AutomationExecutor({
    config,
    repository: automationRepository,
    filterProviderCatalog: mediaCredentials.filterCatalog,
    registerWorkspace: async (workspace) => {
      await ensureWorkspaceFiles(workspace.path, "starter");
      await seedJuggleWorkWorkspaceConfigIfEmpty(config, workspace.id, defaultWorkspaceJuggleWorkConfig(workspace.path, "starter"));
      const added = !config.workspaces.some((item) => item.id === workspace.id);
      if (added) config.workspaces.push(workspace);
      if (!config.authorizedRoots.includes(workspace.path)) config.authorizedRoots.push(workspace.path);
      await persistServerWorkspaceState(config);
      if (added) restartReloadWatchers();
      return resolveWorkspace(config, workspace.id);
    },
    resolveWorkspace,
    createWorkspaceOpencodeClient,
    sessionMutations,
    githubEventRelay: githubEventRelayClient,
    // TIPS: 复用这个产品里已经在用的"工作区 MCP 条目 + 热同步进正在跑的引擎"这套机制
    // （`jugglework-cloud`/插件分发的 MCP 走的就是这条路，见 mcp.ts 的 addMcp 和下面
    // syncRuntimeMcpToOpencodeEngine 的路由用法），不是新架构——只是这次挂的是运行期现铸
    // 的 GitHub 写回 token，不是用户手填的凭据。GitHub 官方托管的远程 MCP 端点认
    // `Authorization: Bearer <token>`，GitHub App 安装令牌可以直接当这个 Bearer token 用。
    writeBackMcp: {
      upsert: async (workspace, name, grant) => {
        await addMcp(config, workspace.id, name, {
          type: "remote",
          url: GITHUB_APP_WRITEBACK_MCP_URL,
          headers: { Authorization: `Bearer ${grant.token}` },
        });
        // Hot-sync into the running engine so this run's session can see the
        // tool immediately, without waiting for an engine rebuild — same
        // reasoning as the interactive mcp.add route (see server.ts's
        // `/workspace/:id/mcp` POST handler).
        await syncRuntimeMcpToOpencodeEngine(config, workspace, [name], undefined, engineMcpServerState).catch(() => undefined);
      },
    },
  });
  const automationScheduler = new AutomationScheduler({
    repository: automationRepository,
    executor: automationExecutor,
    log: (event, fields) => logger.log("info", event, fields),
  });
  const automationEventPipeline = new AutomationEventPipeline({ repository: automationRepository });
  const automationEventPoller = new AutomationEventPoller({
    relay: githubEventRelayClient,
    pipeline: automationEventPipeline,
    repository: automationRepository,
    // TIPS: 轮询器自己不执行任何运行——它只把认领到的事件投递变成数据库里的 queued 运行
    // 记录（AutomationEventPipeline.processOne 内部调用 repository.claimEventRun 做的），
    // 真正的执行派发复用 AutomationScheduler 已有的 pump/execute 机制：notifyChanged 会
    // 立即触发一次 wake，wake 里的 pump 会捡起任何 state==="queued" 的运行快照，不区分
    // 它是时钟触发的还是事件触发的。见 scheduler.ts 的 pump()。
    onDispatched: () => automationScheduler.notifyChanged(),
    log: (event, fields) => logger.log("info", event, fields),
  });
  // TIPS: 少了这个，本地"已启用"的事件触发自动化在服务端等于不存在——见
  // subscription-sync.ts 顶部注释；轮询器/认领/解析全都建好了，但没有它，服务端
  // routeAutomationEvent 找不到任何订阅，enqueuedCount 恒为 0。
  const automationSubscriptionSync = new AutomationSubscriptionSync({
    relay: githubEventRelayClient,
    repository: automationRepository,
    // TIPS: 任务 6.1——账号切换检测的信号来源。跟 resolveAuth 同一个落点
    // （githubEventAuthStore），渲染进程登录/登出/切换账号时会一起推过来（见
    // desktop-config-provider.tsx），不需要另开一条通道。
    currentAccountId: () => githubEventAuthStore.getAccountId(),
    log: (event, fields) => logger.log("info", event, fields),
  });
  const videoSubmissionEnabled = /^(1|true|yes)$/i.test(process.env.JUGGLEWORK_VIDEO_GENERATION_ENABLED?.trim() ?? "");
  const submittedVideoCredentials = createWorkspaceProviderCredentialResolver({ config, env, reconcileSubmittedVideo: true });
  const resolveMediaWorkspace = (context: Record<string, unknown>) => {
    const workspaceId = typeof context.workspaceId === "string" ? context.workspaceId.trim() : typeof context.workspaceID === "string" ? context.workspaceID.trim() : "";
    const directory = typeof context.directory === "string" ? resolve(context.directory) : typeof context.worktree === "string" ? resolve(context.worktree) : "";
    const matches = config.workspaces.filter((workspace) => workspaceId
      ? workspace.id === workspaceId
      : Boolean(directory) && (directory === resolve(workspace.path) || directory.startsWith(`${resolve(workspace.path)}${sep}`)));
    if (matches.length !== 1) throw new ApiError(400, "video_workspace_ambiguous", "Video generation requires one explicit active workspace.");
    return matches[0];
  };
  const resolveMediaRuntime = async (workspace: WorkspaceInfo, reconcile = false) => {
    const scopeCurrent = mediaCredentials.capture(workspace.id);
    const runtimeConfig = await readEffectiveWorkspaceOpencodeConfig(config, workspace);
    const credentials = reconcile ? submittedVideoCredentials : mediaCredentials;
    const adapters = await openAiCompatibleVideoAdapters(
      runtimeConfig,
      workspace.id,
      async (input) => {
        const key = await credentials.resolve(input);
        return !reconcile && isManagedProvider(input.providerID, input.providerConfig, input.declaredEnvKeys) && !scopeCurrent() ? null : key;
      },
      (input) => credentials.organizationProviderProvenance(input),
      reconcile ? undefined : (_workspaceId, providerID, providerConfig) => isManagedProvider(providerID, providerConfig)
        ? () => {
          if (!scopeCurrent()) throw new VideoSubmissionError("rejected", "managed_provider_scope_unavailable", "Managed model scope is unavailable.");
        }
        : undefined,
    );
    const providerRecords = ensurePlainObject(runtimeConfig.provider);
    const catalog: ProviderCatalogSnapshot = {
      connected: Object.keys(providerRecords),
      all: Object.entries(providerRecords).map(([id, raw]) => {
        const record = ensurePlainObject(raw);
        return { id, name: typeof record.name === "string" ? record.name : id, models: ensurePlainObject(record.models) };
      }),
    };
    const credentialReady = async (ref: { providerID: string; modelID: string }) => {
      const provider = ensurePlainObject(providerRecords[ref.providerID]);
      const keys = Array.isArray(provider.env) ? provider.env.filter((key): key is string => typeof key === "string") : [];
      return Boolean(await mediaCredentials.resolve({ workspaceId: workspace.id, providerID: ref.providerID, modelID: ref.modelID, declaredEnvKeys: keys, providerConfig: provider }));
    };
    const disabledProviders = Array.isArray(runtimeConfig.disabled_providers)
      ? runtimeConfig.disabled_providers.filter((providerID): providerID is string => typeof providerID === "string")
      : [];
    return { adapters, catalog, credentialReady, providerRecords, disabledProviders, scopeCurrent };
  };
  const mediaGenerationWorker = new MediaGenerationWorker({
    repository: mediaGenerationRepository,
    resolveAdapters: async (workspaceId) => {
      const workspace = config.workspaces.find((candidate) => candidate.id === workspaceId);
      return workspace ? (await resolveMediaRuntime(workspace, true)).adapters : [];
    },
    workspaceRoot: (workspaceId) => config.workspaces.find((workspace) => workspace.id === workspaceId)?.path ?? null,
  });
  const submissionEligibleModels = (workspaceId: string, models: Awaited<ReturnType<typeof listReadyVideoModels>>) =>
    filterVideoSubmissionEligibleModels({
      models,
      explicitFlagEnabled: videoSubmissionEnabled,
      isOrganizationImportedModel: async (model) => {
        const runtime = await resolveMediaRuntime(config.workspaces.find((workspace) => workspace.id === workspaceId)!);
        const provider = ensurePlainObject(runtime.providerRecords[model.providerID]);
        const declaredEnvKeys = Array.isArray(provider.env) ? provider.env.filter((key): key is string => typeof key === "string") : [];
        return Boolean(await mediaCredentials.organizationProviderProvenance({ workspaceId, ...model, declaredEnvKeys, providerConfig: provider }));
      },
    });
  const mediaGenerationRuntime = {
    async status(context: Record<string, unknown>) {
      const workspace = resolveMediaWorkspace(context);
      const runtime = await resolveMediaRuntime(workspace);
      const models = (await discoverVideoModels({ catalog: runtime.catalog, disabledProviders: runtime.disabledProviders, supportsAdapter: (ref) => runtime.adapters.some((adapter) => adapter.matches(ref)), credentialReady: runtime.credentialReady })).filter((model) =>
        !isManagedProvider(model.ref.providerID, runtime.providerRecords[model.ref.providerID]) || (runtime.scopeCurrent() && model.availability === "ready"));
      const eligible = await submissionEligibleModels(workspace.id, models.filter((model) => model.availability === "ready"));
      const visible = (model: { ref: { providerID: string } }) => runtime.scopeCurrent() || !isManagedProvider(model.ref.providerID, runtime.providerRecords[model.ref.providerID]);
      return { submissionEnabled: eligible.some(visible), models: models.filter(visible).map((model) => ({ ...model,
        ...(isManagedProvider(model.ref.providerID, runtime.providerRecords[model.ref.providerID]) ? { managed: true } : {}),
      })) };
    },
    async listModels(mode: import("@jugglework/types/media-generation").VideoGenerationMode | undefined, context: Record<string, unknown>) {
      const workspace = resolveMediaWorkspace(context);
      const runtime = await resolveMediaRuntime(workspace);
      const ready = await listReadyVideoModels({ catalog: runtime.catalog, disabledProviders: runtime.disabledProviders, ...(mode ? { mode } : {}), supportsAdapter: (ref) => runtime.adapters.some((adapter) => adapter.matches(ref)), credentialReady: runtime.credentialReady });
      const models = (await submissionEligibleModels(workspace.id, ready)).filter((model) =>
        !isManagedProvider(model.ref.providerID, runtime.providerRecords[model.ref.providerID]) || runtime.scopeCurrent());
      return models.length || !mode ? { ok: true, models: models.map((model) => ({ ...model,
        ...(isManagedProvider(model.ref.providerID, runtime.providerRecords[model.ref.providerID]) ? { managed: true } : {}),
      })) } : noVideoModelResult(mode);
    },
    async generate(input: { prompt: string; mode: import("@jugglework/types/media-generation").VideoGenerationMode; model?: { providerID: string; modelID: string }; sourceImagePath?: string; durationSeconds?: number; resolution?: string; clientRequestId: string }, context: Record<string, unknown>) {
      const workspace = resolveMediaWorkspace(context);
      const sessionId = typeof context.sessionID === "string"
        ? context.sessionID
        : typeof context.sessionId === "string" ? context.sessionId : undefined;
      const submission = { workspace, sessionId, clientRequestId: input.clientRequestId, prompt: input.prompt, mode: input.mode,
        ...(input.sourceImagePath ? { sourceImagePath: input.sourceImagePath } : {}),
        options: { ...(input.durationSeconds ? { durationSeconds: input.durationSeconds } : {}), ...(input.resolution ? { resolution: input.resolution } : {}) } };
      const existing = mediaGenerationRepository.getByRequest(workspace.id, sessionId, input.clientRequestId);
      if (existing) {
        // An exact retry may retrieve the original job even after its model is hidden.
        // No adapters are available here, so this path can never start an upstream request.
        const replay = new MediaGenerationService({ repository: mediaGenerationRepository, adapters: [], submissionEnabled: false });
        return { job: publicVideoGenerationJob(await replay.submit({ ...submission, model: input.model ?? existing.model })) };
      }
      const runtime = await resolveMediaRuntime(workspace);
      const discovered = await listReadyVideoModels({ catalog: runtime.catalog, disabledProviders: runtime.disabledProviders, mode: input.mode, supportsAdapter: (ref) => runtime.adapters.some((adapter) => adapter.matches(ref)), credentialReady: runtime.credentialReady });
      const ready = (await submissionEligibleModels(workspace.id, discovered)).filter((model) =>
        !isManagedProvider(model.ref.providerID, runtime.providerRecords[model.ref.providerID]) || runtime.scopeCurrent());
      const selected = input.model ? ready.find((item) => item.ref.providerID === input.model?.providerID && item.ref.modelID === input.model?.modelID) : ready[0];
      if (!selected) return noVideoModelResult(input.mode);
      const selectedProvider = ensurePlainObject(runtime.providerRecords[selected.ref.providerID]);
      const selectedEnvKeys = Array.isArray(selectedProvider.env)
        ? selectedProvider.env.filter((key): key is string => typeof key === "string")
        : [];
      const submissionEnabled = videoSubmissionAllowed({
        explicitFlagEnabled: videoSubmissionEnabled,
        organizationImportedModel: Boolean(await mediaCredentials.organizationProviderProvenance({
          workspaceId: workspace.id,
          ...selected.ref,
          declaredEnvKeys: selectedEnvKeys,
          providerConfig: selectedProvider,
        })),
      });
      const service = new MediaGenerationService({
        repository: mediaGenerationRepository,
        adapters: runtime.adapters,
        submissionEnabled,
        onSubmitted: (job, adapter) => mediaGenerationWorker.rememberAdapter(job, adapter),
        audit: (event) => { void recordAudit(workspace.path, {
          id: event.jobId,
          workspaceId: event.workspaceId,
          actor: { type: "host" },
          action: event.action,
          target: `media-generation-job:${event.jobId}`,
          summary: `${event.mode} ${event.providerID}/${event.modelID} ${event.status}`,
          timestamp: Date.now(),
        }); },
      });
      const messageId = typeof context.messageID === "string" ? context.messageID : typeof context.messageId === "string" ? context.messageId : undefined;
      const origin = sessionId && messageId ? await fileDeliveries!.bindMediaSubmission(workspace.id, sessionId, messageId, input.clientRequestId) : null;
      let job;
      try {
        if (isManagedProvider(selected.ref.providerID, selectedProvider) && !runtime.scopeCurrent()) throw new ApiError(403, "managed_provider_scope_unavailable", "Managed model scope is unavailable.");
        job = await service.submit({ ...submission, model: selected.ref });
      } catch (error) {
        if (origin && !mediaGenerationRepository.getByRequest(workspace.id, sessionId, input.clientRequestId)) {
          fileDeliveries!.registry(workspace.id).fail(origin, `media:${input.clientRequestId}`, "媒体任务提交失败", false);
        }
        throw error;
      }
      mediaGenerationWorker.wake();
      return { job: publicVideoGenerationJob(job) };
    },
    async getJob(jobId: string, context: Record<string, unknown>) {
      const workspace = resolveMediaWorkspace(context);
      const job = mediaGenerationRepository.get(jobId);
      if (!job || job.workspaceId !== workspace.id) throw new ApiError(404, "video_job_not_found", "Video job not found");
      return { job: publicVideoGenerationJob(job) };
    },
    async cancelJob(jobId: string, context: Record<string, unknown>) {
      const workspace = resolveMediaWorkspace(context);
      const job = mediaGenerationRepository.get(jobId);
      if (!job || job.workspaceId !== workspace.id) throw new ApiError(404, "video_job_not_found", "Video job not found");
      const cancelled = mediaGenerationRepository.requestCancellation(jobId);
      mediaGenerationWorker.wake();
      return { job: publicVideoGenerationJob(cancelled) };
    },
  };
  const imageGenerationRuntime = new ToonflowImageRuntime({ config, env, repository: imageGenerationRepository });
  const referenceMediaTools = options.referenceMediaTools;
  const requireVideoWorkshop = async () => {
    const available = options.videoWorkshopAvailable;
    if (available && !await available().catch(() => false)) {
      throw new ApiError(403, "video_workshop_unavailable", "请先安装视频工坊插件");
    }
  };
  const motionReferenceJobs = isLocalReferenceServer(config)
    ? new ReferenceJobs(join(runtimeStorageDir(config), "motion-reference"), {
      analyze: (file, dir, signal) => analyzeReference(file, dir, signal, referenceMediaTools),
    })
    : undefined;
  const { routes, reconcileWorkspaceActiveRuns, startGoalRunInternally, abortGoalRunInternally } = createRoutes(
    config,
    approvals,
    tokens,
    env,
    restartReloadWatchers,
    engineMcpServerState,
    sessionMutations,
    sessionRunJournal,
    sessionPendingOperations,
    sessionModelPreferences,
    () => sessionPendingOperationPump,
    interactionResolutions,
    automationRepository,
    automationScheduler,
    sessionPermissionStore,
    sessionResponseLanguageStore,
    sessionPermissionRootLocks,
    sessionPermissionBroker,
    (event, fields) => logger.log("info", event, fields),
    githubEventRelayClient,
    githubEventAuthStore,
    automationEventPoller,
    automationSubscriptionSync,
    reviewService,
    reviewWorkflow,
    mediaGenerationRuntime,
    imageGenerationRuntime,
    hostMarketplacePlugins,
    hostMarketplaceMigration,
    hostMarketplaceEnvironmentId,
    () => sessionMutations.listActive().length > 0,
    options.auditWriter ?? recordAudit,
    logger,
    fileDeliveries,
    officeDocuments,
    cloudDocTurns,
    cloudDocs,
    nativeActionTurns,
    nativeActions,
    exclusiveV2Prepare,
    localOfficeFiles,
    (automationId, prepareOptions) => automationExecutor.prepareSession(automationId, prepareOptions),
    goalStore,
    referenceMediaTools === null ? null : referenceMediaTools?.ffmpeg,
    motionReferenceJobs,
    requireVideoWorkshop,
    options.renderWebClone,
  );
  if (motionReferenceJobs) registerMotionReferenceRoutes(routes, motionReferenceJobs, ensureWritable);
  let closeHyperFrames: (() => Promise<void>) | undefined;
  if (options.hyperFramesRenderer && allowsHyperFramesChat(config)) {
    closeHyperFrames = registerHyperFramesChat(routes, {
      authorize: ctx => requireClientScope(ctx, "collaborator"),
      deliveries: fileDeliveries,
      async authorizeFilm(scope, scoped, id, signal) {
        ensureWritable(config);
        const { workspace } = await verifyHyperFramesScope(config, scope, signal);
        if (workspace.projectType === "game" || (!scoped && (workspace.projectType !== "motion" || workspace.motionProjectId !== id)))
          throw new ApiError(403, "motion_unavailable", "Invalid film");
      },
      renderer: options.hyperFramesRenderer,
      ffmpeg: referenceMediaTools === null ? null : referenceMediaTools?.ffmpeg,
      inspect: deliveryOptions.inspect,
      async directory(scope, signal) {
        return (await verifyHyperFramesScope(config, scope, signal)).workspace.path;
      },
      async messages(scope, signal) {
        const { workspace, client, revert } = await verifyHyperFramesScope(config, scope, signal);
        if (workspace.path !== scope.directory) {
          throw new ApiError(403, "hyperframes_denied", "Invalid workspace");
        }
        const result = await client.session.messages({ sessionID: scope.sessionId }, { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
        if (result.response.status !== 200 || !Array.isArray(result.data) || result.response.headers.has("x-next-cursor") ||
            result.response.headers.has("link")) throw new ApiError(403, "hyperframes_denied", "Incomplete session");
        return { messages: result.data, revert };
      },
      async openStore(directory) {
        const db = automationSqliteAdapter(await openRuntimeSqliteDatabase(runtimeDbPath(config)));
        try { return { store: new HyperFramesProjectStore(db, directory), close: db.close }; }
        catch (error) { db.close(); throw error; }
      },
    });
  }

  const closeWorkflows = await registerWorkflows(
    routes, config, (workspace) => createWorkspaceOpencodeClient(config, workspace, { workflow: true }),
    createWorkspaceProviderCredentialResolver({ config, env, readOnly: true }),
    interactionResolutions,
  );
  const sessionCreationLedger = createSessionCreationLedger();
  const serverOptions: {
    hostname: string;
    port: number;
    fetch: (request: Request) => Response | Promise<Response>;
  } = {
    hostname: config.host,
    port: config.port,
    fetch: async (request: Request) => {
      const url = new URL(request.url);
      const readCapabilities = /^(?:\/w\/([^/]+))?\/workspace\/([^/]+)\/session-read-capabilities$/.exec(url.pathname);
      const startedAt = Date.now();
      let authMode: AuthMode = "none";
      let proxyService: "opencode" | undefined;
      let proxyBaseUrl: string | undefined;
      let errorMessage: string | undefined;
      let candidateRead = false;
      const requestDiagnostics: NonNullable<RequestContext["requestDiagnostics"]> = {};

      const finalize = (response: Response) => {
        // A cached success or failure is not evidence after a reconnect.
        if (readCapabilities || candidateRead) response.headers.set("Cache-Control", "no-store");
        const wrapped = [hyperFramesChatPath, hyperFramesStudioPath, hyperFramesSyncHistoryPath].includes(url.pathname) ? response : withCors(response, request, config);
        if (config.logRequests) {
            logRequest({
              logger,
              request,
              response: wrapped,
              durationMs: Date.now() - startedAt,
              authMode,
              proxyService,
              proxyBaseUrl,
              error: errorMessage,
              requestDiagnostics,
            });
        }
        return wrapped;
      };

      const proxyWorkspaceOpencodeMount = async (mount: { workspaceId: string; restPath: string }) => {
        authMode = "client";
        try {
          const actor = await requireClient(request, config, tokens);
          if (selectsCandidate(mount.workspaceId)) throw new ApiError(404, "not_found", "Not found");
          assertOpencodeProxyAllowed(actor, request.method, mount.restPath);
          const workspace = await resolveWorkspace(config, mount.workspaceId);
          proxyService = "opencode";
          proxyBaseUrl = workspace.baseUrl?.trim() || undefined;
          const response = await proxyOpencodeRequest({
            config,
            request,
            url,
            workspace,
            proxyPath: mount.restPath,
            creationActor: actor,
            sessionCreationLedger,
            sessionMutations,
            providerCredentials: mediaCredentials,
          });
          return finalize(response);
        } catch (error) {
          const apiError = error instanceof ApiError
            ? error
            : new ApiError(500, "internal_error", "Unexpected server error");
          errorMessage = apiError.message;
          return finalize(jsonResponse(formatError(apiError), apiError.status));
        }
      };

      if (request.method === "OPTIONS") {
        return finalize(new Response(null, { status: 204 }));
      }

      if (readCapabilities) {
        // Discovery is for the exact host-bound workspace only, never an alias
        // or a nested workspace different from the mount. No upstream probing.
        let exactBinding = false;
        try {
          const id = decodeURIComponent(readCapabilities[2]);
          exactBinding = id === workspaceCandidate?.workspaceId &&
            (readCapabilities[1] === undefined || decodeURIComponent(readCapabilities[1]) === id);
        } catch { /* malformed identifiers do not match a binding */ }
        if (!exactBinding) return finalize(jsonResponse({ code: "not_found", message: "Not found" }, 404));
      }

      const canonicalOpencodeMount = parseWorkspaceOpencodeMount(url.pathname);
      const isCandidateStatusRead = (mount: ReturnType<typeof parseWorkspaceOpencodeMount>) =>
        request.method === "GET" && mount?.restPath === "/opencode/session/status" && selectsCandidate(mount.workspaceId);
      if (canonicalOpencodeMount && !isCandidateStatusRead(canonicalOpencodeMount)) {
        return proxyWorkspaceOpencodeMount(canonicalOpencodeMount);
      }

      const mount = parseWorkspaceMount(url.pathname);
      if (mount && (mount.restPath === "/opencode" || mount.restPath.startsWith("/opencode/"))) {
        return proxyWorkspaceOpencodeMount(mount);
      }

      // Allow clients to use a mounted base URL (e.g. http://host:8787/w/<id>) while
      // still calling the existing /workspace/:id/* API surface.
      // Example: baseUrl + "/workspace/<id>/plugins" => "/w/<id>/workspace/<id>/plugins".
      // We strip the mount prefix and route-match on the rest path.
      //
      // Important: when using a mounted base URL, enforce that the nested /workspace/:id
      // matches the mount workspace id to preserve the "single-workspace" mental model.
      if (mount && mount.restPath.startsWith("/workspace/")) {
        const match = mount.restPath.match(/^\/workspace\/([^/]+)/);
        const nestedId = match?.[1] ? decodeURIComponent(match[1]) : null;
        if (nestedId && nestedId !== mount.workspaceId) {
          errorMessage = "not_found";
          return finalize(jsonResponse({ code: "not_found", message: "Not found" }, 404));
        }
        url.pathname = mount.restPath;
      }

      if (url.pathname === "/opencode" || url.pathname.startsWith("/opencode/")) {
        authMode = "client";
        proxyBaseUrl = config.workspaces[0]?.baseUrl?.trim() || undefined;
        try {
          const actor = await requireClient(request, config, tokens);
          if (selectsCandidate(config.workspaces[0]?.id)) throw new ApiError(404, "not_found", "Not found");
          assertOpencodeProxyAllowed(actor, request.method, url.pathname);
          proxyService = "opencode";
          const response = await proxyOpencodeRequest({
            config,
            request,
            url,
            workspace: config.workspaces[0],
            creationActor: actor,
            sessionCreationLedger,
            sessionMutations,
            providerCredentials: mediaCredentials,
          });
          return finalize(response);
        } catch (error) {
          const apiError = error instanceof ApiError
            ? error
            : new ApiError(500, "internal_error", "Unexpected server error");
          errorMessage = apiError.message;
          return finalize(jsonResponse(formatError(apiError), apiError.status));
        }
      }

      // Select before matching a command, never on an upstream error. All
      // session operations not yet qualified stay closed for this workspace.
      const candidateStatusRead = isCandidateStatusRead(parseWorkspaceOpencodeMount(url.pathname));
      const sessionWorkspace = candidateRoutes && /^\/workspace\/([^/]+)\/(?:sessions(?:\/|$)|session-runs(?:\/|$)|session-run-terminals\/?$|blueprint\/sessions\/materialize\/?$)/.exec(url.pathname);
      const table = candidateRoutes && (readCapabilities || candidateStatusRead || (sessionWorkspace && selectsCandidate(decodeURIComponent(sessionWorkspace[1])))) ? candidateRoutes : routes;
      candidateRead = request.method === "GET" && table === candidateRoutes;
      const route = matchRoute(table, request.method, url.pathname);
      if (!route) {
        errorMessage = "not_found";
        return finalize(jsonResponse({ code: "not_found", message: "Not found" }, 404));
      }

      authMode = route.auth;
      try {
        const actor =
          route.auth === "host-token"
            ? requireHostToken(request, config)
            : route.auth === "host"
              ? await requireHost(request, config, tokens)
              : route.auth === "client"
                ? await requireClient(request, config, tokens)
                : undefined;
        if (workspaceCandidate && route.params.id !== workspaceCandidate.workspaceId &&
            [route.params.sessionId, route.params.parentSessionId, route.params.childSessionId].some(id => id && workspaceCandidate.owns(id.trim())))
          throw new ApiError(404, "session_not_found", "Session not found");
        if (/^(?:\/motion-reference(?:\/|$)|\/workspace\/[^/]+\/motion(?:-chat$|\/|$))/.test(url.pathname)) {
          await requireVideoWorkshop();
        }
        const response = await route.handler({
          request,
          url,
          params: route.params,
          config,
          approvals,
          reloadEvents,
          tokens,
          actor,
          requestDiagnostics,
        });
        return finalize(response);
      } catch (error) {
        if (!(error instanceof ApiError)) {
          console.error("[jugglework-server] Unhandled error:", error);
        }
        const apiError = error instanceof ApiError
          ? error
          : new ApiError(500, "internal_error", "Unexpected server error");
        errorMessage = apiError.message;
        const response = jsonResponse(formatError(apiError), apiError.status);
        const isAgentDiagnosticsRequest =
          request.method === "POST" && /^\/workspace\/[^/]+\/diagnostics\/agent-context$/.test(url.pathname);
        if (isAgentDiagnosticsRequest) {
          // Every diagnostics error closes the connection because failures such
          // as cooldown or in-flight rejection happen before body consumption.
          // Abort after a short flush window so the stable JSON error reaches the
          // client before unread bytes and drip streams are actively terminated.
          response.headers.set("Connection", "close");
          const requestBody = request.body;
          if (requestBody) {
            setTimeout(() => {
              void requestBody.cancel(new Error("Agent diagnostics request was rejected")).catch(() => undefined);
            }, AGENT_DIAGNOSTICS_ERROR_FLUSH_MS);
          }
        }
        if (request.method === "POST" && /^(?:\/motion-reference(?:\/[^/]+\/cuts)?|\/workspace\/[^/]+\/motion-chat)$/.test(url.pathname) &&
            request.body && !request.bodyUsed) response.headers.set("Connection", "close");
        return finalize(response);
      }
    },
  };

  let server: ServeResult;
  try {
    server = await serve({
      ...serverOptions,
      idleTimeout: 120,
    });
  } catch (error) {
    invalidateEngineMcpServerState(config, engineMcpServerState);
    watcherHandle.close();
    internalReloadDispatchers.delete(config);
    closeSessionPendingOperations();
    sessionRunJournal.close();
    void goalCoordinatorRef.current?.close();
    goalStore.close();
    void automationEventPoller.dispose();
    void automationSubscriptionSync.dispose();
    void closeWorkflows();
    void automationScheduler.dispose();
    void reviewWorkflow.dispose();
    void reviewService.dispose();
    automationExecutor.dispose();
    automationRepository.close();
    mediaGenerationRepository.close();
    imageGenerationRepository.close();
    sessionPermissionStore.close();
    sessionResponseLanguageStore.close();
    hostMarketplaceMigration.close();
    hostMarketplacePlugins.close();
    clearHostMarketplaceMcpOverlay(config);
    await motionReferenceJobs?.dispose().catch(() => undefined);
    await officeDocuments.dispose();
    throw error;
  }

  sessionPendingOperationPump = createSessionPendingOperationPump({
    store: sessionPendingOperations,
    sessionMutations,
    async getSessionStatus(workspaceId, sessionId, signal) {
      // Pre-existing v1 records do not belong to the isolated candidate. Keep
      // both the pump and explicit re-enable from driving them via v1 here.
      if (selectsCandidate(workspaceId)) throw new ApiError(409, "candidate_remote_read_unsupported", "Remote session coordinator is unavailable");
      const workspace = await resolveWorkspaceWithoutBootstrap(config, workspaceId);
      const statuses = unwrapOpencodeResult(await createWorkspaceOpencodeClient(config, workspace).session.status(undefined, { signal }), "/session/status");
      if (!isRecord(statuses)) throw new ApiError(502, "opencode_invalid_response", "OpenCode returned invalid session status");
      const status = statuses[sessionId];
      if (status !== undefined && (!isRecord(status) || typeof status.type !== "string")) {
        throw new ApiError(502, "opencode_invalid_response", "OpenCode returned invalid session status");
      }
      if (isRecord(status) && status.type !== "idle") return "busy";
      const active = sessionMutations.getActive(workspaceId, sessionId);
      if (active && active.status !== "aborting") {
        const messages = unwrapOpencodeResult(await createWorkspaceOpencodeClient(config, workspace)
          .session.messages({ sessionID: sessionId, limit: 10 }, { signal }), "/session/message");
        if (!hasCurrentRunFinalResponse(messages, active.startedAt)) return "busy";
      }
      return "idle";
    },
    async admit(operation, signal) {
      if (selectsCandidate(operation.workspaceId)) throw new ApiError(409, "candidate_remote_read_unsupported", "Remote session coordinator is unavailable");
      const workspace = await resolveWorkspaceWithoutBootstrap(config, operation.workspaceId);
      if (workspace.workspaceType !== "remote") fileDeliveries.prepareAdmission({ workspaceId: workspace.id, sessionId: operation.sessionId, source: "remote-pending", id: operation.id });
      await admitOpencodePrompt(createWorkspaceOpencodeClient(config, workspace), {
        workspaceId: workspace.id,
        sessionId: operation.sessionId,
        source: "remote-pending",
        id: operation.id,
        prompt: { text: operation.prompt },
        delivery: operation.mode === "steer" ? "steer" : "queue",
      }, signal);
    },
  });

  // Automatic goal continuation is gated separately from goal creation, so it
  // can be switched off at runtime (JUGGLEWORK_GOAL_AUTO_CONTINUE=0) without
  // deleting goals or blocking manual Continue.
  const goalCoordinator = goalCoordinatorRef.current = createGoalCoordinator({
    store: goalStore,
    isAutoContinuationEnabled: () => !config.readOnly && resolveGoalAutoContinuationEnabled(),
    async getSessionStatus(goal, signal) {
      const workspace = await resolveWorkspaceWithoutBootstrap(config, goal.workspaceId);
      const statuses = unwrapOpencodeResult(await createWorkspaceOpencodeClient(config, workspace).session.status(undefined, { signal }), "/session/status");
      if (!isRecord(statuses)) throw new ApiError(502, "opencode_invalid_response", "OpenCode returned invalid session status");
      const status = statuses[goal.sessionId];
      return isRecord(status) && status.type !== "idle" ? "busy" : "idle";
    },
    async isSessionArchived(goal, signal) {
      const workspace = await resolveWorkspaceWithoutBootstrap(config, goal.workspaceId);
      const session = unwrapOpencodeResult(
        await createWorkspaceOpencodeClient(config, workspace).session.get({ sessionID: goal.sessionId }, { signal }),
        "/session/:id",
      );
      if (!isRecord(session)) throw new ApiError(502, "opencode_invalid_response", "OpenCode returned an invalid session");
      const archived = isRecord(session.time) ? session.time.archived : undefined;
      return typeof archived === "number" && archived > 0;
    },
    async stopBudgetRun(goal, runId) {
      await abortGoalRunInternally({ config, approvals, reloadEvents, tokens }, goal.workspaceId, goal.sessionId, runId);
    },
    async readTokens(goal, signal) {
      const workspace = await resolveWorkspaceWithoutBootstrap(config, goal.workspaceId);
      if (!goal.persistent) return null;
      const client = createWorkspaceOpencodeClient(config, workspace);
      // Limit reads in long pre-existing conversations. Fall back to a larger
      // window only if the goal itself spans the entire sample.
      for (const limit of [20, 200]) {
        const messages = unwrapOpencodeResult(await client.session.messages({ sessionID: goal.sessionId, limit }, { signal }), "/session/message");
        if (!Array.isArray(messages)) return null;
        if (limit === 20 && messages.length >= limit && !messages.some(m => m?.info?.time?.created < goal.persistent!.since)) continue;
        return persistentSessionTokens(messages, goal.persistent.since);
      }
      return null;
    },
    async hasPendingInteraction(goal) {
      const workspace = await resolveWorkspaceWithoutBootstrap(config, goal.workspaceId);
      // Include delegated child sessions: a child asking for approval also blocks the goal.
      const snapshot = await readInteractionSnapshot(createWorkspaceOpencodeClient(config, workspace), goal.sessionId, true);
      return snapshot.permissions.length > 0 || snapshot.questions.length > 0;
    },
    hasActiveRun: (goal) => sessionMutations.getActive(goal.workspaceId, goal.sessionId) !== null,
    async isGoalWorkspace(goal) {
      try {
        const workspace = await resolveWorkspaceWithoutBootstrap(config, goal.workspaceId);
        return workspace.workspaceType === "local" && !workspace.sandboxBackend;
      } catch {
        return false;
      }
    },
    isRunActive: (goal, runId) => sessionMutations.getActive(goal.workspaceId, goal.sessionId)?.runId === runId,
    async dispatch(input) {
      return startGoalRunInternally({ config, approvals, reloadEvents, tokens }, {
        workspaceId: input.goal.workspaceId,
        sessionId: input.goal.sessionId,
        idempotencyKey: input.idempotencyKey,
        prompt: input.prompt,
      });
    },
    log: (event, fields) => logger.log("info", event, fields),
  });
  if (!config.readOnly) goalCoordinator.start();

  if (localAutomationEnabled && !config.readOnly && config.workspaces.some((workspace) => workspace.workspaceType !== "remote")) {
    automationScheduler.start();
    // TIPS: 轮询器（task 3.1 的兜底通道）跟调度器同一个启用条件——resolveAuth 没配置时
    // 每一轮轮询都会在第一步 listPendingDeliveries 就优雅失败并记一条日志，不会因为没有
    // 真实凭据就抛出未处理异常或者搞垮启动流程，所以不需要额外判断"有没有凭据"才决定
    // 启不启动。
    automationEventPoller.start();
    automationSubscriptionSync.start();
  }
  if (!config.readOnly) {
    sessionPermissionBroker.start();
  }
  mediaGenerationWorker.start();
  const reconcileActiveSessionRuns = async (): Promise<ActiveSessionMutation[]> => {
    // Workspace registry updates are not an engine terminal signal. A reload
    // can temporarily remove an entry while the old engine is still running;
    // terminalizing here used to orphan the live engine and leave renderers
    // permanently projecting `busy`. Explicit workspace removal is already
    // fenced by prepareWorkspaceRemoval, while genuinely stale durable rows
    // are repaired once, after the registry has stabilized, during startup.
    const workspaceIds = new Set(sessionMutations.listActive().map((active) => active.workspaceId));
    for (const workspaceId of workspaceIds) {
      if (selectsCandidate(workspaceId)) continue;
      try {
        const workspace = await resolveWorkspaceWithoutBootstrap(config, workspaceId);
        await reconcileWorkspaceActiveRuns(workspace, AbortSignal.timeout(5_000));
      } catch {
        // Engine or storage uncertainty is fail closed; retry the exact run.
      }
    }
    return sessionMutations.listActive();
  };
  // Runtime-owned observer closes runs even when no Electron/phone/SSE consumer
  // exists. It only writes through the durable coordinator authority.
  const lifecycleObserver = setInterval(() => void reconcileActiveSessionRuns(), 1_000);
  lifecycleObserver.unref?.();

  return {
    ...server,
    ...(exclusiveV2Prepare && { exclusiveV2Prepare: exclusiveV2Prepare.host }),
    hasActiveSessionRuns: () => sessionMutations.listActive().length > 0,
    listActiveSessionRuns: () => sessionMutations.listActive(),
    reconcileActiveSessionRuns,
    stop: async () => {
      exclusiveV2Prepare?.host.close();
      clearInterval(lifecycleObserver);
      invalidateEngineMcpServerState(config, engineMcpServerState);
      watcherHandle.close();
      internalReloadDispatchers.delete(config);
      const errors: unknown[] = [];
      try { await workspaceCandidate?.close(); } catch (error) { errors.push(error); }
      try { await closeHyperFrames?.(); } catch (error) { errors.push(error); }
      try { await motionReferenceJobs?.dispose(); } catch (error) { errors.push(error); }
      automationExecutor.dispose();
      sessionPermissionBroker.stop();
      try { await automationEventPoller.dispose(); } catch (error) { errors.push(error); }
      try { await automationSubscriptionSync.dispose(); } catch (error) { errors.push(error); }
      try { await closeWorkflows(); } catch (error) { errors.push(error); }
      try { await automationScheduler.dispose(); } catch (error) { errors.push(error); }
      try { await mediaGenerationWorker.dispose(); } catch (error) { errors.push(error); }
      try { await officeDocuments!.dispose(); } catch (error) { errors.push(error); }
      try { await reviewWorkflow.dispose(); } catch (error) { errors.push(error); }
      try { await reviewService.dispose(); } catch (error) { errors.push(error); }
      let pendingPumpClosed = false;
      try { await sessionPendingOperationPump?.close(); pendingPumpClosed = true; } catch (error) {
        errors.push(error);
        // The pump is generation-fenced and cannot start more work. If a
        // non-cooperative transport eventually settles, release SQLite then.
        void sessionPendingOperationPump?.drained().then(closeSessionPendingOperations, () => undefined);
      }
      try { await server.stop(); } catch (error) { errors.push(error); }
      // A non-cooperative upstream call may still unwind through the queue
      // store. Keep that SQLite handle alive rather than closing under it.
      if (pendingPumpClosed) {
        try { closeSessionPendingOperations(); } catch (error) { errors.push(error); }
      }
      try { await goalCoordinatorRef.current?.close(); } catch (error) { errors.push(error); }
      try { sessionRunJournal.close(); } catch (error) { errors.push(error); }
      try { goalStore.close(); } catch (error) { errors.push(error); }
      try { automationRepository.close(); } catch (error) { errors.push(error); }
      try { mediaGenerationRepository.close(); } catch (error) { errors.push(error); }
      try { imageGenerationRepository.close(); } catch (error) { errors.push(error); }
      try { sessionPermissionStore.close(); } catch (error) { errors.push(error); }
      try { sessionResponseLanguageStore.close(); } catch (error) { errors.push(error); }
      try { hostMarketplaceMigration.close(); } catch (error) { errors.push(error); }
      try { hostMarketplacePlugins.close(); } catch (error) { errors.push(error); }
      clearHostMarketplaceMcpOverlay(config);
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, "Failed to stop JuggleWork server");
    },
  };
}

function buildOpencodeProxyUrl(baseUrl: string, path: string, search: string) {
  const target = new URL(baseUrl);
  const trimmedPath = path.replace(/^\/opencode/, "");
  target.pathname = trimmedPath.startsWith("/") ? trimmedPath : `/${trimmedPath}`;
  target.search = search;
  return target.toString();
}

function buildOpencodeDirectoryHeader(directory: string) {
  return /[^\x00-\x7F]/.test(directory) ? encodeURIComponent(directory) : directory;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (!isRecord(value)) return JSON.stringify(value);
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
    .join(",")}}`;
}

async function skipNoopOpencodeConfigPatch(input: {
  method: string;
  proxyPath: string;
  targetUrl: string;
  headers: Headers;
  body: ArrayBuffer | undefined;
}): Promise<Response | null> {
  if (input.method !== "PATCH" || normalizeOpencodeProxyPath(input.proxyPath) !== "/config" || !input.body) {
    return null;
  }

  let requested: unknown;
  try {
    requested = JSON.parse(new TextDecoder().decode(input.body));
  } catch {
    return null;
  }

  const getHeaders = new Headers(input.headers);
  getHeaders.delete("content-length");
  getHeaders.delete("content-type");
  let currentResponse: Response;
  try {
    currentResponse = await loopbackFetch(input.targetUrl, {
      method: "GET",
      headers: getHeaders,
    });
  } catch {
    return null;
  }
  if (!currentResponse.ok) return null;

  let current: unknown;
  try {
    current = JSON.parse(await currentResponse.text());
  } catch {
    return null;
  }
  if (stableJson(current) !== stableJson(requested)) return null;

  // Config.update returns the effective Config. Returning the matching GET
  // payload preserves that contract without forwarding a mtime-only write to
  // OpenCode, whose watcher would otherwise dispose active tool executions.
  return jsonResponse(current);
}

function createOpencodeDirectoryFetch(directory: string, workflow = false): typeof fetch {
  return Object.assign(
    (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const headers = new Headers(init?.headers ?? request.headers);
      headers.set("x-opencode-directory", buildOpencodeDirectoryHeader(directory));
      const next = new Request(request, { headers });
      // 工作流等待授权时保留原请求，超时由节点预算和授权期限控制。
      if (workflow && next.method === "POST" && new URL(next.url).pathname.endsWith("/message"))
        Object.assign(next, { timeout: false });
      return loopbackFetch(next);
    },
    { preconnect: fetch.preconnect },
  );
}

type OpencodeClientResult<T, E> =
  | { data: T | undefined; error: undefined; response: Response }
  | { data: undefined; error: E; response: Response };

function createWorkspaceOpencodeClient(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  options?: { boundedDiagnosticsReads?: boolean; workflow?: boolean; rejectRedirects?: boolean },
) {
  const connection = resolveWorkspaceOpencodeConnection(config, workspace);
  const directory = resolveOpencodeDirectory(workspace);
  const baseFetch = directory ? createOpencodeDirectoryFetch(directory, options?.workflow) : fetch;
  const clientFetch = options?.boundedDiagnosticsReads
    ? createAgentDiagnosticsEngineFetch(baseFetch)
    : options?.rejectRedirects ? ((input: Request, init?: RequestInit) => baseFetch(new Request(input, { ...init, redirect: "error" }))) as typeof fetch
      : directory ? baseFetch : undefined;

  return createOpencodeClient({
    baseUrl: connection.baseUrl?.trim(),
    ...(directory ? { directory } : {}),
    ...(clientFetch ? { fetch: clientFetch } : {}),
    ...(connection.authHeader ? { headers: { Authorization: connection.authHeader } } : {}),
  });
}

async function verifyHyperFramesScope(config: ServerConfig, scope: ProjectScope, signal: AbortSignal) {
  signal.throwIfAborted();
  const workspace = await resolveWorkspaceWithoutBootstrap(config, scope.workspaceId);
  if (workspace.id !== scope.workspaceId || workspace.workspaceType !== "local" || workspace.sandboxBackend || workspace.hidden ||
      config.workspaces.filter(item => item.path === workspace.path).length !== 1 ||
      resolveOpencodeDirectory(workspace) !== workspace.path || await realpath(workspace.path).catch(() => null) !== workspace.path) {
    throw new ApiError(404, "hyperframes_workspace_not_found", "HyperFrames requires a canonical local workspace");
  }
  const base = resolveWorkspaceOpencodeConnection(config, workspace).baseUrl;
  const engine = base && URL.canParse(base) ? new URL(base) : null;
  if (!engine || engine.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(engine.hostname) ||
      engine.username || engine.password || engine.pathname !== "/" || engine.search || engine.hash) {
    throw new ApiError(503, "hyperframes_engine_unavailable", "HyperFrames requires a local OpenCode engine");
  }
  const client = createWorkspaceOpencodeClient(config, workspace, { rejectRedirects: true });
  const result = await client.session.get({ sessionID: scope.sessionId }, { signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]) });
  if (!result.response.ok || result.data?.id !== scope.sessionId || result.data.directory !== workspace.path) {
    throw new ApiError(404, "hyperframes_session_not_found", "Session not found in the local workspace");
  }
  return { workspace, client, revert: result.data.revert };
}

function workspaceOpencodeUrl(config: ServerConfig, workspace: WorkspaceInfo, path: string): string {
  const baseUrl = resolveWorkspaceOpencodeConnection(config, workspace).baseUrl?.trim() ?? "";
  if (!baseUrl) throw new ApiError(400, "opencode_unconfigured", "OpenCode base URL is missing for this workspace");
  const url = new URL(baseUrl);
  url.pathname = path;
  url.search = "";
  return url.toString();
}

function workspaceOpencodeHeaders(config: ServerConfig, workspace: WorkspaceInfo): Headers {
  const headers = new Headers({ "Content-Type": "application/json" });
  const connection = resolveWorkspaceOpencodeConnection(config, workspace);
  if (connection.authHeader) headers.set("Authorization", connection.authHeader);
  const directory = resolveOpencodeDirectory(workspace);
  if (directory) headers.set("x-opencode-directory", buildOpencodeDirectoryHeader(directory));
  return headers;
}

// OpenCode 1.x keeps every session Runner inside the directory instance's
// Effect scope. Instance disposal interrupts that scope, so accepting a prompt
// concurrently with a reload can persist a turn that is immediately aborted.
// Prompt admissions remain concurrent readers; lifecycle reload is the only
// exclusive writer. The actual model run is outside this gate after the
// prompt_async acknowledgement.
class OpencodeLifecycleGate {
  private readers = 0;
  private writer = false;
  private readonly queue: Array<{ kind: "read" | "write"; start: (release: () => void) => void }> = [];

  async read<T>(task: () => Promise<T>): Promise<T> {
    const release = await this.acquire("read");
    try {
      return await task();
    } finally {
      release();
    }
  }

  async write<T>(task: () => Promise<T>): Promise<T> {
    const release = await this.acquire("write");
    try {
      return await task();
    } finally {
      release();
    }
  }

  private acquire(kind: "read" | "write"): Promise<() => void> {
    return new Promise((resolve) => {
      const start = (release: () => void) => resolve(release);
      if (kind === "read" && !this.writer && !this.queue.some((entry) => entry.kind === "write")) {
        this.readers += 1;
        start(() => {
          this.readers -= 1;
          this.drain();
        });
        return;
      }
      if (kind === "write" && !this.writer && this.readers === 0 && this.queue.length === 0) {
        this.writer = true;
        start(() => {
          this.writer = false;
          this.drain();
        });
        return;
      }
      this.queue.push({ kind, start });
    });
  }

  private drain(): void {
    if (this.writer) return;
    if (this.readers === 0 && this.queue[0]?.kind === "write") {
      const next = this.queue.shift()!;
      this.writer = true;
      next.start(() => {
        this.writer = false;
        this.drain();
      });
      return;
    }
    while (this.queue[0]?.kind === "read") {
      const next = this.queue.shift()!;
      this.readers += 1;
      next.start(() => {
        this.readers -= 1;
        this.drain();
      });
    }
  }
}

const opencodeLifecycleGates = new WeakMap<ServerConfig, OpencodeLifecycleGate>();

function opencodeLifecycleGate(config: ServerConfig): OpencodeLifecycleGate {
  const current = opencodeLifecycleGates.get(config);
  if (current) return current;
  const created = new OpencodeLifecycleGate();
  opencodeLifecycleGates.set(config, created);
  return created;
}

async function dispatchSessionPromptAsync(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  sessionId: string,
  prompt: Record<string, unknown>,
  requirePersistence = false,
  beforeDispatch?: () => void | Promise<void>,
): Promise<void> {
  // A noReply turn has no assistant event. The synchronous endpoint returns
  // the persisted user message, which is its terminal acknowledgement.
  const noReply = prompt.noReply === true;
  const path = `/session/${encodeURIComponent(sessionId)}/${noReply ? "message" : "prompt_async"}`;
  let effectivePrompt = prompt;
  const policy = await readMcpWorkspaceToolPolicy(config, workspace.id);
  if (policy.disabledServerNames.length) {
    const opencode = createWorkspaceOpencodeClient(config, workspace);
    const result = await opencode.tool.ids();
    const toolIds = Array.isArray(result.data) ? result.data.filter((value): value is string => typeof value === "string") : [];
    effectivePrompt = applyMcpWorkspacePolicyToPrompt(prompt, toolIds, policy.disabledServerNames);
  }
  await opencodeLifecycleGate(config).read(async () => {
    // The reservation callback must run while holding the same lock as an
    // engine reload. This closes the check/use race where reload observed an
    // idle engine, disposed its instance, and a new prompt entered the stale
    // Runner scope before the replacement instance was ready.
    await beforeDispatch?.();
    const response = await loopbackFetch(workspaceOpencodeUrl(config, workspace, path), {
      method: "POST",
      headers: workspaceOpencodeHeaders(config, workspace),
      body: JSON.stringify(effectivePrompt),
    });
    if (!response.ok) {
      throw new ApiError(502, "opencode_request_failed", "OpenCode request failed", {
        status: response.status,
        body: parseOpencodeErrorBody(await response.text()),
        path,
      });
    }
    if (noReply) {
      const message: unknown = await response.json().catch(() => null);
      if (!isRecord(message) || !isRecord(message.info) || message.info.role !== "user"
        || message.info.sessionID !== sessionId || typeof message.info.id !== "string"
        || (typeof effectivePrompt.messageID === "string" && message.info.id !== effectivePrompt.messageID)) {
        throw new ApiError(502, "opencode_prompt_not_persisted", "OpenCode did not confirm the saved user message", { path });
      }
    } else if (requirePersistence) {
      await waitForPersistedSessionPrompt(config, workspace, sessionId, effectivePrompt);
    }
  });
}

type PersistedPromptPart =
  | { type: "text"; text: string }
  | { type: "file"; mime: string; filename: string; url: string };

function promptPersistenceParts(value: unknown): PersistedPromptPart[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((part): PersistedPromptPart[] => {
    if (!part || typeof part !== "object") return [];
    const candidate = part as Record<string, unknown>;
    if (candidate.type === "text" && typeof candidate.text === "string") {
      return [{ type: "text", text: candidate.text }];
    }
    if (candidate.type === "file"
      && typeof candidate.mime === "string"
      && typeof candidate.filename === "string"
      && typeof candidate.url === "string") {
      return [{
        type: "file",
        mime: candidate.mime,
        filename: candidate.filename,
        url: candidate.url,
      }];
    }
    return [];
  });
}

function persistedPromptPartMatches(expected: PersistedPromptPart, actual: unknown): boolean {
  if (!actual || typeof actual !== "object") return false;
  const candidate = actual as Record<string, unknown>;
  if (expected.type === "text") {
    return candidate.type === "text" && candidate.text === expected.text;
  }
  return candidate.type === "file"
    && (candidate.mime ?? candidate.mediaType) === expected.mime
    && candidate.filename === expected.filename
    && candidate.url === expected.url;
}

function hasPersistedPromptParts(expected: PersistedPromptPart[], actual: unknown): boolean {
  if (!Array.isArray(actual)) return false;
  let expectedIndex = 0;
  for (const part of actual) {
    if (expectedIndex < expected.length && persistedPromptPartMatches(expected[expectedIndex]!, part)) {
      expectedIndex += 1;
    }
  }
  return expectedIndex === expected.length;
}

async function waitForPersistedSessionPrompt(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  sessionId: string,
  prompt: Record<string, unknown>,
): Promise<void> {
  const messageID = typeof prompt.messageID === "string" ? prompt.messageID : "";
  const expectedParts = promptPersistenceParts(prompt.parts);
  // Keep legacy text-only 204 semantics unchanged. Remote attachment starts
  // get the stronger guarantee that OpenCode persisted the complete user turn
  // before the command is reported as successful.
  if (!messageID || !expectedParts.some((part) => part.type === "file")) return;

  const delays = [0, 25, 50, 100, 200, 400, 800, 1_000];
  for (const delay of delays) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const messagePath = `/session/${encodeURIComponent(sessionId)}/message/${encodeURIComponent(messageID)}`;
    const response = await loopbackFetch(workspaceOpencodeUrl(config, workspace, messagePath), {
      method: "GET",
      headers: workspaceOpencodeHeaders(config, workspace),
    });
    if (response.status === 404) continue;
    if (!response.ok) {
      throw new ApiError(502, "opencode_request_failed", "OpenCode request failed", {
        status: response.status,
        path: messagePath,
      });
    }
    let message: unknown;
    try {
      message = await response.json();
    } catch {
      continue;
    }
    if (message && typeof message === "object") {
      const record = message as { info?: Record<string, unknown>; parts?: unknown };
      if (record.info?.id === messageID
        && record.info.role === "user"
        && hasPersistedPromptParts(expectedParts, record.parts)) return;
    }
  }

  throw new ApiError(
    502,
    "opencode_prompt_not_persisted",
    "OpenCode accepted the prompt but did not persist the complete user message",
    { path: `/session/${encodeURIComponent(sessionId)}/message`, sessionId, messageID },
  );
}

async function dispatchSessionAbort(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  sessionId: string,
): Promise<boolean> {
  const path = `/session/${encodeURIComponent(sessionId)}/abort`;
  const response = await loopbackFetch(workspaceOpencodeUrl(config, workspace, path), {
    method: "POST",
    headers: workspaceOpencodeHeaders(config, workspace),
  });
  if (!response.ok) {
    throw new ApiError(502, "opencode_request_failed", "OpenCode request failed", {
      status: response.status,
      body: parseOpencodeErrorBody(await response.text()),
      path,
    });
  }
  const text = await response.text();
  if (!text.trim()) return true;
  return parseOpencodeErrorBody(text) === true;
}

function unwrapOpencodeResult<T, E>(result: OpencodeClientResult<T, E>, path: string): NonNullable<T> {
  if (result.data != null) {
    return result.data;
  }
  if (result.error === undefined) {
    throw new ApiError(502, "opencode_empty_response", "OpenCode returned an empty response", { path });
  }
  throw new ApiError(502, "opencode_request_failed", "OpenCode request failed", {
    status: result.response.status,
    body: result.error,
    path,
  });
}

async function proxyOpencodeRequest(input: {
  config: ServerConfig;
  request: Request;
  url: URL;
  workspace?: WorkspaceInfo;
  proxyPath?: string;
  creationActor: Actor;
  sessionCreationLedger: ReturnType<typeof createSessionCreationLedger>;
  sessionMutations: SessionMutationCoordinator;
  providerCredentials: ReturnType<typeof createWorkspaceProviderCredentialResolver>;
}) {
  const workspace = input.workspace;
  const baseUrl = workspace ? resolveWorkspaceOpencodeConnection(input.config, workspace).baseUrl?.trim() ?? "" : "";
  if (!baseUrl) {
    throw new ApiError(400, "opencode_unconfigured", "OpenCode base URL is missing for this workspace");
  }

  const proxyPath = input.proxyPath ?? input.url.pathname;
  const targetUrl = buildOpencodeProxyUrl(baseUrl, proxyPath, input.url.search);
  const headers = new Headers(input.request.headers);
  headers.delete("authorization");
  headers.delete("x-jugglework-host-token");
  headers.delete("x-jugglework-client-id");
  headers.delete("host");
  headers.delete("origin");

  const directory = workspace ? resolveOpencodeDirectory(workspace) : null;
  if (directory && !headers.has("x-opencode-directory")) {
    headers.set("x-opencode-directory", buildOpencodeDirectoryHeader(directory));
  }

  const auth = workspace ? resolveWorkspaceOpencodeConnection(input.config, workspace).authHeader ?? null : null;
  if (auth) {
    headers.set("Authorization", auth);
  }

  const method = input.request.method.toUpperCase();
  const path = normalizeOpencodeProxyPath(proxyPath);
  const scopeCurrent = workspace && input.providerCredentials.capture(workspace.id);
  // Buffer the request body so it can be forwarded reliably across Node.js
  // stream boundaries (Readable.toWeb streams from the HTTP adapter aren't
  // always accepted directly by Node's global fetch as a body).
  let body = method === "GET" || method === "HEAD"
    ? undefined
    : await input.request.arrayBuffer().then((buf) => (buf.byteLength > 0 ? buf : undefined));
  let beforeDispatch: (() => void) | undefined;
  if (workspace && body && method === "POST" && /^\/session\/[^/]+\/(?:prompt_async|message|command|summarize|compact)$/.test(path)) {
    let parsed: unknown;
    try { parsed = JSON.parse(new TextDecoder().decode(body)); } catch { /* OpenCode handles malformed bodies. */ }
    if (isRecord(parsed)) {
      const model = isRecord(parsed.model) ? parsed.model : parsed;
      const match = typeof parsed.model === "string" ? /^([^/]+)\/(.+)$/.exec(parsed.model) : null;
      const providerID = match?.[1] ?? model.providerID;
      const modelID = match?.[2] ?? model.modelID;
      if (typeof providerID === "string" && typeof modelID === "string") {
        beforeDispatch = await input.providerCredentials.prepareTextSubmission(workspace, { providerID, modelID });
        if (beforeDispatch && !scopeCurrent?.()) throw new ApiError(403, "managed_provider_scope_unavailable", "Managed model scope is unavailable.");
      }
    }
  }
  const creationKey = headers.get("x-jugglework-create-intent");
  headers.delete("x-jugglework-create-intent");
  if (creationKey && method === "POST" && normalizeOpencodeProxyPath(proxyPath) === "/session") {
    return input.sessionCreationLedger({
      key: creationKey,
      scope: JSON.stringify([workspace?.id, baseUrl, input.creationActor.type,
        input.creationActor.tokenHash, input.creationActor.scope, auth ? hashToken(auth) : null]),
      payload: JSON.stringify([targetUrl, headers.get("x-opencode-directory"),
        body ? new TextDecoder().decode(body) : ""]),
      // Do not propagate client AbortSignal after admitting creation.
      execute: async () => sanitizeProxyResponse(await loopbackFetch(targetUrl, { method, headers, body })),
    });
  }
  if (workspace && body && method === "POST" && /\/session\/[^/]+\/(?:prompt_async|message)$/.test(proxyPath)) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(body)) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const policy = await readMcpWorkspaceToolPolicy(input.config, workspace.id);
        if (policy.disabledServerNames.length) {
          const opencode = createWorkspaceOpencodeClient(input.config, workspace);
          const result = await opencode.tool.ids();
          const toolIds = Array.isArray(result.data) ? result.data.filter((value): value is string => typeof value === "string") : [];
          body = new TextEncoder().encode(JSON.stringify(applyMcpWorkspacePolicyToPrompt(
            parsed as Record<string, unknown>,
            toolIds,
            policy.disabledServerNames,
          ))).buffer;
          headers.set("Content-Type", "application/json");
          headers.delete("content-length");
        }
      }
    } catch {
      // Let OpenCode return its normal invalid-body response.
    }
  }
  const noopConfigResponse = await skipNoopOpencodeConfigPatch({
    method,
    proxyPath,
    targetUrl,
    headers,
    body,
  });
  if (noopConfigResponse) return noopConfigResponse;
  beforeDispatch?.();
  const executionStart = parseSessionExecutionStartProxyRequest(method, proxyPath);
  let executionRun: ReturnType<SessionMutationCoordinator["reserveStart"]> | null = null;
  if (executionStart && workspace) {
    try {
      executionRun = input.sessionMutations.reserveStart({
        workspaceId: workspace.id,
        sessionId: executionStart.sessionId,
        origin: "local-renderer",
        startCommandCorrelationId: null,
      });
      // Keep proxied command/shell reservations in `starting` until their
      // upstream request settles. OpenCode can transiently report idle while
      // that request is still in flight; an accepted/unobserved run would look
      // indistinguishable from a stale fast-completion reservation and could
      // otherwise be reconciled away by a competing start.
    } catch (error) {
      if (error instanceof SessionMutationError) {
        throw new ApiError(409, error.code, "The session already has an active run", {
          currentRunId: error.currentRunId,
        });
      }
      throw error;
    }
  }

  const releaseExecutionRun = () => {
    if (!executionRun || !workspace || !executionStart) return;
    input.sessionMutations.rollbackStart({
      workspaceId: workspace.id,
      sessionId: executionStart.sessionId,
      runId: executionRun.runId,
    });
  };

  // Managed OpenCode proxy traffic is loopback/engine I/O; keep streaming on Node fetch.
  if (executionStart?.kind === "command") {
    void loopbackFetch(targetUrl, {
      method,
      headers,
      body,
    }).catch(() => {
      // Command failures are surfaced through the OpenCode event stream.
    }).finally(releaseExecutionRun);
    return jsonResponse({ ok: true, accepted: true });
  }
  try {
    const response = await loopbackFetch(targetUrl, {
      method,
      headers,
      body,
    });
    if (workspace && method === "GET" && response.ok) {
      if (path === "/provider" || path === "/config/providers") {
        const payload = await response.json();
        const upstream = path === "/provider" ? payload : {
          all: payload.providers,
          connected: payload.providers.map((provider: { id: string }) => provider.id),
          default: payload.default ?? {},
        };
        const requestedDirectory = input.url.searchParams.get("directory");
        const usingWorkspaceDirectory = directory && (!requestedDirectory || normalizeOpencodeDirectory(requestedDirectory) === directory)
          && headers.get("x-opencode-directory") === buildOpencodeDirectoryHeader(directory);
        const localCatalog = workspace.workspaceType === "local" && usingWorkspaceDirectory
          && trustedOpencodeProcessIdentity(input.config, workspace)
          ? await filterRemovedGlobalProviders(input.config, workspace, directory, upstream, async () => {
            const global = await loopbackFetch(buildOpencodeProxyUrl(baseUrl, "/global/config", ""), {
              headers: auth ? { Authorization: auth } : undefined,
              signal: AbortSignal.timeout(2_000),
            });
            if (!global.ok) {
              await global.body?.cancel();
              return null;
            }
            return global.json();
          })
          : upstream;
        const catalog = await input.providerCredentials.filterCatalog(workspace.id, localCatalog, scopeCurrent || undefined);
        if (path === "/provider") return jsonResponse(catalog);
        return jsonResponse({ ...payload, providers: catalog.all, default: catalog.default });
      }
    }
    if (workspace && method === "GET" && (normalizeOpencodeProxyPath(proxyPath) === "/skill" || normalizeOpencodeProxyPath(proxyPath) === "/app/skills") && response.ok) {
      const disabled = (await readSkillWorkspacePolicy(input.config, workspace.id)).disabledSkillNames;
      if (disabled.length) {
        const entries = await response.clone().json() as Array<{ name: string }>;
        if (Array.isArray(entries)) return jsonResponse(entries.filter((entry) => !disabled.includes(entry.name)));
      }
    }
    return sanitizeProxyResponse(response);
  } finally {
    releaseExecutionRun();
  }
}

/**
 * Strip hop-by-hop and transport-level headers that Bun's native fetch keeps
 * in the upstream response even after it has already decoded the body for us.
 * Without this the browser sees `content-encoding: gzip` on a plain-text
 * payload and bails out with ERR_CONTENT_DECODING_FAILED, breaking any UI
 * code that reaches through /opencode/* (including session.create).
 */
function sanitizeProxyResponse(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("transfer-encoding");
  headers.delete("content-length");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function withCors(response: Response, request: Request, config: ServerConfig) {
  const origin = request.headers.get("origin");
  const allowedOrigins = config.corsOrigins;
  let allowOrigin: string | null = null;
  if (allowedOrigins.includes("*")) {
    allowOrigin = "*";
  } else if (origin && allowedOrigins.includes(origin)) {
    allowOrigin = origin;
  }

  if (!allowOrigin) return response;
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", allowOrigin);
  headers.set(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, X-JuggleWork-Host-Token, X-JuggleWork-Client-Id, X-OpenCode-Directory, X-Opencode-Directory, x-opencode-directory, X-JuggleWork-Create-Intent",
  );
  headers.set("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  headers.set("Vary", "Origin");
  return new Response(response.body, { status: response.status, headers });
}

async function requireClient(request: Request, config: ServerConfig, tokens: TokenService): Promise<Actor> {
  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1];
  if (!token) {
    throw new ApiError(401, "unauthorized", "Invalid bearer token");
  }
  const scope = await tokens.scopeForToken(token);
  if (!scope) {
    throw new ApiError(401, "unauthorized", "Invalid bearer token");
  }
  const clientId = request.headers.get("x-jugglework-client-id") ?? undefined;
  return { type: "remote", clientId, tokenHash: hashToken(token), scope };
}

function requireHostToken(request: Request, config: ServerConfig): Actor {
  const hostToken = request.headers.get("x-jugglework-host-token");
  if (hostToken && hostToken === config.hostToken) {
    return { type: "host", tokenHash: hashToken(hostToken), scope: "owner" };
  }
  throw new ApiError(401, "unauthorized", "Invalid host token");
}

async function requireHost(request: Request, config: ServerConfig, tokens: TokenService): Promise<Actor> {
  const hostToken = request.headers.get("x-jugglework-host-token");
  if (hostToken && hostToken === config.hostToken) {
    return { type: "host", tokenHash: hashToken(hostToken), scope: "owner" };
  }

  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  const bearer = match?.[1];
  if (!bearer) {
    throw new ApiError(401, "unauthorized", "Invalid host token");
  }
  const scope = await tokens.scopeForToken(bearer);
  if (scope !== "owner") {
    throw new ApiError(401, "unauthorized", "Invalid host token");
  }
  const clientId = request.headers.get("x-jugglework-client-id") ?? undefined;
  return { type: "remote", clientId, tokenHash: hashToken(bearer), scope };
}

function buildCapabilities(config: ServerConfig): Capabilities {
  const writeEnabled = !config.readOnly;
  const schemaVersion = 1;
  const sandboxBackend = resolveSandboxBackend();
  const sandboxEnabled = resolveSandboxEnabled(sandboxBackend);
  const inboxEnabled = resolveInboxEnabled();
  const outboxEnabled = resolveOutboxEnabled();
  const maxBytes = resolveInboxMaxBytes();
  const toyUiEnabled = resolveToyUiEnabled();
  const browserProvider = resolveBrowserProvider();
  const opencodeConfigured = config.workspaces.some((workspace) => Boolean(workspace.baseUrl?.trim()));
  return {
    schemaVersion,
    serverVersion: SERVER_VERSION,
    opencodeVersion: OPENCODE_VERSION,
    skills: { read: true, write: writeEnabled, source: "jugglework" },
    plugins: { read: true, write: writeEnabled },
    mcp: { read: true, write: writeEnabled },
    commands: { read: true, write: writeEnabled },
    config: { read: true, write: writeEnabled },
    sessions: { promptSuggestions: writeEnabled, editHistory: writeEnabled },
    hostMarketplacePlugins: {
      read: true,
      write: writeEnabled && config.managedRuntime === true,
    },

    approvals: { mode: config.approval.mode, timeoutMs: config.approval.timeoutMs },
    sandbox: { enabled: sandboxEnabled, backend: sandboxBackend },
    ui: { toy: toyUiEnabled },
    tokens: { scoped: true, scopes: ["owner", "collaborator", "viewer"] },
    proxy: {
      opencode: opencodeConfigured,
    },
    toolProviders: {
      browser: browserProvider,
      files: {
        injection: writeEnabled && inboxEnabled,
        outbox: outboxEnabled,
        inboxPath: ".opencode/jugglework/inbox/",
        outboxPath: ".opencode/jugglework/outbox/",
        maxBytes,
      },
    },
  };
}

async function deriveHostMarketplaceEnvironmentId(config: ServerConfig): Promise<string> {
  const installId = await readInstallId(config);
  const digest = createHash("sha256")
    .update("jugglework:host-marketplace-environment:v1\0")
    .update(installId)
    .digest("hex");
  return `env_${digest.slice(0, 32)}`;
}

function resolveSandboxBackend(): Capabilities["sandbox"]["backend"] {
  const raw = (process.env.JUGGLEWORK_SANDBOX_BACKEND ?? "").trim().toLowerCase();
  if (raw === "docker") return "docker";
  if (raw === "container") return "container";
  return "none";
}

function resolveSandboxEnabled(backend: Capabilities["sandbox"]["backend"]): boolean {
  const raw = (process.env.JUGGLEWORK_SANDBOX_ENABLED ?? "").trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  return backend !== "none";
}

/** Automatic goal continuation is on unless explicitly switched off. */
function resolveGoalAutoContinuationEnabled(): boolean {
  const raw = (process.env.JUGGLEWORK_GOAL_AUTO_CONTINUE ?? "").trim().toLowerCase();
  if (!raw) return true;
  return !["0", "false", "no", "off"].includes(raw);
}

function resolveInboxEnabled(): boolean {
  const raw = (process.env.JUGGLEWORK_INBOX_ENABLED ?? "").trim().toLowerCase();
  if (!raw) return true;
  return ["1", "true", "yes", "on"].includes(raw);
}

function resolveOutboxEnabled(): boolean {
  const raw = (process.env.JUGGLEWORK_OUTBOX_ENABLED ?? "").trim().toLowerCase();
  if (!raw) return true;
  return ["1", "true", "yes", "on"].includes(raw);
}

function resolveLocalAutomationEnabled(): boolean {
  const raw = (process.env.JUGGLEWORK_LOCAL_AUTOMATION_ENABLED ?? "").trim().toLowerCase();
  if (!raw) return true;
  return ["1", "true", "yes", "on"].includes(raw);
}

function resolveInboxMaxBytes(): number {
  const raw = (process.env.JUGGLEWORK_INBOX_MAX_BYTES ?? "").trim();
  const parsed = raw ? Number(raw) : NaN;
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.min(Math.trunc(parsed), 250_000_000);
  }
  return 50_000_000;
}

function resolveToyUiEnabled(): boolean {
  const raw = (process.env.JUGGLEWORK_TOY_UI ?? "").trim().toLowerCase();
  if (!raw) return true;
  return ["1", "true", "yes", "on"].includes(raw);
}

// Dev-only log sink target. When JUGGLEWORK_DEV_LOG_FILE is set to a path, the
// /dev/log endpoint accepts JSON payloads and appends them to that file so an
// operator can `tail -f` the file to see live browser activity. Returning null
// disables the endpoint entirely.
function resolveDevLogPath(): string | null {
  const raw = (process.env.JUGGLEWORK_DEV_LOG_FILE ?? "").trim();
  return raw.length > 0 ? raw : null;
}

function resolveBrowserProvider(): Capabilities["toolProviders"]["browser"] {
  const raw = (process.env.JUGGLEWORK_BROWSER_PROVIDER ?? "").trim().toLowerCase();
  if (raw === "sandbox-headless") {
    return { enabled: true, placement: "in-sandbox", mode: "headless" };
  }
  if (raw === "host-interactive") {
    return { enabled: true, placement: "host-machine", mode: "interactive" };
  }
  if (raw === "client-interactive") {
    return { enabled: true, placement: "client-machine", mode: "interactive" };
  }
  return { enabled: false, placement: "external", mode: "none" };
}

function emitReloadEvent(
  reloadEvents: ReloadEventStore,
  workspace: WorkspaceInfo,
  reason: ReloadReason,
  trigger?: ReloadTrigger,
) {
  reloadEvents.recordDebounced(workspace.id, reason, trigger);
}

function buildConfigTrigger(path: string): ReloadTrigger {
  const name = path.split(/[\\/]/).filter(Boolean).pop();
  return {
    type: "config",
    name: name || "opencode.json",
    action: "updated",
    path,
  };
}

export type AuthorizedFoldersResponse = {
  folders: string[];
  hiddenCount: number;
  workspaceRoot: string;
};

export type AuthorizedFoldersUpdateResponse = {
  folders: string[];
  hiddenCount: number;
  updatedAt: number;
};

type AuthorizedFoldersConfig = {
  folders: string[];
  hiddenEntries: Record<string, unknown>;
};

function normalizeAuthorizedFolderPath(input: string | null | undefined): string {
  const trimmed = (input ?? "").trim();
  if (!trimmed) return "";
  if (trimmed === "/*") return "/";
  const withoutWildcard = trimmed.replace(/[\\/]\*+$/, "");
  const withoutVerbatim = /^\\\\\?\\UNC\\/i.test(withoutWildcard)
    ? `\\${withoutWildcard.slice(7)}`
    : /^\\\\\?\\[a-zA-Z]:[\\/]/.test(withoutWildcard)
      ? withoutWildcard.slice(4)
      : withoutWildcard;
  const unified = withoutVerbatim.replace(/\\/g, "/");
  const withoutTrailing = unified.replace(/\/+$/, "");
  return withoutTrailing || "/";
}

function externalDirectoryKeyToAuthorizedFolder(key: string, value: unknown): string | null {
  if (value !== "allow") return null;
  const trimmed = key.trim();
  if (!trimmed) return null;
  if (trimmed === "/*") return "/";
  if (!trimmed.endsWith("/*")) return null;
  return normalizeAuthorizedFolderPath(trimmed.slice(0, -2));
}

function authorizedFolderToExternalDirectoryKey(folder: string): string {
  return folder === "/" ? "/*" : `${folder}/*`;
}

function hasOwnKey(object: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function readAuthorizedFoldersFromOpencodeConfig(
  opencodeConfig: Record<string, unknown>,
  workspaceRoot: string,
): AuthorizedFoldersConfig {
  const workspaceRootFolder = normalizeAuthorizedFolderPath(workspaceRoot);
  const permission = ensurePlainObject(opencodeConfig.permission);
  const externalDirectory = ensurePlainObject(permission.external_directory);
  const folders: string[] = [];
  const hiddenEntries: Record<string, unknown> = {};
  const seen = new Set<string>();

  for (const [key, value] of Object.entries(externalDirectory)) {
    const folder = externalDirectoryKeyToAuthorizedFolder(key, value);
    if (!folder) {
      hiddenEntries[key] = value;
      continue;
    }
    if (folder === workspaceRootFolder || seen.has(folder)) continue;
    seen.add(folder);
    folders.push(folder);
  }

  return { folders, hiddenEntries };
}

function parseAuthorizedFoldersPayload(input: unknown, workspaceRoot: string): string[] {
  if (!Array.isArray(input)) {
    throw new ApiError(400, "invalid_payload", "folders must be an array");
  }

  const workspaceRootFolder = normalizeAuthorizedFolderPath(workspaceRoot);
  const folders: string[] = [];
  const seen = new Set<string>();

  for (const item of input) {
    if (typeof item !== "string") {
      throw new ApiError(400, "invalid_payload", "folders must be an array of strings");
    }
    const folder = normalizeAuthorizedFolderPath(item);
    if (!folder || folder === workspaceRootFolder || seen.has(folder)) continue;
    seen.add(folder);
    folders.push(folder);
  }

  return folders;
}

function mergeAuthorizedFoldersIntoExternalDirectory(
  folders: string[],
  hiddenEntries: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const next: Record<string, unknown> = { ...hiddenEntries };
  for (const folder of folders) {
    next[authorizedFolderToExternalDirectoryKey(folder)] = "allow";
  }
  return Object.keys(next).length ? next : undefined;
}

function buildAuthorizedFoldersResponse(workspace: WorkspaceInfo, config: AuthorizedFoldersConfig): AuthorizedFoldersResponse {
  return {
    folders: config.folders,
    hiddenCount: Object.keys(config.hiddenEntries).length,
    workspaceRoot: normalizeAuthorizedFolderPath(workspace.path),
  };
}

function serializeWorkspace(workspace: ServerConfig["workspaces"][number]) {
  const { opencodeUsername, opencodePassword, ...rest } = workspace;
  const opencodeDirectory = resolveOpencodeDirectory(workspace);
  const opencode =
    workspace.baseUrl || opencodeDirectory || opencodeUsername || opencodePassword
      ? {
          baseUrl: workspace.baseUrl,
          directory: opencodeDirectory ?? undefined,
          username: opencodeUsername,
          password: opencodePassword,
        }
      : undefined;
  return {
    ...rest,
    ...(workspace.workspaceType !== "remote" && workspace.path && isAutomationManagedWorkspacePath(workspace.path) ? { automationManaged: true } : {}),
    opencode,
  };
}

const HOST_MARKETPLACE_MAX_REQUEST_BYTES = 2 * 1024 * 1024;

function assertExactKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const allowedKeys = new Set(allowed);
  const unknown = Object.keys(value).filter((key) => !allowedKeys.has(key));
  if (unknown.length > 0) {
    throw new ApiError(400, "invalid_host_marketplace_payload", `${label} contains unsupported fields.`, {
      fields: unknown.sort(),
    });
  }
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new ApiError(400, "invalid_host_marketplace_payload", `${label} must be an object.`);
  }
  return value;
}

async function readHostMarketplaceJsonBody(request: Request): Promise<Record<string, unknown>> {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const bytes = Number(declaredLength);
    if (Number.isFinite(bytes) && bytes > HOST_MARKETPLACE_MAX_REQUEST_BYTES) {
      throw new ApiError(413, "host_marketplace_payload_too_large", "Marketplace request body is too large.");
    }
  }
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400, "invalid_json", "Invalid JSON body");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    size += next.value.byteLength;
    if (size > HOST_MARKETPLACE_MAX_REQUEST_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new ApiError(413, "host_marketplace_payload_too_large", "Marketplace request body is too large.");
    }
    chunks.push(next.value);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    return requireRecord(body, "Request body");
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "invalid_json", "Invalid JSON body");
  }
}

function parseHostMarketplaceScope(value: unknown, environmentId: string): HostMarketplaceScope {
  const scope = requireRecord(value, "scope");
  assertExactKeys(scope, ["controlPlaneOrigin", "userId", "organizationId"], "scope");
  return {
    environmentId,
    controlPlaneOrigin: scope.controlPlaneOrigin as string,
    userId: scope.userId as string,
    organizationId: scope.organizationId as string,
  };
}

function parseHostMarketplaceScopeQuery(url: URL, environmentId: string): HostMarketplaceScope {
  const supported = new Set(["controlPlaneOrigin", "userId", "organizationId"]);
  const unknown = [...url.searchParams.keys()].filter((key) => !supported.has(key));
  if (unknown.length > 0) {
    throw new ApiError(400, "invalid_host_marketplace_scope", "Marketplace scope query contains unsupported fields.", {
      fields: [...new Set(unknown)].sort(),
    });
  }
  for (const key of supported) {
    if (url.searchParams.getAll(key).length !== 1) {
      throw new ApiError(400, "invalid_host_marketplace_scope", `Marketplace scope query requires exactly one ${key}.`);
    }
  }
  return {
    environmentId,
    controlPlaneOrigin: url.searchParams.get("controlPlaneOrigin")!,
    userId: url.searchParams.get("userId")!,
    organizationId: url.searchParams.get("organizationId")!,
  };
}

function parseHostMarketplacePackage(value: unknown): HostMarketplacePackage {
  const packageInput = requireRecord(value, "package");
  assertExactKeys(packageInput, [
    "pluginId", "marketplaceId", "name", "description", "revision",
    "confirmedExecutableRevision", "components",
  ], "package");
  if (!Array.isArray(packageInput.components)) {
    throw new ApiError(400, "invalid_host_marketplace_payload", "package.components must be an array.");
  }
  for (const rawComponent of packageInput.components) {
    const component = requireRecord(rawComponent, "package component");
    if (component.delivery !== "cloud" && component.delivery !== "desktop") {
      throw new ApiError(400, "invalid_host_marketplace_payload", "package component delivery must be explicit.");
    }
    const common = ["id", "type", "title", "versionId", "delivery"];
    if (component.type === "mcp") assertExactKeys(component, [...common, "payload"], "MCP component");
    else if (component.type === "custom") assertExactKeys(component, [...common, "payload"], "custom component");
    else assertExactKeys(component, [...common, "source"], "text component");
  }
  return packageInput as HostMarketplacePackage;
}

function parseHostMarketplaceMutationContext(
  body: Record<string, unknown>,
  environmentId: string,
): HostMarketplaceMutationContext {
  return {
    scope: parseHostMarketplaceScope(body.scope, environmentId),
    authority: "owner",
    idempotencyKey: body.idempotencyKey as string,
    expectedRevision: body.expectedRevision as number,
  };
}

async function assertPluginNotHostInstalled(input: {
  registry: HostMarketplacePluginRegistry;
  config: ServerConfig;
  workspaceId: string;
  resolved: CloudPluginResolved;
  cloudGatewayHosted?: boolean;
}): Promise<void> {
  const existing = (await readInstalledCloudPlugins(input.config, input.workspaceId)).plugins[input.resolved.plugin.id];
  const runtime = await readRuntimeOpencodeConfig(input.config, input.workspaceId);
  const plan = buildCloudPluginDeliveryPlan({
    resolved: input.resolved,
    existing,
    runtimeMcps: runtimeMcpMap(runtime),
    cloudGatewayHosted: input.cloudGatewayHosted,
  });
  if (!hasLocalMaterialization({ pluginId: input.resolved.plugin.id, files: plan.outcomes })) return;

  const activeScope = await input.registry.getActiveScope();
  if (!activeScope) return;
  const current = await input.registry.list(activeScope);
  if (current.installations.some((installation) => installation.pluginId === input.resolved.plugin.id)) {
    throw new ApiError(409, "cloud_plugin_host_copy_conflict", "This plugin is already materialized by the execution host.", {
      pluginId: input.resolved.plugin.id,
    });
  }
}

async function skillOwnerPluginIdsByPath(input: {
  config: ServerConfig;
  workspace: WorkspaceInfo;
  registry: HostMarketplacePluginRegistry;
}): Promise<Map<string, string>> {
  const [activeRegistry, workspaceImports] = await Promise.all([
    input.registry.getActiveRegistry(),
    readInstalledCloudPlugins(input.config, input.workspace.id),
  ]);
  const owners = new Map<string, string>();
  const globalOpenCodeDirectory = dirname(resolveGlobalOpenCodeConfigPath());

  for (const installation of activeRegistry?.installations ?? []) {
    for (const resource of installation.resources) {
      if (resource.kind !== "file" || !/(?:^|[\\/])skills(?:[\\/].+)+[\\/]SKILL\.md$/i.test(resource.target)) continue;
      const path = isAbsolute(resource.target)
        ? resolve(resource.target)
        : resolve(globalOpenCodeDirectory, resource.target);
      owners.set(path, installation.pluginId);
    }
  }

  for (const plugin of Object.values(workspaceImports.plugins)) {
    for (const file of plugin.files) {
      if (file.objectType !== "skill" || !/(?:^|[\\/])SKILL\.md$/i.test(file.path)) continue;
      const legacyOwnership = file.delivery === undefined && file.outcome === undefined;
      if (!legacyOwnership && (file.delivery !== "local_file" || file.outcome !== "installed_local")) continue;
      const path = isAbsolute(file.path) ? resolve(file.path) : resolve(input.workspace.path, file.path);
      owners.set(path, file.ownerPluginId?.trim() || plugin.pluginId);
    }
  }
  return owners;
}

function registerHostMarketplacePluginRoutes(input: {
  routes: Route[];
  config: ServerConfig;
  registry: HostMarketplacePluginRegistry;
  migration: HostMarketplaceMigrationCoordinator;
  environmentId: string;
  jsonResponse: (data: unknown, status?: number) => Response;
  hasAnyActiveSessionRuns: () => boolean;
  auditWriter: (workspaceRoot: string, entry: AuditEntry) => Promise<void>;
  logger: ServerLogger;
}): void {
  const { routes, config, registry, migration, environmentId, jsonResponse, hasAnyActiveSessionRuns, auditWriter, logger } = input;
  const requireSafeMutation = () => {
    if (hasAnyActiveSessionRuns()) {
      throw new ApiError(409, "host_marketplace_mutation_blocked_active_runs", "Host Marketplace changes require all active tasks to finish.");
    }
  };
  addRoute(routes, "GET", "/host/marketplace-plugins/environment", "host", async () => jsonResponse({
    schemaVersion: 1,
    environmentId,
    managed: config.managedRuntime === true,
    readOnly: config.readOnly,
    capability: { read: true, write: config.managedRuntime === true && !config.readOnly },
  }));

  addRoute(routes, "PUT", "/host/marketplace-plugins/scope", "host", async (ctx) => {
    requireSafeMutation();
    const body = await readHostMarketplaceJsonBody(ctx.request);
    assertExactKeys(body, ["scope", "active", "expectedRevision", "idempotencyKey"], "Request body");
    if (typeof body.active !== "boolean") {
      throw new ApiError(400, "invalid_host_marketplace_payload", "active must be a boolean.");
    }
    const context = parseHostMarketplaceMutationContext(body, environmentId);
    const result = body.active
      ? await registry.activateScope(context)
      : await registry.deactivateScope(context);
    return jsonResponse(result);
  });

  addRoute(routes, "GET", "/host/marketplace-plugins", "host", async (ctx) => {
    return jsonResponse(await registry.list(parseHostMarketplaceScopeQuery(ctx.url, environmentId)));
  });

  addRoute(routes, "POST", "/host/marketplace-plugins/:pluginId/migration-plan", "host", async (ctx) => {
    const body = await readHostMarketplaceJsonBody(ctx.request);
    assertExactKeys(body, ["scope", "package"], "Request body");
    const scope = parseHostMarketplaceScope(body.scope, environmentId);
    const packageInput = parseHostMarketplacePackage(body.package);
    if (packageInput.pluginId !== ctx.params.pluginId) {
      throw new ApiError(400, "host_marketplace_plugin_id_mismatch", "Package pluginId must match the route pluginId.");
    }
    return jsonResponse(await withPluginOwnershipLock(ctx.params.pluginId, () => migration.plan(scope, packageInput)));
  });

  addRoute(routes, "POST", "/host/marketplace-plugins/:pluginId/migrate-workspace-copies", "host", async (ctx) => {
    requireSafeMutation();
    const body = await readHostMarketplaceJsonBody(ctx.request);
    assertExactKeys(body, [
      "scope", "package", "expectedRevision", "idempotencyKey", "workspaceCopies",
      "confirmed", "fingerprint", "migrationToken",
    ], "Request body");
    const packageInput = parseHostMarketplacePackage(body.package);
    if (packageInput.pluginId !== ctx.params.pluginId) {
      throw new ApiError(400, "host_marketplace_plugin_id_mismatch", "Package pluginId must match the route pluginId.");
    }
    if (!Array.isArray(body.workspaceCopies) || body.workspaceCopies.some((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return true;
      assertExactKeys(entry as Record<string, unknown>, ["workspaceId", "recordDigest"], "workspace copy");
      return typeof (entry as Record<string, unknown>).workspaceId !== "string" || typeof (entry as Record<string, unknown>).recordDigest !== "string";
    })) {
      throw new ApiError(400, "invalid_host_marketplace_payload", "workspaceCopies must contain exact workspaceId and recordDigest values.");
    }
    const commit: HostMarketplaceMigrationCommitInput = {
      scope: parseHostMarketplaceScope(body.scope, environmentId),
      package: packageInput,
      expectedRevision: body.expectedRevision as number,
      idempotencyKey: body.idempotencyKey as string,
      workspaceCopies: body.workspaceCopies as Array<{ workspaceId: string; recordDigest: string }>,
      confirmed: body.confirmed as true,
      fingerprint: body.fingerprint as string,
      migrationToken: body.migrationToken as string,
    };
    const result = await withPluginOwnershipLock(ctx.params.pluginId, () => migration.commit(commit));
    const auditWarnings: string[] = [];
    for (const workspaceId of result.migratedWorkspaces) {
      const workspace = config.workspaces.find((candidate) => candidate.id === workspaceId);
      if (!workspace) continue;
      try {
        await auditWriter(workspace.path, {
          id: shortId(),
          workspaceId,
          actor: ctx.actor ?? { type: "host" },
          action: "cloud_plugins.migrate_to_host",
          target: juggleworkConfigPath(workspace.path),
          summary: `Migrated workspace plugin ${ctx.params.pluginId} to host ownership`,
          timestamp: Date.now(),
        });
      } catch {
        auditWarnings.push(workspaceId);
        try {
          logger.log("warn", "host-marketplace-migration:audit-append-failed", { workspaceId });
        } catch {
          // Audit diagnostics must not overturn a committed migration either.
        }
      }
    }
    return jsonResponse(auditWarnings.length > 0 ? { ...result, auditWarnings } : result);
  });

  addRoute(routes, "PUT", "/host/marketplace-plugins/:pluginId", "host", async (ctx) => {
    requireSafeMutation();
    const body = await readHostMarketplaceJsonBody(ctx.request);
    assertExactKeys(body, ["scope", "expectedRevision", "idempotencyKey", "package"], "Request body");
    const packageInput = parseHostMarketplacePackage(body.package);
    if (packageInput.pluginId !== ctx.params.pluginId) {
      throw new ApiError(400, "host_marketplace_plugin_id_mismatch", "Package pluginId must match the route pluginId.");
    }
    const context = parseHostMarketplaceMutationContext(body, environmentId);
    const result = await withPluginOwnershipLock(ctx.params.pluginId, async () => {
      const current = await registry.list(context.scope);
      const existing = current.installations.find((installation) => installation.pluginId === ctx.params.pluginId);
      return !existing || existing.packageRevision === packageInput.revision
        ? registry.install(context, packageInput)
        : registry.update(context, packageInput);
    });
    return jsonResponse(result);
  });

  addRoute(routes, "DELETE", "/host/marketplace-plugins/:pluginId", "host", async (ctx) => {
    requireSafeMutation();
    const body = await readHostMarketplaceJsonBody(ctx.request);
    assertExactKeys(body, ["scope", "expectedRevision", "idempotencyKey"], "Request body");
    return jsonResponse(await withPluginOwnershipLock(ctx.params.pluginId, () => registry.remove(
      parseHostMarketplaceMutationContext(body, environmentId),
      ctx.params.pluginId,
    )));
  });
}

function createRoutes(
  config: ServerConfig,
  approvals: ApprovalService,
  tokens: TokenService,
  env: EnvService,
  onWorkspacesChanged: () => void,
  engineMcpServerState: EngineMcpServerState,
  sessionMutations: SessionMutationCoordinator,
  sessionRunJournal: Awaited<ReturnType<typeof createSessionRunJournal>>,
  sessionPendingOperations: SessionPendingOperationStore,
  sessionModelPreferences: SessionModelPreferenceStore,
  getSessionPendingOperationPump: () => SessionPendingOperationPump | null,
  interactionResolutions: InteractionResolutionCoordinator,
  automationRepository: AutomationRepository,
  automationScheduler: AutomationScheduler,
  sessionPermissionStore: SessionPermissionModeStore,
  sessionResponseLanguageStore: SessionResponseLanguageStore,
  sessionPermissionRootLocks: RootSerialization,
  sessionPermissionBroker: SessionPermissionBroker,
  automationLog: (event: string, fields: Record<string, string | number | boolean | null>) => void,
  githubEventRelayClient: GithubEventRelayClient,
  githubEventAuthStore: GithubEventAuthStore,
  automationEventPoller: AutomationEventPoller,
  automationSubscriptionSync: AutomationSubscriptionSync,
  reviewService: ReviewReadService,
  reviewWorkflow: ReviewWorkflow,
  mediaGeneration: import("./extensions/media-generation.js").MediaGenerationExtensionRuntime,
  imageGeneration: ToonflowImageRuntime,
  hostMarketplacePlugins: HostMarketplacePluginRegistry,
  hostMarketplaceMigration: HostMarketplaceMigrationCoordinator,
  hostMarketplaceEnvironmentId: string,
  hasAnyActiveSessionRuns: () => boolean,
  hostMarketplaceAuditWriter: (workspaceRoot: string, entry: AuditEntry) => Promise<void>,
  logger: ServerLogger,
  fileDeliveries: FileDeliveryService,
  officeDocuments: OfficeDocuments,
  cloudDocTurns: CloudDocTurns,
  cloudDocs: CloudDocsService,
  nativeActionTurns: NativeActionTurns,
  nativeActions: NativeActionsService,
  exclusiveV2Prepare: ExclusiveV2Prepare | undefined,
  localOfficeFiles: LocalOfficeFiles,
  prepareAutomationSession: (
    automationId: string,
    options?: { initializeConversation?: boolean; locale?: string },
  ) => Promise<{ workspaceId: string; sessionId: string }>,
  goals: GoalStore,
  motionExportFfmpeg: string | null | undefined,
  motionReferenceJobs: ReferenceJobs | undefined,
  requireVideoWorkshop: () => Promise<void>,
  renderWebClone: ((url: string, signal: AbortSignal) => Promise<unknown>) | undefined,
): { routes: Route[]; reconcileWorkspaceActiveRuns: (workspace: WorkspaceInfo, signal?: AbortSignal) => Promise<void>; startGoalRunInternally: StartGoalRunInternally; abortGoalRunInternally: ReturnType<typeof registerSessionRoutes>["abortGoalRunInternally"] } {
  const routes: Route[] = [];
  let reconcileWorkspaceActiveRunsForMutation: (workspace: WorkspaceInfo, signal?: AbortSignal) => Promise<void> = async () => {};
  registerHostMarketplacePluginRoutes({
    routes,
    config,
    registry: hostMarketplacePlugins,
    migration: hostMarketplaceMigration,
    environmentId: hostMarketplaceEnvironmentId,
    jsonResponse,
    hasAnyActiveSessionRuns,
    auditWriter: hostMarketplaceAuditWriter,
    logger,
  });
  registerCoreRoutes({
    routes,
    config,
    tokens,
    env,
    serverVersion: SERVER_VERSION,
    opencodeVersion: OPENCODE_VERSION,
    jsonResponse,
    readJsonBody,
    readOptionalJsonBody,
    parseOptionalBoolean,
    ensureWritable,
    buildCapabilities,
    resolveWorkspace,
    resolveOpencodeDirectory,
    createWorkspaceOpencodeClient,
    refreshRegistrationFromLiveStatus: refreshEngineMcpRegistrationFromLiveStatus,
    serializeWorkspace,
    resolveToyUiEnabled,
    resolveDevLogPath,
    createOpenAiRealtimeVoiceSession,
    getVoiceRealtimeStatus,
    mediaGeneration,
    sessionImages: imageGeneration.sessionImages,
  });

  const verifyWorkspaceSession = async (workspace: WorkspaceInfo, sessionId: string, signal: AbortSignal, unavailableCode: string) => {
    const connection = resolveWorkspaceOpencodeConnection(config, workspace);
    if (!connection.baseUrl?.trim()) throw new ApiError(503, "opencode_unconfigured", "当前工作区未连接会话引擎");
    const result = await createWorkspaceOpencodeClient(config, workspace).session.get({ sessionID: sessionId }, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    }).catch(() => null);
    if (!result || (result.response.status !== 404 && !result.response.ok)) {
      throw new ApiError(503, unavailableCode, "无法验证当前会话");
    }
    const session = result.data;
    if (!session || session.id !== sessionId || typeof session.directory !== "string" || !isAbsolute(session.directory) ||
        resolve(session.directory) !== workspace.path || await realpath(workspace.path).catch(() => null) !== workspace.path) {
      throw new ApiError(404, "session_not_found", "Session not found in workspace");
    }
  };
  registerDesignRoutes({
    routes, config, jsonResponse, ensureWritable, requireClientScope, resolveWorkspaceWithoutBootstrap,
    plan: (workspace, input, signal) => createDesignPlan(createWorkspaceOpencodeClient(config, workspace, { rejectRedirects: true }), input, signal),
    revise: (workspace, input, signal) => reviseDesign(createWorkspaceOpencodeClient(config, workspace, { rejectRedirects: true }), input, signal),
    verifySession: (workspace, sessionId, signal) => verifyWorkspaceSession(workspace, sessionId, signal, "design_session_unavailable"),
    history: async (workspace, sessionID, signal) => unwrapOpencodeResult(
      await createWorkspaceOpencodeClient(config, workspace, { rejectRedirects: true }).session.messages(
        { sessionID, limit: 50 }, { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) }), "/session/message"),
  });
  registerWorkspaceRoutes({
    routes,
    config,
    onWorkspacesChanged,
    jsonResponse,
    readJsonBody,
    readOptionalJsonBody,
    parseOptionalBoolean,
    ensureWritable,
    resolveWorkspaceWithoutBootstrap,
    serializeWorkspace,
    warmWorkspaceEngine: (workspace) => { void workspaceEngineWarmup.warm(config, workspace); },
    requireVideoWorkshop,
    motionChat: motionReferenceJobs && {
      jobs: motionReferenceJobs,
      verifySession: (workspace, sessionId, signal) => verifyWorkspaceSession(workspace, sessionId, signal, "motion_chat_session_unavailable"),
    },
    prepareWorkspaceRemoval: async (workspace) => {
      await reconcileWorkspaceActiveRunsForMutation(workspace, AbortSignal.timeout(5_000));
      const activeRuns = sessionMutations.listActive(workspace.id);
      if (activeRuns.length > 0) {
        throw new ApiError(409, "workspace_active_runs", "Stop active tasks before removing this workspace", {
          activeRunCount: activeRuns.length,
        });
      }
    },
  });

  registerReviewRoutes({
    routes,
    config,
    service: reviewService,
    jsonResponse,
    resolveWorkspaceForInspection,
  });

  registerReviewWorkflowRoutes({
    routes, workflow: reviewWorkflow, jsonResponse, readJsonBody,
    authorizeWrite: (ctx) => { ensureWritable(config); requireClientScope(ctx, "collaborator"); },
    resolveWorkspace: (id, inspection) => inspection ? resolveWorkspaceForInspection(config, id) : resolveWorkspace(config, id),
  });

  registerToonflowRoutes({ routes, config, env, mediaGenerationRuntime: mediaGeneration, imageGenerationRuntime: imageGeneration, resolveWorkspace, jsonResponse,
    listProviders: async (workspace) => {
      const result = await createWorkspaceOpencodeClient(config, workspace).provider.list();
      if (!result.response.ok || !result.data) throw new ApiError(502, "model_catalog_unavailable", "模型目录暂不可用");
      return result.data;
    },
  });

  registerProviderAuthRoutes({
    routes,
    config,
    jsonResponse,
    readJsonBody,
    ensureWritable,
    resolveWorkspace,
    createWorkspaceOpencodeClient,
    env,
  });

  const sessionRoutes = registerSessionRoutes({
    sessionImages: imageGeneration.sessionImages,
    routes,
    config,
    env,
    jsonResponse,
    parseOptionalBoolean,
    parseOptionalPositiveInteger,
    parseOptionalNonNegativeInteger,
    readJsonBody,
    ensureWritable,
    requireClientScope,
    resolveWorkspace,
    resolveWorkspaceWithoutBootstrap,
    createWorkspaceOpencodeClient,
    unwrapOpencodeResult,
    dispatchSessionPromptAsync: async (routeConfig, workspace, sessionId, prompt, beforeDispatch) => {
      const run = sessionMutations.getActive(workspace.id, sessionId);
      const boundPrompt = run && workspace.workspaceType !== "remote"
        ? fileDeliveries.preparePrompt(workspace.id, sessionId, run.runId, prompt)
        : prompt;
      const { officeSelectionRefs, officeInstructions, cloudDocTurn, nativeActionScope, ...enginePrompt } = boundPrompt;
      normalizeCloudDocPromptParts(enginePrompt.parts);
      if (typeof enginePrompt.messageID === "string" && workspace.workspaceType !== "remote") {
        cloudDocTurns.register(workspace.id, sessionId, enginePrompt.messageID, (cloudDocTurn as import("./cloud-docs/turns.js").CloudDocTurnInput | undefined) ?? { currentTenantId: null, references: [], activeDoc: null });
        nativeActionTurns.register(workspace.id, sessionId, enginePrompt.messageID, nativeActionScope as NativeActionScope | undefined);
      }
      if (workspace.workspaceType === "remote" && ((Array.isArray(officeSelectionRefs) && officeSelectionRefs.length) || (Array.isArray(officeInstructions) && officeInstructions.length)))
        throw new ApiError(409, "office_selection_local_only", "选区编辑需要本机文档会话");
      if (workspace.workspaceType !== "remote" && typeof enginePrompt.messageID === "string") {
        await officeDocuments!.prepareSelectionTurn(workspace.id, sessionId, enginePrompt.messageID, {
          officeSelectionRefs: officeSelectionRefs as string[] | undefined,
          officeInstructions: officeInstructions as import("./office/selection-edits.js").OfficeSelectionSubmission["officeInstructions"],
        });
        if (Array.isArray(officeSelectionRefs) && officeSelectionRefs.length && run) {
          const context = officeDocuments!.selections.context(workspace.id, sessionId, enginePrompt.messageID);
          fileDeliveries.registry(workspace.id).recordOfficeSelection({ sessionId, turnId: enginePrompt.messageID, runId: run.runId }, {
            references: context.references.map((ref) => ({ referenceId: ref.referenceId, kind: ref.locator.kind, preview: ref.preview })), instructions: context.instructions as import("@jugglework/types/office").OfficeSelectionInstruction[],
          });
        }
        if (Array.isArray(officeSelectionRefs) && officeSelectionRefs.length && Array.isArray(enginePrompt.parts)) {
          const previews = officeDocuments!.selections.context(workspace.id, sessionId, enginePrompt.messageID).references;
          const part = enginePrompt.parts.find((part: any) => part?.type === "text");
          if (part) part.metadata = { ...part.metadata, officeSelections: previews.map(({ referenceId, preview }) => ({ referenceId, preview })), officeInstructions };
        }
      }
      await dispatchSessionPromptAsync(
        routeConfig,
        workspace,
        sessionId,
        enginePrompt,
        run?.origin === "remote-control",
        beforeDispatch,
      );
    },
    dispatchSessionAbort,
    preparePromptAdmission: async (identity, selection = {}) => {
      const workspace = config.workspaces.find((item) => item.id === identity.workspaceId);
      if (workspace?.workspaceType === "remote" && (selection.officeSelectionRefs?.length || selection.officeInstructions?.length))
        throw new ApiError(409, "office_selection_local_only", "选区编辑需要本机文档会话");
      if (workspace?.workspaceType !== "remote") {
        const origin = fileDeliveries.prepareAdmission(identity);
        await officeDocuments!.prepareSelectionTurn(identity.workspaceId, identity.sessionId, origin.turnId, selection);
        if (selection.officeSelectionRefs?.length) {
          const context = officeDocuments!.selections.context(identity.workspaceId, identity.sessionId, origin.turnId);
          fileDeliveries.registry(identity.workspaceId).recordOfficeSelection(origin, {
            references: context.references.map((ref) => ({ referenceId: ref.referenceId, kind: ref.locator.kind, preview: ref.preview })), instructions: context.instructions as import("@jugglework/types/office").OfficeSelectionInstruction[],
          });
        }
      }
    },
    sessionMutations,
    sessionPendingOperations,
    sessionModelPreferences,
    goals,
    readRunTerminalStatus: sessionRunJournal.terminalStatus,
    hasRecordedTerminal: sessionRunJournal.hasRecordedTerminal,
    listRunTerminals: sessionRunJournal.listTerminals,
    listLifecycleFeed: sessionRunJournal.listFeed,
    ackLifecycleFeed: sessionRunJournal.ackFeed,
    sessionPendingOperationPump: {
      wake: () => getSessionPendingOperationPump()?.wake() ?? Promise.resolve(),
      cancelAll: (commandCorrelationId) => getSessionPendingOperationPump()?.cancelAll(commandCorrelationId)
        ?? Promise.resolve(sessionPendingOperations.cancelAllPendingRemote(commandCorrelationId).cancelled),
      enable: (policy) => getSessionPendingOperationPump()?.enable(policy)
        ?? sessionPendingOperations.enableRemoteAcceptance(policy),
      close: () => getSessionPendingOperationPump()?.close() ?? Promise.resolve(),
      drained: () => getSessionPendingOperationPump()?.drained() ?? Promise.resolve(),
    },
    applySessionResponseLanguage: (input) => {
      const mutation = sessionResponseLanguageStore.apply(input);
      return {
        language: mutation.language,
        rollback: () => sessionResponseLanguageStore.rollback(mutation),
      };
    },
    resolveSessionResponseLanguage: (input) => sessionResponseLanguageStore.resolve(input),
    readSessionResponseLanguage: (workspaceId, sessionId) => sessionResponseLanguageStore.read(workspaceId, sessionId),
    copySessionResponseLanguage: (workspaceId, sourceSessionId, targetSessionId) => {
      sessionResponseLanguageStore.copy(workspaceId, sourceSessionId, targetSessionId);
    },
    onSessionDeleted: (workspaceId, sessionId) => {
      // Remove server-owned permission-mode state for the deleted root tree.
      sessionPermissionStore.deleteRootSessionRecords(workspaceId, sessionId);
      sessionResponseLanguageStore.delete(workspaceId, sessionId);
      sessionModelPreferences.delete(workspaceId, sessionId);
      goals.deleteSession(workspaceId, sessionId);
    },
  });
  const { reconcileWorkspaceActiveRuns, startGoalRunInternally, abortGoalRunInternally } = sessionRoutes;
  reconcileWorkspaceActiveRunsForMutation = reconcileWorkspaceActiveRuns;

  addRoute(routes, "GET", "/internal/session-response-language/:sessionId", "client", async (ctx) => {
    const directory = ctx.url.searchParams.get("directory")?.trim() ?? "";
    const workspaceId = ctx.url.searchParams.get("workspaceId")?.trim() ?? "";
    const workspace = directory
      ? findWorkspaceByDirectory(config, directory)
      : workspaceId
        ? config.workspaces.find((entry) => entry.id === workspaceId && entry.workspaceType !== "remote") ?? null
        : null;
    if (!workspace) throw new ApiError(404, "workspace_not_found", "Workspace not found for response language");
    const opencode = createWorkspaceOpencodeClient(config, workspace);
    const language = await sessionResponseLanguageStore.readInherited({
      workspaceId: workspace.id,
      sessionId: ctx.params.sessionId,
      readParent: async (sessionId) => {
        const response = await opencode.session.get({ sessionID: sessionId }).catch(() => null);
        const session = response?.data;
        return isRecord(session) && typeof session.parentID === "string"
          ? session.parentID.trim() || null
          : null;
      },
    });
    return jsonResponse({ language });
  });

  registerInteractionRoutes({
    routes,
    config,
    jsonResponse,
    readJsonBody,
    ensureWritable,
    requireClientScope,
    resolveWorkspace,
    createWorkspaceOpencodeClient,
    interactionResolutions,
    evaluatePermissionCeiling: createInteractionPermissionCeiling(config),
  });

  registerSessionPermissionRoutes({
    routes,
    config,
    store: sessionPermissionStore,
    rootLocks: sessionPermissionRootLocks,
    jsonResponse,
    readJsonBody,
    ensureWritable,
    requireClientScope,
    resolveWorkspace,
    createWorkspaceOpencodeClient,
    interactionResolutions,
  });

  registerCloudMcpRoutes({
    routes,
    config,
    jsonResponse,
    readJsonBody,
    ensureWritable,
    requireClientScope,
    resolveWorkspace,
    resolveOpencodeDirectory,
    createWorkspaceOpencodeClient,
    refreshRegistrationFromLiveStatus: refreshEngineMcpRegistrationFromLiveStatus,
    registerRuntimeMcp: (routeConfig, workspace, onlyNames, options) =>
      syncRuntimeMcpToOpencodeEngine(
        routeConfig,
        workspace,
        onlyNames,
        options,
        engineMcpServerState,
      ),
    serverMetadata: { serverVersion: SERVER_VERSION, expectedOpencodeVersion: OPENCODE_VERSION },
  });

  registerAutomationRoutes({
    routes,
    config,
    repository: automationRepository,
    jsonResponse,
    readJsonBody,
    ensureWritable,
    requireClientScope,
    onChanged: () => automationScheduler.notifyChanged(),
    prepareSession: prepareAutomationSession,
    log: automationLog,
    resolveWorkspace,
    createWorkspaceOpencodeClient,
    listWorkspaceMcp: listMcp,
    enabled: resolveLocalAutomationEnabled(),
    providerCredentials: createWorkspaceProviderCredentialResolver({ config, env, readOnly: true }),
    githubEventRelay: githubEventRelayClient,
    githubEventAuthStore,
    githubEventPoller: automationEventPoller,
    automationSubscriptionAccounts: automationSubscriptionSync,
  });

  addRoute(routes, "POST", "/workspace/:id/diagnostics/agent-context", "client", async (ctx) => {
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspaceForInspection(config, ctx.params.id);
    if (workspace.workspaceType === "remote") {
      throw new ApiError(
        400,
        "agent_diagnostics_workspace_unsupported",
        "Agent diagnostics must run on the JuggleWork server that owns a local workspace",
      );
    }
    // Reserve before consuming untrusted bytes and hold the reservation through
    // report completion. The cooldown remains charged for invalid, oversized,
    // timed-out, and otherwise unsuccessful attempts.
    const releaseReservation = reserveAgentDiagnosticsRun(config, ctx.actor, workspace.id);
    try {
      const parsed = agentContextDiagnosticsRequestSchema.safeParse(await readAgentDiagnosticsJsonBody(ctx.request));
      if (!parsed.success) {
        throw new ApiError(400, "invalid_agent_diagnostics_request", "Agent diagnostics request is invalid");
      }
      const opencode = createWorkspaceOpencodeClient(config, workspace, { boundedDiagnosticsReads: true });
      const diagnosticsSignal = AbortSignal.any([ctx.request.signal, AbortSignal.timeout(24_000)]);
      const response = jsonResponse(await runAgentContextDiagnostics({
        config,
        workspace,
        request: parsed.data,
        inspectRegistration: (name, mcpConfig) =>
          inspectEngineMcpRegistrationInState(
            config,
            engineMcpServerState,
            workspace,
            name,
            mcpConfig,
          ),
        dependencies: {
          signal: diagnosticsSignal,
          inspectEffectiveEngine: async (signal) => {
            const [configResult, agentResult] = await Promise.all([
              opencode.config.get({}, { signal }),
              opencode.app.agents({}, { signal }),
            ]);
            return {
              config: unwrapOpencodeResult(configResult, "/config"),
              agents: unwrapOpencodeResult(agentResult, "/agent"),
            };
          },
        },
      }));
      response.headers.set("Cache-Control", "no-store");
      return response;
    } finally {
      releaseReservation();
    }
  });

  addRoute(routes, "GET", "/workspace/:id/config", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const jugglework = await readJuggleWorkConfigForWorkspace(config, workspace);
    const opencode = mergeOpencodeConfigs(
      await readOpencodeConfig(workspace.path),
      await readRuntimeOpencodeConfig(config, workspace.id),
    );
    const lastAudit = await readLastAudit(workspace.path, workspace.id);
    return jsonResponse({ opencode, jugglework, updatedAt: lastAudit?.timestamp ?? null });
  });

  addRoute(routes, "GET", "/workspace/:id/desktop-cloud-sync", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const jugglework = await readJuggleWorkConfigForWorkspace(config, workspace);
    return jsonResponse(readDesktopCloudSyncState(jugglework));
  });

  addRoute(routes, "POST", "/workspace/:id/desktop-cloud-sync", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const snapshot = normalizeResourceSnapshot(body.snapshot);
    if (!snapshot) {
      throw new ApiError(400, "invalid_payload", "snapshot is required");
    }

    const result = await enqueueDesktopCloudSync(async () => {
      const jugglework = await readJuggleWorkConfigForWorkspace(config, workspace);
      const installed = await readInstalledCloudPlugins(config, workspace.id);
      const cloudImports = {
        ...installed,
        providers: readWorkspaceCloudImports(jugglework).providers,
      };
      const next = syncDesktopCloudResources({ jugglework: { ...jugglework, cloudImports }, snapshot });
      // The plugin DB owns plugins/marketplaces, but provider import baselines live in
      // the workspace config. Writing the merged cloudImports back erased providers
      // and drove the provider-sync dispose/create loop.
      await writeJuggleWorkWorkspaceConfig(config, workspace.id, (current) => ({
        ...current,
        desktopCloudSync: next.state,
      }));
      await recordAudit(workspace.path, {
        id: shortId(),
        workspaceId: workspace.id,
        actor: ctx.actor ?? { type: "remote" },
        action: "desktop_cloud_sync.update",
        target: juggleworkConfigPath(workspace.path),
        summary: "Updated desktop cloud sync state",
        timestamp: Date.now(),
      });
      return next;
    });
    return jsonResponse({ changes: result.changes, state: result.state });
  });

  addRoute(routes, "GET", "/workspace/:id/cloud-plugins", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const cloudImports = await readInstalledCloudPlugins(config, workspace.id);
    return jsonResponse({ marketplaces: cloudImports.marketplaces, plugins: cloudImports.plugins });
  });

  addRoute(routes, "POST", "/workspace/:id/cloud-plugins", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    requireCloudPluginWorkspaceSupported(workspace);
    const body = await readJsonBody(ctx.request);
    const resolved = readCloudPluginResolved(body.resolved);
    const marketplace = body.marketplace && typeof body.marketplace === "object" && !Array.isArray(body.marketplace)
      ? Object.fromEntries(Object.entries(body.marketplace))
      : null;
    const marketplaceId = typeof body.marketplaceId === "string" && body.marketplaceId.trim()
      ? body.marketplaceId.trim()
      : null;

    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "cloud_plugins.install",
      summary: `Install cloud plugin ${resolved.plugin.name}`,
      paths: [juggleworkConfigPath(workspace.path), join(workspace.path, ".opencode")],
    });

    const result = await withPluginOwnershipLock(resolved.plugin.id, async () => {
      await assertPluginNotHostInstalled({
        registry: hostMarketplacePlugins,
        config,
        workspaceId: workspace.id,
        resolved,
        cloudGatewayHosted: true,
      });
      return installCloudPlugin({
        serverConfig: config,
        workspaceId: workspace.id,
        workspaceRoot: workspace.path,
        marketplaceId,
        marketplace: marketplaceId
          ? {
              id: marketplaceId,
              name: typeof marketplace?.name === "string" ? marketplace.name : marketplaceId,
              updatedAt: typeof marketplace?.updatedAt === "string" ? marketplace.updatedAt : null,
            }
          : null,
        // 组织云端插件：远程 MCP 走 Connect 网关，不在工作区留本地副本。
        cloudGatewayHosted: true,
        synchronizeEngine: createCloudPluginEngineSynchronizer(
          config,
          workspace,
          engineMcpServerState,
        ),
        resolved,
      });
    });
    const imported = result.item;

    if (result.changed && result.status !== "failed") await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "cloud_plugins.install",
      target: juggleworkConfigPath(workspace.path),
      summary: `Installed cloud plugin ${resolved.plugin.name}`,
      timestamp: Date.now(),
    });

    for (const file of !result.changed || result.status === "failed" ? [] : imported.files) {
      emitReloadEvent(ctx.reloadEvents, workspace, file.objectType === "mcp" ? "mcp" : file.objectType === "skill" ? "skills" : file.objectType === "agent" ? "agents" : file.objectType === "command" ? "commands" : "config", {
        type: file.objectType === "skill" || file.objectType === "agent" || file.objectType === "command" || file.objectType === "mcp" ? file.objectType : "config",
        name: file.title,
        action: "added",
      });
    }

    return jsonResponse({
      item: imported,
      changed: result.changed,
      current: result.current,
      operation: result.operation,
      mutations: result.mutations,
      refreshHints: result.refreshHints,
      warnings: result.warnings,
      status: result.status,
      outcomes: result.outcomes,
      conflicts: result.conflicts,
      ...(result.cause ? { cause: result.cause } : {}),
      ...(result.rollbackFailures ? { rollbackFailures: result.rollbackFailures } : {}),
    });
  });

  // Claude Code plugin bundles (MCP + skills + commands + agents) installed
  // straight from a GitHub repo. `dryRun: true` returns the "Will install"
  // preview without writing anything; install reuses the cloud-plugin
  // machinery, so uninstall goes through DELETE /cloud-plugins/:pluginId.
  addRoute(routes, "POST", "/workspace/:id/claude-plugins", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const url = typeof body.url === "string" ? body.url.trim() : "";
    if (!url) throw new ApiError(400, "invalid_payload", "GitHub URL is required");
    const ref = typeof body.ref === "string" && body.ref.trim() ? body.ref.trim() : undefined;
    const dryRun = body.dryRun === true;

    const bundle = await resolveClaudePluginBundle({ url, ref });
    if (dryRun) {
      return jsonResponse({ preview: bundle.preview });
    }

    requireCloudPluginWorkspaceSupported(workspace);
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "cloud_plugins.install",
      summary: `Install Claude plugin ${bundle.resolved.plugin.name} from ${bundle.preview.source.owner}/${bundle.preview.source.repo}`,
      paths: [juggleworkConfigPath(workspace.path), join(workspace.path, ".opencode")],
    });

    const result = await withPluginOwnershipLock(bundle.resolved.plugin.id, async () => {
      await assertPluginNotHostInstalled({
        registry: hostMarketplacePlugins,
        config,
        workspaceId: workspace.id,
        resolved: bundle.resolved,
      });
      return installCloudPlugin({
        serverConfig: config,
        workspaceId: workspace.id,
        workspaceRoot: workspace.path,
        marketplaceId: null,
        resolved: bundle.resolved,
        synchronizeEngine: createCloudPluginEngineSynchronizer(
          config,
          workspace,
          engineMcpServerState,
        ),
      });
    });
    const imported = result.item;

    if (result.changed && result.status !== "failed") await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "cloud_plugins.install",
      target: juggleworkConfigPath(workspace.path),
      summary: `Installed Claude plugin ${bundle.resolved.plugin.name} from ${url}`,
      timestamp: Date.now(),
    });

    for (const file of !result.changed || result.status === "failed" ? [] : imported.files) {
      emitReloadEvent(ctx.reloadEvents, workspace, file.objectType === "mcp" ? "mcp" : file.objectType === "skill" ? "skills" : file.objectType === "agent" ? "agents" : file.objectType === "command" ? "commands" : "config", {
        type: file.objectType === "skill" || file.objectType === "agent" || file.objectType === "command" || file.objectType === "mcp" ? file.objectType : "config",
        name: file.title,
        action: "added",
      });
    }

    return jsonResponse({
      item: imported,
      preview: bundle.preview,
      changed: result.changed,
      current: result.current,
      operation: result.operation,
      mutations: result.mutations,
      refreshHints: result.refreshHints,
      warnings: result.warnings,
      status: result.status,
      outcomes: result.outcomes,
      conflicts: result.conflicts,
      ...(result.cause ? { cause: result.cause } : {}),
      ...(result.rollbackFailures ? { rollbackFailures: result.rollbackFailures } : {}),
    });
  });

  addRoute(routes, "DELETE", "/workspace/:id/cloud-plugins/:pluginId", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    requireCloudPluginWorkspaceSupported(workspace);
    const pluginId = ctx.params.pluginId ?? "";

    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "cloud_plugins.remove",
      summary: `Remove cloud plugin ${pluginId}`,
      paths: [juggleworkConfigPath(workspace.path), join(workspace.path, ".opencode")],
    });

    const result = await withPluginOwnershipLock(pluginId, () => removeCloudPlugin({
      serverConfig: config,
      workspaceId: workspace.id,
      workspaceRoot: workspace.path,
      pluginId,
      synchronizeEngine: createCloudPluginEngineSynchronizer(
        config,
        workspace,
        engineMcpServerState,
      ),
    }));
    const removed = result.item;

    if (result.changed) await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "cloud_plugins.remove",
      target: juggleworkConfigPath(workspace.path),
      summary: `Removed cloud plugin ${removed.name}`,
      timestamp: Date.now(),
    });

    for (const file of removed.files) {
      emitReloadEvent(ctx.reloadEvents, workspace, file.objectType === "mcp" ? "mcp" : file.objectType === "skill" ? "skills" : file.objectType === "agent" ? "agents" : file.objectType === "command" ? "commands" : "config", {
        type: file.objectType === "skill" || file.objectType === "agent" || file.objectType === "command" || file.objectType === "mcp" ? file.objectType : "config",
        name: file.title,
        action: "removed",
      });
    }

    return jsonResponse({
      item: removed,
      changed: result.changed,
      current: result.current,
      operation: result.operation,
      mutations: result.mutations,
      refreshHints: result.refreshHints,
      warnings: result.warnings,
      status: result.status,
      outcomes: result.outcomes,
      conflicts: result.conflicts,
    });
  });

  addRoute(routes, "GET", "/workspace/:id/authorized-folders", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const opencode = mergeOpencodeConfigs(
      await readOpencodeConfig(workspace.path),
      await readRuntimeOpencodeConfig(config, workspace.id),
    );
    const foldersConfig = readAuthorizedFoldersFromOpencodeConfig(opencode, workspace.path);
    return jsonResponse(buildAuthorizedFoldersResponse(workspace, foldersConfig));
  });

  addRoute(routes, "PUT", "/workspace/:id/authorized-folders", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const folders = parseAuthorizedFoldersPayload(body.folders, workspace.path);
    const configPath = juggleworkConfigPath(workspace.path);

    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "config.authorized_folders.write",
      summary: "Update authorized folders",
      paths: [configPath],
    });

    const persistedOpencode = await readOpencodeConfig(workspace.path);
    const runtimeOpencode = await readRuntimeOpencodeConfig(config, workspace.id);
    const existingOpencode = mergeOpencodeConfigs(persistedOpencode, runtimeOpencode);
    const existingFoldersConfig = readAuthorizedFoldersFromOpencodeConfig(existingOpencode, workspace.path);
    const nextExternalDirectory = mergeAuthorizedFoldersIntoExternalDirectory(
      folders,
      existingFoldersConfig.hiddenEntries,
    );

    await writeRuntimeOpencodeConfig(config, workspace.id, (current) => ({
      ...current,
      permission: {
        ...(ensurePlainObject(current.permission)),
        external_directory: nextExternalDirectory ?? {},
      },
    }));

    const updatedAt = Date.now();
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "config.authorized_folders.write",
      target: configPath,
      summary: "Updated authorized folders",
      timestamp: updatedAt,
    });

    emitReloadEvent(ctx.reloadEvents, workspace, "config", buildConfigTrigger(configPath));

    const updatedFoldersConfig = readAuthorizedFoldersFromOpencodeConfig({
      permission: { external_directory: nextExternalDirectory ?? {} },
    }, workspace.path);

    const response: AuthorizedFoldersUpdateResponse = {
      folders: updatedFoldersConfig.folders,
      hiddenCount: Object.keys(updatedFoldersConfig.hiddenEntries).length,
      updatedAt,
    };
    return jsonResponse(response);
  });

  addRoute(routes, "POST", "/workspace/:id/runtime-config/migrate", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const configPath = juggleworkConfigPath(workspace.path);

    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "config.runtime_migrate",
      summary: "Migrate legacy runtime OpenCode config",
      paths: [configPath],
    });

    // Resolve the effective jugglework config (DB, migrating any legacy file
    // contents in on read) so legacy runtime keys are detected wherever they
    // currently live.
    let juggleworkError: string | null = null;
    let juggleworkData: Record<string, unknown> = {};
    try {
      juggleworkData = await readJuggleWorkConfigForWorkspace(config, workspace);
    } catch (error) {
      if (error instanceof ApiError && error.code === "invalid_json") {
        juggleworkError = error.message;
      } else {
        throw error;
      }
    }
    const legacy = legacyRuntimeConfigFromJuggleWorkConfig(juggleworkData);
    const user = userRuntimeConfigFromOpencodeConfig(await readOpencodeConfig(workspace.path));
    if (!legacy.keys.length && !user.keys.length) {
      return jsonResponse({ migrated: false, keys: [], legacyKeys: [], userOpencodeKeys: [], updatedAt: null, legacyError: juggleworkError });
    }

    await writeRuntimeOpencodeConfig(config, workspace.id, (current) => (
      mergeLegacyRuntimeConfig(mergeLegacyRuntimeConfig(current, legacy.config), user.config)
    ));
    if (legacy.keys.length && !juggleworkError) {
      await writeJuggleWorkConfigForWorkspace(config, workspace, removeLegacyRuntimeConfig(juggleworkData), false);
    }
    await removeUserRuntimeConfigFromOpencode(workspace.path, user.keys);

    const updatedAt = Date.now();
    const keys = [...legacy.keys, ...user.keys];
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "config.runtime_migrate",
      target: configPath,
      summary: `Migrated runtime OpenCode config: ${keys.join(", ")}`,
      timestamp: updatedAt,
    });
    emitReloadEvent(ctx.reloadEvents, workspace, "config", buildConfigTrigger(configPath));

    return jsonResponse({ migrated: true, keys, legacyKeys: legacy.keys, userOpencodeKeys: user.keys, updatedAt, legacyError: juggleworkError });
  });

  addRoute(routes, "POST", "/workspace/:id/runtime-config/disabled-providers", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const providers = parseDisabledProvidersPayload(body.providers);
    const result = await writeRuntimeOpencodeConfig(config, workspace.id, (current) => ({
      ...current,
      disabled_providers: providers,
    }));

    if (result.changed) {
      emitReloadEvent(ctx.reloadEvents, workspace, "config", buildConfigTrigger(juggleworkRuntimeConfigFilePath(config)));
    }

    return jsonResponse({
      ok: true,
      disabledProviders: runtimeDisabledProviderList(result.config),
      changed: result.changed,
    });
  });

  addRoute(routes, "GET", "/workspace/:id/runtime-config", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const runtime = await readRuntimeOpencodeConfig(config, workspace.id);
    // Report legacy runtime keys from the effective (DB-backed) jugglework config
    // so the status reflects post-migration state, while still surfacing parse
    // errors from a malformed legacy file.
    const fileStatus = await readJuggleWorkConfigForStatus(workspace.path);
    const effectiveJuggleWork = fileStatus.error ? {} : await readJuggleWorkConfigForWorkspace(config, workspace);
    const legacy = legacyRuntimeConfigFromJuggleWorkConfig(effectiveJuggleWork);
    const rawOpencode = await readRawOpencodeConfig(opencodeConfigPath(workspace.path));
    const persistedOpencode = await readOpencodeConfig(workspace.path);
    const globalOpencodePath = resolveOpencodeConfigFilePath("global", workspace.path);
    const rawGlobalOpencode = await readRawOpencodeConfig(globalOpencodePath);
    const emptyGlobalOpencode: Record<string, unknown> = {};
    const globalOpencode = (await readJsoncFile(globalOpencodePath, emptyGlobalOpencode, { allowInvalid: true })).data;
    const effectiveRuntime = await buildJuggleWorkRuntimeConfigObject(config, workspace.id);
    const user = userRuntimeConfigFromOpencodeConfig(persistedOpencode);
    const managedFile = await readManagedRuntimeConfigDebug(config);
    const sweep = await readLegacyConfigSweepState(config);

    return jsonResponse({
      runtime,
      runtimeKeys: runtimeConfigKeys(runtime),
      effectiveRuntime,
      ...managedFile,
      sweep,
      sources: {
        projectOpencode: {
          path: opencodeConfigPath(workspace.path),
          exists: rawOpencode.exists,
          keys: userOpencodeConfigKeys(persistedOpencode),
          config: persistedOpencode,
        },
        globalOpencode: {
          path: globalOpencodePath,
          exists: rawGlobalOpencode.exists,
          keys: userOpencodeConfigKeys(globalOpencode),
          config: globalOpencode,
        },
        runtimeDatabase: {
          keys: runtimeConfigKeys(runtime),
          config: runtime,
        },
        injected: {
          keys: runtimeConfigKeys(effectiveRuntime),
          config: effectiveRuntime,
        },
      },
      legacyJuggleWork: {
        path: juggleworkConfigPath(workspace.path),
        keys: legacy.keys,
        error: fileStatus.error,
      },
      userOpencode: {
        path: opencodeConfigPath(workspace.path),
        exists: rawOpencode.exists,
        keys: userOpencodeConfigKeys(persistedOpencode),
        migratableKeys: user.keys,
      },
    });
  });

  addRoute(routes, "GET", "/workspace/:id/opencode-config", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const scope = normalizeOpencodeScope(ctx.url.searchParams.get("scope"));
    const configPath = resolveOpencodeConfigFilePath(scope, workspace.path);
    const result = await readRawOpencodeConfig(configPath);
    return jsonResponse({ path: configPath, exists: result.exists, content: result.content });
  });

  addRoute(routes, "POST", "/workspace/:id/opencode-config", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const scope = normalizeOpencodeScope(typeof body.scope === "string" ? body.scope : null);
    const content = typeof body.content === "string" ? body.content : null;
    if (content === null) {
      throw new ApiError(400, "invalid_payload", "content must be a string");
    }

    const configPath = resolveOpencodeConfigFilePath(scope, workspace.path);
    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: scope === "global" ? "config.global.write" : "config.write",
      summary: `Write ${scope} OpenCode config`,
      paths: [configPath],
    });

    const nextContent = content.endsWith("\n") ? content : `${content}\n`;
    const current = await readRawOpencodeConfig(configPath);
    const changed = !current.exists || current.content !== nextContent;
    if (changed) {
      await ensureDir(dirname(configPath));
      await writeFile(configPath, nextContent, "utf8");
    }

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: scope === "global" ? "config.global.write" : "config.write",
      target: configPath,
      summary: `Updated ${scope} OpenCode config`,
      timestamp: Date.now(),
    });

    if (scope === "project" && changed) {
      emitReloadEvent(ctx.reloadEvents, workspace, "config", buildConfigTrigger(configPath));
    }

    return jsonResponse({
      ok: true,
      status: 0,
      stdout: `Wrote ${configPath}`,
      stderr: "",
    });
  });

  addRoute(routes, "GET", "/workspace/:id/audit", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const limitParam = ctx.url.searchParams.get("limit");
    const parsed = limitParam ? Number(limitParam) : NaN;
    const limit = Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 200) : 50;
    const items = await readAuditEntries(workspace.path, workspace.id, limit);
    return jsonResponse({ items });
  });

  // Cloud provider reconciliation is initiated by the local CLI host, not by
  // an interactive client. Keep this authority separate from the general
  // config PATCH, which must continue to require user approval.
  addRoute(routes, "PATCH", "/workspace/:id/cloud-provider-config", "host-token", async (ctx) => {
    ensureWritable(config);
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const provider = body.provider;
    if (Object.keys(body).length !== 1 || !isRecord(provider) || !Object.keys(provider).length) {
      throw new ApiError(400, "invalid_cloud_provider_config", "Cloud provider config patch is invalid");
    }
    const workspaceConfig = await readJuggleWorkWorkspaceConfig(config, workspace.id);
    const imported = isRecord(workspaceConfig.cloudImports) && isRecord(workspaceConfig.cloudImports.providers)
      ? Object.values(workspaceConfig.cloudImports.providers).filter(isRecord)
      : [];
    const ownedProviderIds = new Set(imported.flatMap((item) => typeof item.providerId === "string" ? [item.providerId] : []));
    if (Object.entries(provider).some(([id, value]) => value === null
      ? !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(id)
      : !/^lpr_[a-z0-9._-]{1,124}$/i.test(id) || !isRecord(value))) {
      throw new ApiError(400, "invalid_cloud_provider_config", "Cloud provider config patch is invalid");
    }
    if (Object.entries(provider).some(([id, value]) => value === null && !ownedProviderIds.has(id))) {
      throw new ApiError(409, "cloud_provider_delete_unowned", "Cloud provider deletion requires an exact owning import baseline");
    }
    const result = await writeRuntimeOpencodeConfig(config, workspace.id, (current) => ({
      ...current,
      provider: mergeRuntimeProviderUpdate(current.provider, provider),
    }));
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "cloud-provider-config.patch",
      target: juggleworkConfigPath(workspace.path),
      summary: "Patched Cloud-managed provider config",
      timestamp: Date.now(),
    });
    if (result.changed) {
      emitReloadEvent(ctx.reloadEvents, workspace, "config", buildConfigTrigger(juggleworkConfigPath(workspace.path)));
    }
    return jsonResponse({ updatedAt: Date.now() });
  });

  addRoute(routes, "PATCH", "/workspace/:id/config", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const opencode = body.opencode as Record<string, unknown> | undefined;
    const jugglework = body.jugglework as Record<string, unknown> | undefined;
    let runtimeChanged = false;

    if (!opencode && !jugglework) {
      throw new ApiError(400, "invalid_payload", "opencode or jugglework updates required");
    }

    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "config.patch",
      summary: "Patch workspace config",
      paths: [opencode || jugglework ? juggleworkConfigPath(workspace.path) : null].filter(Boolean) as string[],
    });

    if (opencode) {
      const configPath = juggleworkConfigPath(workspace.path);
      const nextOpencode = ensurePlainObject(opencode);
      const { permission, provider, compaction, ...topLevelUpdates } = nextOpencode;
      const logicalUpdates: Record<string, unknown> = { ...topLevelUpdates };

      // Per-provider merge: record values upsert, explicit `null` deletes
      // (mergeRuntimeProviderUpdate) — so clients can remove runtime-managed
      // providers (e.g. cloud imports) without read-modify-write races.
      const providerUpdate = isRecord(provider) ? provider : {};
      if (Object.keys(providerUpdate).length) {
        const currentRuntime = await readRuntimeOpencodeConfig(config, workspace.id);
        logicalUpdates.provider = mergeRuntimeProviderUpdate(currentRuntime.provider, providerUpdate);
      }

      if (isRecord(compaction)) {
        const currentRuntime = await readRuntimeOpencodeConfig(config, workspace.id);
        logicalUpdates.compaction = {
          ...(isRecord(currentRuntime.compaction) ? currentRuntime.compaction : {}),
          ...compaction,
        };
      } else if (compaction === null) {
        // TIPS: 显式 null 表示清除运行时层的 compaction，与 `provider` 字段的
        // "null 删除" 约定一致。自动压缩已改为全局配置项，客户端需要能移除
        // 工作区运行时层的遗留值，否则工作区级旧值会静默压过全局设置。
        logicalUpdates.compaction = undefined;
      }

      const permissionUpdate = ensurePlainObject(permission);
      if (Object.prototype.hasOwnProperty.call(permissionUpdate, "external_directory")) {
        const existingRuntime = await readRuntimeOpencodeConfig(config, workspace.id);
        const existingPermission = ensurePlainObject(existingRuntime.permission);
        const nextExternalDirectory = permissionUpdate.external_directory;
        const existingPermissionKeys = Object.keys(existingPermission);
        const removePermissionParent =
          typeof nextExternalDirectory === "undefined" &&
            (existingPermissionKeys.length === 0 ||
            (existingPermissionKeys.length === 1 && Object.prototype.hasOwnProperty.call(existingPermission, "external_directory")));

        if (removePermissionParent) {
          logicalUpdates.permission = undefined;
        } else {
          logicalUpdates.permission = {
            ...existingPermission,
            external_directory: nextExternalDirectory,
          };
        }
      }

      if (Object.keys(logicalUpdates).length || Object.prototype.hasOwnProperty.call(logicalUpdates, "permission")) {
        const result = await writeRuntimeOpencodeConfig(config, workspace.id, (current) => ({
          ...current,
          ...logicalUpdates,
        }));
        runtimeChanged = result.changed;
      }
    }
    if (jugglework) {
      await writeJuggleWorkWorkspaceConfig(config, workspace.id, (current) => ({
        ...current,
        ...jugglework,
      }));
    }

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "config.patch",
      target: juggleworkConfigPath(workspace.path),
      summary: "Patched workspace config",
      timestamp: Date.now(),
    });

    // A no-op provider patch (for example cloud sync reconciling an identical
    // block) must not force an engine reload; that caused a dispose/create loop.
    if (opencode && runtimeChanged) {
      emitReloadEvent(ctx.reloadEvents, workspace, "config", buildConfigTrigger(juggleworkConfigPath(workspace.path)));
    }

    return jsonResponse({ updatedAt: Date.now() });
  });

  registerOperationRoutes({
    routes,
    config,
    jsonResponse,
    readJsonBody,
    requireClientScope,
    resolveWorkspace,
    reloadOpencodeEngine: (routeConfig, workspace, options) =>
      reloadOpencodeEngine(routeConfig, workspace, engineMcpServerState, {
        ...options,
        assertIdle: (scope) => {
          const active = sessionMutations.listActive();
          if (!active.length) return;
          const directory = scope === "workspace" ? localInstanceDirectoryIdentity(routeConfig, workspace) : null;
          const blocked = !directory || active.some((run) => {
            if (run.workspaceId === workspace.id) return true;
            const owner = routeConfig.workspaces.find((entry) => entry.id === run.workspaceId);
            const activeDirectory = owner && localInstanceDirectoryIdentity(routeConfig, owner);
            return !activeDirectory || activeDirectory === directory;
          });
          if (blocked) {
            throw new ApiError(409, "engine_reload_blocked_active_runs", "Configuration reload is deferred until affected tasks finish");
          }
        },
      }),
  });

  registerLocalOfficeRoutes({ routes, files: localOfficeFiles, documents: officeDocuments, jsonResponse, readJsonBody, ensureWritable: () => ensureWritable(config),
    workspaceById: (id) => config.workspaces.find((workspace) => workspace.id === id),
    async ensureConversation(binding, name) {
      const count = config.workspaces.length;
      await ensureFileAssistantWorkspace(config, localOfficeFiles.root);
      const workspace = await ensureFileAssistantFileWorkspace(config, binding.workspaceRoot, name);
      if (config.workspaces.length !== count) onWorkspacesChanged();
      const client = createWorkspaceOpencodeClient(config, workspace);
      const previousSessionId = binding.sessionId;
      if (previousSessionId) {
        const previous = await client.session.get({ sessionID: previousSessionId });
        if (!previous.response) throw new ApiError(503, "file_assistant_session_unavailable", "文件会话暂不可用，请稍后重试");
        if (previous.response.status !== 404) {
          const restored = unwrapOpencodeResult(previous, "/session/get");
          if (restored?.id !== previousSessionId) throw new ApiError(503, "file_assistant_session_unavailable", "文件会话暂不可用，请稍后重试");
          return previousSessionId;
        }
      }
      const result = await client.session.create({ title: "文件对话" });
      if (!result.response) throw new ApiError(503, "file_assistant_session_unavailable", "文件会话暂不可用，请稍后重试");
      const created = unwrapOpencodeResult(result, "/session/create");
      if (!created.id) throw new ApiError(503, "file_assistant_session_unavailable", "文件会话未能创建，请稍后重试");
      return created.id;
    },
  });

  registerFileRoutes({
    routes,
    config,
    motionExportFfmpeg,
    jsonResponse,
    readJsonBody,
    ensureWritable,
    requireApproval,
    requireClientScope,
    resolveWorkspace,
    resolveInboxEnabled,
    resolveOutboxEnabled,
    resolveInboxMaxBytes,
    scopeRank,
    resolveExternalFile: async (workspaceId, path) => {
      if (!path.startsWith("external-files/")) return null;
      if (localOfficeFiles.isExternal(workspaceId, path)) return localOfficeFiles.resolve(workspaceId, path);
      // 普通同名目录正常解析；已登记原件键在其他工作区仍不能回退为磁盘写入。
      try { await localOfficeFiles.bindingFor(path); }
      catch (error) {
        if (error instanceof ApiError && error.code === "file_not_found") return null;
        throw error;
      }
      return localOfficeFiles.resolve(workspaceId, path);
    },
    beforeFileMutation: (workspaceId, paths, operation) => {
      if (paths.some((path) => localOfficeFiles.isExternal(workspaceId, path) &&
          !((operation === "raw-text-write" || operation === "content-text-write") && isSupportedWorkspaceTextFilePath(path) && !getOfficeDocumentKind(path) && !/\.(html|htm)$/i.test(path))))
        throw new ApiError(409, "office_native_edit_required", "请通过文件编辑和保存原文件");
      officeDocuments.assertFileMutationAllowed(workspaceId, paths);
    },
    onFileRenamed: (workspaceId, from, to) => {
      if (config.workspaces.find((workspace) => workspace.id === workspaceId)?.workspaceType !== "remote") {
        fileDeliveries.registry(workspaceId).rename(from, to);
      }
    },
  });

  registerFileDeliveryRoutes({
    routes, config, service: fileDeliveries, jsonResponse, readJsonBody, ensureWritable,
    requireClientScope, resolveWorkspace,
    renderWebClone,
    async isIdle(workspace, sessionId) {
      if (sessionMutations.getActive(workspace.id, sessionId)) return false;
      return await readSessionActivity(config, workspace, sessionId) === "idle";
    },
  });
  registerOfficeRoutes({ routes, config, documents: officeDocuments, jsonResponse, readJsonBody, ensureWritable, requireClientScope, resolveWorkspace });
  registerCloudDocsRoutes({ routes, config, service: cloudDocs, jsonResponse, readJsonBody, ensureWritable, requireClientScope, resolveWorkspace,
    resolveTurn: async (workspaceId, sessionId, messageId) =>
      (await fileDeliveries!.messageOrigin(workspaceId, sessionId, messageId))?.turnId ?? null,
  });
  registerNativeActionRoutes({ routes, config, service: nativeActions, exclusiveV2Prepare, jsonResponse, readJsonBody, resolveWorkspace,
    resolveTurn: async (workspaceId, sessionId, messageId) =>
      (await fileDeliveries!.messageOrigin(workspaceId, sessionId, messageId))?.turnId ?? null,
  });

  addRoute(routes, "GET", "/workspace/:id/plugins", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const includeGlobal = ctx.url.searchParams.get("includeGlobal") === "true";
    const result = await listPlugins(config, workspace.id, workspace.path, includeGlobal);
    return jsonResponse(result);
  });

  addRoute(routes, "GET", "/workspace/:id/plugin-policy", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const policy = await readPluginWorkspacePolicy(config, workspace.id);
    return jsonResponse(policy);
  });

  addRoute(routes, "PUT", "/workspace/:id/plugin-policy", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    await resolveWorkspace(config, ctx.params.id);
    throw new ApiError(409, "plugin_policy_unavailable", "Workspace plugin policy cannot be enforced with a shared OpenCode runtime config");
  });

  addRoute(routes, "POST", "/workspace/:id/plugins", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const spec = String(body.spec ?? "");
    const normalized = normalizePluginSpec(spec);
    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "plugins.add",
      summary: `Add plugin ${spec}`,
      paths: [juggleworkConfigPath(workspace.path)],
    });
    const changed = await addPlugin(config, workspace.id, spec);
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "plugins.add",
      target: juggleworkConfigPath(workspace.path),
      summary: `Added ${spec}`,
      timestamp: Date.now(),
    });
    if (changed) {
      emitReloadEvent(ctx.reloadEvents, workspace, "plugins", {
        type: "plugin",
        name: normalized,
        action: "added",
      });
    }
    const result = await listPlugins(config, workspace.id, workspace.path, false);
    return jsonResponse(result);
  });

  addRoute(routes, "DELETE", "/workspace/:id/plugins/:name", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const name = ctx.params.name ?? "";
    const normalized = normalizePluginSpec(name);
    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "plugins.remove",
      summary: `Remove plugin ${name}`,
      paths: [juggleworkConfigPath(workspace.path)],
    });
    const removed = await removePlugin(config, workspace.id, name);
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "plugins.remove",
      target: juggleworkConfigPath(workspace.path),
      summary: `Removed ${name}`,
      timestamp: Date.now(),
    });
    if (removed) {
      emitReloadEvent(ctx.reloadEvents, workspace, "plugins", {
        type: "plugin",
        name: normalized,
        action: "removed",
      });
    }
    const result = await listPlugins(config, workspace.id, workspace.path, false);
    return jsonResponse(result);
  });

  addRoute(routes, "GET", "/workspace/:id/skills", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const includeGlobal = ctx.url.searchParams.get("includeGlobal") === "true";
    const scope = ctx.url.searchParams.get("scope") === "global" ? "global" : undefined;
    const ownership = await skillOwnerPluginIdsByPath({ config, workspace, registry: hostMarketplacePlugins });
    const items = await listSkills(workspace.path, includeGlobal, {
      scope,
      ownerPluginIdForPath: (path) => ownership.get(path),
    });
    const disabled = (await readSkillWorkspacePolicy(config, workspace.id)).disabledSkillNames;
    return jsonResponse({ items: items.map((item) => ({ ...item, enabled: !disabled.includes(item.name) })) });
  });

  addRoute(routes, "GET", "/workspace/:id/skills/detail", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const ownership = await skillOwnerPluginIdsByPath({ config, workspace, registry: hostMarketplacePlugins });
    const result = await readSkillDetail(workspace.path, {
      scope: ctx.url.searchParams.get("scope") ?? "",
      path: ctx.url.searchParams.get("path") ?? "",
    }, { ownerPluginIdForPath: (path) => ownership.get(path) });
    return jsonResponse(result);
  });

  addRoute(routes, "GET", "/workspace/:id/skill-policy", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const policy = await readSkillWorkspacePolicy(config, workspace.id);
    return jsonResponse({ ...policy, enforcementReady: Boolean(trustedOpencodeProcessIdentity(config, workspace)) });
  });

  addRoute(routes, "PUT", "/workspace/:id/skill-policy", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    if (!trustedOpencodeProcessIdentity(config, workspace)) {
      throw new ApiError(409, "skill_policy_unavailable", "Skill policy requires a managed OpenCode runtime");
    }
    const body = await readJsonBody(ctx.request);
    if (!Array.isArray(body.disabledSkillNames) || body.disabledSkillNames.some((name) => typeof name !== "string" || !name.trim())) {
      throw new ApiError(400, "invalid_payload", "disabledSkillNames must be an array of nonempty strings");
    }
    const policy = await writeSkillWorkspacePolicy(config, workspace.id, body.disabledSkillNames);
    await recordAudit(workspace.path, {
      id: shortId(), workspaceId: workspace.id, actor: ctx.actor ?? { type: "remote" },
      action: "skills.workspace-policy.update", target: workspace.id,
      summary: "Updated workspace skill policy", timestamp: Date.now(),
    });
    return jsonResponse(policy);
  });

  addRoute(routes, "GET", "/workspace/:id/skills/:name", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const includeGlobal = ctx.url.searchParams.get("includeGlobal") === "true";
    const name = String(ctx.params.name ?? "").trim();
    if (!name) {
      throw new ApiError(400, "invalid_skill_name", "Skill name is required");
    }
    const ownership = await skillOwnerPluginIdsByPath({ config, workspace, registry: hostMarketplacePlugins });
    const items = await listSkills(workspace.path, includeGlobal, {
      ownerPluginIdForPath: (path) => ownership.get(path),
    });
    const item = items.find((skill) => skill.name === name);
    if (!item) {
      throw new ApiError(404, "skill_not_found", `Skill not found: ${name}`);
    }
    const content = await readFile(item.path, "utf8");
    return jsonResponse({ item, content });
  });

  addRoute(routes, "POST", "/workspace/:id/skills", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const name = String(body.name ?? "");
    const content = String(body.content ?? "");
    const description = body.description ? String(body.description) : undefined;
    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "skills.upsert",
      summary: `Upsert skill ${name}`,
      paths: [join(workspace.path, ".opencode", "skills", name, "SKILL.md")],
    });
    const result = await upsertSkill(workspace.path, { name, content, description });
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "skills.upsert",
      target: result.path,
      summary: `Upserted skill ${name}`,
      timestamp: Date.now(),
    });
    emitReloadEvent(ctx.reloadEvents, workspace, "skills", {
      type: "skill",
      name,
      action: result.action,
      path: result.path,
    });
    return jsonResponse({ name, path: result.path, description: description ?? "", scope: "project" });
  });

  addRoute(routes, "DELETE", "/workspace/:id/skills/:name", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const name = String(ctx.params.name ?? "").trim();
    if (!name) {
      throw new ApiError(400, "invalid_skill_name", "Skill name is required");
    }
    const skillScope = normalizeOpencodeScope(ctx.url.searchParams.get("scope"));
    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "skills.delete",
      summary: `Delete ${skillScope} skill ${name}`,
      paths: skillScope === "global"
        ? globalSkillDirs().map((dir) => join(dir, name))
        : [join(workspace.path, ".opencode", "skills", name)],
    });
    const result = await deleteSkill(workspace.path, name, skillScope);
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "skills.delete",
      target: result.path,
      summary: `Deleted skill ${name}`,
      timestamp: Date.now(),
    });
    emitReloadEvent(ctx.reloadEvents, workspace, "skills", {
      type: "skill",
      name,
      action: "removed",
      path: result.path,
    });
    return jsonResponse({ ok: true, name, path: result.path });
  });

  addRoute(routes, "GET", "/workspace/:id/mcp", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const items = await listMcp(config, workspace.id, workspace.path);
    return jsonResponse({
      items,
      engineSync: engineMcpSyncStateInState(config, engineMcpServerState, workspace),
    });
  });

  addRoute(routes, "GET", "/workspace/:id/mcp-tool-policy", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const items = await listMcp(config, workspace.id, workspace.path);
    const migration = await migrateLegacyDisabledRuntimeMcps(config, workspace.id, items);
    if (migration.migratedServerNames.length) {
      await syncRuntimeMcpToOpencodeEngine(
        config,
        workspace,
        migration.migratedServerNames,
        undefined,
        engineMcpServerState,
      );
    }
    return jsonResponse({
      ...(await readMcpWorkspaceToolPolicy(config, workspace.id)),
      toolPrefixes: await compileWorkspaceMcpToolPrefixes(config, workspace.id),
    });
  });

  addRoute(routes, "PUT", "/workspace/:id/mcp-tool-policy", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    if (!Array.isArray(body.disabledServerNames)) {
      throw new ApiError(400, "invalid_payload", "disabledServerNames must be an array");
    }
    const policy = await writeMcpWorkspaceToolPolicy(config, workspace.id, body.disabledServerNames);
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "mcp.workspace-policy.update",
      target: workspace.id,
      summary: "Updated workspace MCP tool policy",
      timestamp: Date.now(),
    });
    return jsonResponse(policy);
  });

  addRoute(routes, "POST", "/internal/mcp-tool-policy/check", "client", async (ctx) => {
    const body = await readJsonBody(ctx.request);
    const directory = typeof body.directory === "string" ? body.directory.trim() : "";
    const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    const toolId = typeof body.toolId === "string" ? body.toolId.trim() : "";
    if (!directory && !workspaceId && !sessionId) throw new ApiError(400, "invalid_payload", "directory, workspaceId, or sessionId is required");
    // OpenCode 的共享引擎可能让同一个 session 从多个工作区 client 都可见。工具回调只有
    // sessionID 时，正在运行的自动化记录才是其工作区的权威归属，不能用“第一个能 get 到
    // session 的工作区”，否则会丢掉本轮 connectorIds 策略。
    const activeAutomationIdentityRun = !directory && sessionId
      ? automationRepository.listRuns({ sessionId, states: ["running"], limit: 2 }).items[0]
      : undefined;
    // TIPS: 执行目录是当前调用的权威身份。显式 ID 可能来自已切换工作区的旧上下文，
    // 因此只有目录缺失时才能使用；目录无法映射且同时携带 ID 时必须直接拒绝。
    let workspace = directory
      ? findWorkspaceByDirectory(config, directory)
      : workspaceId
        ? config.workspaces.find((entry) => entry.id === workspaceId && entry.workspaceType !== "remote") ?? null
        : activeAutomationIdentityRun
          ? config.workspaces.find((entry) => entry.id === activeAutomationIdentityRun.workspaceId && entry.workspaceType !== "remote") ?? null
          : null;
    if (directory && workspaceId && !workspace) {
      throw new ApiError(404, "workspace_not_found", "Workspace not found for directory");
    }
    if (!workspace && sessionId) {
      for (const candidate of config.workspaces.filter((entry) => entry.workspaceType !== "remote")) {
        const session = await createWorkspaceOpencodeClient(config, candidate).session.get({ sessionID: sessionId }).catch(() => null);
        if (session?.data) {
          workspace = candidate;
          break;
        }
      }
    }
    if (!workspace) throw new ApiError(404, "workspace_not_found", "Workspace not found for directory");
    if (body.operation === "skill") {
      const skillPolicy = await readSkillWorkspacePolicy(config, workspace.id);
      return jsonResponse(checkSkillWorkspacePolicy(body.args, skillPolicy.disabledSkillNames));
    }
    const policy = await readMcpWorkspaceToolPolicy(config, workspace.id);
    const serverNames = await listWorkspaceMcpServerNames(config, workspace.id);
    if (body.operation === "inventory") {
      return jsonResponse({ allowed: true, workspaceId: workspace.id, serverNames, revision: policy.revision });
    }
    if (!toolId) throw new ApiError(400, "invalid_payload", "toolId is required");
    // 自动化连接器选择是一次运行的硬边界，不能依赖 OpenCode 的 tool.ids() 来编译：
    // 该接口在当前引擎只枚举内置工具，并不包含已连接 MCP。执行前按 session 找到正在
    // 运行的自动化，再用完整 MCP serverName 清单计算关闭项，保证“未选择”真的不可调用。
    const activeAutomationRun = activeAutomationIdentityRun?.workspaceId === workspace.id
      ? activeAutomationIdentityRun
      : sessionId
        ? automationRepository.listRuns({
        workspaceId: workspace.id,
        sessionId,
        states: ["running"],
        limit: 2,
      }).items[0]
        : undefined;
    const automationDisabledServerNames = activeAutomationRun
      ? automationDisabledMcpServerNames(
        serverNames,
        activeAutomationRun.connectorIds,
        activeAutomationRun.connectorIds.includes("github-app")
          ? [writeBackMcpName(activeAutomationRun.automationId)]
          : [],
      )
      : [];
    const disabledServerNames = [...new Set([
      ...policy.disabledServerNames,
      ...automationDisabledServerNames,
    ])];
    const decision = checkMcpWorkspaceToolPolicy({
      toolId,
      args: body.args,
      serverNames,
      disabledServerNames,
    });
    if (toolId.startsWith("jugglework-office_")) return jsonResponse({ allowed: false, code: "office_tool_host_owned", serverName: "jugglework-office" });
    if (decision.allowed === false) {
      return jsonResponse(
        decision.serverName && automationDisabledServerNames.includes(decision.serverName)
          ? { ...decision, code: "mcp_disabled_in_automation" }
          : decision,
      );
    }
    if (activeAutomationRun?.startedAt && sessionId) {
      const messages = await createWorkspaceOpencodeClient(config, workspace).session.messages({
        sessionID: sessionId,
        limit: 50,
      }).catch(() => null);
      if (messages?.data && hasNonRetryableToolFailureSince(
        messages.data,
        toolId,
        activeAutomationRun.startedAt,
      )) {
        return jsonResponse({
          allowed: false,
          code: "mcp_non_retryable_tool_retry_blocked",
          serverName: decision.serverName,
        });
      }
    }
    return jsonResponse(decision);
  });

  // Portable export of installed skills and MCP servers (including
  // JuggleWork-managed runtime MCPs that only live in the runtime DB), so
  // agents can package them into marketplace plugins. Read-only; MCP
  // secrets (headers/environment) are always redacted.
  addRoute(routes, "POST", "/workspace/:id/extensions/export", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const skills = Array.isArray(body.skills)
      ? body.skills.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [];
    const mcps = Array.isArray(body.mcps)
      ? body.mcps.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [];
    if (skills.length === 0 && mcps.length === 0) {
      throw new ApiError(400, "invalid_payload", "At least one skill or mcp name is required");
    }
    const result = await exportExtensions({
      serverConfig: config,
      workspaceId: workspace.id,
      workspaceRoot: workspace.path,
      skills,
      mcps,
    });
    return jsonResponse(result);
  });

  addRoute(routes, "POST", "/workspace/:id/mcp", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const name = String(body.name ?? "");
    const configPayload = body.config as Record<string, unknown> | undefined;
    const preserveEnabled = body.preserveEnabled === true;
    const mergeExisting = body.mergeExisting === true;
    if (body.expectedCommand !== undefined
      && (!Array.isArray(body.expectedCommand) || !body.expectedCommand.every((part) => typeof part === "string"))) {
      throw new ApiError(400, "invalid_payload", "expectedCommand must be an array of strings");
    }
    const expectedCommand = body.expectedCommand as string[] | undefined;
    if (body.expectedEnabled !== undefined && typeof body.expectedEnabled !== "boolean") {
      throw new ApiError(400, "invalid_payload", "expectedEnabled must be a boolean");
    }
    const expectedEnabled = body.expectedEnabled as boolean | undefined;
    if (body.expectedType !== undefined && typeof body.expectedType !== "string") {
      throw new ApiError(400, "invalid_payload", "expectedType must be a string");
    }
    const expectedType = body.expectedType as string | undefined;
    if (!configPayload) {
      throw new ApiError(400, "invalid_payload", "MCP config is required");
    }
    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "mcp.add",
      summary: `Add MCP ${name}`,
      paths: [juggleworkConfigPath(workspace.path)],
    });
    let result;
    try {
      result = await addMcp(config, workspace.id, name, configPayload, {
        preserveEnabled,
        mergeExisting,
        expectedCommand,
        expectedEnabled,
        expectedType,
      });
    } catch (error) {
      if (error instanceof McpConfigChangedError) {
        throw new ApiError(409, "mcp_config_changed", error.message);
      }
      throw error;
    }
    // Hot-add into the running engine so connect/auth works immediately,
    // without waiting for an engine instance rebuild.
    await syncRuntimeMcpToOpencodeEngine(
      config,
      workspace,
      [name],
      undefined,
      engineMcpServerState,
    ).catch(() => undefined);
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "mcp.add",
      target: juggleworkConfigPath(workspace.path),
      summary: `Added MCP ${name}`,
      timestamp: Date.now(),
    });
    emitReloadEvent(ctx.reloadEvents, workspace, "mcp", {
      type: "mcp",
      name,
      action: result.action,
    });
    const items = await listMcp(config, workspace.id, workspace.path);
    return jsonResponse({ items });
  });

  addRoute(routes, "DELETE", "/workspace/:id/mcp/:name", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const name = ctx.params.name ?? "";
    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "mcp.remove",
      summary: `Remove MCP ${name}`,
      paths: [juggleworkConfigPath(workspace.path)],
    });
    const removed = await removeMcp(config, workspace.id, name);
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "mcp.remove",
      target: juggleworkConfigPath(workspace.path),
      summary: `Removed MCP ${name}`,
      timestamp: Date.now(),
    });
    if (removed) {
      deleteEngineMcpRegistration(config, engineMcpServerState, workspace, name);
      await disconnectMcpFromOpencodeEngine(config, workspace, name).catch(() => undefined);
      emitReloadEvent(ctx.reloadEvents, workspace, "mcp", {
        type: "mcp",
        name,
        action: "removed",
      });
    }
    const items = await listMcp(config, workspace.id, workspace.path);
    return jsonResponse({ items });
  });

  // Toggle `enabled` on a workspace MCP. Strict body validation — `Boolean(body.enabled)`
  // would silently disable on `{}` or coerce `"false"` to true.
  addRoute(routes, "POST", "/workspace/:id/mcp/:name/enabled", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const name = ctx.params.name ?? "";
    const body = await readJsonBody(ctx.request);
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.enabled !== "boolean") {
      throw new ApiError(400, "invalid_payload", "enabled must be a boolean");
    }
    const enabled = body.enabled;
    const action = enabled ? "mcp.enable" : "mcp.disable";
    const summary = `${enabled ? "Enable" : "Disable"} MCP ${name}`;
    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action,
      summary,
      paths: [juggleworkConfigPath(workspace.path)],
    });
    const updated = await setMcpEnabled(config, workspace.id, name, enabled);
    if (!updated) {
      throw new ApiError(404, "mcp_not_found", `MCP ${name} not found in workspace config`);
    }
    await syncRuntimeMcpToOpencodeEngine(
      config,
      workspace,
      [name],
      undefined,
      engineMcpServerState,
    ).catch(() => undefined);
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action,
      target: juggleworkConfigPath(workspace.path),
      summary: `${enabled ? "Enabled" : "Disabled"} MCP ${name}`,
      timestamp: Date.now(),
    });
    // ReloadTrigger.action only allows added/removed/updated, so toggle => "updated".
    emitReloadEvent(ctx.reloadEvents, workspace, "mcp", {
      type: "mcp",
      name,
      action: "updated",
    });
    const items = await listMcp(config, workspace.id, workspace.path);
    return jsonResponse({ items });
  });

  addRoute(routes, "DELETE", "/workspace/:id/mcp/:name/auth", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const name = String(ctx.params.name ?? "").trim();
    validateMcpName(name);

    const authStorePath = join(homedir(), ".config", "opencode", "mcp-auth.json");
    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "mcp.auth.remove",
      summary: `Logout MCP ${name}`,
      paths: [authStorePath],
    });

    // Best-effort disconnect so any active connection is torn down.
    try {
      const opencode = createWorkspaceOpencodeClient(config, workspace);
      unwrapOpencodeResult(await opencode.mcp.disconnect({ name }), `/mcp/${encodeURIComponent(name)}/disconnect`);
    } catch {
      // ignore
    }

    try {
      const opencode = createWorkspaceOpencodeClient(config, workspace);
      unwrapOpencodeResult(await opencode.mcp.auth.remove({ name }), `/mcp/${encodeURIComponent(name)}/auth`);
    } catch (error) {
      // Treat missing credentials as a successful logout (idempotent).
      if (
        error instanceof ApiError &&
        error.code === "opencode_request_failed" &&
        error.details &&
        typeof error.details === "object" &&
        "status" in (error.details as Record<string, unknown>) &&
        (error.details as { status?: unknown }).status === 404
      ) {
        // ok
      } else {
        throw error;
      }
    }

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "mcp.auth.remove",
      target: authStorePath,
      summary: `Logged out MCP ${name}`,
      timestamp: Date.now(),
    });

    return jsonResponse({ ok: true });
  });

  addRoute(routes, "GET", "/workspace/:id/commands", "client", async (ctx) => {
    const scope = ctx.url.searchParams.get("scope") === "global" ? "global" : "workspace";
    if (scope === "global") {
      await requireHost(ctx.request, config, tokens);
    }
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const items = await listCommands(workspace.path, scope);
    return jsonResponse({ items });
  });

  addRoute(routes, "POST", "/workspace/:id/commands", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const name = String(body.name ?? "");
    const template = String(body.template ?? "");
    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "commands.upsert",
      summary: `Upsert command ${name}`,
      paths: [join(workspace.path, ".opencode", "commands", `${sanitizeCommandName(name)}.md`)],
    });
    const path = await upsertCommand(workspace.path, {
      name,
      description: body.description ? String(body.description) : undefined,
      template,
      agent: body.agent ? String(body.agent) : undefined,
      model: body.model ? String(body.model) : undefined,
      subtask: typeof body.subtask === "boolean" ? body.subtask : undefined,
    });
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "commands.upsert",
      target: path,
      summary: `Upserted command ${name}`,
      timestamp: Date.now(),
    });

    emitReloadEvent(ctx.reloadEvents, workspace, "commands", {
      type: "command",
      name: sanitizeCommandName(name),
      action: "updated",
      path,
    });
    const items = await listCommands(workspace.path, "workspace");
    return jsonResponse({ items });
  });

  addRoute(routes, "DELETE", "/workspace/:id/commands/:name", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const name = ctx.params.name ?? "";
    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "commands.delete",
      summary: `Delete command ${name}`,
      paths: [join(workspace.path, ".opencode", "commands", `${sanitizeCommandName(name)}.md`)],
    });
    await deleteCommand(workspace.path, name);
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "commands.delete",
      target: join(workspace.path, ".opencode", "commands"),
      summary: `Deleted command ${name}`,
      timestamp: Date.now(),
    });

    emitReloadEvent(ctx.reloadEvents, workspace, "commands", {
      type: "command",
      name: sanitizeCommandName(name),
      action: "removed",
      path: join(workspace.path, ".opencode", "commands", `${sanitizeCommandName(name)}.md`),
    });
    return jsonResponse({ ok: true });
  });

  addRoute(routes, "GET", "/workspace/:id/export", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const sensitiveMode = parseWorkspaceExportSensitiveMode(ctx.url.searchParams.get("sensitive"));
    const exportPayload = await exportWorkspace(config, workspace, { sensitiveMode });
    return jsonResponse(exportPayload);
  });

  addRoute(routes, "POST", "/workspace/:id/import/preview", "client", async (ctx) => {
    requireClientScope(ctx, "viewer");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const preview = await buildWorkspaceImportPreview(workspace.path, body);
    return jsonResponse(publicWorkspaceImportPreview(preview));
  });

  addRoute(routes, "POST", "/workspace/:id/import", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const expectedFingerprint = parseWorkspaceImportPreviewFingerprint(body);
    const preview = await buildWorkspaceImportPreview(workspace.path, body);
    if (expectedFingerprint && expectedFingerprint !== preview.fingerprint) {
      return jsonResponse(
        {
          ok: false,
          code: "workspace_import_preview_stale",
          message: "Workspace changed after this import was previewed. Review the latest preview before importing.",
          preview: publicWorkspaceImportPreview(preview),
        },
        409,
      );
    }
    const approvalPaths = workspaceImportPreviewApprovalPaths(preview);
    if (approvalPaths.length === 0) {
      return jsonResponse({ ok: true, preview: publicWorkspaceImportPreview(preview) });
    }
    if (!expectedFingerprint) {
      return jsonResponse(
        {
          ok: false,
          code: "workspace_import_preview_required",
          message: "Review this import preview before applying workspace changes.",
          preview: publicWorkspaceImportPreview(preview),
        },
        409,
      );
    }
    await requireApproval(ctx, {
      workspaceId: workspace.id,
      action: "config.import",
      summary: summarizeWorkspaceImportPreview(preview),
      paths: approvalPaths,
    });
    const latestPreview = await buildWorkspaceImportPreview(workspace.path, body);
    if (latestPreview.fingerprint !== expectedFingerprint) {
      return jsonResponse(
        {
          ok: false,
          code: "workspace_import_preview_stale",
          message: "Workspace changed after this import was previewed. Review the latest preview before importing.",
          preview: publicWorkspaceImportPreview(latestPreview),
        },
        409,
      );
    }
    const configFingerprintBefore = await computeReloadFingerprint(workspace.path, "config");
    await importWorkspace(config, workspace, body, latestPreview);
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "config.import",
      target: "workspace",
      summary: summarizeWorkspaceImportApplied(latestPreview),
      timestamp: Date.now(),
    });
    if (configFingerprintBefore !== await computeReloadFingerprint(workspace.path, "config")) {
      emitReloadEvent(ctx.reloadEvents, workspace, "config", buildConfigTrigger(opencodeConfigPath(workspace.path)));
    }
    return jsonResponse({ ok: true, preview: publicWorkspaceImportPreview(latestPreview) });
  });

  addRoute(routes, "POST", "/workspace/:id/blueprint/sessions/materialize", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const result = await materializeBlueprintSessions(config, workspace);
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "blueprint.sessions.materialize",
      target: "workspace",
      summary: result.created.length
        ? `Materialized ${result.created.length} template starter session${result.created.length === 1 ? "" : "s"}`
        : "Checked template starter sessions",
      timestamp: Date.now(),
    });
    return jsonResponse(result);
  });

  return { routes, reconcileWorkspaceActiveRuns, startGoalRunInternally, abortGoalRunInternally };
}

async function resolveWorkspaceForInspection(config: ServerConfig, id: string): Promise<WorkspaceInfo> {
  const workspaceId = id.trim();
  const aliasWorkspaceId = workspaceId.startsWith("rem_") ? workspaceId.slice("rem_".length) : "";
  const workspace =
    config.workspaces.find((entry) => entry.id === workspaceId) ??
    (aliasWorkspaceId ? config.workspaces.find((entry) => entry.id === aliasWorkspaceId) : undefined);
  if (!workspace) {
    throw new ApiError(404, "workspace_not_found", "Workspace not found");
  }
  if (workspace.workspaceType === "remote") {
    return { ...workspace };
  }
  const resolvedWorkspace = resolve(workspace.path);
  const authorized = await isAuthorizedRoot(resolvedWorkspace, config.authorizedRoots);
  if (!authorized) {
    throw new ApiError(403, "workspace_unauthorized", "Workspace is not authorized");
  }
  return { ...workspace, path: resolvedWorkspace };
}

async function resolveWorkspaceWithoutBootstrap(config: ServerConfig, id: string): Promise<WorkspaceInfo> {
  const workspaceId = id.trim();
  const aliasWorkspaceId = workspaceId.startsWith("rem_") ? workspaceId.slice("rem_".length) : "";
  const configuredWorkspace =
    config.workspaces.find((entry) => entry.id === workspaceId) ??
    (aliasWorkspaceId ? config.workspaces.find((entry) => entry.id === aliasWorkspaceId) : undefined);
  if (!configuredWorkspace) {
    throw new ApiError(404, "workspace_not_found", "Workspace not found");
  }
  const resolvedWorkspace = resolve(configuredWorkspace.path);
  const authorized = await isAuthorizedRoot(resolvedWorkspace, config.authorizedRoots);
  if (!authorized) {
    throw new ApiError(403, "workspace_unauthorized", "Workspace is not authorized");
  }
  const workspace = { ...configuredWorkspace, path: resolvedWorkspace };
  return workspace;
}

async function resolveWorkspace(config: ServerConfig, id: string): Promise<WorkspaceInfo> {
  const workspace = await resolveWorkspaceWithoutBootstrap(config, id);
  const resolvedWorkspace = workspace.path;
  if (!config.readOnly) {
    const ensured = await ensureWorkspaceFiles(resolvedWorkspace, workspace.preset ?? "starter");
    const bootstrapReloadReasons = new Set<ReloadReason>(ensured.reloadReasons);
    if (await repairCommands(resolvedWorkspace)) {
      bootstrapReloadReasons.add("commands");
    }
    if (bootstrapReloadReasons.size > 0) {
      await internalReloadDispatchers.get(config)?.(workspace.id, Array.from(bootstrapReloadReasons));
    }
  }
  return workspace;
}

async function isAuthorizedRoot(workspacePath: string, roots: string[]): Promise<boolean> {
  const resolvedWorkspace = resolve(workspacePath);
  for (const root of roots) {
    const resolvedRoot = resolve(root);
    if (resolvedWorkspace === resolvedRoot) return true;
    if (resolvedWorkspace.startsWith(resolvedRoot + sep)) return true;
  }
  return false;
}

async function startVerifiedWorkspaceHttp(config: ServerConfig, options: VerifiedWorkspaceOptions): Promise<JuggleWorkServerHandle> {
  const tokens = new TokenService(config);
  const { openVerifiedOpencodeV2Workspace } = await import("./opencode-v2-verified-workspace.js");
  const workspace = await openVerifiedOpencodeV2Workspace(options, config);
  const base = `/workspace/${workspace.workspaceId}/sessions`;
  const capability = `/workspace/${workspace.workspaceId}/session-read-capabilities`;
  const isolatedRead = workspace.isolated;
  const mainWindowRead = workspace.mainWindowRead;
  const runs = workspace.runs;
  let boundPort: number;
  function readQuery(params: URLSearchParams, allowed: string[]) {
    const seen = new Set<string>();
    for (const key of params.keys()) {
      if (!allowed.includes(key) || seen.has(key)) throw new ApiError(400, "invalid_query", "Unexpected query");
      seen.add(key);
    }
  }
  function readInteger(params: URLSearchParams, key: string, min: number, max = Number.MAX_SAFE_INTEGER) {
    const raw = params.get(key);
    if (raw === null) return undefined;
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max)
      throw new ApiError(400, "invalid_query", `${key} must be an integer between ${min} and ${max}`);
    return value;
  }
  function isolatedStatus() {
    const active = config.workspaces[0];
    if ((!workspace.prompt && !runs && !config.readOnly) || config.host !== "127.0.0.1" || config.workspaces.length !== 1 || active?.id !== workspace.workspaceId ||
        active.workspaceType !== "local" || active.path !== workspace.directory || active.fileAssistantManaged || active.baseUrl ||
        config.authorizedRoots.length !== 1 || config.authorizedRoots[0] !== workspace.directory) throw new ApiError(404, "not_found", "Not found");
    // Explicit projection: the general workspace serializer includes engine connection settings.
    return { readOnly: config.readOnly, workspaceCount: config.workspaces.length, authorizedRoots: config.authorizedRoots,
      workspace: { id: active.id, path: active.path, workspaceType: active.workspaceType },
      server: { host: config.host, port: boundPort, configPath: config.configPath ?? null } };
  }
  try {
    const server = await serve({ hostname: "127.0.0.1", port: config.port, async fetch(request) {
      let response: Response;
      try {
        const url = new URL(request.url);
        const create = request.method === "POST" && url.pathname === base;
        const id = url.pathname.startsWith(base + "/") ? url.pathname.slice(base.length + 1) : "";
        const list = mainWindowRead && request.method === "GET" && url.pathname === base;
        const messages = mainWindowRead && request.method === "GET" && /^(ses_[a-zA-Z0-9_-]{1,252})\/messages$/.exec(id);
        const snapshot = /^(ses_[a-zA-Z0-9_-]{1,252})\/snapshot$/.exec(id);
        const prompt = workspace.prompt && request.method === "POST" && /^(ses_[a-zA-Z0-9_-]{1,252})\/prompt$/.exec(id);
        const runStart = runs && request.method === "POST" && /^(ses_[a-zA-Z0-9_-]{1,252})\/runs\/start$/.exec(id);
        const runStop = runs && request.method === "POST" && /^(ses_[a-zA-Z0-9_-]{1,252})\/runs\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\/stop$/.exec(id);
        const runRead = runs && request.method === "GET" && /^(ses_[a-zA-Z0-9_-]{1,252})\/runs\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/.exec(id);
        const desktop = isolatedRead && request.method === "GET" && (snapshot || ["/status", "/whoami", capability].includes(url.pathname));
        if (!list && !messages && !desktop && !create && !prompt && !runStart && !runStop && !runRead && !(request.method === "GET" && /^ses_[a-zA-Z0-9_-]{1,252}$/.test(id)))
          throw new ApiError(404, "not_found", "Not found");
        // Reload the token store on main-window reads so revocation also
        // applies to saved cursors and to the same transcript via snapshot.
        const actor = await requireClient(request, config, mainWindowRead && request.method === "GET" ? new TokenService(config) : tokens);
        requireClientScope({ actor }, create || prompt || runStart || runStop ? "collaborator" : "viewer");
        if (!list && !messages && url.search !== (snapshot ? "?limit=100" : "")) throw new ApiError(400, "invalid_query", "Unexpected query");
        if (list && mainWindowRead) {
          const query = url.searchParams;
          readQuery(query, ["roots", "start", "search", "limit"]);
          // Accept the product filter without expanding the verified root-only scope.
          parseOptionalBoolean(query.get("roots"), "roots");
          response = jsonResponse({ items: await mainWindowRead.list({ start: readInteger(query, "start", 0),
            search: query.get("search")?.trim(), limit: readInteger(query, "limit", 1) }, request.signal) });
        } else if (messages && mainWindowRead) {
          const query = url.searchParams;
          readQuery(query, ["limit", "before"]);
          response = jsonResponse(await mainWindowRead.messages(messages[1]!, readInteger(query, "limit", 1, 1_000) ?? 100,
            query.get("before"), request.signal));
        } else if (desktop) {
          await isolatedRead.authorize();
          const status = isolatedStatus();
          if (url.pathname === "/whoami") response = jsonResponse({ ok: true, actor });
          else if (url.pathname === "/status") response = jsonResponse(status);
          else if (!snapshot) response = jsonResponse({ mode: "product-snapshot" });
          else {
            const item = await isolatedRead.snapshot(snapshot[1]!, request.signal);
            isolatedStatus();
            response = jsonResponse({ item });
          }
        } else if (runStop && runs) {
          ensureWritable(config);
          const body = await readJsonBody(request);
          if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length)
            throw new ApiError(400, "invalid_payload", "Expected an empty stop command");
          response = jsonResponse(await runs.stop(runStop[1]!, runStop[2]!, request.signal), 202);
        } else if (runStart && runs) {
          ensureWritable(config);
          const sessionId = runStart[1]!;
          let receipt: Awaited<ReturnType<typeof runs.start>>;
          try { receipt = await runs.start(sessionId, await readJsonBody(request), request.signal); }
          catch (error) {
            if (error instanceof ApiError) throw error;
            if (request.signal.aborted) throw new ApiError(499, "request_cancelled", "Candidate start was cancelled");
            throw new ApiError(409, "outcome_unconfirmed", "Admission unconfirmed; retain the original request ID");
          }
          const { state, runId, generation, requestId, startedAt, updatedAt, revision } = receipt;
          if (state === "completed" || state === "failed" || state === "aborted")
            throw new ApiError(409, "run_already_terminal", "Request already has a terminal run; read it by run ID", { runId, generation, state });
          // The receipt identifies a real reservation but does not establish the
          // engine is actively executing this specific run.
          response = jsonResponse({ disposition: "started", run: {
            workspaceId: workspace.workspaceId, sessionId, runId, generation, revision, origin: "local-renderer",
            startCommandCorrelationId: requestId, abortCommandCorrelationId: null, status: "starting",
            observedActive: false, startedAt, updatedAt, activeObservedAt: null, abortRequestedAt: null,
          } }, 202);
        } else if (runRead && runs) {
          const sessionId = runRead[1]!;
          try {
            const item = await runs.observe(sessionId, runRead[2]!, request.signal);
            response = jsonResponse({ item: { workspaceId: workspace.workspaceId, sessionId, ...item } });
          } catch (error) {
            if (error instanceof ApiError) throw error;
            if (request.signal.aborted) throw new ApiError(499, "request_cancelled", "Candidate observation was cancelled");
            throw new ApiError(502, "candidate_run_read_unavailable", "Candidate run evidence unavailable");
          }
        } else if (prompt && workspace.prompt) {
          ensureWritable(config);
          if (actor.scope !== "collaborator") throw new ApiError(403, "forbidden", "Collaborator required");
          const body = await readJsonBody(request);
          if (!isRecord(body) || Object.keys(body).length !== 2 || typeof body.requestId !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(body.requestId)
            || typeof body.text !== "string" || !body.text.trim() || body.text.length > 4096) throw new ApiError(400, "invalid_payload", "Expected requestId and text");
          try { await workspace.prompt(prompt[1]!, body.requestId, body.text, request.signal); }
          catch { throw new ApiError(409, "prompt_unconfirmed", "Prompt not confirmed"); }
          response = jsonResponse({ accepted: true }, 202);
        } else if (create) {
          if (isolatedRead && !workspace.prompt && !runs) throw new ApiError(403, "read_only", "Server is read-only");
          ensureWritable(config);
          const body = await readJsonBody(request);
          if (!isRecord(body) || Object.keys(body).length !== 1 || typeof body.title !== "string")
            throw new ApiError(400, "invalid_payload", "Expected a session title");
          const title = parseSessionCreateTitle(body.title);
          const root = await workspace.createRoot(workspace.workspaceId, title, request.signal);
          response = jsonResponse({ item: { id: root.id, title: root.title }, started: false }, 201);
        } else {
          response = jsonResponse({ item: await workspace.readRoot(workspace.workspaceId, id, request.signal) });
        }
      } catch (error) {
        const failure = error instanceof ApiError ? error : request.method === "GET" && request.signal.aborted
          ? new ApiError(499, "request_cancelled", "Session read was cancelled") : request.method === "GET"
          ? new ApiError(404, "session_not_found", "Session not found")
          : new ApiError(409, "create_unconfirmed", "Session creation not confirmed");
        response = jsonResponse(formatError(failure), failure.status);
      }
      response.headers.set("Cache-Control", "no-store");
      return withCors(response, request, config);
    } });
    boundPort = server.port;
    return { port: server.port, async stop() { try { await server.stop(); } finally { await workspace.close(); } },
      // These hooks belong to the ordinary coordinator; verified candidate
      // runs are observed by exact identity on the listener instead.
      hasActiveSessionRuns: () => false, listActiveSessionRuns: () => [], reconcileActiveSessionRuns: async () => [] };
  } catch (error) { await workspace.close(); throw error; }
}

function ensureWritable(config: ServerConfig): void {
  if (config.readOnly) {
    throw new ApiError(403, "read_only", "Server is read-only");
  }
}

function scopeRank(scope: TokenScope): number {
  if (scope === "viewer") return 1;
  if (scope === "collaborator") return 2;
  return 3;
}

function requireClientScope(ctx: Pick<RequestContext, "actor">, required: TokenScope): void {
  const scope = ctx.actor?.scope;
  if (!scope) {
    throw new ApiError(401, "unauthorized", "Missing token scope");
  }
  if (scopeRank(scope) < scopeRank(required)) {
    throw new ApiError(403, "forbidden", "Insufficient token scope", { required, scope });
  }
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const json = await request.json();
    return json as Record<string, unknown>;
  } catch {
    throw new ApiError(400, "invalid_json", "Invalid JSON body");
  }
}

async function readAgentDiagnosticsJsonBody(request: Request): Promise<unknown> {
  const tooLarge = () => new ApiError(
    413,
    "agent_diagnostics_request_too_large",
    "Agent diagnostics request body is too large",
  );
  const timedOut = () => new ApiError(
    408,
    "agent_diagnostics_request_timeout",
    "Agent diagnostics request body timed out",
  );
  const configuredDeadlineMs = Number(process.env.JUGGLEWORK_AGENT_DIAGNOSTICS_BODY_TIMEOUT_MS);
  const deadlineMs = Number.isFinite(configuredDeadlineMs) && configuredDeadlineMs >= 50
    ? Math.min(configuredDeadlineMs, 10_000)
    : AGENT_DIAGNOSTICS_DEFAULT_BODY_DEADLINE_MS;
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const declaredBytes = Number(declaredLength);
    if (Number.isFinite(declaredBytes) && declaredBytes > AGENT_DIAGNOSTICS_MAX_REQUEST_BYTES) {
      throw tooLarge();
    }
  }

  const reader = request.body?.getReader();
  if (!reader) {
    throw new ApiError(400, "invalid_json", "Invalid JSON body");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  let deadlineExpired = false;
  let activeRead: ReturnType<typeof reader.read> | undefined;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    deadlineTimer = setTimeout(() => {
      deadlineExpired = true;
      reject(timedOut());
    }, deadlineMs);
  });
  try {
    while (true) {
      // Race every read against the same promise. Incoming drips do not reset
      // the absolute request-body lifetime.
      activeRead = reader.read();
      const next = await Promise.race([activeRead, deadline]);
      activeRead = undefined;
      if (next.done) {
        break;
      }
      size += next.value.byteLength;
      if (size > AGENT_DIAGNOSTICS_MAX_REQUEST_BYTES) {
        throw tooLarge();
      }
      chunks.push(next.value);
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "invalid_json", "Invalid JSON body");
  } finally {
    if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
    if (deadlineExpired && activeRead) {
      const pendingRead = activeRead;
      let released = false;
      const release = () => {
        if (released) return;
        try {
          reader.releaseLock();
          released = true;
        } catch {
          // Cancellation owns the lock until the adapter finishes settling it.
        }
      };
      // Returning the 408 with Connection: close lets the adapter flush the
      // stable safe error before this active stream cancellation tears down the
      // underlying request socket. The absolute deadline is not extended.
      // Keep the reader locked until cancellation even if another drip settles
      // the specific read that lost the deadline race. Otherwise that drip
      // could leave the remainder of the body unbounded. Wait for both the
      // cancellation and outstanding read before releasing the lock.
      setTimeout(() => {
        void (async () => {
          await reader.cancel(new Error("Agent diagnostics request body timed out")).catch(() => undefined);
          await pendingRead.catch(() => undefined);
          release();
        })();
      }, AGENT_DIAGNOSTICS_ERROR_FLUSH_MS);
    } else {
      reader.releaseLock();
    }
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(400, "invalid_json", "Invalid JSON body");
  }
}

async function readOptionalJsonBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    return ensurePlainObject(JSON.parse(text));
  } catch {
    throw new ApiError(400, "invalid_json", "Invalid JSON body");
  }
}

function parseOptionalPositiveInteger(value: string | null, name: string): number | undefined {
  if (value === null) return undefined;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new ApiError(400, "invalid_query", `${name} must be a positive integer`);
  }
  return parsed;
}

function parseOptionalNonNegativeInteger(value: string | null, name: string): number | undefined {
  if (value === null) return undefined;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new ApiError(400, "invalid_query", `${name} must be a non-negative integer`);
  }
  return parsed;
}

function parseOptionalBoolean(value: string | null, name: string): boolean | undefined {
  if (value === null) return undefined;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  throw new ApiError(400, "invalid_query", `${name} must be a boolean`);
}

function ensurePlainObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function normalizeOpencodeScope(value: string | null | undefined): "project" | "global" {
  return value?.trim().toLowerCase() === "global" ? "global" : "project";
}

function resolveOpencodeConfigFilePath(scope: "project" | "global", workspaceRoot: string): string {
  if (scope === "global") {
    return resolveGlobalOpenCodeConfigPath();
  }
  return opencodeConfigPath(workspaceRoot);
}

async function readOpencodeConfig(workspaceRoot: string): Promise<Record<string, unknown>> {
  const { data } = await readJsoncFile(opencodeConfigPath(workspaceRoot), {} as Record<string, unknown>, { allowInvalid: true });
  return data;
}

async function readJuggleWorkConfig(workspaceRoot: string): Promise<Record<string, unknown>> {
  const path = juggleworkConfigPath(workspaceRoot);
  if (!(await exists(path))) return {};
  try {
    const raw = await readFile(path, "utf8");
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new ApiError(422, "invalid_json", "Failed to parse jugglework.json");
  }
}

async function readJuggleWorkConfigForStatus(workspaceRoot: string): Promise<{
  data: Record<string, unknown>;
  error: string | null;
}> {
  try {
    return { data: await readJuggleWorkConfig(workspaceRoot), error: null };
  } catch (error) {
    if (error instanceof ApiError && error.code === "invalid_json") {
      return { data: {}, error: error.message };
    }
    throw error;
  }
}

/**
 * Resolve the effective per-workspace jugglework config from the runtime DB,
 * migrating a legacy `.opencode/jugglework.json` file into the DB on first read.
 *
 * The DB is the source of truth. The file is only consulted to seed the DB
 * once (back-compat for workspaces created before the file->DB migration), and
 * is never written afterwards. Returns the merged view ({...file, ...db}) so a
 * partially-migrated install still surfaces every key.
 */
async function readJuggleWorkConfigForWorkspace(
  config: ServerConfig,
  workspace: WorkspaceInfo,
): Promise<Record<string, unknown>> {
  const stored = await readJuggleWorkWorkspaceConfig(config, workspace.id);
  if (Object.keys(stored).length > 0 || (await hasJuggleWorkWorkspaceConfig(config, workspace.id))) {
    return stored;
  }
  const legacy = await readJuggleWorkConfigForStatus(workspace.path);
  if (Object.keys(legacy.data).length === 0) {
    if (workspace.workspaceType !== "remote" && workspace.path.trim()) {
      return seedJuggleWorkWorkspaceConfigIfEmpty(
        config,
        workspace.id,
        defaultWorkspaceJuggleWorkConfig(workspace.path, workspace.preset ?? "starter"),
      );
    }
    return {};
  }
  // Migrate-on-read: copy the legacy file contents into the DB once.
  await seedJuggleWorkWorkspaceConfigIfEmpty(config, workspace.id, legacy.data);
  return mergeJuggleWorkWorkspaceConfigs(legacy.data, await readJuggleWorkWorkspaceConfig(config, workspace.id));
}

/**
 * Persist a full jugglework config document for a workspace to the runtime DB.
 * Replaces the legacy file write path; the file is no longer written.
 */
async function writeJuggleWorkConfigForWorkspace(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  payload: Record<string, unknown>,
  merge: boolean,
): Promise<void> {
  await writeJuggleWorkWorkspaceConfig(config, workspace.id, (current) =>
    merge ? { ...current, ...payload } : payload,
  );
}

// 单进程多目录的引擎：首次请求某目录才会初始化它的实例。创建/激活本地工作区后
// 后台发一次只读 GET /config 先把该目录实例拉起来，避免云同步、MCP 注册、
// provider.list 同时打到一个还在初始化的目录上互相拖慢。只处理受信任的托管引擎。
const workspaceEngineWarmup = createWorkspaceEngineWarmup({
  fetchImpl: (url, init) => loopbackFetch(url, init),
  resolveTarget: (config, workspace) => {
    if (workspace.workspaceType !== "local") return null;
    if (!trustedOpencodeProcessIdentity(config, workspace)) return null;
    const connection = resolveWorkspaceOpencodeConnection(config, workspace);
    const baseUrl = connection.baseUrl?.trim() ?? "";
    const directory = resolveOpencodeDirectory(workspace);
    if (!baseUrl || !directory) return null;
    return {
      baseUrl,
      directory,
      headers: connection.authHeader ? { Authorization: connection.authHeader } : ({} as Record<string, string>),
    };
  },
});

/**
 * 引擎进程启动后立即对它的启动目录做一次后台预热（不等待、不抛错）。
 *
 * 实测引擎进程启动后第一次初始化任何目录要 10 到 16 秒（单线程 JS 在 CPU 上忙），
 * 与登录、云、MCP 无关；同一进程里第二个目录只要几毫秒到 3 秒。这个一次性成本
 * 之前要等用户创建第一个会话时才触发。应用启动时就开始，可以与用户登录、选择
 * 工作区的时间重叠。
 */
export function warmManagedOpencodeEngine(config: ServerConfig, workspace: WorkspaceInfo): Promise<"warmed" | "skipped" | "failed"> {
  return workspaceEngineWarmup.warm(config, workspace);
}

function resolveOpencodeDirectory(workspace: WorkspaceInfo): string | null {
  const explicit = workspace.directory?.trim() ?? "";
  if (explicit) return normalizeOpencodeDirectory(explicit);
  if (workspace.workspaceType === "local") return normalizeOpencodeDirectory(workspace.path);
  return null;
}

// Only relax the global fence for demonstrably distinct local instances.
function localInstanceDirectoryIdentity(config: ServerConfig, workspace: WorkspaceInfo): string | null {
  const directory = resolveOpencodeDirectory(workspace);
  if (workspace.workspaceType !== "local" || !directory || !isAbsolute(directory) ||
      !trustedOpencodeProcessIdentity(config, workspace)) return null;
  try {
    const info = statSync(directory, { bigint: true });
    return info.isDirectory() && info.ino !== 0n ? `${info.dev}:${info.ino}` : null;
  } catch {
    return null;
  }
}

function normalizeOpencodeDirectory(directory: string): string {
  // OpenCode stores/list-filters Windows sessions by regular drive paths
  // (`C:\Users\...`). Electron can persist local workspaces as extended-length
  // paths (`\\?\C:\Users\...`); passing those through as the directory query
  // makes OpenCode return an empty session list even though the sessions exist.
  if (process.platform === "win32") {
    return directory.replace(/^\\\\\?\\/, "").replace(/^\/\/\?\//, "");
  }
  return directory;
}

function buildOpencodeReloadUrl(
  baseUrl: string,
  directory?: string | null,
  scope: "workspace" | "global" = "workspace",
): string {
  try {
    const url = new URL(baseUrl);
    url.pathname = scope === "global" ? "/global/dispose" : "/instance/dispose";
    url.search = "";
    if (scope === "workspace" && directory) {
      url.searchParams.set("directory", directory);
    }
    return url.toString();
  } catch {
    throw new ApiError(400, "opencode_url_invalid", "OpenCode base URL is invalid");
  }
}

function parseOpencodeErrorBody(input: string): unknown {
  const trimmed = input.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return trimmed;
  }
}

async function reloadOpencodeEngineUnlocked(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  serverState?: EngineMcpServerState,
  options?: { scope?: "workspace" | "global"; assertIdle?: (scope: "workspace" | "global") => void },
): Promise<void> {
  const requestedScope = options?.scope ?? "workspace";
  const managed = Boolean(trustedOpencodeProcessIdentity(config, workspace));
  // The bundled OpenCode process shares an InstanceStore and session Runner
  // registry across directories. A directory-only dispose can leave a stale
  // Runner scope behind (the next prompt is then interrupted before model
  // streaming starts). A global dispose is the process-level cache boundary
  // and is the closest safe equivalent to the full app restart that recovers
  // this condition. External engines keep the caller-requested scope.
  const scope = managed ? "global" : requestedScope;
  options?.assertIdle?.(scope);
  const activeState = activeEngineMcpServerState(config, serverState);
  if (activeState) {
    if (scope === "global") clearEngineMcpServerEvidence(activeState);
    else invalidateEngineMcpWorkspace(activeState, workspace.id);
  }
  const connection = resolveWorkspaceOpencodeConnection(config, workspace);
  const baseUrl = connection.baseUrl?.trim() ?? "";
  if (!baseUrl) {
    throw new ApiError(400, "opencode_unconfigured", "OpenCode base URL is missing for this workspace");
  }

  const directory = resolveOpencodeDirectory(workspace);
  async function disposeInstance() {
    const targetUrl = buildOpencodeReloadUrl(baseUrl, directory, scope);
    const headers: Record<string, string> = {};
    const auth = connection.authHeader ?? null;
    if (auth) headers.Authorization = auth;

    options?.assertIdle?.(scope);
    let response: Response;
    try {
      // OpenCode reload targets the managed loopback engine; CA trust is irrelevant.
      response = await loopbackFetch(targetUrl, { method: "POST", headers });
    } catch (error) {
      // The desktop fallback restarts the entire process.
      options?.assertIdle?.("global");
      throw new ApiError(
        503,
        "opencode_engine_unreachable",
        "OpenCode engine is not reachable; a full engine restart is required",
        { baseUrl, cause: error instanceof Error ? error.message : String(error) },
      );
    }
    if (!response.ok) {
      const body = parseOpencodeErrorBody(await response.text());
      throw new ApiError(502, "opencode_reload_failed", "OpenCode reload failed", {
        status: response.status,
        body,
      });
    }

    // Instance disposal is lazy. Make the new instance read its config before
    // another workspace (or a background mirror write) can replace the file.
    if (managed && directory) {
      const configUrl = new URL(targetUrl);
      configUrl.pathname = "/config";
      configUrl.search = "";
      configUrl.searchParams.set("directory", directory);
      const ready = await loopbackFetch(configUrl.toString(), { headers, signal: AbortSignal.timeout(20_000) });
      await ready.body?.cancel();
      if (!ready.ok) throw new ApiError(502, "opencode_reload_failed", "OpenCode could not load the workspace configuration");
    }
  }

  if (managed) {
    try {
      await writeJuggleWorkRuntimeConfigFile(config, workspace.id, disposeInstance);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(500, "opencode_runtime_config_refresh_failed", "Failed to apply the workspace runtime configuration", {
        cause: error instanceof Error ? error.message : String(error),
      });
    }
  } else {
    await disposeInstance();
  }

  markJuggleWorkCloudMcpStale(workspace, directory);
  // dispose 之后目录实例需要重建，之前的预热不再代表就绪。
  workspaceEngineWarmup.forget(config, workspace);
  // Re-register runtime-DB MCPs: dispose rebuilds engine state from disk
  // configs (including the server-managed runtime config file for the
  // primary workspace), but other workspaces' runtime MCPs only reach the
  // engine through this dynamic push.
  try {
    await syncRuntimeMcpToOpencodeEngine(
      config,
      workspace,
      undefined,
      undefined,
      activeState ?? null,
    );
  } catch (error) {
    logRuntimeMcpSyncError({ config, workspace, trigger: "engine_reload", error });
  }
  try {
    const health = await reconcilePersistedJuggleWorkCloudMcp({
      config,
      workspace,
      directory,
      serverMetadata: { serverVersion: SERVER_VERSION, expectedOpencodeVersion: OPENCODE_VERSION },
      createWorkspaceOpencodeClient,
      refreshRegistrationFromLiveStatus: refreshEngineMcpRegistrationFromLiveStatus,
      registerRuntimeMcp: (routeConfig, routeWorkspace, onlyNames, options) =>
        syncRuntimeMcpToOpencodeEngine(
          routeConfig,
          routeWorkspace,
          onlyNames,
          options,
          activeState ?? null,
        ),
      trigger: "engine_reload",
    });
    logPersistedCloudMcpReconcileResult({ config, workspace, trigger: "engine_reload", health });
  } catch (error) {
    logPersistedCloudMcpReconcileError({ config, workspace, trigger: "engine_reload", error });
  }
}

async function reloadOpencodeEngine(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  serverState?: EngineMcpServerState,
  options?: { scope?: "workspace" | "global"; assertIdle?: (scope: "workspace" | "global") => void },
): Promise<void> {
  await opencodeLifecycleGate(config).write(() =>
    reloadOpencodeEngineUnlocked(config, workspace, serverState, options));
}

async function synchronizeHostMarketplaceMcpOverlay(
  config: ServerConfig,
  overlay: Record<string, Record<string, unknown>>,
  serverState?: EngineMcpServerState | null,
): Promise<void> {
  const previous = readHostMarketplaceMcpOverlay(config);
  writeHostMarketplaceMcpOverlay(config, overlay);
  const trustedWorkspaces = config.workspaces.filter((workspace) =>
    Boolean(trustedOpencodeProcessIdentity(config, workspace)));
  const primary = trustedWorkspaces[0];
  if (!primary) return;

  const removedNames = Object.keys(previous).filter((name) => overlay[name] === undefined);
  for (const workspace of trustedWorkspaces) {
    // Host packages include file-backed agents, skills, commands, hooks, and
    // tools as well as MCPs. Rebuild each live managed instance so all of those
    // global resources become visible; the route has already fenced active runs.
    await reloadOpencodeEngine(config, workspace, serverState ?? undefined);
    for (const name of removedNames) {
      await disconnectMcpFromOpencodeEngine(config, workspace, name);
    }
    const names = Object.keys(overlay);
    if (names.length > 0) {
      const result = await syncRuntimeMcpEntriesToOpencodeEngine(
        config,
        workspace,
        Object.entries(overlay),
        serverState,
      );
      if (result.failures.length > 0) {
        throw new ApiError(502, "host_marketplace_engine_sync_failed", "Failed to synchronize Marketplace MCPs with the managed engine.", {
          failures: result.failures,
        });
      }
    }
  }
}

async function syncRuntimeMcpEntriesToOpencodeEngine(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  entries: Array<[string, Record<string, unknown>]>,
  serverState?: EngineMcpServerState | null,
): Promise<EngineMcpSyncResult> {
  const activeState = activeEngineMcpServerState(config, serverState);
  const connection = resolveWorkspaceOpencodeConnection(config, workspace);
  const baseUrl = connection.baseUrl?.trim() ?? "";
  if (!baseUrl || !engineMcpConnectionIdentity(config, workspace)) {
    return { status: "skipped", syncedNames: [], failures: [] };
  }
  const url = new URL(baseUrl);
  url.pathname = "/mcp";
  url.search = "";
  const directory = resolveOpencodeDirectory(workspace);
  if (directory) url.searchParams.set("directory", directory);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (connection.authHeader) headers.Authorization = connection.authHeader;
  const failures: EngineMcpSyncFailure[] = [];
  for (const [name, mcpConfig] of entries) {
    const registration = await postMcpEntryWithRetry(url, headers, name, mcpConfig);
    if (registration.failure) failures.push(registration.failure);
    if (activeState && registration.failure) {
      deleteEngineMcpRegistration(config, activeState, workspace, name);
    }
  }
  return {
    status: failures.length > 0 ? "failed" : "ok",
    syncedNames: entries.map(([name]) => name),
    failures,
  };
}

// Push runtime-DB MCP entries into the running OpenCode engine via its dynamic
// add endpoint, so adds/toggles take effect without waiting for an engine
// instance rebuild. Best-effort: callers treat engine sync as advisory and
// swallow failures; outcomes are recorded per workspace (engineMcpSyncState)
// and logged so failures aren't silent.
async function syncRuntimeMcpToOpencodeEngine(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  onlyNames?: string[],
  options?: { throwOnFailure?: boolean; deferred?: boolean },
  serverState?: EngineMcpServerState | null,
): Promise<EngineMcpSyncResult> {
  const activeState = activeEngineMcpServerState(config, serverState);
  const connection = resolveWorkspaceOpencodeConnection(config, workspace);
  const baseUrl = connection.baseUrl?.trim() ?? "";
  const connectionIdentity = engineMcpConnectionIdentity(config, workspace);
  const registrationIdentity = engineMcpRegistrationIdentity(config, workspace);
  if (activeState) reconcileEngineMcpWorkspaceIdentity(activeState, workspace.id, connectionIdentity);
  if (activeState && !options?.deferred) cancelDeferredEngineMcpSync(activeState, workspace.id);
  if (!baseUrl || !connectionIdentity) {
    return { status: "skipped", syncedNames: [], failures: [] };
  }

  const runtimeConfig = await readRuntimeOpencodeConfig(config, workspace.id);
  const entries = Object.entries(runtimeMcpMap(runtimeConfig)).filter(
    ([name]) => !onlyNames || onlyNames.includes(name),
  );
  if (entries.length === 0) {
    if (!onlyNames) {
      recordEngineMcpSyncResult(
        config,
        activeState ?? null,
        workspace,
        connectionIdentity,
        registrationIdentity,
        {
          entries: [],
          failures: [],
          replace: true,
        },
      );
    }
    return { status: "skipped", syncedNames: [], failures: [] };
  }

  const url = new URL(baseUrl);
  url.pathname = "/mcp";
  url.search = "";
  const directory = resolveOpencodeDirectory(workspace);
  if (directory) url.searchParams.set("directory", directory);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (connection.authHeader) headers.Authorization = connection.authHeader;

  // Keep going past per-entry failures: one dead or invalid MCP must not
  // block re-registration of every entry after it (e.g. jugglework-ui) on
  // each engine reload.
  const failures: EngineMcpSyncFailure[] = [];
  const registrations: EngineMcpRegistrationResult[] = [];
  for (const [name, mcpConfig] of entries) {
    const registration = await postMcpEntryWithRetry(url, headers, name, mcpConfig);
    registrations.push(registration);
    if (registration.failure) failures.push(registration.failure);
  }

  recordEngineMcpSyncResult(
    config,
    activeState ?? null,
    workspace,
    connectionIdentity,
    registrationIdentity,
    {
      entries,
      registrations,
      failures,
      // A full sync covered every runtime entry, so its result replaces any
      // previously recorded failures (e.g. for since-removed MCPs).
      replace: !onlyNames,
    },
  );

  if (failures.length > 0) {
    if (activeState && !options?.deferred && hasRetryableMcpSyncFailure(failures)) {
      scheduleDeferredEngineMcpSync({
        config,
        state: activeState,
        workspace,
        connectionIdentity,
        onlyNames,
      });
    }
    const names = failures.map((failure) => failure.name).join(", ");
    createServerLogger(config).log("warn", `Engine MCP sync failed for workspace ${workspace.id}: ${names}`, {
      "workspace.id": workspace.id,
      "mcp.failed": names,
    });
    if (options?.throwOnFailure !== false) {
      throw new ApiError(502, "opencode_mcp_sync_failed", `Failed to register MCPs with the engine: ${names}`, {
        failures,
      });
    }
  }

  return {
    status: failures.length > 0 ? "failed" : "ok",
    syncedNames: entries.map(([name]) => name),
    failures,
  };
}

function requireCloudPluginWorkspaceSupported(workspace: WorkspaceInfo): void {
  if (workspace.workspaceType !== "remote") return;
  throw new ApiError(
    400,
    "cloud_plugin_workspace_unsupported",
    "Workspace plugin installation is not supported by a direct remote OpenCode workspace.",
    { status: "unsupported", workspaceType: workspace.workspaceType },
  );
}

function requireCloudPluginEngineTarget(config: ServerConfig, workspace: WorkspaceInfo): void {
  const baseUrl = resolveWorkspaceOpencodeConnection(config, workspace).baseUrl?.trim() ?? "";
  if (!baseUrl) {
    throw new ApiError(
      503,
      "cloud_plugin_engine_endpoint_missing",
      "Live plugin MCP reconciliation requires an OpenCode engine endpoint.",
      { reason: "missing_endpoint", retryable: true },
    );
  }
  if (!engineMcpConnectionIdentity(config, workspace)) {
    throw new ApiError(
      503,
      "cloud_plugin_engine_identity_missing",
      "Live plugin MCP reconciliation requires a valid OpenCode engine endpoint identity.",
      { reason: "missing_identity", retryable: true },
    );
  }
}

/**
 * 为一次插件事务创建实时 MCP 引擎同步器。
 *
 * TIPS：目标校验失败发生在任何引擎请求之前。事务随后仍会调用同步器恢复引擎快照，
 * 此时可以安全跳过一次补偿；真正发出过请求的失败则必须照常执行引擎补偿。
 *
 * @param config 服务端配置
 * @param workspace 目标工作区
 * @param serverState 引擎 MCP 注册状态
 * @returns 绑定当前插件事务的引擎同步回调
 */
function createCloudPluginEngineSynchronizer(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  serverState?: EngineMcpServerState | null,
): (mutation: CloudPluginEngineMutation) => Promise<void> {
  let skipNextCompensation = false;
  return async (mutation) => {
    if (skipNextCompensation) {
      skipNextCompensation = false;
      return;
    }
    try {
      requireCloudPluginEngineTarget(config, workspace);
    } catch (error) {
      skipNextCompensation = true;
      throw error;
    }
    await reconcileCloudPluginEngineMutation(config, workspace, mutation, serverState);
  };
}

async function reconcileCloudPluginEngineMutation(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  mutation: CloudPluginEngineMutation,
  serverState?: EngineMcpServerState | null,
): Promise<void> {
  for (const name of mutation.removeNames) {
    await disconnectMcpFromOpencodeEngine(config, workspace, name);
    const activeState = activeEngineMcpServerState(config, serverState);
    if (activeState) deleteEngineMcpRegistration(config, activeState, workspace, name);
  }
  if (mutation.upsertNames.length > 0) {
    const result = await syncRuntimeMcpToOpencodeEngine(
      config,
      workspace,
      mutation.upsertNames,
      { throwOnFailure: true },
      serverState,
    );
    if (result.status === "skipped") {
      throw new ApiError(
        503,
        "cloud_plugin_engine_reconciliation_skipped",
        "OpenCode skipped live reconciliation for plugin MCP changes.",
        { reason: "sync_skipped", names: mutation.upsertNames, retryable: true },
      );
    }
  }
}

// POST one MCP entry to the engine, retrying once on 5xx/network errors
// (the engine is often mid-rebuild right after a dispose). 4xx responses
// are not retried — they won't change.
async function postMcpEntryWithRetry(
  url: URL,
  headers: Record<string, string>,
  name: string,
  mcpConfig: Record<string, unknown>,
): Promise<EngineMcpRegistrationResult> {
  let failure: EngineMcpSyncFailure | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, engineMcpSyncRetryDelayMs()));
    try {
      // Runtime MCP registration targets the managed loopback engine.
      const response = await loopbackFetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ name, config: mcpConfig }),
        signal: AbortSignal.timeout(15_000),
      });
      if (response.ok) {
        // OpenCode's dynamic registration endpoint historically treats every
        // 2xx response as accepted delivery and Cloud readiness verifies the
        // actual state by polling GET /mcp. Parse the response only as optional
        // diagnostics evidence: an absent or malformed status must fail closed
        // to `not-recorded` without turning accepted delivery into a failure.
        const status = await parseEngineMcpRegistrationStatus(response, name);
        return {
          name,
          status,
          source: status ? "engine_status" : null,
          failure: null,
        };
      }
      await response.body?.cancel().catch(() => undefined);
      failure = {
        name,
        status: response.status,
        registrationStatus: "failed",
        message: "OpenCode rejected the MCP registration request",
      };
      if (response.status < 500) return { name, status: "failed", source: "transport_failure", failure };
    } catch {
      failure = {
        name,
        registrationStatus: "failed",
        message: "OpenCode MCP registration request failed",
      };
    }
  }
  return {
    name,
    status: "failed",
    source: "transport_failure",
    failure: failure ?? {
      name,
      registrationStatus: "failed",
      message: "OpenCode MCP registration request failed",
    },
  };
}

const ENGINE_MCP_REGISTRATION_RESPONSE_MAX_BYTES = 64 * 1024;

export type EngineMcpRegistrationStatus =
  | "connected"
  | "disabled"
  | "failed"
  | "needs-auth"
  | "needs-client-registration";
export type EngineMcpRegistrationSource = "transport_failure" | "engine_status";

export type EngineMcpRegistrationInspection = {
  status: EngineMcpRegistrationStatus | "not-recorded";
  source: EngineMcpRegistrationSource | null;
  recordAgeMs: number | null;
};

type EngineMcpRegistrationResult = {
  name: string;
  status: EngineMcpRegistrationStatus | null;
  source: EngineMcpRegistrationSource | null;
  failure: EngineMcpSyncFailure | null;
};

type EngineMcpDeferredSync = {
  timer: ReturnType<typeof setTimeout>;
  connectionIdentity: string;
  generation: number;
  onlyNames?: string[];
};

async function parseEngineMcpRegistrationStatus(
  response: Response,
  name: string,
): Promise<EngineMcpRegistrationStatus | null> {
  let text: string;
  try {
    text = await readBoundedEngineMcpRegistrationResponse(response);
  } catch {
    return null;
  }

  let body: unknown;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(body) || !Object.hasOwn(body, name)) return null;
  const entry = body[name];
  if (!isRecord(entry)) return null;
  return normalizeEngineMcpRegistrationStatus(entry.status);
}

function normalizeEngineMcpRegistrationStatus(status: unknown): EngineMcpRegistrationStatus | null {
  switch (status) {
    case "connected":
    case "disabled":
    case "failed":
      return status;
    case "needs_auth":
      return "needs-auth";
    case "needs_client_registration":
      return "needs-client-registration";
    default:
      return null;
  }
}

async function readBoundedEngineMcpRegistrationResponse(response: Response): Promise<string> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    const parsedLength = Number(contentLength);
    if (Number.isFinite(parsedLength) && parsedLength > ENGINE_MCP_REGISTRATION_RESPONSE_MAX_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("OpenCode MCP registration response exceeded the size limit");
    }
  }
  if (!response.body) return "";

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytesRead = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytesRead += chunk.value.byteLength;
      if (bytesRead > ENGINE_MCP_REGISTRATION_RESPONSE_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error("OpenCode MCP registration response exceeded the size limit");
      }
      chunks.push(decoder.decode(chunk.value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join("");
  } finally {
    reader.releaseLock();
  }
}

// Read lazily so tests can shrink the delay at runtime.
function engineMcpSyncRetryDelayMs(): number {
  const parsed = Number(process.env.JUGGLEWORK_MCP_SYNC_RETRY_DELAY_MS ?? "750");
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 750;
}

function engineMcpDeferredSyncDelayMs(): number {
  const parsed = Number(process.env.JUGGLEWORK_MCP_SYNC_DEFERRED_DELAY_MS ?? "12000");
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 12_000;
}

function hasRetryableMcpSyncFailure(failures: EngineMcpSyncFailure[]): boolean {
  return failures.some((failure) => failure.status === undefined || failure.status >= 500);
}

function cancelDeferredEngineMcpSync(state: EngineMcpServerState, workspaceId: string): void {
  const previous = state.deferredSyncByWorkspace.get(workspaceId);
  if (!previous) return;
  clearTimeout(previous.timer);
  state.deferredSyncByWorkspace.delete(workspaceId);
}

function scheduleDeferredEngineMcpSync(input: {
  config: ServerConfig;
  state: EngineMcpServerState;
  workspace: WorkspaceInfo;
  connectionIdentity: string;
  onlyNames?: string[];
}): void {
  cancelDeferredEngineMcpSync(input.state, input.workspace.id);
  const generation = input.state.generation;
  const onlyNames = input.onlyNames ? [...input.onlyNames] : undefined;
  const timer = setTimeout(() => {
    const state = activeEngineMcpServerState(input.config, input.state);
    if (!state || state.generation !== generation) return;
    const current = state.deferredSyncByWorkspace.get(input.workspace.id);
    if (!current || current.generation !== generation) return;
    state.deferredSyncByWorkspace.delete(input.workspace.id);
    if (engineMcpConnectionIdentity(input.config, input.workspace) !== input.connectionIdentity) return;
    if (state.syncStateByWorkspace.get(input.workspace.id)?.status === "ok") return;
    createServerLogger(input.config).log(
      "info",
      `Running deferred engine MCP sync for workspace ${input.workspace.id}.`,
      { "workspace.id": input.workspace.id },
    );
    void syncRuntimeMcpToOpencodeEngine(
      input.config,
      input.workspace,
      current.onlyNames,
      { throwOnFailure: false, deferred: true },
      state,
    ).catch((error) => {
      createServerLogger(input.config).log(
        "warn",
        `Deferred engine MCP sync failed for workspace ${input.workspace.id}.`,
        {
          "workspace.id": input.workspace.id,
          "mcp.failure.code": "deferred_runtime_mcp_sync_failed",
          "mcp.failure.message": error instanceof Error ? error.message : String(error),
        },
      );
    });
  }, engineMcpDeferredSyncDelayMs());
  input.state.deferredSyncByWorkspace.set(input.workspace.id, {
    timer,
    connectionIdentity: input.connectionIdentity,
    generation,
    ...(onlyNames ? { onlyNames } : {}),
  });
}

export type EngineMcpSyncFailure = {
  name: string;
  status?: number;
  registrationStatus?: EngineMcpRegistrationStatus;
  message?: string;
};
export type EngineMcpSyncResult = {
  status: "ok" | "failed" | "skipped";
  syncedNames: string[];
  failures: EngineMcpSyncFailure[];
};
export type EngineMcpSyncState = { status: "ok" | "failed"; at: number; failures: EngineMcpSyncFailure[] };

type EngineMcpRegistrationRecord = {
  fingerprint: string;
  status: EngineMcpRegistrationStatus;
  source: EngineMcpRegistrationSource;
  registrationIdentity: string;
  generation: number;
  recordedAt: number;
};

type TrustedOpencodeProcessIdentity = {
  endpoint: string;
  identityHash: string;
  generation: number;
  isAlive: () => boolean;
};

type EngineMcpServerState = {
  generation: number;
  syncStateByWorkspace: Map<string, EngineMcpSyncState>;
  registrationByWorkspace: Map<string, Map<string, EngineMcpRegistrationRecord>>;
  engineIdentityByWorkspace: Map<string, string>;
  deferredSyncByWorkspace: Map<string, EngineMcpDeferredSync>;
};

const ENGINE_MCP_REGISTRATION_MAX_AGE_MS = 15 * 60_000;
// Registration status is point-in-time evidence from a dynamic POST /mcp,
// not a durable statement about a later engine process. Scope it to one
// JuggleWork server generation and expire it even when the endpoint is stable.
const engineMcpServerStateByConfig = new WeakMap<ServerConfig, EngineMcpServerState>();
const trustedOpencodeProcessByConfig = new WeakMap<ServerConfig, TrustedOpencodeProcessIdentity>();
let nextEngineMcpServerGeneration = 0;
let nextTrustedOpencodeProcessGeneration = 0;

function normalizedOpencodeProcessEndpoint(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl);
    url.pathname = "/global/health";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

function clearEngineMcpServerEvidence(state: EngineMcpServerState): void {
  for (const deferred of state.deferredSyncByWorkspace.values()) clearTimeout(deferred.timer);
  state.syncStateByWorkspace.clear();
  state.registrationByWorkspace.clear();
  state.engineIdentityByWorkspace.clear();
  state.deferredSyncByWorkspace.clear();
}

/**
 * Bind diagnostics evidence to one OpenCode process generation owned by this
 * JuggleWork server. The opaque identity is hashed immediately and never
 * reported. External engines without a trusted per-boot identity still hot
 * sync normally, but their cached registration result cannot authorize a
 * credentialed diagnostics probe.
 */
export function registerTrustedOpencodeProcess(
  config: ServerConfig,
  input: { baseUrl: string; identity: string; isAlive: () => boolean },
): void {
  const endpoint = normalizedOpencodeProcessEndpoint(input.baseUrl.trim());
  const identity = input.identity.trim();
  if (!endpoint || !identity) {
    clearTrustedOpencodeProcess(config);
    return;
  }
  const previous = trustedOpencodeProcessByConfig.get(config);
  const identityHash = hashToken(identity);
  const next: TrustedOpencodeProcessIdentity = {
    endpoint,
    identityHash,
    generation: previous?.endpoint === endpoint && previous.identityHash === identityHash
      ? previous.generation
      : ++nextTrustedOpencodeProcessGeneration,
    isAlive: input.isAlive,
  };
  if (previous?.endpoint !== next.endpoint || previous.identityHash !== next.identityHash) {
    const state = engineMcpServerStateByConfig.get(config);
    if (state) clearEngineMcpServerEvidence(state);
  }
  trustedOpencodeProcessByConfig.set(config, next);
}

export function clearTrustedOpencodeProcess(config: ServerConfig, expectedIdentity?: string): void {
  const current = trustedOpencodeProcessByConfig.get(config);
  if (!current) return;
  if (expectedIdentity && current.identityHash !== hashToken(expectedIdentity.trim())) return;
  trustedOpencodeProcessByConfig.delete(config);
  const state = engineMcpServerStateByConfig.get(config);
  if (state) clearEngineMcpServerEvidence(state);
}

function beginEngineMcpServerState(config: ServerConfig): EngineMcpServerState {
  const previous = engineMcpServerStateByConfig.get(config);
  if (previous) invalidateEngineMcpServerState(config, previous);
  const state: EngineMcpServerState = {
    generation: ++nextEngineMcpServerGeneration,
    syncStateByWorkspace: new Map(),
    registrationByWorkspace: new Map(),
    engineIdentityByWorkspace: new Map(),
    deferredSyncByWorkspace: new Map(),
  };
  engineMcpServerStateByConfig.set(config, state);
  return state;
}

function activeEngineMcpServerState(
  config: ServerConfig,
  candidate?: EngineMcpServerState | null,
): EngineMcpServerState | undefined {
  if (candidate === null) return undefined;
  const active = engineMcpServerStateByConfig.get(config);
  if (!active || (candidate && active !== candidate)) return undefined;
  return candidate ?? active;
}

function invalidateEngineMcpServerState(config: ServerConfig, state: EngineMcpServerState): void {
  clearEngineMcpServerEvidence(state);
  if (engineMcpServerStateByConfig.get(config) === state) {
    engineMcpServerStateByConfig.delete(config);
  }
}

function invalidateEngineMcpWorkspace(state: EngineMcpServerState, workspaceId: string): void {
  const deferred = state.deferredSyncByWorkspace.get(workspaceId);
  if (deferred) clearTimeout(deferred.timer);
  state.syncStateByWorkspace.delete(workspaceId);
  state.registrationByWorkspace.delete(workspaceId);
  state.engineIdentityByWorkspace.delete(workspaceId);
  state.deferredSyncByWorkspace.delete(workspaceId);
}

function reconcileEngineMcpWorkspaceIdentity(
  state: EngineMcpServerState,
  workspaceId: string,
  engineIdentity: string | null,
): void {
  const previous = state.engineIdentityByWorkspace.get(workspaceId);
  if (!engineIdentity) {
    invalidateEngineMcpWorkspace(state, workspaceId);
    return;
  }
  if (previous && previous !== engineIdentity) {
    invalidateEngineMcpWorkspace(state, workspaceId);
  }
  state.engineIdentityByWorkspace.set(workspaceId, engineIdentity);
}

function engineMcpRegistrationMaxAgeMs(): number {
  const configured = Number(process.env.JUGGLEWORK_MCP_REGISTRATION_MAX_AGE_MS);
  if (!Number.isFinite(configured) || configured < 1) return ENGINE_MCP_REGISTRATION_MAX_AGE_MS;
  return Math.min(ENGINE_MCP_REGISTRATION_MAX_AGE_MS, Math.round(configured));
}

const MCP_REGISTRATION_FINGERPRINT_MAX_DEPTH = 32;
const MCP_REGISTRATION_FINGERPRINT_MAX_NODES = 10_000;

function hasBoundedMcpRegistrationStructure(value: unknown): boolean {
  const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  const visited = new Set<object>();
  let nodes = 0;
  try {
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) break;
      nodes += 1;
      if (nodes > MCP_REGISTRATION_FINGERPRINT_MAX_NODES) return false;
      if (current.depth > MCP_REGISTRATION_FINGERPRINT_MAX_DEPTH) return false;
      if (typeof current.value !== "object" || current.value === null) continue;
      if (visited.has(current.value)) return false;
      visited.add(current.value);
      const children = Array.isArray(current.value)
        ? current.value
        : Object.values(current.value);
      for (const child of children) {
        stack.push({ value: child, depth: current.depth + 1 });
      }
    }
    return true;
  } catch {
    return false;
  }
}

function serializeStableMcpRegistrationValue(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(serializeStableMcpRegistrationValue).join(",")}]`;
  }
  if (isRecord(value)) {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => `${JSON.stringify(key)}:${serializeStableMcpRegistrationValue(child)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function stableMcpRegistrationValue(value: unknown): string | null {
  if (!hasBoundedMcpRegistrationStructure(value)) return null;
  try {
    return serializeStableMcpRegistrationValue(value);
  } catch {
    return null;
  }
}

function mcpRegistrationFingerprint(config: Record<string, unknown>): string | null {
  const stableValue = stableMcpRegistrationValue(config);
  return stableValue === null ? null : hashToken(stableValue);
}

function engineMcpConnectionIdentity(config: ServerConfig, workspace: WorkspaceInfo): string | null {
  const connection = resolveWorkspaceOpencodeConnection(config, workspace);
  const baseUrl = connection.baseUrl?.trim() ?? "";
  if (!baseUrl) return null;
  try {
    const url = new URL(baseUrl);
    url.pathname = "/mcp";
    url.search = "";
    url.hash = "";
    const directory = resolveOpencodeDirectory(workspace);
    if (directory) url.searchParams.set("directory", directory);
    const stableIdentity = stableMcpRegistrationValue({
      endpoint: url.toString(),
      authorization: connection.authHeader ?? null,
    });
    return stableIdentity === null ? null : hashToken(stableIdentity);
  } catch {
    return null;
  }
}

function trustedOpencodeProcessIdentity(config: ServerConfig, workspace: WorkspaceInfo): string | null {
  const trusted = trustedOpencodeProcessByConfig.get(config);
  if (!trusted) return null;

  let isAlive = false;
  try {
    isAlive = trusted.isAlive();
  } catch {
    isAlive = false;
  }
  if (!isAlive) {
    clearTrustedOpencodeProcess(config);
    return null;
  }

  const connection = resolveWorkspaceOpencodeConnection(config, workspace);
  const endpoint = normalizedOpencodeProcessEndpoint(connection.baseUrl?.trim() ?? "");
  if (!endpoint || endpoint !== trusted.endpoint) return null;

  const stableIdentity = stableMcpRegistrationValue({
    generation: trusted.generation,
    identityHash: trusted.identityHash,
  });
  return stableIdentity === null ? null : hashToken(stableIdentity);
}

function engineMcpRegistrationIdentity(config: ServerConfig, workspace: WorkspaceInfo): string | null {
  const connectionIdentity = engineMcpConnectionIdentity(config, workspace);
  const processIdentity = trustedOpencodeProcessIdentity(config, workspace);
  if (!connectionIdentity || !processIdentity) return null;
  const stableIdentity = stableMcpRegistrationValue({ connectionIdentity, processIdentity });
  return stableIdentity === null ? null : hashToken(stableIdentity);
}

function recordEngineMcpSyncResult(
  config: ServerConfig,
  serverState: EngineMcpServerState | null,
  workspace: WorkspaceInfo,
  connectionIdentity: string,
  registrationIdentity: string | null,
  result: {
    entries: Array<[string, Record<string, unknown>]>;
    registrations?: EngineMcpRegistrationResult[];
    failures: EngineMcpSyncFailure[];
    replace: boolean;
  },
): void {
  const state = activeEngineMcpServerState(config, serverState);
  if (!state) return;
  const currentConnectionIdentity = engineMcpConnectionIdentity(config, workspace);
  if (currentConnectionIdentity !== connectionIdentity) {
    invalidateEngineMcpWorkspace(state, workspace.id);
    return;
  }
  reconcileEngineMcpWorkspaceIdentity(state, workspace.id, connectionIdentity);
  const currentRegistrationIdentity = engineMcpRegistrationIdentity(config, workspace);
  // The liveness check above can revoke trust and clear the state. Restore the
  // transport identity before recording the non-sensitive sync outcome.
  reconcileEngineMcpWorkspaceIdentity(state, workspace.id, connectionIdentity);
  const workspaceId = workspace.id;
  const syncedNames = result.entries.map(([name]) => name);
  const previous = state.syncStateByWorkspace.get(workspaceId);
  // Partial syncs (onlyNames) shouldn't clear recorded failures for entries
  // they didn't touch; merge by name instead.
  const remaining = result.replace
    ? []
    : (previous?.failures ?? []).filter((failure) => !syncedNames.includes(failure.name));
  const merged = [...remaining, ...result.failures];
  const recordedAt = Date.now();
  state.syncStateByWorkspace.set(workspaceId, {
    status: merged.length > 0 ? "failed" : "ok",
    at: recordedAt,
    failures: merged,
  });

  if (!registrationIdentity || currentRegistrationIdentity !== registrationIdentity) {
    state.registrationByWorkspace.delete(workspaceId);
    return;
  }

  const registrations = result.replace
    ? new Map<string, EngineMcpRegistrationRecord>()
    : new Map(state.registrationByWorkspace.get(workspaceId) ?? []);
  const registrationByName = new Map(result.registrations?.map((registration) => [registration.name, registration]));
  for (const [name, mcpConfig] of result.entries) {
    const fingerprint = mcpRegistrationFingerprint(mcpConfig);
    const registration = registrationByName.get(name);
    if (fingerprint === null || !registration?.status || !registration.source) {
      registrations.delete(name);
      continue;
    }
    registrations.set(name, {
      fingerprint,
      status: registration.status,
      source: registration.source,
      registrationIdentity,
      generation: state.generation,
      recordedAt,
    });
  }
  state.registrationByWorkspace.set(workspaceId, registrations);
}

function engineMcpSyncStateInState(
  config: ServerConfig,
  serverState: EngineMcpServerState,
  workspace: WorkspaceInfo,
): EngineMcpSyncState | null {
  const state = activeEngineMcpServerState(config, serverState);
  if (!state) return null;
  const engineIdentity = engineMcpConnectionIdentity(config, workspace);
  reconcileEngineMcpWorkspaceIdentity(state, workspace.id, engineIdentity);
  if (!engineIdentity) return null;
  return state.syncStateByWorkspace.get(workspace.id) ?? null;
}

function inspectEngineMcpRegistrationInState(
  config: ServerConfig,
  serverState: EngineMcpServerState,
  workspace: WorkspaceInfo,
  name: string,
  mcpConfig: Record<string, unknown>,
): EngineMcpRegistrationInspection {
  const state = activeEngineMcpServerState(config, serverState);
  if (!state) return notRecordedEngineMcpRegistration();
  const connectionIdentity = engineMcpConnectionIdentity(config, workspace);
  reconcileEngineMcpWorkspaceIdentity(state, workspace.id, connectionIdentity);
  if (!connectionIdentity) return notRecordedEngineMcpRegistration();
  const registrationIdentity = engineMcpRegistrationIdentity(config, workspace);
  if (!registrationIdentity) {
    state.registrationByWorkspace.delete(workspace.id);
    return notRecordedEngineMcpRegistration();
  }
  const registrations = state.registrationByWorkspace.get(workspace.id);
  const registration = registrations?.get(name);
  if (!registration) return notRecordedEngineMcpRegistration();
  const currentFingerprint = mcpRegistrationFingerprint(mcpConfig);
  const ageMs = Date.now() - registration.recordedAt;
  if (
    registration.generation !== state.generation
    || registration.registrationIdentity !== registrationIdentity
    || !Number.isFinite(ageMs)
    || ageMs < 0
    || ageMs > engineMcpRegistrationMaxAgeMs()
    || currentFingerprint === null
    || registration.fingerprint !== currentFingerprint
  ) {
    registrations?.delete(name);
    return notRecordedEngineMcpRegistration();
  }
  return { status: registration.status, source: registration.source, recordAgeMs: Math.round(ageMs) };
}

function notRecordedEngineMcpRegistration(): EngineMcpRegistrationInspection {
  return { status: "not-recorded", source: null, recordAgeMs: null };
}

export function inspectEngineMcpRegistration(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  name: string,
  mcpConfig: Record<string, unknown>,
): EngineMcpRegistrationStatus | "not-recorded" {
  return inspectEngineMcpRegistrationDetails(config, workspace, name, mcpConfig).status;
}

export function inspectEngineMcpRegistrationDetails(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  name: string,
  mcpConfig: Record<string, unknown>,
): EngineMcpRegistrationInspection {
  const state = activeEngineMcpServerState(config);
  if (!state) return notRecordedEngineMcpRegistration();
  return inspectEngineMcpRegistrationInState(config, state, workspace, name, mcpConfig);
}

export function refreshEngineMcpRegistrationFromLiveStatus(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  name: string,
  mcpConfig: Record<string, unknown>,
  liveStatus: unknown,
): boolean {
  const status = normalizeEngineMcpRegistrationStatus(liveStatus);
  if (!status) return false;
  const state = activeEngineMcpServerState(config);
  if (!state) return false;
  const connectionIdentity = engineMcpConnectionIdentity(config, workspace);
  reconcileEngineMcpWorkspaceIdentity(state, workspace.id, connectionIdentity);
  if (!connectionIdentity) return false;
  const registrationIdentity = engineMcpRegistrationIdentity(config, workspace);
  if (!registrationIdentity) {
    state.registrationByWorkspace.delete(workspace.id);
    return false;
  }
  const fingerprint = mcpRegistrationFingerprint(mcpConfig);
  if (fingerprint === null) {
    state.registrationByWorkspace.get(workspace.id)?.delete(name);
    return false;
  }
  const registrations = new Map(state.registrationByWorkspace.get(workspace.id) ?? []);
  registrations.set(name, {
    fingerprint,
    status,
    source: "engine_status",
    registrationIdentity,
    generation: state.generation,
    recordedAt: Date.now(),
  });
  state.registrationByWorkspace.set(workspace.id, registrations);
  return true;
}

function deleteEngineMcpRegistration(
  config: ServerConfig,
  serverState: EngineMcpServerState,
  workspace: WorkspaceInfo,
  name: string,
): void {
  const state = activeEngineMcpServerState(config, serverState);
  if (!state) return;
  reconcileEngineMcpWorkspaceIdentity(state, workspace.id, engineMcpConnectionIdentity(config, workspace));
  state.registrationByWorkspace.get(workspace.id)?.delete(name);
}

function logPersistedCloudMcpReconcileResult(input: {
  config: ServerConfig;
  workspace: WorkspaceInfo;
  trigger: "startup" | "engine_reload";
  health: CloudMcpHealth;
}): void {
  if (!input.health.desired.present || input.health.usable) return;
  const failure = input.health.firstFailure;
  createServerLogger(input.config).log(
    "warn",
    `Cloud MCP ${input.trigger} reconciliation left connected service tools unavailable for workspace ${input.workspace.id}.`,
    {
      "workspace.id": input.workspace.id,
      "mcp.name": "jugglework-cloud",
      "mcp.trigger": input.trigger,
      "mcp.failure.code": failure?.code ?? "unknown",
      "mcp.failure.stage": failure?.stage ?? "unknown",
      "mcp.failure.retryable": failure?.retryable ?? null,
      "mcp.failure.message": failure?.message ?? "Cloud MCP health remained unusable after reconciliation.",
    },
  );
}

function logRuntimeMcpSyncError(input: {
  config: ServerConfig;
  workspace: WorkspaceInfo;
  trigger: "startup" | "engine_reload";
  error: unknown;
}): void {
  createServerLogger(input.config).log(
    "error",
    `Runtime MCP ${input.trigger} sync crashed for workspace ${input.workspace.id}.`,
    {
      "workspace.id": input.workspace.id,
      "mcp.trigger": input.trigger,
      "mcp.failure.code": "runtime_mcp_sync_exception",
      "mcp.failure.message": input.error instanceof Error ? input.error.message : String(input.error),
    },
  );
}

function logPersistedCloudMcpReconcileError(input: {
  config: ServerConfig;
  workspace: WorkspaceInfo;
  trigger: "startup" | "engine_reload";
  error: unknown;
}): void {
  createServerLogger(input.config).log(
    "error",
    `Cloud MCP ${input.trigger} reconciliation crashed for workspace ${input.workspace.id}.`,
    {
      "workspace.id": input.workspace.id,
      "mcp.name": "jugglework-cloud",
      "mcp.trigger": input.trigger,
      "mcp.failure.code": "cloud_mcp_reconcile_exception",
      "mcp.failure.message": input.error instanceof Error ? input.error.message : String(input.error),
    },
  );
}

// Re-push every workspace's runtime-DB MCPs into the engine. Used at startup:
// the runtime config file injected via OPENCODE_CONFIG covers workspaces[0]
// only, so other workspaces' runtime MCPs are invisible to the engine until
// something re-syncs them. Best-effort.
export async function syncAllWorkspacesRuntimeMcpToEngine(config: ServerConfig): Promise<void> {
  const serverState = activeEngineMcpServerState(config) ?? null;
  const hostMarketplaceEntries = Object.entries(readHostMarketplaceMcpOverlay(config));
  for (const workspace of config.workspaces) {
    try {
      await syncRuntimeMcpToOpencodeEngine(
        config,
        workspace,
        undefined,
        undefined,
        serverState,
      );
    } catch (error) {
      logRuntimeMcpSyncError({ config, workspace, trigger: "startup", error });
    }
    if (hostMarketplaceEntries.length > 0 && trustedOpencodeProcessIdentity(config, workspace)) {
      try {
        await syncRuntimeMcpEntriesToOpencodeEngine(
          config,
          workspace,
          hostMarketplaceEntries,
          serverState,
        );
      } catch (error) {
        logRuntimeMcpSyncError({ config, workspace, trigger: "startup", error });
      }
    }
    try {
      const health = await reconcilePersistedJuggleWorkCloudMcp({
        config,
        workspace,
        directory: resolveOpencodeDirectory(workspace),
        serverMetadata: { serverVersion: SERVER_VERSION, expectedOpencodeVersion: OPENCODE_VERSION },
        createWorkspaceOpencodeClient,
        refreshRegistrationFromLiveStatus: refreshEngineMcpRegistrationFromLiveStatus,
        registerRuntimeMcp: (routeConfig, routeWorkspace, onlyNames, options) =>
          syncRuntimeMcpToOpencodeEngine(
            routeConfig,
            routeWorkspace,
            onlyNames,
            options,
            serverState,
          ),
        trigger: "startup",
      });
      logPersistedCloudMcpReconcileResult({ config, workspace, trigger: "startup", health });
    } catch (error) {
      logPersistedCloudMcpReconcileError({ config, workspace, trigger: "startup", error });
    }
  }
}

// Counterpart of syncRuntimeMcpToOpencodeEngine for removals: tell the engine
// to drop the MCP's client so deleted MCPs stop serving tools immediately
// instead of lingering until the next engine restart. Best-effort.
async function disconnectMcpFromOpencodeEngine(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  name: string,
): Promise<void> {
  const connection = resolveWorkspaceOpencodeConnection(config, workspace);
  const baseUrl = connection.baseUrl?.trim() ?? "";
  if (!baseUrl) return;

  const url = new URL(baseUrl);
  url.pathname = `/mcp/${encodeURIComponent(name)}/disconnect`;
  url.search = "";
  const directory = resolveOpencodeDirectory(workspace);
  if (directory) url.searchParams.set("directory", directory);
  const headers: Record<string, string> = {};
  if (connection.authHeader) headers.Authorization = connection.authHeader;

  // MCP disconnect targets the managed loopback engine.
  const response = await loopbackFetch(url, { method: "POST", headers, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) {
    const body = parseOpencodeErrorBody(await response.text());
    throw new ApiError(502, "opencode_mcp_disconnect_failed", `Failed to disconnect MCP ${name} from the engine`, {
      status: response.status,
      body,
    });
  }
}

async function requireApproval(
  ctx: RequestContext,
  input: Omit<ApprovalRequest, "id" | "createdAt" | "actor">,
): Promise<void> {
  const actor = ctx.actor ?? { type: "remote" };
  const result = await ctx.approvals.requestApproval({ ...input, actor });
  if (!result.allowed) {
    throw new ApiError(403, "write_denied", "Write request denied", {
      requestId: result.id,
      reason: result.reason,
    });
  }
}

async function exportWorkspace(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  options?: { sensitiveMode?: WorkspaceExportSensitiveMode },
) {
  const sensitiveMode = options?.sensitiveMode ?? "auto";
  const rawOpencode = await readOpencodeConfig(workspace.path);
  let opencode = sanitizePortableOpencodeConfig(rawOpencode);
  const jugglework = sanitizeJuggleWorkTemplateConfig(await readJuggleWorkConfigForWorkspace(config, workspace));
  const skills = await listSkills(workspace.path, false);
  const commands = await listCommands(workspace.path, "workspace");
  let files = await listPortableFiles(workspace.path);
  const warnings = collectWorkspaceExportWarnings({ opencode: rawOpencode, files });
  if (warnings.length && sensitiveMode === "auto") {
    throw new ApiError(
      409,
      "workspace_export_requires_decision",
      "This workspace includes sensitive config. Choose whether to exclude it or include it before exporting.",
      { warnings },
    );
  }
  if (sensitiveMode === "exclude") {
    const sanitized = stripSensitiveWorkspaceExportData({ opencode, files });
    opencode = sanitized.opencode;
    files = sanitized.files;
  }
  const skillContents = await Promise.all(
    skills.map(async (skill) => ({
      name: skill.name,
      description: skill.description,
      content: await readFile(skill.path, "utf8"),
    })),
  );
  const commandContents = await Promise.all(
    commands.map(async (command) => ({
      name: command.name,
      description: command.description,
      template: command.template,
    })),
  );

  return {
    workspaceId: workspace.id,
    exportedAt: Date.now(),
    opencode,
    jugglework,
    skills: skillContents,
    commands: commandContents,
    ...(files.length ? { files } : {}),
  };
}

function parseWorkspaceExportSensitiveMode(input: string | null): WorkspaceExportSensitiveMode {
  const trimmed = (input ?? "").trim();
  if (!trimmed) return "auto";
  if (trimmed === "auto" || trimmed === "include" || trimmed === "exclude") {
    return trimmed;
  }
  throw new ApiError(400, "invalid_workspace_export_sensitive_mode", `Invalid workspace export sensitive mode: ${trimmed}`);
}

function parseWorkspaceImportPreviewFingerprint(payload: Record<string, unknown>): string | null {
  const value = payload.previewFingerprint;
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") {
    throw new ApiError(
      400,
      "invalid_workspace_import_preview_fingerprint",
      "Workspace import preview fingerprint must be a string",
    );
  }
  return value;
}

function workspaceImportRelativePath(workspace: WorkspaceInfo, path: string): string {
  return relative(workspace.path, path).replaceAll("\\", "/");
}

async function importWorkspace(config: ServerConfig, workspace: WorkspaceInfo, payload: Record<string, unknown>, preview: WorkspaceImportPlan): Promise<void> {
  const input = normalizeWorkspaceImportPayload(workspace.path, payload);
  const changed = new Set(
    preview.changes
      .filter((change) => change.action !== "unchanged")
      .map((change) => `${change.kind}:${change.path}`),
  );
  const changedPath = (kind: string, path: string) => changed.has(`${kind}:${path}`);

  if (
    input.opencode !== undefined &&
    changedPath("opencode", workspaceImportRelativePath(workspace, opencodeConfigPath(workspace.path)))
  ) {
    if (input.modes.opencode === "replace") {
      await writeJsoncFile(opencodeConfigPath(workspace.path), input.opencode);
    } else {
      await updateJsoncTopLevel(opencodeConfigPath(workspace.path), input.opencode);
    }
  }

  if (
    input.jugglework !== undefined &&
    changedPath("jugglework", workspaceImportRelativePath(workspace, juggleworkConfigPath(workspace.path)))
  ) {
    if (input.modes.jugglework === "replace") {
      await writeJuggleWorkConfigForWorkspace(config, workspace, input.jugglework, false);
    } else {
      await writeJuggleWorkConfigForWorkspace(config, workspace, input.jugglework, true);
    }
  }

  if (input.sections.skills) {
    for (const skill of input.skills) {
      const path = workspaceImportRelativePath(workspace, join(projectSkillsDir(workspace.path), skill.name, "SKILL.md"));
      if (!changedPath("skill", path)) continue;
      await upsertSkill(workspace.path, skill);
    }
    if (input.modes.skills === "replace") {
      for (const change of preview.changes) {
        if (change.kind === "skill" && change.action === "delete") {
          await rm(change.absolutePath, { recursive: true, force: true });
        }
      }
    }
  }

  if (input.sections.commands) {
    for (const command of input.commands) {
      const path = workspaceImportRelativePath(workspace, join(projectCommandsDir(workspace.path), `${command.name}.md`));
      if (!changedPath("command", path)) continue;
      await upsertCommand(workspace.path, command);
    }
    if (input.modes.commands === "replace") {
      for (const change of preview.changes) {
        if (change.kind === "command" && change.action === "delete") {
          await rm(change.absolutePath, { force: true });
        }
      }
    }
  }

  if (input.sections.files) {
    for (const file of input.files) {
      if (!changedPath("file", file.path)) continue;
      const path = join(workspace.path, file.path);
      await ensureDir(dirname(path));
      await writeFile(path, file.content, "utf8");
    }
    if (input.modes.files === "replace") {
      for (const change of preview.changes) {
        if (change.kind === "file" && change.action === "delete") {
          await rm(change.absolutePath, { force: true });
        }
      }
    }
  }
}

async function materializeBlueprintSessions(config: ServerConfig, workspace: WorkspaceInfo): Promise<{
  ok: boolean;
  created: Array<{ templateId: string; sessionId: string; title: string }>;
  existing: Array<{ templateId: string; sessionId: string }>;
  openSessionId: string | null;
}> {
  const jugglework = await readJuggleWorkConfigForWorkspace(config, workspace);
  const templates = normalizeBlueprintSessionTemplates(jugglework);
  if (!templates.length) {
    return { ok: true, created: [], existing: [], openSessionId: null };
  }

  const existing = readMaterializedBlueprintSessions(jugglework);
  if (existing.length > 0) {
    const preferredTemplate = templates.find((template) => template.openOnFirstLoad) ?? templates[0] ?? null;
    const openSessionId = preferredTemplate
      ? existing.find((item) => item.templateId === preferredTemplate.id)?.sessionId ?? existing[0]?.sessionId ?? null
      : existing[0]?.sessionId ?? null;
    return { ok: true, created: [], existing, openSessionId };
  }

  const created: Array<{ templateId: string; sessionId: string; title: string }> = [];
  const opencode = createWorkspaceOpencodeClient(config, workspace);
  for (const template of templates) {
    const result = unwrapOpencodeResult(await opencode.session.create({ title: template.title }), "/session");
    const sessionId =
      result && typeof result === "object" && "id" in result && typeof result.id === "string" ? result.id.trim() : "";
    if (!sessionId) {
      throw new ApiError(502, "opencode_failed", "OpenCode session did not return an id");
    }
    seedOpencodeSessionMessages({
      sessionId,
      workspaceRoot: resolveOpencodeDirectory(workspace) ?? workspace.path,
      messages: template.messages,
    });
    created.push({ templateId: template.id, sessionId, title: template.title });
  }

  const now = Date.now();
  const nextJuggleWork = applyMaterializedBlueprintSessions(
    jugglework,
    created.map(({ templateId, sessionId }) => ({ templateId, sessionId })),
    now,
  );
  await writeJuggleWorkConfigForWorkspace(config, workspace, nextJuggleWork, false);

  const preferredTemplate = templates.find((template) => template.openOnFirstLoad) ?? templates[0] ?? null;
  const openSessionId = preferredTemplate
    ? created.find((item) => item.templateId === preferredTemplate.id)?.sessionId ?? created[0]?.sessionId ?? null
    : created[0]?.sessionId ?? null;

  return { ok: true, created, existing: [], openSessionId };
}
