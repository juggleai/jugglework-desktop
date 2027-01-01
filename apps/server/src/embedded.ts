/**
 * Single entry point for embedding the JuggleWork server in-process.
 *
 * Handles config resolution, managed OpenCode spawn, and server start
 * in one call -- mirrors what cli.ts does but returns a handle instead
 * of owning the process lifecycle.
 */
import { randomUUID } from "node:crypto";
import { allowsHyperFramesChat, type HyperFramesRenderer } from "./routes/hyperframes-chat.js";
import { mkdir } from "node:fs/promises";
import { resolveServerConfig, type CliArgs } from "./config.js";
import { createManagedOpencodeServer, type ManagedOpencodeServer, type OpencodeExecutionSnapshot } from "./managed-opencode.js";
import {
  clearTrustedOpencodeProcess,
  registerTrustedOpencodeProcess,
  warmManagedOpencodeEngine,
  startServer,
  syncAllWorkspacesRuntimeMcpToEngine,
  type JuggleWorkServerHandle,
  type ServerLogger,
} from "./server.js";
import { ensureLocalWorkspaceFiles } from "./workspace-init.js";
import { findManagedEngineWorkspace } from "./workspaces.js";
import { publishGameWorkspaces, type IndexedGame } from "./routes/workspaces.js";
import { ensureFileAssistantWorkspace } from "./office/file-assistant-workspace.js";
import { keepJuggleWorkRuntimeConfigFileFresh, writeJuggleWorkRuntimeConfigFile } from "./jugglework-runtime-config.js";
import { sweepLegacyOpenCodeConfig } from "./legacy-config-sweep.js";
import type { ServerConfig, WorkspaceInfo } from "./types.js";
import type { ReferenceMediaTools } from "./motion-reference/analyze.js";

export type EmbeddedServerOptions = CliArgs & {
  indexedGames?: IndexedGame[];
  /** 文件助手默认目录，验收可使用隔离目录。 */
  fileAssistantRoot?: string;
  /** 桌面宿主显式传入随安装包交付的 SDK 目录，不从外部 App 查找。 */
  officeResourceDirectory?: string;
  /** In-process host only: verified bundled paths, or null to forbid the development fallback. */
  referenceMediaTools?: ReferenceMediaTools | null;
  videoWorkshopAvailable?: () => Promise<boolean>;
  threeDHost?: import("./media-generation/three-d-runtime.js").ThreeDHost;
  workshopAllowed?: import("./routes/workshop-media.js").WorkshopAllowed;
  hyperFramesRenderer?: HyperFramesRenderer;
  renderWebClone?: (url: string, signal: AbortSignal) => Promise<unknown>;
  /** Historical local-host token hashes used for a bounded upgrade migration. */
  trustedLegacyHostTokenHashes?: string[];
  /** When true, spawn a managed OpenCode child process. */
  manageOpencode?: boolean;
  /** Path to the OpenCode binary. Falls back to JUGGLEWORK_OPENCODE_BIN env. */
  opencodeBin?: string;
  /** Working directory for the managed OpenCode process. */
  opencodeCwd?: string;
  /**
   * Provider catalog the managed OpenCode engine reads (`OPENCODE_MODELS_URL`).
   * The desktop shell points this at the connected private cloud so the
   * engine's provider list matches what that deployment supports; unset falls
   * back to the public JuggleWork mirror.
   */
  modelsUrl?: string;
  /** Optional logger for embedded callers that own output formatting. */
  logger?: ServerLogger;
};

export type EmbeddedServerHandle = {
  publishGameWorkspace: (game: IndexedGame) => Promise<void>;
  /** Bound port the HTTP server is listening on. */
  port: number;
  /** Full base URL, e.g. http://127.0.0.1:48123 */
  url: string;
  /** The resolved server config (with OpenCode URLs populated). */
  config: ServerConfig;
  /** Redacted details for the managed OpenCode child process, when spawned. */
  managedOpencodeExecution: OpencodeExecutionSnapshot | null;
  /** Liveness for the managed OpenCode child process, when spawned. */
  managedOpencode: { pid: number | null; isAlive: () => boolean } | null;
  /** Whether the durable session coordinator currently owns any active runs. */
  hasActiveSessionRuns: () => boolean;
  /** Safe active-run summaries for shutdown confirmation and diagnostics. */
  listActiveSessionRuns: JuggleWorkServerHandle["listActiveSessionRuns"];
  /** Reconcile durable runs against the engine immediately. */
  reconcileActiveSessionRuns: JuggleWorkServerHandle["reconcileActiveSessionRuns"];
  /** Stop the HTTP server and managed OpenCode (if any). */
  stop: () => Promise<void>;
};

