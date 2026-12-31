import { getMcpServerName, isBuiltInJuggleWorkExtension, type McpDirectoryInfo } from "../../../app/constants";
import type { CloudImportedPlugin, CloudImportedPluginFile } from "../../../app/cloud/import-state";
import type { PendingCloudPluginChange } from "../../../app/cloud/desktop-cloud-sync";
import { evaluateEnablement, type EnablementContext } from "../../../app/enablement";
import type { EnablementResult } from "../../../app/extensions";
import type { DenExternalMcpConnection, DenOrgMarketplaceResolved, DenOrgPlugin } from "../../../app/lib/den";
import type { McpServerEntry, SkillCard } from "../../../app/types";
import { isWindowsComputerUse } from "./windows-computer-use-state";
import {
  connectionNeedsReconnect,
  isOrgMcpConnectionReady,
} from "../connections/native-provider-connections";
import { t } from "@/i18n";

export { isOrgMcpConnectionReady } from "../connections/native-provider-connections";

export type ExtensionItemSource = "builtin" | "marketplace" | "org-connection" | "mcp-directory" | "skill";
export type ExtensionInstallState = "available" | "installed" | "update_available";
export type ExtensionSetupState = "ready" | "needs_setup" | "partial";

export type ExtensionResourceItem = {
  id: string;
  type: string;
  title: string;
  path?: string;
};

export type ExtensionItem = {
  id: string;
  source: ExtensionItemSource;
  name: string;
  description: string | null;
  installState: ExtensionInstallState;
  setupState: ExtensionSetupState;
  active: boolean;
  /** All non-toggle runtime/configuration requirements are satisfied. */
  setupReady?: boolean;
  enablement: { active: boolean; results: EnablementResult[] } | null;
  resources: ExtensionResourceItem[];
  builtInEntry?: McpDirectoryInfo;
  marketplaceId?: string | null;
  marketplaceName?: string;
  plugin?: DenOrgPlugin;
  importedPlugin?: CloudImportedPlugin;
  /** Installed cloud plugin that was removed from the organization marketplace. */
  removedUpstream?: boolean;
  orgMcpConnection?: DenExternalMcpConnection;
  mcpEntry?: McpDirectoryInfo;
  skill?: SkillCard;
};

export type ExtensionItemBuildInput = {
  quickConnect: McpDirectoryInfo[];
  mcpServers: McpServerEntry[];
  installedSkills: SkillCard[];
  importedCloudPlugins: Record<string, CloudImportedPlugin>;
  pendingCloudPluginChanges?: Record<string, PendingCloudPluginChange>;
  cloudMarketplaces: DenOrgMarketplaceResolved[];
  /** Canonical organization plugin list. When present, Marketplace is metadata rather than the visibility source. */
  cloudPlugins?: DenOrgPlugin[];
  orgMcpConnections?: DenExternalMcpConnection[];
  enablementContext: EnablementContext;
  isBuiltInConnected: (entry: McpDirectoryInfo) => boolean;
  /** Plugin-level catalog toggle; MCP-backed setup plugins use their MCP lifecycle instead. */
  isBuiltInEnabled?: (entry: McpDirectoryInfo) => boolean;
};

const MCP_IMPORT_PATH_PREFIX = "opencode.jsonc#mcp.";
const JUGGLEWORK_PROVIDED_SKILL_NAMES = new Set([
  "workspace-guide",
  "skill-creator",
]);

export function isJuggleWorkProvidedSkill(skill: Pick<SkillCard, "name" | "path">) {
  const normalizedName = skill.name.trim().toLowerCase();
  const normalizedPath = skill.path.replace(/\\/g, "/").toLowerCase();
  return normalizedPath.includes("/.opencode/skills/") &&
    JUGGLEWORK_PROVIDED_SKILL_NAMES.has(normalizedName);
}

export function isToggleControlledExtension(entry: McpDirectoryInfo) {
  return entry.extensionManifest?.enablement?.some((condition) => condition.type === "toggle-enabled") === true;
}

/**
 * Returns whether an MCP directory row is only the implementation resource of
 * a built-in plugin. These rows belong in the plugin catalog; showing them as
 * standalone connectors duplicates one capability under two categories.
 */
export function isBuiltInExtensionMcpEntry(entry: McpDirectoryInfo) {
  return isBuiltInJuggleWorkExtension(entry) &&
    entry.extensionManifest?.resources.some((resource) => resource.type === "mcp") === true;
}

/** MCP server names whose lifecycle is owned by a built-in plugin. */
export function builtInExtensionMcpServerNames(entries: McpDirectoryInfo[]) {
  const names = new Set<string>();
  for (const entry of entries) {
    if (!isBuiltInExtensionMcpEntry(entry)) continue;
    const resources = entry.extensionManifest?.resources.filter((resource) => resource.type === "mcp") ?? [];
    for (const resource of resources) {
      names.add((resource.mcpServerName ?? getMcpServerName(entry)).trim().toLowerCase());
    }
  }
  return names;
}

