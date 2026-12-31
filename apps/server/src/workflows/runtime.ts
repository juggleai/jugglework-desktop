import { isDeepStrictEqual } from "node:util";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import {
  blocking,
  ordered,
  projectBinding,
  validateDefinition,
  type Model,
  type Attempt,
  type Output,
  type RunInput,
  type RunDetail,
  type Snapshot,
  type Step,
  type Workflow,
} from "@jugglework/types/workflows";
import {
  checkMaterialModel,
  normalizeMaterials,
  prepareMaterials,
  freezeMaterials,
  frozenMaterials,
  describeMaterials,
  collectCopies,
  type Prepared,
} from "./materials.js";
import { collectResultFiles } from "./result-files.js";
import { occurrence } from "./schedule.js";
import { validateAutomationSchedule } from "../automation/validation.js";
import { releaseOutput, type Tools } from "./adapters.js";
import {
  resultFile,
  artifact,
  checkBinding,
  dates,
  deliver,
  destination,
  finishRecoveredDelivery,
  reclaim,
  runFolder,
} from "./files.js";
import type { WorkflowStore } from "./repository.js";

import { PermissionStop, type WorkflowPermissions } from "./permissions.js";

const DAY = 86400000;
const message = (e: unknown) =>
  e instanceof Error && /[\u4e00-\u9fff]/.test(e.message) ? e.message : "读取或保存失败，请检查文件权限及连接";
const done = (r: RunDetail, id: string) =>
  [...r.attempts].reverse().find((a) => a.id === id && a.output && !a.error)?.output;
const sampleText = "周会纪要：小林在周五前整理需求清单，小周负责下周一复核。";
const changed = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
function expectCurrent(w: Workflow) {
  if (w.deleted || w.remoteDeleted) throw Error("工作流已删除");
}
function markEnd(r: RunDetail, state: RunDetail["state"]) {
  r.state = state;
  if (state === "succeeded" && r.receipt) {
    finishRecoveredDelivery(r);
    r.resultFiles = collectResultFiles(r);
  }
  delete r.permission;
  r.end = Date.now();
}
function ensureOpen(r: RunDetail) {
  if (!fs.existsSync(r.folder)) throw Error("原执行目录已移除，请重新运行");
}

