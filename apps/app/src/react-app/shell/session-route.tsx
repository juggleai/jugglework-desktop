/** @jsxImportSource react */
import { sessionModelReadIsCurrent, sessionModelSeed } from "../kernel/session-model-authority";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { toast } from "@/components/ui/sonner";
import type {
  ProviderListResponse,
} from "@opencode-ai/sdk/v2/client";

import { captureAnalyticsEvent } from "@/app/lib/analytics";
import { rememberStoryboard, storyboardKey } from "@/app/lib/session-storyboards";
import { createLocalWorkspaceForRuntime } from "@/app/lib/local-workspace-create";
import { awaitMotionChatPlan, type MotionChatSource } from "@/app/lib/motion-chat-plan";
import { prefetchCreatedWorkspaceProviders } from "./prefetch-created-workspace-providers";
import { buildDiagnosticsBundleJson } from "@/app/lib/diagnostics-bundle";
import { downloadTextAsFile } from "@/app/lib/download";
import { createClient, unwrap } from "@/app/lib/opencode";
import { createSessionDraftSender } from "@/react-app/domains/session/sync/session-draft-sender";
import { useDesktopPet } from "@/react-app/domains/pet/use-desktop-pet";
import { DesktopPetHost } from "@/react-app/domains/pet/desktop-pet-host";
import { abortSessionSafe, forkSession, listCommands, revertSession, setSessionArchived } from "@/app/lib/opencode-session";
import { resolveModelContextLimit } from "@/react-app/domains/session/surface/composer/context-usage-data";
import { prepareSkillDraft } from "@/react-app/domains/session/surface/composer-state-store";
import { requestComposerFocus } from "@/react-app/domains/session/surface/composer/focus-request";
import { useSessionManagementStore as sessionManagementStore } from "@/react-app/domains/session/sidebar/session-management-store";
import {
  isActiveWorkSessionStatus,
  overlayCoordinatorSessionRuns,
  reconcileCoordinatorProbeSessionIds,
} from "@/react-app/domains/session/sidebar/utils";
import {
  isLoopbackJuggleWorkServerUrl,
  readJuggleWorkServerSettings,
  type JuggleWorkSessionModelPreference,
} from "@/app/lib/jugglework-server";
import {
  workspaceServerId,
  type ResolvedWorkspaceEndpoint,
} from "@/app/lib/workspace-endpoint";
import { buildJuggleWorkEnvRuntimeKey } from "@/app/lib/jugglework-env-runtime";
import {
  revealDesktopItemInDir,
  pickDirectory,
  resolveWorkspaceListSelectedId,
  workspaceBootstrap,
  workspaceCreateRemote,
  workspaceForget,
  workspaceSetRuntimeActive,
  workspaceSetSelected,
  type JuggleWorkServerInfo,
  type WorkspaceInfo,
  type WorkspaceList,
} from "@/app/lib/desktop";
import type {
  ComposerDraft,
  ModelOption,
  ModelRef,
  SlashCommandOption,
  WorkspacePreset,
  WorkspaceConnectionState,
  Client,
  ProviderListItem,
  WorkspaceDisplay,
  WorkspaceSessionGroup,
} from "@/app/types";
import {
  getWorkspaceTaskLoadErrorDisplay,
  isDesktopRuntime,
  isElectronRuntime,
  isSandboxWorkspace,
  normalizeDirectoryPath,
  normalizeSessionStatus,
  resolveModelDisplayName,
  safeStringify,
} from "@/app/utils";
import { t } from "@/i18n";
import {
  type RouteWorkspace,
  type RouteSession,
  describeRouteError,
  describeWorkspaceCreateError,
  downloadWorkspaceJson,
  folderNameFromPath,
  getSessionStatus,
  isActiveSessionStatus,
  isTransientStartupError,
  mapDesktopWorkspace,
  mergeRouteWorkspaces,
  orderRouteWorkspaces,
  toSessionGroups,
  workspaceExportFilename,
  workspaceLabel,
} from "@/react-app/shell/route-workspaces";
import { useLocal } from "@/react-app/kernel/local-provider";
import {
  migrateLegacyAgentChoice,
  readSessionAgentChoice,
  setSessionAgentChoice,
  useSessionAgentChoices,
} from "@/react-app/kernel/session-agent-store";
import { rememberModelVariant } from "@/react-app/kernel/model-config";
import {
  clearSessionModelChoice,
  readSessionChoices,
  resolveSessionModelChoice,
  setSessionModelChoice,
  setSessionVariantChoice,
  useSessionModelChoices,
} from "@/react-app/kernel/session-model-store";
import { usePlatform } from "@/react-app/kernel/platform";
import { SessionPage, type OpenSessionTab } from "@/react-app/domains/session/chat/session-page";
import { computerUseChatKind } from "@/react-app/domains/session/chat/windows-computer-use";
import { promptSuggestionsStore } from "@/react-app/domains/session/surface/prompt-suggestions-store";
import {
  isDesktopModelBlocked,
  isDesktopProviderBlocked,
  isProviderHiddenFromConnectUi,
} from "@/app/cloud/desktop-app-restrictions";
import {
  useCheckDesktopRestriction,
  useDesktopAllowedModels,
} from "@/react-app/domains/cloud/desktop-config-provider";
import { useRestrictionNotice } from "@/react-app/domains/cloud/restriction-notice-provider";
import { ReactSessionRuntime } from "@/react-app/domains/session/sync/runtime-sync";
import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store";
import {
  applySessionRevert,
  snapshotKey,
  transcriptKey,
} from "@/react-app/domains/session/sync/session-sync";
import { hasHyperFramesTurn, prepareHyperFramesHistorySync } from "@/react-app/domains/session/sync/hyperframes-history-sync";
import { sessionHistoryKey, type SessionHistoryData } from "@/react-app/domains/session/sync/session-history";
import type { JuggleWorkSessionSnapshot } from "@/app/lib/jugglework-server";
import type { UIMessage } from "ai";
import { useModelBehavior } from "@/react-app/domains/session/surface/use-model-behavior";
import { useSessionFindStore } from "@/react-app/domains/session/surface/find-store";
import { useModelPicker } from "@/react-app/domains/session/modals/use-model-picker";
import { CreateRemoteWorkspaceModal } from "@/react-app/domains/workspace/create-remote-workspace-modal";
import { CreateWorkspaceModal } from "@/react-app/domains/workspace/create-workspace-modal";
import { MotionWorkshop } from "./motion-workshop";
import type { ShotTarget } from "../domains/session/panel/storyboard-import";
import type { MotionComposition } from "@/app/lib/jugglework-server";
import { hyperFramesToken } from "../domains/session/surface/composer/capability-tags";
import { MotionWorkshopPage } from "./motion-workshop-page";
import { useDesktopPluginAvailability } from "./desktop-plugin-catalog";
import { MotionReferenceCreateDialog } from "./motion-reference-review";
import { createPortal } from "react-dom";
import { MotionHandoffContext, type MotionHandoff, type MotionSource } from "@/components/chat/motion-handoff";
import type { LocalWorkspaceCreateInput, MotionReferenceSelection } from "@/app/lib/local-workspace-create";
import type {
  CreateWorkspaceOptions,
  CreateWorkspaceScreen,
} from "@/react-app/domains/workspace/types";
import { isManagedModelSubmissionReady } from "@/react-app/domains/connections/provider-auth/cloud-provider-readiness";
import { managedProviderConfirmationCurrent, useManagedProviderEpoch } from "@/app/lib/managed-provider-scope";
import { isManagedProvider } from "@jugglework/types/provider-credentials";
import { useSessionProviderAuth } from "@/react-app/domains/connections/provider-auth/use-session-provider-auth";
import {
  disabledProvidersFromConfig,
  updateManagedDisabledProviders,
} from "@/react-app/domains/connections/managed-engine-config";
import { useSessionMcpMaintenance } from "@/react-app/domains/connections/use-session-mcp-maintenance";
import { useCloudMcpSubmitReadiness } from "@/react-app/domains/connections/use-cloud-mcp-submit-readiness";
import { useRemoteAccessRestart } from "@/react-app/domains/workspace/remote-access-restart";
import { RenameWorkspaceModal } from "@/react-app/domains/workspace/rename-workspace-modal";
import { useRemoteWorkspaceConnectionEditor } from "@/react-app/domains/workspace/use-remote-workspace-connection-editor";
import { useDenAuth } from "@/react-app/domains/cloud/den-auth-provider";
import {
  diagnoseRemoteWorkspaceTaskLoadFailure,
  getRemoteWorkspaceConnectionKey,
  testRemoteWorkspaceConnection,
} from "@/react-app/domains/workspace/remote-workspace-diagnostics";
import { useShareWorkspaceState } from "@/react-app/domains/workspace/share-workspace-state";
import { ModelPickerModal } from "@/react-app/domains/session/modals/model-picker-modal";
import { CommandPalette, type PaletteItem, type SessionGroupOption } from "./command-palette";
import { buildCommandPaletteSessions } from "./command-palette-sessions";
import { SessionSearchDialog } from "./session-search-dialog";
import type { SessionMessageFetcher } from "@/react-app/domains/session/search/session-search";
import { useBootState } from "./boot-state";
import {
  forgetWorkspaceMemory,
  readLastSessionFor,
  readWorkspaceOrderIds,
  writeActiveWorkspaceId,
  writeLastSessionFor,
  writeWorkspaceProjectDimension,
  writeWorkspaceOrderIds,
} from "./session-memory";
import {
  publishInspectorSlice,
  recordInspectorEvent,
} from "../../app/lib/app-inspector";
import { saveSessionDraft } from "@/react-app/domains/session/sync/draft-store";
import { useControlAction, type JuggleWorkControlAction } from "./control/control-provider";
import { useReactRenderWatchdog } from "./react-render-watchdog";

