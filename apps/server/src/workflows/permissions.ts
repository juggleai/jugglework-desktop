import { randomUUID } from "node:crypto";
import { sessionPermissionGrantCoversResources } from "@jugglework/types/session-permission-modes";
import type { Attempt, RunDetail, ToolDecision, ToolScope, WorkflowSession } from "@jugglework/types/workflows";
import type { ServerConfig, WorkspaceInfo } from "../types.js";
import { createInteractionResolutionCoordinator } from "../interaction-resolution-coordinator.js";
import {
  createInteractionPermissionCeiling,
  normalizePendingPermissionRequest,
  resolveServerFullAccessPolicy,
} from "../session-permission-broker.js";
import { checkMcpWorkspaceToolPolicy, readMcpWorkspaceToolPolicy } from "../mcp-workspace-tool-policy.js";
import {
  dispatchPermissionReply,
  readInteractionSnapshot,
  pendingPermissionRoots,
  type InteractionWorkspaceOpencodeClient,
  type PendingPermission,
} from "../routes/interactions.js";
import type { WorkflowStore } from "./repository.js";

const day = 86400000;
const same = (a: ToolScope, b: ToolScope) =>
  a.protocol === b.protocol &&
  a.project === b.project &&
  a.action === b.action &&
  JSON.stringify(a.resources) === JSON.stringify(b.resources);
const reusable = (scope: ToolScope) =>
  ["read", "list", "grep", "glob"].includes(scope.action) &&
  scope.resources.length > 0 &&
  scope.resources.every((x) => x.trim() && !/[*?]/.test(x));
function scopeFor(project: string, pending: PendingPermission) {
  const request = normalizePendingPermissionRequest(pending);
  if (!request?.wellFormed) throw Error("无法识别工具权限，请检查项目连接");
  const { protocol, permissionAction, requestedResources, reusableScopeResources } = request;
  const scope: ToolScope = { project, protocol, action: permissionAction, resources: requestedResources };
  // 只在引擎提供的可复用范围内记忆本次精确目标，不保存宽泛的 always 模式。
  const remember =
    reusable(scope) &&
    sessionPermissionGrantCoversResources(
      { protocol, permissionAction, resources: reusableScopeResources },
      { protocol, permissionAction, resources: requestedResources },
    );
  return { scope, remember };
}

/** 按计划设置停止，不进入可重试的错误状态。 */
export class PermissionStop extends Error {}

/** 仅对运行中本机工作流所属的会话树处理授权。 */
export class WorkflowPermissions {
  private waiting = new Map<string, (id: string, revision: number, decision: ToolDecision) => void>();
  constructor(
    private store: WorkflowStore,
    private config: ServerConfig,
    private client: (workspace: WorkspaceInfo) => InteractionWorkspaceOpencodeClient,
    private coordinator = createInteractionResolutionCoordinator(),
  ) {}

  /** 启用、启动和重试时检查 Desktop 统一策略。 */
  check(project?: string) {
    if (!project || !this.config.workspaces.some((w) => w.id === project && w.workspaceType !== "remote"))
      throw Error("使用工具前请选择本机项目");
    if (!resolveServerFullAccessPolicy(this.config))
      throw Error("当前策略禁止工具授权，请在运行设置中选择「不使用工具」");
  }

  /** 校验当前等待请求的标识与修订，迟到点击不能作用到下一条请求。 */
  answer(run: string, id: string, revision: number, decision: ToolDecision) {
    const answer = this.waiting.get(run);
    if (!answer || !["once", "run", "workflow", "reject"].includes(decision)) throw Error("授权请求已失效，请刷新");
    answer(id, revision, decision);
  }

