import {
  cloudGatewayCredentialEnvName,
  cloudGatewayMirrorEnvName,
  cloudProviderConfigFingerprint,
  isSharedCloudGatewayMirror,
  legacyCloudGatewayMirrorEnvName,
  type CloudGatewayMirrorReference,
} from "@jugglework/types/provider-credentials";
import { parseThreeDGenerationCapabilities } from "@jugglework/types/media-generation";
export { isChatSelectableProviderModel } from "@jugglework/types/media-generation";

export type CloudProviderModel = {
  id: string;
  name: string;
  config?: Record<string, unknown>;
  createdAt?: string | null;
};

export type CloudProvider = {
  id: string;
  providerId: string;
  name: string;
  source?: string | null;
  providerConfig?: Record<string, unknown>;
  hasApiKey?: boolean;
  enabled?: boolean;
  managed?: boolean;
  managedKind?: string | null;
  managedIdentity?: string | null;
  models: CloudProviderModel[];
  createdAt?: string | null;
  updatedAt?: string | null;
};

export const isManagedJWorkRouter = (provider: Pick<CloudProvider, "source" | "managedKind" | "managedIdentity">) =>
  provider.managedIdentity === "jwork_router" ||
  (provider.managedIdentity === undefined && (provider.managedKind?.trim().toLowerCase() === "juggle_router" || provider.source?.trim().toLowerCase() === "juggle_router"));

export type CloudProviderConnection = CloudProvider & {
  apiKey?: string | null;
  apiKeys?: Record<string, string> | null;
};

export type CloudImportedProvider = {
  cloudProviderId: string;
  providerId: string;
  sourceProviderId: string;
  name: string;
  source: string | null;
  updatedAt: string | null;
  modelIds: string[];
  importedAt: number | null;
  metadataVersion: number | null;
  organizationId?: string | null;
  authorityId?: string | null;
  providerConfigFingerprint?: string | null;
  gatewayMirror?: CloudGatewayMirrorReference | null;
};

export type DeploymentCatalogModel = Record<string, unknown>;
export type DeploymentModelCatalog = Record<string, Record<string, DeploymentCatalogModel>>;

export type CloudProviderConfig = {
  id?: string;
  name?: string;
  env?: string[];
  npm?: string;
  api?: string;
  options?: Record<string, unknown>;
  whitelist?: string[];
  blacklist?: string[];
  models?: Record<string, Record<string, unknown>>;
};

const getStringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];

const sameStringList = (left: string[], right: string[]) =>
  left.length === right.length && left.every((value, index) => value === right[index]);

export const gatewayMirrorEnvName = cloudGatewayMirrorEnvName;
export const legacyGatewayMirrorEnvName = legacyCloudGatewayMirrorEnvName;

export const getCloudProviderEnv = (config: Record<string, unknown>) => getStringList(config.env);

export const resolveCloudProviderCredentials = (
  provider: Pick<CloudProviderConnection, "apiKey" | "apiKeys" | "providerConfig">,
) => {
  const apiKeys = provider.apiKeys ?? {};
  const envNames = getCloudProviderEnv(provider.providerConfig ?? {});
  const orderedNames = [
    ...envNames.filter((name) => name in apiKeys),
    ...Object.keys(apiKeys).filter((name) => !envNames.includes(name)),
  ];
  const envEntries = orderedNames.flatMap((name) => {
    const value = apiKeys[name]?.trim();
    return value ? [{ key: name, value }] : [];
  });
  return {
    envEntries,
    primaryApiKey: provider.apiKey?.trim() || envEntries[0]?.value || "",
  };
};

export const getCloudManagedProviderId = (provider: Pick<CloudProvider, "id">) => provider.id.trim();

export const getProviderModelIds = (provider: Pick<CloudProvider, "models">) =>
  provider.models.flatMap((model) => {
    const id = model.id.trim();
    return id ? [id] : [];
  }).sort();

export const CLOUD_PROVIDER_METADATA_VERSION = 12;