export async function startEmbeddedServer(options: EmbeddedServerOptions): Promise<EmbeddedServerHandle> {
  const config = await resolveServerConfig(options);
  await publishGameWorkspaces(config, options.indexedGames ?? []);
  config.managedRuntime = options.manageOpencode === true;
  config.trustedLegacyHostTokenHashes = [...new Set(
    (options.trustedLegacyHostTokenHashes ?? [])
      .map((value) => value.trim().toLowerCase())
      .filter((value) => /^[a-f0-9]{64}$/.test(value)),
  )].slice(0, 256);
  // The engine's provider catalog comes from the connected deployment
  // (`<origin>/jwork/models`). With no deployment to read it from, the variable
  // is left unset and the engine uses its own built-in catalog source.
  const opencodeModelsUrl = options.modelsUrl?.trim()
    || (process.env.JUGGLEWORK_DEV_MODE === "1" ? "http://localhost:8791/models" : "");

  // Spawn managed OpenCode if requested and no explicit base URL was provided.
  let managedOpencode: ManagedOpencodeServer | null = null;
  let managedOpencodeIdentity: string | null = null;
  let stopRuntimeConfigFileRefresh: (() => void) | null = null;
  let server: JuggleWorkServerHandle | null = null;
  let stopPromise: Promise<void> | null = null;

  const releaseResources = async (): Promise<void> => {
    const errors: unknown[] = [];

    const identity = managedOpencodeIdentity;
    managedOpencodeIdentity = null;
    if (identity) {
      try {
        clearTrustedOpencodeProcess(config, identity);
      } catch (error) {
        errors.push(error);
      }
    }

    const opencode = managedOpencode;
    if (opencode) {
      try {
        await opencode.close();
        managedOpencode = null;
      } catch (error) {
        errors.push(error);
      }
    }

    const httpServer = server;
    server = null;
    if (httpServer) {
      try {
        await httpServer.stop();
      } catch (error) {
        errors.push(error);
      }
    }

    const unsubscribe = stopRuntimeConfigFileRefresh;
    stopRuntimeConfigFileRefresh = null;
    if (unsubscribe) {
      try {
        unsubscribe();
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) {
      throw new AggregateError(errors, "Failed to stop embedded JuggleWork server");
    }
  };

  const stop = (): Promise<void> => {
    stopPromise ??= releaseResources().catch((error) => {
      stopPromise = null;
      throw error;
    });
    return stopPromise;
  };

  const duringStartup = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (startupError) {
      try {
        await stop();
      } catch (cleanupError) {
        throw new AggregateError(
          [startupError, cleanupError],
          "Embedded JuggleWork server startup failed and cleanup was incomplete",
        );
      }
      throw startupError;
    }
  };

  let fileAssistantBootstrapWorkspace: WorkspaceInfo | undefined;
  if (!config.readOnly) {
    // TIPS: 文件模式没有用户工作区也需要真实会话引擎，先登记默认目录再选择引擎启动目录。
    if (options.manageOpencode && !config.opencodeBaseUrl && !findManagedEngineWorkspace(config.workspaces))
      fileAssistantBootstrapWorkspace = await ensureFileAssistantWorkspace(config, options.fileAssistantRoot);
    // 已登记文件助手由 Server 冷恢复校验后才可用，不先 bootstrap 可能已变成链接的 child。
    await ensureLocalWorkspaceFiles(config.workspaces.filter((workspace) => !workspace.fileAssistantManaged));
  }

  // Bind the public server before spawning OpenCode. The Node adapter can
  // legitimately replace port 0 (or an address-in-use preferred port) with an
  // OS-assigned port, and the engine plugin must receive that authoritative
  // callback URL rather than the requested port.
  const hyperFramesRenderer = allowsHyperFramesChat(config) ? options.hyperFramesRenderer : undefined;
  server = await duringStartup(() => startServer(config, {
    logger: options.logger, officeResourceDirectory: options.officeResourceDirectory, fileAssistantRoot: options.fileAssistantRoot,
    referenceMediaTools: options.referenceMediaTools,
    videoWorkshopAvailable: options.videoWorkshopAvailable,
    threeDHost: options.threeDHost,
    workshopAllowed: options.workshopAllowed,
    hyperFramesRenderer,
    renderWebClone: options.renderWebClone,
  }));
  config.port = server.port;
  const serverUrl = `http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${server.port}`;

  if (!config.opencodeBaseUrl && options.manageOpencode) {
    const workspace = findManagedEngineWorkspace(config.workspaces) ?? fileAssistantBootstrapWorkspace;
    if (workspace) {
      // Server-managed config file: the engine re-reads it from disk on every
      // instance rebuild, and keepJuggleWorkRuntimeConfigFileFresh rewrites it
      // on every runtime-DB write — so disposes always pick up current state.
      const runtimeConfigPath = await writeJuggleWorkRuntimeConfigFile(config, workspace.id);
      stopRuntimeConfigFileRefresh = keepJuggleWorkRuntimeConfigFileFresh(config, workspace.id);
      const cwd = options.opencodeCwd
        || process.env.JUGGLEWORK_MANAGED_OPENCODE_CWD?.trim()
        || workspace.path;
      await duringStartup(() => mkdir(cwd, { recursive: true }));
      await sweepLegacyOpenCodeConfig(config).catch(() => undefined);

      managedOpencode = await duringStartup(() => createManagedOpencodeServer({
        bin: options.opencodeBin || process.env.JUGGLEWORK_OPENCODE_BIN,
        cwd,
        excludedPorts: [config.port],
        env: {
          ...(process.env.JUGGLEWORK_DEV_MODE ? { JUGGLEWORK_DEV_MODE: process.env.JUGGLEWORK_DEV_MODE } : {}),
          ...(process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY ? { JUGGLEWORK_UI_CONTROL_DISCOVERY: process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY } : {}),
          JUGGLEWORK_SERVER_URL: serverUrl,
          JUGGLEWORK_SERVER_TOKEN: config.token,
          JUGGLEWORK_HYPERFRAMES_CHAT: hyperFramesRenderer ? "1" : "0",
          // 一个受管 OpenCode 实例可能服务多个目录；启动 workspace 是稳定 fallback，
          // tool hook 仍优先使用 factory context/session 推导的具体 workspace。
          JUGGLEWORK_WORKSPACE_ID: workspace.id,
          OPENCODE_CONFIG: runtimeConfigPath,
          ...(opencodeModelsUrl ? { OPENCODE_MODELS_URL: opencodeModelsUrl } : {}),
        },
      }));

      config.opencodeBaseUrl = managedOpencode.url;
      config.opencodeUsername = managedOpencode.username;
      config.opencodePassword = managedOpencode.password;
      for (const entry of config.workspaces) {
        if (entry.workspaceType === "remote") {
          entry.baseUrl ??= managedOpencode.url;
          entry.opencodeUsername ??= managedOpencode.username;
          entry.opencodePassword ??= managedOpencode.password;
          entry.directory ??= entry.path;
          continue;
        }
        entry.baseUrl = managedOpencode.url;
        entry.opencodeUsername = managedOpencode.username;
        entry.opencodePassword = managedOpencode.password;
        entry.directory = entry.path;
      }
      managedOpencodeIdentity = [
        managedOpencode.pid ?? "unknown",
        randomUUID(),
      ].join(":");
      await duringStartup(async () => {
        registerTrustedOpencodeProcess(config, {
          baseUrl: managedOpencode?.url ?? "",
          identity: managedOpencodeIdentity ?? "",
          isAlive: managedOpencode?.isAlive ?? (() => false),
        });
      });
    }
  }

  // The runtime config file above only covers workspaces[0]. Push every
  // workspace's runtime-DB MCPs into the engine so they aren't invisible
  // until a manual reload. Best-effort.
  if (managedOpencode) {
    // 先预热引擎启动目录，再做 MCP 同步：两者都会打到同一个还在初始化的目录，
    // 单飞预热让后续请求命中就绪的实例，而不是各自等待并互相拖慢。
    const warmTarget = findManagedEngineWorkspace(config.workspaces) ?? fileAssistantBootstrapWorkspace;
    if (warmTarget) void warmManagedOpencodeEngine(config, warmTarget);
    void syncAllWorkspacesRuntimeMcpToEngine(config);
  }

  return {
    port: server.port,
    publishGameWorkspace: game => publishGameWorkspaces(config, [game], true),
    url: `http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${server.port}`,
    config,
    managedOpencodeExecution: managedOpencode?.execution ?? null,
    managedOpencode: managedOpencode
      ? { pid: managedOpencode.pid ?? null, isAlive: managedOpencode.isAlive }
      : null,
    hasActiveSessionRuns: () => server?.hasActiveSessionRuns() ?? false,
    listActiveSessionRuns: () => server?.listActiveSessionRuns() ?? [],
    reconcileActiveSessionRuns: () => server?.reconcileActiveSessionRuns() ?? Promise.resolve([]),
    stop,
  };
}