/** 工作流调度与运行状态仅由内嵌服务推进。 */
export class Runtime {
  private jobs = new Map<string, { controller: AbortController; job: Promise<void> }>();
  private closed = false;
  private ticking = false;
  private lastCollection = 0;
  constructor(
    private store: WorkflowStore,
    private tools: Tools,
    readonly permissions?: WorkflowPermissions,
  ) {}
  /** 退出时中止尚在等待的外部请求，保持原运行可核对。 */
  async close() {
    this.closed = true;
    for (const j of this.jobs.values()) j.controller.abort();
    await Promise.allSettled([...this.jobs.values()].map((x) => x.job));
  }
  /** 冻结项目与可用模型，按模式校验输入和输出。 */
  async preflight(
    w: Workflow,
    snapshot: Snapshot,
    input?: RunInput,
    frozen?: Record<string, Model>,
    prepared: Prepared = {},
  ) {
    expectCurrent(w);
    const b = snapshot.binding,
      d = snapshot.definition;
    const single = input?.mode === "step";
    if (!single) validateDefinition(d);
    const nodes = single ? d.nodes.filter((n) => n.id === input.nodeId) : ordered(d);
    if (!nodes.length) throw Error("请选择要测试的步骤");
    if (single && input.inputMode === "localOutput" && ["start", "readPR", "readFile"].includes(nodes[0].kind))
      throw Error("读取步骤请使用样本或整条只读试运行");
    const formal = !input || input.mode === "formal",
      real = formal || input?.inputMode === "readOnly";
    if (formal && b.filename === undefined) b.filename = d.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "-") + ".md";
    if (formal && b.toolMode && b.toolMode !== "off") {
      if (!["ask", "full"].includes(b.toolMode) || !this.permissions) throw Error("当前环境不支持工作流工具");
      this.permissions.check(b.project);
    }
    const schedule = !input && b.schedule;
    if (schedule) {
      validateAutomationSchedule(schedule);
      if (schedule.kind === "interval" && schedule.every > 999) throw Error("间隔范围为 1 至 999");
      if (b.ask && !d.nodes.some((n) => n.kind === "readFile" || n.kind === "readPR"))
        throw Error("自动运行前请设置默认材料");
    }
    const catalog = await this.tools.catalog(b.project);
    if (b.days !== undefined && ![0, 7, -1].includes(b.days)) throw Error("统计范围无效");
    const project = b.project ? catalog.projects.find((p) => p.id === b.project) : undefined;
    if (b.project && !project) throw Error("项目已不可用，请重新选择");
    const usesTools = formal && b.toolMode && b.toolMode !== "off";
    if ((frozen || usesTools) && snapshot.projectRoot && snapshot.projectRoot !== project?.path)
      throw Error("项目目录已变化，请检查运行设置并重新启用工作流");
    if (!frozen && (input || usesTools)) snapshot.projectRoot = project?.path;
    const models: Record<string, Model> = {};
    let total = 0,
      sharedTokens = 0;
    const sharedMedia = new Set<string>();
    for (const n of nodes) {
      if (n.kind === "agent") {
        const model = frozen?.[n.id] ?? w.models[n.id] ?? b.defaultModel ?? catalog.defaultModel;
        if (
          !model ||
          !catalog.models.some(
            (m) => m.providerID === model.providerID && m.modelID === model.modelID && m.variant === model.variant,
          )
        )
          throw Error(n.name + "：请先选择可用模型");
        if (
          formal &&
          b.toolMode &&
          b.toolMode !== "off" &&
          catalog.inputs?.some(
            (m) => m.providerID === model.providerID && m.modelID === model.modelID && m.tools === false,
          )
        )
          throw Error(n.name + "：当前模型不支持工具，请更换模型或关闭工具");
        if (b.assistants?.[n.id] && !catalog.agents.includes(b.assistants[n.id]))
          throw Error(n.name + "：请重新选择助手");
        models[n.id] = model;
        const refs = b.materials?.[n.id];
        const shared = !single && !b.isolated?.[n.id];
        try {
          if (!frozen && refs?.length) prepared[n.id] = prepareMaterials(this.store.scope, refs, project?.path);
          const files = snapshot.materialFiles?.[n.id]?.files ?? prepared[n.id] ?? [];
          total += files.reduce((sum, x) => sum + x.bytes, 0);
          if (total > 24 * 1024 * 1024) throw Error("本次材料合计超过 24 MiB，请减少材料");
          if (files.length || (shared && sharedTokens)) {
            if (shared) {
              for (const mime of sharedMedia)
                checkMaterialModel(model, catalog.inputs, [{ name: "", mime, bytes: 0 }], 0);
              for (const f of files) if (f.mime !== "text/plain") sharedMedia.add(f.mime);
            }
            const used = checkMaterialModel(
              model,
              catalog.inputs,
              files,
              (shared ? sharedTokens : 0) + Math.ceil(Buffer.byteLength(n.prompt) / 2),
            );
            if (shared) sharedTokens = used;
          }
        } catch (e) {
          throw Error(n.name + " · " + message(e));
        }
      }
      if (real && n.kind === "readPR") {
        const repo = b[n.rules.platform];
        if (!repo || b.android?.toLowerCase() === b.ios?.toLowerCase()) throw Error("请分别配置 Android 和 iOS 仓库");
        await this.tools.pulls(repo, dates(Date.now(), "UTC").range, AbortSignal.timeout(15000), true);
      }
    }
    if (real) {
      const file = nodes.some((n) => n.kind === "readFile");
      checkBinding(b, project?.path, file && !!(input || schedule || b.file), formal);
      if (b.ask && !file && !nodes.some((n) => n.kind === "readPR") && input && !b.text?.trim())
        throw Error("请填写本次材料");
    }
    if (input?.models && Object.keys(models).some((id) => changed(input.models?.[id], models[id])))
      throw Error("模型已变化，请重新预览");
    if (this.closed) throw Error("账号已切换");
    return models;
  }
  /** 按草稿修订启用，不消费未来的计划。 */
  async activate(id: string, revision: number, expected?: Record<string, Model>, confirmFull = false) {
    const w = this.store.get(id);
    if (w.revision !== revision) throw Error("流程已更新，请重新预览");
    if (!w.definition.nodes.some((n) => n.kind === "agent")) delete w.binding.toolMode;
    if (w.binding.toolMode === "full" && confirmFull !== true) throw Error("请确认此版本使用完全访问");
    const active: Snapshot = {
      definition: validateDefinition(w.definition),
      sharedConversation: true,
      binding: w.binding,
      version: (w.active?.version ?? 0) + 1,
    };
    const models = await this.preflight(w, active);
    if (expected && Object.keys(models).some((id) => changed(expected[id], models[id])))
      throw Error("模型已更新，请重新确认");
    const latest = this.store.get(id);
    expectCurrent(latest);
    if (
      latest.revision !== revision ||
      changed(latest.models, w.models) ||
      latest.active?.version !== w.active?.version
    )
      throw Error("流程已更新，请重新预览");
    const plan = active.binding.schedule;
    if (changed(latest.active?.binding.schedule, plan) || latest.paused) {
      latest.planRevision++;
      latest.nextAt = plan ? occurrence(plan, Date.now()) : null;
      if (plan && !latest.nextAt) throw Error("请设置未来的执行时间");
    }
    latest.providers = Object.fromEntries(Object.entries(models).map(([id, m]) => [id, m.providerID]));
    latest.definition = active.definition;
    latest.binding = active.binding;
    latest.active = active;
    latest.paused = false;
    latest.pending = active.definition;
    latest.updated = Date.now();
    this.store.save(latest);
    return latest;
  }
  /** 仅更新本机计划。恢复和修改使用已启用的配置，不发布其他草稿或重新授权。 */
  async updatePlan(
    id: string,
    request: {
      action: "create" | "pause" | "resume" | "edit" | "remove";
      confirmFull?: boolean;
      baseRevision: number;
      version: number;
      planRevision: number;
      schedule?: Workflow["binding"]["schedule"];
    },
  ) {
    const { action, baseRevision, version, planRevision } = request;
    const read = () => {
      const w = this.store.get(id);
      expectCurrent(w);
      if (
        !w.active ||
        (action === "create" ? !!w.active.binding.schedule : !w.active.binding.schedule) ||
        w.revision !== baseRevision ||
        w.active.version !== version ||
        w.planRevision !== planRevision
      )
        throw Error("计划已更新，请刷新后重试");
      return w;
    };
    const w = read();
    const active = w.active!;
    const original = active.binding.schedule;
    const setting = action === "edit" || action === "create";
    let plan = original;
    if (setting) {
      if (
        action === "create" &&
        active.binding.toolMode === "full" &&
        version > (w.revokedThrough ?? 0) &&
        request.confirmFull !== true
      )
        throw Error("请确认定时运行使用完全访问");
      plan = validateAutomationSchedule(request.schedule ?? undefined);
    } else if (action === "pause") {
      if (w.paused || !w.nextAt) throw Error("计划已暂停或结束，请刷新");
    } else if (action === "resume") {
      if (!w.paused) throw Error("计划未暂停，请刷新");
    } else if (action !== "remove") throw Error("未知的计划操作");

    const paused = action === "pause" || (action === "edit" && !!w.paused);
    if (action === "resume" || (setting && !paused)) {
      active.binding.schedule = plan;
      this.checkScheduledConversation(active);
      const models = await this.preflight(w, active);
      if (Object.entries(models).some(([key, m]) => m.providerID !== w.providers?.[key]))
        throw Error("模型提供方已改变，请在编排中重新确认并启用");
    }
    const latest = read();
    const next = action === "remove" || action === "pause" || !plan ? null : occurrence(plan, Date.now());
    if (!next && (setting || action === "resume")) throw Error("请设置未来的执行时间");
    if (setting || action === "remove") {
      const schedule = action === "remove" ? null : plan;
      // 另行编辑过的触发草稿不随改时被覆盖。移除时明确同时关闭草稿计划。
      if (!schedule || isDeepStrictEqual(latest.binding.schedule ?? null, original ?? null))
        latest.binding.schedule = schedule;
      latest.active!.binding.schedule = schedule;
    }
    latest.nextAt = paused ? null : next;
    latest.paused = paused;
    latest.planRevision++;
    latest.revision++;
    this.store.save(latest);
    return { paused, nextAt: latest.nextAt };
  }
  private checkScheduledConversation(snapshot: Snapshot) {
    if (
      !snapshot.sharedConversation &&
      snapshot.definition.nodes.filter((n) => n.kind === "agent" && !snapshot.binding.isolated?.[n.id]).length > 1
    )
      throw Error("本次计划已暂停，请确认共享对话的发送范围后重新启用");
  }
  /** 创建或返回同一请求的原记录。等预检通过后再分配独立目录。 */
  async start(id: string, input: RunInput, due?: number) {
    const w = this.store.get(id);
    expectCurrent(w);
    if (!input.requestId || !["formal", "trial", "step"].includes(input.mode)) throw Error("运行请求无效");
    const prior = this.store.requested(id, input.requestId);
    if (prior) return prior;
    if (input.bindingRevision !== undefined && input.bindingRevision !== w.revision)
      throw Error("本机设置已变化，请重新预览");
    if (input.inputMode && !(["readOnly", "sample", "localOutput"] as string[]).includes(input.inputMode))
      throw Error("输入模式无效");
    const formal = input.mode === "formal";
    if (
      (formal && (input.inputMode || input.nodeId || input.sourceId)) ||
      (input.mode === "step" && input.inputMode === "readOnly") ||
      (input.mode !== "step" && input.inputMode === "localOutput")
    )
      throw Error("运行模式不匹配");
    if (input.mode === "step" && !input.nodeId) throw Error("请选择一个步骤");
    const snapshot: Snapshot = structuredClone(
      formal ? w.active! : { definition: w.definition, binding: w.binding, version: 0 },
    );
    if (!snapshot || (formal ? input.version !== snapshot.version : input.draftRevision !== w.revision))
      throw Error("版本已变化，请重新确认");
    if (input.mode === "step" && input.inputMode === "localOutput") {
      const previous = this.store.detail(input.sourceId ?? "");
      const edges = snapshot.definition.edges.filter((e) => e.to === input.nodeId);
      if (
        previous.workflowId !== id ||
        previous.state !== "succeeded" ||
        previous.cleanup ||
        previous.mode === "step" ||
        !edges.length ||
        edges.some((e) => !done(previous, e.from)) ||
        JSON.stringify(previous.snapshot.definition.edges.filter((e) => e.to === input.nodeId)) !==
          JSON.stringify(edges)
      )
        throw Error("所选输出与步骤输入不匹配，请改用样本");
    }
    if (input.inputs && (formal || input.inputMode === "readOnly")) {
      const { project, file, folder, filename, android, ios, text, days } = input.inputs;
      const old = snapshot.binding;
      snapshot.binding = {
        ...(project === undefined ? old : projectBinding(old, project)),
        ...Object.fromEntries(
          Object.entries({ project, file, folder, filename, android, ios, text, days }).filter(
            ([, v]) => v !== undefined,
          ),
        ),
      };
    }
    snapshot.binding.toolMode = formal ? w.active?.binding.toolMode : "off";
    if (
      formal &&
      w.active?.binding.toolMode &&
      w.active.binding.toolMode !== "off" &&
      snapshot.binding.project !== w.active.binding.project
    )
      throw Error("工具权限限于已启用的项目，请在运行设置中更改项目后重新启用");
    // 执行快照不保留其他项目的材料和目录。
    delete snapshot.binding.projects;
    if (!due && input.materials !== undefined) snapshot.binding.materials = input.materials;
    else if (!formal && input.inputMode !== "readOnly") delete snapshot.binding.materials;
    normalizeMaterials(
      snapshot.binding,
      new Set(
        snapshot.definition.nodes
          .filter((n) => n.kind === "agent" && (!input.nodeId || input.nodeId === n.id))
          .map((n) => n.id),
      ),
    );
    const prepared: Prepared = {};
    let scheduled = due;
    let originalZone: string | undefined;
    if (input.catchupId) {
      const source = this.store.detail(input.catchupId);
      if (source.workflowId !== id || source.state !== "skipped" || !source.scheduled || !formal)
        throw Error("无法补跑");
      scheduled = source.scheduled;
      originalZone = source.zone;
    }
    const b = snapshot.binding;
    if (snapshot.definition.nodes.some((n) => n.kind === "readFile" || n.kind === "readPR")) {
      delete b.text;
      delete b.ask;
    }
    const zone = originalZone ?? b.schedule?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const { day, range } = dates(scheduled ?? Date.now(), zone, b.days);
    const runId = randomUUID();
    const folder = runFolder(id, runId, !formal);
    let target: string | undefined;
    let models: Record<string, Model> = {},
      error = due && Date.now() - due > 600000 ? "已错过计划时间" : "",
      pause = false;
    if (!error && this.store.overview(w).blockingRun) error = "上次仍在运行";
    if (!error)
      try {
        if (due) this.checkScheduledConversation(snapshot);
        models = await this.preflight(w, snapshot, input, undefined, prepared);
        if (due && Object.entries(models).some(([key, m]) => m.providerID !== w.providers?.[key]))
          throw Error("模型提供方已改变，请重新确认");
        if (formal) target = destination(b, day, folder);
      } catch (e) {
        if (!due) throw e;
        error = message(e);
        pause = true;
      }
    if (this.closed) throw Error("账号已切换");
    const current = this.store.get(id);
    expectCurrent(current);
    const duplicate = this.store.requested(id, input.requestId);
    if (duplicate) return duplicate;
    if (
      current.active?.version !== w.active?.version ||
      (!formal && current.revision !== w.revision) ||
      changed(w.models, current.models)
    )
      throw Error("版本或模型已更新，请重新确认");
    const busy = this.store.overview(current).blockingRun;
    if (busy) {
      if (!due) return busy;
      error = "上次仍在运行";
    }
    if (due) {
      if (!b.schedule || current.paused || current.planRevision !== w.planRevision || current.consumed === due)
        throw Error("计划已更新");
      current.consumed = due;
      current.nextAt = occurrence(b.schedule, due);
      current.paused = pause;
    }
    delete snapshot.binding.materials;
    if (!error) describeMaterials(snapshot, prepared);
    const r: RunDetail = {
      id: runId,
      revision: 0,
      workflowId: id,
      number: ++current.counter,
      requestId: input.requestId,
      mode: input.mode,
      inputMode: formal ? undefined : (input.inputMode ?? "sample"),
      nodeId: input.nodeId,
      sourceId: input.sourceId,
      scheduled,
      trigger: due ? "scheduled" : scheduled ? "catchup" : "manual",
      start: Date.now(),
      state: error ? "skipped" : "queued",
      version: snapshot.version,
      project: b.project,
      name: snapshot.definition.name,
      folder,
      zone,
      range: snapshot.definition.nodes.some((n) => n.kind === "readPR") ? range : undefined,
      snapshot,
      models,
      sessions: {},
      attempts: [],
    };
    if (error) {
      r.error = error;
      markEnd(r, "skipped");
    } else if (formal) r.target = target;
    this.store.record(r, current);
    if (!error) {
      try {
        freezeMaterials(r, prepared);
      } catch (e) {
        r.error = "无法保存材料快照，请检查磁盘空间和文件权限";
        markEnd(r, "stopped");
        this.store.record(r);
        return r;
      }
      this.launch(r);
    }
    return r;
  }
  private launch(r: RunDetail) {
    const controller = new AbortController();
    const job = this.execute(r, controller.signal)
      .catch(() => {
        /* 下次启动通过持久化意图核对未完成操作 */
      })
      .finally(() => this.jobs.delete(r.id));
    this.jobs.set(r.id, { controller, job });
  }
  /** 在推理前持久化会话归属与待核对标记，防止中断后复用失败对话。 */
  private async sessionForAttempt(r: RunDetail, a: Attempt, signal: AbortSignal, enableTools: boolean) {
    const { binding } = r.snapshot;
    const sessions = r.sessions;
    const independent = !sessions || r.mode === "step" || binding.isolated?.[a.id];
    a.context = independent ? "independent" : "shared";
    if (!sessions) return; // 旧运行沿用一次性会话。
    if (sessions.independent) {
      await this.tools.release(sessions.independent);
      delete sessions.independent;
      this.store.record(r);
    }
    const previous = independent ? undefined : sessions.main;
    if (previous?.pending) await this.tools.rewind(previous, signal);
    signal.throwIfAborted();
    const current = previous ?? (await this.tools.openSession(sessions.main?.project ?? binding.project, enableTools));
    if (independent) sessions.independent = current;
    else {
      sessions.main = current;
      current.pending = true;
    }
    this.store.record(r);
    return current;
  }

  private async execute(r: RunDetail, signal: AbortSignal) {
    const save = () => this.store.record(r);
    const { definition: d, binding: b } = r.snapshot;
    const nodes = ordered(d).filter((n) => r.mode !== "step" || n.id === r.nodeId);
    const sample = r.inputMode === "sample";
    const processNode = async (n: Step) => {
      if (done(r, n.id)) return;
      signal.throwIfAborted();
      const previous = d.edges.filter((e) => e.to === n.id);
      const inputs = previous.map((e) => done(r, e.from)).filter((x): x is Output => !!x);
      let upstream: Output = inputs[0] ?? { text: sample ? sampleText : "" };
      if (r.mode === "step" && r.inputMode === "localOutput") {
        const prior = this.store.detail(r.sourceId ?? "");
        if (
          prior.workflowId !== r.workflowId ||
          prior.cleanup ||
          !previous.length ||
          previous.some((e) => !done(prior, e.from))
        )
          throw Error("原输入不可用，请改用样本");
        inputs.push(...previous.map((e) => done(prior, e.from)!));
        upstream = inputs[0];
      }
      if (n.kind === "agent" && n.rules.output === "release" && !upstream.sources) {
        const items = inputs.flatMap((x) => x.items ?? []);
        if (sample && !items.length) items.push(...sampleItems("android"), ...sampleItems("ios"));
        upstream = { text: "", sources: Object.fromEntries(items.map((x) => [x.repoId + "#" + x.number, x])) };
      }
      for (let retry = 0; ; retry++) {
        const a: Attempt = {
          id: n.id,
          n: r.attempts.filter((a) => a.id === n.id).length + 1,
          start: Date.now(),
          files: [],
          input: upstream,
        };
        r.attempts.push(a);
        try {
          artifact(r, a, "input", upstream, save);
          let output: Output = upstream;
          let checkpoint: string | undefined;
          if (n.kind === "start")
            output = {
              text: sample
                ? sampleText
                : d.nodes.some((x) => x.kind === "readFile" || x.kind === "readPR")
                  ? ""
                  : (b.text ?? ""),
            };
          if (n.kind === "readFile") {
            const text = sample
              ? sampleText
              : new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(b.file!));
            if (!text.trim()) throw Error("文件没有正文");
            output = { text };
          }
          if (n.kind === "readPR") {
            const p = n.rules.platform;
            output = {
              text: "",
              items: sample
                ? sampleItems(p)
                : await this.tools.pulls(b[p]!, r.range!, AbortSignal.any([signal, AbortSignal.timeout(60000)])),
            };
          }
          if (n.kind === "agent") {
            if (upstream.sources && !Object.keys(upstream.sources).length)
              output = { text: "本期没有合并记录", sources: {} };
            else {
              const release = n.rules.output === "release";
              const platforms = release
                ? Object.fromEntries(
                    Object.keys(upstream.sources ?? {}).map((k) => [
                      k,
                      upstream.sources![k].repoId === (sample ? "example/android" : b.android) ? "android" : "ios",
                    ]),
                  )
                : undefined;
              const enableTools = r.mode === "formal" && (b.toolMode === "ask" || b.toolMode === "full");
              const system =
                n.prompt +
                (release
                  ? '\n只返回 JSON {"sections":[{"text":"正文，不含链接","platforms":["android"],"sourceIds":["仓库#编号"]}]}。platforms 仅 android 或 ios，来源须来自输入索引。'
                  : "\n只返回非空 Markdown 正文。" +
                    (enableTools
                      ? "如已生成文件，用 [文件名](<项目内相对路径>) 列出实际成果，包括视频。不要虚构文件。"
                      : "")) +
                (retry ? "\n上次格式错误，严格修正输出。" : "");
              const budget = n.rules.timeoutSeconds * 1000;
              const started = Date.now();
              const deadline = AbortSignal.any([signal, AbortSignal.timeout(budget)]);
              const materials = frozenMaterials(r, n.id);
              const current = await this.sessionForAttempt(r, a, deadline, enableTools);
              const infer = (turn: AbortSignal) =>
                this.tools.infer(
                  r.models[n.id],
                  system,
                  platforms ? { ...upstream, platforms } : upstream,
                  turn,
                  b.assistants?.[n.id],
                  b.project,
                  current,
                  materials,
                  enableTools,
                );
              if (enableTools && (!current || !this.permissions)) throw Error("无法核对工具权限，请重新运行");
              const reply = enableTools
                ? await this.permissions!.turn(r, a, current!, signal, budget - (Date.now() - started), infer)
                : await infer(deadline);
              if (!enableTools) deadline.throwIfAborted();
              if (reply.tools?.length) a.tools = reply.tools;
              if (enableTools && reply.written?.length) a.written = reply.written;
              if (a.context === "shared") {
                if (!reply.messageID) throw Error("无法确认对话位置，请重试");
                checkpoint = reply.messageID;
              }
              a.model = reply.model;
              a.tokens = reply.tokens;
              a.cost = reply.cost;
              signal.throwIfAborted();
              artifact(r, a, "response", reply.text, save);
              if (!reply.text.trim()) throw Error("输出格式不正确");
              output = release
                ? releaseOutput(reply.text, upstream.sources!, sample ? "example/android" : b.android!)
                : { text: reply.text };
            }
          }
          if (n.kind === "check" && upstream.sections)
            output = releaseOutput(
              JSON.stringify({ sections: upstream.sections }),
              upstream.sources!,
              sample ? "example/android" : b.android!,
            );
          if (n.kind === "review" && r.mode === "formal") {
            r.preview = upstream;
            r.reviewAt ??= Date.now();
            r.state = "waiting_review";
            save();
            return;
          }
          if (n.kind === "end" || r.mode === "step") r.preview = output;
          if (n.kind === "end" && r.mode === "formal") {
            signal.throwIfAborted();
            while (!deliver(r, save)) {
              r.target = destination(b, dates(r.scheduled ?? r.start, r.zone).day, r.folder);
              if (r.reviewAt) {
                const review = nodes.find((n) => n.kind === "review")!;
                const old = [...r.attempts].reverse().find((x) => x.id === review.id)!;
                delete old.output;
                delete old.end;
                r.state = "waiting_review";
                a.error = "目标重名，请重新确认";
                a.end = Date.now();
                save();
                return;
              }
            }
          }
          artifact(r, a, "output", output, save);
          if (checkpoint && r.sessions?.main) {
            r.sessions.main.checkpoint = checkpoint;
            delete r.sessions.main.pending;
          }
          a.output = output;
          a.end = Date.now();
          save();
          return;
        } catch (e) {
          a.end = Date.now();
          a.error = (e as Error).name === "TimeoutError" ? "请求超时" : message(e);
          save();
          if (
            !signal.aborted &&
            retry === 0 &&
            n.kind === "agent" &&
            a.error === "输出格式不正确" &&
            (!b.toolMode || b.toolMode === "off") &&
            n.rules.formatRetries
          )
            continue;
          if (e instanceof PermissionStop) throw e;
          throw Error(a.error);
        }
      }
    };
    try {
      r.state = "running";
      save();
      for (const n of nodes) {
        if (n.kind === "readPR") {
          if (nodes.find((x) => x.kind === "readPR") !== n) continue;
          const results = await Promise.allSettled(nodes.filter((x) => x.kind === "readPR").map(processNode));
          const failed = results.find((x) => x.status === "rejected");
          if (failed) throw failed.reason;
        } else await processNode(n);
        if ((r.state as string) === "waiting_review") return;
      }
      if (r.mode === "formal" && !r.receipt) throw Error("未能确认文件已保存");
      markEnd(r, "succeeded");
    } catch (e) {
      if (e instanceof PermissionStop) {
        r.error = e.message;
        markEnd(r, "stopped");
      } else if (r.receipt) markEnd(r, "succeeded");
      else if (r.intent) r.state = "verifying_delivery";
      else if (signal.aborted && !this.closed) markEnd(r, "stopped");
      else {
        r.error = this.closed ? "应用已退出，等待重试" : message(e);
        r.state = "needs_retry";
        if (this.store.get(r.workflowId).remoteDeleted) markEnd(r, "dismissed");
      }
    }
    save();
  }

  /** 按原运行和修订确认、停止、重试或核对交付。 */
  async action(id: string, action: string, revision: number, text?: string) {
    const r = this.store.detail(id);
    if (r.revision !== revision || r.cleanup) throw Error("运行已更新，请重新查看");
    const w = this.store.get(r.workflowId);
    if (action === "cancel" && ["queued", "running", "waiting_permission", "waiting_review"].includes(r.state)) {
      const job = this.jobs.get(id);
      if (job) {
        r.state = "stopping";
        this.store.record(r);
        job.controller.abort();
        await job.job;
        return this.store.detail(id);
      }
      markEnd(r, "stopped");
    } else if (action === "dismiss" && r.state === "needs_retry") {
      markEnd(r, "dismissed");
    } else if (action === "retry" && r.state === "needs_retry") {
      expectCurrent(w);
      ensureOpen(r);
      if (this.store.overview(w).blockingRun) throw Error("已有运行正在进行");
      const file = r.snapshot.definition.nodes.find((n) => n.kind === "readFile");
      const original = file && done(r, file.id);
      await this.preflight(
        w,
        r.snapshot,
        { mode: r.mode, inputMode: r.inputMode, nodeId: r.nodeId, requestId: r.requestId },
        r.models,
      );
      if (
        original &&
        (r.mode === "formal" || r.inputMode === "readOnly") &&
        (!r.snapshot.binding.file ||
          new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(r.snapshot.binding.file)) !== original.text)
      )
        throw Error("原输入文件已变化，请新建运行");
      const current = this.store.get(w.id);
      expectCurrent(current);
      if (this.store.detail(id).revision !== revision || this.store.overview(current).blockingRun)
        throw Error("运行已更新");
      for (const a of r.attempts)
        if (a.output && a.files.some((f) => !fs.existsSync(r.folder + "/" + f)))
          throw Error("中间文件已移除，请重新运行");
      for (const node of Object.keys(r.snapshot.materialFiles ?? {})) frozenMaterials(r, node);
      r.retried = Date.now();
      delete r.error;
      r.state = "queued";
    } else if (action === "confirm" && r.state === "waiting_review") {
      if (Date.now() >= r.reviewAt! + DAY) {
        markEnd(r, "expired");
      } else {
        ensureOpen(r);
        const a = [...r.attempts]
          .reverse()
          .find((x) => x.id === r.snapshot.definition.nodes.find((n) => n.kind === "review")!.id)!;
        if (!r.preview || !text?.trim()) throw Error("正文不能为空");
        if (r.preview.sources && text !== r.preview.text) {
          if (!r.preview.sections) throw Error("没有合并记录，无法更改来源");
          const original = r.preview.text.split("\n"),
            lines = text.split("\n");
          const sections = r.preview.sections.map((s, i) => {
            const suffix = original[i].slice(2 + s.text.length);
            if (!lines[i]?.startsWith("- ") || !lines[i]?.endsWith(suffix)) throw Error("请保留每项的平台和来源链接");
            return { ...s, text: lines[i].slice(2, -suffix.length) };
          });
          if (lines.length !== sections.length) throw Error("请保留来源条数");
          r.preview = releaseOutput(JSON.stringify({ sections }), r.preview.sources, r.snapshot.binding.android!);
          if (r.preview.text !== text) throw Error("请核对来源与正文");
        }
        r.preview.text = text;
        a.output = r.preview;
        a.end = Date.now();
        r.state = "queued";
      }
    } else if (r.state === "verifying_delivery" && r.intent) {
      const intent = r.intent;
      if (action === "verified") {
        if (!fs.existsSync(intent.target)) throw Error("未找到目标文件，请核对后选择“确认未写入”");
        const bytes = fs.statSync(intent.target).size;
        r.receipt = { target: intent.target, digest: intent.digest, bytes, finishedAt: Date.now() };
        if (resultFile(r).status !== "已保存") throw Error("文件与原正文不一致");
        markEnd(r, "succeeded");
      } else if (action === "not-written" && !fs.existsSync(intent.target)) {
        if (fs.existsSync(intent.temp)) throw Error("请先核对并移走临时文件");
        // 旧记录可能包含保存步骤的输出。确认未写入后，这些输出不能作为已交付的凭据。
        const end = r.snapshot.definition.nodes.find((n) => n.kind === "end");
        for (const a of r.attempts) {
          if (a.id !== end?.id) continue;
          delete a.output;
          a.error ??= "已确认未写入";
          a.end ??= Date.now();
        }
        delete r.intent;
        if (w.remoteDeleted) markEnd(r, "stopped");
        else r.state = "queued";
      } else throw Error("请先核对原目标");
    } else throw Error("当前状态不支持该操作");
    this.store.record(r);
    if (r.state === "queued") this.launch(r);
    return r;
  }
  /** 仅回收终态记录。失败保留原清单与状态，支持再次清理。 */
  async clean(id: string, expire = false) {
    const r = this.store.detail(id);
    if (r.cleanup === "deleting" || blocking.includes(r.state) || r.state === "needs_retry" || this.jobs.has(id))
      throw Error("仍有待处理操作");
    r.cleanup = "deleting";
    this.store.record(r);
    try {
      for (const key of ["independent", "main"] as const) {
        const session = r.sessions?.[key];
        if (session) {
          await this.tools.release(session);
          delete r.sessions![key];
          this.store.record(r);
        }
      }
      const bytes = reclaim(r, true);
      if (expire) {
        r.cleanup = "reclaimed";
        delete r.preview;
        delete r.snapshot.binding.text;
        delete r.snapshot.materialFiles;
        for (const a of r.attempts) {
          delete a.decisions;
          delete a.tools;
          delete a.written;
          delete a.input;
          delete a.output;
        }
        this.store.record(r);
      } else this.store.forget(r);
      return bytes;
    } catch (e) {
      r.cleanup = "failed";
      this.store.record(r);
      throw e;
    }
  }
  /** 恢复未完成运行，按原计划时区消费最近一次到期时刻。 */
  async tick(recover = false) {
    if (this.closed || this.ticking) return;
    this.ticking = true;
    try {
      if (Date.now() - this.lastCollection > 3600000) {
        this.lastCollection = Date.now();
        try {
          collectCopies(this.store);
        } catch {
          /* 材料目录暂不可访问时，下次继续回收。 */
        }
      }
      for (const w of this.store.all()) {
        if (this.closed) return;
        for (const row of this.store.history(w.id)) {
          if (this.jobs.has(row.id)) {
            if (w.remoteDeleted && row.state === "waiting_permission")
              await this.action(row.id, "cancel", row.revision);
            continue;
          }
          if (row.state === "waiting_review" && row.reviewAt! + DAY <= Date.now()) {
            const r = this.store.detail(row.id);
            markEnd(r, "expired");
            this.store.record(r);
          } else if (recover && row.cleanup === "deleting") {
            const r = this.store.detail(row.id);
            r.cleanup = "failed";
            this.store.record(r);
          } else if (recover && ["queued", "running", "waiting_permission", "stopping"].includes(row.state)) {
            const r = this.store.detail(row.id);
            if (r.receipt) markEnd(r, "succeeded");
            else if (r.intent) r.state = "verifying_delivery";
            else if (row.state === "stopping" || w.remoteDeleted) markEnd(r, "stopped");
            else if (row.state === "queued") {
              this.launch(r);
              continue;
            } else {
              delete r.permission;
              r.error = "执行中断，请确认后重试";
              r.state = "needs_retry";
            }
            this.store.record(r);
          } else if (row.end && !row.cleanup && row.end + 30 * DAY <= Date.now()) {
            try {
              await this.clean(row.id, true);
            } catch {
              /* 清理失败已登记，等待用户重试 */
            }
          }
        }
        const plan = w.active?.binding.schedule;
        if (!plan || !w.nextAt || w.paused || w.deleted || w.remoteDeleted || w.nextAt > Date.now()) continue;
        // 清理历史或恢复会话期间，用户可能已经改时或暂停并恢复。
        if (this.store.get(w.id).planRevision !== w.planRevision) continue;
        const due = occurrence(plan, Date.now(), true) ?? w.nextAt;
        await this.start(
          w.id,
          { mode: "formal", version: w.active!.version, requestId: "plan:" + w.planRevision + ":" + due },
          due,
        ).catch(() => {});
      }
    } finally {
      this.ticking = false;
    }
  }
}
function sampleItems(platform: string) {
  const repoId = "example/" + platform;
  return [
    {
      repoId,
      number: 1,
      title: "优化搜索体验",
      summary: "搜索结果支持按日期筛选",
      mergedAt: "2026-01-01T00:00:00Z",
      url: "https://github.com/" + repoId + "/pull/1",
    },
  ];
}