export const buildCloudImportedProvider = (
  provider: CloudProvider,
  importedAt = Date.now(),
  organizationId: string | null = null,
  gatewayMirror: CloudGatewayMirrorReference | null = null,
  catalog?: DeploymentModelCatalog | null,
): CloudImportedProvider => ({
  cloudProviderId: provider.id,
  providerId: getCloudManagedProviderId(provider),
  sourceProviderId: provider.providerId,
  name: provider.name,
  source: provider.source ?? null,
  updatedAt: provider.updatedAt ?? null,
  modelIds: getProviderModelIds(provider),
  importedAt,
  metadataVersion: CLOUD_PROVIDER_METADATA_VERSION,
  organizationId: organizationId?.trim() || null,
  providerConfigFingerprint: cloudProviderConfigFingerprint(buildCloudProviderConfig(provider as CloudProviderConnection, catalog)),
  gatewayMirror,
});

export const filterImportableCloudOrgProviders = <T extends CloudProvider>(providers: readonly T[]): T[] =>
  providers.filter((provider) =>
    provider.enabled !== false &&
    provider.source !== "jugglework" &&
    provider.providerId.trim().toLowerCase() !== "jugglework"
  );

export const getCurrentCloudManagedProviderIds = (input: {
  imported: Record<string, CloudImportedProvider>;
  liveProviders: Array<Pick<CloudProvider, "id">>;
}) => {
  const liveIds = new Set(input.liveProviders.map((provider) => provider.id.trim()));
  return Object.values(input.imported)
    .filter((provider) => liveIds.has(provider.cloudProviderId.trim()))
    .map((provider) => provider.providerId);
};

export const isCloudManagedProviderKey = (providerId: string) =>
  /^lpr_/i.test(providerId) || providerId.trim().toLowerCase() === "jugglework";

/** A missing catalog means discovery has not succeeded for this authority yet. */
export function isCloudGroupRetired(id: string, enabledIds?: ReadonlySet<string>): boolean {
  return enabledIds !== undefined && /^lpr_/i.test(id) && !enabledIds.has(id);
}

export const isCloudProviderOutOfSync = (
  provider: CloudProvider,
  importedProvider: CloudImportedProvider,
  organizationId?: string | null,
  catalog?: DeploymentModelCatalog | null,
) => {
  const effectiveConfig = buildCloudProviderConfig(provider as CloudProviderConnection, catalog);
  const requiresOwnedMirror = getCloudProviderEnv(effectiveConfig).some((key) => /^JUGGLEWORK_GATEWAY_KEY_V2_[A-F0-9]+$/.test(key));
  const expectedOrganizationId = organizationId?.trim() || null;
  const mirror = importedProvider.gatewayMirror;
  // A workspace-scoped mirror from an older build counts as stale, so the next
  // sync re-imports once and rewrites it as the shared organization record.
  const invalidMirror = requiresOwnedMirror && (
    !mirror || !isSharedCloudGatewayMirror(mirror) || mirror.cloudProviderId !== provider.id ||
    (organizationId !== undefined && mirror.organizationId !== expectedOrganizationId) ||
    mirror.key !== cloudGatewayMirrorEnvName({ organizationId: mirror.organizationId, cloudProviderId: mirror.cloudProviderId })
  );
  return (importedProvider.metadataVersion ?? 0) < CLOUD_PROVIDER_METADATA_VERSION ||
    (organizationId !== undefined && (importedProvider.organizationId ?? null) !== expectedOrganizationId) ||
    importedProvider.providerId !== getCloudManagedProviderId(provider) ||
    importedProvider.sourceProviderId !== provider.providerId ||
    (importedProvider.source ?? null) !== (provider.source ?? null) ||
    (importedProvider.updatedAt ?? null) !== (provider.updatedAt ?? null) ||
    invalidMirror ||
    (catalog !== undefined && importedProvider.providerConfigFingerprint !== cloudProviderConfigFingerprint(effectiveConfig)) ||
    !sameStringList(importedProvider.modelIds, getProviderModelIds(provider));
};

