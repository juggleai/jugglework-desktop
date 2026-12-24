import { proposeSessionWorkflow, sessionCandidate, saveSessionCandidate } from "./session-candidates.js";
import { randomUUID } from "node:crypto";
import type { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import {
  blocking,
  decodeWorkflow,
  encodeWorkflow,
  validateDefinition,
  ordered,
  workflowNode,
  workflowEdge,
  workflowLimit,
  type Definition,
  type Model,
  type Run,
  type Workflow,
} from "@jugglework/types/workflows";
import { ApiError } from "../errors.js";
import type { ServerConfig, WorkspaceInfo } from "../types.js";
import { addRoute, type Route, type RequestContext } from "../routes/registry.js";
import { openRuntimeSqliteDatabase, runtimeDbPath } from "../runtime-db.js";
import { automationSqliteAdapter } from "../automation/sqlite.js";
import {
  collectCopies,
  frozenMaterials,
  materialBytes,
  normalizeMaterials,
  pasteMaterial,
  previewMaterial,
} from "./materials.js";
import { occurrence } from "./schedule.js";
import type { WorkspaceProviderCredentialResolver } from "../provider-credential-resolver.js";
import { validateAutomationSchedule } from "../automation/validation.js";
import { migrate, WorkflowStore, type Filter } from "./repository.js";
import type { InteractionResolutionCoordinator } from "../interaction-resolution-coordinator.js";
import { resolveServerFullAccessPolicy } from "../session-permission-broker.js";
import { WorkflowPermissions } from "./permissions.js";
import { Runtime } from "./runtime.js";
import { modelTools } from "./adapters.js";
import { Proposals, generateWorkflow } from "./proposals.js";
import { checkedResultFile, collectResultFiles, readResultFile } from "./result-files.js";
import { directory, root, reclaim, resultFile } from "./files.js";
import { WorkflowSync, type Identity } from "./sync.js";

function copyName(store: WorkflowStore, name: string) {
  const names = new Set(
    store
      .all()
      .filter((w) => !w.deleted)
      .map((w) => w.definition.name),
  );
  let candidate = name;
  for (let i = 1; names.has(candidate); i++) {
    const suffix = "（副本" + (i === 1 ? "" : " " + i) + "）";
    candidate =
      Array.from(name.replace(/（副本(?: \d+)?）$/, ""))
        .slice(0, 80 - suffix.length)
        .join("") + suffix;
  }
  return candidate;
}
function context(
  db: ReturnType<typeof automationSqliteAdapter>,
  identity: Identity,
  scope: string,
  config: ServerConfig,
  client: (w: WorkspaceInfo) => ReturnType<typeof createOpencodeClient>,
  credentials?: WorkspaceProviderCredentialResolver,
  coordinator?: InteractionResolutionCoordinator,
) {
  const store = new WorkflowStore(db, scope);
  const controller = new AbortController();
  const preferences: { model?: Model } = { model: (identity as Identity & { model?: Model }).model };
  const tools = modelTools(
    () => config.workspaces,
    client,
    () => preferences.model,
    credentials,
  );
  const runtime = new Runtime(store, tools, new WorkflowPermissions(store, config, client, coordinator));
  const sync = new WorkflowSync(store, identity, controller.signal);
  const proposals = new Proposals(store, tools);
  const imports = new Map<string, { definition: Definition; id?: string; created: number }>();
  const cleanups = new Map<string, { flow: string; targets: { id: string; label: string }[] }>();
  const timer = setInterval(() => {
    if (!config.readOnly) void runtime.tick().catch(() => {});
  }, 15000);
  const refresh = setInterval(() => {
    if (!config.readOnly) void sync.refresh();
  }, 60000);
  timer.unref();
  refresh.unref();
  if (!config.readOnly) {
    void runtime.tick(true).catch(() => {});
    void sync.refresh();
  }
  return {
    store,
    tools,
    runtime,
    sync,
    proposals,
    imports,
    cleanups,
    preferences,
    identity,
    controller,
    async close() {
      controller.abort();
      clearInterval(timer);
      clearInterval(refresh);
      await runtime.close();
    },
  };
}
type Context = ReturnType<typeof context>;
function editable(w: Workflow, version: number) {
  if (w.deleted || w.remoteDeleted || w.revision !== version) throw Error("流程已更新，请重新预览");
}
function page<T>(rows: T[], url: URL) {
  const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 20));
  return { items: rows.slice(offset, offset + limit), total: rows.length };
}
const cleanable = (r: Run) => r.cleanup !== "deleting" && !blocking.includes(r.state) && r.state !== "needs_retry";
// 只在打开存储面板和预览清理时检查受管文件，分批让出调度线程。
async function measure(store: WorkflowStore, rows: Run[], signal: AbortSignal) {
  let bytes = 0,
    unknown = 0;
  for (const [i, row] of rows.entries()) {
    if (i && i % 32 === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      signal.throwIfAborted();
    }
    if (row.cleanup === "reclaimed") continue;
    try {
      bytes += reclaim(store.detail(row.id));
    } catch {
      unknown++;
    }
  }
  return { bytes, unknown };
}
/** 注册仅本机宿主令牌可访问的工作流接口，切换主体时丢弃内存预览。 */
export async function registerWorkflows(
  routes: Route[],
  config: ServerConfig,
  client: (w: WorkspaceInfo) => ReturnType<typeof createOpencodeClient>,
  credentials?: WorkspaceProviderCredentialResolver,
  coordinator?: InteractionResolutionCoordinator,
) {
  const db = automationSqliteAdapter(await openRuntimeSqliteDatabase(runtimeDbPath(config)));
  migrate(db);
  let active: Context | undefined;
  let changing = Promise.resolve();
  const json = (x: unknown) => Response.json(x ?? {});
  addRoute(routes, "PUT", "/workflows/scope", "host-token", async (c) => {
    const data = (await c.request.json()) as Identity & { model?: Model };
    const scope = JSON.stringify([data.baseUrl, data.organizationId, data.userId]);
    changing = changing.then(async () => {
      if (active?.store.scope !== scope) {
        const old = active;
        active = undefined;
        await old?.close();
        if (data.userId && data.organizationId)
          active = context(db, data, scope, config, client, credentials, coordinator);
      }
      if (active) {
        active.identity.token = data.token;
        active.preferences.model = data.model;
      }
    });
    await changing;
    return json({ scope });
  });
  function route(method: string, path: string, handler: (ctx: Context, c: RequestContext, body: any) => unknown) {
    addRoute(routes, method, path, "host-token", async (c) => {
      const ctx = active;
      if (!ctx || ctx.store.scope !== c.url.searchParams.get("scope"))
        throw new ApiError(409, "scope_changed", "账号已切换，请重新打开工作流");
      if (method !== "GET" && config.readOnly) throw new ApiError(403, "read_only", "当前为只读模式");
      try {
        const input = method === "GET" ? {} : await c.request.text();
        if (
          typeof input === "string" &&
          Buffer.byteLength(input) > workflowLimit * (path === "/workflows/material-paste" ? 12 : 4)
        )
          throw Error("请求过大");
        const value = await handler(ctx, c, typeof input === "string" && input ? JSON.parse(input) : {});
        ctx.controller.signal.throwIfAborted();
        if (value instanceof Response) return value;
        // 原生会话句柄只在本机调度器内部使用。
        if (value && typeof value === "object" && "sessions" in value) {
          const { sessions, ...detail } = value;
          return json(detail);
        }
        return json(value);
      } catch (e) {
        const msg = e instanceof Error ? e.message : "";
        throw new ApiError(400, "workflow_invalid", /[\u4e00-\u9fff]/.test(msg) ? msg : "操作失败，请检查输入或连接");
      }
    });
  }
  const localProject = (id: string) => {
    const p = config.workspaces.find((w) => w.id === id && w.workspaceType !== "remote");
    if (!p) throw Error("请在本机项目中生成工作流");
    return p;
  };
  // 引擎只可以提出候选。读取和应用候选沿用当前主体的宿主令牌路由。
  addRoute(routes, "POST", "/workspace/:id/sessions/:sessionId/workflow-proposals", "client", async (c) => {
    const ctx = active;
    if (!ctx || config.readOnly) throw new ApiError(403, "workflow_unavailable", "请登录并打开可写的本机项目");
    try {
      const text = await c.request.text();
      if (Buffer.byteLength(text) > workflowLimit) throw Error("方案过大，请精简内容");
      const { messageId, plan } = JSON.parse(text);
      const project = localProject(c.params.id);
      return json(
        await proposeSessionWorkflow(
          ctx.store,
          ctx.tools,
          project,
          client(project),
          c.params.sessionId,
          messageId,
          plan,
          ctx.controller.signal,
        ),
      );
    } catch (e) {
      throw new ApiError(
        400,
        "invalid_workflow",
        e instanceof Error && /[一-龥]/.test(e.message) ? e.message : "请检查节点、输入和计划的格式",
      );
    }
  });
  const sourceOf = (url: URL) => ({
    project: url.searchParams.get("project") ?? "",
    session: url.searchParams.get("session") ?? "",
  });
  route("GET", "/workflows/session-proposals/:id", ({ store }, c) =>
    sessionCandidate(store, sourceOf(c.url), c.params.id),
  );
  route("POST", "/workflows/session-proposals/:id/save", ({ store }, c, b) => {
    const source = sourceOf(c.url);
    return saveSessionCandidate(
      store,
      source,
      c.params.id,
      b.edit,
      b.copy === true,
      localProject(source.project),
      copyName,
    );
  });
  // 列表显示已启用版本的触发方式，草稿时间仅供编排页使用。
  function planSummary(w: Workflow) {
    const active = w.active,
      binding = active?.binding;
    const file = active?.definition.nodes.some((n) => n.kind === "readFile");
    const pulls = active?.definition.nodes.some((n) => n.kind === "readPR");
    return {
      id: w.id,
      name: active?.definition.name ?? w.definition.name,
      revision: w.revision,
      version: active?.version,
      planRevision: w.planRevision,
      schedule: binding?.schedule,
      nextAt: w.nextAt,
      paused: w.paused,
      fullAccess: binding?.toolMode === "full" && (w.revokedThrough ?? 0) < (active?.version ?? 0),
      planBlocked: !active
        ? "请先启用工作流"
        : file && !binding?.file
          ? "请先设置默认文件"
          : !file && !pulls && binding?.ask
            ? "请先设置默认输入"
            : undefined,
    };
  }
  route("GET", "/workflows", ({ store, sync }, c) => ({
    ...page(
      store
        .all()
        .map((w) => {
          const history = store.history(w.id);
          return {
            ...planSummary(w),
            hasDraftChanges: store.hasDraftChanges(w),
            deleted: w.deleted,
            remoteDeleted: w.remoteDeleted,
            pending: !!w.pending,
            conflict: !!w.remote,
            syncError: w.syncError,
            project: w.active?.binding.project,
            scheduled: !!w.active?.binding.schedule,
            trigger: w.active?.binding.schedule?.kind,
            count: history.length,
            latest: history.find((r) => r.mode === "formal"),
            alerts: history.filter(
              (r) =>
                r.mode === "formal" &&
                ["waiting_permission", "waiting_review", "verifying_delivery", "needs_retry"].includes(r.state),
            ),
          };
        })
        .filter((w) => !w.deleted || w.pending || w.count),
      c.url,
    ),
    available: sync.available,
    failed: sync.failed,
    lastSyncedAt: sync.lastSyncedAt,
  }));
  route("GET", "/workflows/activity", ({ store }) => store.activity());
  route("POST", "/workflows/material-release", ({ store }, _, b) => {
    if (!Array.isArray(b.ids)) throw Error("请指定临时副本");
    collectCopies(store, new Set(b.ids));
  });
  route("POST", "/workflows/material-paste", ({ store }, _, b) => pasteMaterial(store.scope, b.name, b.data));
  route("POST", "/workflows/material-preview", ({ store }, _, b) => {
    const project = b.project
      ? config.workspaces.find((w) => w.id === b.project && w.workspaceType !== "remote")
      : undefined;
    if (b.project && !project) throw Error("项目已不可用，请重新选择");
    return previewMaterial(store.scope, b.ref, project?.path, b.detail === true, b.detect === true);
  });
  route("GET", "/workflows/resources", async ({ tools }, c) => ({
    ...(await tools.catalog(c.url.searchParams.get("project") || undefined)),
    canAuthorize: resolveServerFullAccessPolicy(config),
  }));
  route("POST", "/workflows/sync", async ({ sync }) => {
    await sync.refresh();
    return { available: sync.available, failed: sync.failed };
  });
  route("POST", "/workflows/generate", ({ tools, controller }, c, b) =>
    generateWorkflow(tools, b.instruction, b.model, AbortSignal.any([controller.signal, c.request.signal])),
  );
  route("POST", "/workflows", ({ store }, _, b) => {
    const d: Definition = b.definition
      ? validateDefinition(b.definition)
      : {
          name: "未命名工作流",
          nodes: [
            { kind: "start", name: "开始", id: "s", rules: {} },
            { kind: "end", name: "保存结果", id: "e", rules: { format: "markdown", onConflict: "suffix" } },
          ],
          edges: [],
        };
    d.name = copyName(store, d.name);
    return store.create(d);
  });
  route("POST", "/workflows/import-preview", ({ store, imports }, _, b) => {
    const definition = decodeWorkflow(Buffer.from(b.data, "base64")),
      previewId = randomUUID();
    if (imports.size >= 10) imports.clear();
    imports.set(previewId, { definition, created: Date.now() });
    return { definition, previewId, name: copyName(store, definition.name) };
  });
  route("POST", "/workflows/import", ({ store, imports }, _, b) => {
    const item = imports.get(b.previewId);
    if (!item || Date.now() - item.created > 900000) throw Error("预览已过期，请重新选择文件");
    if (item.id) return store.get(item.id);
    if (typeof b.name !== "string" || !b.name.trim() || Array.from(b.name).length > 80)
      throw Error("请填写 1 至 80 字的工作流名称");
    const w = store.create(validateDefinition({ ...item.definition, name: copyName(store, b.name.trim()) }));
    item.id = w.id;
    return w;
  });
  route("POST", "/workflows/schedule", (_, c, b) => {
    const s = validateAutomationSchedule(b.schedule);
    if (s.kind === "interval" && s.every > 999) throw Error("间隔不能超过 999");
    const times: number[] = [];
    for (let i = 0; i < 3; i++) {
      const n = occurrence(s, times.at(-1) ?? Date.now());
      if (!n) break;
      times.push(n);
    }
    return times;
  });
  route("PUT", "/workflows/:id/plan", ({ runtime }, c, b) => runtime.updatePlan(c.params.id, b));
  route("POST", "/workflows/open-directory", () => {
    directory(root(), true);
    return { path: root() };
  });
  route("GET", "/workflows/storage", async ({ store, controller }) => {
    const rows = store.all().flatMap((w) => store.history(w.id));
    const totals = await measure(store, rows, controller.signal);
    return { ...totals, count: rows.length, attachments: materialBytes(store.scope), path: root() };
  });
  route("GET", "/workflows/:id", ({ store }, c) => store.get(c.params.id));
  route("GET", "/workflows/:id/overview", ({ store }, c) => store.overview(store.get(c.params.id)));
  route("GET", "/workflows/:id/sync", ({ store, sync }, c) => {
    const w = store.get(c.params.id);
    return {
      available: sync.available,
      revision: w.baseline?.revision,
      remote: w.remote,
      pending: !!w.pending,
      error: w.syncError,
    };
  });
  route("POST", "/workflows/:id/adopt", ({ store, sync }, c, b) => {
    const w = store.get(c.params.id);
    if (!w.remote || w.remote.revision !== b.revision || w.revision !== b.baseRevision)
      throw Error("请刷新后再查看差异");
    if (w.deleted) {
      w.pending = "delete";
    } else {
      const local = store.create({ ...w.definition, name: copyName(store, w.definition.name) });
      local.binding = { ...w.binding, toolMode: "off" };
      delete w.grants;
      local.models = w.models;
      store.save(local);
      w.definition = w.remote.definition;
      w.binding = {};
      w.models = {};
      w.positions = undefined;
      w.revision++;
      delete w.pending;
    }
    w.baseline = w.remote;
    delete w.remote;
    delete w.sending;
    delete w.syncError;
    store.save(w);
    if (w.deleted) void sync.refresh();
    return w;
  });
  route("PUT", "/workflows/:id/draft", ({ store, proposals }, c, b) => {
    const w = store.get(c.params.id);
    editable(w, b.baseRevision);
    if (b.proposalId) w.definition = proposals.preview(w, b.proposalId, b.selected, b.editedPrompt);
    else {
      const d = b.definition as Definition;
      if (
        !Array.isArray(d.nodes) ||
        d.nodes.length > 64 ||
        !Array.isArray(d.edges) ||
        d.edges.length > 128 ||
        typeof d.name !== "string" ||
        !d.name.trim() ||
        Array.from(d.name).length > 80
      )
        throw Error("请检查名称和步骤数量");
      if (
        new Set(d.nodes.map((n) => n.id)).size !== d.nodes.length ||
        d.edges.some((e) => !workflowEdge.safeParse(e).success)
      )
        throw Error("步骤标识或连线无效");
      for (const n of d.nodes) {
        const validation = workflowNode.safeParse(n);
        if (!validation.success) {
          const field = validation.error.issues[0].path.at(-1);
          throw Error(
            (n.name || "当前步骤") +
              " · " +
              (field === "prompt"
                ? "任务要求应为 1 至 16000 字"
                : field === "outputName"
                  ? "输出名称应为 1 至 80 字"
                  : "检查步骤名称和规则"),
          );
        }
      }
      w.definition = d;
      w.binding = b.binding ?? w.binding;
      w.positions = b.positions;
    }
    normalizeMaterials(w.binding, new Set(w.definition.nodes.filter((n) => n.kind === "agent").map((n) => n.id)));
    w.revision++;
    w.updated = Date.now();
    store.save(w);
    if (b.proposalId) proposals.discard(b.proposalId);
    return w;
  });
  route("PUT", "/workflows/:id/bindings", ({ store, preferences }, c, b) => {
    const w = store.get(c.params.id);
    editable(w, b.baseRevision);
    if (!w.definition.nodes.some((n) => n.kind === "agent" && n.id === b.nodeId)) throw Error("请重新选择 AI 步骤");
    if (b.model) {
      const { providerID, modelID, variant } = b.model;
      if (!providerID || !modelID) throw Error("请选择执行模型");
      w.models[b.nodeId] = { providerID, modelID, variant };
    } else delete w.models[b.nodeId];
    const effective = w.models[b.nodeId] ?? w.active?.binding.defaultModel ?? preferences.model;
    if (w.active?.binding.schedule && w.providers?.[b.nodeId] && w.providers[b.nodeId] !== effective?.providerID)
      w.paused = true;
    w.revision++;
    store.save(w);
    return w;
  });
  // 副本仅带本机草稿的编排内容，不复制项目、授权、计划、模型或历史。
  route("POST", "/workflows/:id/duplicate", ({ store }, c, b) => {
    const w = store.get(c.params.id);
    editable(w, b.draftRevision);
    return store.create({ ...w.definition, name: copyName(store, w.definition.name) });
  });
  route("POST", "/workflows/:id/export-preview", ({ store }, c, b) => {
    const w = store.get(c.params.id);
    editable(w, b.draftRevision);
    return { data: Buffer.from(encodeWorkflow(w.definition)).toString("base64") };
  });
  route("POST", "/workflows/:id/proposals", ({ store, proposals, controller }, c, b) => {
    const w = store.get(c.params.id);
    if (b.stage === "prepare") return proposals.prepare(w, b);
    if (b.stage === "generate")
      return proposals.generate(w, b.proposalId, AbortSignal.any([controller.signal, c.request.signal]));
    if (b.stage === "preview") return proposals.preview(w, b.proposalId, b.selected, b.editedPrompt);
    if (b.stage === "cancel") return proposals.discard(b.proposalId);
    throw Error("无效操作");
  });
  route("POST", "/workflows/:id/preflight", async ({ runtime, store }, c, b) => {
    const w = store.get(c.params.id);
    editable(w, b.baseRevision);
    const snapshot = b.mode === "formal" ? w.active : { definition: w.definition, binding: w.binding, version: 0 };
    if (!snapshot) throw Error("请先启用工作流");
    return runtime.preflight(w, snapshot, b.mode === "activate" ? undefined : b);
  });
  route("POST", "/workflows/:id/activate", async ({ runtime, sync }, c, b) => {
    const w = await runtime.activate(c.params.id, b.baseRevision, b.models, b.confirmFull);
    void sync.refresh();
    return w;
  });
  route("DELETE", "/workflows/:id", ({ store, sync }, c, b) => {
    const w = store.get(c.params.id);
    if (b.localOnly === true) {
      if (!w.remoteDeleted || w.deleted || w.revision !== b.baseRevision) throw Error("本机副本已变化，请刷新");
    } else editable(w, b.baseRevision);
    if (store.history(w.id).some((r) => !cleanable(r))) throw Error("请先停止运行或放弃重试");
    delete w.grants;
    w.deleted = true;
    w.nextAt = null;
    w.paused = true;
    w.pending = !w.remoteDeleted && (w.baseline || w.sending) ? "delete" : undefined;
    store.save(w);
    if (w.pending) void sync.refresh();
  });
  route("POST", "/workflows/:id/revoke", ({ store }, c, b) => {
    const w = store.get(c.params.id);
    editable(w, b.baseRevision);
    if (b.grantId === "full") {
      if (w.active?.binding.toolMode !== "full" || w.active.version !== b.version)
        throw Error("完全访问设置已变化，请刷新");
      w.revokedThrough = w.active.version;
      if (w.binding.toolMode === "full") w.binding.toolMode = "ask";
      w.revision++;
    } else {
      if (!w.grants?.some((g) => g.id === b.grantId)) throw Error("该授权已撤销，请刷新");
      w.grants = w.grants.filter((g) => g.id !== b.grantId);
    }
    store.save(w);
    return w;
  });
  route("POST", "/workflow-runs/:id/permission", ({ runtime }, c, b) => {
    runtime.permissions!.answer(c.params.id, b.id, b.revision, b.decision);
  });
  route("POST", "/workflows/:id/runs", ({ runtime }, c, b) => runtime.start(c.params.id, b));
  route("GET", "/workflows/:id/runs", ({ store }, c) =>
    page(store.history(c.params.id, JSON.parse(c.url.searchParams.get("filter") || "{}")), c.url),
  );
  const resultProject = (run: Run) =>
    run.project ? config.workspaces.find((p) => p.id === run.project && p.workspaceType !== "remote")?.path : undefined;
  route("GET", "/workflow-runs/:id/files/:key", ({ store }, c) => {
    const r = store.detail(c.params.id);
    if (c.params.key === "main" && c.url.searchParams.has("open")) {
      if (r.state !== "succeeded" || !r.receipt || r.cleanup === "failed" || r.cleanup === "deleting")
        throw Error("成果不可用");
      if (resultFile(r).status !== "已保存") throw Error("成果文件已变更、移动或删除，仍可查看运行时副本。");
      return { path: r.receipt.target };
    }
    const file = checkedResultFile(r, c.params.key, resultProject(r));
    return c.url.searchParams.has("open") ? { path: file.path } : readResultFile(file);
  });
  // 按本次快照清单的序号预览单个材料，不重新读取项目原文件。
  route("GET", "/workflow-runs/:id/materials/:node/:index", ({ store }, c) => {
    const r = store.detail(c.params.id);
    const { node, index } = c.params;
    if (r.cleanup || !/^\d+$/.test(index) || !r.snapshot.materialFiles?.[node]?.files?.[Number(index)])
      throw Error("本次材料不可用");
    return frozenMaterials(r, node)[Number(index)];
  });
  route("GET", "/workflow-runs/:id", ({ store }, c) => {
    const r = store.detail(c.params.id);
    if (r.cleanup === "failed" || r.cleanup === "deleting") throw Error("清理未完成，请重试清理");
    const file = resultFile(r);
    if (!r.resultFiles && r.receipt) r.resultFiles = collectResultFiles(r, resultProject(r));
    return { ...r, fileStatus: file.status, preview: r.preview ?? (file.text ? { text: file.text } : undefined) };
  });
  route("POST", "/workflow-runs/:id/retry-preview", ({ store }, c) => {
    const r = store.detail(c.params.id);
    if (r.state !== "needs_retry" || r.cleanup) throw Error("当前记录无法重试，请刷新");
    return {
      revision: r.revision,
      target: r.target,
      rerun: ordered(r.snapshot.definition)
        .filter(
          (n) =>
            (r.mode !== "step" || r.nodeId === n.id) && !r.attempts.some((a) => a.id === n.id && a.output && !a.error),
        )
        .map((n) => n.name),
      reuse: r.attempts.filter((a) => a.output).map((a) => a.id),
      newer: store.history(r.workflowId).some((x) => x.number > r.number && x.receipt),
    };
  });
  for (const action of ["retry", "confirm", "cancel", "dismiss", "verified", "not-written"])
    route("POST", "/workflow-runs/:id/" + action, ({ runtime }, c, b) =>
      runtime.action(c.params.id, action, b.revision, b.text),
    );
  // storage 是当前账号的跨流程范围，普通工作流 ID 为 UUID。预览令牌不能跨范围使用。
  route("POST", "/workflows/:id/cleanup-preview", async ({ store, cleanups, controller }, c, b) => {
    const flow = c.params.id;
    let rows: Run[];
    const names = new Map<string, string>();
    if (flow === "storage") {
      if (!["older", "trial", "all"].includes(b.range)) throw Error("请选择清理范围");
      const before = Date.now() - 30 * 86400000;
      rows = store
        .all()
        .flatMap((w) => {
          names.set(w.id, (w.active?.definition.name ?? w.definition.name) + " ");
          return store.history(w.id);
        })
        .filter((r) => (b.range === "older" ? !!r.end && r.end < before : b.range !== "trial" || r.mode !== "formal"));
    } else {
      rows = store.history(flow, b.filter as Filter).filter((r) => !b.trial || r.mode !== "formal");
    }
    const eligible = rows.filter(cleanable),
      ids = eligible.map((r) => r.id),
      previewId = randomUUID();
    const totals = await measure(store, eligible, controller.signal);
    if (cleanups.size > 20) cleanups.clear();
    cleanups.set(previewId, {
      flow,
      targets: eligible.map(({ id, workflowId, number }) => ({
        id,
        label: (names.get(workflowId) ?? "") + "#" + number,
      })),
    });
    return { previewId, ids, numbers: eligible.map((r) => r.number), ...totals, protected: rows.length - ids.length };
  });
  route("POST", "/workflows/:id/cleanup", async ({ runtime, cleanups, controller }, c, b) => {
    const item = cleanups.get(b.previewId);
    if (!item || item.flow !== c.params.id) throw Error("请重新预览");
    cleanups.delete(b.previewId);
    let bytes = 0,
      failed = 0,
      count = 0;
    const reasons: string[] = [];
    for (const { id, label } of item.targets) {
      controller.signal.throwIfAborted();
      try {
        bytes += await runtime.clean(id);
        count++;
      } catch (e) {
        failed++;
        const message = e instanceof Error && /[一-龥]/.test(e.message) ? e.message : "文件或会话无法清理";
        reasons.push(label + " " + message);
      }
    }
    return { bytes, failed, reasons, count };
  });
  return async () => {
    await changing;
    await active?.close();
    db.close();
  };
}
