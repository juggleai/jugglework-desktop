import { useSyncExternalStore } from "react";

import { applyEdits, modify, parse } from "jsonc-parser";
import type {
  ProviderAuthAuthorization,
  ProviderListResponse,
} from "@opencode-ai/sdk/v2/client";

import { t } from "../../../../i18n";
import {
  createDenClient,
  readDenSettings,
  readDenUserId,
  type DenOrgLlmProvider,
  type DenOrgLlmProviderConnection,
} from "../../../../app/lib/den";
import { unwrap, waitForHealthy } from "../../../../app/lib/opencode";
import {
  readOpencodeConfig,
  writeOpencodeConfig,
  engineRestart,
  workspaceJuggleWorkRead,
  workspaceJuggleWorkWrite,
} from "../../../../app/lib/desktop";
import {
  isEngineReloadDeferredError,
  JuggleWorkServerError,
} from "../../../../app/lib/jugglework-server";
import type { JuggleWorkServerClient } from "../../../../app/lib/jugglework-server";
import type {
  Client,
  ProviderListItem,
  WorkspaceDisplay,
} from "../../../../app/types";
import { isDesktopRuntime, safeStringify } from "../../../../app/utils";
import {
  compareProviders,
  filterProviderList,
} from "../../../../app/utils/providers";
import { getReactQueryClient } from "../../../infra/query-client";
import { beginPickerPreview, clearPickerPreview, reconcilePickerPreviewGrants } from "../../../infra/model-picker-preview";
import { cloudGroupCatalogKey, ensureProviderListQuery, removeDeletedProviderFromQueries, restoreRecreatedProvider, writePersistedCloudGroupCatalog } from "../../../infra/provider-list-query";
import { confirmManagedProviderScope, isManagedProviderAuthorityRejected, managedProviderConfirmationCurrent, managedProviderEpoch, managedProviderHost, notifyManagedProviderCatalogChanged } from "../../../../app/lib/managed-provider-scope";
import type { JuggleWorkServerStoreSnapshot } from "../jugglework-server-store";
import {
  applyDisabledProviderEntry,
  normalizeDisabledProviders,
  sameDisabledProviderList,
} from "./disabled-providers";

/**
 * The slice of the jugglework-server store this store actually consumes.
 * The settings route passes the full store; the session route passes a
 * lightweight endpoint-backed adapter (previously forced through `as never`).
 */
export type ProviderAuthJuggleWorkServer = {
  getSnapshot: () => Pick<
    JuggleWorkServerStoreSnapshot,
    "juggleworkServerStatus" | "juggleworkServerClient"
  > & {
    juggleworkServerCapabilities: { config?: { read?: boolean; write?: boolean } } | null;
  };
};
import {
  currentDenSessionClearGeneration,
  denSessionClearingEvent,
  denSessionUpdatedEvent,
  type DenSessionClearingDetail,
  type DenSessionUpdatedDetail,
} from "../../../../app/lib/den-session-events";
import { cleanupJuggleWorkCloudMcpAfterSignOut } from "../cloud-mcp-reconciler";
import {
  readWorkspaceCloudStateOwner,
  workspaceCloudStateOwnerAction,
  workspaceCloudStateOwnerIdentity,
  writeWorkspaceCloudStateOwner,
} from "./workspace-cloud-owner";
import {
  readWorkspaceCloudImports,
  withWorkspaceCloudImports,
  type CloudImportedProvider,
} from "../../../../app/cloud/import-state";
import {
  buildRuntimeProviderPatch,
  buildCloudImportedProvider,
  filterImportableCloudOrgProviders,
  formatConfigWithoutCloudProviders,
  getCloudManagedProviderId,
  getCloudProviderEnv,
  isCloudManagedProviderKey,
  isCloudProviderOutOfSync,
  unappliedCloudProviderReloadKey,
  legacyGatewayMirrorEnvName,
  resolveCloudProviderCredentials,
} from "./cloud-provider-config";
import {
  removeGatewayMirror,
  writeGatewayMirror,
} from "./gateway-mirror";
import {
  CloudCleanupError,
  cleanupCloudProviderIndependently,
  describeCloudCleanupFailure,
  registerOrganizationCloudCleanup,
  type CloudCleanupFailure,
} from "./cloud-provider-cleanup";
import {
  buildCustomProviderConfig,
  configuredLocalProvidersFromConfigContent,
  customProviderCredentialEnvEntry,
  customProviderInputFromConfigContent,
  formatConfigWithCustomProvider,
  formatConfigWithoutCustomProvider,
  hasTokenHubConflict,
  normalizeCustomProviderInput,
  validateAudioProviderWrite,
  validateCustomProviderInput,
  type ConfiguredLocalProviderSummary,
  type CustomProviderInput,
} from "./custom-provider-config";
import { loadDeploymentModelCatalog } from "./deployment-model-catalog";
import { dispatchNewProviders } from "../../../../app/lib/provider-events";
import {
  readRuntimeDisabledProviders,
  removeManagedRuntimeDisabledProviders,
  updateManagedDisabledProviders,
  withoutDisabledProviders,
} from "../managed-engine-config";
import {
  DESKTOP_RESTRICTION_OPENCODE_PROVIDER_ID,
  isDesktopProviderBlocked,
  type DesktopAppRestrictionChecker,
} from "../../../../app/cloud/desktop-app-restrictions";
import {
  assertCloudProviderAuthorityCurrent,
  createKeyedSerialQueue,
  createKeyedSingleflight,
  createLatestSyncQueue,
  StaleCloudProviderAuthorityError,
  shouldAdoptWorkspaceSnapshot,
} from "./cloud-provider-sync-queue";
import { resolveGatewayCredentialRepairTarget } from "./gateway-credential-repair";
import { digestGatewayCredential } from "./gateway-credential-digest";

const cloudProviderCatalogSingleflight = createKeyedSingleflight<string, DenOrgLlmProvider[]>();
const cloudProviderConnectionSingleflight =
  createKeyedSingleflight<string, DenOrgLlmProviderConnection>();
const gatewayCredentialRepairSingleflight =
  createKeyedSingleflight<string, boolean>();
const cloudProviderWorkspaceMutationQueue = createKeyedSerialQueue<string>();
const signedOutCleanupInFlight = createKeyedSingleflight<string, boolean>();

/**
 * A 409 reload fence means an active session owns the engine. Falling back to
 * `instance.dispose()` would bypass that fence and abort the very run it is
 * protecting. Only transport/unavailability failures may use the direct
 * OpenCode fallback.
 */
export function shouldFallbackToDirectEngineDispose(error: unknown): boolean {
  return !isEngineReloadDeferredError(error);
}

type ProviderReturnFocusTarget = "none" | "composer";
type CloudProviderSyncReason =
  | "sign_in"
  | "app_launch"
  | "app_resume"
  | "model_picker_open"
  | "new_chat"
  | "settings_cloud_opened";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stableConfigValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableConfigValue);
  }
  if (!isRecord(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, stableConfigValue(value[key])]),
  );
}

function canonicalConfig(raw: string): string | null {
  const parsed: unknown = parse(raw);
  if (parsed === undefined && raw.trim()) return null;
  return JSON.stringify(stableConfigValue(parsed ?? {}));
}

function configsAreSemanticallyEqual(left: string, right: string): boolean {
  if (left === right) return true;
  const leftCanonical = canonicalConfig(left);
  const rightCanonical = canonicalConfig(right);
  return leftCanonical !== null && leftCanonical === rightCanonical;
}

export type ProviderAuthMethod = {
  type: "oauth" | "api" | "cloud";
  label: string;
  methodIndex?: number;
  cloudProviderId?: string;
  description?: string;
  env?: string[];
  modelCount?: number;
};

export type ProviderAuthProvider = {
  id: string;
  name: string;
  env: string[];
};

export type ProviderOAuthStartResult = {
  methodIndex: number;
  authorization: ProviderAuthAuthorization;
};

export type ProviderAuthStoreSnapshot = {
  providerAuthModalOpen: boolean;
  providerAuthBusy: boolean;
  providerAuthError: string | null;
  providerAuthMethods: Record<string, ProviderAuthMethod[]>;
  providerAuthPreferredProviderId: string | null;
  providerAuthWorkerType: "local" | "remote";
  providerAuthProviders: ProviderAuthProvider[];
  cloudOrgProviders: DenOrgLlmProvider[];
  cloudOrgProvidersError: string | null;
  importedCloudProviders: Record<string, CloudImportedProvider>;
  configuredLocalProviders: ConfiguredLocalProviderSummary[];
};

type CreateProviderAuthStoreOptions = {
  client: () => Client | null;
  providers: () => ProviderListItem[];
  providerDefaults: () => Record<string, string>;
  providerConnectedIds: () => string[];
  disabledProviders: () => string[];
  checkDesktopAppRestriction: DesktopAppRestrictionChecker;
  /** `<providerId>/<modelId>` catalog the connected cloud supports; empty when unrestricted. */
  desktopAllowedModels?: () => readonly string[];
  selectedWorkspaceDisplay: () => WorkspaceDisplay;
  providerBaseUrl: () => string;
  selectedWorkspaceRoot: () => string;
  runtimeWorkspaceId: () => string | null;
  ensureRuntimeWorkspaceId?: () => Promise<string | null | undefined>;
  juggleworkServer: ProviderAuthJuggleWorkServer;
  setProviders: (value: ProviderListItem[]) => void;
  setProviderDefaults: (value: Record<string, string>) => void;
  setProviderConnectedIds: (value: string[]) => void;
  setDisabledProviders: (value: string[]) => void;
  /** Without a scope the mark is global (any successful reload clears it).
   *  With `workspaceId` it stays pending until that workspace itself reloads. */
  markOpencodeConfigReloadRequired: (scope?: {
    workspaceId?: string | null;
    global?: boolean;
  }) => void;
  focusPromptSoon?: () => void;
  /** Best-effort notification after lifecycle cleanup changes provider availability. */
  onProviderAvailabilityChanged?: (scope: {
    endpoint: string;
    workspaceId: string;
    workspaceRoot: string;
  }) => void | Promise<void>;
};

type MutableState = {
  providerAuthModalOpen: boolean;
  providerAuthBusy: boolean;
  providerAuthError: string | null;
  providerAuthMethods: Record<string, ProviderAuthMethod[]>;
  providerAuthPreferredProviderId: string | null;
  providerAuthReturnFocusTarget: ProviderReturnFocusTarget;
  cloudOrgProviders: DenOrgLlmProvider[];
  cloudOrgProvidersError: string | null;
  importedCloudProviders: Record<string, CloudImportedProvider>;
  configuredLocalProviders: ConfiguredLocalProviderSummary[];
};

export type ProviderAuthStore = ReturnType<typeof createProviderAuthStore>;

/**
 * Per workspace, the `<workspaceId>::<difference signature>` that already
 * asked the reload coordinator to apply cloud providers (or imported models)
 * the engine has not loaded. Module scope on purpose: the session route and
 * the settings route each build their own store, and re-marking the same
 * recovery from both would be noise. Keyed by workspace so one workspace
 * becoming applied does not re-arm another workspace's unchanged difference.
 */
const lastUnappliedCloudProviderReloadKeys = new Map<string, string>();

/**
 * A gateway credential lives in OpenCode's machine-global auth store. When
 * the engine lists a managed provider but no longer reports it connected, an
 * automatic cloud sync re-installs the credential once. If the control plane
 * keeps returning a credential the gateway rejects, reloading the engine
 * recreates the provider store and would otherwise start the same import
 * again every few seconds. Keep the successful recovery attempt at module
 * scope so store recreation cannot turn a persistent 401 into a reload loop.
 *
 * The key intentionally excludes importedAt: a recovery import rewrites that
 * timestamp even when the Den provider revision is unchanged. A connected
 * engine clears the key and re-arms recovery for a later, independent loss.
 */
const lostGatewayCredentialRecoveryAttempts = new Set<string>();

function lostGatewayCredentialRecoveryKey(input: {
  workspaceId: string;
  importedProvider: CloudImportedProvider;
}): string {
  const imported = input.importedProvider;
  return JSON.stringify([
    input.workspaceId.trim(),
    imported.organizationId?.trim() ?? "",
    imported.cloudProviderId.trim(),
    imported.providerId.trim(),
    imported.updatedAt ?? "",
    imported.providerConfigFingerprint ?? "",
    [...imported.modelIds].sort(),
    imported.gatewayMirror?.key ?? "",
  ]);
}

export function shouldAttemptLostGatewayCredentialRecovery(input: {
  workspaceId: string;
  importedProvider: CloudImportedProvider;
  credentialMissing: boolean;
}): boolean {
  const key = lostGatewayCredentialRecoveryKey(input);
  if (!input.credentialMissing) {
    lostGatewayCredentialRecoveryAttempts.delete(key);
    return false;
  }
  if (lostGatewayCredentialRecoveryAttempts.has(key)) return false;
  lostGatewayCredentialRecoveryAttempts.add(key);
  while (lostGatewayCredentialRecoveryAttempts.size > 128) {
    const oldest = lostGatewayCredentialRecoveryAttempts.values().next().value;
    if (typeof oldest !== "string") break;
    lostGatewayCredentialRecoveryAttempts.delete(oldest);
  }
  return true;
}

function forgetLostGatewayCredentialRecovery(input: {
  workspaceId: string;
  importedProvider: CloudImportedProvider;
}): void {
  lostGatewayCredentialRecoveryAttempts.delete(lostGatewayCredentialRecoveryKey(input));
}

/**
 * Per-provider decision of the sync pass. Re-import only when the baseline is
 * stale against Den or the engine lacks the provider entirely (its runtime
 * block may be gone). When the baseline matches Den and the engine merely
 * lacks imported models, the runtime config is already written and only a
 * reload is missing: keep it, and let the model-level engine check after the
 * loop request that reload instead of rewriting the config again.
 * `engineProviderIds === null` means the engine list was unreadable.
 */
export function cloudProviderReconcileAction(input: {
  liveProvider: Parameters<typeof isCloudProviderOutOfSync>[0];
  importedProvider: CloudImportedProvider;
  organizationId?: string | null;
  engineProviderIds: ReadonlySet<string> | null;
  /** Provider ids the engine reports as authenticated; null when unreadable. */
  engineConnectedProviderIds?: ReadonlySet<string> | null;
}): "keep" | "reimport" {
  const missingFromEngine = input.engineProviderIds !== null &&
    !input.engineProviderIds.has(input.importedProvider.providerId);
  if (missingFromEngine) return "reimport";
  // A gateway-credential provider the engine lists but does not report as
  // authenticated has lost its shared OpenCode auth entry. A reload cannot
  // bring it back, and the baseline still looks current, so re-import once
  // to reinstall the credential instead of skipping it forever.
  const lostCredential = Boolean(input.importedProvider.gatewayMirror) &&
    input.engineProviderIds !== null &&
    input.engineConnectedProviderIds != null &&
    !input.engineConnectedProviderIds.has(input.importedProvider.providerId);
  if (lostCredential) return "reimport";
  return isCloudProviderOutOfSync(input.liveProvider, input.importedProvider, input.organizationId)
    ? "reimport"
    : "keep";
}

/** Test hook: forget every recorded difference. */
export const resetUnappliedCloudProviderReloadKeysForTest = () => {
  lastUnappliedCloudProviderReloadKeys.clear();
  lostGatewayCredentialRecoveryAttempts.clear();
};

/**
 * Decide whether an engine/baseline comparison should ask for a reload.
 * Returns true once per distinct difference per workspace; a difference that
 * disappears re-arms the workspace so a later failure can ask again.
 */
export function shouldMarkUnappliedCloudProviderReload(input: {
  workspaceId: string;
  imported: Record<string, CloudImportedProvider>;
  enabledCloudGroupIds?: ReadonlySet<string>;
  engineProviders: ReadonlyArray<{ id: string; models?: Record<string, unknown> | null }>;
  engineConnectedProviderIds?: ReadonlySet<string> | null;
}): boolean {
  const reloadKey = unappliedCloudProviderReloadKey(input);
  if (!reloadKey) {
    lastUnappliedCloudProviderReloadKeys.delete(input.workspaceId);
    return false;
  }
  // A reload that does not fix the gap leaves the key unchanged, so repeated
  // triggers (focus, resume, opening settings) cannot become a reload loop.
  if (lastUnappliedCloudProviderReloadKeys.get(input.workspaceId) === reloadKey) return false;
  lastUnappliedCloudProviderReloadKeys.set(input.workspaceId, reloadKey);
  return true;
}