export function missingCloudProviderReloadKey(input: {
  workspaceId: string;
  imported: Record<string, CloudImportedProvider>;
  engineProviderIds: readonly string[];
}): string | null {
  const expected = new Set(
    Object.values(input.imported).map((entry) => entry.providerId.trim()).filter(Boolean),
  );
  if (expected.size === 0) return null;
  const known = new Set(input.engineProviderIds.map((id) => id.trim()).filter(Boolean));
  const missing = [...expected].filter((id) => !known.has(id)).sort();
  return missing.length > 0 ? `${input.workspaceId}::${missing.join(",")}` : null;
}

/** The slice of an engine `/provider` entry the applied-check needs. */
export type CloudProviderEngineEntry = {
  id: string;
  models?: Record<string, unknown> | null;
};

/**
 * Whether the engine has loaded what the import baseline says was written.
 * - `applied`: the provider is listed and serves every imported model.
 * - `provider_missing`: the engine does not list the provider at all.
 * - `models_missing`: the provider is listed but lacks imported models, which
 *   is what a deferred or dropped reload after an in-place model edit leaves.
 *
 * Only models in `imported.modelIds` are required. Extra engine-side models
 * never count as a difference, so an engine that adds models cannot keep a
 * workspace permanently "unapplied".
 */
export function cloudProviderEngineState(
  imported: Pick<CloudImportedProvider, "providerId" | "modelIds">,
  engineProvider: CloudProviderEngineEntry | null | undefined,
): { state: "applied" | "provider_missing" | "models_missing"; missingModelIds: string[] } {
  if (!engineProvider) return { state: "provider_missing", missingModelIds: [] };
  const known = new Set(Object.keys(engineProvider.models ?? {}).map((id) => id.trim()));
  const missingModelIds = [...new Set(imported.modelIds.map((id) => id.trim()).filter(Boolean))]
    .filter((id) => !known.has(id))
    .sort();
  return missingModelIds.length > 0
    ? { state: "models_missing", missingModelIds }
    : { state: "applied", missingModelIds };
}

/**
 * Model-level counterpart of `missingCloudProviderReloadKey`:
 * `<workspaceId>::<signature>` when the engine misses an imported provider or
 * any of its imported models, otherwise null. The signature lists each
 * unapplied provider (`lpr_a`) or provider with its missing models
 * (`lpr_b[m1|m2]`), sorted, so the same difference always yields the same key
 * and callers can request one reload per difference.
 */
export function unappliedCloudProviderReloadKey(input: {
  workspaceId: string;
  imported: Record<string, CloudImportedProvider>;
  engineProviders: readonly CloudProviderEngineEntry[];
  enabledCloudGroupIds?: ReadonlySet<string>;
  /**
   * Provider ids the engine reports as authenticated. When given, a gateway
   * provider the engine lists without credentials counts as unapplied
   * (`lpr_a{auth}`): its re-imported credential is on disk but the engine has
   * not reloaded to read it. Omit when the connected list is unknown.
   */
  engineConnectedProviderIds?: ReadonlySet<string> | null;
}): string | null {
  const engineById = new Map(input.engineProviders.map((entry) => [entry.id.trim(), entry]));
  const parts = new Map<string, string>();
  for (const entry of Object.values(input.imported)) {
    const providerId = entry.providerId.trim();
    if (!providerId || parts.has(providerId)) continue;
    const result = cloudProviderEngineState({ providerId, modelIds: entry.modelIds }, engineById.get(providerId));
    if (result.state === "provider_missing") parts.set(providerId, providerId);
    else if (result.state === "models_missing") {
      parts.set(providerId, `${providerId}[${result.missingModelIds.join("|")}]`);
    } else if (entry.gatewayMirror && input.engineConnectedProviderIds && !input.engineConnectedProviderIds.has(providerId)) {
      parts.set(providerId, `${providerId}{auth}`);
    }
  }
  for (const id of engineById.keys()) {
    if (isCloudGroupRetired(id, input.enabledCloudGroupIds)) parts.set(id, `${id}{removed}`);
  }
  if (parts.size === 0) return null;
  const signature = [...parts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, part]) => part);
  return `${input.workspaceId}::${signature.join(",")}`;
}