  /** 等待期间暂停步骤预算，原模型请求和会话保持不变。 */
  async turn<T>(
    r: RunDetail,
    a: Attempt,
    session: WorkflowSession,
    parent: AbortSignal,
    budget: number,
    infer: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const project = session.project;
    this.check(project);
    const workspace = this.config.workspaces.find((w) => w.id === project)!;
    const client = this.client(workspace);
    const controller = new AbortController();
    const signal = AbortSignal.any([parent, controller.signal]);
    const ceiling = createInteractionPermissionCeiling(this.config);
    let started = Date.now();
    const timer = () =>
      setTimeout(() => controller.abort(new DOMException("请求超时", "TimeoutError")), Math.max(0, budget));
    let timeout = timer();
    let stopped = false;
    const checkLive = () => {
      signal.throwIfAborted();
      if (stopped) throw Error("本次请求已结束");
      const w = this.store.get(r.workflowId);
      if (w.deleted || w.remoteDeleted) throw Error("工作流已删除");
      return w;
    };
    const auto = (scope: ToolScope, remember: boolean) => {
      const w = checkLive();
      if (
        r.snapshot.binding.toolMode === "full" &&
        w.active?.version === r.version &&
        (w.revokedThrough ?? 0) < r.version
      )
        return "full";
      if (!remember) return;
      if (w.grants?.some((g) => same(g, scope))) return "saved";
      if (
        r.attempts.some((x) => x.decisions?.some((d) => d.result === "sent" && d.decision === "run" && same(d, scope)))
      )
        return "run";
    };
    const ask = async (scope: ToolScope, remember: boolean): Promise<ToolDecision> => {
      if (r.trigger === "scheduled" && r.snapshot.binding.onPermission === "stop")
        throw new PermissionStop("计划遇到未授权操作，本次已停止");
      clearTimeout(timeout);
      budget -= Date.now() - started;
      const request = { ...scope, id: randomUUID(), node: a.id, until: Date.now() + day, reusable: remember };
      r.state = "waiting_permission";
      r.permission = request;
      this.store.record(r);
      try {
        return await new Promise<ToolDecision>((resolve, reject) => {
          const abort = () => reject(signal.reason);
          signal.addEventListener("abort", abort, { once: true });
          timeout = setTimeout(() => controller.abort(Error("授权已过期，请检查工具执行情况后重试")), day);
          this.waiting.set(r.id, (id, revision, decision) => {
            if (
              id !== request.id ||
              r.revision !== revision ||
              Date.now() >= request.until ||
              (!request.reusable && (decision === "workflow" || decision === "run"))
            )
              throw Error("授权范围已变化，请刷新");
            this.waiting.delete(r.id);
            signal.removeEventListener("abort", abort);
            resolve(decision);
          });
        });
      } finally {
        clearTimeout(timeout);
        this.waiting.delete(r.id);
        if (!signal.aborted) {
          started = Date.now();
          timeout = timer();
        }
      }
    };
    const snapshot = () => readInteractionSnapshot(client, session.id, true);
    const checkPolicy = async (pending: PendingPermission, scope: ToolScope) => {
      const policy = await readMcpWorkspaceToolPolicy(this.config, project);
      if (
        !(await ceiling(project, pending)).allowed ||
        !checkMcpWorkspaceToolPolicy({
          toolId: scope.action,
          disabledServerNames: policy.disabledServerNames,
          serverNames: policy.disabledServerNames,
        }).allowed ||
        ["question", "task"].includes(scope.action)
      )
        throw Error("项目策略禁止此工具，请检查项目权限");
    };
    const handle = async (request: PendingPermission) => {
      const { scope, remember } = scopeFor(project, request);
      const automatic = auto(scope, remember);
      if (!automatic) {
        await checkPolicy(request, scope);
        checkLive();
      }
      const decision = automatic ?? (await ask(scope, remember));
      checkLive();
      const pending = (await snapshot()).permissions.find(
        (x) => x.id === request.id && x.sessionID === request.sessionID,
      );
      const fresh = pending && scopeFor(project, pending);
      if (!pending || !fresh || !same(scope, fresh.scope) || fresh.remember !== remember)
        throw Error("授权请求已变化，请检查运行状态");
      if (decision !== "reject") await checkPolicy(pending, scope);
      checkLive();
      if (automatic && auto(scope, remember) !== automatic) return;
      const interaction = {
        workspaceId: project,
        sessionId: pending.sessionID,
        interactionId: pending.id,
        kind: "permission" as const,
      };
      const event: NonNullable<Attempt["decisions"]>[number] = {
        ...scope,
        at: Date.now(),
        decision,
        result: "pending",
      };
      (a.decisions ??= []).push(event);
      this.store.record(r);
      this.coordinator.observePending(interaction);
      const reservation = this.coordinator.reserve({
        ...interaction,
        origin: "local-renderer",
        commandCorrelationId: null,
      });
      try {
        await dispatchPermissionReply(client, pending, decision === "reject" ? "reject" : "allow_once");
        this.coordinator.accept(reservation);
        event.result = "sent";
      } catch {
        this.coordinator.rollback(reservation);
        event.result = "failed";
        throw Error("授权回复失败，请检查项目连接和工具执行情况");
      }
      const w = checkLive();
      if (decision === "workflow" && !w.grants?.some((g) => same(g, scope))) {
        (w.grants ??= []).push({ ...scope, id: randomUUID(), created: Date.now() });
        this.store.save(w);
      }
      delete r.permission;
      r.state = "running";
      this.store.record(r);
      if (decision === "reject") throw Error("已拒绝工具请求，请检查已完成的操作后重试");
    };
    let poll: ReturnType<typeof setTimeout> | undefined;
    let handling: Promise<void> | undefined;
    const scan = async () => {
      try {
        // 无请求时不遍历整个会话树。旧引擎缺少发现接口时回退到完整快照。
        const roots = await pendingPermissionRoots(client, workspace.path);
        if (stopped || signal.aborted) return;
        if (roots && !roots.has(session.id)) {
          poll = setTimeout(scan, 900);
          return;
        }
        const view = await snapshot();
        checkLive();
        if (view.questions.length) throw Error("此步骤需要补充信息，请在步骤说明中提供后重新运行");
        const request = view.permissions[0];
        if (request) {
          handling = handle(request);
          await handling;
          handling = undefined;
        }
        if (!stopped && !signal.aborted) poll = setTimeout(scan, request ? 100 : 900);
      } catch (e) {
        if (!stopped)
          controller.abort(
            e instanceof Error && /[\u4e00-\u9fff]/.test(e.message) ? e : Error("无法核对工具授权，请检查项目连接"),
          );
      }
    };
    poll = setTimeout(scan, 300);
    try {
      const result = await infer(signal);
      if (this.waiting.has(r.id)) throw Error("授权请求已失效，请核对工具执行情况");
      await handling;
      signal.throwIfAborted();
      return result;
    } catch (e) {
      throw signal.aborted ? signal.reason : e;
    } finally {
      stopped = true;
      clearTimeout(poll);
      clearTimeout(timeout);
      controller.abort();
      this.waiting.delete(r.id);
      delete r.permission;
    }
  }
}