export const shouldClearCloudOrgProvidersAfterFailure = (
  lastGoodContextKey: string,
  requestContextKey: string,
) => !lastGoodContextKey || lastGoodContextKey !== requestContextKey;

export function createProviderAuthStore(options: CreateProviderAuthStoreOptions) {
  const listeners = new Set<() => void>();

  let snapshot: ProviderAuthStoreSnapshot;
  let disposed = false;
  let started = false;
  let denSessionCleanup: (() => void) | null = null;
  let organizationCloudCleanup: (() => void) | null = null;
  let lastWorkspaceKey = "";

  let state: MutableState = {
    providerAuthModalOpen: false,
    providerAuthBusy: false,
    providerAuthError: null,
    providerAuthMethods: {},
    providerAuthPreferredProviderId: null,
    providerAuthReturnFocusTarget: "none",
    cloudOrgProviders: [],
    cloudOrgProvidersError: null,
    importedCloudProviders: {},
    configuredLocalProviders: [],
  };

  let cloudOrgProvidersLoadKey = "";
  let cloudOrgProvidersContextKey = "";
  let cloudOrgProvidersInFlightKey = "";
  let cloudOrgProvidersInFlight: Promise<DenOrgLlmProvider[]> | null = null;
  let cloudProviderSyncContextKey = "";
  let cloudProviderDenContextKey = "";
  let importedCloudProvidersWorkspaceKey = "";

  const currentWorkspaceKey = () =>
    `${options.selectedWorkspaceRoot().trim()}::${options.runtimeWorkspaceId()?.trim() ?? ""}`;

  const emitChange = () => {
    for (const listener of listeners) listener();
   };

  /** Engine-reported source of a provider currently in the provider list. */
  const resolveProviderSource = (providerId: string) => {
    const id = providerId.trim();
    return options.providers().find((provider) => provider.id?.trim() === id)?.source;
  };

  // Blocked either by a desktop policy flag or by the connected cloud's model
  // catalog, which narrows the engine's models.dev-wide list to what this
  // deployment supports. Providers the org itself published are exempt: an
  // admin may publish a custom provider the catalog does not list. Providers
  // the user declared in their own OpenCode config are exempt from the catalog
  // too and fall under the `allowCustomProviders` policy instead.
  const isProviderBlocked = (providerId: string) => {
    const id = providerId.trim();
    if (state.cloudOrgProviders.some((provider) => provider.providerId.trim() === id)) {
      return false;
    }
    return isDesktopProviderBlocked({
      providerId,
      checkRestriction: options.checkDesktopAppRestriction,
      allowedModels: options.desktopAllowedModels?.(),
      providerSource: resolveProviderSource(id),
    });
  };

  const getProviderAuthWorkerType = (): "local" | "remote" =>
    options.selectedWorkspaceDisplay().workspaceType === "remote" ? "remote" : "local";

  const getProviderAuthProviders = (): ProviderAuthProvider[] => {
    const merged = new Map<string, ProviderAuthProvider>();

    for (const provider of options.providers()) {
      const id = provider.id?.trim();
      if (!id) continue;
      if (isProviderBlocked(id)) continue;
      merged.set(id, {
        id,
        name: provider.name?.trim() || id,
        env: Array.isArray(provider.env) ? provider.env : [],
      });
    }

    for (const provider of state.cloudOrgProviders) {
      // Organization providers are distinct rows. Key them by the cloud row
      // id (`lpr_*`) rather than the catalog/source id so an admin-named
      // provider such as "DeepSeek" backed by JuggleRouter does not turn the
      // generic JuggleRouter catalog entry into a connected Cloud provider.
      const id = getCloudManagedProviderId(provider);
      if (!id || merged.has(id)) continue;
      if (isProviderBlocked(id)) continue;
      merged.set(id, {
        id,
        name: provider.name.trim() || id,
        env: getCloudProviderEnv(provider.providerConfig),
      });
    }

    return Array.from(merged.values()).toSorted(compareProviders);
  };

  const resolveJuggleWorkConfigTarget = async (mode: "read" | "write") => {
    const juggleworkSnapshot = options.juggleworkServer.getSnapshot();
    const juggleworkClient = juggleworkSnapshot.juggleworkServerClient;
    let juggleworkWorkspaceId = options.runtimeWorkspaceId()?.trim() || null;
    if (!juggleworkWorkspaceId && juggleworkSnapshot.juggleworkServerStatus === "connected" && juggleworkClient) {
      juggleworkWorkspaceId = (await options.ensureRuntimeWorkspaceId?.())?.trim() || null;
    }
    const hasJuggleWorkTarget =
      juggleworkSnapshot.juggleworkServerStatus === "connected" &&
      Boolean(juggleworkClient && juggleworkWorkspaceId);
    const canUseJuggleWorkServer =
      hasJuggleWorkTarget &&
      juggleworkSnapshot.juggleworkServerCapabilities?.config?.[mode] !== false;
    return {
      juggleworkClient,
      juggleworkWorkspaceId,
      hasJuggleWorkTarget,
      canUseJuggleWorkServer,
    };
  };

  const refreshSnapshot = () => {
    snapshot = {
      providerAuthModalOpen: state.providerAuthModalOpen,
      providerAuthBusy: state.providerAuthBusy,
      providerAuthError: state.providerAuthError,
      providerAuthMethods: state.providerAuthMethods,
      providerAuthPreferredProviderId: state.providerAuthPreferredProviderId,
      providerAuthWorkerType: getProviderAuthWorkerType(),
      providerAuthProviders: getProviderAuthProviders(),
      cloudOrgProviders: state.cloudOrgProviders,
      cloudOrgProvidersError: state.cloudOrgProvidersError,
      importedCloudProviders: state.importedCloudProviders,
      configuredLocalProviders: state.configuredLocalProviders,
    };
  };

  const mutateState = (updater: (current: MutableState) => MutableState) => {
    state = updater(state);
    refreshSnapshot();
    emitChange();
  };

  const setStateField = <K extends keyof MutableState>(
    key: K,
    value: MutableState[K],
  ) => {
    if (Object.is(state[key], value)) return;
    mutateState((current) => ({ ...current, [key]: value }));
  };

  const buildCloudProviderMethod = (
    provider: DenOrgLlmProvider,
  ): ProviderAuthMethod => ({
    type: "cloud",
    label:
      provider.name.trim().toLowerCase() ===
      provider.providerId.trim().toLowerCase()
        ? "Use organization provider"
        : `Use ${provider.name}`,
    cloudProviderId: provider.id,
    description:
      provider.models.length > 0
        ? `${provider.models.length} curated model${
            provider.models.length === 1 ? "" : "s"
          } managed by your organization.`
        : "Use the provider and credential managed by your organization.",
    env: getCloudProviderEnv(provider.providerConfig),
    modelCount: provider.models.length,
  });

  const readWorkspaceJuggleWorkConfigRecord = async (): Promise<
    Record<string, unknown>
  > => {
    const root = options.selectedWorkspaceRoot().trim();
    const isLocalWorkspace =
      options.selectedWorkspaceDisplay().workspaceType === "local";
    const { juggleworkClient, juggleworkWorkspaceId, hasJuggleWorkTarget, canUseJuggleWorkServer } =
      await resolveJuggleWorkConfigTarget("read");

    if (canUseJuggleWorkServer && juggleworkClient && juggleworkWorkspaceId) {
      const config = await juggleworkClient.getConfig(juggleworkWorkspaceId);
      return config.jugglework ?? {};
    }

    if (hasJuggleWorkTarget) {
      return {};
    }

    if (isLocalWorkspace && isDesktopRuntime() && root) {
      return (await workspaceJuggleWorkRead({
        workspacePath: root,
      })) as unknown as Record<string, unknown>;
    }

    return {};
  };

  const writeWorkspaceJuggleWorkConfigRecord = async (
    config: Record<string, unknown>,
  ) => {
    const root = options.selectedWorkspaceRoot().trim();
    const isLocalWorkspace =
      options.selectedWorkspaceDisplay().workspaceType === "local";
    const { juggleworkClient, juggleworkWorkspaceId, hasJuggleWorkTarget, canUseJuggleWorkServer } =
      await resolveJuggleWorkConfigTarget("write");

    if (canUseJuggleWorkServer && juggleworkClient && juggleworkWorkspaceId) {
      await juggleworkClient.patchConfig(juggleworkWorkspaceId, { jugglework: config });
      return true;
    }

    if (hasJuggleWorkTarget) {
      return false;
    }

    if (isLocalWorkspace && isDesktopRuntime() && root) {
      const result = await workspaceJuggleWorkWrite({
        workspacePath: root,
        config: config as never,
      });
      const typed = result as { ok: boolean; stderr?: string; stdout?: string };
      if (!typed.ok) {
        throw new Error(
          typed.stderr || typed.stdout || "Failed to write .opencode/jugglework.json",
        );
      }
      return true;
    }

    return false;
  };

  const refreshImportedCloudProviders = async (refreshOptions?: { strict?: boolean }) => {
    try {
      const workspaceKey = currentWorkspaceKey();
      const config = await readWorkspaceJuggleWorkConfigRecord();
      const cloudImports = readWorkspaceCloudImports(config);
      const next = cloudImports.providers;
      // Guard: don't overwrite non-empty import state with an empty read.
      // This prevents a transient server unavailability (e.g. during engine
      // restart) from clearing a just-completed import from the badge.
      const nextEntryCount = Object.keys(next).length;
      const currentEntryCount = Object.keys(state.importedCloudProviders).length;
      if (
        shouldAdoptWorkspaceSnapshot({
          currentWorkspaceKey: workspaceKey,
          snapshotWorkspaceKey: importedCloudProvidersWorkspaceKey,
          currentEntryCount,
          nextEntryCount,
        })
      ) {
        setStateField("importedCloudProviders", next);
        importedCloudProvidersWorkspaceKey = workspaceKey;
        return next;
      }
      return state.importedCloudProviders;
    } catch (error) {
      if (refreshOptions?.strict) {
        throw error;
      }
      // Preserve existing state on read failure to avoid losing import state.
      return state.importedCloudProviders;
    }
  };

  const persistImportedCloudProviders = async (
    nextProviders: Record<string, CloudImportedProvider>,
  ) => {
    const config = await readWorkspaceJuggleWorkConfigRecord();
    const cloudImports = readWorkspaceCloudImports(config);
    const nextCloudImports = {
      ...cloudImports,
      providers: nextProviders,
    };
    const nextConfig = withWorkspaceCloudImports(config, {
      ...nextCloudImports,
    });
    const persisted = await writeWorkspaceJuggleWorkConfigRecord(nextConfig);
    if (!persisted) {
      throw new Error(
        "JuggleWork server unavailable. Connect to manage imported cloud providers.",
      );
    }
    setStateField("importedCloudProviders", nextProviders);
    importedCloudProvidersWorkspaceKey = currentWorkspaceKey();
  };

  const readProviderConfigFile = async (scope: "project" | "global") => {
    const root = options.selectedWorkspaceRoot().trim();
    const isLocalWorkspace =
      options.selectedWorkspaceDisplay().workspaceType === "local";
    const { juggleworkClient, juggleworkWorkspaceId, hasJuggleWorkTarget, canUseJuggleWorkServer } =
      await resolveJuggleWorkConfigTarget("read");

    if (canUseJuggleWorkServer && juggleworkClient && juggleworkWorkspaceId) {
      return await juggleworkClient.readOpencodeConfigFile(juggleworkWorkspaceId, scope);
    }

    if (hasJuggleWorkTarget) {
      throw new Error("JuggleWork server config API is unavailable for this workspace.");
    }

    if (isLocalWorkspace && isDesktopRuntime() && root) {
      return await readOpencodeConfig(scope, root);
    }

    return null;
  };

  const writeProviderConfigFile = async (
    scope: "project" | "global",
    content: string,
  ) => {
    const root = options.selectedWorkspaceRoot().trim();
    const isLocalWorkspace =
      options.selectedWorkspaceDisplay().workspaceType === "local";
    const { juggleworkClient, juggleworkWorkspaceId, hasJuggleWorkTarget, canUseJuggleWorkServer } =
      await resolveJuggleWorkConfigTarget("write");

    if (canUseJuggleWorkServer && juggleworkClient && juggleworkWorkspaceId) {
      const result = await juggleworkClient.writeOpencodeConfigFile(
        juggleworkWorkspaceId,
        scope,
        content,
      ) as { ok: boolean; stderr?: string; stdout?: string };
      if (!result.ok) {
        throw new Error(result.stderr || result.stdout || "Failed to write opencode.jsonc");
      }
      return true;
    }

    if (hasJuggleWorkTarget) {
      throw new Error("JuggleWork server config API is unavailable for this workspace.");
    }

    if (isLocalWorkspace && isDesktopRuntime() && root) {
      const result = await writeOpencodeConfig(scope, root, content) as { ok: boolean; stderr?: string; stdout?: string };
      if (!result.ok) {
        throw new Error(result.stderr || result.stdout || "Failed to write opencode.jsonc");
      }
      return true;
    }

    return false;
  };

  const readProjectConfigFile = () => readProviderConfigFile("project");
  const writeProjectConfigFile = (content: string) =>
    writeProviderConfigFile("project", content);
  const readGlobalConfigFile = () => readProviderConfigFile("global");
  const writeGlobalConfigFile = (content: string) =>
    writeProviderConfigFile("global", content);

  let configuredLocalProvidersLoadVersion = 0;
  const refreshConfiguredLocalProviders = async () => {
    const loadVersion = ++configuredLocalProvidersLoadVersion;
    const workspaceKey = currentWorkspaceKey();
    try {
      const configFile = await readGlobalConfigFile() as { content?: string } | null;
      const providers = configuredLocalProvidersFromConfigContent(configFile?.content ?? "");
      if (
        loadVersion === configuredLocalProvidersLoadVersion &&
        workspaceKey === currentWorkspaceKey()
      ) {
        setStateField("configuredLocalProviders", providers);
      }
      return providers;
    } catch {
      // Keep the last successful inventory on transient read failures. The
      // runtime provider list remains authoritative for connection state.
      return state.configuredLocalProviders;
    }
  };

  /**
   * Upsert/delete cloud-managed provider entries in the workspace's runtime
   * opencode config (server-side SQLite merged into OPENCODE_CONFIG). Record
   * values upsert, explicit `null` deletes — per-key on the server, so there
   * is no read-modify-write race and no edit of the user's opencode.jsonc.
   */
  const patchRuntimeProviders = async (update: Record<string, unknown>) => {
    const { juggleworkClient, juggleworkWorkspaceId, canUseJuggleWorkServer } =
      await resolveJuggleWorkConfigTarget("write");
    if (!canUseJuggleWorkServer || !juggleworkClient || !juggleworkWorkspaceId) {
      throw new Error("JuggleWork server unavailable. Connect to manage cloud providers.");
    }
    await juggleworkClient.patchConfig(juggleworkWorkspaceId, {
      opencode: { provider: update },
    });
  };

  /**
   * Best-effort migration: pre-runtime builds wrote cloud provider blocks
   * into the project opencode.jsonc. Strip them so the runtime entry is the
   * single owner (and stale blocks from older builds stop shadowing state).
   */
  const stripLegacyCloudProviderBlocks = async (providerIds: Array<string | null | undefined>) => {
    const ids = [...new Set(providerIds.flatMap((id) => (id?.trim() ? [id.trim()] : [])))];
    if (ids.length === 0) return;
    try {
      await updateProjectConfigFile((raw) => formatConfigWithoutCloudProviders(raw, ids));
    } catch {
      // Legacy cleanup only — the runtime entry already owns the provider.
    }
  };

  const updateProjectConfigFile = async (
    updater: (raw: string) => string,
    fallbackUpdate?: (config: Record<string, unknown>) => Record<string, unknown>,
  ) => {
    const configFile = await readProjectConfigFile() as { content?: string } | null;
    if (configFile) {
      const raw = configFile.content?.trim()
        ? configFile.content
        : '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';
      const next = updater(raw);
      if (configsAreSemanticallyEqual(raw, next)) {
        return false;
      }
      await writeProjectConfigFile(next);
      return true;
    }

    if (!fallbackUpdate) {
      return false;
    }

    const c = options.client();
    const juggleworkSnapshot = options.juggleworkServer.getSnapshot();
    const workspaceId = options.runtimeWorkspaceId();
    const workspaceType = options.selectedWorkspaceDisplay().workspaceType;
    const canUseManagedRuntime = Boolean(juggleworkSnapshot.juggleworkServerClient && workspaceId?.trim() && workspaceType === "local");
    if (!c && !canUseManagedRuntime) {
      throw new Error(t("providers.not_connected"));
    }
    const config = c ? unwrap(await c.config.get()) : {};
    const next = fallbackUpdate(config);
    await updateManagedDisabledProviders({
      opencodeClient: c,
      juggleworkClient: juggleworkSnapshot.juggleworkServerClient,
      workspaceId,
      workspaceType,
      disabledProviders: next.disabled_providers,
      currentConfig: config,
      removeFallbackKeyWhenEmpty: true,
    });
    return true;
  };

  const formatConfigWithProviderDisabledState = (
    raw: string,
    providerId: string,
    disabled: boolean,
  ) => {
    const resolvedProviderId = providerId.trim();
    let updated = raw.trim()
      ? raw
      : '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';
    const parsed = parse(updated) as Record<string, unknown> | undefined;
    const currentDisabled = normalizeDisabledProviders(parsed?.disabled_providers);
    const nextDisabled = applyDisabledProviderEntry(currentDisabled, resolvedProviderId, disabled);

    const disabledEdits = modify(
      updated,
      ["disabled_providers"],
      nextDisabled.length ? nextDisabled : undefined,
      { formattingOptions: { insertSpaces: true, tabSize: 2 } },
    );
    updated = applyEdits(updated, disabledEdits);
    return updated.endsWith("\n") ? updated : `${updated}\n`;
  };

  const ensureProjectProviderDisabledState = async (
    providerId: string,
    disabled: boolean,
    markReloadRequired = () => options.markOpencodeConfigReloadRequired(),
  ) => {
    const resolvedProviderId = providerId.trim();
    if (!resolvedProviderId) {
      throw new Error(t("providers.provider_id_required"));
    }

    // 合并后的有效停用列表，驱动列表条目的连接状态展示。
    const currentDisabled = normalizeDisabledProviders(options.disabledProviders());
    const nextDisabled = applyDisabledProviderEntry(currentDisabled, resolvedProviderId, disabled);

    // Prefer runtime OPENCODE_CONFIG injection (server SQLite) so OpenCode Zen
    // and other built-in/env-backed providers can be disabled without editing
    // the user's opencode.jsonc. Fall back to project config only when the
    // managed runtime endpoint is unavailable.
    const c = options.client();
    const juggleworkSnapshot = options.juggleworkServer.getSnapshot();
    const workspaceId = options.runtimeWorkspaceId();
    const workspaceType = options.selectedWorkspaceDisplay().workspaceType;
    const canUseManagedRuntime = Boolean(
      juggleworkSnapshot.juggleworkServerClient && workspaceId?.trim() && workspaceType === "local",
    );

    if (canUseManagedRuntime || c) {
      const runtimeDisabled = await readRuntimeDisabledProviders(
        juggleworkSnapshot.juggleworkServerClient,
        workspaceId,
      );
      const writeBase = runtimeDisabled ?? currentDisabled;
      const nextWrite = applyDisabledProviderEntry(writeBase, resolvedProviderId, disabled);
      if (
        sameDisabledProviderList(writeBase, nextWrite) &&
        sameDisabledProviderList(currentDisabled, nextDisabled)
      ) {
        return false;
      }

      const result = await updateManagedDisabledProviders({
        opencodeClient: c,
        juggleworkClient: juggleworkSnapshot.juggleworkServerClient,
        workspaceId,
        workspaceType,
        disabledProviders: nextWrite,
        removeFallbackKeyWhenEmpty: true,
        markReloadRequired,
      });
      // 运行时层只是有效配置的一层，界面状态用合并后的结果，避免其他来源声明的
      // 停用项在刷新前从列表里短暂消失。
      options.setDisabledProviders(nextDisabled);
      if (!result.managedRuntime && result.changed) {
        markReloadRequired();
      }
      refreshSnapshot();
      emitChange();
      return true;
    }

    if (sameDisabledProviderList(currentDisabled, nextDisabled)) {
      return false;
    }

    const updatedConfig = await updateProjectConfigFile(
      (raw) => formatConfigWithProviderDisabledState(raw, resolvedProviderId, disabled),
      (config) => {
        const nextConfig = { ...config };
        if (nextDisabled.length) {
          nextConfig.disabled_providers = nextDisabled;
        } else {
          delete nextConfig.disabled_providers;
        }
        return nextConfig;
      },
    );

    if (!updatedConfig) {
      throw new Error("Could not update disabled providers for this workspace.");
    }

    options.setDisabledProviders(nextDisabled);
    markReloadRequired();
    refreshSnapshot();
    emitChange();
    return true;
  };

  const assertProviderAllowedByDesktopPolicy = (providerId: string) => {
    if (isProviderBlocked(providerId)) {
      throw new Error(`${providerId} is blocked by your organization desktop policy.`);
    }
  };

  const removeCloudProviderDisabledState = async (
    providerIds: readonly string[],
  ) => {
    const target = await resolveJuggleWorkConfigTarget("write");
    if (!target.canUseJuggleWorkServer || !target.juggleworkClient || !target.juggleworkWorkspaceId) {
      throw new Error("JuggleWork server unavailable. Connect to manage cloud providers.");
    }

    const result = await removeManagedRuntimeDisabledProviders({
      juggleworkClient: target.juggleworkClient,
      workspaceId: target.juggleworkWorkspaceId,
      providerIds,
    });
    options.setDisabledProviders(
      withoutDisabledProviders(options.disabledProviders(), providerIds),
    );
    return result;
  };

  // A prefix is not proof of ownership. Legacy cleanup is limited to exact
  // provider ids retained in an import baseline and handled by normal removal.
  const sweepOrphanCloudProvidersFromConfig = async (): Promise<string[]> => {
    return [];
  };

  const assertCloudProviderImportSafe = async (
    provider: DenOrgLlmProviderConnection,
  ) => {
    const localProviderId = getCloudManagedProviderId(provider);
    const existingImported = state.importedCloudProviders[provider.id] ?? null;
    // `lpr_*` / `jugglework` keys are owned by the cloud-import system. When the
    // import baseline was lost or diverged (e.g. it lives in a different file
    // than the provider block, or a prior reconcile failed mid-flight), an
    // existing cloud-managed block must be treated as a re-import to reconcile,
    // not blocked. Only guard against clobbering a user's manual provider.
    const cloudManagedKey = isCloudManagedProviderKey(localProviderId);
    if (
      existingImported &&
      existingImported.providerId !== localProviderId &&
      Object.values(state.importedCloudProviders).some(
        (entry) => entry.providerId === localProviderId && entry.cloudProviderId !== provider.id,
      )
    ) {
      throw new Error(
        `${localProviderId} is already imported from another cloud provider. Remove it before importing this one.`,
      );
    }

    if (
      !existingImported &&
      !cloudManagedKey &&
      options.providerConnectedIds().includes(localProviderId)
    ) {
      throw new Error(
        `${localProviderId} is already connected in this workspace. Disconnect it before importing the cloud-managed version.`,
      );
    }

    const configFile = await readProjectConfigFile() as { content?: string } | null;
    if (!configFile?.content?.trim() || existingImported || cloudManagedKey) {
      return;
    }

    const parsed = parse(configFile.content);
    const providerSection =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>).provider
        : null;
    if (
      providerSection &&
      typeof providerSection === "object" &&
      !Array.isArray(providerSection) &&
      localProviderId in (providerSection as Record<string, unknown>)
    ) {
      throw new Error(
        `${localProviderId} already has a provider block in opencode.jsonc. Remove it before importing the cloud-managed version.`,
      );
    }
  };

  const getCloudOrgProvidersKey = () => {
    const settings = readDenSettings();
    return [
      settings.baseUrl,
      settings.activeOrgId?.trim() ?? "",
      settings.authToken?.trim() ?? "",
      managedProviderEpoch(),
    ].join("::");
  };

  const getCloudOrgProvidersContextKey = () => {
    const settings = readDenSettings();
    return [settings.baseUrl, settings.activeOrgId?.trim() ?? ""].join("::");
  };

  const refreshCloudOrgProviders = async (optionsArg?: { force?: boolean }) => {
    const settings = readDenSettings();
    const loadKey = getCloudOrgProvidersKey();
    const contextKey = getCloudOrgProvidersContextKey();
    const token = settings.authToken?.trim() ?? "";
    const orgId = settings.activeOrgId?.trim() ?? "";

    if (!optionsArg?.force && cloudOrgProvidersLoadKey === loadKey) {
      return state.cloudOrgProviders;
    }

    if (cloudOrgProvidersInFlight && cloudOrgProvidersInFlightKey === loadKey) {
      return cloudOrgProvidersInFlight;
    }

    if (!token || !orgId) {
      mutateState((current) => ({
        ...current,
        cloudOrgProviders: [],
        cloudOrgProvidersError: null,
      }));
      cloudOrgProvidersContextKey = contextKey;
      cloudOrgProvidersLoadKey = loadKey;
      return [];
    }

    if (cloudOrgProvidersContextKey && cloudOrgProvidersContextKey !== contextKey) {
      mutateState((current) => ({
        ...current,
        cloudOrgProviders: [],
        cloudOrgProvidersError: null,
      }));
    }

    const client = createDenClient({
      baseUrl: settings.baseUrl,
      token,
    });
    const request = cloudProviderCatalogSingleflight.run(loadKey, () => client.listOrgLlmProviders(orgId))
      .then((providers) => {
        const supportedProviders = filterImportableCloudOrgProviders(providers);
        // An organization switch can finish while this request is in flight.
        // Never let the previous organization's providers overwrite the new
        // organization's state.
        if (getCloudOrgProvidersKey() !== loadKey) {
          return supportedProviders;
        }
        reconcilePickerPreviewGrants(supportedProviders);
        mutateState((current) => ({
          ...current,
          cloudOrgProviders: supportedProviders,
          cloudOrgProvidersError: null,
        }));
        cloudOrgProvidersContextKey = contextKey;
        cloudOrgProvidersLoadKey = loadKey;
        return supportedProviders;
      })
      .catch((error) => {
        if (getCloudOrgProvidersKey() === loadKey) {
          clearPickerPreview();
          if (shouldClearCloudOrgProvidersAfterFailure(cloudOrgProvidersContextKey, contextKey)) {
            setStateField("cloudOrgProviders", []);
            cloudOrgProvidersContextKey = contextKey;
          }
          setStateField("cloudOrgProvidersError", error instanceof Error && error.message.trim()
            ? error.message
            : t("settings.provider_org_sync_failed"));
          cloudOrgProvidersLoadKey = "";
        }
        throw error;
      })
      .finally(() => {
        if (cloudOrgProvidersInFlightKey === loadKey) {
          cloudOrgProvidersInFlight = null;
          cloudOrgProvidersInFlightKey = "";
        }
      });

    cloudOrgProvidersInFlight = request;
    cloudOrgProvidersInFlightKey = loadKey;
    return request;
  };

  // Track whether the provider list has been loaded at least once.
  // The first load (app startup) populates the initial state — we don't
  // want to fire "new provider" events for providers that were already
  // there. After the first load, any new provider IS genuinely new.
  let providerListInitialized = false;

  const applyProviderListState = (value: ProviderListResponse, opts?: { suppressNewProviderEvent?: boolean }) => {
    const prevConnected = new Set(options.providerConnectedIds());
    const nextConnected = value.connected ?? [];
    const nextAll = value.all ?? [];
    options.setProviders(nextAll);
    options.setProviderDefaults(value.default ?? {});
    options.setProviderConnectedIds(nextConnected);
    refreshSnapshot();
    emitChange();

    if (!providerListInitialized) {
      providerListInitialized = true;
      return;
    }

    // Detect newly connected providers and fire a global event so
    // the NewProvidersListener records a notification — regardless of
    // which route is active.
    if (!opts?.suppressNewProviderEvent) {
      const newIds = nextConnected.filter((id) => !prevConnected.has(id));
      if (newIds.length > 0) {
        const infos = newIds.map((id) => {
          const provider = nextAll.find((p) => (p.id ?? "") === id);
          const models = provider?.models ?? {};
          const firstModelId = Object.keys(models)[0];
          return {
            id,
            name: provider?.name ?? id,
            providerId: id,
            firstModelId,
            firstModelName: firstModelId
              ? (models[firstModelId]?.name ?? firstModelId)
              : undefined,
          };
        });
        dispatchNewProviders({ providers: infos, source: "local_config" });
      }
    }
  };

  const removeProviderFromState = (providerId: string) => {
    const resolved = providerId.trim();
    if (!resolved) return;
    options.setProviders(options.providers().filter((provider) => provider.id !== resolved));
    options.setProviderConnectedIds(
      options.providerConnectedIds().filter((id) => id !== resolved),
    );
    options.setProviderDefaults(
      Object.fromEntries(
        Object.entries(options.providerDefaults()).filter(([id]) => id !== resolved),
      ),
    );
    refreshSnapshot();
    emitChange();
  };

  const assertNoClientError = (result: unknown) => {
    const maybe = result as { error?: unknown } | null | undefined;
    if (!maybe || maybe.error === undefined) return;
    throw new Error(describeProviderError(maybe.error, t("providers.request_failed")));
  };

  const resolveHostProviderAuthTarget = async () => {
    const target = await resolveJuggleWorkConfigTarget("write");
    if (
      target.canUseJuggleWorkServer &&
      target.juggleworkClient &&
      target.juggleworkWorkspaceId
    ) {
      return {
        client: target.juggleworkClient,
        workspaceId: target.juggleworkWorkspaceId,
      };
    }
    return null;
  };

  const setProviderAuthCredentials = async (
    providerId: string,
    auth: { type: "api"; key: string; metadata?: Record<string, string> },
  ) => {
    const hostTarget = await resolveHostProviderAuthTarget();
    if (hostTarget) {
      await hostTarget.client.setProviderAuth(hostTarget.workspaceId, providerId, auth);
      return;
    }

    // Direct OpenCode workspaces have no JuggleWork host bridge. Keep the
    // native SDK path for those targets only; JuggleWork's proxy deliberately
    // rejects provider-auth mutations made with a renderer/client token.
    const c = options.client();
    if (!c) throw new Error(t("providers.not_connected"));
    const result = await c.auth.set({ providerID: providerId, auth });
    assertNoClientError(result);
  };

  const removeProviderAuthCredentials = async (providerId: string, pinnedHost?: { client: JuggleWorkServerClient; workspaceId: string }) => {
    const hostTarget = pinnedHost ?? await resolveHostProviderAuthTarget();
    if (hostTarget) {
      await hostTarget.client.removeProviderAuth(hostTarget.workspaceId, providerId);
      return;
    }

    const c = options.client();
    if (!c) {
      throw new Error(t("providers.not_connected"));
    }

    const authClient = c.auth as unknown as {
      remove?: (options: { providerID: string }) => Promise<unknown>;
      set?: (options: { providerID: string; auth: unknown }) => Promise<unknown>;
    };
    if (typeof authClient.remove === "function") {
      const result = await authClient.remove({ providerID: providerId });
      assertNoClientError(result);
      return;
    }

    const rawClient = (c as unknown as {
      client?: { delete?: (options: { url: string }) => Promise<unknown> };
    }).client;
    if (rawClient?.delete) {
      const result = await rawClient.delete({ url: `/auth/${encodeURIComponent(providerId)}` });
      assertNoClientError(result);
      return;
    }

    if (typeof authClient.set === "function") {
      const result = await authClient.set({ providerID: providerId, auth: null });
      assertNoClientError(result);
      return;
    }

    throw new Error(t("providers.removal_unsupported"));
  };

  const describeProviderError = (error: unknown, fallback: string) => {
    const readString = (value: unknown, max = 700) => {
      if (typeof value !== "string") return null;
      const trimmed = value.trim();
      if (!trimmed) return null;
      if (trimmed.length <= max) return trimmed;
      return `${trimmed.slice(0, Math.max(0, max - 3))}...`;
    };

    const records: Record<string, unknown>[] = [];
    const root = error && typeof error === "object" ? (error as Record<string, unknown>) : null;
    if (root) {
      records.push(root);
      if (root.data && typeof root.data === "object") {
        records.push(root.data as Record<string, unknown>);
      }
      if (root.cause && typeof root.cause === "object") {
        const cause = root.cause as Record<string, unknown>;
        records.push(cause);
        if (cause.data && typeof cause.data === "object") {
          records.push(cause.data as Record<string, unknown>);
        }
      }
    }

    const firstString = (keys: string[]) => {
      for (const record of records) {
        for (const key of keys) {
          const value = readString(record[key]);
          if (value) return value;
        }
      }
      return null;
    };

    const firstNumber = (keys: string[]) => {
      for (const record of records) {
        for (const key of keys) {
          const value = record[key];
          if (typeof value === "number" && Number.isFinite(value)) return value;
        }
      }
      return null;
    };

    const status = firstNumber(["statusCode", "status"]);
    const provider = firstString(["providerID", "providerId", "provider"]);
    const code = firstString(["code", "errorCode"]);
    const response = firstString(["responseBody", "body", "response"]);
    const raw =
      (error instanceof Error ? readString(error.message) : null) ||
      firstString(["message", "detail", "reason", "error"]) ||
      (typeof error === "string" ? readString(error) : null);

    const generic = raw && /^unknown\s+error$/i.test(raw);
    const heading = (() => {
      if (status === 401 || status === 403) return t("providers.auth_failed");
      if (status === 429) return t("providers.rate_limit_exceeded");
      if (provider) return t("providers.provider_error", { provider });
      return fallback;
    })();

    const lines = [heading];
    if (raw && !generic && raw !== heading) lines.push(raw);
    if (status && !heading.includes(String(status))) lines.push(`Status: ${status}`);
    if (provider && !heading.includes(provider)) lines.push(`Provider: ${provider}`);
    if (code) lines.push(`Code: ${code}`);
    if (response) lines.push(`Response: ${response}`);
    if (lines.length > 1) return lines.join("\n");

    if (raw && !generic) return raw;
    if (error && typeof error === "object") {
      const serialized = safeStringify(error);
      if (serialized && serialized !== "{}") return serialized;
    }
    return fallback;
  };

  const buildProviderAuthMethods = (
    methods: Record<string, ProviderAuthMethod[]>,
    availableProviders: ProviderAuthProvider[],
    workerType: "local" | "remote",
    cloudProviders: DenOrgLlmProvider[],
  ) => {
    const merged = Object.fromEntries(
      Object.entries(methods ?? {}).map(([id, providerMethods]) => [
        id,
        (providerMethods ?? []).map((method, methodIndex) => ({
          ...method,
          methodIndex,
        })),
      ]),
    ) as Record<string, ProviderAuthMethod[]>;

    for (const provider of availableProviders ?? []) {
      const id = provider.id?.trim();
      if (!id) continue;
      if (isProviderBlocked(id)) continue;
      if (!Array.isArray(provider.env) || provider.env.length === 0) continue;
      const existing = merged[id] ?? [];
      if (existing.some((method) => method.type === "api")) continue;
      merged[id] = [...existing, { type: "api", label: t("providers.api_key_label") }];
    }

    const availableProvidersById = new Map((availableProviders ?? []).map((provider) => [provider.id, provider]));
    for (const [id, providerMethods] of Object.entries(merged)) {
      if (isProviderBlocked(id)) {
        delete merged[id];
        continue;
      }
      const provider = availableProvidersById.get(id);
      const normalizedId = id.trim().toLowerCase();
      const normalizedName = provider?.name?.trim().toLowerCase() ?? "";
      const isOpenAiProvider = normalizedId === "openai" || normalizedName === "openai";
      if (!isOpenAiProvider) continue;
      merged[id] = providerMethods.filter((method) => {
        if (method.type !== "oauth") return true;
        const label = method.label.toLowerCase();
        const isHeadless = /headless|device/.test(label);
        return workerType === "remote" ? isHeadless : !isHeadless;
      });
    }

    for (const provider of cloudProviders) {
      const id = getCloudManagedProviderId(provider);
      if (!id) continue;
      if (isProviderBlocked(id)) continue;
      const existing = merged[id] ?? [];
      if (
        existing.some(
          (method) =>
            method.type === "cloud" && method.cloudProviderId === provider.id,
        )
      ) {
        continue;
      }
      merged[id] = [...existing, buildCloudProviderMethod(provider)];
    }

    return merged;
  };

  const loadProviderAuthMethods = async (workerType: "local" | "remote") => {
    const c = options.client();
    if (!c) {
      throw new Error(t("providers.not_connected"));
    }
    const methods = unwrap(await c.provider.auth());
    const cloudProviders = await refreshCloudOrgProviders().catch(
      () => [] as DenOrgLlmProvider[],
    );
    return buildProviderAuthMethods(
      methods as Record<string, ProviderAuthMethod[]>,
      getProviderAuthProviders(),
      workerType,
      cloudProviders,
    );
  };

  async function startProviderAuth(
    providerId?: string,
    methodIndex?: number,
  ): Promise<ProviderOAuthStartResult> {
    setStateField("providerAuthError", null);
    const c = options.client();
    if (!c) {
      throw new Error(t("providers.not_connected"));
    }
    try {
      const cachedMethods = state.providerAuthMethods;
      const authMethods = Object.keys(cachedMethods).length
        ? cachedMethods
        : await loadProviderAuthMethods(getProviderAuthWorkerType());
      const providerIds = Object.keys(authMethods).sort();
      if (!providerIds.length) {
        throw new Error(t("providers.no_providers_available"));
      }

      const resolved = providerId?.trim() ?? "";
      if (!resolved) {
        throw new Error(t("providers.provider_id_required"));
      }
      assertProviderAllowedByDesktopPolicy(resolved);

      const methods = authMethods[resolved];
      if (!methods || !methods.length) {
        throw new Error(`${t("providers.unknown_provider")}: ${resolved}`);
      }

      const oauthIndex =
        methodIndex !== undefined
          ? methodIndex
          : methods.find((method) => method.type === "oauth")?.methodIndex ?? -1;
      if (oauthIndex === -1) {
        throw new Error(
          `${t("providers.no_oauth_prefix")} ${resolved}. ${t("providers.use_api_key_suffix")}`,
        );
      }

      const selectedMethod = methods.find((method) => method.methodIndex === oauthIndex);
      if (!selectedMethod || selectedMethod.type !== "oauth") {
        throw new Error(`${t("providers.not_oauth_flow_prefix")} ${resolved}.`);
      }

      const auth = unwrap(
        await c.provider.oauth.authorize({ providerID: resolved, method: oauthIndex }),
      );
      return { methodIndex: oauthIndex, authorization: auth };
    } catch (error) {
      const message = describeProviderError(error, t("providers.connect_failed"));
      setStateField("providerAuthError", message);
      throw error instanceof Error ? error : new Error(message);
    }
  }

  async function refreshProviders(optionsArg?: {
    dispose?: boolean;
    force?: boolean;
    global?: boolean;
  }) {
    const scopeEpoch = managedProviderEpoch();
    const c = options.client();
    if (!c) return null;

    if (optionsArg?.dispose) {
      // Prefer the JuggleWork server engine reload: it disposes the engine AND
      // re-registers runtime-DB MCPs, so non-primary workspaces and pending
      // changes are picked up instead of silently dropping (toggles "turn
      // off").
      let reloaded = false;
      let fallbackAllowed = true;
      try {
        const juggleworkSnapshot = options.juggleworkServer.getSnapshot();
        const juggleworkClient = juggleworkSnapshot.juggleworkServerClient;
        if (juggleworkSnapshot.juggleworkServerStatus === "connected" && juggleworkClient) {
          const workspaceId =
            options.runtimeWorkspaceId()?.trim() ||
            (await options.ensureRuntimeWorkspaceId?.())?.trim() ||
            "";
          if (workspaceId) {
            try {
              await juggleworkClient.reloadEngine(
                workspaceId,
                optionsArg.global ? { scope: "global" } : undefined,
              );
            } catch (error) {
              fallbackAllowed = shouldFallbackToDirectEngineDispose(error);
              if (!fallbackAllowed) throw error;
              const unreachable =
                error instanceof JuggleWorkServerError && error.code === "opencode_engine_unreachable";
              if (!unreachable || !isDesktopRuntime()) {
                throw error;
              }
              await engineRestart({});
            }
            reloaded = true;
          }
        }
      } catch {
        // fall back to a direct engine dispose below
      }

      if (!reloaded && fallbackAllowed) {
        try {
          if (optionsArg.global) {
            unwrap(await c.global.dispose());
          } else {
            unwrap(await c.instance.dispose());
          }
        } catch {
          // ignore dispose failures and try reading current state anyway
        }
      }

      try {
        await waitForHealthy(options.client() ?? c, { timeoutMs: 8000, pollMs: 250 });
      } catch {
        // ignore health wait failures and still attempt provider reads
      }
    }

    const activeClient = options.client() ?? c;
    let disabledProviders = options.disabledProviders() ?? [];
    try {
      const config = unwrap(await activeClient.config.get());
      if (scopeEpoch !== managedProviderEpoch()) return null;
      disabledProviders = Array.isArray(config.disabled_providers)
        ? config.disabled_providers
        : [];
      options.setDisabledProviders(disabledProviders);
      refreshSnapshot();
      emitChange();
    } catch {
      // ignore config read failures and continue with current store state
    }

    try {
      const updated = filterProviderList(
        await ensureProviderListQuery(getReactQueryClient(), {
          client: activeClient,
          baseUrl: options.providerBaseUrl(),
          directory: options.selectedWorkspaceRoot(),
          scopeEpoch,
          force: Boolean(optionsArg?.dispose || optionsArg?.force),
        }),
        disabledProviders,
      );
      if (scopeEpoch !== managedProviderEpoch()) return null;
      applyProviderListState(updated);
      return updated;
    } catch {
      return null;
    }
  }

  async function completeProviderAuthOAuth(
    providerId: string,
    methodIndex: number,
    code?: string,
  ) {
    setStateField("providerAuthError", null);
    const c = options.client();
    if (!c) {
      throw new Error(t("providers.not_connected"));
    }

    const resolved = providerId?.trim();
    if (!resolved) {
      throw new Error(t("providers.provider_id_required"));
    }
    assertProviderAllowedByDesktopPolicy(resolved);

    if (!Number.isInteger(methodIndex) || methodIndex < 0) {
      throw new Error(t("providers.oauth_method_required"));
    }

    const waitForProviderConnection = async (timeoutMs = 15000, pollMs = 2000) => {
      const startedAt = Date.now();
      while (Date.now() - startedAt < timeoutMs) {
        try {
          const updated = await refreshProviders({ dispose: true });
          const connected = new Set(updated?.connected ?? []);
          if (connected.has(resolved)) {
            return true;
          }
        } catch {
          // ignore and retry
        }
        await new Promise((resolve) => setTimeout(resolve, pollMs));
      }
      return false;
    };

    const isPendingOauthError = (error: unknown) => {
      const text = error instanceof Error ? error.message : String(error ?? "");
      return /request timed out/i.test(text) || /ProviderAuthOauthMissing/i.test(text);
    };

    try {
      // Reconnecting must undo an earlier Disconnect that parked the provider
      // in `disabled_providers`; a no-op when it was never disabled.
      await ensureProjectProviderDisabledState(resolved, false);
      const trimmedCode = code?.trim();
      const result = await c.provider.oauth.callback({
        providerID: resolved,
        method: methodIndex,
        code: trimmedCode || undefined,
      });
      assertNoClientError(result);
      const updated = await refreshProviders({ dispose: true });
      const connectedNow = Array.isArray(updated?.connected) && updated.connected.includes(resolved);
      if (connectedNow) {
        return { connected: true, message: `${t("status.connected")} ${resolved}` };
      }
      const connected = await waitForProviderConnection();
      if (connected) {
        return { connected: true, message: `${t("status.connected")} ${resolved}` };
      }
      return { connected: false, pending: true };
    } catch (error) {
      if (isPendingOauthError(error)) {
        const updated = await refreshProviders({ dispose: true });
        if (Array.isArray(updated?.connected) && updated.connected.includes(resolved)) {
          return { connected: true, message: `${t("status.connected")} ${resolved}` };
        }
        const connected = await waitForProviderConnection();
        if (connected) {
          return { connected: true, message: `${t("status.connected")} ${resolved}` };
        }
        return { connected: false, pending: true };
      }
      const message = describeProviderError(error, t("providers.oauth_failed"));
      setStateField("providerAuthError", message);
      throw error instanceof Error ? error : new Error(message);
    }
  }

  async function submitProviderApiKey(providerId: string, apiKey: string) {
    setStateField("providerAuthError", null);
    const c = options.client();
    if (!c) {
      throw new Error(t("providers.not_connected"));
    }

    const trimmed = apiKey.trim();
    if (!trimmed) {
      throw new Error(t("providers.api_key_required"));
    }
    assertProviderAllowedByDesktopPolicy(providerId);

    setStateField("providerAuthBusy", true);
    try {
      // Reconnecting must undo an earlier Disconnect that parked the provider
      // in `disabled_providers`; a no-op when it was never disabled.
      await ensureProjectProviderDisabledState(providerId, false);
      await setProviderAuthCredentials(providerId, { type: "api", key: trimmed });
      await refreshProviders({ dispose: true });
      return `${t("status.connected")} ${providerId}`;
    } catch (error) {
      const message = describeProviderError(error, t("providers.save_api_key_failed"));
      setStateField("providerAuthError", message);
      throw error instanceof Error ? error : new Error(message);
    } finally {
      setStateField("providerAuthBusy", false);
    }
  }

  /**
   * 将用户本地添加的模型组写入全局 OpenCode 配置，使所有工作区共享。
   *
   * TIPS：旧版本把自定义模型组写进项目配置。全局写入成功后必须清理
   * 当前项目中的同名配置，否则项目级配置会继续覆盖刚保存的全局值。
   */
  const writeCustomProviderConfig = async (
    input: CustomProviderInput,
    credential: { hasKey: boolean; editing: boolean },
  ) => {
    const { providerId } = input;
    const globalConfigFile = (await readGlobalConfigFile()) as { content?: string } | null;
    if (!globalConfigFile) {
      throw new Error(t("providers.global_config_unavailable"));
    }

    const globalRaw = globalConfigFile.content?.trim()
      ? globalConfigFile.content
      : '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';
    const projectConfigFile = (await readProjectConfigFile()) as { content?: string } | null;
    const projectRaw = projectConfigFile?.content ?? "{}";
    const audioError = validateAudioProviderWrite(input, {
      globalRaw, projectRaw, ...credential,
      personal: isDesktopRuntime() && options.selectedWorkspaceDisplay().workspaceType === "local" &&
        !Object.values(state.importedCloudProviders).some(entry => entry.providerId === providerId),
      knownId: options.providerConnectedIds().includes(providerId) || options.providers().some(provider => provider.id === providerId),
    });
    if (audioError) throw new Error(t(audioError));
    if (input.models.some((model) => model.threeDGeneration) && hasTokenHubConflict(
      input,
      [globalRaw, projectRaw],
      options.providerConnectedIds().includes(providerId),
    )) {
      throw new Error(t("providers.custom_3d_tokenhub_required"));
    }
    const nextGlobal = formatConfigWithCustomProvider(globalRaw, providerId, buildCustomProviderConfig(input));
    if (!configsAreSemanticallyEqual(globalRaw, nextGlobal)) {
      await writeGlobalConfigFile(nextGlobal);
    }
    setStateField(
      "configuredLocalProviders",
      configuredLocalProvidersFromConfigContent(nextGlobal),
    );

    if (!projectConfigFile?.content?.trim()) return;
    const nextProject = formatConfigWithoutCustomProvider(
      projectConfigFile.content,
      providerId,
    );
    if (!configsAreSemanticallyEqual(projectConfigFile.content, nextProject)) {
      await writeProjectConfigFile(nextProject);
    }
  };

  /**
   * Connect an OpenAI-compatible endpoint the user brings themselves (a relay
   * platform, a gateway, a self-hosted proxy). Mirrors the cloud import:
   * provider block in config, credential in the engine's auth store under the
   * same id, then a disposing refresh so the engine picks the provider up.
   */
  async function connectCustomProvider(input: CustomProviderInput & { apiKey: string; editing?: boolean }) {
    setStateField("providerAuthError", null);
    const c = options.client();
    if (!c) {
      throw new Error(t("providers.not_connected"));
    }

    const normalized = normalizeCustomProviderInput(input);
    const failWith = (message: string) => {
      setStateField("providerAuthError", message);
      return new Error(message);
    };

    const validationError = validateCustomProviderInput(normalized);
    if (validationError) {
      throw failWith(t(validationError));
    }
    if (options.checkDesktopAppRestriction({ restriction: "allowCustomProviders" })) {
      throw failWith(t("providers.custom_restricted"));
    }

    setStateField("providerAuthBusy", true);
    try {
      const apiKey = input.apiKey.trim();
      const envEntry = customProviderCredentialEnvEntry(normalized, apiKey);
      const target = envEntry ? await resolveJuggleWorkConfigTarget("write") : null;
      if (envEntry && (!target?.canUseJuggleWorkServer || !target.juggleworkClient)) {
        throw new Error("JuggleWork server unavailable. Connect to store the media provider credential.");
      }
      await writeCustomProviderConfig(normalized, { hasKey: Boolean(apiKey), editing: input.editing === true });
      // Re-adding a provider that was previously disconnected must undo the
      // `disabled_providers` entry that Disconnect parks config providers in.
      await ensureProjectProviderDisabledState(normalized.providerId, false);

      if (apiKey) {
        if (envEntry && target?.juggleworkClient) {
          await target.juggleworkClient.upsertUserEnv([envEntry]);
        }
        await setProviderAuthCredentials(normalized.providerId, { type: "api", key: apiKey });
      }

      restoreRecreatedProvider(options.providerBaseUrl(), normalized.providerId);
      options.markOpencodeConfigReloadRequired({ global: true });
      await refreshProviders({ dispose: true, global: true });
      refreshSnapshot();
      emitChange();
      return `${t("status.connected")} ${normalized.name}`;
    } catch (error) {
      const message = describeProviderError(error, t("providers.custom_add_failed"));
      setStateField("providerAuthError", message);
      throw error instanceof Error ? error : new Error(message);
    } finally {
      setStateField("providerAuthBusy", false);
    }
  }

  /**
   * Read the editable custom-provider source from raw JSONC. ProviderList is a
   * runtime projection and intentionally drops JuggleWork-only fields such as
   * mediaGeneration, so it must never be used as the edit round-trip source.
   */
  async function readCustomProviderInput(providerId: string): Promise<CustomProviderInput | null> {
    const resolved = providerId.trim();
    if (!resolved) return null;
    const globalConfigFile = (await readGlobalConfigFile()) as { content?: string } | null;
    const runtimeProvider = options.providers().find((provider) => provider.id === resolved);
    return customProviderInputFromConfigContent(
      String(globalConfigFile?.content ?? "{}"),
      resolved,
      runtimeProvider,
    );
  }

  const removeCustomProviderConfigFrom = async (
    scope: "project" | "global",
    providerId: string,
  ) => {
    const configFile = (await readProviderConfigFile(scope)) as { content?: string } | null;
    if (configFile?.content?.trim()) {
      const raw = configFile.content?.trim()
        ? configFile.content
        : '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';
      const next = formatConfigWithoutCustomProvider(raw, providerId);
      if (configsAreSemanticallyEqual(raw, next)) return;
      if (!(await writeProviderConfigFile(scope, next))) throw new Error(t("providers.not_connected"));
    }
  };

  const assertLocalConfigOwnsProvider = async (providerId: string) => {
    const configFiles = await Promise.all([
      readGlobalConfigFile(),
      readProjectConfigFile(),
    ]) as Array<{ content?: string } | null>;
    const [globallyOwned, projectOwned] = configFiles.map((configFile) => {
      const parsed = parse(configFile?.content ?? "") as Record<string, unknown> | undefined;
      const configuredProviders = isRecord(parsed?.provider) ? parsed.provider : {};
      return Object.prototype.hasOwnProperty.call(configuredProviders, providerId);
    });
    if (!globallyOwned && !projectOwned) {
      throw new Error(t("providers.delete_not_workspace_owned"));
    }
    // Keep a provider definition until the last write, so a failed cleanup
    // of the other config can be retried through the same ownership check.
    return globallyOwned ? ["project", "global"] as const : ["global", "project"] as const;
  };

  async function deleteProvider(providerId: string) {
    setStateField("providerAuthError", null);
    const resolved = providerId.trim();
    const providerBaseUrl = options.providerBaseUrl();
    if (!resolved) {
      throw new Error(t("providers.provider_id_required"));
    }
    if (
      isCloudManagedProviderKey(resolved) ||
      Object.values(state.importedCloudProviders).some((entry) => entry.providerId === resolved)
    ) {
      throw new Error(t("providers.delete_cloud_managed"));
    }

    const source = resolveProviderSource(resolved);
    if (source === "env" || source === "api" || resolved.toLowerCase() === "opencode") {
      throw new Error(t("providers.delete_config_only"));
    }

    const runStep = async <T>(
      step: "check_config" | "credentials" | "disabled_state" | "global_config" | "project_config",
      action: () => Promise<T>,
    ): Promise<T> => {
      const startedAt = performance.now();
      try {
        const result = await action();
        console.info("[provider-delete]", { step, outcome: "completed", durationMs: Math.round(performance.now() - startedAt) });
        return result;
      } catch (error) {
        console.warn("[provider-delete]", { step, outcome: "failed", durationMs: Math.round(performance.now() - startedAt) });
        throw new Error(t(`providers.delete_step_${step}`, {
          error: describeProviderError(error, t("providers.delete_failed")),
        }));
      }
    };

    const scopes = await runStep("check_config", () => assertLocalConfigOwnsProvider(resolved));
    await runStep("credentials", async () => {
      try {
        await removeProviderAuthCredentials(resolved);
      } catch (error) {
        const missingCredential = error instanceof JuggleWorkServerError
          ? error.code === "opencode_request_failed" && isRecord(error.details) && error.details.status === 404
          : /not found|unknown auth|404/i.test(error instanceof Error ? error.message : String(error ?? ""));
        if (!missingCredential) throw error;
      }
    });
    await runStep("disabled_state", () => ensureProjectProviderDisabledState(resolved, false, () => {}));
    for (const scope of scopes) {
      await runStep(`${scope}_config`, () => removeCustomProviderConfigFrom(scope, resolved));
    }
    await removeDeletedProviderFromQueries(getReactQueryClient(), providerBaseUrl, resolved);
    options.setDisabledProviders(
      options.disabledProviders().filter((entry) => entry.trim() !== resolved),
    );
    // Discard inventory reads started before the config was written.
    ++configuredLocalProvidersLoadVersion;
    state = {
      ...state,
      configuredLocalProviders: state.configuredLocalProviders.filter((provider) => provider.id !== resolved),
    };
    removeProviderFromState(resolved);
    options.markOpencodeConfigReloadRequired({ global: true });
    return t("providers.deleted", { provider: resolved });
  }

  async function connectCloudProviderInternal(
    cloudProviderId: string,
    optionsArg?: {
      silent?: boolean;
      authorityKey?: string;
      connection?: DenOrgLlmProviderConnection;
      authorityId: string;
      /**
       * Skip the per-provider engine dispose and the reload-required mark.
       * Only for a caller that applies the whole batch with ONE dispose
       * afterwards (cloud provider sync). Without that final dispose the
       * engine would keep serving the previous config.
       */
      deferEngineReload?: boolean;
    },
  ) {
    if (!optionsArg?.silent) {
      setStateField("providerAuthError", null);
    }
    const c = options.client();
    if (!c) {
      throw new Error(t("providers.not_connected"));
    }

    const settings = readDenSettings();
    const token = settings.authToken?.trim() ?? "";
    const orgId = settings.activeOrgId?.trim() ?? "";
    if (!token || !orgId) {
      throw new Error("Sign in to JuggleWork Cloud and choose an organization first.");
    }
    const authorityKey = optionsArg?.authorityKey ?? getCloudProviderAuthorityKey();
    const authorityId = optionsArg?.authorityId;
    if (!authorityId) throw new Error("Managed model identity is unavailable.");
    const assertCurrentAuthority = () => {
      assertCloudProviderAuthorityCurrent(authorityKey, getCloudProviderAuthorityKey());
    };
    let staleCredentialProviderId: string | null = null;
    let staleMirrorTarget: Awaited<ReturnType<typeof resolveJuggleWorkConfigTarget>> | null = null;

    try {
      const den = createDenClient({
        baseUrl: settings.baseUrl,
        token,
      });
      const connectionKey = JSON.stringify([
        settings.baseUrl.replace(/\/+$/, ""),
        orgId,
        token,
        cloudProviderId,
      ]);
      const provider = optionsArg?.connection ?? await cloudProviderConnectionSingleflight.run(
        connectionKey,
        () => den.getOrgLlmProviderConnection(orgId, cloudProviderId),
      );
      assertCurrentAuthority();
      assertProviderAllowedByDesktopPolicy(provider.providerId);
      const existingImported = state.importedCloudProviders[cloudProviderId] ?? null;
      const localProviderId = getCloudManagedProviderId(provider);
      let providerGatewayMirror: CloudImportedProvider["gatewayMirror"] = null;
      const resolvedCredentials = resolveCloudProviderCredentials(provider);
      const envEntries = resolvedCredentials.envEntries.filter((entry) => !/^JUGGLEWORK_GATEWAY_KEY_[A-Za-z0-9_]+$/.test(entry.key));
      const { primaryApiKey } = resolvedCredentials;
      const env = getCloudProviderEnv(provider.providerConfig);
      if (!primaryApiKey && env.length > 0) {
        throw new Error(`${provider.name} does not have a stored organization credential yet.`);
      }

      await assertCloudProviderImportSafe(provider);
      assertCurrentAuthority();

      if (envEntries.length > 0) {
        const juggleworkClient = options.juggleworkServer.getSnapshot().juggleworkServerClient;
        if (!juggleworkClient) {
          throw new Error(
            `${provider.name} needs environment variables (${envEntries
              .map((entry) => entry.key)
              .join(", ")}) but the JuggleWork server is not available.`,
          );
        }
        await juggleworkClient.upsertUserEnv(envEntries);
        assertCurrentAuthority();
      }
      if (primaryApiKey) {
        assertCurrentAuthority();
        await setProviderAuthCredentials(localProviderId, { type: "api", key: primaryApiKey });
        staleCredentialProviderId = localProviderId;
        assertCurrentAuthority();
        // Store a workspace/org/cloud-row owned mirror for server-side media
        // resolution. It is intentionally excluded from broad process injection.
        const mirrorTarget = await resolveJuggleWorkConfigTarget("write");
        staleMirrorTarget = mirrorTarget;
        providerGatewayMirror = await writeGatewayMirror(
          mirrorTarget.juggleworkClient,
          mirrorTarget.juggleworkWorkspaceId ?? "",
          orgId,
          cloudProviderId,
          primaryApiKey,
        );
        assertCurrentAuthority();
        if (!providerGatewayMirror) {
          throw new Error("This JuggleWork server cannot securely own the cloud gateway credential. Update it and retry the import.");
        }
        // Only a legacy workspace-scoped record is replaced here; it belonged to
        // this workspace alone. The previous shared record has the same key
        // and was just overwritten, so there is nothing else to delete.
        if (existingImported?.gatewayMirror?.workspaceId && existingImported.gatewayMirror.key !== providerGatewayMirror.key) {
          await removeGatewayMirror(mirrorTarget.juggleworkClient, mirrorTarget.juggleworkWorkspaceId ?? "", cloudProviderId);
        }
        if (existingImported && !existingImported.gatewayMirror && existingImported.cloudProviderId === cloudProviderId) {
          try {
            await mirrorTarget.juggleworkClient?.deleteUserEnv(legacyGatewayMirrorEnvName(cloudProviderId));
          } catch (error) {
            if (!(error instanceof JuggleWorkServerError && error.status === 404)) throw error;
          }
        }
      }
      if (existingImported?.providerId && existingImported.providerId !== localProviderId) {
        // The mirror is keyed by the stable cloud row id, not the local runtime
        // provider id. The write above replaced its value, so deleting it here
        // would remove the freshly issued token during legacy-id migration.
        try {
          await removeProviderAuthCredentials(existingImported.providerId);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error ?? "");
          if (!/not found|unknown auth|404/i.test(message.toLowerCase())) {
            throw error;
          }
        }
      }
      // Cloud providers are runtime-managed: upsert (and delete a renamed
      // predecessor) via the server's per-key provider merge instead of
      // editing the user's opencode.jsonc. The deployment catalog fills the
      // model metadata Den did not publish — the `lpr_*` key means the engine
      // will never resolve it on its own.
      const catalog = await loadDeploymentModelCatalog(settings.baseUrl);
      assertCurrentAuthority();
      await patchRuntimeProviders(
        buildRuntimeProviderPatch(
          provider,
          localProviderId,
          existingImported?.providerId ?? null,
          catalog,
        ),
      );
      assertCurrentAuthority();
      await stripLegacyCloudProviderBlocks([existingImported?.providerId]);
      await removeCloudProviderDisabledState([
        localProviderId,
        existingImported?.providerId ?? "",
      ]);
      if (!optionsArg?.deferEngineReload) options.markOpencodeConfigReloadRequired();

      const nextImportedProviders = {
        ...state.importedCloudProviders,
        [provider.id]: { ...buildCloudImportedProvider(provider, Date.now(), orgId, providerGatewayMirror, catalog), authorityId },
      };
      await persistImportedCloudProviders(nextImportedProviders);
      assertCurrentAuthority();

      if (!optionsArg?.deferEngineReload) {
        await refreshProviders({ dispose: true });
      }
      assertCurrentAuthority();
      refreshSnapshot();
      emitChange();
      return `${t("status.connected")} ${provider.name}`;
    } catch (error) {
      if (error instanceof StaleCloudProviderAuthorityError) {
        // The authority can change while an awaited credential write is in
        // progress. This workspace mutation queue prevents the new account
        // from committing until this task exits, so it is safe to roll back
        // anything the stale task managed to write before yielding.
        if (staleMirrorTarget) {
          await removeGatewayMirror(
            staleMirrorTarget.juggleworkClient,
            staleMirrorTarget.juggleworkWorkspaceId ?? "",
            cloudProviderId,
          ).catch(() => undefined);
        }
        if (staleCredentialProviderId) {
          await removeProviderAuthCredentials(staleCredentialProviderId).catch(() => undefined);
        }
        throw error;
      }
      const message = describeProviderError(error, "Failed to connect organization provider.");
      if (!optionsArg?.silent) {
        setStateField("providerAuthError", message);
      }
      throw error instanceof Error ? error : new Error(message);
    }
  }

  async function connectCloudProvider(cloudProviderId: string) {
    const workspaceKey = currentWorkspaceKey();
    return await cloudProviderWorkspaceMutationQueue.run(workspaceKey, async () => {
      const authorityKey = getCloudProviderAuthorityKey();
      const host = await managedProviderHost();
      const workspaceId = options.runtimeWorkspaceId()?.trim();
      if (!host || !workspaceId) throw new Error("Local model authority is unavailable.");
      const authorityId = await confirmManagedProviderScope(host);
      await host.setManagedProviderReadiness(workspaceId, authorityId, false);
      const result = await connectCloudProviderInternal(cloudProviderId, { authorityKey, authorityId });
      void runCloudProviderSync("model_picker_open");
      return result;
    });
  }

  /** Rotate only after a gateway-classified 401, then atomically re-import the
   * returned projection into auth, the mirror, runtime config, and the engine. */
  async function repairGatewayCredential(providerId: string | null): Promise<boolean> {
    const workspaceKey = currentWorkspaceKey();
    const repairKey = `${workspaceKey}::${providerId?.trim() || "single-cloud-provider"}`;
    return await gatewayCredentialRepairSingleflight.run(repairKey, () =>
      cloudProviderWorkspaceMutationQueue.run(workspaceKey, async () => {
        const importedProviders = await refreshImportedCloudProviders({ strict: true });
        const target = resolveGatewayCredentialRepairTarget(importedProviders, providerId);
        if (!target) return false;

        const authorityKey = getCloudProviderAuthorityKey();
        const settings = readDenSettings();
        const token = settings.authToken?.trim() ?? "";
        const orgId = settings.activeOrgId?.trim() ?? "";
        if (!token || !orgId) {
          throw new Error("Sign in to JuggleWork Cloud and choose an organization first.");
        }
        const host = await managedProviderHost();
        const workspaceId = options.runtimeWorkspaceId()?.trim();
        if (!host || !workspaceId) return false;
        const authorityId = await confirmManagedProviderScope(host);
        if (importedProviders[target.cloudProviderId]?.authorityId !== authorityId) return false;
        await host.setManagedProviderReadiness(workspaceId, authorityId, false);
        const den = createDenClient({ baseUrl: settings.baseUrl, token });
        // Normal connect is intentionally idempotent and returns the exact
        // credential currently installed for this device. Hash it locally;
        // the raw rejected token never enters the rotation request body.
        const current = await den.getOrgLlmProviderConnection(orgId, target.cloudProviderId);
        assertCloudProviderAuthorityCurrent(authorityKey, getCloudProviderAuthorityKey());
        const rejectedCredential = resolveCloudProviderCredentials(current).primaryApiKey;
        if (!rejectedCredential) {
          throw new Error("The cloud provider did not return its current gateway credential.");
        }
        const rejectedCredentialDigest = await digestGatewayCredential(rejectedCredential);
        const connection = await den.rotateOrgLlmProviderGatewayCredential(
          orgId,
          target.cloudProviderId,
          { rejectedCredentialDigest, requestId: globalThis.crypto.randomUUID() },
        );
        assertCloudProviderAuthorityCurrent(authorityKey, getCloudProviderAuthorityKey());
        await connectCloudProviderInternal(target.cloudProviderId, {
          silent: true,
          authorityKey,
          authorityId,
          connection,
        });
        assertCloudProviderAuthorityCurrent(authorityKey, getCloudProviderAuthorityKey());
        await host.setManagedProviderReadiness(workspaceId, authorityId, true);
        try {
          if (!await refreshProviders({ force: true })) throw new Error("Managed model catalog refresh failed.");
          assertCloudProviderAuthorityCurrent(authorityKey, getCloudProviderAuthorityKey());
          return true;
        } catch (error) {
          await host.setManagedProviderReadiness(workspaceId, authorityId, false);
          throw error;
        }
      }),
    );
  }

  type CleanupTarget = {
    client: JuggleWorkServerClient;
    workspaceId: string;
    root: string;
    engine: Client | null;
    baseUrl: string;
    organizationId: string;
    isCurrent: () => boolean;
  };

  const applySignedOutCleanupToCurrentStore = (target: CleanupTarget) => {
    if (!target.isCurrent() || disposed || currentWorkspaceKey() !== `${target.root}::${target.workspaceId}` ||
      options.juggleworkServer.getSnapshot().juggleworkServerClient !== target.client) return;
    importedCloudProvidersWorkspaceKey = currentWorkspaceKey();
    mutateState((current) => ({ ...current, importedCloudProviders: {}, cloudOrgProviders: [], cloudOrgProvidersError: null, providerAuthMethods: {} }));
  };

  async function removeCloudProviderInternal(
    cloudProviderId: string,
    optionsArg?: { silent?: boolean },
  ) {
    if (!optionsArg?.silent) {
      setStateField("providerAuthError", null);
    }
    const imported = state.importedCloudProviders[cloudProviderId];
    if (!imported) {
      throw new Error("This cloud provider has not been imported into the workspace.");
    }

    clearPickerPreview();

    try {
      await cleanupCloudProviderIndependently({
        mirror: async () => {
          const mirrorTarget = await resolveJuggleWorkConfigTarget("write");
          if (imported.gatewayMirror) {
            await removeGatewayMirror(
              mirrorTarget.juggleworkClient,
              mirrorTarget.juggleworkWorkspaceId ?? "",
              cloudProviderId,
            );
          } else if (imported.cloudProviderId === cloudProviderId) {
            try {
              await mirrorTarget.juggleworkClient?.deleteUserEnv(legacyGatewayMirrorEnvName(cloudProviderId));
            } catch (error) {
              if (!(error instanceof JuggleWorkServerError && error.status === 404)) throw error;
            }
          }
        },
        auth: async () => {
          try {
            await removeProviderAuthCredentials(imported.providerId);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error ?? "");
            if (!/not found|unknown auth|404/i.test(message.toLowerCase())) throw error;
          }
        },
        runtime: async () => {
          await patchRuntimeProviders({ [imported.providerId]: null });
          await stripLegacyCloudProviderBlocks([imported.providerId]);
          await removeCloudProviderDisabledState([imported.providerId, imported.cloudProviderId]);
        },
      });
      options.markOpencodeConfigReloadRequired();

      const nextImportedProviders = { ...state.importedCloudProviders };
      delete nextImportedProviders[cloudProviderId];
      await persistImportedCloudProviders(nextImportedProviders);

      refreshSnapshot();
      emitChange();
      return `${t("providers.disconnected_prefix")} ${imported.name}`;
    } catch (error) {
      const message = describeProviderError(error, t("providers.disconnect_failed"));
      if (!optionsArg?.silent) {
        setStateField("providerAuthError", message);
      }
      throw error instanceof Error ? error : new Error(message);
    }
  }

  async function purgeSignedOutTarget(target: CleanupTarget): Promise<boolean> {
    if (!target.isCurrent()) return false;
    const { client, workspaceId } = target;
    let config: Record<string, unknown> | null = null;
    const failures: CloudCleanupFailure[] = [];
    const attempt = async (stage: string, work: () => Promise<unknown>) => {
      try { await work(); } catch (error) { failures.push(...describeCloudCleanupFailure(stage, error)); }
    };
    await attempt("provider_baseline_read", async () => { config = (await client.getConfig(workspaceId)).jugglework ?? {}; });
    if (!target.isCurrent()) return false;
    if (config) {
      const imports = readWorkspaceCloudImports(config);
      const remaining = { ...imports.providers };
      for (const [cloudId, imported] of Object.entries(imports.providers)) {
        if (!target.isCurrent()) return false;
        await attempt("provider_cleanup", async () => {
          await cleanupCloudProviderIndependently({
            mirror: async () => {
              if (!target.isCurrent()) return;
              if (imported.gatewayMirror) await removeGatewayMirror(client, workspaceId, cloudId);
              else if (imported.cloudProviderId === cloudId) {
                try { await client.deleteUserEnv(legacyGatewayMirrorEnvName(cloudId)); }
                catch (error) {
                  if (!(error instanceof JuggleWorkServerError && error.status === 404 && error.code === "env_not_found")) throw error;
                }
              }
            },
            auth: async () => {
              if (target.isCurrent()) await removeProviderAuthCredentials(imported.providerId, target);
            },
            runtime: async () => {
              if (!target.isCurrent()) return;
              await client.patchConfig(workspaceId, { opencode: { provider: { [imported.providerId]: null } } });
              options.markOpencodeConfigReloadRequired({ workspaceId });
              if (!target.isCurrent()) return;
              // Only remove legacy blocks for exact tracked imports; this is best effort.
              try {
                const raw = (await client.readOpencodeConfigFile(workspaceId, "project"))?.content;
                if (raw && target.isCurrent()) {
                  const next = formatConfigWithoutCloudProviders(raw, [imported.providerId]);
                  if (!configsAreSemanticallyEqual(raw, next)) await client.writeOpencodeConfigFile(workspaceId, "project", next);
                }
              } catch { /* The runtime entry is authoritative. */ }
              if (target.isCurrent()) {
                const providerIds = [imported.providerId, cloudId];
                await removeManagedRuntimeDisabledProviders({ juggleworkClient: client, workspaceId, providerIds, isCurrent: target.isCurrent });
                if (target.isCurrent() && !disposed && currentWorkspaceKey() === `${target.root}::${workspaceId}` && options.juggleworkServer.getSnapshot().juggleworkServerClient === client) {
                  options.setDisabledProviders(withoutDisabledProviders(options.disabledProviders(), providerIds));
                }
              }
            },
          });
          delete remaining[cloudId];
        });
      }
      if (!target.isCurrent()) return false;
      if (Object.keys(remaining).length !== Object.keys(imports.providers).length) {
        await attempt("provider_baseline_write", async () => {
          // Preserve unrelated config updates made while provider cleanup ran.
          const latest = (await client.getConfig(workspaceId)).jugglework ?? {};
          if (!target.isCurrent()) return;
          const observed = isRecord(config?.cloudImports) ? config.cloudImports : {};
          const observedProviders = isRecord(observed.providers) ? observed.providers : {};
          const rawImports = isRecord(latest.cloudImports) ? latest.cloudImports : {};
          const providers = isRecord(rawImports.providers) ? { ...rawImports.providers } : {};
          let changed = false;
          for (const [key, entry] of Object.entries(observedProviders)) {
            const cloudId = isRecord(entry) && typeof entry.cloudProviderId === "string" ? entry.cloudProviderId.trim() : key.trim();
            if (Object.hasOwn(imports.providers, cloudId) && !Object.hasOwn(remaining, cloudId) &&
              Object.hasOwn(providers, key) && JSON.stringify(providers[key]) === JSON.stringify(entry)) {
              delete providers[key];
              changed = true;
            }
          }
          if (changed) await client.patchConfig(workspaceId, { jugglework: { cloudImports: { ...rawImports, providers } } });
        });
      }
    }
    if (!target.isCurrent()) return false;
    await attempt("mcp_cleanup", () => cleanupJuggleWorkCloudMcpAfterSignOut({
      context: { denBaseUrl: target.baseUrl, serverBaseUrl: client.baseUrl, workspaceId, orgId: target.organizationId },
      juggleworkClient: client,
      opencodeClient: target.engine,
      directory: target.root,
      isCurrent: target.isCurrent,
    }));
    if (failures.length) throw new CloudCleanupError("workspace_cloud_cleanup_incomplete", failures);
    if (!target.isCurrent()) return false;
    try {
      await options.onProviderAvailabilityChanged?.({ endpoint: client.baseUrl, workspaceId, workspaceRoot: target.root });
    } catch (error) {
      console.warn("[cloud-provider-cleanup] availability refresh failed", describeCloudCleanupFailure("availability_refresh", error));
    }
    return true;
  }

  async function removeCloudProvider(cloudProviderId: string) {
    return await removeCloudProviderInternal(cloudProviderId);
  }

  const logCloudProviderSyncError = (reason: CloudProviderSyncReason, error: unknown) => {
    const message = describeProviderError(error, "Cloud provider sync failed.");
    console.warn(`[cloud-provider-sync:${reason}] ${message}`);
    return message;
  };

  const getCloudProviderSyncContextKey = () => {
    const settings = readDenSettings();
    return [
      settings.baseUrl,
      settings.activeOrgId?.trim() ?? "",
      settings.authToken?.trim() ?? "",
      options.selectedWorkspaceDisplay().workspaceType,
      options.selectedWorkspaceRoot().trim(),
      options.runtimeWorkspaceId() ?? "",
      options.client() ? "connected" : "disconnected",
    ].join("::");
  };

  const getCloudProviderAuthorityKey = () => [
    getCloudProviderSyncContextKey(),
    readDenUserId()?.trim() ?? "",
    currentWorkspaceKey(),
    managedProviderEpoch(),
  ].join("::");

  const hasCloudProviderSyncPrerequisites = () => {
    const settings = readDenSettings();
    const workspaceTarget =
      options.selectedWorkspaceRoot().trim() || options.runtimeWorkspaceId() || "";
    return Boolean(
      options.client() &&
        settings.authToken?.trim() &&
        settings.activeOrgId?.trim() &&
        workspaceTarget,
    );
  };

  /**
   * Strip everything an account left in this workspace: the `lpr_*` provider
   * blocks and their credentials, orphan blocks an earlier cleanup missed, and
   * the JuggleWork Cloud MCP with its account-scoped bearer token.
   *
   * Signed-in ownership reconciliation uses this purge before applying the
   * new owner's state. Sign-out instead runs against a captured target.
   */
  const purgeWorkspaceCloudState = async () => {
    // Capture the target before cleanup starts. Sign-out and organization
    // transitions can change the route-backed option readers while the async
    // purge is still running.
    const availabilityScope = {
      endpoint: options.juggleworkServer.getSnapshot().juggleworkServerClient?.baseUrl ?? "",
      workspaceId: options.runtimeWorkspaceId() ?? "",
      workspaceRoot: options.selectedWorkspaceRoot(),
    };
    // Capture the import records BEFORE clearing state so the removals below
    // can still find them.
    const importedIds = Object.keys(state.importedCloudProviders);

    const failures: unknown[] = [];
    for (const cloudId of importedIds) {
      try {
        await removeCloudProviderInternal(cloudId, { silent: true });
      } catch (error) {
        failures.push(error);
      }
    }

    // Sweep any `lpr_*` provider keys that remain but weren't tracked in
    // importedCloudProviders (a previous failed cleanup, or an external edit).
    try {
      const orphans = await sweepOrphanCloudProvidersFromConfig();
      for (const providerId of orphans) {
        try {
          await removeProviderAuthCredentials(providerId);
        } catch {
          // Ignore auth removal failures for orphans
        }
      }
      if (orphans.length > 0) {
        options.markOpencodeConfigReloadRequired();
      }
    } catch (error) {
      failures.push(error);
    }

    try { await removeCloudMcpFromWorkspace(); } catch (error) { failures.push(error); }

    if (failures.length) throw new Error("workspace_cloud_cleanup_incomplete");

    // Clear state AFTER cleanup so the records were available during removal.
    mutateState((current) => ({
      ...current,
      cloudOrgProviders: [],
      cloudOrgProvidersError: null,
      providerAuthMethods: {},
      importedCloudProviders: {},
    }));
    refreshSnapshot();
    emitChange();
    try {
      await options.onProviderAvailabilityChanged?.(availabilityScope);
    } catch (error) {
      // Cloud cleanup already succeeded. A cache refresh failure must not turn
      // sign-out or an organization switch into a failed cleanup.
      console.warn("[media-models] provider lifecycle refresh failed", error);
    }
  };

  /**
   * Remove the auto-managed cloud MCP from this workspace, both from the
   * JuggleWork server's config and from the running engine. Its Authorization
   * header carries a token minted for one account, and the MCP scope is keyed
   * by deployment/org/workspace but never by user — so two accounts in the
   * same org would otherwise silently share one token.
   */
  const removeCloudMcpFromWorkspace = async () => {
    const settings = readDenSettings();
    const target = await resolveJuggleWorkConfigTarget("write").catch(() => null);
    const juggleworkClient = target?.canUseJuggleWorkServer ? target.juggleworkClient : null;
    const workspaceId = target?.juggleworkWorkspaceId?.trim() ?? "";
    const orgId = settings.activeOrgId?.trim() ?? "";
    const serverBaseUrl = juggleworkClient?.baseUrl?.trim() ?? "";

    // The scope only drives local metadata cleanup; the removals below still
    // run when it cannot be built (for example after the org id is cleared).
    await cleanupJuggleWorkCloudMcpAfterSignOut({
      context: {
        denBaseUrl: settings.baseUrl,
        serverBaseUrl,
        workspaceId,
        orgId,
      },
      juggleworkClient: juggleworkClient && workspaceId ? juggleworkClient : null,
      opencodeClient: options.client(),
      directory: options.selectedWorkspaceRoot(),
    });
  };

  /**
   * The import baseline records what Den published, not what the engine loaded.
   * Cloud providers live in the server-side runtime config, which the engine
   * only reads at startup or on reload, and the reload that follows an import
   * is best effort — it runs right after sign-in or a relaunch, exactly when
   * the engine is least likely to be reachable. Once the baseline is written
   * every later sync short-circuits on `isCloudProviderOutOfSync`, so a single
   * dropped reload would leave the workspace without its org providers until
   * the user restarts again. Verify against the engine and let the reload
   * coordinator apply them when they are missing.
   */
  const markReloadWhenEngineMissesCloudProviders = async (
    workspaceId: string,
    knownProviderList: ProviderListResponse | null,
    enabledCloudGroupIds: ReadonlySet<string>,
  ) => {
    // Reuse the list a reload in this pass already fetched. Otherwise read the
    // cached one the settings and session UI render, so "missing here" is
    // exactly what the user is looking at. Never read `options.providers()`:
    // that React state lags a reload by a render and would report a provider
    // missing right after importing it.
    const providerList = knownProviderList ?? (await refreshProviders().catch(() => null));
    // An unreadable list says nothing about the engine's config — the next
    // sync trigger retries rather than reloading on a guess.
    if (!providerList) return;

    // Model-level: an in-place model edit keeps the provider id, so an
    // id-only check would call a deferred (409) or dropped reload "applied".
    // Credential-level: a re-import that reinstalled a lost gateway credential
    // keeps the provider and models listed, so without this the deferred
    // (409, a task was running) reload looked applied and was never retried.
    if (!shouldMarkUnappliedCloudProviderReload({
      workspaceId,
      imported: state.importedCloudProviders,
      enabledCloudGroupIds,
      engineProviders: providerList.all ?? [],
      engineConnectedProviderIds: Array.isArray(providerList.connected) ? new Set(providerList.connected) : null,
    })) return;
    // Scoped to this workspace: a reload of another workspace does not apply
    // this one's runtime config, so it must not clear the request.
    options.markOpencodeConfigReloadRequired({ workspaceId });
  };

  async function performCloudProviderSync(reason: CloudProviderSyncReason) {
    if (!hasCloudProviderSyncPrerequisites()) {
      return false;
    }

    // Imports, baseline reads, and persistence all go through the JuggleWork
    // server target (patchRuntimeProviders throws without it). Running before
    // the target resolves made the baseline read fall back to an empty source
    // and re-import every org provider — engine dispose churn on settings open.
    const epoch = managedProviderEpoch();
    const authorityKey = getCloudProviderAuthorityKey();
    const target = await resolveJuggleWorkConfigTarget("write");
    if (!target.canUseJuggleWorkServer || !target.juggleworkClient || !target.juggleworkWorkspaceId) {
      return false;
    }
    const assertCurrentAuthority = () => {
      assertCloudProviderAuthorityCurrent(authorityKey, getCloudProviderAuthorityKey());
      if (!managedProviderConfirmationCurrent(epoch)) throw new StaleCloudProviderAuthorityError();
    };
    assertCurrentAuthority();
    const host = await managedProviderHost();
    if (!host || host.baseUrl !== target.juggleworkClient.baseUrl) return false;
    const workspaceId = target.juggleworkWorkspaceId;
    const catalogKey = cloudGroupCatalogKey();
    const hideManagedCatalog = () => {
      if (epoch !== managedProviderEpoch()) return;
      clearPickerPreview();
      getReactQueryClient().setQueryData(catalogKey, []);
      writePersistedCloudGroupCatalog(null);
      notifyManagedProviderCatalogChanged();
    };
    const fenceRejectedAuthority = async (revision: string, error: unknown) => {
      if (!managedProviderConfirmationCurrent(epoch) || !isManagedProviderAuthorityRejected(error)) return;
      clearPickerPreview();
      const { revision: fenced } = await host.fenceManagedProviderAuthority(revision);
      if (fenced) hideManagedCatalog();
    };
    let authorityId: string;
    const { revision } = await host.managedProviderRevision();
    assertCurrentAuthority();
    try {
      authorityId = await confirmManagedProviderScope(host, revision);
    } catch (error) {
      await fenceRejectedAuthority(revision, error);
      throw error;
    }
    assertCurrentAuthority();

    let importedProviders: Record<string, CloudImportedProvider>;
    try {
      importedProviders = await refreshImportedCloudProviders({ strict: true });
      assertCurrentAuthority();
    } catch (error) {
      logCloudProviderSyncError(reason, error);
      return false;
    }

    // Settle workspace ownership before reconciling. A sign-out or account
    // switch can only purge the workspace that was active at the time; every
    // other workspace still holds the previous account's providers and cloud
    // MCP token until it is opened, which is here. Ordered after the baseline
    // read so the purge sees this workspace's records, and inside the same
    // pass as the import below so a switch cannot race a fresh import.
    const settings = readDenSettings();
    const currentOwnerId = workspaceCloudStateOwnerIdentity({
      userId: readDenUserId(),
      organizationId: settings.activeOrgId,
    });
    const ownerAction = workspaceCloudStateOwnerAction({
      storedOwnerId: readWorkspaceCloudStateOwner(target.juggleworkWorkspaceId),
      currentOwnerId,
    });
    if (ownerAction === "purge") {
      await host.setManagedProviderReadiness(workspaceId, authorityId, false);
      hideManagedCatalog();
      assertCurrentAuthority();
      await purgeWorkspaceCloudState();
      assertCurrentAuthority();
      importedProviders = {};
    }
    if (ownerAction !== "keep") {
      writeWorkspaceCloudStateOwner(target.juggleworkWorkspaceId, currentOwnerId);
    }
    const publishPreview = beginPickerPreview(host.baseUrl);
    const liveProviders = await refreshCloudOrgProviders({ force: true }).catch(async (error) => {
      assertCurrentAuthority();
      await fenceRejectedAuthority(authorityId, error);
      throw error;
    });
    assertCurrentAuthority();
    const liveProviderMap = new Map(liveProviders.map((provider) => [provider.id, provider]));
    // Suspend changed or withdrawn providers before any inventory read or write.
    // Requests using other confirmed providers can continue during reconciliation.
    const suspendedProviderIds = Object.values(importedProviders).filter((imported) => {
      const live = liveProviderMap.get(imported.cloudProviderId);
      return !live || imported.authorityId !== authorityId ||
        isCloudProviderOutOfSync(live, imported, settings.activeOrgId);
    }).map((imported) => imported.providerId);
    if (suspendedProviderIds.length > 0) {
      await host.setManagedProviderReadiness(workspaceId, authorityId, false, suspendedProviderIds);
      assertCurrentAuthority();
      notifyManagedProviderCatalogChanged();
    }
    // The import baseline only says that we *previously* wrote a cloud
    // provider. It is not proof that its runtime config block still exists:
    // a config cleanup or an interrupted migration can leave the baseline
    // intact while the engine has no such provider at all. In that case a
    // reload cannot recover anything, so force one idempotent re-import.
    // Treat an unreadable engine list as unknown rather than re-importing on
    // a transient startup/network error.
    const engineProviderList = await host.managedProviderInventory(workspaceId);
    assertCurrentAuthority();
    const engineProviderIds = engineProviderList
      ? new Set((engineProviderList.all ?? []).map((provider) => provider.id))
      : null;
    const engineConnectedProviderIds = engineProviderList
      ? new Set(engineProviderList.connected ?? [])
      : null;
    const failures: string[] = [];
    const processedLiveProviderIds = new Set<string>();
    let configChanged = false;
    // 逐个 provider 的 dispose 已推迟到循环之后统一做一次。如果在那之前
    // 抛错（授权失效、网络），已写入的配置没有 dispose 也没有重载标记，
    // 引擎会一直用旧配置。try/finally 在这种情况下补一个重载标记，
    // 让 reload-coordinator 在空闲时兜底应用。
    let deferredConfigApplied = false;
    let deferredConfigPending = false;
    const markDeferredWrite = () => { deferredConfigPending = true; };
    const newlyImported: Array<{ id: string; name: string; providerId: string; firstModelId?: string; firstModelName?: string }> = [];
    let reloadedProviderList: ProviderListResponse | null = null;

    try {
    for (const importedProvider of Object.values(importedProviders)) {
      const liveProvider = liveProviderMap.get(importedProvider.cloudProviderId);
      if (!liveProvider) {
        try {
          await removeCloudProviderInternal(importedProvider.cloudProviderId, { silent: true });
          configChanged = true;
        } catch (error) {
          failures.push(logCloudProviderSyncError(reason, error));
        }
        continue;
      }

      processedLiveProviderIds.add(liveProvider.id);

      const missingFromEngine = engineProviderIds !== null &&
        !engineProviderIds.has(importedProvider.providerId);
      const baselineOutOfSync = isCloudProviderOutOfSync(
        liveProvider,
        importedProvider,
        settings.activeOrgId,
      );
      const credentialMissing = Boolean(importedProvider.gatewayMirror) &&
        !missingFromEngine &&
        !baselineOutOfSync &&
        engineConnectedProviderIds !== null &&
        !engineConnectedProviderIds.has(importedProvider.providerId);

      // A healthy connection re-arms the one-shot recovery. Missing provider
      // blocks and stale Den baselines are separate reconciliation reasons and
      // must never be suppressed by the credential circuit breaker.
      if (!credentialMissing) {
        shouldAttemptLostGatewayCredentialRecovery({
          workspaceId: target.juggleworkWorkspaceId,
          importedProvider,
          credentialMissing: false,
        });
      }

      if (importedProvider.authorityId === authorityId && cloudProviderReconcileAction({
        liveProvider,
        importedProvider,
        organizationId: settings.activeOrgId,
        engineProviderIds,
        engineConnectedProviderIds,
      }) === "keep") {
        continue;
      }

      if (importedProvider.authorityId === authorityId && credentialMissing && !shouldAttemptLostGatewayCredentialRecovery({
        workspaceId: target.juggleworkWorkspaceId,
        importedProvider,
        credentialMissing: true,
      })) {
        continue;
      }

      try {
        // Reconcile in place with a single idempotent rewrite. Re-importing
        // via connectCloudProviderInternal fetches the fresh Den model list
        // and fully replaces the `lpr_*` provider block (added/changed/removed
        // models) while keeping the import baseline. The previous
        // remove-then-reconnect dance could leave the block deleted if the
        // reconnect aborted on a stale in-memory connected-providers guard,
        // so the workspace kept the first-import snapshot forever (#2346).
        markDeferredWrite();
        await connectCloudProviderInternal(liveProvider.id, { silent: true, authorityKey, authorityId, deferEngineReload: true });
        configChanged = true;
      } catch (error) {
        // A transient import/write failure did not reach the engine reload, so
        // a later sync may safely retry. Only a completed import is fenced
        // while the engine continues to reject its replacement credential.
        if (credentialMissing) {
          forgetLostGatewayCredentialRecovery({
            workspaceId: target.juggleworkWorkspaceId,
            importedProvider,
          });
        }
        if (error instanceof StaleCloudProviderAuthorityError) throw error;
        failures.push(logCloudProviderSyncError(reason, error));
      }
    }

    const nextImportedProviders = state.importedCloudProviders;
    for (const liveProvider of liveProviders) {
      if (processedLiveProviderIds.has(liveProvider.id)) {
        continue;
      }
      if (nextImportedProviders[liveProvider.id]) {
        continue;
      }

      try {
        markDeferredWrite();
        await connectCloudProviderInternal(liveProvider.id, { silent: true, authorityKey, authorityId, deferEngineReload: true });
        configChanged = true;
        const firstModel = liveProvider.models[0] ?? null;
        newlyImported.push({
          id: liveProvider.id,
          name: liveProvider.name,
          providerId: liveProvider.providerId,
          firstModelId: firstModel?.id,
          firstModelName: firstModel?.name ?? firstModel?.id,
        });
      } catch (error) {
        if (error instanceof StaleCloudProviderAuthorityError) throw error;
        failures.push(logCloudProviderSyncError(reason, error));
      }
    }

    if (configChanged) {
      await refreshProviders({ dispose: true });
      deferredConfigApplied = true;
      reloadedProviderList = await host.managedProviderInventory(workspaceId);
      assertCurrentAuthority();
    }
    } finally {
      // 写过配置、但最终 dispose 没跑成（异常提前退出）：补标记，不吞原异常。
      if (deferredConfigPending && !deferredConfigApplied) {
        options.markOpencodeConfigReloadRequired({ workspaceId: target.juggleworkWorkspaceId });
      }
    }

    // Runs whether or not this pass changed anything: the import that needs
    // applying may be one an earlier pass wrote while the engine was down.
    await markReloadWhenEngineMissesCloudProviders(
      target.juggleworkWorkspaceId,
      reloadedProviderList ?? (configChanged ? null : engineProviderList),
      new Set(liveProviderMap.keys()),
    );

    // Notify the UI about newly imported providers so the global toast
    // can be shown regardless of which route is active.
    if (newlyImported.length > 0) {
      dispatchNewProviders({
        providers: newlyImported,
        source: reason === "sign_in" ? "sign_in" : "cloud_sync",
      });
    }

    if (failures.length > 0) {
      throw new Error(failures.join("\n"));
    }
    assertCurrentAuthority();
    const finalInventory = reloadedProviderList ?? engineProviderList;
    const connected = new Set(finalInventory.connected);
    if (liveProviders.some((provider) => {
      const id = getCloudManagedProviderId(provider);
      const loaded = finalInventory.all.find((entry) => entry.id === id);
      return !connected.has(id) || !loaded || provider.models.some((model) => !loaded.models[model.id]);
    })) return false;
    await host.setManagedProviderReadiness(workspaceId, authorityId, true);
    assertCurrentAuthority();
    if (!await refreshProviders({ force: true })) throw new Error("Managed model catalog refresh failed.");
    assertCurrentAuthority();
    const enabledGroupIds = liveProviders.map(getCloudManagedProviderId);
    getReactQueryClient().setQueryData(catalogKey, enabledGroupIds);
    writePersistedCloudGroupCatalog(enabledGroupIds);
    publishPreview(liveProviders, finalInventory);
    notifyManagedProviderCatalogChanged();
    return true;
  }

  let latestCloudProviderSyncSucceeded = false;
  const cloudProviderSyncQueue = createLatestSyncQueue<CloudProviderSyncReason>(
    async (reason) => {
      latestCloudProviderSyncSucceeded = false;
      const workspaceKey = currentWorkspaceKey();
      await cloudProviderWorkspaceMutationQueue.run(workspaceKey, () => performCloudProviderSync(reason)).then((succeeded) => {
        latestCloudProviderSyncSucceeded = succeeded;
      }).catch((error) => {
        if (error instanceof StaleCloudProviderAuthorityError) return;
        const message = logCloudProviderSyncError(reason, error);
        if (reason === "settings_cloud_opened") {
          setStateField("cloudOrgProvidersError", message);
        }
      });
    },
  );

  function runCloudProviderSync(reason: CloudProviderSyncReason) {
    if (reason === "settings_cloud_opened") {
      setStateField("providerAuthError", null);
    }
    return cloudProviderSyncQueue.run(reason);
  }

  async function runCloudProviderSyncForReadiness(reason: CloudProviderSyncReason) {
    await cloudProviderSyncQueue.run(reason);
    return latestCloudProviderSyncSucceeded;
  }

  async function disconnectProvider(providerId: string) {
    setStateField("providerAuthError", null);
    const c = options.client();
    if (!c) {
      throw new Error(t("providers.not_connected"));
    }

    const resolved = providerId.trim();
    if (!resolved) {
      throw new Error(t("providers.provider_id_required"));
    }

    const trackedImport = Object.values(state.importedCloudProviders).find(
      (entry) => entry.providerId === resolved,
    );
    if (trackedImport) {
      return await removeCloudProvider(trackedImport.cloudProviderId);
    }

    // TIPS: credential removal only disconnects providers whose key lives in
    // the engine's auth store. Two kinds do not:
    //   - OpenCode Zen: built-in / env-backed, nothing to delete.
    //   - `source: "config"`: declared in an OpenCode config file (typically
    //     `~/.config/opencode/opencode.json`) with an inline `options.apiKey`,
    //     so `DELETE /auth/<id>` is a no-op and the provider stays connected.
    // Both need `disabled_providers` (runtime OPENCODE_CONFIG injection) to
    // actually disappear. Env-backed providers keep the old behavior — the UI
    // does not offer Disconnect for them, and disabling would fight the shell.
    const needsDisabledFlag =
      resolved.toLowerCase() === DESKTOP_RESTRICTION_OPENCODE_PROVIDER_ID ||
      resolveProviderSource(resolved) === "config";

    try {
      try {
        await removeProviderAuthCredentials(resolved);
      } catch (error) {
        if (!needsDisabledFlag) throw error;
        // Config-file and built-in providers usually have no stored
        // credentials; the disable below is what actually disconnects them.
      }

      if (needsDisabledFlag) {
        await ensureProjectProviderDisabledState(resolved, true);
        await refreshProviders({ dispose: true });
        removeProviderFromState(resolved);
        return `${t("providers.disconnected_prefix")} ${resolved}`;
      }

      const updated = await refreshProviders({ dispose: true });
      if (Array.isArray(updated?.connected) && updated.connected.includes(resolved)) {
        // Still connected after clearing credentials — an env var is supplying
        // it. Do NOT add to disabled_providers; tell the user to unset it.
        return `${t("providers.removed_credentials_prefix")} ${resolved}${t("providers.still_connected_suffix")}`;
      }
      removeProviderFromState(resolved);
      return `${t("providers.disconnected_prefix")} ${resolved}`;
    } catch (error) {
      const message = describeProviderError(error, t("providers.disconnect_failed"));
      setStateField("providerAuthError", message);
      throw error instanceof Error ? error : new Error(message);
    }
  }

  async function openProviderAuthModal(optionsArg?: {
    returnFocusTarget?: ProviderReturnFocusTarget;
    preferredProviderId?: string;
  }) {
    mutateState((current) => ({
      ...current,
      providerAuthReturnFocusTarget: optionsArg?.returnFocusTarget ?? "none",
      providerAuthPreferredProviderId: optionsArg?.preferredProviderId?.trim() || null,
      providerAuthBusy: true,
      providerAuthError: null,
    }));

    try {
      const methods = await loadProviderAuthMethods(getProviderAuthWorkerType());
      mutateState((current) => ({
        ...current,
        providerAuthMethods: methods,
        providerAuthModalOpen: true,
      }));
    } catch (error) {
      const message = describeProviderError(error, t("providers.load_failed"));
      mutateState((current) => ({
        ...current,
        providerAuthPreferredProviderId: null,
        providerAuthReturnFocusTarget: "none",
        providerAuthError: message,
      }));
      throw error;
    } finally {
      setStateField("providerAuthBusy", false);
    }
  }

  /**
   * 直接打开本地模型组详情，不依赖提供商认证方式加载。
   *
   * TIPS：详情数据已经由当前 provider 列表提供。若继续复用新增连接前的
   * 认证加载，认证接口异常会导致点击本地模型组后没有任何可见反馈。
   */
  function openCustomProviderModal() {
    mutateState((current) => ({
      ...current,
      providerAuthModalOpen: true,
      providerAuthBusy: false,
      providerAuthError: null,
      providerAuthPreferredProviderId: null,
      providerAuthReturnFocusTarget: "none",
    }));
  }

  function closeProviderAuthModal(optionsArg?: { restorePromptFocus?: boolean }) {
    const shouldFocusPrompt =
      optionsArg?.restorePromptFocus ?? state.providerAuthReturnFocusTarget === "composer";
    mutateState((current) => ({
      ...current,
      providerAuthModalOpen: false,
      providerAuthError: null,
      providerAuthPreferredProviderId: null,
      providerAuthReturnFocusTarget: "none",
    }));
    if (shouldFocusPrompt) {
      options.focusPromptSoon?.();
    }
  }

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  let signedOutCleanupContext: {
    workspaceKey: string;
    client: JuggleWorkServerClient;
    generation: number;
  } | null = null;
  let capturedSignOutGeneration: number | null = null;
  let unresolvedSignOutScope: { client: JuggleWorkServerClient; root: string; scope: DenSessionClearingDetail } | null = null;

  const logSignedOutCleanupFailure = (error: unknown) => {
    console.warn("[cloud-provider-cleanup] workspace_cloud_cleanup_incomplete", describeCloudCleanupFailure("workspace_cleanup", error));
  };

  const captureSignedOutCleanup = (event: Event) => {
    const scope = (event as CustomEvent<DenSessionClearingDetail>).detail;
    if (!scope || scope.generation !== currentDenSessionClearGeneration()) return;
    const host = options.juggleworkServer.getSnapshot();
    const client = host.juggleworkServerClient;
    const workspaceId = options.runtimeWorkspaceId()?.trim();
    if (!client || host.juggleworkServerStatus !== "connected" ||
      host.juggleworkServerCapabilities?.config?.read === false || host.juggleworkServerCapabilities?.config?.write === false) return;
    const root = options.selectedWorkspaceRoot().trim();
    if (!workspaceId) {
      if (root) unresolvedSignOutScope = { client, root, scope };
      return;
    }
    const workspaceKey = `${root}::${workspaceId}`;
    const context = { workspaceKey, client, generation: scope.generation };
    capturedSignOutGeneration = scope.generation;
    signedOutCleanupContext = context;
    const isCurrent = () => currentDenSessionClearGeneration() === scope.generation && !readDenSettings().authToken?.trim();
    const target = { client, workspaceId, root, engine: options.client(), baseUrl: scope.baseUrl, organizationId: scope.organizationId, isCurrent };
    const dedupeKey = JSON.stringify([client.baseUrl.replace(/\/+$/, ""), workspaceId, scope.generation]);
    // Queue immediately so older mutations finish first, but don't check the
    // token until the queued callback runs, after clearDenSession has returned.
    void signedOutCleanupInFlight.run(dedupeKey, async () => {
      const run = () => cloudProviderWorkspaceMutationQueue.run(workspaceKey, () => purgeSignedOutTarget(target));
      try {
        return await run();
      } catch (error) {
        logSignedOutCleanupFailure(error);
        if (!isCurrent()) return false;
        await new Promise<void>((resolve) => setTimeout(resolve, 750));
        try {
          return await run();
        } catch (retryError) {
          logSignedOutCleanupFailure(retryError);
          return false;
        }
      }
    }).then((cleaned) => {
      if (cleaned) applySignedOutCleanupToCurrentStore(target);
    }).catch((error) => {
      logSignedOutCleanupFailure(error);
    });
  };

  const scheduleSignedOutCleanup = () => {
    if (!started || disposed) return;
    if (readDenSettings().authToken?.trim()) {
      signedOutCleanupContext = null;
      unresolvedSignOutScope = null;
      return;
    }
    const generation = currentDenSessionClearGeneration();
    // A captured sign-out must not be redirected when route options change.
    if (capturedSignOutGeneration === generation) return;
    const host = options.juggleworkServer.getSnapshot();
    const client = host.juggleworkServerClient;
    const root = options.selectedWorkspaceRoot().trim();
    const workspaceId = options.runtimeWorkspaceId()?.trim() || "";
    if (
      host.juggleworkServerStatus !== "connected" || !client ||
      host.juggleworkServerCapabilities?.config?.read === false ||
      host.juggleworkServerCapabilities?.config?.write === false ||
      (!root && !workspaceId)
    ) {
      signedOutCleanupContext = null;
      return;
    }
    const workspaceKey = currentWorkspaceKey();
    if (signedOutCleanupContext?.workspaceKey === workspaceKey && signedOutCleanupContext.client === client && signedOutCleanupContext.generation === generation) return;
    const context = { workspaceKey, client, generation };
    signedOutCleanupContext = context;
    const settings = readDenSettings();
    const pending = unresolvedSignOutScope;
    const scope = pending?.root === root && pending.client === client && pending.scope.generation === generation ? pending.scope : null;
    const isCurrent = () => {
      const currentHost = options.juggleworkServer.getSnapshot();
      return !disposed && started && signedOutCleanupContext === context &&
        currentDenSessionClearGeneration() === generation &&
        !readDenSettings().authToken?.trim() &&
        currentWorkspaceKey() === context.workspaceKey &&
        currentHost.juggleworkServerStatus === "connected" &&
        currentHost.juggleworkServerClient === client &&
        currentHost.juggleworkServerCapabilities?.config?.read !== false &&
        currentHost.juggleworkServerCapabilities?.config?.write !== false;
    };
    void (async () => {
      const target = await resolveJuggleWorkConfigTarget("write");
      // Resolving this same workspace may fill in its previously unknown id.
      // Any other target transition belongs to a later options sync.
      const currentWorkspaceId = options.runtimeWorkspaceId()?.trim() || "";
      const sameWorkspaceId = currentWorkspaceId === workspaceId ||
        (!workspaceId && currentWorkspaceId === target.juggleworkWorkspaceId);
      if (
        disposed || signedOutCleanupContext !== context ||
        options.selectedWorkspaceRoot().trim() !== root ||
        !sameWorkspaceId ||
        !target.canUseJuggleWorkServer || target.juggleworkClient !== client ||
        !target.juggleworkWorkspaceId
      ) return;
      context.workspaceKey = currentWorkspaceKey();
      if (!isCurrent()) return;
      const cleanupWorkspaceId = target.juggleworkWorkspaceId;
      // Adopt the baseline for the UI even while another store owns the queue.
      const refreshCleanupBaseline = async () => {
        const config = await client.getConfig(cleanupWorkspaceId);
        if (!isCurrent()) return false;
        setStateField("importedCloudProviders", readWorkspaceCloudImports(config.jugglework ?? {}).providers);
        importedCloudProvidersWorkspaceKey = context.workspaceKey;
        return isCurrent();
      };
      if (!await refreshCleanupBaseline()) return;
      const engine = options.client();
      // The signed-out mutation re-reads the baseline under the queue and
      // only acts on this pinned host and workspace ID.
      const fixedTarget = {
        client, workspaceId: cleanupWorkspaceId, root, engine,
        baseUrl: scope?.baseUrl ?? settings.baseUrl, organizationId: scope?.organizationId ?? settings.activeOrgId ?? "", isCurrent,
      };
      const cleaned = await cloudProviderWorkspaceMutationQueue.run(context.workspaceKey, () => purgeSignedOutTarget(fixedTarget));
      if (cleaned) applySignedOutCleanupToCurrentStore(fixedTarget);
      return cleaned;
    })().catch((error) => {
      logSignedOutCleanupFailure(error);
      return false;
    }).then((cleaned) => {
      if (!cleaned && signedOutCleanupContext === context) signedOutCleanupContext = null;
    });
  };

  const syncFromOptions = () => {
    const workspaceKey = currentWorkspaceKey();
    const workspaceChanged = workspaceKey !== lastWorkspaceKey;
    lastWorkspaceKey = workspaceKey;
    refreshSnapshot();
    emitChange();

    const nextDenContextKey = getCloudOrgProvidersContextKey();
    if (nextDenContextKey !== cloudProviderDenContextKey) {
      cloudProviderDenContextKey = nextDenContextKey;
      cloudOrgProvidersLoadKey = "";
      cloudOrgProvidersContextKey = getCloudOrgProvidersContextKey();
      cloudOrgProvidersInFlightKey = "";
      cloudOrgProvidersInFlight = null;
      mutateState((current) => ({
        ...current,
        cloudOrgProviders: [],
        cloudOrgProvidersError: null,
        providerAuthMethods: Object.fromEntries(
          Object.entries(current.providerAuthMethods)
            .map(([providerId, methods]) => [
              providerId,
              methods.filter((method) => method.type !== "cloud"),
            ])
            .filter(([, methods]) => methods.length > 0),
        ),
      }));
      refreshSnapshot();
      emitChange();
    }
    if (workspaceChanged && readDenSettings().authToken?.trim()) {
      void refreshImportedCloudProviders();
    }
    if (workspaceChanged) {
      void refreshConfiguredLocalProviders();
    }
    scheduleSignedOutCleanup();
    if (!hasCloudProviderSyncPrerequisites()) {
      cloudProviderSyncContextKey = "";
      return;
    }

    const nextSyncContextKey = getCloudProviderSyncContextKey();
    if (nextSyncContextKey === cloudProviderSyncContextKey) {
      return;
    }

    cloudProviderSyncContextKey = nextSyncContextKey;
    void runCloudProviderSync("app_launch");
  };

  const start = () => {
    if (started) return;
    // StrictMode double-mount re-arms after dispose.
    disposed = false;
    started = true;
    signedOutCleanupContext = null;
    organizationCloudCleanup = registerOrganizationCloudCleanup(purgeWorkspaceCloudState);
    lastWorkspaceKey = currentWorkspaceKey();
    if (typeof window !== "undefined") {
      const handleDenSessionUpdate = (event: Event) => {
        cloudOrgProvidersLoadKey = "";
        cloudOrgProvidersInFlightKey = "";
        cloudOrgProvidersInFlight = null;
        const detail = (event as CustomEvent<DenSessionUpdatedDetail>).detail;

        if (detail?.status === "success" || detail?.status === "authority_changed") {
          mutateState((current) => ({
            ...current,
            cloudOrgProviders: [],
            cloudOrgProvidersError: null,
            providerAuthMethods: {},
          }));
          void runCloudProviderSync("sign_in");
        } else if (detail?.status === "signed_out") {
          // A pre-clear capture, when available, already owns this target.
          scheduleSignedOutCleanup();
        }
      };
      window.addEventListener(denSessionClearingEvent, captureSignedOutCleanup);
      window.addEventListener(
        denSessionUpdatedEvent,
        handleDenSessionUpdate as EventListener,
      );
      denSessionCleanup = () => {
        window.removeEventListener(denSessionClearingEvent, captureSignedOutCleanup);
        window.removeEventListener(
          denSessionUpdatedEvent,
          handleDenSessionUpdate as EventListener,
        );
      };
    }
    if (readDenSettings().authToken?.trim()) {
      void refreshImportedCloudProviders();
    } else {
      scheduleSignedOutCleanup();
    }
    void refreshConfiguredLocalProviders();
    refreshSnapshot();
    emitChange();
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    started = false;
    denSessionCleanup?.();
    denSessionCleanup = null;
    organizationCloudCleanup?.();
    organizationCloudCleanup = null;
    listeners.clear();
  };

  refreshSnapshot();

  return {
    subscribe,
    getSnapshot: () => snapshot,
    start,
    dispose,
    syncFromOptions,
    refreshCloudOrgProviders,
    refreshImportedCloudProviders,
    runCloudProviderSync,
    runCloudProviderSyncForReadiness,
    startProviderAuth,
    refreshProviders,
    completeProviderAuthOAuth,
    submitProviderApiKey,
    connectCustomProvider,
    readCustomProviderInput,
    connectCloudProvider,
    repairGatewayCredential,
    removeCloudProvider,
    disconnectProvider,
    deleteProvider,
    ensureProjectProviderDisabledState,
    openProviderAuthModal,
    openCustomProviderModal,
    closeProviderAuthModal,
  };
}

export function useProviderAuthStoreSnapshot(store: ProviderAuthStore) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