const CLOUD_PROVIDER_MODEL_FIELDS = [
  "family", "release_date", "attachment", "reasoning", "temperature", "tool_call",
  "interleaved", "structured_output", "open_weights", "cost", "limit", "modalities",
  "imageGeneration", "mediaGeneration", "threeDGeneration", "status", "options", "headers", "provider", "variants",
] as const;

export const buildCloudProviderConfig = (
  provider: CloudProviderConnection,
  catalog?: DeploymentModelCatalog | null,
): CloudProviderConfig => {
  const sourceProviderId = provider.providerId.trim().toLowerCase();
  const catalogModels = catalog?.[provider.providerId] ??
    Object.entries(catalog ?? {}).find(
      ([providerId]) => providerId.trim().toLowerCase() === sourceProviderId,
    )?.[1] ?? null;
  const models = Object.fromEntries(provider.models.map((model) => {
    const next: Record<string, unknown> = { id: model.id, name: model.name };
    const raw = model.config ?? {};
    const catalogModel = catalogModels?.[model.id];
    for (const key of CLOUD_PROVIDER_MODEL_FIELDS) {
      const value = raw[key] !== undefined ? raw[key] : catalogModel?.[key];
      if (value !== undefined) next[key] = value;
    }
    // OpenCode drops adapter metadata and defaults missing output to text.
    const threeD = parseThreeDGenerationCapabilities(next.threeDGeneration);
    if (threeD) {
      next.threeDGeneration = threeD;
      next.modalities = {
        input: [...(threeD.textTo3D ? ["text"] : []), ...(threeD.imageTo3D ? ["image"] : [])],
        output: [],
      };
    }
    // Only managed provider identity from the connection response installs this
    // requirement. Never backfill affirmative billing support from the catalog
    // or providerConfig.models (which may contain customer-authored metadata).
    if (provider.managed === true) {
      const billing = raw.managedMediaBilling;
      const server = typeof billing === "object" && billing !== null && !Array.isArray(billing)
        ? billing as Record<string, unknown> : null;
      const supported = server?.version === 1 && server.supported === true;
      next.managedMediaBilling = {
        required: true, version: 1, supported,
        ...(!supported ? { reason: typeof server?.reason === "string" && server.reason.trim()
          ? server.reason : "managed_media_billing_unavailable" } : {}),
      };
    }
    return [model.id, next];
  }));
  const providerConfig = provider.providerConfig ?? {};
  const next: CloudProviderConfig = {
    id: provider.providerId,
    name: provider.name,
    env: getCloudProviderEnv(providerConfig).map((key) =>
      /^JUGGLEWORK_GATEWAY_KEY_[A-Za-z0-9_]+$/.test(key) ? cloudGatewayCredentialEnvName(provider.id) : key),
    models,
  };
  if (typeof providerConfig.npm === "string" && providerConfig.npm.trim()) next.npm = providerConfig.npm;
  if (typeof providerConfig.api === "string" && providerConfig.api.trim()) next.api = providerConfig.api;
  if (providerConfig.options && typeof providerConfig.options === "object") {
    next.options = providerConfig.options as Record<string, unknown>;
  }
  if (Array.isArray(providerConfig.whitelist)) next.whitelist = getStringList(providerConfig.whitelist);
  if (Array.isArray(providerConfig.blacklist)) next.blacklist = getStringList(providerConfig.blacklist);
  return next;
};

export const buildRuntimeProviderPatch = (
  provider: CloudProviderConnection,
  localProviderId: string,
  previousProviderId?: string | null,
  catalog?: DeploymentModelCatalog | null,
): Record<string, unknown> => {
  const patch: Record<string, unknown> = {};
  if (previousProviderId && previousProviderId !== localProviderId) patch[previousProviderId] = null;
  patch[localProviderId] = buildCloudProviderConfig(provider, catalog);
  return patch;
};
