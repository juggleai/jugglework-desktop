import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { recordAudit } from "../audit.js";
import { ApiError } from "../errors.js";
import { inheritWorkspaceOpencodeConnection } from "../opencode-connection.js";
import { externalFetch } from "../server-fetch.js";
import type { ServerConfig, WorkspaceInfo } from "../types.js";
import { ensureDir, exists, shortId } from "../utils.js";
import { defaultWorkspaceJuggleWorkConfig, ensureWorkspaceFiles } from "../workspace-init.js";
import { seedJuggleWorkWorkspaceConfigIfEmpty } from "../jugglework-workspace-config-store.js";
import { visibleWorkspaces, workspaceIdForPath, workspaceIdForRemote } from "../workspaces.js";
import { addRoute, type Route } from "./registry.js";

type JsonResponse = (data: unknown, status?: number) => Response;
type ReadJsonBody = (request: Request) => Promise<Record<string, unknown>>;
type ParseOptionalBoolean = (value: string | null, name: string) => boolean | undefined;

interface RegisterWorkspaceRoutesOptions {
  routes: Route[];
  config: ServerConfig;
  onWorkspacesChanged: () => void;
  jsonResponse: JsonResponse;
  readJsonBody: ReadJsonBody;
  readOptionalJsonBody: ReadJsonBody;
  parseOptionalBoolean: ParseOptionalBoolean;
  ensureWritable: (config: ServerConfig) => void;
  resolveWorkspaceWithoutBootstrap: (config: ServerConfig, id: string) => Promise<WorkspaceInfo>;
  serializeWorkspace: (workspace: ServerConfig["workspaces"][number]) => unknown;
  /** 后台预热该工作区在引擎中的目录实例；不得抛错、不得阻塞响应。 */
  warmWorkspaceEngine?: (workspace: WorkspaceInfo) => void;
  prepareWorkspaceRemoval?: (workspace: WorkspaceInfo) => Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringField(value: unknown, key: string): string {
  if (!isRecord(value)) return "";
  const field = value[key];
  return typeof field === "string" ? field.trim() : "";
}

function normalizeRemoteDirectory(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\\/g, "/").replace(/\/+$/, "");
}