function setupStateFromEnablement(enablement: { active: boolean; results: EnablementResult[] } | null): ExtensionSetupState {
  if (!enablement || enablement.results.length === 0) return "needs_setup";
  if (enablement.active) return "ready";
  return enablement.results.some((result) => result.met) ? "partial" : "needs_setup";
}

function cloudPluginStatus(imported: CloudImportedPlugin | null, plugin: DenOrgPlugin): ExtensionInstallState {
  if (!imported) return "available";
  const importedObjectCount = new Set(imported.files.map((file) => file.configObjectId)).size;
  if (imported.updatedAt !== plugin.updatedAt || importedObjectCount !== plugin.memberCount) return "update_available";
  return "installed";
}

export function orgMcpConnectionDescription(connection: Pick<DenExternalMcpConnection, "credentialMode" | "connectedForMe" | "needsReconnect" | "missingFeatures">) {
  if (connection.credentialMode === "shared") return t("extension_items.org_shared_desc");
  if (connection.connectedForMe && connectionNeedsReconnect(connection)) return t("extension_items.reconnect_desc");
  if (connection.connectedForMe) return t("extension_items.connected_desc");
  return t("extension_items.available_desc");
}

export function orgMcpConnectionActionLabel(connection: Pick<DenExternalMcpConnection, "credentialMode" | "connected" | "connectedForMe" | "needsReconnect" | "missingFeatures">) {
  if (connection.credentialMode === "shared") return t("extension_items.managed_label");
  if (connection.connectedForMe && connectionNeedsReconnect(connection)) return t("extension_items.reconnect_label");
  if (connection.connectedForMe) return t("extension_items.connected_label");
  return t("extension_items.connect_label");
}

export function isOrgMcpConnectionItem(item: ExtensionItem): item is ExtensionItem & { orgMcpConnection: DenExternalMcpConnection } {
  return item.source === "org-connection" && Boolean(item.orgMcpConnection);
}

function normalizeProviderKey(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "").trim();
}

