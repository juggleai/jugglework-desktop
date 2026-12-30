import { useSyncExternalStore } from "react";

import { applyEdits, modify, parse, printParseErrorCode } from "jsonc-parser";

import { t } from "../../../i18n";
import {
  getMcpServerName,
  MCP_QUICK_CONNECT,
  type McpDirectoryInfo,
} from "../../../app/constants";
import { extensionResource } from "../../../app/extensions";
import {
  mintCloudControlMcpToken,
  readDenSettings,
} from "../../../app/lib/den";
import { createClient, unwrap } from "../../../app/lib/opencode";
import { finishPerf, perfNow, recordPerfLog } from "../../../app/lib/perf-log";
import {
  readOpencodeConfig,
  writeOpencodeConfig,
  type OpencodeConfigFile,
} from "../../../app/lib/desktop";
import { toSessionTransportDirectory } from "../../../app/lib/session-scope";
import {
  parseMcpServersFromContent,
  removeMcpFromConfig,
  validateMcpServerName,
} from "../../../app/mcp";
import {
  buildJuggleWorkWorkspaceBaseUrl,
  normalizeJuggleWorkServerUrl,
} from "../../../app/lib/jugglework-server";
import type {
  Client,
  McpServerEntry,
  McpStatusMap,
  ReloadReason,
  ReloadTrigger,
} from "../../../app/types";
import { isDesktopRuntime, normalizeDirectoryPath, safeStringify } from "../../../app/utils";

import type { JuggleWorkServerStore } from "./jugglework-server-store";
import { sanitizeKeyValueMap } from "./mcp-kv-entries";
import {
  bundledUiControlMcpMigrationPatch,
  canAttemptBundledUiControlMcpRepair,
  mergeBundledUiControlMcpEnvironment,
  needsBundledUiControlMcpRepair,
  UI_CONTROL_MCP_SERVER_NAME,
} from "./ui-control-mcp-repair";
import { attemptSilentMcpReauth } from "./mcp-silent-reauth";
import {
  CLOUD_MCP_SERVER_NAME,
  readCloudMcpUserState,
} from "./cloud-mcp-user-state";
import {
  clearCloudMcpDisabledIntent,
  cloudMcpDisplaySummary,
  recordCloudMcpDisabledIntent,
  runJuggleWorkCloudMcpReconciler,
  type CloudMcpOperationContext,
} from "./cloud-mcp-reconciler";

type SetStateAction<T> = T | ((current: T) => T);

// Re-mint when less than a day of token validity remains. Must be well
// below the minted token TTL (7 days, DEN_FIRST_PARTY_MCP_TOKEN_TTL_MS in
// den-api): when the two were equal, the marker was stale the instant it
// was written and every sync tick re-wrote the MCP config.
const CLOUD_MCP_REFRESH_MARGIN_MS = 24 * 60 * 60 * 1000;

export type ConnectionsStoreSnapshot = {
  mcpServers: McpServerEntry[];
  mcpStatus: string | null;
  mcpLastUpdatedAt: number | null;
  mcpStatuses: McpStatusMap;
  mcpConnectingName: string | null;
  selectedMcp: string | null;
  mcpAuthModalOpen: boolean;
  mcpAuthEntry: McpDirectoryInfo | null;
  mcpAuthNeedsReload: boolean;
};

type MutableState = ConnectionsStoreSnapshot;

export type ConnectionsStore = ReturnType<typeof createConnectionsStore>;