function parseJuggleWorkWorkspaceIdFromUrl(input: string | null | undefined): string | null {
  const raw = input?.trim() ?? "";
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const segments = url.pathname.split("/").filter(Boolean);
    const workspaceIndex = segments.indexOf("workspace");
    const legacyIndex = segments.indexOf("w");
    const mountIndex = workspaceIndex >= 0 ? workspaceIndex : legacyIndex;
    return mountIndex >= 0 && segments[mountIndex + 1]
      ? decodeURIComponent(segments[mountIndex + 1])
      : null;
  } catch {
    const match = raw.match(/\/(?:workspace|w)\/([^/?#]+)/);
    if (!match?.[1]) return null;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
}

function stripJuggleWorkWorkspaceMount(input: string | null | undefined): string | null {
  const raw = input?.trim() ?? "";
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const segments = url.pathname.split("/").filter(Boolean);
    const workspaceIndex = segments.indexOf("workspace");
    const legacyIndex = segments.indexOf("w");
    const mountIndex = workspaceIndex >= 0 ? workspaceIndex : legacyIndex;
    if (mountIndex >= 0 && segments[mountIndex + 1]) {
      const prefix = segments.slice(0, mountIndex).join("/");
      url.pathname = prefix ? `/${prefix}` : "/";
    }
    return url.toString().replace(/\/+$/, "");
  } catch {
    return raw.replace(/\/(?:workspace|w)\/[^/?#]+.*$/, "").replace(/\/+$/, "") || raw;
  }
}

function juggleworkRemoteWorkspaceId(hostUrl: string, workspaceId: string | null | undefined): string {
  const remoteWorkspaceId = workspaceId?.trim() || parseJuggleWorkWorkspaceIdFromUrl(hostUrl);
  return remoteWorkspaceId ? `rem_${remoteWorkspaceId}` : workspaceIdForRemote(hostUrl, null);
}

function workspaceDirectoryCandidates(workspace: Record<string, unknown>): string[] {
  const opencode = isRecord(workspace.opencode) ? workspace.opencode : {};
  return [workspace.directory, workspace.path, opencode.directory]
    .map(normalizeRemoteDirectory)
    .filter(Boolean);
}

function selectJuggleWorkWorkspaceForConnection(list: unknown, directory: string | null): Record<string, unknown> | null {
  if (!isRecord(list)) return null;
  const rawItems = Array.isArray(list.items)
    ? list.items
    : Array.isArray(list.workspaces)
      ? list.workspaces
      : [];
  const items = rawItems.filter(isRecord);
  if (!items.length) return null;

  const expectedDirectory = normalizeRemoteDirectory(directory);
  if (expectedDirectory) {
    return items.find((item) => workspaceDirectoryCandidates(item).includes(expectedDirectory)) ?? null;
  }

  const activeId = readStringField(list, "activeId");
  return (activeId ? items.find((item) => readStringField(item, "id") === activeId) : null) ?? items[0] ?? null;
}

function juggleworkWorkspaceDisplayName(workspace: Record<string, unknown>): string | null {
  return readStringField(workspace, "displayName")
    || readStringField(workspace, "juggleworkWorkspaceName")
    || readStringField(workspace, "name")
    || readStringField(workspace, "id")
    || null;
}

async function fetchJuggleWorkWorkspaceList(hostUrl: string, token: string, hostToken: string): Promise<unknown> {
  const url = `${hostUrl.replace(/\/+$/, "")}/workspaces`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  const headers = new Headers();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (hostToken) headers.set("X-JuggleWork-Host-Token", hostToken);

  try {
    const response = await externalFetch(url, { headers, signal: controller.signal });
    if (!response.ok) {
      throw new ApiError(
        502,
        "jugglework_workspace_discovery_failed",
        `JuggleWork workspace discovery failed (${response.status} ${response.statusText || "HTTP error"})`,
      );
    }
    return await response.json();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, "jugglework_workspace_discovery_failed", "JuggleWork workspace discovery failed", {
      error: String(error),
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function discoverJuggleWorkWorkspace(input: {
  hostUrl: string;
  token: string;
  hostToken: string;
  directory: string | null;
}): Promise<Record<string, unknown> | null> {
  const list = await fetchJuggleWorkWorkspaceList(input.hostUrl, input.token, input.hostToken);
  return selectJuggleWorkWorkspaceForConnection(list, input.directory);
}

function ensurePlainObject(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return {};
  return value;
}

async function readServerConfigFile(configPath: string): Promise<Record<string, unknown>> {
  if (!(await exists(configPath))) {
    return {};
  }

  try {
    const raw = await readFile(configPath, "utf8");
    return ensurePlainObject(JSON.parse(raw));
  } catch (error) {
    throw new ApiError(422, "invalid_json", "Failed to parse server config", {
      path: configPath,
      error: String(error),
    });
  }
}

function serializeWorkspaceConfigEntry(workspace: WorkspaceInfo): Record<string, unknown> {
  const isLocalWorkspace = workspace.workspaceType !== "remote";
  return {
    id: workspace.id,
    path: workspace.path,
    name: workspace.name,
    preset: workspace.preset,
    workspaceType: workspace.workspaceType,
    ...(workspace.hidden ? { hidden: true } : {}),
    ...(workspace.projectType === "game" ? { projectType: "game", gameProjectId: workspace.gameProjectId } : {}),
    ...(workspace.fileAssistantManaged ? { fileAssistantManaged: true } : {}),
    ...(workspace.remoteType ? { remoteType: workspace.remoteType } : {}),
    ...(!isLocalWorkspace && workspace.baseUrl ? { baseUrl: workspace.baseUrl } : {}),
    ...(!isLocalWorkspace && workspace.directory ? { directory: workspace.directory } : {}),
    ...(workspace.displayName ? { displayName: workspace.displayName } : {}),
    ...(workspace.juggleworkHostUrl ? { juggleworkHostUrl: workspace.juggleworkHostUrl } : {}),
    ...(workspace.juggleworkToken ? { juggleworkToken: workspace.juggleworkToken } : {}),
    ...(workspace.juggleworkWorkspaceId ? { juggleworkWorkspaceId: workspace.juggleworkWorkspaceId } : {}),
    ...(workspace.juggleworkWorkspaceName ? { juggleworkWorkspaceName: workspace.juggleworkWorkspaceName } : {}),
    ...(workspace.sandboxBackend ? { sandboxBackend: workspace.sandboxBackend } : {}),
    ...(workspace.sandboxRunId ? { sandboxRunId: workspace.sandboxRunId } : {}),
    ...(workspace.sandboxContainerName ? { sandboxContainerName: workspace.sandboxContainerName } : {}),
    ...(!isLocalWorkspace && workspace.opencodeUsername ? { opencodeUsername: workspace.opencodeUsername } : {}),
    ...(!isLocalWorkspace && workspace.opencodePassword ? { opencodePassword: workspace.opencodePassword } : {}),
  };
}

export async function persistServerWorkspaceState(config: ServerConfig): Promise<boolean> {
  const configPath = config.configPath?.trim() ?? "";
  if (!configPath) return false;

  const parsed = await readServerConfigFile(configPath);
  const activeIds = new Set(config.workspaces.map((workspace) => workspace.id));
  // 只补回本次隔离的登记；正常重新登记的同 ID 条目优先，不合并磁盘旧列表。
  const workspaces = [
    ...config.workspaces,
    ...(config.quarantinedWorkspaces ?? []).filter((workspace) => !activeIds.has(workspace.id)),
  ];
  const next = {
    ...parsed,
    workspaces: workspaces.map(serializeWorkspaceConfigEntry),
    authorizedRoots: Array.from(new Set(config.authorizedRoots.map((root) => resolve(root)))),
  };

  await ensureDir(dirname(configPath));
  const tmpPath = `${configPath}.tmp.${shortId()}`;
  try {
    await writeFile(tmpPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    await rename(tmpPath, configPath);
    return true;
  } finally {
    try {
      await rm(tmpPath);
    } catch {
      // ignore
    }
  }
}

export type IndexedGame = { workspaceId: string; root: string; gameProjectId: string };

// Only the embedded host supplies these bindings, never a request body or a
// workspace-owned file. Do not recreate forgotten registrations from the index.
export async function publishGameWorkspaces(config: ServerConfig, games: IndexedGame[], allowLocalConversion = false) {
  if (config.readOnly || !games.length) return;
  const changes = new Map<WorkspaceInfo, WorkspaceInfo>();
  for (const game of games) {
    const entry = config.workspaces.find(item => item.id === game.workspaceId);
    if (!entry || (!entry.hidden && !allowLocalConversion) || entry.fileAssistantManaged || entry.workspaceType !== "local" ||
        entry.gameProjectId || entry.projectType ||
        entry.path !== game.root || !game.gameProjectId) continue;
    const next = { ...entry, projectType: "game" as const, gameProjectId: game.gameProjectId };
    delete next.hidden;
    changes.set(entry, next);
  }
  if (!changes.size) return;
  const workspaces = config.workspaces.map(entry => changes.get(entry) ?? entry);
  await persistServerWorkspaceState({ ...config, workspaces });
  config.workspaces = config.workspaces.map(entry => changes.get(entry) ?? entry);
}

export function registerWorkspaceRoutes(options: RegisterWorkspaceRoutesOptions): void {
  const {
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
    warmWorkspaceEngine,
    prepareWorkspaceRemoval,
  } = options;

  const resolveWorkspaceForRegistry = async (id: string): Promise<WorkspaceInfo> => {
    const workspaceId = id.trim();
    const aliasWorkspaceId = workspaceId.startsWith("rem_") ? workspaceId.slice("rem_".length) : "";
    const workspace =
      config.workspaces.find((entry) => entry.id === workspaceId) ??
      (aliasWorkspaceId ? config.workspaces.find((entry) => entry.id === aliasWorkspaceId) : undefined);
    if (!workspace) {
      throw new ApiError(404, "workspace_not_found", "Workspace not found");
    }
    if (workspace.workspaceType === "remote") {
      return { ...workspace, path: workspace.path?.trim() ?? "" };
    }
    // Registry mutations and navigation must not bootstrap files: bootstrap
    // may require an engine reload, while merely selecting a workspace must
    // never disturb its active runs.
    return resolveWorkspaceWithoutBootstrap(config, id);
  };

  addRoute(routes, "POST", "/workspaces/local", "host", async (ctx) => {
    ensureWritable(config);
    const body = await readJsonBody(ctx.request);
    const folderPath = typeof body.folderPath === "string" ? body.folderPath.trim() : "";
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : basename(folderPath || "Workspace");
    const preset = typeof body.preset === "string" && body.preset.trim() ? body.preset.trim() : "starter";

    if (!folderPath) {
      throw new ApiError(400, "invalid_payload", "folderPath is required");
    }

    const workspacePath = resolve(folderPath);
    const workspaceId = workspaceIdForPath(workspacePath);
    const creatingGame = body.purpose === "jugglegame-project";
    const gameWorkspace = creatingGame || body.purpose === "jugglegame";
    const existing = config.workspaces.find(entry => entry.id === workspaceId ||
      (entry.projectType === "game" && entry.path === workspacePath));
    if (creatingGame && existing) throw new ApiError(409, "workspace_conflict", "Workspace already registered");
    if (existing?.projectType === "game" && existing.path === workspacePath) {
      if (gameWorkspace) {
        if (body.gameProjectId !== existing.gameProjectId) throw new ApiError(409, "workspace_conflict", "Game project mismatch");
        return jsonResponse({ workspaceId: existing.id });
      }
      return jsonResponse({ activeId: existing.id, workspaces: visibleWorkspaces(config.workspaces).map(serializeWorkspace), persisted: true });
    }
    if (gameWorkspace && body.gameProjectId) throw new ApiError(409, "workspace_conflict", "Game workspace is no longer registered");
    if (gameWorkspace || existing?.hidden) {
      if (existing && (!gameWorkspace || !existing.hidden || (existing.name !== "JuggleGame" && existing.name !== basename(workspacePath)))) {
        throw new ApiError(409, "workspace_conflict", "Workspace already belongs to another surface");
      }
      if (existing) return jsonResponse({ workspaceId: existing.id });
    }
    await ensureDir(workspacePath);
    await ensureWorkspaceFiles(workspacePath, preset);
    // Seed the per-workspace jugglework config in the runtime DB (replaces the
    // legacy `.opencode/jugglework.json` file). No-op if a row already exists.
    await seedJuggleWorkWorkspaceConfigIfEmpty(
      config,
      workspaceId,
      defaultWorkspaceJuggleWorkConfig(workspacePath, preset),
    );

    const workspace: WorkspaceInfo = {
      id: workspaceId,
      name: gameWorkspace ? basename(workspacePath) : name,
      ...(gameWorkspace ? { hidden: true } : {}),
      path: workspacePath,
      preset,
      workspaceType: "local",
      ...inheritWorkspaceOpencodeConnection(config),
    };

    config.workspaces = gameWorkspace ? [...config.workspaces, workspace] : [workspace, ...config.workspaces.filter((entry) => entry.id !== workspace.id)];
    if (!config.authorizedRoots.some((root) => resolve(root) === workspacePath)) {
      config.authorizedRoots = [...config.authorizedRoots, workspacePath];
    }
    const persisted = await persistServerWorkspaceState(config);
    onWorkspacesChanged();
    // 后台预热新目录的引擎实例，不等待、不影响响应。
    warmWorkspaceEngine?.(workspace);

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.create",
      target: workspace.path,
      summary: `Created workspace ${name}`,
      timestamp: Date.now(),
    });

    if (gameWorkspace) return jsonResponse({ workspaceId: workspace.id }, 201);
    return jsonResponse({
      activeId: workspace.id,
      workspaces: visibleWorkspaces(config.workspaces).map(serializeWorkspace),
      persisted,
    }, 201);
  });

  addRoute(routes, "POST", "/workspaces/remote", "host", async (ctx) => {
    ensureWritable(config);
    const body = await readJsonBody(ctx.request);
    const baseUrl = readStringField(body, "baseUrl");
    if (!baseUrl) {
      throw new ApiError(400, "invalid_payload", "baseUrl is required");
    }
    if (!/^https?:\/\//i.test(baseUrl)) {
      throw new ApiError(400, "invalid_payload", "baseUrl must start with http:// or https://");
    }

    const remoteType = readStringField(body, "remoteType") === "opencode" ? "opencode" : "jugglework";
    const directory = readStringField(body, "directory") || null;
    const displayName = readStringField(body, "displayName") || null;
    const rawJuggleWorkHostUrl = readStringField(body, "juggleworkHostUrl") || null;
    const juggleworkHostUrl = remoteType === "jugglework"
      ? stripJuggleWorkWorkspaceMount(rawJuggleWorkHostUrl ?? baseUrl)
      : rawJuggleWorkHostUrl;
    const juggleworkToken = readStringField(body, "juggleworkToken");
    const juggleworkHostToken = readStringField(body, "juggleworkHostToken");
    const sandboxBackend = readStringField(body, "sandboxBackend");
    const sandboxRunId = readStringField(body, "sandboxRunId");
    const sandboxContainerName = readStringField(body, "sandboxContainerName");
    let juggleworkWorkspaceId = remoteType === "jugglework"
      ? readStringField(body, "juggleworkWorkspaceId")
        || parseJuggleWorkWorkspaceIdFromUrl(rawJuggleWorkHostUrl)
        || parseJuggleWorkWorkspaceIdFromUrl(baseUrl)
      : "";
    let juggleworkWorkspaceName = readStringField(body, "juggleworkWorkspaceName") || null;

    if (remoteType === "jugglework" && !juggleworkWorkspaceId) {
      const discovered = await discoverJuggleWorkWorkspace({
        hostUrl: juggleworkHostUrl ?? baseUrl,
        token: juggleworkToken,
        hostToken: juggleworkHostToken,
        directory,
      });
      juggleworkWorkspaceId = discovered ? readStringField(discovered, "id") : "";
      juggleworkWorkspaceName = discovered ? juggleworkWorkspaceDisplayName(discovered) : juggleworkWorkspaceName;
      if (!juggleworkWorkspaceId) {
        throw new ApiError(
          400,
          "jugglework_workspace_not_found",
          directory
            ? `JuggleWork server has no workspace matching ${directory}.`
            : "JuggleWork server returned no workspaces.",
        );
      }
    }

    const workspace: WorkspaceInfo = {
      id: remoteType === "jugglework"
        ? juggleworkRemoteWorkspaceId(juggleworkHostUrl ?? baseUrl, juggleworkWorkspaceId)
        : workspaceIdForRemote(baseUrl, directory),
      name: displayName ?? juggleworkWorkspaceName ?? "Remote workspace",
      path: directory ?? "",
      preset: "remote",
      workspaceType: "remote",
      remoteType,
      baseUrl: remoteType === "jugglework" ? (juggleworkHostUrl ?? baseUrl) : baseUrl,
      ...(directory ? { directory } : {}),
      ...(displayName ? { displayName } : {}),
      ...(remoteType === "jugglework" && juggleworkHostUrl ? { juggleworkHostUrl } : {}),
      ...(juggleworkToken ? { juggleworkToken } : {}),
      ...(remoteType === "jugglework" && juggleworkWorkspaceId ? { juggleworkWorkspaceId } : {}),
      ...(remoteType === "jugglework" && juggleworkWorkspaceName ? { juggleworkWorkspaceName } : {}),
      ...(sandboxBackend ? { sandboxBackend } : {}),
      ...(sandboxRunId ? { sandboxRunId } : {}),
      ...(sandboxContainerName ? { sandboxContainerName } : {}),
    };

    config.workspaces = [workspace, ...config.workspaces.filter((entry) => entry.id !== workspace.id)];
    const persisted = await persistServerWorkspaceState(config);
    onWorkspacesChanged();

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.create",
      target: workspace.path || workspace.baseUrl || "workspace",
      summary: `Created remote workspace ${workspace.name}`,
      timestamp: Date.now(),
    });

    return jsonResponse({
      activeId: workspace.id,
      workspaces: visibleWorkspaces(config.workspaces).map(serializeWorkspace),
      persisted,
    }, 201);
  });

  addRoute(routes, "PATCH", "/workspaces/:id/display-name", "host", async (ctx) => {
    ensureWritable(config);
    const workspace = await resolveWorkspaceForRegistry(ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const nextDisplayName = typeof body.displayName === "string" && body.displayName.trim()
      ? body.displayName.trim()
      : undefined;

    config.workspaces = config.workspaces.map((entry) =>
      entry.id === workspace.id
        ? {
            ...entry,
            displayName: nextDisplayName,
            name: nextDisplayName ?? entry.name,
          }
        : entry,
    );

    const persisted = await persistServerWorkspaceState(config);
    onWorkspacesChanged();

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.rename",
      target: workspace.path || workspace.baseUrl || "workspace",
      summary: `Updated workspace display name${nextDisplayName ? ` to ${nextDisplayName}` : ""}`,
      timestamp: Date.now(),
    });

    return jsonResponse({
      activeId: visibleWorkspaces(config.workspaces)[0]?.id ?? null,
      workspaces: visibleWorkspaces(config.workspaces).map(serializeWorkspace),
      persisted,
    });
  });

  addRoute(routes, "POST", "/workspaces/:id/activate", "host", async (ctx) => {
    const workspace = await resolveWorkspaceForRegistry(ctx.params.id);
    const queryPersist = parseOptionalBoolean(ctx.url.searchParams.get("persist"), "persist");
    const body = queryPersist === undefined ? await readOptionalJsonBody(ctx.request) : {};
    const persist = queryPersist ?? (body.persist === true);
    if (persist) ensureWritable(config);
    config.workspaces = [
      workspace,
      ...config.workspaces.filter((entry) => entry.id !== workspace.id),
    ];
    const persisted = persist ? await persistServerWorkspaceState(config) : false;
    if (persist) onWorkspacesChanged();
    // 只预热被激活的这一个工作区；其余工作区保持按需初始化。
    warmWorkspaceEngine?.(workspace);
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.activate",
      target: "workspace",
      summary: "Switched active workspace",
      timestamp: Date.now(),
    });
    // Activation is navigation/registry state only. Engine reload is an
    // explicit, separately gated operation because disposing a directory also
    // aborts every active OpenCode run in that workspace.
    return jsonResponse({ activeId: workspace.id, workspace: serializeWorkspace(workspace), persisted });
  });

  addRoute(routes, "DELETE", "/workspaces/:id", "host", async (ctx) => {
    ensureWritable(config);

    const workspaceId = ctx.params.id.trim();
    const quarantined = !config.workspaces.some((entry) => entry.id === workspaceId)
      ? config.quarantinedWorkspaces?.find((entry) => entry.id === workspaceId) : undefined;
    const workspace = quarantined ?? await resolveWorkspaceForRegistry(workspaceId);
    // 隔离项没有可运行的引擎；删除仅操作登记，不能访问其无效 cwd。
    if (!quarantined) await prepareWorkspaceRemoval?.(workspace);

    const before = config.workspaces.length + (config.quarantinedWorkspaces?.length ?? 0);
    config.workspaces = config.workspaces.filter((entry) => entry.id !== workspace.id);
    config.quarantinedWorkspaces = config.quarantinedWorkspaces?.filter((entry) => entry.id !== workspace.id);
    const deleted = before !== config.workspaces.length + (config.quarantinedWorkspaces?.length ?? 0);

    if (deleted && workspace.workspaceType === "local") {
      // Only remove exact matches; authorizedRoots can contain broader entries.
      config.authorizedRoots = config.authorizedRoots.filter((root) => resolve(root) !== resolve(workspace.path));
    }
    const persisted = await persistServerWorkspaceState(config);
    onWorkspacesChanged();

    if (!quarantined) await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.delete",
      target: "workspace",
      summary: "Deleted workspace from JuggleWork server",
      timestamp: Date.now(),
    });

    const active = visibleWorkspaces(config.workspaces)[0] ?? null;
    return jsonResponse({
      ok: true,
      deleted,
      persisted,
      activeId: active?.id ?? null,
      items: visibleWorkspaces(config.workspaces).map(serializeWorkspace),
      workspaces: visibleWorkspaces(config.workspaces).map(serializeWorkspace),
    });
  });
}