import { readDenSettings } from "@/app/lib/den";
import { denSessionUpdatedEvent, denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { useWorkbenchStore } from "@/react-app/domains/session/chat/workbench-store";
import { isOrdinaryWorkspace } from "@/app/lib/workspace-visibility";

import { filterProviderList } from "@/app/utils/providers";
import { ensureDesktopLocalJuggleWorkConnection } from "./desktop-local-jugglework";
import { manualSessionCreation, manualSessionCreationKey } from "./manual-session-creation";
import { queueGameBinding } from "../domains/session/chat/game-session-bindings";
import { useManualSessionPending } from "./use-manual-session-pending";
import { useReloadCoordinator } from "./reload-coordinator";
import { useShellConfig } from "./shell-config";
import { useShellShortcuts } from "./use-shell-shortcuts";
import { useEngineReload } from "./use-engine-reload";
import { useSessionGroupSync } from "./use-session-group-sync";
import { useWorkspaceRouteState } from "./use-workspace-route-state";
import { serializeWorkspaceActivation } from "./workspace-activation-coordinator";
import { useRegisterWorkspaceShellActions } from "./workspace-shell-actions";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { generationDraftAvailableInCache, mediaModelQueryScope } from "@/react-app/domains/connections/media-model-queries";
import { useSessionControlActions } from "@/react-app/domains/session/control/session-control-actions";
import { sessionSettingsNavigation, mergeWorkspaceRouteSession, workspaceAppsRoute, workspaceChatRoute, workspaceReviewsRoute, workspaceSessionRoute } from "./workspace-routes";
import { WorkspaceProvider } from "./workspace-provider";
import { SessionSurfaceVisibilityProvider } from "@/react-app/domains/session/session-surface-visibility";
import type { OpenTarget } from "@/react-app/domains/session/artifacts/open-target";
import { SettingsSurface } from "./settings-route";
import {
  useHostMarketplaceExecutionTarget,
  useHostMarketplacePlugins,
} from "@/react-app/domains/settings/state/host-marketplace-plugins-provider";
import {
  ensureProviderListQuery,
  getConnectedProviderItems,
  getProviderSource,
  usePickerProviderItems,
  isModelAvailableInConnectedProviders,
  refreshProviderListQueries,
  resolveConnectedProviderModel,
  useProviderListQuery,
} from "@/react-app/infra/provider-list-query";


function describeTaskCreateError(error: unknown) {
  const message = describeRouteError(error);
  const lower = message.toLowerCase();
  if (
    lower.includes("failed to fetch") ||
    lower.includes("connection") ||
    lower.includes("fetch failed") ||
    lower.includes("econnrefused") ||
    lower.includes("connection lost") ||
    lower.includes("internal_error") ||
    lower.includes("unexpected server error")
  ) {
    return "OpenCode is unavailable for this workspace. Retry once it restarts, or restart JuggleWork if the problem continues.";
  }
  return message;
}

function taskCreateUnavailableToastId(workspaceId: string) {
  return `opencode-unavailable:${workspaceId}`;
}

const EVAL_UNAVAILABLE_PROVIDER_ID = "eval-unavailable-provider";
const UNAVAILABLE_MODEL_AUTO_OPEN_DELAY_MS = 800;

function nextEvalUnavailableModel(current: ModelRef | null | undefined) {
  return {
    providerID: EVAL_UNAVAILABLE_PROVIDER_ID,
    modelID: current?.providerID === EVAL_UNAVAILABLE_PROVIDER_ID && current.modelID === "eval-unavailable-model-a"
      ? "eval-unavailable-model-b"
      : "eval-unavailable-model-a",
  } satisfies ModelRef;
}

// All workspace-scoped server URLs/clients/tokens come from
// `resolveWorkspaceEndpoint` in apps/app/src/app/lib/workspace-endpoint.ts.
// Don't compose `<baseUrl>/workspace/<id>` here.


export type SessionRouteProps = {
  motionHost?: HTMLDivElement | null;
  routeWorkspaceId?: string;
  routeSessionId?: string | null;
  /** Host-owned frame and selection; suppress automatic browser redirects. */
  embedded?: boolean;
  /** The host must feed the new target back through the route props. */
  onSessionTargetChange?: (workspaceId: string, sessionId: string | null) => void;
  /**
   * 会话面当前是否可见。工作台外壳里会话页与设置/聊天/应用页同时常驻挂载、
   * 靠 display:none 互切；隐藏时它内部的模型选择器不应响应全局打开事件，
   * 否则会出现多个一模一样的弹窗叠开、要关多次的问题。默认 true。
   */
  surfaceVisible?: boolean;
};

export function SessionRoute(props: SessionRouteProps = {}) {
  const navigate = useNavigate();
  const location = useLocation();
  const platform = usePlatform();
  const denAuth = useDenAuth();
  const { config: shellConfig } = useShellConfig();
  const local = useLocal();
  const reloadCoordinator = useReloadCoordinator();
  const checkDesktopRestriction = useCheckDesktopRestriction();
  const allowedModels = useDesktopAllowedModels();
  const restrictionNotice = useRestrictionNotice();
  const [juggleworkServerHostInfoState, setJuggleWorkServerHostInfoState] = useState<JuggleWorkServerInfo | null>(null);
  const [juggleworkServerSettingsVersion, setJuggleWorkServerSettingsVersion] = useState(0);
  const [activatingWorkspaceId, setActivatingWorkspaceId] = useState<string | null>(null);
  const [workspaceActivationErrorId, setWorkspaceActivationErrorId] = useState<string | null>(null);
  const workspaceActivationGenerationRef = useRef(0);
  const workspaceNavigationGenerationRef = useRef(0);
  const activeRouteContextRef = useRef("");
  const [developerMode, setDeveloperMode] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem("jugglework.developerMode") === "1";
  });
  const {
    navigateToWorkspaceSession,
    routeWorkspaceId,
    selectedSessionId,
    loading,
    effectiveLoading,
    client,
    baseUrl,
    token,
    workspaces,
    setWorkspaces,
    workspacesRef,
    workspaceOrderIds,
    setWorkspaceOrderIds,
    workspaceOrderIdsRef,
    sessionsByWorkspaceId,
    setSessionsByWorkspaceId,
    sessionsByWorkspaceIdRef,
    errorsByWorkspaceId,
    setErrorsByWorkspaceId,
    workspaceConnectionOverrides,
    setWorkspaceConnectionOverrides,
    routeError,
    setRouteError,
    legacySelectedWorkspaceId,
    setLegacySelectedWorkspaceId,
    retryingWorkspaceIds,
    setRetryingWorkspaceIds,
    startupRetryTimerRef,
    selectedWorkspaceId,
    selectedWorkspace,
    selectedWorkspaceRoot,
    selectedWorkspaceEndpoint,
    selectedWorkspaceServerToken,
    opencodeBaseUrl,
    opencodeClient,
    selectedWorkspaceIsLoading,
    selectedWorkspaceError,
    routeNotFoundMessage,
    endpointForWorkspace,
    refreshRouteState,
    loadWorkspaceSessionsInBackground,
    rememberPendingCreatedSession,
    handleRuntimeSessionCreated,
    handleRuntimeSessionDeleted,
    handleRemoteWorkspaceConnectionSaved,
    runRemoteWorkspaceConnectionCheck,
  } = useWorkspaceRouteState({
    developerMode,
    routeWorkspaceId: props.routeWorkspaceId,
    routeSessionId: props.routeSessionId,
    embedded: props.embedded,
    onSessionTargetChange: props.onSessionTargetChange,
    onServerSettingsChanged: () => setJuggleWorkServerSettingsVersion((value) => value + 1),
    onHostInfo: setJuggleWorkServerHostInfoState,
  });
  const { snapshot: petState } = useDesktopPet();
  const hostMarketplace = useHostMarketplacePlugins();
  const hostMarketplaceExecutionTarget = useMemo(() => selectedWorkspaceEndpoint && selectedWorkspace ? ({
    client: selectedWorkspaceEndpoint.client,
    token: selectedWorkspaceEndpoint.token,
    hostToken: selectedWorkspaceEndpoint.hostToken,
    workspaceType: selectedWorkspace.workspaceType,
    remoteType: selectedWorkspace.remoteType,
  }) : null, [selectedWorkspace, selectedWorkspaceEndpoint]);
  useHostMarketplaceExecutionTarget(hostMarketplaceExecutionTarget);
  activeRouteContextRef.current = `${selectedWorkspaceId ?? ""}:${selectedSessionId ?? ""}`;
  // 会话级模型：每个会话可以固定自己的模型/推理档位，没有单独选过的会话才回落到
  // 全局默认模型。这样在一个会话里换模型不会波及其他会话。
  const sessionModelChoices = useSessionModelChoices(selectedWorkspaceId);
  const sessionModelRevisionRef = useRef<Record<string, number>>({});
  const sessionModelEventCursorRef = useRef<Record<string, number>>({});
  const sessionModelMutationGenerationRef = useRef<Record<string, number>>({});
  const pendingSessionModelMutationsRef = useRef(new Set<string>());
  const sessionModelMutationChainsRef = useRef(new Map<string, Promise<void>>());
  const sessionAgentChoices = useSessionAgentChoices(selectedWorkspaceId);
  /**
   * 解析某个会话实际生效的模型与推理档位
   * @param sessionId 会话 id，null 表示还没有选中会话
   * @returns 该会话生效的模型与推理档位
   */
  const resolveModelForSession = useCallback(
    (sessionId: string | null) => resolveSessionModelChoice({
      choices: sessionModelChoices,
      sessionId,
      defaultModel: local.prefs.defaultModel,
      defaultVariant: local.prefs.modelVariant ?? null,
    }),
    [local.prefs.defaultModel, local.prefs.modelVariant, sessionModelChoices],
  );
  const { model: activeModel, variant: activeModelVariant } = useMemo(
    () => resolveModelForSession(selectedSessionId),
    [resolveModelForSession, selectedSessionId],
  );
  const sessionModelKey = useCallback((workspaceId: string, sessionId: string) => `${workspaceId}\u0000${sessionId}`, []);
  const applyAuthoritativeModelPreference = useCallback((workspaceId: string, item: JuggleWorkSessionModelPreference, allowEqual = false) => {
    const key = sessionModelKey(workspaceId, item.sessionId);
    const currentRevision = sessionModelRevisionRef.current[key] ?? -1;
    if (currentRevision > item.revision || (!allowEqual && currentRevision === item.revision)) return false;
    sessionModelRevisionRef.current[key] = item.revision;
    if (item.mode === "explicit" && item.model) setSessionModelChoice(workspaceId, item.sessionId, item.model);
    else clearSessionModelChoice(workspaceId, item.sessionId);
    return true;
  }, [sessionModelKey]);
  const beginSessionModelMutation = useCallback((workspaceId: string, sessionId: string) => {
    const key = sessionModelKey(workspaceId, sessionId);
    const generation = (sessionModelMutationGenerationRef.current[key] ?? 0) + 1;
    sessionModelMutationGenerationRef.current[key] = generation;
    pendingSessionModelMutationsRef.current.add(key);
    return { key, generation };
  }, [sessionModelKey]);
  const reconcileSessionModelMutation = useCallback(async (
    endpoint: NonNullable<typeof selectedWorkspaceEndpoint>,
    workspaceId: string,
    sessionId: string,
    key: string,
    generation: number,
  ) => {
    try {
      const { item } = await endpoint.client.getSessionModelPreference(endpoint.workspaceId, sessionId);
      if (sessionModelMutationGenerationRef.current[key] === generation) {
        applyAuthoritativeModelPreference(workspaceId, item, true);
      }
    } catch {
      // The next successful poll or session read will reconcile the optimistic choice.
    } finally {
      if (sessionModelMutationGenerationRef.current[key] === generation) pendingSessionModelMutationsRef.current.delete(key);
    }
  }, [applyAuthoritativeModelPreference, selectedWorkspaceEndpoint]);
  const persistSessionModelPreference = useCallback((
    endpoint: NonNullable<typeof selectedWorkspaceEndpoint>,
    workspaceId: string,
    sessionId: string,
    preference: { mode: "auto"; model: null } | { mode: "explicit"; model: ModelRef },
  ) => {
    const mutation = beginSessionModelMutation(workspaceId, sessionId);
    const previous = sessionModelMutationChainsRef.current.get(mutation.key) ?? Promise.resolve();
    let current: Promise<void>;
    current = previous.catch(() => {}).then(async () => {
      try {
        const { item } = await endpoint.client.putSessionModelPreference(endpoint.workspaceId, sessionId, {
          ...preference,
          expectedRevision: sessionModelRevisionRef.current[mutation.key] ?? 0,
        });
        sessionModelRevisionRef.current[mutation.key] = Math.max(sessionModelRevisionRef.current[mutation.key] ?? -1, item.revision);
        if (sessionModelMutationGenerationRef.current[mutation.key] === mutation.generation) {
          applyAuthoritativeModelPreference(workspaceId, item, true);
          pendingSessionModelMutationsRef.current.delete(mutation.key);
        }
      } catch {
        await reconcileSessionModelMutation(endpoint, workspaceId, sessionId, mutation.key, mutation.generation);
      }
    }).finally(() => {
      if (sessionModelMutationChainsRef.current.get(mutation.key) === current) {
        sessionModelMutationChainsRef.current.delete(mutation.key);
      }
    });
    sessionModelMutationChainsRef.current.set(mutation.key, current);
  }, [applyAuthoritativeModelPreference, beginSessionModelMutation, reconcileSessionModelMutation, selectedWorkspaceEndpoint]);
  // Existing sessions write only their revisioned preference. The global
  // default is a fallback for creating sessions, not a synchronization channel.
  const applyModelSelection = useCallback((next: ModelRef, sessionId: string | null) => {
    if (sessionId && selectedWorkspaceId) {
      setSessionModelChoice(selectedWorkspaceId, sessionId, next);
      const endpoint = selectedWorkspaceEndpoint;
      if (endpoint) persistSessionModelPreference(endpoint, selectedWorkspaceId, sessionId, { mode: "explicit", model: next });
      return;
    }
    local.setPrefs((previous) => ({
      ...previous,
      defaultModel: next,
      modelVariant:
        previous.defaultModel?.providerID === next.providerID &&
        previous.defaultModel.modelID === next.modelID
          ? previous.modelVariant
          : null,
    }));
  }, [local.setPrefs, persistSessionModelPreference, selectedWorkspaceEndpoint, selectedWorkspaceId]);

  useEffect(() => {
    const endpoint = selectedWorkspaceEndpoint;
    if (!endpoint || !selectedWorkspaceId || !selectedSessionId) return;
    let cancelled = false;
    const controller = new AbortController();
    const sessionId = selectedSessionId;
    const key = sessionModelKey(selectedWorkspaceId, sessionId);
    const generation = sessionModelMutationGenerationRef.current[key] ?? 0;
    void endpoint.client.getSessionModelPreference(endpoint.workspaceId, sessionId, { signal: controller.signal }).then(async ({ item }) => {
      if (cancelled) return;
      if (item.mode === "auto" && !pendingSessionModelMutationsRef.current.has(key) &&
        sessionModelReadIsCurrent(sessionModelMutationGenerationRef.current[key], generation)) {
        // Publish the actual Desktop choice once, so snapshots and mobile use
        // the same session authority even before the first explicit selection.
        const legacy = sessionModelSeed(item, readSessionChoices(selectedWorkspaceId)[sessionId]?.model, local.prefs.defaultModel);
        if (legacy) {
          try {
            const migrated = await endpoint.client.putSessionModelPreference(endpoint.workspaceId, sessionId, { mode: "explicit", model: legacy, expectedRevision: item.revision }, { signal: controller.signal });
            if (!cancelled) item = migrated.item;
          } catch {
            const current = await endpoint.client.getSessionModelPreference(endpoint.workspaceId, sessionId, { signal: controller.signal });
            if (!cancelled) item = current.item;
          }
        }
      }
      if (cancelled || pendingSessionModelMutationsRef.current.has(key) || !sessionModelReadIsCurrent(sessionModelMutationGenerationRef.current[key], generation)) return;
      applyAuthoritativeModelPreference(selectedWorkspaceId, item);
    }).catch(() => {});
    return () => { cancelled = true; controller.abort(); };
  }, [applyAuthoritativeModelPreference, local.prefs.defaultModel, selectedSessionId, selectedWorkspaceEndpoint, selectedWorkspaceId, sessionModelKey]);

  useEffect(() => {
    const endpoint = selectedWorkspaceEndpoint;
    if (!endpoint || !selectedWorkspaceId) return;
    let cancelled = false;
    const controller = new AbortController();
    let timer: number | null = null;
    const poll = async () => {
      try {
        const response = await endpoint.client.listSessionModelEvents(endpoint.workspaceId, sessionModelEventCursorRef.current[selectedWorkspaceId] ?? 0, { signal: controller.signal });
        if (cancelled) return;
        sessionModelEventCursorRef.current[selectedWorkspaceId] = response.cursor;
        for (const item of response.items) {
          if (pendingSessionModelMutationsRef.current.has(sessionModelKey(selectedWorkspaceId, item.sessionId))) continue;
          applyAuthoritativeModelPreference(selectedWorkspaceId, item);
        }
      } catch {
        // Keep the cursor unchanged so the next poll retries the same range.
      } finally {
        if (!cancelled) timer = window.setTimeout(() => void poll(), 1_000);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      controller.abort();
      if (timer !== null) window.clearTimeout(timer);
      delete sessionModelEventCursorRef.current[selectedWorkspaceId];
    };
  }, [applyAuthoritativeModelPreference, selectedWorkspaceEndpoint, selectedWorkspaceId, sessionModelKey]);
  const applyModelVariantSelection = useCallback((value: string | null, sessionId: string | null) => {
    const targetModel = resolveModelForSession(sessionId).model;
    if (sessionId && selectedWorkspaceId) {
      setSessionVariantChoice(selectedWorkspaceId, sessionId, value);
    }
    local.setPrefs((previous) => rememberModelVariant(previous, targetModel, value));
  }, [local.setPrefs, resolveModelForSession, selectedWorkspaceId]);
  const cloudMcpProviderModel = useMemo(() => activeModel
    ? {
        provider: activeModel.providerID,
        model: activeModel.modelID,
      }
    : undefined, [activeModel?.modelID, activeModel?.providerID]);
  const sessionMcpMaintenance = useSessionMcpMaintenance({
    cloudSignedIn: denAuth.isSignedIn,
    client: selectedWorkspaceEndpoint?.client ?? null,
    workspaceId: selectedWorkspaceEndpoint?.workspaceId ?? null,
    opencodeClient,
    directory: selectedWorkspaceRoot,
    engineReloadBusy: reloadCoordinator.reloadBusy,
  });
  const waitForSessionMcpResumeMaintenance = sessionMcpMaintenance.waitForResumeMaintenance;
  const {
    state: cloudMcpSubmissionState,
    submit: submitWithCloudMcpReadiness,
    reportFailure: reportCloudMcpSubmissionFailure,
  } = useCloudMcpSubmitReadiness({
    cloudAuthStatus: denAuth.status,
    client: selectedWorkspaceEndpoint?.client ?? null,
    workspaceId: selectedWorkspaceEndpoint?.workspaceId ?? null,
    providerModel: cloudMcpProviderModel,
  });
  // The former global preference belongs only to the session open at upgrade
  // time. Clear it after migration so other and newly created sessions default
  // to the engine agent instead of inheriting Plan (#2101).
  const legacySelectedAgent = local.prefs.selectedAgent;
  useEffect(() => {
    if (!legacySelectedAgent || loading) return;
    if (selectedWorkspaceId && selectedSessionId) {
      migrateLegacyAgentChoice(selectedWorkspaceId, selectedSessionId, legacySelectedAgent);
    }
    local.setPrefs((previous) => ({ ...previous, selectedAgent: null }));
  }, [legacySelectedAgent, loading, local.setPrefs, selectedSessionId, selectedWorkspaceId]);
  const resolveAgentForSession = useCallback(
    (sessionId: string | null): string | null => {
      if (!sessionId) return null;
      return Object.prototype.hasOwnProperty.call(sessionAgentChoices, sessionId)
        ? sessionAgentChoices[sessionId]
        : null;
    },
    [sessionAgentChoices],
  );
  const selectedAgent = resolveAgentForSession(selectedSessionId);
  const setSelectedAgent = useCallback(
    (agent: string | null, sessionId = selectedSessionId) => {
      if (!sessionId) return;
      setSessionAgentChoice(selectedWorkspaceId, sessionId, agent);
    },
    [selectedSessionId, selectedWorkspaceId],
  );
  // One-way latch for "a refreshRouteState is currently running"; prevents
  // overlapping route refreshes from queueing up when the user clicks fast.
  const [createWorkspaceOpen, setCreateWorkspaceOpen] = useState(false);
  const [handoff, setHandoff] = useState<(MotionHandoff & MotionSource) | null>(null);
  const [motionTemplate, setMotionTemplate] = useState<string>();
  const [motionReference, setMotionReference] = useState<MotionReferenceSelection>();
  const [createWorkspaceInitialScreen, setCreateWorkspaceInitialScreen] =
    useState<CreateWorkspaceScreen>("chooser");
  const [createWorkspaceBusy, setCreateWorkspaceBusy] = useState(false);
  const [createWorkspaceError, setCreateWorkspaceError] = useState<string | null>(null);
  const [createWorkspaceRemoteBusy, setCreateWorkspaceRemoteBusy] = useState(false);
  const [createWorkspaceRemoteError, setCreateWorkspaceRemoteError] = useState<string | null>(null);
  const [renameWorkspaceId, setRenameWorkspaceId] = useState<string | null>(null);
  const [renameWorkspaceTitle, setRenameWorkspaceTitle] = useState("");
  const [renameWorkspaceBusy, setRenameWorkspaceBusy] = useState(false);
  const [paletteAccessibleTargets, setPaletteAccessibleTargets] = useState<OpenTarget[]>([]);
  const [providers, setProviders] = useState<ProviderListItem[]>([]);
  const [providerDefaults, setProviderDefaults] = useState<Record<string, string>>({});
  const [providerConnectedIds, setProviderConnectedIds] = useState<string[]>([]);
  const [disabledProviderIds, setDisabledProviderIds] = useState<string[]>([]);
  // Bump to re-filter provider list when den session changes (sign-in/out)
  const [denSessionVersion, setDenSessionVersion] = useState(0);
  useEffect(() => {
    const handler = () => setDenSessionVersion((v) => v + 1);
    window.addEventListener(denSessionUpdatedEvent, handler);
    window.addEventListener(denSettingsChangedEvent, handler);
    return () => {
      window.removeEventListener(denSessionUpdatedEvent, handler);
      window.removeEventListener(denSettingsChangedEvent, handler);
    };
  }, []);

  // Provider IDs that were just added — used to highlight them as
  useEffect(() => {
    setPaletteAccessibleTargets([]);
  }, [selectedSessionId, selectedWorkspaceId]);

  // Provider catalog cache. Used to compute the reasoning/thinking variant
  // options for whichever model is currently selected so the composer's
  // behavior pill actually shows its options (bug: was empty before).

  const juggleworkServerSettings = useMemo(
    () => readJuggleWorkServerSettings(),
    [juggleworkServerSettingsVersion],
  );

  const activeReloadBlockingSessions = useMemo(
    () =>
      Object.entries(sessionsByWorkspaceId).flatMap(([workspaceId, sessions]) =>
        sessions.flatMap((session) => {
          if (!isActiveSessionStatus(getSessionStatus(session))) return [];
          const id = String(session?.id ?? "");
          if (!id) return [];
          return [{
            workspaceId,
            id,
            title:
              String(session?.title ?? session?.slug ?? session?.id ?? "").trim() ||
              t("session.untitled"),
          }];
        })),
    [sessionsByWorkspaceId],
  );
  const activeSelectedWorkspaceSessionIds = useMemo(
    () =>
      (sessionsByWorkspaceId[selectedWorkspaceId] ?? []).flatMap((session) => {
        if (!isActiveSessionStatus(getSessionStatus(session))) return [];
        const id = String(session?.id ?? "").trim();
        return id ? [id] : [];
      }),
    [selectedWorkspaceId, sessionsByWorkspaceId],
  );
  const splitRuntimeSessionId = useWorkbenchStore((state) =>
    !props.embedded && state.workspaceId === selectedWorkspaceId ? state.splitSessionId : null,
  );
  const paletteSessionId = useWorkbenchStore((state) =>
    !props.embedded && state.workspaceId === selectedWorkspaceId && state.focusedPane === "secondary" && state.splitSessionId
      ? state.splitSessionId
      : selectedSessionId,
  );
  const trackedSelectedWorkspaceSessionIds = useMemo(
    () => Array.from(new Set([
      ...activeSelectedWorkspaceSessionIds,
      ...(splitRuntimeSessionId ? [splitRuntimeSessionId] : []),
    ])),
    [activeSelectedWorkspaceSessionIds, splitRuntimeSessionId],
  );

  const remoteAccessRestart = useRemoteAccessRestart({
    isEnabled: () => juggleworkServerSettings.remoteAccessEnabled === true,
    onHostInfo: setJuggleWorkServerHostInfoState,
    onSettingsChanged: () => setJuggleWorkServerSettingsVersion((value) => value + 1),
  });

  const { engineReloadVersion, routeEngineInfo, reloadWorkspaceEngineFromUi } = useEngineReload({
    client,
    workspaceId: selectedWorkspaceId,
    workspace: selectedWorkspace,
    endpointForWorkspace,
    activeReloadBlockingSessions,
    onError: setRouteError,
    refreshRouteState,
  });

  const environmentRuntimeKey = useMemo(
    () => buildJuggleWorkEnvRuntimeKey({
      baseUrl: client?.baseUrl ?? null,
      pid: juggleworkServerHostInfoState?.pid ?? null,
      port: juggleworkServerHostInfoState?.port ?? null,
    }),
    [client?.baseUrl, juggleworkServerHostInfoState?.pid, juggleworkServerHostInfoState?.port],
  );

  const handleApplyEnvironmentChanges = useCallback(async () => {
    if (!isDesktopRuntime()) {
      throw new Error(t("settings.environment.apply_unavailable"));
    }
    if (activeReloadBlockingSessions.length > 0) {
      throw new Error(t("settings.environment.apply_blocked_active_tasks"));
    }
    if (!selectedWorkspaceRoot) {
      throw new Error(t("settings.environment.apply_no_local_workspace"));
    }
    const reloaded = await reloadWorkspaceEngineFromUi();
    if (!reloaded) {
      throw new Error(t("app.error_connect_first"));
    }
  }, [activeReloadBlockingSessions.length, reloadWorkspaceEngineFromUi, selectedWorkspaceRoot]);

  const shareWorkspaceState = useShareWorkspaceState({
    workspaces,
    juggleworkServerHostInfo: juggleworkServerHostInfoState,
    juggleworkServerSettings,
    engineInfo: routeEngineInfo,
    exportWorkspaceBusy: false,
    openLink: (url) => platform.openLink(url),
    workspaceLabel,
  });


  const remoteWorkspaceConnectionEditor = useRemoteWorkspaceConnectionEditor({
    workspaces,
    onSaved: handleRemoteWorkspaceConnectionSaved,
  });


  const workspaceSessionGroups = useMemo(
    () => toSessionGroups(workspaces, sessionsByWorkspaceId, errorsByWorkspaceId, new Set(retryingWorkspaceIds)),
    [errorsByWorkspaceId, retryingWorkspaceIds, sessionsByWorkspaceId, workspaces],
  );
  const sidebarActiveWorkspaceId = useMemo(() => {
    const sessionId = selectedSessionId?.trim() ?? "";
    if (sessionId) {
      const owner = workspaceSessionGroups.find((group) =>
        group.sessions.some((session) => session?.id === sessionId),
      );
      if (owner?.workspace.id) return owner.workspace.id;
    }
    return selectedWorkspaceId;
  }, [selectedSessionId, selectedWorkspaceId, workspaceSessionGroups]);
  const refreshWorkspaceGroups = useSessionGroupSync({ workspaces, selectedWorkspaceId, endpointForWorkspace });
  const selectedWorkspaceGroupState = sessionManagementStore((state) => (
    selectedWorkspaceId ? state.groupsByWorkspace[selectedWorkspaceId] : undefined
  ));
  const assignSessionToGroup = sessionManagementStore((state) => state.assignGroup);
  const seedWorkspaceActivitySessions = useSessionActivityStore((state) => state.seedWorkspaceSessions);
  const sessionActivityByWorkspaceId = useSessionActivityStore((state) => state.statusesByWorkspaceId);
  const [coordinatorSessionIdsByWorkspace, setCoordinatorSessionIdsByWorkspace] = useState<Record<string, string[]>>({});
  const [coordinatorCheckingIdsByWorkspace, setCoordinatorCheckingIdsByWorkspace] = useState<Record<string, string[]>>({});
  const [coordinatorProbeSessionIdsByWorkspace, setCoordinatorProbeSessionIdsByWorkspace] = useState<Record<string, string[]>>({});

  useEffect(() => {
    for (const group of workspaceSessionGroups) {
      seedWorkspaceActivitySessions(group.workspace.id, group.sessions);
      const serverId = workspaceServerId(group.workspace);
      if (serverId && serverId !== group.workspace.id) {
        seedWorkspaceActivitySessions(serverId, group.sessions);
      }
    }
  }, [seedWorkspaceActivitySessions, workspaceSessionGroups]);

  const activitySessionIdsByWorkspace = useMemo(() => {
    const next: Record<string, string[]> = {};
    for (const group of workspaceSessionGroups) {
      const serverId = workspaceServerId(group.workspace);
      const workspaceStatuses = {
        ...(sessionActivityByWorkspaceId[group.workspace.id] ?? {}),
        ...(serverId ? sessionActivityByWorkspaceId[serverId] ?? {} : {}),
      };
      const sessionIds = Object.entries(workspaceStatuses)
        .filter(([, status]) => isActiveWorkSessionStatus(status))
        .map(([sessionId]) => sessionId)
        .sort();
      if (sessionIds.length > 0) next[group.workspace.id] = sessionIds;
    }
    return next;
  }, [sessionActivityByWorkspaceId, workspaceSessionGroups]);
  const activityTrackedWorkspaceIds = useMemo(
    () => Object.keys(activitySessionIdsByWorkspace).sort(),
    [activitySessionIdsByWorkspace],
  );

  useEffect(() => {
    if (activityTrackedWorkspaceIds.length === 0) return;
    setCoordinatorProbeSessionIdsByWorkspace((current) => {
      let changed = false;
      const next = { ...current };
      for (const workspaceId of activityTrackedWorkspaceIds) {
        const sessionIds = Array.from(new Set([
          ...(current[workspaceId] ?? []),
          ...(activitySessionIdsByWorkspace[workspaceId] ?? []),
        ])).sort();
        const previous = current[workspaceId] ?? [];
        if (sessionIds.length === previous.length && sessionIds.every((id, index) => id === previous[index])) {
          continue;
        }
        changed = true;
        next[workspaceId] = sessionIds;
      }
      return changed ? next : current;
    });
  }, [activitySessionIdsByWorkspace, activityTrackedWorkspaceIds]);

  const coordinatorTrackedWorkspaceIds = useMemo(() => {
    const ids = new Set(activityTrackedWorkspaceIds);
    // Always probe the visible workspace. This breaks the circular dependency
    // where a missed runtime event prevented the sidebar from polling the
    // coordinator that could recover the missing running state.
    if (sidebarActiveWorkspaceId) ids.add(sidebarActiveWorkspaceId);
    if (petState?.visible) workspaces.forEach((workspace) => ids.add(workspace.id));
    for (const [workspaceId, sessionIds] of Object.entries(coordinatorProbeSessionIdsByWorkspace)) {
      if (sessionIds.length > 0) ids.add(workspaceId);
    }
    for (const [workspaceId, sessionIds] of Object.entries(coordinatorSessionIdsByWorkspace)) {
      if (sessionIds.length > 0) ids.add(workspaceId);
    }
    return [...ids].sort();
  }, [activityTrackedWorkspaceIds, coordinatorProbeSessionIdsByWorkspace, coordinatorSessionIdsByWorkspace, petState?.visible, sidebarActiveWorkspaceId, workspaces]);

  useEffect(() => {
    if (coordinatorTrackedWorkspaceIds.length === 0) return;
    let disposed = false;
    let timer: number | null = null;

    const poll = async () => {
      const results = await Promise.all(coordinatorTrackedWorkspaceIds.map(async (workspaceId) => {
        const workspace = workspaces.find((item) => item.id === workspaceId);
        const endpoint = workspace ? endpointForWorkspace(workspace) : null;
        if (!endpoint) return { workspaceId, sessionIds: null as string[] | null };
        const activityWorkspaceIds = Array.from(new Set([workspaceId, endpoint.workspaceId].filter(Boolean)));
        const activityRecords = useSessionActivityStore.getState().recordsByWorkspaceId;
        const observedRunGenerations = Object.fromEntries(activityWorkspaceIds.map((activityWorkspaceId) => [
          activityWorkspaceId,
          Object.fromEntries(Object.entries(activityRecords[activityWorkspaceId] ?? {})
            .filter(([, record]) => record.runActive)
            .map(([sessionId, record]) => [sessionId, record.runGeneration])),
        ]));
        try {
          const response = await endpoint.client.listActiveSessionRuns(endpoint.workspaceId);
          return {
            workspaceId,
            sessionIds: Array.from(new Set(response.items.map((run) => run.sessionId.trim()).filter(Boolean))).sort(),
            checkingSessionIds: response.items.filter((run) => run.checkingStatus === true).map((run) => run.sessionId).sort(),
            observedRunGenerations,
          };
        } catch {
          // Preserve the last authoritative receipt while the endpoint is
          // temporarily unreachable. Clearing it here would recreate the
          // false-completion flash this reconciliation is meant to prevent.
          return { workspaceId, sessionIds: null as string[] | null };
        }
      }));
      if (disposed) return;
      const activityStore = useSessionActivityStore.getState();
      for (const result of results) {
        const observedRunGenerations = "observedRunGenerations" in result
          ? result.observedRunGenerations
          : undefined;
        if (result.sessionIds === null || !observedRunGenerations) continue;
        for (const [activityWorkspaceId, generations] of Object.entries(observedRunGenerations)) {
          activityStore.reconcileCoordinatorRuns(activityWorkspaceId, result.sessionIds, generations);
        }
      }
      setCoordinatorSessionIdsByWorkspace((current) => {
        let changed = false;
        const next = { ...current };
        for (const result of results) {
          if (result.sessionIds === null) continue;
          const sessionIds = result.sessionIds;
          const previous = current[result.workspaceId] ?? [];
          if (
            previous.length === sessionIds.length &&
            previous.every((sessionId, index) => sessionId === sessionIds[index])
          ) continue;
          changed = true;
          if (sessionIds.length > 0) next[result.workspaceId] = sessionIds;
          else delete next[result.workspaceId];
        }
        return changed ? next : current;
      });
      setCoordinatorCheckingIdsByWorkspace((current) => {
        const next = { ...current };
        let changed = false;
        for (const result of results) {
          if (result.sessionIds === null) continue;
          const checking = result.checkingSessionIds ?? [];
          const previous = current[result.workspaceId] ?? [];
          if (previous.length === checking.length && previous.every((id, index) => id === checking[index])) continue;
          if (checking.length > 0) next[result.workspaceId] = checking;
          else delete next[result.workspaceId];
          changed = true;
        }
        return changed ? next : current;
      });
      setCoordinatorProbeSessionIdsByWorkspace((current) => {
        const next = { ...current };
        let changed = false;
        for (const result of results) {
          if (result.sessionIds === null) continue;
          const previous = current[result.workspaceId] ?? [];
          const reconciled = reconcileCoordinatorProbeSessionIds(previous, result.sessionIds);
          if (
            previous.length === reconciled.length &&
            previous.every((sessionId, index) => sessionId === reconciled[index])
          ) continue;
          changed = true;
          if (reconciled.length > 0) next[result.workspaceId] = reconciled;
          else delete next[result.workspaceId];
        }
        return changed ? next : current;
      });
      if (!disposed) timer = window.setTimeout(poll, 750);
    };

    void poll();
    return () => {
      disposed = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [coordinatorTrackedWorkspaceIds, endpointForWorkspace, workspaces]);

  const sidebarSessionStatusById = useMemo(() => {
    const next: Record<string, string> = {};
    for (const group of workspaceSessionGroups) {
      const serverId = workspaceServerId(group.workspace);
      const workspaceStatuses = {
        ...(sessionActivityByWorkspaceId[group.workspace.id] ?? {}),
        ...(serverId ? sessionActivityByWorkspaceId[serverId] ?? {} : {}),
      };
      const effectiveStatuses = overlayCoordinatorSessionRuns(
        workspaceStatuses,
        new Set([
          ...(coordinatorProbeSessionIdsByWorkspace[group.workspace.id] ?? []),
          ...(coordinatorSessionIdsByWorkspace[group.workspace.id] ?? []),
        ]),
        new Set(coordinatorCheckingIdsByWorkspace[group.workspace.id] ?? []),
      );
      for (const session of group.sessions) {
        const status = effectiveStatuses[session.id];
        if (status) next[session.id] = status;
      }
    }
    return next;
  }, [coordinatorProbeSessionIdsByWorkspace, coordinatorSessionIdsByWorkspace, coordinatorCheckingIdsByWorkspace, sessionActivityByWorkspaceId, workspaceSessionGroups]);

  const workspaceConnectionStateById = useMemo(() => {
    const next: Record<string, WorkspaceConnectionState> = { ...workspaceConnectionOverrides };
    for (const workspace of workspaces) {
      if (workspace.workspaceType !== "remote") continue;
      const error = errorsByWorkspaceId[workspace.id]?.trim();
      if (!error || next[workspace.id]?.status === "connecting") continue;
      next[workspace.id] ??= {
        status: "error",
        message: getWorkspaceTaskLoadErrorDisplay(workspace, error).message || error,
        checkedAt: null,
      };
    }
    return next;
  }, [errorsByWorkspaceId, workspaceConnectionOverrides, workspaces]);

  const providerListQuery = useProviderListQuery({
    client: opencodeClient,
    baseUrl: opencodeBaseUrl,
    directory: selectedWorkspaceRoot || undefined,
  });
  const { describeModel, modelVariantLabel, modelBehaviorOptions, modelVariantValue } =
    useModelBehavior({
      providerList: providerListQuery.data,
      defaultModel: activeModel,
      modelVariant: activeModelVariant,
    });
  const {
    store: sessionProviderAuthStore,
    snapshot: sessionProviderAuthSnapshot,
    cloudProviderSyncReady,
    cloudProviderList,
    refreshCloudProviderReadiness,
  } = useSessionProviderAuth({
    opencodeClient,
    opencodeBaseUrl,
    providers,
    providerDefaults,
    providerConnectedIds,
    disabledProviderIds,
    selectedWorkspace,
    selectedWorkspaceEndpoint,
    selectedWorkspaceRoot,
    selectedWorkspaceId,
    cloudSessionVersion: denSessionVersion,
    setProviders,
    setProviderDefaults,
    setProviderConnectedIds,
    setDisabledProviderIds,
  });
  const handleModelPickerOpen = useCallback(async () => {
    return Boolean(await refreshCloudProviderReadiness("model_picker_open"));
  }, [refreshCloudProviderReadiness]);
  const modelPicker = useModelPicker({
    client: opencodeClient,
    baseUrl: opencodeBaseUrl,
    workspaceRoot: selectedWorkspaceRoot,
    onOpen: handleModelPickerOpen,
    // 会话面被设置/聊天/应用/自动化页盖住时常驻隐藏，此时不响应全局
    // 模型选择器打开事件，避免多个 ModelPickerModal 叠着弹出。
    enabled: props.surfaceVisible ?? true,
  });
  // 触发模型选择器的那个面板对应的会话；null 表示落到当前选中的会话。
  const [modelPickerSessionId, setModelPickerSessionId] = useState<string | null>(null);
  const modelPickerTargetSessionId = modelPickerSessionId ?? selectedSessionId;
  const managedScopeEpoch = useManagedProviderEpoch();
  const selectableCloudProviders = usePickerProviderItems(cloudProviderList);
  const scopedProviderList = useMemo(() => cloudProviderList && ({
    ...cloudProviderList,
    all: selectableCloudProviders,
    connected: selectableCloudProviders.map((provider) => provider.id),
  }), [cloudProviderList, selectableCloudProviders]);
  const isManagedModel = useCallback((model: ModelRef) => isManagedProvider(model.providerID,
    providerListQuery.data?.all.find((provider) => provider.id === model.providerID)), [providerListQuery.data]);
  /**
   * 判断某个模型在当前工作区是否不可用（被组织策略拦截，或所属 provider 未连接）
   * @param model 待检查的模型，null 视为可用（还没选模型时不报错）
   * @returns true 表示该模型当前不可用
   */
  const isModelUnavailable = useCallback((model: ModelRef | null) => {
    if (!model || !selectedWorkspaceId || !opencodeClient || loading) return false;

    const usesCloudProvider = isManagedModel(model);
    // 云端 provider 的连接状态同步完成前不下结论，避免误报「模型不可用」。
    if (usesCloudProvider && (!cloudProviderSyncReady || !managedProviderConfirmationCurrent(managedScopeEpoch))) return false;

    const providerList = usesCloudProvider ? scopedProviderList : providerListQuery.data;
    return Boolean(
      isDesktopModelBlocked({
        model,
        checkRestriction: checkDesktopRestriction,
        allowedModels,
        providerSource: getProviderSource(providerList, model.providerID),
      }) ||
      (
        providerList &&
        checkDesktopRestriction({ restriction: "allowCustomProviders" }) &&
        !providerList.connected.some(
          (providerId) => providerId.trim() === model.providerID.trim(),
        )
      ) ||
      (
        providerList &&
        !isModelAvailableInConnectedProviders(providerList, model)
      ),
    );
  }, [
    allowedModels,
    checkDesktopRestriction,
    scopedProviderList,
    managedScopeEpoch,
    cloudProviderSyncReady,
    isManagedModel,
    loading,
    opencodeClient,
    providerListQuery.data,
    selectedWorkspaceId,
  ]);
  const selectedModelUnavailable = isModelUnavailable(activeModel);
  const isManagedModelReady = useCallback((model: ModelRef | null) => (
    !model ||
    !isManagedModel(model) ||
    (managedProviderConfirmationCurrent(managedScopeEpoch) && isModelAvailableInConnectedProviders(scopedProviderList, model) && isManagedModelSubmissionReady({
      cloudProviderSyncReady,
      providerList: providerListQuery.data,
      model,
    }))
  ), [cloudProviderSyncReady, isManagedModel, managedScopeEpoch, scopedProviderList, providerListQuery.data]);
  const selectedManagedModelPreparing = Boolean(
    activeModel &&
    !isManagedModelReady(activeModel),
  );
  const replacementFor = useCallback((model: ModelRef | null) => {
    if (!selectedWorkspaceId || providerListQuery.isPending || (model && !isModelUnavailable(model))) return null;
    const managed = Boolean(model && isManagedModel(model));
    return resolveConnectedProviderModel(managed ? scopedProviderList : providerListQuery.data, model, {
      preferSameModelID: managed,
      isAllowed: ({ provider, model: candidate }) =>
        (!managed || isManagedProvider(provider.id, provider)) &&
        isManagedModelReady(candidate) &&
        !isDesktopModelBlocked({ model: candidate, checkRestriction: checkDesktopRestriction, allowedModels, providerSource: provider.source }),
    });
  }, [selectedWorkspaceId, providerListQuery.isPending, providerListQuery.data, isModelUnavailable,
    isManagedModel, scopedProviderList, isManagedModelReady, checkDesktopRestriction, allowedModels]);

  const replacement = useMemo(() => replacementFor(activeModel), [replacementFor, activeModel]);
  const splitModel = splitRuntimeSessionId ? resolveModelForSession(splitRuntimeSessionId).model : null;
  const splitReplacement = useMemo(() => splitModel && replacementFor(splitModel), [splitModel, replacementFor]);
  useEffect(() => {
    if (replacement) applyModelSelection(replacement, selectedSessionId);
    if (splitReplacement && splitRuntimeSessionId && splitRuntimeSessionId !== selectedSessionId) {
      applyModelSelection(splitReplacement, splitRuntimeSessionId);
    }
  }, [replacement, splitReplacement, applyModelSelection, selectedSessionId, splitRuntimeSessionId]);

  const selectedModelUnavailableKey = selectedModelUnavailable && activeModel && !replacement
    ? `${activeModel.providerID}:${activeModel.modelID}`
    : null;
  const autoOpenedUnavailableModelRef = useRef<string | null>(null);

  useEffect(() => {
    if (!selectedModelUnavailableKey) {
      const wasAutoOpened = autoOpenedUnavailableModelRef.current !== null;
      autoOpenedUnavailableModelRef.current = null;
      if (wasAutoOpened && modelPicker.open) {
        modelPicker.setOpen(false);
      }
      return;
    }
    if (modelPicker.open || autoOpenedUnavailableModelRef.current === selectedModelUnavailableKey) return;

    const timeout = window.setTimeout(() => {
      autoOpenedUnavailableModelRef.current = selectedModelUnavailableKey;
      setModelPickerSessionId(null);
      modelPicker.setQuery("");
      modelPicker.setRecentProviderIds(new Set());
      modelPicker.setCompactOpen(false);
      modelPicker.setOpen(true);
    }, UNAVAILABLE_MODEL_AUTO_OPEN_DELAY_MS);

    return () => window.clearTimeout(timeout);
  }, [modelPicker.open, modelPicker.setCompactOpen, modelPicker.setOpen, modelPicker.setQuery, modelPicker.setRecentProviderIds, selectedModelUnavailableKey]);

  const hasUsableModel = Boolean(activeModel && !selectedModelUnavailable);
  const canCreateTask = Boolean(
    opencodeClient &&
    selectedWorkspaceId &&
    !loading &&
    !selectedWorkspaceError,
  );
  const startupWorkspaceActivationFailed = Boolean(
    selectedWorkspaceId && routeError?.startsWith(`[workspace_activation:${selectedWorkspaceId}]`),
  );
  const canAcceptTask = Boolean(
    canCreateTask &&
    // Cross-workspace activation only updates the server registry. Session
    // reads and sends already use the target workspace's own endpoint, so a
    // background activation must not make the composer look unavailable.
    workspaceActivationErrorId !== selectedWorkspaceId &&
    !startupWorkspaceActivationFailed &&
    // A *pending* reload no longer blocks task preparation: it is a queued
    // config refresh, not an in-flight engine dispose. The reload itself
    // still refuses to run while sessions are active, and the send path
    // re-checks its own preconditions at execution time.
    !reloadCoordinator.reloadBusy &&
    hostMarketplace.readiness !== "activating",
  );

  const showPreparingStatus =
    effectiveLoading ||
    (!canAcceptTask && !routeError && !selectedWorkspaceError);

  useEffect(() => {
    if (!opencodeClient) {
      setProviders([]);
      setProviderDefaults({});
      setProviderConnectedIds([]);
      return;
    }

    let cancelled = false;

    const applyProviderState = (value: ProviderListResponse) => {
      if (cancelled) return;
      // When not signed in, filter out cloud-managed providers (lpr_*)
      // so stale entries from a previous session don't appear.
      const hasCloudAuth = !!readDenSettings().authToken?.trim();
      const isCloudProvider = (id: string) => /^lpr_/i.test(id);
      const all = hasCloudAuth
        ? ((value.all ?? []) as ProviderListItem[])
        : ((value.all ?? []) as ProviderListItem[]).filter(
            (p) => !isCloudProvider(p.id ?? ""),
          );
      const connected = hasCloudAuth
        ? (value.connected ?? [])
        : (value.connected ?? []).filter((id) => !isCloudProvider(id));
      setProviders(all);
      setProviderConnectedIds(connected);
      // New-provider detection is handled globally by the provider auth
      // store's applyProviderListState, which fires dispatchNewProviders.
    };

    void (async () => {
      let disabledProviders: string[] = [];
      try {
        const config = unwrap(
          await opencodeClient.config.get({
            directory: selectedWorkspaceRoot || undefined,
          }),
        );
        disabledProviders = disabledProvidersFromConfig(config);
        if (!cancelled) setDisabledProviderIds(disabledProviders);
      } catch {
        // ignore config read failures and continue with provider discovery
      }

      try {
        applyProviderState(
          filterProviderList(
            await ensureProviderListQuery(getReactQueryClient(), {
              client: opencodeClient,
              baseUrl: opencodeBaseUrl,
              directory: selectedWorkspaceRoot || undefined,
            }),
            disabledProviders,
          ),
        );
      } catch {
        if (cancelled) return;
        setProviders([]);
        setProviderDefaults({});
        setProviderConnectedIds([]);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [opencodeBaseUrl, opencodeClient, selectedWorkspaceRoot, denSessionVersion]);

  const modelLabel = activeModel
    ? resolveModelDisplayName(activeModel.modelID)
    : t("session.default_model");

  const listSlashCommands = useCallback(async (): Promise<SlashCommandOption[]> => {
    // engineReloadVersion is included so the callback identity changes after
    // an engine reload, which invalidates the composer's command list cache
    // and causes it to re-fetch (picking up newly created skills).
    void engineReloadVersion;
    if (!opencodeClient) return [];
    return listCommands(opencodeClient, selectedWorkspaceRoot || undefined);
  }, [engineReloadVersion, opencodeClient, selectedWorkspaceRoot]);

  // Shared by the composer (plug menu, @ mentions) and the command palette.
  // Hidden and subagent-only entries are excluded — those are task-tool
  // delegation targets, not agents the user can run a session as.
  const listAgents = useCallback(async () => {
    // Include engineReloadVersion so the composer refetches after newly added
    // agent files become available, even when the inline picker is hidden.
    void engineReloadVersion;
    if (!opencodeClient) return [];
    const list = unwrap(await opencodeClient.app.agents());
    return list.filter((agent) => !agent.hidden && agent.mode !== "subagent");
  }, [engineReloadVersion, opencodeClient]);

  const handleOpenSettings = useCallback((route = "/settings/preferences", workspaceId = sidebarActiveWorkspaceId) => {
    const sessionId = workspaceId === sidebarActiveWorkspaceId ? selectedSessionId : null;
    const { to, state } = sessionSettingsNavigation(location, workspaceId, sessionId, route, props.embedded);
    if (!props.embedded) writeActiveWorkspaceId(workspaceId || null);
    navigate(to, { state });
  }, [location.pathname, location.search, navigate, props.embedded, selectedSessionId, sidebarActiveWorkspaceId]);

  /**
   * 串行激活目标工作区，并只允许最后一次选择继续导航
   * @param workspaceId 目标工作区 id
   * @returns 当前激活是否仍是用户最后一次选择
   */
  const activateWorkspaceForNavigation = useCallback(async (workspaceId: string): Promise<boolean> => {
    const workspace = workspaces.find((item) => item.id === workspaceId) ?? null;
    const endpoint = endpointForWorkspace(workspace);
    if (!endpoint) return false;
    const generation = ++workspaceActivationGenerationRef.current;
    setActivatingWorkspaceId(workspaceId);
    setWorkspaceActivationErrorId(null);
    setRouteError(null);
    // 串行更新服务端 active-workspace 注册，避免快速点击 A/B 后旧请求
    // 反向覆盖新导航。Activation 不得触发 engine dispose。
    const activation = serializeWorkspaceActivation(() => (
      endpoint.client.activateWorkspace(endpoint.workspaceId, { persist: true })
    ));
    try {
      await activation;
      return workspaceActivationGenerationRef.current === generation;
    } catch {
      if (workspaceActivationGenerationRef.current === generation) {
        setWorkspaceActivationErrorId(workspaceId);
        setRouteError(`[workspace_activation:${workspaceId}] Failed to prepare the workspace runtime.`);
      }
      return false;
    } finally {
      if (workspaceActivationGenerationRef.current === generation) {
        setActivatingWorkspaceId(null);
      }
    }
  }, [endpointForWorkspace, setRouteError, workspaces]);

  /**
   * 打开会话，并保证跨工作区导航先完成运行时激活
   * @param workspaceId 会话所属工作区 id
   * @param sessionId 目标会话 id
   * @param options 已由调用方完成的运行时准备信息
   */
  const openSessionForNavigation = useCallback((
    workspaceId: string,
    sessionId: string,
    options?: { workspaceReady?: boolean },
  ) => {
    workspaceNavigationGenerationRef.current += 1;
    if (props.embedded) {
      navigateToWorkspaceSession(workspaceId, sessionId);
      requestComposerFocus(sessionId, "session-switch");
      return;
    }
    setLegacySelectedWorkspaceId(workspaceId);
    writeActiveWorkspaceId(workspaceId || null);
    writeLastSessionFor(workspaceId, sessionId);
    const workspaceAlreadyReady = options?.workspaceReady === true || (
      workspaceId === selectedWorkspaceId &&
      !activatingWorkspaceId &&
      workspaceActivationErrorId !== workspaceId
    );
    // 跨工作区切换先导航、再后台同步服务端 active-workspace 注册。
    // 读会话走目标工作区自己的 OpenCode 连接，不依赖它先成为 active。
    navigateToWorkspaceSession(workspaceId, sessionId);
    requestComposerFocus(sessionId, "session-switch");
    if (workspaceAlreadyReady) return;
    void activateWorkspaceForNavigation(workspaceId);
  }, [activateWorkspaceForNavigation, activatingWorkspaceId, navigateToWorkspaceSession, props.embedded, selectedWorkspaceId, setLegacySelectedWorkspaceId, workspaceActivationErrorId]);

  const [animationTarget, setAnimationTarget] = useState<(MotionComposition & { shot?: ShotTarget }) | null>(null);
  const [animationIntent, setAnimationIntent] = useState<{ workspaceId: string; sessionId: string } | null>(null);
  const consumeAnimationIntent = useCallback(() => setAnimationIntent(null), []);
  const [motionEditorTarget, setMotionEditorTarget] = useState<{ shot?: ShotTarget; workspaceId: string; projectId: string; sessionId: string } | null>(null);
  const consumeMotionEditorTarget = useCallback(() => setMotionEditorTarget(null), []);
  const workshopPlugins = useDesktopPluginAvailability();
  const motionEnabled = workshopPlugins.allows("jugglemotion") && !props.embedded;
  const motionEnabledRef = useRef(false);
  useLayoutEffect(() => {
    motionEnabledRef.current = motionEnabled;
    return () => { motionEnabledRef.current = false; };
  }, [motionEnabled]);
  const motionHostReady = Boolean(motionEnabled && isElectronRuntime() && client &&
    isLoopbackJuggleWorkServerUrl(client.baseUrl) && juggleworkServerHostInfoState?.running &&
    juggleworkServerHostInfoState.hostToken?.trim() && juggleworkServerHostInfoState.ownerToken?.trim());
  const motionOriginRef = useRef<object | null>(null);
  useLayoutEffect(() => {
    motionOriginRef.current = props.surfaceVisible !== false && motionHostReady ? {} : null;
    return () => { motionOriginRef.current = null; };
  }, [location.key, paletteSessionId, props.surfaceVisible, selectedWorkspaceId, selectedSessionId, motionHostReady, environmentRuntimeKey]);
  const prepareMotionChat = useCallback((sessionId: string, turnId: string, sources: readonly MotionChatSource[]) => {
    const endpoint = selectedWorkspaceEndpoint;
    if (!client || !endpoint || !motionHostReady || !selectedWorkspace?.path ||
        selectedWorkspace.workspaceType !== "local" || selectedWorkspace.hidden || selectedWorkspace.fileAssistantManaged ||
        selectedWorkspace.projectType === "game" || isSandboxWorkspace(selectedWorkspace) || !motionOriginRef.current) {
      throw new Error("视频动效工坊 需要已连接的本机桌面工作区。");
    }
    const origin = motionOriginRef.current;
    const generation = workspaceNavigationGenerationRef.current;
    const mayNavigate = () => motionOriginRef.current === origin && workspaceNavigationGenerationRef.current === generation && paletteSessionId === sessionId;
    let started = false;
    return () => {
      if (started || !motionEnabledRef.current) return;
      started = true;
      const status = toast.info("视频动效工坊：正在等待分镜计划…", { duration: Infinity });
      void (async () => {
        try {
          const plan = await awaitMotionChatPlan(
            async (signal) => (await endpoint.client.getSessionSnapshot(endpoint.workspaceId, sessionId, { limit: 140, signal })).item,
            sessionId, turnId, sources,
          );
          if (!motionEnabledRef.current) throw new Error(t("jugglemotion.unavailable"));
          const result = await client.createSessionStoryboard(endpoint.workspaceId, { sessionId, requestId: turnId, ...plan });
          if (result.activeId !== endpoint.workspaceId || !result.projectId) throw new Error("视频工程与当前工作区不匹配");
          const workspaceId = selectedWorkspace.id;
          rememberStoryboard(storyboardKey(workspaceId, sessionId), result.projectId);
          if (mayNavigate()) setMotionEditorTarget({ workspaceId, sessionId, projectId: result.projectId });
          toast.success("分镜已保存到当前工作区的 artifacts 目录。", { id: status, duration: 5000 });
        } catch (error) {
          toast.error("视频动效工坊 创建失败", { id: status, duration: 10000, description: error instanceof Error && error.name === "TimeoutError" ? "等待 视频动效工坊 计划超时。" : describeWorkspaceCreateError(error) });
        }
      })();
    };
  }, [client, motionHostReady, paletteSessionId, selectedWorkspace, selectedWorkspaceEndpoint]);

  const motionChatEnabled = motionHostReady && props.surfaceVisible !== false && selectedWorkspace?.workspaceType === "local" &&
    !selectedWorkspace.hidden && !selectedWorkspace.fileAssistantManaged && selectedWorkspace.projectType !== "game" &&
    !isSandboxWorkspace(selectedWorkspace) && Boolean(selectedWorkspace.path);
  const queueContextKey = `${denAuth.status}:${readDenSettings().activeOrgId ?? ""}:${denAuth.user?.id ?? ""}`;
  // A claimed follow-up belongs to its session, not to whichever pane is focused
  // during uploads. Keep checking the live workspace, account and model gates.
  const queueScope = useRef({ selectedWorkspaceId, selectedWorkspaceEndpoint, queueContextKey, canAcceptTask,
    resolveModelForSession, isModelUnavailable, isManagedModelReady });
  queueScope.current = { selectedWorkspaceId, selectedWorkspaceEndpoint, queueContextKey, canAcceptTask,
    resolveModelForSession, isModelUnavailable, isManagedModelReady };
  const surfaceProps = useMemo(() => {
    if (!client || !selectedWorkspaceId || !selectedSessionId || !opencodeBaseUrl || !token || !opencodeClient) {
      return null;
    }

    // Transient-safety: when the user switches workspaces the URL-driven
    // selectedSessionId may still point at a session from the old workspace
    // for one render tick. Only block rendering when we KNOW the session
    // belongs to a different workspace (i.e., it exists in another
    // workspace's list). A brand-new session that hasn't been refreshed
    // into any list yet must still render so "New task" feels instant.
    let sessionOwnedByOtherWorkspace = false;
    for (const [workspaceId, sessions] of Object.entries(sessionsByWorkspaceId)) {
      if (workspaceId === selectedWorkspaceId) continue;
      if ((sessions ?? []).some((session) => session?.id === selectedSessionId)) {
        sessionOwnedByOtherWorkspace = true;
        break;
      }
    }
    if (sessionOwnedByOtherWorkspace) {
      return null;
    }

    // Note: do NOT include `client`, `workspaceId`, `sessionId`,
    // `opencodeBaseUrl`, or `juggleworkToken` here. SessionPage forwards those
    // explicitly to SessionSurface from the per-workspace endpoint resolved
    // by `resolveWorkspaceEndpoint`. If we leak them in here, the spread of
    // `surfaceProps` in SessionPage overrides those correct values with the
    // local server's, and remote workspaces silently end up calling the
    // local server with the local `rem_*` id.
    return {
      workspaceRoot: selectedWorkspaceRoot,
      queueContext: { contextKey: queueContextKey, routeWorkspaceId: selectedWorkspaceId },
      prepareMotionChat: motionChatEnabled ? prepareMotionChat : undefined,
      developerMode: false,
      modelLabel,
      onModelClick: () => {
        modelPicker.setQuery("");
        modelPicker.setOpen(true);
      },
      modelPickerOpen: modelPicker.compactOpen,
      modelPickerSyncState: modelPicker.syncState,
      modelPickerDisabledProviders: disabledProviderIds,
      modelUnavailable: selectedModelUnavailable && !replacement,
      promptSuggestionsProviderReady: !loading && providerListQuery.isSuccess && Boolean(activeModel) &&
        !selectedModelUnavailable && isManagedModelReady(activeModel),
      taskSubmissionDisabled: !canAcceptTask || selectedModelUnavailable || selectedManagedModelPreparing,
      selectedModel: activeModel ?? { providerID: "", modelID: "" },
      contextWindowTokens: resolveModelContextLimit(
        activeModel,
        providers,
        sessionProviderAuthSnapshot.cloudOrgProviders,
      ),
      onModelPickerOpenChange: (open: boolean) => {
        modelPicker.setCompactOpen(open);
      },
      onModelChange: (model: ModelRef) => {
        applyModelSelection(model, selectedSessionId);
        modelPicker.setCompactOpen(false);
      },
      // TIPS: 分屏时同时挂载两个 SessionSurface，两个面板必须各自展示/修改自己那个
      // 会话的模型，所以模型相关的 props 由 SessionPage 按面板会话 id 现算覆盖。
      resolveSessionModelProps: (paneSessionId: string) => {
        const { model, variant } = resolveModelForSession(paneSessionId);
        const behavior = describeModel(model, variant);
        return {
          selectedModel: model ?? { providerID: "", modelID: "" },
          contextWindowTokens: resolveModelContextLimit(
            model,
            providers,
            sessionProviderAuthSnapshot.cloudOrgProviders,
          ),
          modelLabel: model ? resolveModelDisplayName(model.modelID) : t("session.default_model"),
          modelUnavailable: isModelUnavailable(model) && !(paneSessionId === selectedSessionId ? replacement : splitReplacement),
          promptSuggestionsProviderReady: !loading && providerListQuery.isSuccess && Boolean(model) &&
            !isModelUnavailable(model) && isManagedModelReady(model),
          taskSubmissionDisabled: Boolean(
            !canAcceptTask ||
            isModelUnavailable(model) ||
            !isManagedModelReady(model),
          ),
          modelVariant: behavior.modelVariantValue,
          modelVariantLabel: behavior.modelVariantLabel,
          modelBehaviorOptions: behavior.modelBehaviorOptions,
          // 下拉只在触发它的那个面板展开，避免分屏时两个面板同时弹出。
          modelPickerOpen: modelPicker.compactOpen && modelPickerSessionId === paneSessionId,
          onModelPickerOpenChange: (open: boolean) => {
            setModelPickerSessionId(open ? paneSessionId : null);
            modelPicker.setCompactOpen(open);
          },
          onModelClick: () => {
            setModelPickerSessionId(paneSessionId);
            modelPicker.setQuery("");
            modelPicker.setOpen(true);
          },
          onModelChange: (next: ModelRef) => {
            applyModelSelection(next, paneSessionId);
            modelPicker.setCompactOpen(false);
          },
          onChangeModel: (next: ModelRef) => applyModelSelection(next, paneSessionId),
          onModelVariantChange: (value: string | null) => applyModelVariantSelection(value, paneSessionId),
        };
      },
      resolveSessionAgentProps: (paneSessionId: string) => {
        const agent = resolveAgentForSession(paneSessionId);
        return {
          agentLabel: agent ? agent.charAt(0).toUpperCase() + agent.slice(1) : t("session.default_agent"),
          selectedAgent: agent,
          onSelectAgent: (next: string | null) => setSelectedAgent(next, paneSessionId),
        };
      },
      providerConnectedCount: hasUsableModel ? 1 : providerConnectedIds.length,
      onOpenSettingsSection: (section: "commands" | "skills" | "mcps" | "plugins" | "providers") => {
        handleOpenSettings(section === "skills" ? "/settings/extensions/skills" : section === "mcps" ? "/settings/extensions/mcp" : section === "plugins" ? "/settings/extensions/plugins" : section === "providers" ? "/settings/ai" : "/settings/preferences");
      },
      onSendDraft: createSessionDraftSender({
        sessionId: selectedSessionId, workspaceId: selectedWorkspaceId, workspaceRoot: selectedWorkspaceRoot,
        client: opencodeClient, host: client, endpoint: selectedWorkspaceEndpoint,
        runtimeKey: environmentRuntimeKey, workspaceType: selectedWorkspace?.workspaceType,
        canSubmit: () => canAcceptTask,
        cloudSubmit: submitWithCloudMcpReadiness,
        prepare: async () => ({ model: activeModel, variant: modelVariantValue ?? null }),
        captureContext: (targetSessionId, submission, background) => {
          const routeContext = activeRouteContextRef.current;
          const reportFailure = background?.reportFailure ?? reportCloudMcpSubmissionFailure;
          const isCurrent = () => {
            if (!submission.claimId || submission.delivery === "steer") return activeRouteContextRef.current === routeContext;
            const current = queueScope.current;
            if (!current.canAcceptTask || current.selectedWorkspaceId !== selectedWorkspaceId || current.queueContextKey !== queueContextKey ||
                current.selectedWorkspaceEndpoint?.opencodeBaseUrl !== opencodeBaseUrl ||
                current.selectedWorkspaceEndpoint.token !== selectedWorkspaceEndpoint?.token ||
                current.selectedWorkspaceEndpoint.hostToken !== selectedWorkspaceEndpoint?.hostToken) return false;
            const { model, variant } = current.resolveModelForSession(targetSessionId);
            const original = resolveModelForSession(targetSessionId);
            return model?.providerID === original.model?.providerID && model?.modelID === original.model?.modelID &&
              variant === original.variant && !current.isModelUnavailable(model) && current.isManagedModelReady(model);
          };
          const validateGenerationDraftBeforeSend = (draft: ComposerDraft) => {
            if (!draft.imageGeneration && !draft.videoGeneration) return true;
            if (!isCurrent()) return false;
            const mediaScope = mediaModelQueryScope({
              endpoint: selectedWorkspaceEndpoint?.client.baseUrl ?? "",
              workspaceId: selectedWorkspaceEndpoint?.workspaceId ?? "",
              workspaceRoot: selectedWorkspaceRoot,
            });
            return generationDraftAvailableInCache(getReactQueryClient(), mediaScope, draft);
          };
          return {
            isCurrent,
            validateGeneration: validateGenerationDraftBeforeSend,
            prepare: async () => {
              const targetChoice = resolveModelForSession(targetSessionId);
              const targetModel = targetChoice.model;
              const targetVariant = describeModel(targetModel, targetChoice.variant).modelVariantValue;
              if (!isManagedModelReady(targetModel)) {
                throw new Error(t("app.error_managed_model_preparing"));
              }
              if (isModelUnavailable(targetModel)) throw new Error("Selected model is unavailable. Choose another model before sending.");

              // TIPS: 页面从后台或休眠恢复时，Connect maintenance 会重建可能失效的
              // first-party transport。这里只等待已经在运行的恢复任务，不为普通消息额外探活。
              const resumeMaintenance = await waitForSessionMcpResumeMaintenance();
              if (!isCurrent()) {
                return { outcome: "cancelled", reason: "context_changed" };
              }
              if (resumeMaintenance.outcome === "timed_out") {
                return reportFailure({
                  code: "cloud_mcp_resume_maintenance_timeout",
                  stage: "engine_delivery",
                  retryable: true,
                  message: "JuggleWork Connect is still restoring after the app resumed.",
                  recommendedAction: "Wait a moment, then retry the message.",
                });
              }
              if (resumeMaintenance.outcome === "failed") {
                return reportFailure({
                  code: "cloud_mcp_resume_maintenance_failed",
                  stage: "engine_delivery",
                  retryable: true,
                  message: "JuggleWork Connect could not finish restoring after the app resumed.",
                  recommendedAction: "Retry the message, then open Settings → Connect if the problem continues.",
                });
              }

              if (hostMarketplace.snapshot.registry?.installations.length) {
                try {
                  const hostSnapshot = await hostMarketplace.ensureReady();
                  if (!hostSnapshot.registry?.active) {
                    throw hostSnapshot.error ?? new Error("Host Marketplace plugins are not active.");
                  }
                } catch (error) {
                  return reportFailure({
                    code: "host_marketplace_scope_unavailable",
                    stage: "engine_delivery",
                    retryable: true,
                    message: error instanceof Error ? error.message : "Host Marketplace plugins could not be prepared.",
                    recommendedAction: "Wait a moment, then retry the message.",
                  });
                }
              }

              if (!isManagedModelReady(targetModel)) return { outcome: "cancelled", reason: "context_changed" };
              return { model: targetModel, variant: targetVariant ?? null };
            },
          };
        },
      }),
      cloudMcpSubmissionState,
      onOpenConnect: () => handleOpenSettings("/settings/connect"),
      onDraftChange: () => {
        // Draft persistence will be wired once the full React shell owns session state.
      },
      attachmentsEnabled: true,
      attachmentsDisabledReason: null,
      ensureHostMarketplaceReady: hostMarketplace.ensureReady,
      modelVariantLabel,
      modelVariant: modelVariantValue,
      modelBehaviorOptions,
      onModelVariantChange: (value: string | null) => {
        applyModelVariantSelection(value, selectedSessionId);
      },
      agentLabel: selectedAgent ? selectedAgent.charAt(0).toUpperCase() + selectedAgent.slice(1) : t("session.default_agent"),
      selectedAgent,
      listAgents,
      onSelectAgent: (agent: string | null) => setSelectedAgent(agent),
      listCommands: listSlashCommands,
      recentFiles: [],
      searchFiles: async (query: string) => {
        const trimmed = query.trim();
        if (!trimmed) return [];
        const result = unwrap(
          await opencodeClient.find.files({
            query: trimmed,
            dirs: "true",
            limit: 50,
            directory: selectedWorkspaceRoot || undefined,
          }),
        );
        return result;
      },
      isRemoteWorkspace: selectedWorkspace?.workspaceType === "remote",
      isSandboxWorkspace: selectedWorkspace ? isSandboxWorkspace(selectedWorkspace) : false,
      onRevertToMessage: async (messageId: string, sessionId: string) => {
        const targetSessionId = sessionId.trim() || selectedSessionId;
        if (!targetSessionId) return false;
        const syncHistory = !props.embedded && props.surfaceVisible !== false && selectedWorkspace?.workspaceType === "local" &&
          selectedWorkspaceEndpoint?.workspaceId === selectedWorkspaceId && !isSandboxWorkspace(selectedWorkspace)
          ? prepareHyperFramesHistorySync(selectedWorkspaceId, targetSessionId, () => {
              const cache = getReactQueryClient();
              return hasHyperFramesTurn(cache.getQueryData<UIMessage[]>(transcriptKey(selectedWorkspaceId, targetSessionId))) ||
                hasHyperFramesTurn(cache.getQueryData<JuggleWorkSessionSnapshot>(snapshotKey(selectedWorkspaceId, targetSessionId))?.messages) ||
                !!cache.getQueryData<SessionHistoryData>(sessionHistoryKey(selectedWorkspaceId, targetSessionId))?.pages.some(page => hasHyperFramesTurn(page.items));
            })
          : undefined;
        try {
          // Abort any running generation first; OpenCode rejects revert on busy sessions.
          await abortSessionSafe(opencodeClient, targetSessionId, selectedWorkspaceRoot || undefined);
          const reverted = await revertSession(opencodeClient, targetSessionId, messageId);
          // Stamp the revert cursor into the local caches so the transcript
          // rewinds immediately instead of waiting for a full reload.
          applySessionRevert(selectedWorkspaceId, reverted);
          void syncHistory?.();
          return true;
        } catch (error) {
          console.warn("[revert] failed", error);
          toast.error(t("session.revert_failed"));
          return false;
        }
      },
      onForkAtMessage: async (messageId: string | null, sessionId: string) => {
        const targetSessionId = sessionId.trim() || selectedSessionId;
        if (!targetSessionId) return false;
        const routeContext = activeRouteContextRef.current;
        try {
          const forked = await forkSession(opencodeClient, targetSessionId, messageId ?? undefined);
          queueGameBinding(selectedWorkspace, forked.id);
          rememberPendingCreatedSession(selectedWorkspaceId, forked.id);
          setSessionsByWorkspaceId((current) => {
            const next = {
              ...current,
              [selectedWorkspaceId]: mergeWorkspaceRouteSession(current[selectedWorkspaceId] ?? [], forked),
            };
            sessionsByWorkspaceIdRef.current = next;
            return next;
          });
          if (activeRouteContextRef.current === routeContext) {
            writeLastSessionFor(selectedWorkspaceId, forked.id);
            navigateToWorkspaceSession(selectedWorkspaceId, forked.id);
          }
          void refreshRouteState();
          return true;
        } catch (error) {
          console.warn("[fork] failed", error);
          toast.error(t("session.branch_failed"));
          return false;
        }
      },
      onChangeModel: (model: ModelRef) => {
        applyModelSelection(model, selectedSessionId);
      },
      environmentRuntimeKey,
      onApplyEnvironmentChanges: isDesktopRuntime() && selectedWorkspace?.workspaceType !== "remote"
        ? handleApplyEnvironmentChanges
        : undefined,
    };
  }, [
    activeModel,
    canAcceptTask,
    queueContextKey,
    applyModelSelection,
    applyModelVariantSelection,
    client,
    describeModel,
    isManagedModelReady,
    isModelUnavailable,
    loading,
    providerListQuery.isSuccess,
    modelPicker.compactOpen,
    modelPicker.syncState,
    disabledProviderIds,
    handleOpenSettings,
    hasUsableModel,
    handleApplyEnvironmentChanges,
    hostMarketplace.ensureReady,
    hostMarketplace.snapshot.registry?.installations.length,
    environmentRuntimeKey,
    motionChatEnabled,
    prepareMotionChat,
    local,
    listAgents,
    listSlashCommands,
    modelBehaviorOptions,
    modelPickerSessionId,
    cloudMcpSubmissionState,
    modelLabel,
    modelVariantLabel,
    modelVariantValue,
    navigate,
    navigateToWorkspaceSession,
    refreshRouteState,
    rememberPendingCreatedSession,
    setSessionsByWorkspaceId,
    resolveModelForSession,
    resolveAgentForSession,
    opencodeBaseUrl,
    opencodeClient,
    providerConnectedIds,
    providers,
    sessionProviderAuthSnapshot.cloudOrgProviders,
    selectedAgent,
    setSelectedAgent,
    selectedSessionId,
    selectedModelUnavailable,
    replacement,
    splitReplacement,
    selectedManagedModelPreparing,
    cloudProviderSyncReady,
    selectedWorkspace,
    selectedWorkspaceEndpoint,
    props.embedded,
    props.surfaceVisible,
    selectedWorkspaceId,
    selectedWorkspaceRoot,
    sessionProviderAuthStore,
    reportCloudMcpSubmissionFailure,
    sessionsByWorkspaceId,
    submitWithCloudMcpReadiness,
    token,
  ]);

  const openCreateWorkspace = useCallback((screen: CreateWorkspaceScreen, input?: MotionHandoff & MotionSource) => {
    if (screen === "motion" && !motionEnabledRef.current) return;
    // Respect the org-level `allowMultipleWorkspaces` restriction (dev
    // #1505). If the checker returns true, the admin has disabled
    // adding further workspaces; surface a friendly notice instead of
    // opening the modal.
    if (
      screen !== "motion" && workspaces.length > 0 &&
      checkDesktopRestriction({ restriction: "allowMultipleWorkspaces" })
    ) {
      restrictionNotice.show({
        title: "Additional workspaces are restricted",
        message:
          "Your organization administrator has restricted access to adding additional workspaces.",
      });
      return;
    }
    setCreateWorkspaceRemoteError(null);
    setCreateWorkspaceError(null);
    setCreateWorkspaceInitialScreen(screen);
    setHandoff(input ?? null);
    setMotionTemplate(undefined);
    setMotionReference(undefined);
    setCreateWorkspaceOpen(true);
  }, [checkDesktopRestriction, restrictionNotice, workspaces.length]);

  const motionSource = useMemo(() => {
    if (!motionEnabled || props.surfaceVisible === false || !selectedSessionId || !selectedWorkspaceId ||
        selectedWorkspace?.id !== selectedWorkspaceId || selectedWorkspace.workspaceType !== "local" ||
        selectedWorkspace.projectType || selectedWorkspace.hidden || selectedWorkspace.fileAssistantManaged) return null;
    const source = { workspaceId: selectedWorkspaceId, sessionId: selectedSessionId };
    return { ...source, open: (input: MotionHandoff) => openCreateWorkspace("motion", { ...source, ...input }) };
  }, [motionEnabled, selectedSessionId, selectedWorkspaceId, selectedWorkspace, props.surfaceVisible, openCreateWorkspace]);
  useEffect(() => {
    if (!motionEnabled && createWorkspaceInitialScreen === "motion") {
      setCreateWorkspaceOpen(false);
      setHandoff(null);
    }
  }, [motionEnabled, createWorkspaceInitialScreen]);
  useEffect(() => {
    if (handoff && (!createWorkspaceOpen || motionSource?.workspaceId !== handoff.workspaceId || motionSource.sessionId !== handoff.sessionId)) {
      setCreateWorkspaceOpen(false);
      setHandoff(null);
    }
  }, [createWorkspaceOpen, handoff, motionSource]);

  const handleOpenCreateWorkspace = useCallback(
    (screen: CreateWorkspaceScreen = "chooser") => openCreateWorkspace(screen),
    [openCreateWorkspace],
  );
  const handleOpenCreateLocalWorkspace = useCallback(
    () => openCreateWorkspace("local"),
    [openCreateWorkspace],
  );
  const handleOpenConnectRemoteWorkspace = useCallback(
    () => openCreateWorkspace("remote"),
    [openCreateWorkspace],
  );

  const handleOpenRenameWorkspace = useCallback((workspaceId: string) => {
    const workspace = workspaces.find((item) => item.id === workspaceId);
    if (!workspace) return;
    setRenameWorkspaceId(workspaceId);
    setRenameWorkspaceTitle(
      workspace.displayName?.trim() ||
        workspace.name?.trim() ||
        workspace.path?.trim() ||
        "",
    );
  }, [workspaces]);

  const handleSaveRenameWorkspace = useCallback(async () => {
    if (!renameWorkspaceId) return;
    const trimmed = renameWorkspaceTitle.trim();
    if (!trimmed) return;
    setRenameWorkspaceBusy(true);
    try {
      if (!client) {
        toast.error("JuggleWork server is unavailable. Reconnect the server before renaming workspaces.");
        return;
      }
      await client.updateWorkspaceDisplayName(renameWorkspaceId, trimmed);
      setRenameWorkspaceId(null);
      setRenameWorkspaceTitle("");
      await refreshRouteState();
    } catch (error) {
      toast.error("Workspace rename failed", {
        description: describeRouteError(error),
      });
    } finally {
      setRenameWorkspaceBusy(false);
    }
  }, [client, refreshRouteState, renameWorkspaceId, renameWorkspaceTitle]);

  const handleRevealWorkspace = useCallback(async (workspaceId: string) => {
    const workspace = workspaces.find((item) => item.id === workspaceId);
    const path = workspace?.path?.trim();
    if (!path || !isDesktopRuntime()) return;
    try {
      await revealDesktopItemInDir(path);
    } catch {
      // ignore
    }
  }, [workspaces]);

  const handleShareWorkspace = useCallback((workspaceId: string) => {
    shareWorkspaceState.openShareWorkspace(workspaceId);
  }, [shareWorkspaceState]);

  const handleSaveShareRemoteAccess = useCallback(
    async (enabled: boolean) => {
      if (!isDesktopRuntime()) return;
      await remoteAccessRestart.save(enabled);
    },
    [remoteAccessRestart],
  );

  const handleExportWorkspaceConfig = useCallback(
    async (workspaceId: string) => {
      const workspace = workspaces.find((item) => item.id === workspaceId) ?? null;
      if (!workspace) return;
      const endpoint = endpointForWorkspace(workspace);
      if (endpoint) {
        const payload = await endpoint.client.exportWorkspace(endpoint.workspaceId);
        downloadWorkspaceJson(workspaceExportFilename(workspace), payload);
        return;
      }
      throw new Error("JuggleWork server is unavailable. Reconnect the server before exporting workspace config.");
    },
    [endpointForWorkspace, workspaces],
  );

  const handleForgetWorkspace = useCallback(
    async (workspaceId: string) => {
      if (typeof window !== "undefined") {
        const message =
          t("workspace_list.remove_confirm") ||
          "Remove this workspace from the sidebar?";
        if (!window.confirm(message)) return;
      }
      // Remove from both stores so the next refresh can't resurrect the row
      // from whichever list wins the merge.
      if (client) {
        await client.deleteWorkspace(workspaceId).catch(() => undefined);
      }
      if (isDesktopRuntime()) {
        await workspaceForget(workspaceId).catch(() => undefined);
      }
      if (selectedWorkspaceId === workspaceId) {
        setLegacySelectedWorkspaceId("");
        writeActiveWorkspaceId(null);
        navigateToWorkspaceSession("");
      }
      forgetWorkspaceMemory(workspaceId);
      sessionManagementStore.getState().forgetWorkspace(workspaceId);
      await refreshRouteState();
    },
    [client, navigateToWorkspaceSession, refreshRouteState, selectedWorkspaceId],
  );


  const selectedCreationKey = manualSessionCreationKey(
    endpointForWorkspace(selectedWorkspace)?.opencodeBaseUrl ?? baseUrl,
    selectedWorkspaceId,
    endpointForWorkspace(selectedWorkspace)?.token,
  );
  useManualSessionPending(selectedCreationKey);

  const handleCreateTaskInWorkspace = useCallback((workspaceId: string, intent?: { groupId?: string; prompt?: string; animation?: boolean }): Promise<string | null> => {
    const workspace = workspaces.find((item) => item.id === workspaceId);
    const key = manualSessionCreationKey(endpointForWorkspace(workspace ?? null)?.opencodeBaseUrl ?? baseUrl, workspaceId, endpointForWorkspace(workspace ?? null)?.token);
    return manualSessionCreation.run(key, async () => {
    if (
      !workspace ||
      loading ||
      retryingWorkspaceIds.includes(workspaceId)
    ) {
      return null;
    }
    const navigationGeneration = ++workspaceNavigationGenerationRef.current;
    const pendingToast = toast.info("Creating task…", { id: `manual-session:${key}`, duration: Infinity });
    let createdSessionId: string | null = null;
    try {
    const workspaceAlreadyReady = workspaceId === selectedWorkspaceId &&
      !activatingWorkspaceId &&
      workspaceActivationErrorId !== workspaceId;
    if (!workspaceAlreadyReady && !await activateWorkspaceForNavigation(workspaceId)) {
      return null;
    }
    const endpoint = endpointForWorkspace(workspace);
    if (!endpoint || !endpoint.token) {
      return null;
    }
    const workspaceClient = createClient(
      endpoint.opencodeBaseUrl,
      workspace.path?.trim() || undefined,
      { token: endpoint.token, mode: "jugglework" },
    );
      setErrorsByWorkspaceId((current) => ({ ...current, [workspaceId]: null }));
      setRouteError(null);
      const session = unwrap(
        await workspaceClient.session.create({ directory: workspace.path?.trim() || undefined }),
      );
      createdSessionId = session.id;
      queueGameBinding(workspace, session.id);
      if (intent?.animation) {
        const key = `hf:editing:${JSON.stringify([workspaceId, session.id])}`;
        window.sessionStorage.setItem(key, "draft");
        saveSessionDraft(workspaceId, session.id, { text: hyperFramesToken + " ", mode: "prompt" });
      }
      if (intent?.prompt !== undefined) saveSessionDraft(workspaceId, session.id, { text: intent.prompt, mode: "prompt" });
      if (intent?.groupId) sessionManagementStore.getState().assignGroup(workspaceId, session.id, intent.groupId);
      if (workspaceId === selectedWorkspaceId) {
        void sessionProviderAuthStore.runCloudProviderSync("new_chat");
      }
      captureAnalyticsEvent("task_created", {
        source: "new_task",
        workspace_type: workspace.workspaceType ?? "unknown",
      });
      toast.dismiss(taskCreateUnavailableToastId(workspaceId));
      writeLastSessionFor(workspaceId, session.id);
      rememberPendingCreatedSession(workspaceId, session.id);
      setSessionsByWorkspaceId((current) => {
        const next = {
          ...current,
          [workspaceId]: mergeWorkspaceRouteSession(current[workspaceId] ?? [], session),
        };
        sessionsByWorkspaceIdRef.current = next;
        return next;
      });
      if (workspaceNavigationGenerationRef.current === navigationGeneration) {
        setLegacySelectedWorkspaceId(workspaceId);
        writeActiveWorkspaceId(workspaceId || null);
        openSessionForNavigation(workspaceId, session.id, { workspaceReady: true });
      }
      void refreshRouteState();
      return session.id;
    } catch (error) {
      if (createdSessionId) {
        // Creation succeeded: never offer a second POST for a local effect error.
        toast.error("Task created, but setup failed", { description: describeRouteError(error) });
        void refreshRouteState();
        return createdSessionId;
      }
      const message = describeTaskCreateError(error);
      setRouteError(message);
      setErrorsByWorkspaceId((current) => ({ ...current, [workspaceId]: message }));
      toast.error("OpenCode unavailable", {
        id: taskCreateUnavailableToastId(workspaceId),
        description: message,
        action: {
          label: "Retry",
          onClick: () => void handleCreateTaskInWorkspace(workspaceId, intent),
        },
        duration: Infinity,
      });
      if (isTransientStartupError(message)) {
        setRetryingWorkspaceIds((current) => Array.from(new Set([...current, workspaceId])));
        if (startupRetryTimerRef.current === null) {
          startupRetryTimerRef.current = window.setTimeout(() => {
            startupRetryTimerRef.current = null;
            void refreshRouteState();
          }, 1_000);
        }
      }
      return null;
    } finally {
      toast.dismiss(pendingToast);
    }
    });
  }, [baseUrl, activateWorkspaceForNavigation, activatingWorkspaceId, endpointForWorkspace, loading, openSessionForNavigation, refreshRouteState, rememberPendingCreatedSession, retryingWorkspaceIds, selectedWorkspaceId, sessionProviderAuthStore, workspaceActivationErrorId, workspaces]);

  // Latest session-list state for prev/next session tab navigation. The
  // `options` field is updated by `onSessionTabsChange` from SessionPage so we
  // only cycle through tabs the user actually opened (not artifact sessions).
  // The remaining fields are refreshed during render.
  const sessionTabNavRef = useRef<{
    options: OpenSessionTab[];
    workspaceId: string;
    sessionId: string | null;
    navigate: (workspaceId: string, sessionId?: string | null) => void;
  }>({ options: [], workspaceId: "", sessionId: null, navigate: () => {} });

  const goToSessionTabByOffset = useCallback((offset: number) => {
    const { options, workspaceId, sessionId, navigate } = sessionTabNavRef.current;
    const scoped = options.filter((option) => option.workspaceId === workspaceId);
    if (scoped.length === 0) return;
    const currentIndex = sessionId
      ? scoped.findIndex((option) => option.sessionId === sessionId)
      : -1;
    const nextIndex = currentIndex === -1
      ? offset > 0 ? 0 : scoped.length - 1
      : (currentIndex + offset + scoped.length) % scoped.length;
    const target = scoped[nextIndex];
    if (!target || target.sessionId === sessionId) return;
    navigate(target.workspaceId, target.sessionId);
  }, []);

  const goToNextSessionTab = useCallback(() => goToSessionTabByOffset(1), [goToSessionTabByOffset]);
  const goToPrevSessionTab = useCallback(() => goToSessionTabByOffset(-1), [goToSessionTabByOffset]);

  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    sessionSearchOpen,
    setSessionSearchOpen,
    terminalOpen,
    setTerminalOpen,
  } = useShellShortcuts({
    canCreateTask: canAcceptTask,
    workspaceId: selectedWorkspaceId,
    onCreateTask: (workspaceId: string) => void handleCreateTaskInWorkspace(workspaceId),
    onNextSessionTab: goToNextSessionTab,
    onPrevSessionTab: goToPrevSessionTab,
  });
  const openTaskSearch = useCallback(() => setSessionSearchOpen(true), [setSessionSearchOpen]);
  const workspaceShellActions = useMemo(() => ({
    refreshGames: async () => { await refreshRouteState(); },
    navigateToGameSession: openSessionForNavigation,
    selectGameWorkspace: (id: string) => {
      navigateToWorkspaceSession(id);
      void activateWorkspaceForNavigation(id);
    },
    gameWorkspaces: () => workspacesRef.current.flatMap(w =>
      w.workspaceType === "local" && !w.hidden && w.projectType === "game" && w.gameProjectId
        ? [{ id: w.id, project: w.gameProjectId, title: w.displayNameResolved || w.name }] : []),
    openTaskSearch,
    openCreateWorkspace: handleOpenCreateWorkspace,
  }), [handleOpenCreateWorkspace, openTaskSearch, refreshRouteState, openSessionForNavigation, workspacesRef, navigateToWorkspaceSession, activateWorkspaceForNavigation]);
  useRegisterWorkspaceShellActions(workspaceShellActions);
  useReactRenderWatchdog("SessionRoute", {
    selectedSessionId,
    selectedWorkspaceId,
    loading,
    workspaceCount: workspaces.length,
    sessionGroupCount: Object.keys(sessionsByWorkspaceId).length,
    commandPaletteOpen,
    modelPickerOpen: modelPicker.open,
  });

  const navigateToSessionForControl = useCallback((sessionId: string) => {
    const owner = Object.entries(sessionsByWorkspaceId).find(([, sessions]) =>
      (sessions ?? []).some((session) => session?.id === sessionId),
    )?.[0];
    openSessionForNavigation(owner || selectedWorkspaceId, sessionId);
  }, [openSessionForNavigation, selectedWorkspaceId, sessionsByWorkspaceId]);

  const navigateToSessionRootForControl = useCallback(() => {
    navigateToWorkspaceSession(selectedWorkspaceId);
  }, [navigateToWorkspaceSession, selectedWorkspaceId]);

  const openModelPickerForControl = useCallback(() => {
    modelPicker.setOpen(true);
  }, []);

  useSessionControlActions({
    workspaces,
    sessionsByWorkspaceId,
    selectedWorkspaceId,
    selectedWorkspaceRoot,
    selectedSessionId,
    canCreateTask: canAcceptTask,
    juggleworkClient: client,
    opencodeClient,
    navigateToSession: navigateToSessionForControl,
    navigateToSessionRoot: navigateToSessionRootForControl,
    createTaskInWorkspace: handleCreateTaskInWorkspace,
    openModelPicker: openModelPickerForControl,
    refreshRouteState,
  });

  const seedUnavailableModelControlAction = useMemo<JuggleWorkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;
    return {
      id: "eval.model_not_available.seed",
      label: "Seed an unavailable selected model",
      description: "Dev-only eval hook that selects a missing model and returns an available model to recover with.",
      sideEffect: "mutation",
      disabled: !opencodeClient,
      execute: async () => {
        if (!opencodeClient) return { ok: false, error: "OpenCode client is not connected." };

        const providerList = await ensureProviderListQuery(getReactQueryClient(), {
          client: opencodeClient,
          baseUrl: opencodeBaseUrl,
          directory: selectedWorkspaceRoot || undefined,
          force: true,
        });
        const filteredProviderList = filterProviderList(providerList, disabledProviderIds);
        const availableProvider = getConnectedProviderItems(filteredProviderList)
          .filter((provider) => !isDesktopProviderBlocked({
            providerId: provider.id,
            checkRestriction: checkDesktopRestriction,
            allowedModels,
            providerSource: provider.source,
          }))
          .find((provider) => Object.keys(provider.models ?? {}).length > 0);
        const availableModelId = availableProvider ? Object.keys(availableProvider.models ?? {})[0] : undefined;
        const availableModel = availableProvider && availableModelId
          ? availableProvider.models[availableModelId]
          : undefined;

        if (!availableProvider || !availableModelId || !availableModel) {
          return { ok: false, error: "No available connected model found for eval recovery." };
        }

        const unavailableModel = nextEvalUnavailableModel(activeModel);
        modelPicker.setQuery("");
        modelPicker.setRecentProviderIds(new Set());
        // 同时改全局默认与当前会话，保证不论当前会话是否已固定模型都会生效。
        local.setPrefs((previous) => ({
          ...previous,
          defaultModel: unavailableModel,
          modelVariant: null,
        }));
        if (selectedSessionId && selectedWorkspaceId) {
          setSessionModelChoice(selectedWorkspaceId, selectedSessionId, unavailableModel);
        }

        return {
          unavailableModel,
          availableModel: {
            providerID: availableProvider.id,
            providerName: availableProvider.name || availableProvider.id,
            modelID: availableModelId,
            title: availableModel.name || availableModelId,
          },
          sessionId: selectedSessionId,
          workspaceId: selectedWorkspaceId,
        };
      },
    };
  }, [activeModel, allowedModels, checkDesktopRestriction, disabledProviderIds, local, modelPicker.setQuery, modelPicker.setRecentProviderIds, opencodeBaseUrl, opencodeClient, selectedSessionId, selectedWorkspaceId, selectedWorkspaceRoot]);
  useControlAction(seedUnavailableModelControlAction);

  const seedActiveSessionSidebarControlAction = useMemo<JuggleWorkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;
    return {
      id: "eval.session_sidebar.seed_active",
      label: "Show the selected session as active",
      description: "Dev-only eval hook that displays the selected session activity spinner.",
      sideEffect: "mutation",
      disabled: !selectedWorkspaceId || !selectedSessionId,
      execute: () => {
        if (!selectedWorkspaceId || !selectedSessionId) {
          return { ok: false, error: "No session is selected." };
        }
        useSessionActivityStore.getState().setRunStatus(selectedWorkspaceId, selectedSessionId, "running");
        return { workspaceId: selectedWorkspaceId, sessionId: selectedSessionId };
      },
    };
  }, [selectedSessionId, selectedWorkspaceId]);
  useControlAction(seedActiveSessionSidebarControlAction);

  const commandPaletteControlAction = useMemo<JuggleWorkControlAction>(() => ({
    id: "command_palette.open",
    label: "Open the command palette",
    description: "Open the in-app command palette so the next choice is visible.",
    effects: { data: "none", ui: "dialog", external: false },
    sideEffect: "none",
    execute: () => setCommandPaletteOpen(true),
  }), []);
  useControlAction(commandPaletteControlAction);

  const addProviderControlAction = useMemo<JuggleWorkControlAction>(() => ({
    id: "settings.provider.add",
    label: "Add a model provider",
    description: "Open the provider connection modal, optionally pre-filtered to a specific provider.",
    sideEffect: "mutation",
    requiresArgs: false,
    args: [
      { name: "providerId", type: "string" as const, required: false, description: "Provider id to pre-select, e.g. 'anthropic', 'openai', 'google'." },
    ],
    execute: async (rawArgs: unknown) => {
      if (checkDesktopRestriction({ restriction: "allowCustomProviders" })) {
        return { ok: false, error: "Custom providers are disabled by your organization." };
      }
      const providerId = typeof rawArgs === "object" && rawArgs !== null
        ? (rawArgs as Record<string, unknown>).providerId
        : undefined;
      const preferred = typeof providerId === "string" ? providerId.trim() : undefined;
      await sessionProviderAuthStore.openProviderAuthModal(
        preferred ? { preferredProviderId: preferred } : undefined,
      );
      return { ok: true, opened: "provider_auth_modal", preferredProviderId: preferred ?? null };
    },
  }), [checkDesktopRestriction, sessionProviderAuthStore]);
  useControlAction(addProviderControlAction);

  const paletteSessionOptions = useMemo(
    () => buildCommandPaletteSessions(workspaces, sessionsByWorkspaceId, selectedWorkspaceId),
    [sessionsByWorkspaceId, selectedWorkspaceId, workspaces],
  );

  // Refresh the non-tab fields of the nav ref during render. The `options`
  // field is maintained by the `onSessionTabsChange` callback from SessionPage.
  sessionTabNavRef.current = {
    options: sessionTabNavRef.current.options,
    workspaceId: selectedWorkspaceId,
    sessionId: selectedSessionId,
    navigate: navigateToWorkspaceSession,
  };

  const paletteSessionGroups = useMemo<SessionGroupOption[]>(
    () => selectedWorkspaceGroupState?.groups ?? [],
    [selectedWorkspaceGroupState?.groups],
  );

  const currentSessionForGroupMove = useMemo(() => {
    if (!selectedWorkspaceId || !selectedSessionId) return null;
    return paletteSessionOptions.find(
      (session) => session.workspaceId === selectedWorkspaceId && session.sessionId === selectedSessionId,
    ) ?? null;
  }, [paletteSessionOptions, selectedSessionId, selectedWorkspaceId]);

  const currentSessionGroupId = selectedSessionId
    ? selectedWorkspaceGroupState?.assignments[selectedSessionId] ?? null
    : null;

  const handleMoveCurrentSessionToGroup = useCallback((groupId: string) => {
    if (!selectedWorkspaceId || !selectedSessionId) return;
    assignSessionToGroup(selectedWorkspaceId, selectedSessionId, groupId);
  }, [assignSessionToGroup, selectedSessionId, selectedWorkspaceId]);

  const sessionSearchFetcher = useMemo<SessionMessageFetcher | null>(() => {
    if (!client) return null;
    // Cap the transcript fetch to keep multi-workspace scans fast; matches in
    // anything older than the most recent 400 messages are traded away for
    // responsiveness.
    return async (workspaceId: string, sessionId: string) =>
      (await client.getSessionMessages(workspaceId, sessionId, { limit: 400 })).items;
  }, [client]);

  const sessionSearchPaletteItem = useMemo<PaletteItem>(() => ({
    id: "session-search.open",
    title: "Search session messages",
    detail: "Deep search every session, including message content",
    meta: "Cmd/Ctrl+Shift+F",
    searchText: "search find sessions messages history transcript content",
    action: () => {
      setCommandPaletteOpen(false);
      setSessionSearchOpen(true);
    },
  }), []);

  const sessionFindPaletteItem = useMemo<PaletteItem | null>(() => {
    if (!selectedSessionId) return null;
    return {
      id: "session-find.open",
      title: "Find in conversation",
      detail: "Search within the current conversation",
      meta: "Cmd/Ctrl+F",
      searchText: "find search current conversation session messages transcript",
      action: () => {
        setCommandPaletteOpen(false);
        useSessionFindStore.getState().openFind({ sessionId: selectedSessionId });
      },
    };
  }, [selectedSessionId]);

  const terminalPaletteItems = useMemo<PaletteItem[]>(() => [
    {
      id: "terminal.toggle",
      title: terminalOpen ? t("terminal.hide") : t("terminal.show"),
      detail: t("terminal.toggle_detail"),
      meta: "Cmd/Ctrl+J",
      searchText: "terminal shell command line console show hide toggle",
      action: () => {
        setCommandPaletteOpen(false);
        setTerminalOpen((value) => !value);
      },
    },
  ], [terminalOpen]);

  const developerModePaletteItem = useMemo<PaletteItem>(() => ({
    id: "developer-mode.toggle",
    title: developerMode ? t("settings.disable_developer_mode") : t("settings.enable_developer_mode"),
    detail: t("settings.developer_mode_desc"),
    meta: developerMode ? "On" : "Off",
    searchText: "developer dev mode debug diagnostics toggle enable disable",
    action: () => {
      setCommandPaletteOpen(false);
      setDeveloperMode((current) => {
        const next = !current;
        try { window.localStorage.setItem("jugglework.developerMode", next ? "1" : "0"); } catch {}
        return next;
      });
    },
  }), [developerMode]);

  const buildCommandDiagnosticsBundle = useCallback(() => buildDiagnosticsBundleJson({
    anyActiveRuns: activeReloadBlockingSessions.length > 0,
    canReloadWorkspace: reloadCoordinator.canReloadWorkspaceEngine,
    clientConnected: canAcceptTask,
    developerMode,
    hostInfo: juggleworkServerHostInfoState,
    juggleworkServerStatus: client ? "connected" : "disconnected",
    juggleworkServerUrl: baseUrl,
    runtimeWorkspaceId: selectedWorkspaceEndpoint?.workspaceId ?? null,
  }), [
    activeReloadBlockingSessions.length,
    baseUrl,
    canAcceptTask,
    client,
    developerMode,
    juggleworkServerHostInfoState,
    reloadCoordinator.canReloadWorkspaceEngine,
    selectedWorkspaceEndpoint?.workspaceId,
  ]);

  const diagnosticsCopyPaletteItem = useMemo<PaletteItem>(() => ({
    id: "diagnostics.copy",
    title: t("session.cmd_diagnostics_copy_title"),
    detail: t("session.cmd_diagnostics_copy_detail"),
    searchText: "logs share diagnostics debug support bundle troubleshoot copy report issue",
    action: async () => {
      setCommandPaletteOpen(false);
      try {
        const json = await buildCommandDiagnosticsBundle();
        await navigator.clipboard.writeText(json);
        toast.success(t("session.diagnostics_copied"));
      } catch (error) {
        toast.error(t("session.diagnostics_failed"), { description: describeRouteError(error) });
      }
    },
  }), [buildCommandDiagnosticsBundle]);

  const diagnosticsExportPaletteItem = useMemo<PaletteItem>(() => ({
    id: "diagnostics.export",
    title: t("session.cmd_diagnostics_export_title"),
    detail: t("session.cmd_diagnostics_export_detail"),
    searchText: "logs export diagnostics debug support bundle save file json download",
    action: async () => {
      setCommandPaletteOpen(false);
      try {
        const json = await buildCommandDiagnosticsBundle();
        const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
        downloadTextAsFile(`jugglework-diagnostics-${timestamp}.json`, json, "application/json");
        toast.success(t("session.diagnostics_exported"));
      } catch (error) {
        toast.error(t("session.diagnostics_failed"), { description: describeRouteError(error) });
      }
    },
  }), [buildCommandDiagnosticsBundle]);

  const nextSessionTabPaletteItem = useMemo<PaletteItem>(() => ({
    id: "session-tab.next",
    title: "Next session tab",
    detail: "Switch to the next session in this workspace",
    meta: "Cmd/Ctrl+T",
    searchText: "next session tab switch forward",
    action: () => {
      setCommandPaletteOpen(false);
      goToNextSessionTab();
    },
  }), [goToNextSessionTab]);

  const prevSessionTabPaletteItem = useMemo<PaletteItem>(() => ({
    id: "session-tab.previous",
    title: "Previous session tab",
    detail: "Switch to the previous session in this workspace",
    meta: "Cmd/Ctrl+Shift+T",
    searchText: "previous session tab switch back",
    action: () => {
      setCommandPaletteOpen(false);
      goToPrevSessionTab();
    },
  }), [goToPrevSessionTab]);

  const reloadConfigPaletteItem = useMemo<PaletteItem>(() => ({
    id: "reload-opencode-config",
    title: t("session.cmd_reload_config_title"),
    detail: t("session.cmd_reload_config_detail"),
    meta: reloadCoordinator.canReloadWorkspaceEngine
      ? t("config.reload_engine")
      : t("system.reload_unavailable"),
    searchText: "reload opencode config providers models mcp jsonc refresh re-read engine restart",
    action: () => {
      setCommandPaletteOpen(false);
      if (!reloadCoordinator.canReloadWorkspaceEngine) return;
      void reloadCoordinator.reloadWorkspaceEngine();
    },
  }), [reloadCoordinator.canReloadWorkspaceEngine, reloadCoordinator.reloadWorkspaceEngine]);

  const handleReorderWorkspaces = useCallback((workspaceIds: string[]) => {
    const activeWorkspaceIds = new Set(workspacesRef.current.map((workspace) => workspace.id));
    const nextOrderIds: string[] = [];
    const nextOrderIdSet = new Set<string>();

    for (const id of workspaceIds) {
      if (!activeWorkspaceIds.has(id) || nextOrderIdSet.has(id)) continue;
      nextOrderIds.push(id);
      nextOrderIdSet.add(id);
    }

    for (const workspace of workspacesRef.current) {
      if (nextOrderIdSet.has(workspace.id)) continue;
      nextOrderIds.push(workspace.id);
      nextOrderIdSet.add(workspace.id);
    }

    workspaceOrderIdsRef.current = nextOrderIds;
    setWorkspaceOrderIds(nextOrderIds);
    writeWorkspaceOrderIds(nextOrderIds);
    setWorkspaces((current) => orderRouteWorkspaces(current, nextOrderIds));
  }, []);

  const handleArchiveSession = useCallback(
    async (sessionId: string, archived: boolean) => {
      if (!opencodeClient) return;
      try {
        await setSessionArchived(
          opencodeClient,
          sessionId,
          archived,
          selectedWorkspaceRoot || undefined,
        );
        await refreshRouteState();
      } catch (error) {
        console.error("[session-route] archive session failed", error);
        toast.error(
          archived
            ? t("session_management.archive_failed")
            : t("session_management.unarchive_failed"),
          { description: describeRouteError(error) },
        );
      }
    },
    [opencodeClient, refreshRouteState, selectedWorkspaceRoot],
  );

  const handleCreateWorkspace = useCallback(async (
    preset: WorkspacePreset,
    folder: string | null,
    options?: CreateWorkspaceOptions & Pick<LocalWorkspaceCreateInput, "motionImport" | "motionReference">,
  ) => {
    if (!folder) return;
    const navigationGeneration = ++workspaceNavigationGenerationRef.current;
    const projectLabel = options?.projectLabel?.trim() ?? "";
    setCreateWorkspaceBusy(true);
    setCreateWorkspaceError(null);
    try {
      const workspaceName = folderNameFromPath(folder);
      if (!client) {
        throw new Error("JuggleWork server is unavailable. Start or reconnect the server before creating a workspace.");
      }
      const created = await createLocalWorkspaceForRuntime(client, {
        folderPath: folder,
        name: workspaceName,
        preset,
        motionTemplate: options?.motionTemplate,
        motionImport: options?.motionImport,
        motionProjectId: options?.motionProjectId,
        motionReference: options?.motionReference,
      });
      const list = created.list;
      const targetWorkspaceId = created.workspaceId;
      const targetWorkspace = created.workspace;
      // First workspace on a fresh install: the JuggleWork server was started
      // engine-less (it only spawns OpenCode at boot when a workspace already
      // exists), so sessions would hang forever. This boots the engine when
      // it isn't running, same as the old /welcome flow did.
      if (isDesktopRuntime()) {
        const info = await ensureDesktopLocalJuggleWorkConnection({
          route: "session",
          workspace: targetWorkspace,
          allWorkspaces: list.workspaces,
        }).catch(() => undefined);
        if (info) void prefetchCreatedWorkspaceProviders(targetWorkspace, {
          baseUrl: info.baseUrl, token: info.ownerToken?.trim() || info.clientToken,
        });
      } else {
        void prefetchCreatedWorkspaceProviders(targetWorkspace, { baseUrl, token });
      }
      setCreateWorkspaceOpen(false);
      // Mark onboarding complete so the /welcome redirect never fires again.
      local.setPrefs((prev) => ({ ...prev, hasCompletedOnboarding: true }));
      await refreshRouteState();
      if (targetWorkspaceId) {
        if (projectLabel) {
          writeWorkspaceProjectDimension(targetWorkspaceId, {
            label: projectLabel,
          });
        }
        if (!options?.motionProjectId) captureAnalyticsEvent("workspace_created", { workspace_type: "local" });
        if (workspaceNavigationGenerationRef.current === navigationGeneration) {
          setLegacySelectedWorkspaceId(targetWorkspaceId);
          writeActiveWorkspaceId(targetWorkspaceId);
          const last = targetWorkspace.projectType === 'motion' ? readLastSessionFor(targetWorkspaceId) : null;
          navigateToWorkspaceSession(targetWorkspaceId, last || null, { replace: true });
        }
      }
    } catch (error) {
      setCreateWorkspaceError(describeWorkspaceCreateError(error));
    } finally {
      setCreateWorkspaceBusy(false);
    }
  }, [baseUrl, token, client, local, navigateToWorkspaceSession, refreshRouteState]);

  function createMotionWorkspace(folder: string, options: Pick<LocalWorkspaceCreateInput, "motionReference" | "motionTemplate" | "motionImport">) {
    if (!motionEnabledRef.current || createWorkspaceBusy) return;
    if (workspaces.length && checkDesktopRestriction({ restriction: "allowMultipleWorkspaces" })) {
      setCreateWorkspaceError("组织管理员已限制添加工作区。");
      return;
    }
    void handleCreateWorkspace("starter", folder, options);
  }

  const pickMotionDirectory = () => pickDirectory({ title: "选择视频工程空目录" }) as Promise<string | null>;

  const createWorkspaceControlAction = useMemo<JuggleWorkControlAction>(() => ({
    id: "workspace.create",
    label: "Create a local workspace",
    description: "Create a workspace at the given folder path without showing the file picker dialog, optionally labeling its project for analytics.",
    sideEffect: "mutation",
    requiresArgs: true,
    args: [
      { name: "path", type: "string", required: true, description: "Absolute folder path for the new workspace." },
      { name: "projectLabel", type: "string", required: false, description: "Optional project name used to group the workspace's sessions in analytics." },
    ],
    execute: async (args) => {
      const parsed = args as { path?: string; projectLabel?: string } | undefined;
      const folder = parsed?.path?.trim();
      if (!folder) return { ok: false, error: "path is required" };
      const trimmedLabel = parsed?.projectLabel?.trim() ?? "";
      await handleCreateWorkspace("starter", folder, trimmedLabel ? { projectLabel: trimmedLabel } : undefined);
      return { path: folder };
    },
  }), [handleCreateWorkspace]);
  useControlAction(createWorkspaceControlAction);

  const handleCreateRemoteWorkspace = useCallback(async (input: {
    juggleworkHostUrl?: string | null;
    juggleworkToken?: string | null;
    directory?: string | null;
    displayName?: string | null;
  }) => {
    const baseUrlValue = input.juggleworkHostUrl?.trim() ?? "";
    if (!baseUrlValue) return false;
    setCreateWorkspaceRemoteBusy(true);
    setCreateWorkspaceRemoteError(null);
    try {
      const remoteType: "jugglework" = "jugglework";
      const payload = {
        baseUrl: baseUrlValue,
        juggleworkHostUrl: baseUrlValue,
        juggleworkToken: input.juggleworkToken?.trim() || null,
        displayName: input.displayName?.trim() || null,
        directory: input.directory?.trim() || null,
        remoteType,
      };
      let list: WorkspaceList | null = null;
      if (isDesktopRuntime()) {
        list = await workspaceCreateRemote(payload);
      } else if (client) {
        list = await client.createRemoteWorkspace(payload).catch(() => null);
      }
      if (!list) {
        throw new Error("JuggleWork server is unavailable. Start or reconnect the server before connecting a remote workspace.");
      }
      const createdId = resolveWorkspaceListSelectedId(list) || list.workspaces[list.workspaces.length - 1]?.id || "";
      if (createdId) {
        await workspaceSetSelected(createdId).catch(() => undefined);
        await workspaceSetRuntimeActive(createdId).catch(() => undefined);
      }
      setCreateWorkspaceOpen(false);
      // Mark onboarding complete so the /welcome redirect never fires again.
      local.setPrefs((prev) => ({ ...prev, hasCompletedOnboarding: true }));
      await refreshRouteState();
      return true;
    } catch (error) {
      setCreateWorkspaceRemoteError(error instanceof Error ? error.message : t("app.unknown_error"));
      return false;
    } finally {
      setCreateWorkspaceRemoteBusy(false);
    }
  }, [client, local, refreshRouteState]);

  const videos = useMemo(() => workspaces.flatMap(w =>
    w.workspaceType === "local" && !w.hidden && w.path && w.projectType === "motion" && w.motionProjectId
      ? [{ path: w.path, title: w.displayNameResolved || w.name, projectId: w.motionProjectId }] : []), [workspaces]);
  const openVideo = ({ path, projectId }: typeof videos[number]) => {
    if (motionEnabledRef.current) void handleCreateWorkspace("starter", path, { motionProjectId: projectId });
  };

  return (
    <WorkspaceProvider
      client={opencodeClient}
      opencodeBaseUrl={opencodeBaseUrl}
      selectedWorkspaceRoot={selectedWorkspaceRoot}
    >
    <DesktopPetHost coordinatorIds={coordinatorSessionIdsByWorkspace} workspaces={workspaces} endpointForWorkspace={endpointForWorkspace}
      contextKey={queueContextKey} canSendQueued={(workspaceId, sessionId) => {
        if (workspaceId === selectedWorkspaceId) return Boolean(surfaceProps && canAcceptTask &&
          !surfaceProps.resolveSessionModelProps(sessionId).taskSubmissionDisabled);
        return !loading && !errorsByWorkspaceId[workspaceId] && workspaceActivationErrorId !== workspaceId &&
          !routeError?.startsWith(`[workspace_activation:${workspaceId}]`) && hostMarketplace.readiness !== "activating";
      }}
      defaultModel={local.prefs.defaultModel} defaultVariant={local.prefs.modelVariant ?? null}
      selectedWorkspaceId={selectedWorkspaceId} selectedSend={surfaceProps?.onSendDraft ?? null}
      reloadBusy={reloadCoordinator.reloadBusy} cloudSignedIn={denAuth.isSignedIn} cloudAuthStatus={denAuth.status}
      onOpen={(workspaceId, sessionId) => { navigateToWorkspaceSession(workspaceId, sessionId); }}
      onOpenApp={() => { navigateToWorkspaceSession(selectedWorkspaceId); }}
    />
    {opencodeClient && selectedWorkspaceEndpoint && opencodeBaseUrl && selectedWorkspaceServerToken ? (
      <ReactSessionRuntime
        // Use the server-side workspace id (the one without the `rem_`
        // prefix) so the React Query cache keys session-sync writes match
        // the keys SessionSurface reads from. Otherwise events arrive but
        // the UI never sees them and gets stuck on "thinking".
        workspaceId={selectedWorkspaceEndpoint.workspaceId}
        sessionId={selectedSessionId}
        activeSessionIds={trackedSelectedWorkspaceSessionIds}
        sessions={sessionsByWorkspaceId[selectedWorkspaceId] ?? []}
        opencodeBaseUrl={opencodeBaseUrl}
        juggleworkToken={selectedWorkspaceServerToken}
        interactionClient={selectedWorkspaceEndpoint.client}
        onSessionCreated={handleRuntimeSessionCreated}
        onSessionDeleted={(sessionId) => {
          setSessionAgentChoice(selectedWorkspaceId, sessionId, null);
          handleRuntimeSessionDeleted(sessionId);
        }}
      />
    ) : null}
    <MotionHandoffContext.Provider value={motionSource}>
    <SessionSurfaceVisibilityProvider surfaceVisible={props.surfaceVisible ?? true}>
    <SessionPage
      embedded={props.embedded}
      computerUseKind={computerUseChatKind(selectedWorkspace, props.embedded)}
      animationIntent={animationIntent}
      onAnimationIntentConsumed={consumeAnimationIntent}
      animationTarget={animationTarget}
      onAnimationTargetChange={setAnimationTarget}
      onReturnToShot={shot => setMotionEditorTarget({ ...shot, shot })}
      motionEditorTarget={motionEnabled ? motionEditorTarget : null}
      onMotionEditorTargetConsumed={consumeMotionEditorTarget}
      selectedSessionId={selectedSessionId}
      selectedWorkspaceId={selectedWorkspaceId}
      selectedWorkspaceDisplay={selectedWorkspace ? {
        id: selectedWorkspace.id,
        name: selectedWorkspace.name ?? undefined,
        displayName: selectedWorkspace.displayNameResolved,
        workspaceType: selectedWorkspace.workspaceType,
      } : { workspaceType: "local" }}
      selectedWorkspaceRoot={selectedWorkspaceRoot}
      selectedWorkspaceError={selectedWorkspaceError}
      runtimeWorkspaceId={selectedWorkspaceEndpoint?.workspaceId || null}
      opencodeBaseUrl={opencodeBaseUrl}
      workspaces={workspaces.filter(isOrdinaryWorkspace)}
      clientConnected={canAcceptTask}
      juggleworkServerClient={selectedWorkspaceEndpoint?.client ?? client}
      environmentClient={client}
      juggleworkServerToken={selectedWorkspaceServerToken}
      developerMode={developerMode}
      busyHint={effectiveLoading ? t("session.loading_detail") : null}
      startupPhase={effectiveLoading ? "nativeInit" : "ready"}
      providerConnectedIds={providerConnectedIds}
      hasUsableModel={hasUsableModel}
      providers={providers}
      onOpenSettings={() => handleOpenSettings("/settings/preferences")}
      onOpenProviderAuth={() => sessionProviderAuthStore.openProviderAuthModal({ returnFocusTarget: "composer" })}
      providerAuthModal={sessionProviderAuthSnapshot.providerAuthModalOpen ? {
        open: true,
        loading: false,
        submitting: sessionProviderAuthSnapshot.providerAuthBusy,
        error: sessionProviderAuthSnapshot.providerAuthError,
        preferredProviderId: sessionProviderAuthSnapshot.providerAuthPreferredProviderId,
        workerType: sessionProviderAuthSnapshot.providerAuthWorkerType,
        providers: sessionProviderAuthSnapshot.providerAuthProviders.filter(
          (provider) =>
            !isProviderHiddenFromConnectUi(provider.id) &&
            !isDesktopProviderBlocked({ providerId: provider.id, checkRestriction: checkDesktopRestriction, allowedModels }),
        ),
        connectedProviderIds: providerConnectedIds,
        authMethods: Object.fromEntries(
          Object.entries(sessionProviderAuthSnapshot.providerAuthMethods).filter(
            ([providerId]) =>
              !isProviderHiddenFromConnectUi(providerId) &&
              !isDesktopProviderBlocked({ providerId, checkRestriction: checkDesktopRestriction, allowedModels }),
          ),
        ),
        onSelect: sessionProviderAuthStore.startProviderAuth,
        onSubmitApiKey: async (providerId, apiKey) => {
          const result = await sessionProviderAuthStore.submitProviderApiKey(providerId, apiKey);
          modelPicker.setRecentProviderIds(new Set([providerId]));
          modelPicker.setQuery("");
          modelPicker.setOpen(true);
          return result;
        },
        onConnectCustomProvider: async (input) => {
          const result = await sessionProviderAuthStore.connectCustomProvider(input);
          modelPicker.setRecentProviderIds(new Set([input.providerId]));
          modelPicker.setQuery("");
          modelPicker.setOpen(true);
          return result;
        },
        onConnectCloudProvider: async (cloudProviderId) => {
          const result = await sessionProviderAuthStore.connectCloudProvider(cloudProviderId);
          modelPicker.setRecentProviderIds(new Set([cloudProviderId]));
          modelPicker.setQuery("");
          modelPicker.setOpen(true);
          return result;
        },
        onSubmitOAuth: sessionProviderAuthStore.completeProviderAuthOAuth,
        onRefreshProviders: sessionProviderAuthStore.refreshProvidersForConnectionTransition,
        onClose: () => sessionProviderAuthStore.closeProviderAuthModal(),
      } : null}
      settingsSlot={(sessionId, close) => (
        <SettingsSurface
          embedded
          initialPath="extensions"
          workspaceId={selectedWorkspaceId}
          skillSessionId={props.surfaceVisible === false ? undefined : sessionId}
          onTrySkill={(skill, prompt) => {
            prepareSkillDraft(sessionId, skill, prompt);
            close();
            requestAnimationFrame(() => requestComposerFocus(sessionId, "control"));
          }}
          onClose={close}
        />
      )}
      terminalOpen={terminalOpen}
      onTerminalOpenChange={setTerminalOpen}
      onSessionTabsChange={(tabs) => {
        sessionTabNavRef.current = { ...sessionTabNavRef.current, options: tabs };
      }}
      sidebar={{
        workspaceSessionGroups,
        selectedWorkspaceId,
        selectedSessionId,
        developerMode: false,
        sessionStatusById: sidebarSessionStatusById,
        connectingWorkspaceId: null,
        workspaceConnectionStateById,
        newTaskDisabled: !canAcceptTask,
        isTaskCreationPending: (workspaceId) => manualSessionCreation.pending(manualSessionCreationKey(
          endpointForWorkspace(workspaces.find((item) => item.id === workspaceId) ?? null)?.opencodeBaseUrl ?? baseUrl,
          workspaceId,
          endpointForWorkspace(workspaces.find((item) => item.id === workspaceId) ?? null)?.token,
        )),
        sidebarHydratedFromCache: Object.values(sessionsByWorkspaceId).some((list) => list.length > 0),
        startupPhase: effectiveLoading ? "nativeInit" : "ready",
        onSelectWorkspace: async (workspaceId) => {
          if (
            workspaceId === selectedWorkspaceId &&
            workspaceActivationErrorId !== workspaceId &&
            !startupWorkspaceActivationFailed
          ) return true;
          const navigationGeneration = ++workspaceNavigationGenerationRef.current;
          setLegacySelectedWorkspaceId(workspaceId);
          writeActiveWorkspaceId(workspaceId || null);
          const workspace = workspaces.find((item) => item.id === workspaceId);
          if (client && workspace) {
            void loadWorkspaceSessionsInBackground([workspace], {
              selectedWorkspaceId: workspaceId,
            });
          }
          // Fire Tauri updates but don't await them — they're bookkeeping and
          // awaiting 2 IPC roundtrips on every click used to stall rapid
          // workspace switches behind a queue.
          if (isDesktopRuntime()) {
            void workspaceSetSelected(workspaceId).catch(() => undefined);
            void workspaceSetRuntimeActive(workspaceId).catch(() => undefined);
          }
          // Keep the server registry aligned with navigation. This operation
          // is non-destructive; configuration changes are applied separately
          // through the active-run-gated engine reload path.
          if (workspaceId && !await activateWorkspaceForNavigation(workspaceId)) {
            if (workspace?.workspaceType === "remote") {
              // A remote workspace whose worker was redeployed has a dead URL:
              // activation fails fast while session-list retries keep running.
              // Navigating anyway lands the user on the broken workspace so
              // the "workspace redeployed — update connection" card is visible
              // instead of silently staying on the previous local workspace.
              setErrorsByWorkspaceId((current) => ({
                ...current,
                [workspaceId]: current[workspaceId]?.trim() || t("workspace_list.remote_worker_rebuilt_hint"),
              }));
              setWorkspaceConnectionOverrides((current) => ({
                ...current,
                [workspaceId]: current[workspaceId]?.status === "error"
                  ? current[workspaceId]
                  : {
                      status: "error",
                      message: t("workspace_list.remote_worker_rebuilt_hint"),
                      checkedAt: Date.now(),
                      reason: "worker_unreachable",
                    },
              }));
              navigateToWorkspaceSession(workspaceId);
            }
            return false;
          }
          if (workspaceNavigationGenerationRef.current !== navigationGeneration) return false;
          // If we remember what the user last opened here and that session
          // still exists in our local list, navigate. Otherwise stay put.
          const remembered = readLastSessionFor(workspaceId);
          if (remembered && remembered !== selectedSessionId) {
            const known = sessionsByWorkspaceId[workspaceId];
            if (known?.some((session) => session?.id === remembered)) {
              navigateToWorkspaceSession(workspaceId, remembered);
            } else {
              navigateToWorkspaceSession(workspaceId);
            }
          } else {
            navigateToWorkspaceSession(workspaceId);
          }
          return true;
        },
        onExpandWorkspace: (workspaceId) => {
          refreshWorkspaceGroups(workspaceId);
          const workspace = workspaces.find((item) => item.id === workspaceId);
          if (!client || !workspace) return;
          void loadWorkspaceSessionsInBackground([workspace]);
        },
        onOpenSession: (workspaceId, sessionId) => {
          openSessionForNavigation(workspaceId, sessionId);
        },
        onPrefetchSession: () => {},
        onCreateTaskInWorkspace: (workspaceId, groupId) => {
          void handleCreateTaskInWorkspace(workspaceId, { groupId });
        },
        onCreateTaskWithPrompt: (workspaceId, prompt) => {
          void handleCreateTaskInWorkspace(workspaceId, { prompt });
        },
        onOpenRenameWorkspace: handleOpenRenameWorkspace,
        onShareWorkspace: handleShareWorkspace,
        onRevealWorkspace: (id) => void handleRevealWorkspace(id),
        onRecoverWorkspace: (workspaceId) => runRemoteWorkspaceConnectionCheck(workspaceId, "recover"),
        onTestWorkspaceConnection: (workspaceId) => runRemoteWorkspaceConnectionCheck(workspaceId, "test"),
        onEditWorkspaceConnection: remoteWorkspaceConnectionEditor.open,
        onForgetWorkspace: (id) => void handleForgetWorkspace(id),
        onOpenCreateWorkspace: handleOpenCreateWorkspace,
        onOpenCreateLocalWorkspace: handleOpenCreateLocalWorkspace,
        onOpenConnectRemoteWorkspace: handleOpenConnectRemoteWorkspace,
        onOpenTaskSearch: () => setSessionSearchOpen(true),
        onOpenAccount: () => handleOpenSettings("/settings/cloud-account"),
        onOpenHome: () => navigateToWorkspaceSession(sidebarActiveWorkspaceId, selectedSessionId),
        onOpenApps: () => navigate(workspaceAppsRoute(sidebarActiveWorkspaceId)),
        onOpenChat: () => navigate(workspaceChatRoute(sidebarActiveWorkspaceId)),
        onOpenReviews: () => navigate(workspaceReviewsRoute(sidebarActiveWorkspaceId)),
        onReorderWorkspaces: handleReorderWorkspaces,
      }}
      surface={surfaceProps ? {
        ...surfaceProps,
        onCreateNewSession: () => handleCreateTaskInWorkspace(selectedWorkspaceId),
      } : null}
      history={{
        canUndo: false,
        canRedo: false,
        busyAction: null,
        onUndo: () => {},
        onRedo: () => {},
      }}
      sessionLoadingById={(sessionId) => effectiveLoading && Boolean(sessionId && sessionId === selectedSessionId)}
      shareWorkspaceModal={
        shareWorkspaceState.shareWorkspaceOpen
          ? {
              open: true,
              onClose: shareWorkspaceState.closeShareWorkspace,
              workspaceName: shareWorkspaceState.shareWorkspaceName,
              workspaceDetail: shareWorkspaceState.shareWorkspaceDetail,
              fields: shareWorkspaceState.shareFields,
              remoteAccess:
                isDesktopRuntime() && shareWorkspaceState.shareWorkspace?.workspaceType === "local"
                  ? {
                      enabled: juggleworkServerSettings.remoteAccessEnabled === true,
                      busy: remoteAccessRestart.busy,
                      error: remoteAccessRestart.error,
                      status: remoteAccessRestart.status,
                      onSave: handleSaveShareRemoteAccess,
                    }
                  : undefined,
              note: shareWorkspaceState.shareNote,
              onExportConfig:
                shareWorkspaceState.exportDisabledReason === null
                  ? () => {
                      const id = shareWorkspaceState.shareWorkspaceId;
                      if (!id) return;
                      void handleExportWorkspaceConfig(id);
                    }
                  : undefined,
              exportDisabledReason: shareWorkspaceState.exportDisabledReason,
            }
          : null
      }
      safeStringify={safeStringify}
      onRenameSession={
        opencodeClient
          ? async (sessionId, nextTitle) => {
              const trimmed = nextTitle.trim();
              if (!trimmed) return;
              await opencodeClient.session.update({
                sessionID: sessionId,
                title: trimmed,
                directory: selectedWorkspaceRoot || undefined,
              });
              await refreshRouteState();
            }
          : undefined
      }
      onDeleteSession={
        client && selectedWorkspaceId
          ? async (sessionId) => {
              const endpoint = endpointForWorkspace(selectedWorkspace);
              if (!endpoint) return;
              await endpoint.client.deleteSession(endpoint.workspaceId, sessionId);
              promptSuggestionsStore.removeSession(endpoint.client.baseUrl, endpoint.workspaceId, sessionId);
              clearSessionModelChoice(selectedWorkspaceId, sessionId);
              setSessionAgentChoice(selectedWorkspaceId, sessionId, null);
              if (selectedSessionId === sessionId) {
                navigateToWorkspaceSession(selectedWorkspaceId);
              }
              await refreshRouteState();
            }
          : undefined
      }
      onArchiveSession={opencodeClient ? handleArchiveSession : undefined}
      statusBar={{
        loading: showPreparingStatus,
        reloadBusy: reloadCoordinator.reloadBusy,
        reloadError: reloadCoordinator.reloadError,
        juggleWorkConnectState: sessionMcpMaintenance,
      }}
      notFoundMessage={routeNotFoundMessage}
      onAccessibleTargetsChange={setPaletteAccessibleTargets}
    />
    </SessionSurfaceVisibilityProvider>
    </MotionHandoffContext.Provider>
    {motionEnabled && props.motionHost && createPortal(
      <MotionWorkshopPage
        onAnimate={workshopPlugins.allows("hyperframes") && selectedWorkspace?.workspaceType === "local" &&
          !selectedWorkspace.fileAssistantManaged && !isSandboxWorkspace(selectedWorkspace) &&
          window.__JUGGLEWORK_ELECTRON__?.hyperframesChatEnabled
          ? () => {
              if (!selectedSessionId) {
                void handleCreateTaskInWorkspace(selectedWorkspace.id, { animation: true });
                return;
              }
              setAnimationIntent({ workspaceId: selectedWorkspace.id, sessionId: selectedSessionId });
              navigateToWorkspaceSession(selectedWorkspace.id, selectedSessionId);
            } : undefined}
        videos={videos} busy={createWorkspaceBusy} error={createWorkspaceError}
        referenceClient={client && isLoopbackJuggleWorkServerUrl(client.baseUrl) ? client : null}
        onCreateFromReference={reference => {
          openCreateWorkspace("motion");
          setMotionReference(reference);
        }}
        onCreate={template => {
          openCreateWorkspace("motion");
          setMotionTemplate(template);
        }}
        onOpen={openVideo}
      />, props.motionHost)}
    {createWorkspaceInitialScreen === "motion" ? motionEnabled && createWorkspaceOpen && (
      motionReference ? <MotionReferenceCreateDialog
        busy={createWorkspaceBusy} error={createWorkspaceError}
        onClose={() => setCreateWorkspaceOpen(false)} onPick={pickMotionDirectory}
        onCreate={folder => createMotionWorkspace(folder, { motionReference })}
      /> : <MotionWorkshop
        handoff={handoff}
        initialTemplate={motionTemplate}
        videos={videos}
        busy={createWorkspaceBusy} error={createWorkspaceError}
        onClose={() => setCreateWorkspaceOpen(false)}
        onPick={pickMotionDirectory}
        onCreate={(folder, motionTemplate) => {
          if (handoff && (motionSource?.workspaceId !== handoff.workspaceId || motionSource.sessionId !== handoff.sessionId)) return;
          createMotionWorkspace(folder, { motionTemplate,
            motionImport: handoff && "jobId" in handoff ? { ...handoff, authorized: true } : undefined,
          });
        }}
        onOpen={openVideo}
      />
    ) : <CreateWorkspaceModal
      open={createWorkspaceOpen}
      initialScreen={createWorkspaceInitialScreen}
      onClose={() => {
        setCreateWorkspaceOpen(false);
        setCreateWorkspaceError(null);
      }}
      onConfirm={handleCreateWorkspace}
      onConfirmRemote={handleCreateRemoteWorkspace}
      onPickFolder={() => pickDirectory({ title: t("onboarding.authorize_folder") }) as Promise<string | null>}
      submitting={createWorkspaceBusy}
      localError={createWorkspaceError}
      remoteSubmitting={createWorkspaceRemoteBusy}
      remoteError={createWorkspaceRemoteError}
    />}
    <CreateRemoteWorkspaceModal
      open={remoteWorkspaceConnectionEditor.workspace !== null}
      onClose={remoteWorkspaceConnectionEditor.close}
      onConfirm={(input) => void remoteWorkspaceConnectionEditor.save(input)}
      initialValues={remoteWorkspaceConnectionEditor.initialValues}
      submitting={remoteWorkspaceConnectionEditor.busy}
      error={remoteWorkspaceConnectionEditor.error}
      title={t("dashboard.edit_remote_workspace_title")}
      subtitle={t("dashboard.edit_remote_workspace_subtitle")}
      confirmLabel={t("dashboard.edit_remote_workspace_confirm")}
    />
    <RenameWorkspaceModal
      open={renameWorkspaceId !== null}
      title={renameWorkspaceTitle}
      busy={renameWorkspaceBusy}
      canSave={!renameWorkspaceBusy && renameWorkspaceTitle.trim().length > 0}
      onClose={() => {
        if (renameWorkspaceBusy) return;
        setRenameWorkspaceId(null);
        setRenameWorkspaceTitle("");
      }}
      onSave={() => void handleSaveRenameWorkspace()}
      onTitleChange={setRenameWorkspaceTitle}
    />
    <CommandPalette
      open={commandPaletteOpen}
      onClose={() => setCommandPaletteOpen(false)}
      onCreateNewSession={() => {
        if (selectedWorkspaceId) {
          void handleCreateTaskInWorkspace(selectedWorkspaceId);
        }
      }}
      onOpenSession={openSessionForNavigation}
      onOpenSettings={(route) => handleOpenSettings(route ?? "/settings/preferences")}
      onOpenModelPicker={() => {
        setModelPickerSessionId(null);
        modelPicker.setQuery("");
        modelPicker.setRecentProviderIds(new Set());
        window.requestAnimationFrame(() => modelPicker.setOpen(true));
      }}
      selectedModelLabel={modelLabel}
      accessibleTargets={paletteAccessibleTargets}
      onOpenAccessibleTarget={(target) => {
        try {
          window.dispatchEvent(new CustomEvent("jugglework-open-accessible-target", { detail: target }));
        } catch {
          // ignore event dispatch failures
        }
      }}
      onHideAccessibleTarget={(target) => {
        try {
          window.dispatchEvent(new CustomEvent("jugglework-hide-accessible-target", { detail: target }));
        } catch {
          // ignore event dispatch failures
        }
      }}
      sessions={paletteSessionOptions}
      sessionGroups={paletteSessionGroups}
      currentSessionForGroupMove={currentSessionForGroupMove}
      currentSessionGroupId={currentSessionGroupId}
      onMoveCurrentSessionToGroup={handleMoveCurrentSessionToGroup}
      extraItems={[...(sessionFindPaletteItem ? [sessionFindPaletteItem] : []), sessionSearchPaletteItem, ...terminalPaletteItems, developerModePaletteItem, diagnosticsCopyPaletteItem, diagnosticsExportPaletteItem, nextSessionTabPaletteItem, prevSessionTabPaletteItem, reloadConfigPaletteItem]}
      listAgents={listAgents}
      selectedAgent={resolveAgentForSession(paletteSessionId)}
      onSelectAgent={(agent) => setSelectedAgent(agent, paletteSessionId)}
    />
    <SessionSearchDialog
      open={sessionSearchOpen}
      onClose={() => setSessionSearchOpen(false)}
      sessions={paletteSessionOptions}
      fetchMessages={sessionSearchFetcher}
      onOpenSession={openSessionForNavigation}
    />
    <ModelPickerModal
      open={modelPicker.open}
      options={modelPicker.options}
      loadState={modelPicker.loadState}
      preview={modelPicker.preview}
      query={modelPicker.query}
      setQuery={modelPicker.setQuery}
      subtitle={selectedModelUnavailable ? t("model_picker.unavailable_subtitle") : undefined}
      target={modelPickerTargetSessionId ? "session" : "default"}
      current={resolveModelForSession(modelPickerTargetSessionId).model ?? ({ providerID: "", modelID: "" } satisfies ModelRef)}
      onSelect={(next: ModelRef) => {
        const focusSessionId = modelPickerTargetSessionId ?? selectedSessionId;
        applyModelSelection(next, modelPickerTargetSessionId);
        setModelPickerSessionId(null);
        modelPicker.setOpen(false);
        if (focusSessionId) requestComposerFocus(focusSessionId, "model-picker");
      }}
      disabledProviders={disabledProviderIds}
      onBehaviorChange={() => {}}
      onToggleProvider={async (providerId, enable) => {
        if (!opencodeClient) return;
        try {
          const config = unwrap(await opencodeClient.config.get());
          const current = disabledProvidersFromConfig(config);
          const next = enable
            ? current.filter((id: string) => id !== providerId)
            : [...current, providerId];
          const result = await updateManagedDisabledProviders({
            opencodeClient,
            juggleworkClient: selectedWorkspaceEndpoint?.client ?? null,
            workspaceId: selectedWorkspaceEndpoint?.workspaceId ?? null,
            workspaceType: selectedWorkspace?.workspaceType ?? "local",
            disabledProviders: next,
            currentConfig: config,
            markReloadRequired: () => {
              reloadCoordinator.markReloadRequired("config", {
                type: "config",
                name: "runtime-opencode-config.json",
                action: "updated",
              });
            },
          });
          setDisabledProviderIds(result.disabledProviders);
        } catch {}
      }}
      onOpenSettings={() => {
        // "Connect a provider" — land on the providers page, not the settings
        // landing tab. Same target as onOpenSettingsSection("providers").
        modelPicker.setOpen(false);
        handleOpenSettings("/settings/ai");
      }}
      onClose={() => { modelPicker.setOpen(false); modelPicker.setRecentProviderIds(new Set()); setModelPickerSessionId(null); }}
    />
    </WorkspaceProvider>
  );
}