export function createConnectionsStore(options: {
  client: () => Client | null;
  setClient: (value: Client | null) => void;
  projectDir: () => string;
  selectedWorkspaceId: () => string;
  selectedWorkspaceRoot: () => string;
  workspaceType: () => "local" | "remote";
  juggleworkServer: JuggleWorkServerStore;
  runtimeWorkspaceId: () => string | null;
  ensureRuntimeWorkspaceId?: () => Promise<string | null | undefined>;
  setProjectDir?: (value: string) => void;
  developerMode: () => boolean;
  markReloadRequired?: (reason: ReloadReason, trigger?: ReloadTrigger) => void;
}) {
  const listeners = new Set<() => void>();

  let started = false;
  let disposed = false;
  let lastWorkspaceContextKey = "";
  let lastProjectDir = "";
  const attemptedUiControlRepairKeys = new Set<string>();
  let snapshot: ConnectionsStoreSnapshot;

  let state: MutableState = {
    mcpServers: [],
    mcpStatus: null,
    mcpLastUpdatedAt: null,
    mcpStatuses: {},
    mcpConnectingName: null,
    selectedMcp: null,
    mcpAuthModalOpen: false,
    mcpAuthEntry: null,
    mcpAuthNeedsReload: false,
  };

  const emitChange = () => {
    for (const listener of listeners) listener();
  };

  const refreshSnapshot = () => {
    snapshot = {
      mcpServers: state.mcpServers,
      mcpStatus: state.mcpStatus,
      mcpLastUpdatedAt: state.mcpLastUpdatedAt,
      mcpStatuses: state.mcpStatuses,
      mcpConnectingName: state.mcpConnectingName,
      selectedMcp: state.selectedMcp,
      mcpAuthModalOpen: state.mcpAuthModalOpen,
      mcpAuthEntry: state.mcpAuthEntry,
      mcpAuthNeedsReload: state.mcpAuthNeedsReload,
    };
  };

  const mutateState = (updater: (current: MutableState) => MutableState) => {
    state = updater(state);
    refreshSnapshot();
    emitChange();
  };

  const setStateField = <K extends keyof MutableState>(key: K, value: MutableState[K]) => {
    if (Object.is(state[key], value)) return;
    mutateState((current) => ({ ...current, [key]: value }));
  };

  const applyStateAction = <T,>(current: T, next: SetStateAction<T>) =>
    typeof next === "function" ? (next as (value: T) => T)(current) : next;

  const getWorkspaceContextKey = () => {
    const workspaceId = options.selectedWorkspaceId().trim();
    const root = normalizeDirectoryPath(options.selectedWorkspaceRoot().trim());
    const runtimeWorkspaceId = (options.runtimeWorkspaceId() ?? "").trim();
    const workspaceType = options.workspaceType();
    return `${workspaceType}:${workspaceId}:${root}:${runtimeWorkspaceId}`;
  };

  const getJuggleWorkSnapshot = () => options.juggleworkServer.getSnapshot();

  const resolveJuggleWorkWorkspaceId = async () => {
    const current = options.runtimeWorkspaceId()?.trim();
    if (current) return current;
    const juggleworkSnapshot = getJuggleWorkSnapshot();
    if (juggleworkSnapshot.juggleworkServerStatus !== "connected" || !juggleworkSnapshot.juggleworkServerClient) {
      return null;
    }
    const ensured = (await options.ensureRuntimeWorkspaceId?.())?.trim();
    if (ensured) return ensured;
    return options.workspaceType() === "local" ? options.selectedWorkspaceId().trim() || null : null;
  };

  const resolveConfigJuggleWorkTarget = async (mode: "read" | "write") => {
    const juggleworkSnapshot = getJuggleWorkSnapshot();
    const juggleworkClient = juggleworkSnapshot.juggleworkServerClient;
    const juggleworkWorkspaceId = await resolveJuggleWorkWorkspaceId();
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

  const resolveMcpJuggleWorkTarget = async (mode: "read" | "write") => {
    const juggleworkSnapshot = getJuggleWorkSnapshot();
    const juggleworkClient = juggleworkSnapshot.juggleworkServerClient;
    const juggleworkWorkspaceId = await resolveJuggleWorkWorkspaceId();
    const hasJuggleWorkTarget =
      juggleworkSnapshot.juggleworkServerStatus === "connected" &&
      Boolean(juggleworkClient && juggleworkWorkspaceId);
    const canUseJuggleWorkServer =
      hasJuggleWorkTarget &&
      juggleworkSnapshot.juggleworkServerCapabilities?.mcp?.[mode] !== false;
    return {
      juggleworkClient,
      juggleworkWorkspaceId,
      hasJuggleWorkTarget,
      canUseJuggleWorkServer,
    };
  };

  const filterConfiguredStatuses = (status: McpStatusMap, entries: McpServerEntry[]) => {
    const configured = new Set(entries.map((entry) => entry.name));
    return Object.fromEntries(
      Object.entries(status).filter(([name]) => configured.has(name)),
    ) as McpStatusMap;
  };

  const readMcpConfigFile = async (scope: "project" | "global"): Promise<OpencodeConfigFile | null> => {
    const projectDir = options.projectDir().trim();
    const { juggleworkClient, juggleworkWorkspaceId, hasJuggleWorkTarget, canUseJuggleWorkServer } =
      await resolveConfigJuggleWorkTarget("read");

    if (canUseJuggleWorkServer && juggleworkClient && juggleworkWorkspaceId) {
      return juggleworkClient.readOpencodeConfigFile(juggleworkWorkspaceId, scope);
    }

    if (hasJuggleWorkTarget) {
      return null;
    }

    if (options.workspaceType() !== "local" || !isDesktopRuntime()) {
      return null;
    }

    return readOpencodeConfig(scope, projectDir) as Promise<OpencodeConfigFile>;
  };

  const ensureActiveClient = async () => {
    let activeClient = options.client();
    if (activeClient) {
      return activeClient;
    }

    const juggleworkSnapshot = getJuggleWorkSnapshot();
    const juggleworkBaseUrl = juggleworkSnapshot.juggleworkServerBaseUrl.trim();
    const token = juggleworkSnapshot.juggleworkServerAuth.token?.trim();
    if (!juggleworkBaseUrl || !token) {
      return null;
    }

    const mountedBaseUrl =
      buildJuggleWorkWorkspaceBaseUrl(juggleworkBaseUrl, await resolveJuggleWorkWorkspaceId()) ?? juggleworkBaseUrl;
    activeClient = createClient(`${mountedBaseUrl.replace(/\/+$/, "")}/opencode`, undefined, {
      token,
      mode: "jugglework",
    });
    options.setClient(activeClient);
    return activeClient;
  };

  const resolveWritableJuggleWorkTarget = async () => {
    return resolveMcpJuggleWorkTarget("write");
  };

  const resolveCloudMcpOperationContext = async (fallbackUrl?: string | null): Promise<CloudMcpOperationContext | null> => {
    const settings = readDenSettings();
    const workspaceId = await resolveJuggleWorkWorkspaceId();
    const serverBaseUrl = getJuggleWorkSnapshot().juggleworkServerClient?.baseUrl.trim() ?? "";
    const orgId = settings.activeOrgId?.trim() ?? "";
    if (!workspaceId || !serverBaseUrl || !orgId) return null;
    return {
      denBaseUrl: settings.baseUrl,
      serverBaseUrl,
      workspaceId,
      orgId,
      denAuthToken: settings.authToken ?? null,
      orgSlug: settings.activeOrgSlug,
      orgName: settings.activeOrgName,
      fallbackUrl,
    };
  };

  const resolveProjectDir = async (activeClient: Client | null, currentProjectDir: string) => {
    let resolvedProjectDir = currentProjectDir;
    if (!resolvedProjectDir && activeClient) {
      try {
        const pathInfo = unwrap(await activeClient.path.get());
        const discoveredRaw = toSessionTransportDirectory(pathInfo.directory ?? "");
        const discovered = discoveredRaw.replace(/^\/private\/tmp(?=\/|$)/, "/tmp");
        if (discovered) {
          resolvedProjectDir = discovered;
          options.setProjectDir?.(discovered);
        }
      } catch {
        // ignore
      }
    }

    return resolvedProjectDir;
  };

  const listMcpFromJuggleWorkServer = async (projectDir: string) => {
    const juggleworkSnapshot = getJuggleWorkSnapshot();
    const { juggleworkClient, juggleworkWorkspaceId, hasJuggleWorkTarget, canUseJuggleWorkServer } =
      await resolveMcpJuggleWorkTarget("read");
    const canTryJuggleWorkServer = canUseJuggleWorkServer;

    recordPerfLog(options.developerMode(), "mcp.refresh", "server-path-check", {
      workspaceType: options.workspaceType(),
      projectDir: projectDir || null,
      juggleworkStatus: juggleworkSnapshot.juggleworkServerStatus,
      hasJuggleWorkClient: Boolean(juggleworkClient),
      juggleworkWorkspaceId: juggleworkWorkspaceId ?? null,
      canReadMcp: juggleworkSnapshot.juggleworkServerCapabilities?.mcp?.read ?? null,
      canTryJuggleWorkServer,
    });

    if (hasJuggleWorkTarget && !canTryJuggleWorkServer) {
      throw new Error("JuggleWork server cannot read MCP config for this workspace.");
    }

    if (!canTryJuggleWorkServer || !juggleworkClient || !juggleworkWorkspaceId) return null;

    const response = await juggleworkClient.listMcp(juggleworkWorkspaceId);
    const next = response.items.map((entry) => ({
      name: entry.name,
      config: entry.config as McpServerEntry["config"],
      source: entry.source,
    }));
    const engineSync = response.engineSync ?? null;

    let nextStatuses: McpStatusMap = {};
    const activeClient = options.client();
    if (activeClient && projectDir) {
      try {
        const status = unwrap(await activeClient.mcp.status({ directory: projectDir }));
        nextStatuses = filterConfiguredStatuses(status as McpStatusMap, next);
      } catch {
        nextStatuses = {};
      }
    }

    recordPerfLog(options.developerMode(), "mcp.refresh", "server-path-result", {
      count: next.length,
      names: next.map((entry) => entry.name),
      sources: next.map((entry) => entry.source ?? "unknown"),
      engineSyncStatus: engineSync?.status ?? null,
    });

    return { next, nextStatuses, engineSync };
  };

  const resolveDesktopCommand = async (commandName: "getComputerUseMcpCommand" | "getJuggleWorkUiMcpCommand", fallbackOnError = true) => {
    try {
      const command = await window.__JUGGLEWORK_ELECTRON__?.invokeDesktop?.(commandName);
      if (Array.isArray(command) && command.every((part) => typeof part === "string") && command.length > 0) {
        return command;
      }
    } catch (error) {
      if (!fallbackOnError) {
        throw error instanceof Error
          ? error
          : new Error("Computer Use helper app is unavailable. Restart JuggleWork or reinstall the app.");
      }
      // Fall through to the published package command in the manifest/catalog.
    }
    return null;
  };

  const resolveLocalMcpCommand = async (entry: McpDirectoryInfo) => {
    const mcpResource = extensionResource(entry.extensionManifest, "mcp");
    if (mcpResource?.localCommandRef === "jugglework.computerUseMcp" || (isComputerUse(entry) && window.__JUGGLEWORK_ELECTRON__?.meta?.platform === 'windows')) {
      const command = await resolveDesktopCommand("getComputerUseMcpCommand", false);
      return typeof window !== 'undefined' && window.__JUGGLEWORK_ELECTRON__?.meta?.platform === 'darwin' ? command ?? entry.command : command;
    }
    if (mcpResource?.localCommandRef === "jugglework.uiMcp" || entry.serverName === "jugglework-ui") {
      const command = await resolveDesktopCommand("getJuggleWorkUiMcpCommand", false);
      return command ?? entry.command;
    }
    return entry.command;
  };

  /**
   * 解析本地 MCP 的环境变量：内置条目的运行时发现结果与用户在表单里填写的键值对合并。
   * @param entry 目录项或用户自定义条目
   *
   * TIPS: 用户输入优先级更高——内置发现只是兜底，用户显式填写的值不应被它覆盖。
   * 空键与空值在此处过滤，避免把空字符串条目写进 opencode.json。
   */
  const resolveLocalMcpEnvironment = async (entry: McpDirectoryInfo) => {
    const builtIn: Record<string, string> = {};
    if (entry.serverName === "jugglework-ui") {
      const environment = await window.__JUGGLEWORK_ELECTRON__?.invokeDesktop?.("getJuggleWorkUiMcpEnvironment");
      if (environment && typeof environment === "object" && !Array.isArray(environment)) {
        for (const [key, value] of Object.entries(environment)) {
          if (typeof key === "string" && typeof value === "string") builtIn[key] = value;
        }
      }
      if (builtIn.ELECTRON_RUN_AS_NODE !== "1" || !builtIn.JUGGLEWORK_UI_CONTROL_DISCOVERY?.trim()) {
        throw new Error("JuggleWork UI control MCP runtime environment is unavailable. Restart or reinstall JuggleWork.");
      }
    }

    const merged = entry.serverName === "jugglework-ui"
      ? mergeBundledUiControlMcpEnvironment(sanitizeKeyValueMap(entry.environment), builtIn)
      : sanitizeKeyValueMap(entry.environment);
    return Object.keys(merged).length > 0 ? merged : undefined;
  };

  /**
   * Quiet self-heal for remote OAuth MCPs stuck in "Sign in needed": the
   * engine only refreshes tokens reactively (once per transport), so an
   * expired access token strands the entry until the user clicks Sign in.
   * `mcp.connect` retries the stored refresh-token grant on a fresh
   * transport — silently, never opening a browser or modal. Mirrors
   * syncCloudControlMcp, but for user-added connectors.
   */
  async function healUnhealthyMcpEntries(servers: McpServerEntry[], statuses: McpStatusMap) {
    if (disposed || snapshot.mcpAuthModalOpen || snapshot.mcpConnectingName) return;
    const activeClient = options.client();
    const projectDir = options.projectDir().trim();
    if (!activeClient || !projectDir) return;
    const attempted = await attemptSilentMcpReauth({
      client: activeClient,
      directory: projectDir,
      servers,
      statuses,
    }).catch(() => false);
    if (!attempted || disposed) return;
    try {
      const status = unwrap(await activeClient.mcp.status({ directory: projectDir }));
      setStateField(
        "mcpStatuses",
        filterConfiguredStatuses(status as McpStatusMap, snapshot.mcpServers),
      );
    } catch {
      // Post-heal status refresh is best-effort; the next refresh picks it up.
    }
  }

  async function repairBundledUiControlMcp(servers: McpServerEntry[]) {
    if (disposed || snapshot.mcpConnectingName) return;
    const initialContextKey = getWorkspaceContextKey();
    const initialRuntimeWorkspaceId = options.runtimeWorkspaceId()?.trim() ?? "";
    const initialServer = getJuggleWorkSnapshot();
    const activeBaseUrl = normalizeJuggleWorkServerUrl(initialServer.juggleworkServerBaseUrl) ?? "";
    const embeddedBaseUrl = normalizeJuggleWorkServerUrl(initialServer.juggleworkServerHostInfo?.baseUrl ?? "") ?? "";
    const embeddedClientToken = initialServer.juggleworkServerHostInfo?.clientToken?.trim() ?? "";
    const activeClientToken = initialServer.juggleworkServerAuth.token?.trim() ?? "";
    if (!canAttemptBundledUiControlMcpRepair({
      desktopRuntime: isDesktopRuntime(),
      workspaceType: options.workspaceType(),
      embeddedServer: initialServer.juggleworkServerHostInfo?.running === true
        && Boolean(activeBaseUrl)
        && activeBaseUrl === embeddedBaseUrl
        && Boolean(embeddedClientToken)
        && activeClientToken === embeddedClientToken,
    })) return;
    if (!initialRuntimeWorkspaceId || !initialServer.juggleworkServerClient) return;
    const server = servers.find((candidate) => candidate.name === UI_CONTROL_MCP_SERVER_NAME);
    if (!server || server.source !== "config.remote" || server.config.type !== "local" || server.config.enabled === false) return;
    const entry = MCP_QUICK_CONNECT.find((candidate) => candidate.serverName === UI_CONTROL_MCP_SERVER_NAME);
    if (!entry) return;

    let repairKey = "";
    let repaired = false;
    try {
      const command = await resolveLocalMcpCommand(entry);
      if (!command?.length) return;
      const environment = (await resolveLocalMcpEnvironment(entry)) ?? {};
      const scopeIsCurrent = () => {
        const currentServer = getJuggleWorkSnapshot();
        return !disposed
          && getWorkspaceContextKey() === initialContextKey
          && options.runtimeWorkspaceId()?.trim() === initialRuntimeWorkspaceId
          && currentServer.juggleworkServerClient === initialServer.juggleworkServerClient
          && (normalizeJuggleWorkServerUrl(currentServer.juggleworkServerBaseUrl) ?? "") === activeBaseUrl
          && currentServer.juggleworkServerAuth.token?.trim() === activeClientToken;
      };
      if (!scopeIsCurrent()) return;
      if (!needsBundledUiControlMcpRepair(server, command, environment)) return;
      repairKey = `${getWorkspaceContextKey()}:${JSON.stringify(server.config.command)}:${JSON.stringify(command)}:${JSON.stringify(environment)}`;
      if (attemptedUiControlRepairKeys.has(repairKey)) return;
      attemptedUiControlRepairKeys.add(repairKey);
      const target = await resolveWritableJuggleWorkTarget();
      if (!target.canUseJuggleWorkServer || !target.juggleworkClient || !target.juggleworkWorkspaceId) {
        attemptedUiControlRepairKeys.delete(repairKey);
        return;
      }
      if (!scopeIsCurrent()
        || target.juggleworkClient !== initialServer.juggleworkServerClient
        || target.juggleworkWorkspaceId !== initialRuntimeWorkspaceId) return;
      const authoritative = await target.juggleworkClient.listMcp(target.juggleworkWorkspaceId);
      if (!scopeIsCurrent()) return;
      const current = authoritative.items.find((candidate) => candidate.name === UI_CONTROL_MCP_SERVER_NAME);
      const currentServer = current
        && current.source === "config.remote"
        ? { name: current.name, config: current.config as McpServerEntry["config"] }
        : undefined;
      const migrationPatch = currentServer
        ? bundledUiControlMcpMigrationPatch(currentServer, command, environment)
        : null;
      if (!currentServer || !migrationPatch || currentServer.config.enabled === false) return;
      await target.juggleworkClient.addMcp(target.juggleworkWorkspaceId, {
        name: UI_CONTROL_MCP_SERVER_NAME,
        config: migrationPatch,
        preserveEnabled: true,
        mergeExisting: true,
        expectedCommand: currentServer.config.command,
        expectedEnabled: true,
        expectedType: "local",
      });
      repaired = true;
      options.markReloadRequired?.("mcp", { type: "mcp", name: UI_CONTROL_MCP_SERVER_NAME, action: "updated" });
    } catch (error) {
      recordPerfLog(options.developerMode(), "mcp.ui-control-repair", "error", {
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (repairKey && !repaired) attemptedUiControlRepairKeys.delete(repairKey);
    }
  }

  async function refreshMcpServers() {
    if (disposed) return;

    const projectDir = options.projectDir().trim();
    const isRemoteWorkspace = options.workspaceType() === "remote";

    try {
      setStateField("mcpStatus", null);
      const serverResult = await listMcpFromJuggleWorkServer(projectDir);
      if (serverResult) {
        // Surface engine registration failures instead of leaving users
        // staring at an MCP that silently shows as disconnected.
        const failedNames = serverResult.engineSync?.status === "failed"
          ? serverResult.engineSync.failures.map((failure) => failure.name).join(", ")
          : "";
        mutateState((current) => ({
          ...current,
          mcpServers: serverResult.next,
          mcpLastUpdatedAt: Date.now(),
          mcpStatuses: serverResult.nextStatuses,
          mcpStatus: failedNames
            ? `Some MCPs could not be registered with the engine: ${failedNames}. They may appear disconnected — try reloading the engine.`
            : serverResult.next.length ? null : t("mcp.no_servers_configured"),
        }));
        void healUnhealthyMcpEntries(serverResult.next, serverResult.nextStatuses);
        void repairBundledUiControlMcp(serverResult.next);
        return;
      }
    } catch (error) {
      recordPerfLog(options.developerMode(), "mcp.refresh", "server-path-error", {
        message: error instanceof Error ? error.message : String(error),
      });
      const serverTarget = await resolveMcpJuggleWorkTarget("read").catch(() => null);
      if (isRemoteWorkspace || serverTarget?.hasJuggleWorkTarget) {
        mutateState((current) => ({
          ...current,
          mcpServers: [],
          mcpStatuses: {},
          mcpStatus: error instanceof Error ? error.message : "Failed to load MCP servers",
        }));
        return;
      }
    }

    if (isRemoteWorkspace) {
      mutateState((current) => ({
        ...current,
        mcpStatus: "JuggleWork server unavailable. MCP config is read-only.",
        mcpServers: [],
        mcpStatuses: {},
      }));
      return;
    }

    if (!isDesktopRuntime()) {
      mutateState((current) => ({
        ...current,
        mcpStatus: "MCP configuration is only available for local workspaces.",
        mcpServers: [],
        mcpStatuses: {},
      }));
      return;
    }

    if (!projectDir) {
      mutateState((current) => ({
        ...current,
        mcpStatus: "Pick a workspace folder to load MCP servers.",
        mcpServers: [],
        mcpStatuses: {},
      }));
      return;
    }

    try {
      setStateField("mcpStatus", null);
      recordPerfLog(options.developerMode(), "mcp.refresh", "desktop-project-fallback", {
        projectDir,
      });
      const [globalConfig, projectConfig] = await Promise.all([
        readOpencodeConfig("global", projectDir) as Promise<OpencodeConfigFile>,
        readOpencodeConfig("project", projectDir) as Promise<OpencodeConfigFile>,
      ]);
      const globalServers = globalConfig.exists && globalConfig.content
        ? parseMcpServersFromContent(globalConfig.content).map((entry) => ({
          ...entry,
          source: "config.global" as const,
        }))
        : [];
      const projectServers = projectConfig.exists && projectConfig.content
        ? parseMcpServersFromContent(projectConfig.content)
        : [];
      const projectNames = new Set(projectServers.map((entry) => entry.name));
      const fileServers = [
        ...globalServers.filter((entry) => !projectNames.has(entry.name)),
        ...projectServers,
      ];
      // Runtime-DB MCPs (source "config.remote") only exist on the JuggleWork
      // server. Keep the last-known entries instead of silently dropping them
      // while the server is briefly unreachable (startup race) — otherwise
      // enabled MCPs like jugglework-ui render as "off".
      const fileNames = new Set(fileServers.map((entry) => entry.name));
      const runtimeServers = state.mcpServers.filter(
        (entry) => entry.source === "config.remote" && !fileNames.has(entry.name),
      );
      const next = [...fileServers, ...runtimeServers];

      recordPerfLog(options.developerMode(), "mcp.refresh", "desktop-project-fallback-result", {
        globalConfigPath: globalConfig.path,
        projectConfigPath: projectConfig.path,
        count: next.length,
        names: next.map((entry) => entry.name),
        sources: next.map((entry) => entry.source ?? "unknown"),
      });

      if (!globalConfig.exists && !projectConfig.exists && runtimeServers.length === 0) {
        mutateState((current) => ({
          ...current,
          mcpServers: [],
          mcpStatuses: {},
          mcpStatus: "No opencode.json found yet. Create one by connecting an MCP.",
        }));
        return;
      }

      let nextStatuses = state.mcpStatuses;
      const activeClient = options.client();
      if (activeClient) {
        try {
          const status = unwrap(await activeClient.mcp.status({ directory: projectDir }));
          nextStatuses = filterConfiguredStatuses(status as McpStatusMap, next);
        } catch {
          nextStatuses = {};
        }
      }

      mutateState((current) => ({
        ...current,
        mcpServers: next,
        mcpLastUpdatedAt: Date.now(),
        mcpStatuses: nextStatuses,
        mcpStatus: next.length ? null : t("mcp.no_servers_configured"),
      }));
      void healUnhealthyMcpEntries(next, nextStatuses);
      void repairBundledUiControlMcp(next);
    } catch (error) {
      mutateState((current) => ({
        ...current,
        mcpServers: [],
        mcpStatuses: {},
        mcpStatus: error instanceof Error ? error.message : "Failed to load MCP servers",
      }));
    }
  }

  function isComputerUse(entry: McpDirectoryInfo) {
    return entry.id === "computer-use" || getMcpServerName(entry) === "computer-use" ||
      extensionResource(entry.extensionManifest, "mcp")?.localCommandRef === "jugglework.computerUseMcp";
  }

  async function connectMcp(entry: McpDirectoryInfo): Promise<boolean> {
    const startedAt = perfNow();
    const juggleworkSnapshot = getJuggleWorkSnapshot();
    const isRemoteWorkspace =
      options.workspaceType() === "remote" ||
      (!isDesktopRuntime() && juggleworkSnapshot.juggleworkServerStatus === "connected");
    const projectDir = options.projectDir().trim();
    const entryType = entry.type ?? "remote";
    if (isComputerUse(entry)) {
      const platform = typeof window !== "undefined" && window.__JUGGLEWORK_ELECTRON__?.meta?.platform;
      if (platform !== 'darwin' && (isRemoteWorkspace || entryType !== "local" || platform !== "windows")) {
        setStateField("mcpStatus", t("computer_use.local_only"));
        return false;
      }
    }

    recordPerfLog(options.developerMode(), "mcp.connect", "start", {
      name: entry.name,
      type: entryType,
      workspaceType: isRemoteWorkspace ? "remote" : "local",
      projectDir: projectDir || null,
    });

    const { juggleworkClient, juggleworkWorkspaceId, hasJuggleWorkTarget, canUseJuggleWorkServer } =
      await resolveWritableJuggleWorkTarget();

    if (isRemoteWorkspace && !canUseJuggleWorkServer) {
      setStateField("mcpStatus", "JuggleWork server unavailable. MCP config is read-only.");
      finishPerf(options.developerMode(), "mcp.connect", "blocked", startedAt, {
        reason: "jugglework-server-unavailable",
      });
      return false;
    }

    if (hasJuggleWorkTarget && !canUseJuggleWorkServer) {
      setStateField("mcpStatus", "JuggleWork server MCP config is read-only.");
      finishPerf(options.developerMode(), "mcp.connect", "blocked", startedAt, {
        reason: "jugglework-server-read-only",
      });
      return false;
    }

    if (!canUseJuggleWorkServer && !isDesktopRuntime()) {
      setStateField("mcpStatus", t("mcp.desktop_required"));
      finishPerf(options.developerMode(), "mcp.connect", "blocked", startedAt, {
        reason: "desktop-required",
      });
      return false;
    }

    if (!isRemoteWorkspace && !projectDir && !canUseJuggleWorkServer) {
      setStateField("mcpStatus", t("mcp.pick_workspace_first"));
      finishPerf(options.developerMode(), "mcp.connect", "blocked", startedAt, {
        reason: "missing-workspace",
      });
      return false;
    }

    const activeClient = canUseJuggleWorkServer ? options.client() ?? await ensureActiveClient().catch(() => null) : await ensureActiveClient();
    if (!activeClient && !canUseJuggleWorkServer) {
      setStateField("mcpStatus", t("mcp.connect_server_first"));
      finishPerf(options.developerMode(), "mcp.connect", "blocked", startedAt, {
        reason: "no-active-client",
      });
      return false;
    }

    const resolvedProjectDir = activeClient ? await resolveProjectDir(activeClient, projectDir) : projectDir;
    if (!resolvedProjectDir && !canUseJuggleWorkServer) {
      setStateField("mcpStatus", t("mcp.pick_workspace_first"));
      finishPerf(options.developerMode(), "mcp.connect", "blocked", startedAt, {
        reason: "missing-workspace-after-discovery",
      });
      return false;
    }

    const slug = entry.id ?? getMcpServerName(entry);
    const action = snapshot.mcpServers.some((server) => server.name === slug) ? "updated" : "added";

    try {
      mutateState((current) => ({ ...current, mcpStatus: null, mcpConnectingName: entry.name }));

      if (entry.serverName === CLOUD_MCP_SERVER_NAME) {
        if (!canUseJuggleWorkServer || !juggleworkClient || !juggleworkWorkspaceId) {
          throw new Error("JuggleWork server is required to repair agent access to connected services.");
        }
        const context = await resolveCloudMcpOperationContext(entry.url);
        if (!context) {
          throw new Error("Sign in to JuggleWork Cloud and choose an organization first.");
        }
        clearCloudMcpDisabledIntent(context);
        const capturedSettings = readDenSettings();
        const result = await runJuggleWorkCloudMcpReconciler({
          mode: "repair",
          client: juggleworkClient,
          context: { ...context, trigger: "desktop-explicit-connect" },
          mintToken: mintCloudControlMcpToken,
          force: true,
          isScopeCurrent: () => {
            const current = readDenSettings();
            return current.baseUrl === capturedSettings.baseUrl
              && current.authToken === capturedSettings.authToken
              && current.activeOrgId === capturedSettings.activeOrgId;
          },
          refreshMarginMs: CLOUD_MCP_REFRESH_MARGIN_MS,
        });
        await refreshMcpServers();
        if (result.health?.usable) {
          setStateField("mcpStatus", t("mcp.connected"));
          finishPerf(options.developerMode(), "mcp.connect", "done", startedAt, {
            name: entry.name,
            type: entryType,
            slug,
          });
          return true;
        }
        const summary = cloudMcpDisplaySummary({
          signedIn: Boolean(context.denAuthToken?.trim()),
          orgSelected: Boolean(context.orgId.trim()),
          connecting: false,
          health: result.health,
        });
        setStateField("mcpStatus", `${summary.stageLabel}. ${summary.recommendedAction}`);
        finishPerf(options.developerMode(), "mcp.connect", "error", startedAt, {
          name: entry.name,
          type: entryType,
          error: summary.stageLabel,
        });
        return false;
      }

      // Resolve dynamic URLs for built-in MCPs
      let resolvedUrl = entry.url;
      let resolvedHeaders: Record<string, string> | undefined;
      if (!resolvedUrl && entry.serverName === "jugglework-ui") {
        try {
          const bridgeInfo = await window.__JUGGLEWORK_ELECTRON__?.invokeDesktop?.("getUiControlBridgeInfo");
          if (bridgeInfo?.baseUrl) {
            resolvedUrl = `${bridgeInfo.baseUrl}/mcp`;
            if (bridgeInfo.token) {
              resolvedHeaders = { Authorization: `Bearer ${bridgeInfo.token}` };
            }
          }
        } catch {
          // Bridge not available
        }
      }

      const mcpEntryConfig: Record<string, unknown> = {
        type: entryType,
        enabled: true,
      };

      if (entryType === "remote") {
        if (!resolvedUrl) {
          throw new Error("Missing MCP URL. Is the JuggleWork desktop app running?");
        }
        mcpEntryConfig["url"] = resolvedUrl;
        // TIPS: 内置桥接头与用户填写的请求头合并，用户输入优先级更高。
        const mergedHeaders = { ...(resolvedHeaders ?? {}), ...sanitizeKeyValueMap(entry.headers) };
        if (Object.keys(mergedHeaders).length > 0) {
          mcpEntryConfig["headers"] = mergedHeaders;
          // Header-authed entries must not trigger OAuth auto-detection;
          // otherwise opencode reports "needs_auth" despite valid headers.
          mcpEntryConfig["oauth"] = false;
        } else if (entry.oauthConfig) {
          mcpEntryConfig["oauth"] = entry.oauthConfig;
        } else if (entry.oauth) {
          mcpEntryConfig["oauth"] = {};
        }
      }

      if (entryType === "local") {
        const localCommand = await resolveLocalMcpCommand(entry);
        if (!localCommand?.length) {
          throw new Error("Missing MCP command.");
        }
        mcpEntryConfig["command"] = localCommand;
        const environment = await resolveLocalMcpEnvironment(entry);
        if (environment) {
          mcpEntryConfig["environment"] = environment;
        }
        const cwd = entry.cwd?.trim();
        if (cwd) {
          mcpEntryConfig["cwd"] = cwd;
        }
        // TIPS: 引擎默认 5000ms，npx/uvx 首次拉包常常撑爆它，表现为「配好了却连不上，重试几次又好」。
        if (typeof entry.timeout === "number" && Number.isFinite(entry.timeout) && entry.timeout > 0) {
          mcpEntryConfig["timeout"] = Math.round(entry.timeout);
        }
      }

      if (canUseJuggleWorkServer && juggleworkClient && juggleworkWorkspaceId) {
        await juggleworkClient.addMcp(juggleworkWorkspaceId, {
          name: slug,
          config: mcpEntryConfig,
        });
      } else {
        if (!activeClient || !resolvedProjectDir) {
          throw new Error(t("mcp.connect_server_first"));
        }
        const configFile = await readOpencodeConfig("project", resolvedProjectDir) as OpencodeConfigFile;

        const raw = configFile.exists && configFile.content?.trim()
          ? configFile.content
          : '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';

        const parseErrors: Array<{ error: number; offset: number; length: number }> = [];
        parse(raw, parseErrors, { allowTrailingComma: true });
        if (parseErrors.length > 0) {
          const details = parseErrors
            .map((entry) => printParseErrorCode(entry.error))
            .join(", ");
          throw new Error(`Failed to parse opencode config: ${details}`);
        }

        let updated = raw;
        const formattingOptions = { insertSpaces: true, tabSize: 2, eol: "\n" };
        updated = applyEdits(
          updated,
          modify(updated, ["$schema"], "https://opencode.ai/config.json", { formattingOptions }),
        );
        updated = applyEdits(
          updated,
          modify(updated, ["mcp", slug], mcpEntryConfig, { formattingOptions }),
        );

        const writeResult = await writeOpencodeConfig(
          "project",
          resolvedProjectDir,
          updated.endsWith("\n") ? updated : `${updated}\n`,
        ) as { ok: boolean; stderr?: string; stdout?: string };
        if (!writeResult.ok) {
          throw new Error(writeResult.stderr || writeResult.stdout || "Failed to write opencode.json");
        }
      }

      if (canUseJuggleWorkServer && juggleworkClient && juggleworkWorkspaceId) {
        // The JuggleWork server is the source of truth for workspace-scoped MCP
        // config in the React port. Avoid also calling the OpenCode SDK's MCP
        // hot-add endpoint here: when the SDK client is rooted at the aggregate
        // `/opencode` route it can resolve to an internal `local_*` workspace
        // id that the JuggleWork server does not expose, producing a confusing
        // `workspace_not_found` after the config write already succeeded.
        setStateField("mcpStatuses", filterConfiguredStatuses(snapshot.mcpStatuses, snapshot.mcpServers));
      } else {
        if (!activeClient || !resolvedProjectDir) {
          throw new Error(t("mcp.connect_server_first"));
        }
        // TIPS: 热添加必须与写入配置文件的 mcpEntryConfig 取自同一份数据，否则两条路径会漂移——
        // environment / cwd / 用户请求头此前只写进文件、没进热添加，导致自定义参数在本次会话内不生效。
        const addHeaders = mcpEntryConfig["headers"] as Record<string, string> | undefined;
        const addEnvironment = mcpEntryConfig["environment"] as Record<string, string> | undefined;
        const addCwd = mcpEntryConfig["cwd"] as string | undefined;
        const addTimeout = mcpEntryConfig["timeout"] as number | undefined;
        const mcpAddConfig =
          entryType === "remote"
            ? {
                type: "remote" as const,
                url: resolvedUrl ?? entry.url!,
                enabled: true,
                ...(addHeaders ? { headers: addHeaders, oauth: false as const } : {}),
                ...(!addHeaders && entry.oauthConfig ? { oauth: entry.oauthConfig } : {}),
                ...(!addHeaders && !entry.oauthConfig && entry.oauth ? { oauth: {} } : {}),
              }
            : {
                type: "local" as const,
                command: (mcpEntryConfig["command"] as string[]) ?? entry.command!,
                enabled: true,
                ...(addEnvironment ? { environment: addEnvironment } : {}),
                ...(addCwd ? { cwd: addCwd } : {}),
                ...(addTimeout ? { timeout: addTimeout } : {}),
              };

        const status = unwrap(
          await activeClient.mcp.add({
            directory: resolvedProjectDir,
            name: slug,
            config: mcpAddConfig,
          }),
        );

        setStateField("mcpStatuses", status as McpStatusMap);
      }
      options.markReloadRequired?.("mcp", { type: "mcp", name: slug, action });
      await refreshMcpServers();

      // OAuth is auto-detected: open the sign-in modal when the directory
      // entry declares OAuth up front, or when the engine reports the fresh
      // remote entry as needing auth. Custom apps no longer ask the user to
      // know whether their server uses OAuth.
      let needsAuth = Boolean(entry.oauth) && !resolvedHeaders;
      if (!needsAuth && entryType === "remote" && !resolvedHeaders) {
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const detected = snapshot.mcpStatuses[slug]?.status;
          if (detected === "needs_auth" || detected === "needs_client_registration") {
            needsAuth = true;
            break;
          }
          if (detected === "connected" || detected === "failed" || detected === "disabled") break;
          await new Promise((resolve) => setTimeout(resolve, 500));
          await refreshMcpServers();
        }
      }

      if (needsAuth) {
        mutateState((current) => ({
          ...current,
          mcpAuthEntry: entry,
          mcpAuthNeedsReload: true,
          mcpAuthModalOpen: true,
        }));
      } else {
        setStateField("mcpStatus", t("mcp.connected"));
      }

      await refreshMcpServers();
      finishPerf(options.developerMode(), "mcp.connect", "done", startedAt, {
        name: entry.name,
        type: entryType,
        slug,
      });
      return true;
    } catch (error) {
      console.error("[mcp.connect] failed", entry.name, error);
      setStateField(
        "mcpStatus",
        error instanceof Error ? error.message : t("mcp.connect_failed"),
      );
      finishPerf(options.developerMode(), "mcp.connect", "error", startedAt, {
        name: entry.name,
        type: entryType,
        error: error instanceof Error ? error.message : safeStringify(error),
      });
      return false;
    } finally {
      setStateField("mcpConnectingName", null);
    }
  }

  /**
   * Background reconciliation for the Den cloud MCP: when the desktop is
   * signed in to JuggleWork Cloud with an active org, keep the
   * `jugglework-cloud` MCP entry configured with a fresh first-party token.
   * Quiet by design — a failed mint never opens the OAuth modal.
   *
   * `force` bypasses the freshness marker: used by the user-facing Refresh
   * button so "make my cloud connection current NOW" is one click (re-mint
   * token + rewrite config + reconnect) instead of sign-out/sign-in or
   * waiting for the marker to expire.
   */
  async function syncCloudControlMcp(options?: { force?: boolean }): Promise<"synced" | "unchanged" | "skipped"> {
    const settings = readDenSettings();
    const orgId = settings.activeOrgId?.trim() ?? "";
    if (!orgId || !settings.authToken?.trim()) return "skipped";
    const workspaceId = await resolveJuggleWorkWorkspaceId();
    if (!workspaceId) return "skipped";
    const juggleworkClient = getJuggleWorkSnapshot().juggleworkServerClient;
    const serverBaseUrl = juggleworkClient?.baseUrl.trim() ?? "";
    if (!juggleworkClient || !serverBaseUrl) return "skipped";

    const entry = MCP_QUICK_CONNECT.find((candidate) => candidate.serverName === CLOUD_MCP_SERVER_NAME);
    if (!entry) return "skipped";
    const scope = { denBaseUrl: settings.baseUrl, serverBaseUrl, orgId, workspaceId };

    // Respect explicit user intent for this exact workspace/org/server/deployment.
    if (readCloudMcpUserState(scope) !== null) return "skipped";
    const configuredEntry = snapshot.mcpServers.find((server) => server.name === CLOUD_MCP_SERVER_NAME);
    if (configuredEntry?.config.enabled === false) return "skipped";

    const result = await runJuggleWorkCloudMcpReconciler({
      mode: "repair",
      client: juggleworkClient,
      context: {
        ...scope,
        denAuthToken: settings.authToken,
        orgSlug: settings.activeOrgSlug,
        orgName: settings.activeOrgName,
        fallbackUrl: configuredEntry?.config.url ?? entry.url,
        trigger: options?.force ? "desktop-settings-force" : "desktop-settings-background",
      },
      mintToken: mintCloudControlMcpToken,
      force: options?.force,
      isScopeCurrent: () => {
        const current = readDenSettings();
        return current.baseUrl === settings.baseUrl
          && current.authToken === settings.authToken
          && current.activeOrgId === settings.activeOrgId;
      },
      refreshMarginMs: CLOUD_MCP_REFRESH_MARGIN_MS,
    });
    if (result.status === "unchanged" || result.status === "ready") return "unchanged";
    if (result.health?.usable) {
      await refreshMcpServers();
      return "synced";
    }
    return "skipped";
  }

  function authorizeMcp(entry: McpServerEntry, options?: { needsReload?: boolean }) {
    if (entry.config.type !== "remote" || entry.config.oauth === false) {
      setStateField("mcpStatus", t("mcp.login_unavailable"));
      return;
    }

    const matchingQuickConnect = MCP_QUICK_CONNECT.find((candidate) => {
      const candidateSlug = candidate.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      return candidateSlug === entry.name || candidate.name === entry.name;
    });

    mutateState((current) => ({
      ...current,
      mcpAuthEntry:
        matchingQuickConnect ?? {
          name: entry.name,
          description: "",
          type: "remote",
          url: entry.config.url,
          oauth: true,
        },
      mcpAuthNeedsReload: options?.needsReload === true,
      mcpAuthModalOpen: true,
    }));
  }

  async function logoutMcpAuth(name: string) {
    const juggleworkSnapshot = getJuggleWorkSnapshot();
    const isRemoteWorkspace =
      options.workspaceType() === "remote" ||
      (!isDesktopRuntime() && juggleworkSnapshot.juggleworkServerStatus === "connected");
    const projectDir = options.projectDir().trim();

    const { juggleworkClient, juggleworkWorkspaceId, hasJuggleWorkTarget, canUseJuggleWorkServer } =
      await resolveWritableJuggleWorkTarget();

    if (isRemoteWorkspace && !canUseJuggleWorkServer) {
      setStateField("mcpStatus", "JuggleWork server unavailable. MCP auth is read-only.");
      return;
    }

    if (hasJuggleWorkTarget && !canUseJuggleWorkServer) {
      setStateField("mcpStatus", "JuggleWork server MCP auth is read-only.");
      return;
    }

    if (!canUseJuggleWorkServer && !isDesktopRuntime()) {
      setStateField("mcpStatus", t("mcp.desktop_required"));
      return;
    }

    const activeClient = canUseJuggleWorkServer ? options.client() : await ensureActiveClient();
    if (!activeClient && !canUseJuggleWorkServer) {
      setStateField("mcpStatus", t("mcp.connect_server_first"));
      return;
    }

    const resolvedProjectDir = activeClient ? await resolveProjectDir(activeClient, projectDir) : projectDir;
    if (!resolvedProjectDir && !canUseJuggleWorkServer) {
      setStateField("mcpStatus", t("mcp.pick_workspace_first"));
      return;
    }

    const safeName = validateMcpServerName(name);
    setStateField("mcpStatus", null);

    try {
      if (canUseJuggleWorkServer && juggleworkClient && juggleworkWorkspaceId) {
        await juggleworkClient.logoutMcpAuth(juggleworkWorkspaceId, safeName);
      } else {
        if (!activeClient || !resolvedProjectDir) {
          throw new Error(t("mcp.connect_server_first"));
        }
        try {
          await activeClient.mcp.disconnect({ directory: resolvedProjectDir, name: safeName });
        } catch {
          // ignore
        }
        await activeClient.mcp.auth.remove({ directory: resolvedProjectDir, name: safeName });
      }

      try {
        if (activeClient && resolvedProjectDir) {
          const status = unwrap(await activeClient.mcp.status({ directory: resolvedProjectDir }));
          setStateField("mcpStatuses", status as McpStatusMap);
        }
      } catch {
        // ignore
      }

      await refreshMcpServers();
      setStateField("mcpStatus", t("mcp.logout_success").replace("{server}", safeName));
    } catch (error) {
      setStateField(
        "mcpStatus",
        error instanceof Error ? error.message : t("mcp.logout_failed"),
      );
    }
  }

  async function removeMcp(name: string) {
    try {
      setStateField("mcpStatus", null);

      const { juggleworkClient, juggleworkWorkspaceId, hasJuggleWorkTarget, canUseJuggleWorkServer } =
        await resolveWritableJuggleWorkTarget();

      if (canUseJuggleWorkServer && juggleworkClient && juggleworkWorkspaceId) {
        await juggleworkClient.removeMcp(juggleworkWorkspaceId, name);
      } else {
        if (hasJuggleWorkTarget) {
          setStateField("mcpStatus", "JuggleWork server MCP config is read-only.");
          return;
        }
        const projectDir = options.projectDir().trim();
        if (!projectDir) {
          setStateField("mcpStatus", t("mcp.pick_workspace_first"));
          return;
        }
        await removeMcpFromConfig(projectDir, name);
      }

      if (name === CLOUD_MCP_SERVER_NAME) {
        const context = await resolveCloudMcpOperationContext(null);
        if (context) recordCloudMcpDisabledIntent(context, "removed");
      }
      options.markReloadRequired?.("mcp", { type: "mcp", name, action: "removed" });
      await refreshMcpServers();
      if (snapshot.selectedMcp === name) {
        setStateField("selectedMcp", null);
      }
      setStateField("mcpStatus", null);
    } catch (error) {
      setStateField(
        "mcpStatus",
        error instanceof Error ? error.message : t("mcp.remove_failed"),
      );
    }
  }

  function notifyMcpReloading() {
    setStateField("mcpStatus", t("mcp.reloading_status"));
  }

  // OpenCode reconnects MCP servers asynchronously after /instance/dispose,
  // so an immediate mcp.status query returns stale "disconnected". Poll on
  // a backoff until every enabled MCP reaches a terminal status, with the
  // banner up the whole time so users see continuous feedback.
  async function pollMcpServersAfterReload(): Promise<void> {
    if (disposed) return;
    notifyMcpReloading();
    await refreshMcpServers();

    const settled = (statuses: McpStatusMap, servers: McpServerEntry[]) => {
      const expected = servers.filter((s) => s.config.enabled !== false);
      if (expected.length === 0) return true;
      return expected.every((server) => {
        const status = statuses[server.name]?.status;
        return status === "connected" || status === "needs_auth" || status === "failed";
      });
    };

    const delays = [400, 800, 1500, 2500, 4000];
    for (const delay of delays) {
      if (disposed) return;
      if (settled(snapshot.mcpStatuses, snapshot.mcpServers)) break;
      await new Promise((resolve) => setTimeout(resolve, delay));
      await refreshMcpServers();
    }

    if (disposed) return;
    // Only clear the reloading banner if it's still ours. refreshMcpServers
    // may have already replaced it with a real message (e.g. "No MCP servers").
    if (snapshot.mcpStatus === t("mcp.reloading_status")) {
      setStateField("mcpStatus", null);
    }
  }

  // Server-only path. Local fallback would rewrite opencode.jsonc whole and
  // clobber inline comments — settings-route.tsx already gates the prop so
  // this never gets called when the server is unavailable. Reload UX comes
  // from the existing reload-required popup; no extra banner here.
  async function setMcpEnabled(name: string, enabled: boolean) {
    try {
      const { juggleworkClient, juggleworkWorkspaceId, canUseJuggleWorkServer } =
        await resolveWritableJuggleWorkTarget();

      if (!canUseJuggleWorkServer || !juggleworkClient || !juggleworkWorkspaceId) {
        setStateField("mcpStatus", t("mcp.toggle_requires_server"));
        return;
      }

      await juggleworkClient.setMcpEnabled(juggleworkWorkspaceId, name, enabled);
      if (name === CLOUD_MCP_SERVER_NAME) {
        const context = await resolveCloudMcpOperationContext(null);
        if (enabled) {
          if (context) clearCloudMcpDisabledIntent(context);
        } else if (context) {
          recordCloudMcpDisabledIntent(context, "disabled");
        }
      }
      options.markReloadRequired?.("mcp", { type: "mcp", name, action: "updated" });
      await refreshMcpServers();
    } catch (error) {
      setStateField(
        "mcpStatus",
        error instanceof Error ? error.message : t("mcp.toggle_failed"),
      );
    }
  }

  function closeMcpAuthModal() {
    mutateState((current) => ({
      ...current,
      mcpAuthModalOpen: false,
      mcpAuthEntry: null,
      mcpAuthNeedsReload: false,
    }));
  }

  async function completeMcpAuthModal() {
    closeMcpAuthModal();
    await refreshMcpServers();
  }

  const syncFromOptions = () => {
    const workspaceContextKey = getWorkspaceContextKey();
    const projectDir = options.projectDir().trim();
    const changed =
      workspaceContextKey !== lastWorkspaceContextKey || projectDir !== lastProjectDir;

    lastWorkspaceContextKey = workspaceContextKey;
    lastProjectDir = projectDir;

    if (!started || disposed || !changed) {
      return;
    }

    if (!isDesktopRuntime() && getJuggleWorkSnapshot().juggleworkServerStatus !== "connected") {
      return;
    }

    void refreshMcpServers();
  };

  const start = () => {
    if (started) return;
    // StrictMode double-mount re-arms after dispose.
    disposed = false;
    started = true;
    syncFromOptions();
  };

  const dispose = () => {
    disposed = true;
    started = false;
  };

  refreshSnapshot();

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const getSnapshot = () => snapshot;

  return {
    subscribe,
    getSnapshot,
    start,
    dispose,
    syncFromOptions,
    get mcpServers() {
      return snapshot.mcpServers;
    },
    get mcpStatus() {
      return snapshot.mcpStatus;
    },
    get mcpLastUpdatedAt() {
      return snapshot.mcpLastUpdatedAt;
    },
    get mcpStatuses() {
      return snapshot.mcpStatuses;
    },
    get mcpConnectingName() {
      return snapshot.mcpConnectingName;
    },
    get selectedMcp() {
      return snapshot.selectedMcp;
    },
    setSelectedMcp(value: SetStateAction<string | null>) {
      const resolved = applyStateAction(state.selectedMcp, value);
      setStateField("selectedMcp", resolved);
    },
    quickConnect: MCP_QUICK_CONNECT,
    readMcpConfigFile,
    refreshMcpServers,
    connectMcp,
    syncCloudControlMcp,
    authorizeMcp,
    logoutMcpAuth,
    removeMcp,
    setMcpEnabled,
    notifyMcpReloading,
    pollMcpServersAfterReload,
    get mcpAuthModalOpen() {
      return snapshot.mcpAuthModalOpen;
    },
    get mcpAuthEntry() {
      return snapshot.mcpAuthEntry;
    },
    get mcpAuthNeedsReload() {
      return snapshot.mcpAuthNeedsReload;
    },
    closeMcpAuthModal,
    completeMcpAuthModal,
  };
}

export function useConnectionsStoreSnapshot(store: ConnectionsStore) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