function normalizeProviderUrl(value: string | undefined) {
  if (!value) return "";
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname}`.replace(/\/+$/, "").toLowerCase();
  } catch {
    return value.trim().replace(/\/+$/, "").toLowerCase();
  }
}

function orgConnectionMatchesQuickEntry(connection: DenExternalMcpConnection, entry: McpDirectoryInfo) {
  const entryUrl = normalizeProviderUrl(entry.url);
  const connectionUrl = normalizeProviderUrl(connection.url);
  if (entryUrl && connectionUrl && entryUrl === connectionUrl) return true;

  const entryKeys = [entry.serverName ?? "", entry.name].map(normalizeProviderKey).filter(Boolean);
  const connectionKey = normalizeProviderKey(connection.name);
  return entryKeys.some((key) => key && key === connectionKey);
}

function orgConnectionCanRender(connection: DenExternalMcpConnection) {
  return connection.credentialMode === "per_member" || connection.connected;
}

function resourceFromImportedFile(file: CloudImportedPluginFile): ExtensionResourceItem {
  return {
    id: file.configObjectId,
    type: file.objectType,
    title: file.title,
    path: file.path,
  };
}

function childKeysForPlugin(plugin: CloudImportedPlugin) {
  const mcpServerNames = new Set<string>();
  const externalMcpConnectionIds = new Set<string>();
  const skillPaths = new Set<string>();
  const skillNames = new Set<string>();
  for (const file of plugin.files) {
    if (file.path.startsWith(MCP_IMPORT_PATH_PREFIX)) {
      mcpServerNames.add(file.path.slice(MCP_IMPORT_PATH_PREFIX.length));
    }
    if (file.externalMcpConnectionId) {
      externalMcpConnectionIds.add(file.externalMcpConnectionId);
    }
    if (file.objectType === "skill") {
      skillPaths.add(file.path);
      const name = file.path.match(/^\.opencode\/skills\/(?:[^/]+\/)?([^/]+)\/SKILL\.md$/)?.[1];
      if (name) skillNames.add(name);
      skillNames.add(file.title);
    }
  }
  return { externalMcpConnectionIds, mcpServerNames, skillPaths, skillNames };
}

export function buildExtensionItems(input: ExtensionItemBuildInput) {
  const builtInItems = input.quickConnect.filter(isBuiltInJuggleWorkExtension).map((entry): ExtensionItem => {
    const enablement = entry.extensionManifest?.enablement
      ? evaluateEnablement(entry.extensionManifest.enablement, input.enablementContext)
      : null;
    const mcpLifecycleManaged = isBuiltInExtensionMcpEntry(entry) && !isToggleControlledExtension(entry);
    const catalogEnabled = mcpLifecycleManaged ? true : input.isBuiltInEnabled?.(entry) ?? true;
    const nonToggleResults = enablement?.results.filter((result) => result.condition.type !== "toggle-enabled") ?? [];
    const hasNonToggleConditions = entry.extensionManifest?.enablement?.some((condition) => condition.type !== "toggle-enabled") === true;
    const hasToggleCondition = isToggleControlledExtension(entry);
    const setupReady = hasNonToggleConditions
      ? nonToggleResults.length > 0 && nonToggleResults.every((result) => result.met)
      : hasToggleCondition
        ? true
        : input.isBuiltInConnected(entry);
    const active = catalogEnabled && setupReady;
    return {
      id: `builtin:${entry.id ?? entry.serverName ?? entry.name}`,
      source: "builtin",
      name: entry.name,
      description: entry.description,
      installState: active ? "installed" : "available",
      setupState: enablement ? setupStateFromEnablement(enablement) : active ? "ready" : "needs_setup",
      active,
      setupReady,
      enablement,
      resources: entry.extensionManifest?.resources.map((resource) => ({
        id: resource.id,
        type: resource.type,
        title: resource.label ?? resource.id,
        path: resource.path,
      })) ?? [],
      builtInEntry: entry,
    };
  });

  const canonicalCloudPlugins = input.cloudPlugins ?? [...new Map(
    input.cloudMarketplaces.flatMap((marketplace) => marketplace.plugins).map((plugin) => [plugin.id, plugin] as const),
  ).values()];
  const cloudPluginItems = canonicalCloudPlugins.map((plugin): ExtensionItem => {
    const imported = input.importedCloudPlugins[plugin.id] ?? null;
    const manifest = plugin.extension?.manifest ?? undefined;
    const enablement = manifest?.enablement ? evaluateEnablement(manifest.enablement, input.enablementContext) : null;
    const pendingChange = input.pendingCloudPluginChanges?.[plugin.id];
    const installState = imported && pendingChange === "modified" ? "update_available" : cloudPluginStatus(imported, plugin);
    const externalConnectionIds = new Set(imported?.files.flatMap((file) => file.externalMcpConnectionId ? [file.externalMcpConnectionId] : []) ?? []);
    const connectionStates = [...externalConnectionIds].flatMap((id) => {
      const connection = input.orgMcpConnections?.find((entry) => entry.id === id);
      return connection ? [isOrgMcpConnectionReady(connection)] : [false];
    });
    const connectionSetupState = connectionStates.length === 0
      ? null
      : connectionStates.every(Boolean)
        ? "ready"
        : "needs_setup";
    return {
      id: `plugin:${plugin.id}`,
      source: "marketplace",
      name: plugin.extension?.name ?? plugin.name,
      description: plugin.extension?.description ?? plugin.description,
      installState,
      setupState: enablement ? setupStateFromEnablement(enablement) : installState === "available" ? "needs_setup" : connectionSetupState ?? "ready",
      active: enablement?.active ?? (installState !== "available" && connectionSetupState !== "needs_setup"),
      enablement,
      resources: imported?.files.map(resourceFromImportedFile) ?? Object.entries(plugin.componentCounts).flatMap(([type, count]) => count > 0 ? [{
        id: `${plugin.id}:${type}`,
        type,
        title: `${count} ${type}${count === 1 ? "" : "s"}`,
      }] : []),
      marketplaceId: plugin.marketplaces?.[0]?.id ?? null,
      marketplaceName: plugin.marketplaces?.[0]?.name,
      plugin,
      importedPlugin: imported,
    };
  });

  const importedPluginItems = Object.values(input.importedCloudPlugins).flatMap((plugin): ExtensionItem[] => {
    if (cloudPluginItems.some((item) => item.importedPlugin?.pluginId === plugin.pluginId)) return [];
    return [{
      id: `marketplace:installed:${plugin.pluginId}`,
      source: "marketplace",
      name: plugin.name,
      description: plugin.description,
      installState: "installed",
      setupState: "ready",
      active: true,
      enablement: null,
      resources: plugin.files.map(resourceFromImportedFile),
      marketplaceId: plugin.marketplaceId,
      importedPlugin: plugin,
      removedUpstream: input.pendingCloudPluginChanges?.[plugin.pluginId] === "removed",
    }];
  });

  const orgMcpConnectionItems = (input.orgMcpConnections ?? []).flatMap((connection): ExtensionItem[] => {
    if (!orgConnectionCanRender(connection)) return [];
    const ready = isOrgMcpConnectionReady(connection);
    return [{
      id: `org-mcp:${connection.id}`,
      source: "org-connection",
      name: connection.name,
      description: orgMcpConnectionDescription(connection),
      installState: ready ? "installed" : "available",
      setupState: ready ? "ready" : "needs_setup",
      active: ready,
      enablement: null,
      resources: [{ id: connection.id, type: "mcp", title: connection.name }],
      orgMcpConnection: connection,
    }];
  });

  const renderableOrgConnections = orgMcpConnectionItems.flatMap((item) => item.orgMcpConnection ? [item.orgMcpConnection] : []);
  const hasRenderableOrgEquivalent = (entry: McpDirectoryInfo) => {
    if (entry.type !== "remote") return false;
    if (input.mcpServers.some((server) => server.name === getMcpServerName(entry))) return false;
    return renderableOrgConnections.some((connection) => orgConnectionMatchesQuickEntry(connection, entry));
  };

  const groupedMcpServerNames = new Set<string>();
  const groupedExternalMcpConnectionIds = new Set<string>();
  const groupedSkillPaths = new Set<string>();
  const groupedSkillNames = new Set<string>();
  for (const plugin of Object.values(input.importedCloudPlugins)) {
    const keys = childKeysForPlugin(plugin);
    keys.externalMcpConnectionIds.forEach((value) => groupedExternalMcpConnectionIds.add(value));
    keys.mcpServerNames.forEach((value) => groupedMcpServerNames.add(value));
    keys.skillPaths.forEach((value) => groupedSkillPaths.add(value));
    keys.skillNames.forEach((value) => groupedSkillNames.add(value));
  }

  const standaloneMcpEntries = input.quickConnect.filter((entry) => {
    if (isBuiltInJuggleWorkExtension(entry)) return false;
    const serverName = getMcpServerName(entry);
    if (groupedMcpServerNames.has(serverName)) return false;
    return input.mcpServers.some((server) => server.name === serverName);
  });

  const standaloneSkillItems = input.installedSkills.filter((skill) => {
    if ([...groupedSkillPaths].some((path) => skill.path.endsWith(path))) return false;
    if (groupedSkillNames.has(skill.name)) return false;
    return true;
  }).map((skill): ExtensionItem => ({
    id: `skill:${skill.name}`,
    source: "skill",
    name: skill.name,
    description: skill.description ?? null,
    installState: "installed",
    setupState: "ready",
    active: true,
    enablement: null,
    resources: [{ id: skill.name, type: "skill", title: skill.name, path: skill.path }],
    skill,
  }));

  const visibleOrgMcpConnectionItems = orgMcpConnectionItems.filter((item) =>
    !item.orgMcpConnection || !groupedExternalMcpConnectionIds.has(item.orgMcpConnection.id));

  return {
    // Org-managed MCP connections are beta, so keep them last in unified lists.
    items: [...builtInItems, ...cloudPluginItems, ...importedPluginItems, ...standaloneMcpEntries.map((entry): ExtensionItem => ({
      id: `mcp:${getMcpServerName(entry)}`,
      source: "mcp-directory",
      name: entry.name,
      description: entry.description,
      installState: "installed",
      setupState: "ready",
      active: true,
      enablement: null,
      resources: [{ id: getMcpServerName(entry), type: "mcp", title: entry.name }],
      mcpEntry: entry,
    })), ...standaloneSkillItems, ...visibleOrgMcpConnectionItems],
    builtInItems,
    cloudPluginItems: [...cloudPluginItems, ...importedPluginItems],
    orgMcpConnectionItems: visibleOrgMcpConnectionItems,
    installedMcpEntries: [
      ...builtInItems.flatMap((item) => item.active && item.builtInEntry && !isWindowsComputerUse(item.builtInEntry) ? [item.builtInEntry] : []),
      ...standaloneMcpEntries,
    ],
    // The MCP quick-connect surface ("Available apps · One-click connect")
    // needs unconfigured directory entries too — otherwise Notion, Linear,
    // JuggleWork Cloud Control, and opt-in built-ins such as Computer Use are
    // undiscoverable. Built-ins must remain visible before their MCP and macOS
    // permissions are configured; their detail panel is the setup surface.
    quickConnectEntries: [
      ...builtInItems.flatMap((item) => item.builtInEntry && !isWindowsComputerUse(item.builtInEntry) ? [item.builtInEntry] : []),
      ...standaloneMcpEntries,
      ...input.quickConnect.filter((entry) => {
        if (isBuiltInJuggleWorkExtension(entry)) return false;
        const serverName = getMcpServerName(entry);
        if (groupedMcpServerNames.has(serverName)) return false;
        if (hasRenderableOrgEquivalent(entry)) return false;
        return !input.mcpServers.some((server) => server.name === serverName);
      }),
    ],
    installedSkills: standaloneSkillItems.flatMap((item) => item.skill ? [item.skill] : []),
    installedCloudPlugins: Object.values(input.importedCloudPlugins),
  };
}
