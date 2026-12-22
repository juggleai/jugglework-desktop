import { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  connectSteps,
  encodeWorkflow,
  ordered,
  strictJSON,
  workflowNode,
  workflowEdge,
  agentRules,
  validateDefinition,
  type Definition,
  type Operation,
  type Step,
  type Suggestion,
  type Workflow,
  type Model,
} from "@jugglework/types/workflows";
import type { WorkflowStore } from "./repository.js";
import type { Tools } from "./adapters.js";

type Source = { runId: string; nodeId: string; attempt: number; runRevision: number };
type Request = {
  intent: "edit" | "optimize" | "repair";
  scope: "workflow" | "segment" | "node";
  nodeIds: string[];
  baseRevision: number;
  instruction: string;
  source?: Source;
};
type Proposal = {
  id: string;
  wf: string;
  request: Request;
  payload: unknown;
  model: Model;
  items?: Suggestion[];
  created: number;
};
const field = z.string().trim().min(1);
const operation = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("insert"), node: workflowNode }),
  z.strictObject({ op: z.literal("remove"), id: field }),
  z.strictObject({ op: z.literal("rename"), id: field, name: field }),
  z.strictObject({ op: z.enum(["connect", "disconnect"]), edge: workflowEdge }),
  z.strictObject({ op: z.literal("setPrompt"), id: field, prompt: z.string().min(1) }),
  z.strictObject({ op: z.literal("setRules"), id: field, rules: agentRules }),
]);
const suggestions = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id: field,
        reason: field,
        depends: z.array(field).optional(),
        conflicts: z.array(field).optional(),
        operations: z.array(operation).min(1).max(256),
      }),
    )
    .max(20),
});
const generation = z.strictObject({
  name: field,
  source: z.enum(["text", "markdown", "release"]),
  agents: z
    .array(z.strictObject({ name: field, prompt: field, outputName: field }))
    .min(1)
    .max(62),
  check: z.boolean(),
  review: z.boolean(),
});
const system =
  '只返回 JSON {"items":[{"id":"1","reason":"修改原因和验证建议","operations":[]}]}。无建议时 items 为空。operations 只允许 {op:"setPrompt",id,prompt}、{op:"rename",id,name}、{op:"setRules",id,rules}、{op:"insert",node}、{op:"remove",id}、{op:"connect"或"disconnect",edge:{from,out,to,in}}。insert 必须包含完整节点，修改顺序时明确断开和重连。agent 规则 timeoutSeconds 60、300 或 600，formatRetries 0 或 1，output text 或 release，outputName 非空。不得修改外部节点、添加工具、路径、凭据、删除确认和来源检查。局部修改只操作所给节点和内部连线，边界自动连接。节点改写只能返回一个 setPrompt。';
const privateText =
  /-----BEGIN .*PRIVATE KEY-----|\b(?:sk-|ghp_|github_pat_|xox[baprs]-)[a-zA-Z0-9_-]{12,}|\b(?:bearer|api[_-]?key|password|token)\s*[:= ]\s*\S{6,}/i;
/** 避免凭据写入候选或可分享的工作流定义。 */
export function safe(payload: unknown) {
  if (privateText.test(JSON.stringify(payload))) throw Error("内容中可能含有凭据，请移除后重试");
}
function selected(d: Definition, q: Request) {
  const all = ordered(d);
  if (q.scope === "workflow") return all;
  const nodes = all.filter((n) => q.nodeIds.includes(n.id));
  if (q.scope === "node") {
    if (nodes.length !== 1 || nodes[0].kind !== "agent") throw Error("请选择一个 AI 步骤");
  } else {
    if (
      nodes.length < 2 ||
      nodes.some((n) => n.kind === "start" || n.kind === "end") ||
      !nodes.some((n) => n.kind === "agent")
    )
      throw Error("请至少选择两个相连步骤，包含一个 AI 步骤");
    const required = all.slice(all.indexOf(nodes[0]), all.indexOf(nodes.at(-1)!) + 1);
    if (nodes.some((n) => n.kind === "readPR"))
      required.push(
        ...all.filter((n) => n.kind === "readPR"),
        all.find((n) => n.kind === "agent")!,
      );
    const missing = required.filter((n) => !nodes.includes(n));
    if (missing.length) throw Error("请补选：" + [...new Set(missing.map((n) => n.name))].join("、"));
  }
  return nodes;
}
const sameEdge = (a: Definition["edges"][number], b: Definition["edges"][number]) =>
  a.from === b.from && a.to === b.to && a.in === b.in && a.out === b.out;
function patch(w: Workflow, q: Request, operations: Operation[]) {
  const d = structuredClone(w.definition);
  const region = selected(d, q);
  const ids = new Set(region.map((n) => n.id));
  if (q.scope === "node" && (operations.length !== 1 || operations[0].op !== "setPrompt"))
    throw Error("仅允许改写当前步骤的任务要求");
  const limited = q.scope === "segment";
  const incoming = d.edges.filter((e) => !ids.has(e.from) && ids.has(e.to));
  const outgoing = d.edges.filter((e) => ids.has(e.from) && !ids.has(e.to));
  if (limited) d.edges = d.edges.filter((e) => !incoming.includes(e) && !outgoing.includes(e));
  for (const op of operations) {
    if (op.op === "insert") {
      if (
        (op.node.kind !== "agent" && !(q.scope === "workflow" && ["check", "review"].includes(op.node.kind))) ||
        ids.has(op.node.id) ||
        w.models[op.node.id] ||
        w.binding.isolated?.[op.node.id] ||
        w.binding.assistants?.[op.node.id]
      )
        throw Error("不允许插入该步骤");
      d.nodes.push(op.node);
      ids.add(op.node.id);
    } else if (op.op === "connect" || op.op === "disconnect") {
      if (!ids.has(op.edge.from) || !ids.has(op.edge.to)) throw Error("超出选择范围");
      if (op.op === "connect") d.edges.push(op.edge);
      else d.edges = d.edges.filter((e) => !sameEdge(e, op.edge));
    } else if ("id" in op) {
      const n = d.nodes.find((n) => n.id === op.id);
      if (!n || !ids.has(n.id)) throw Error("超出选择范围");
      if (op.op === "rename") n.name = op.name;
      else if (n.kind !== "agent") throw Error("不能修改读取、检查或交付规则");
      else if (op.op === "setPrompt") n.prompt = op.prompt;
      else if (op.op === "setRules") Object.assign(n, { rules: op.rules });
      else if (op.op === "remove") {
        if ([w.binding, ...Object.values(w.binding.projects ?? {})].some((b) => b.materials?.[n.id]?.length))
          throw Error("已绑定材料的步骤需手动移除");
        if (w.binding.isolated?.[n.id]) throw Error("独立执行的步骤需手动移除");
        if (q.intent === "optimize") {
          const other = region.find(
            (x) =>
              x.kind === "agent" &&
              x.id !== n.id &&
              d.edges.some((e) => (e.from === n.id && e.to === x.id) || (e.from === x.id && e.to === n.id)),
          );
          if (
            !other ||
            other.kind !== "agent" ||
            w.binding.isolated?.[other.id] ||
            JSON.stringify(w.models[n.id]) !== JSON.stringify(w.models[other.id]) ||
            w.binding.assistants?.[n.id] !== w.binding.assistants?.[other.id] ||
            other.rules.timeoutSeconds !== n.rules.timeoutSeconds ||
            other.rules.formatRetries !== n.rules.formatRetries
          )
            throw Error("无法合并不同执行设置的步骤");
        }
        d.nodes = d.nodes.filter((x) => x !== n);
        d.edges = d.edges.filter((e) => e.from !== n.id && e.to !== n.id);
      } else throw Error("无效操作");
    } else throw Error("不支持的修改");
  }
  if (limited) {
    const remaining = d.nodes.filter((n) => ids.has(n.id));
    const first = remaining.filter((n) => !d.edges.some((e) => e.to === n.id));
    const last = remaining.filter((n) => !d.edges.some((e) => e.from === n.id));
    if (last.length !== 1) throw Error("选区出口不匹配");
    for (const e of incoming) {
      const entry = first.length === 1 ? first[0] : first.find((n) => n.id === e.to);
      if (!entry) throw Error("选区入口不匹配");
      d.edges.push({ ...e, to: entry.id });
    }
    for (const e of outgoing) d.edges.push({ ...e, from: last[0].id });
  }
  return validateDefinition(d);
}

/** 建议只在当前账号的编辑上下文短暂保存。 */
export class Proposals {
  private drafts = new Map<string, Proposal>();
  constructor(
    private store: WorkflowStore,
    private tools: Tools,
  ) {}
  private evidence(w: Workflow, s: Source) {
    const r = this.store.detail(s.runId);
    const a = r.attempts.find((x) => x.id === s.nodeId && x.n === s.attempt);
    const n = r.snapshot.definition.nodes.find((n) => n.id === s.nodeId);
    if (
      w.deleted ||
      w.remoteDeleted ||
      r.workflowId !== w.id ||
      r.revision !== s.runRevision ||
      r.state !== "needs_retry" ||
      r.cleanup ||
      !a?.error ||
      !n
    )
      throw Error("故障已更新，请刷新");
    if (!/格式/.test(a.error)) throw Error(/超时|稍后/.test(a.error) ? "请按原范围重试" : "请检查模型、来源或本机配置");
    const inputs = (d: Definition) => d.edges.filter((e) => e.to === n.id);
    if (
      JSON.stringify(n) !== JSON.stringify(w.definition.nodes.find((x) => x.id === n.id)) ||
      JSON.stringify(inputs(w.definition)) !== JSON.stringify(inputs(r.snapshot.definition))
    )
      throw Error("当前步骤与失败版本不同，请手动检查");
    return { kind: "format", attempt: a.n, node: n, ports: inputs(w.definition).map((e) => e.in), delivered: false };
  }
  /** 本地生成待发送预览，尚不请求模型。 */
  async prepare(w: Workflow, q: Request) {
    if (q.baseRevision !== w.revision || w.deleted || w.remoteDeleted) throw Error("流程已更新，请重新预览");
    if (!["edit", "optimize", "repair"].includes(q.intent) || !["node", "segment", "workflow"].includes(q.scope))
      throw Error("请选择修改范围");
    if (q.intent === "repair") {
      if (!q.source) throw Error("请选择失败步骤");
      q.scope = "node";
      q.nodeIds = [q.source.nodeId];
    }
    if (q.intent === "edit" && !q.instruction?.trim()) throw Error("请填写调整要求");
    const d = validateDefinition(w.definition),
      region = selected(d, q),
      ids = new Set(region.map((n) => n.id));
    const payload =
      q.intent === "repair"
        ? this.evidence(w, q.source!)
        : q.scope === "node"
          ? { prompt: (region[0] as Extract<Step, { kind: "agent" }>).prompt, instruction: q.instruction }
          : q.scope === "segment"
            ? {
                nodes: region,
                edges: d.edges.filter((e) => ids.has(e.from) && ids.has(e.to)),
                boundary: d.edges
                  .filter((e) => ids.has(e.from) !== ids.has(e.to))
                  .map((e) => ({ in: e.in, out: e.out })),
                instruction: q.instruction,
              }
            : {
                definition: d,
                instruction: q.intent === "optimize" ? "检查重复步骤、无效传递和容易遗漏的要求" : q.instruction,
              };
    safe(payload);
    const catalog = await this.tools.catalog(w.binding.project);
    const model = catalog.defaultModel;
    if (
      q.intent === "optimize" &&
      region.some(
        (n) =>
          n.kind === "agent" &&
          !catalog.models.some(
            (m) =>
              m.providerID === (w.models[n.id] ?? w.binding.defaultModel ?? model)?.providerID &&
              m.modelID === (w.models[n.id] ?? w.binding.defaultModel ?? model)?.modelID,
          ),
      )
    )
      throw Error("请先检查各步骤的模型");
    if (!catalog.models.some((m) => m.providerID === model?.providerID && m.modelID === model?.modelID))
      throw Error("请先设置可用的默认模型");
    if (!model) throw Error("请先在 Desktop 设置默认模型");
    for (const [key, p] of this.drafts) if (Date.now() - p.created > 15 * 60000) this.drafts.delete(key);
    const id = randomUUID();
    this.drafts.set(id, { wf: w.id, id, model, request: q, payload, created: Date.now() });
    return { proposalId: id, model, payload };
  }
  private checked(w: Workflow, id: string) {
    const p = this.drafts.get(id);
    if (
      !p ||
      p.wf !== w.id ||
      p.request.baseRevision !== w.revision ||
      w.deleted ||
      w.remoteDeleted ||
      Date.now() - p.created > 15 * 60000
    )
      throw Error("流程已更新，请重新预览");
    if (this.tools.preferred && JSON.stringify(this.tools.preferred()) !== JSON.stringify(p.model))
      throw Error("模型已变化，请重新确认");
    if (p.request.source) this.evidence(w, p.request.source);
    return p;
  }
  /** 生成后仍按原范围验证，拒绝多余操作。 */
  async generate(w: Workflow, id: string, signal: AbortSignal) {
    const p = this.checked(w, id);
    if (JSON.stringify((await this.tools.catalog(w.binding.project)).defaultModel) !== JSON.stringify(p.model))
      throw Error("模型已变化，请重新确认");
    const reply = await this.tools.infer(
      p.model,
      system + (p.request.scope === "node" ? ' 当前为节点改写，id 固定用 "current"。' : ""),
      p.payload,
      AbortSignal.any([signal, AbortSignal.timeout(120000)]),
      undefined,
      w.binding.project,
    );
    signal.throwIfAborted();
    this.checked(this.store.get(w.id), id);
    const parsed = suggestions.safeParse(
      strictJSON(reply.text.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/g, "")),
    );
    if (!parsed.success) throw Error("建议格式错误，请重新生成");
    const { items } = parsed.data;
    if (new Set(items.map((x) => x.id)).size !== items.length || (p.request.scope === "node" && items.length > 1))
      throw Error("建议格式错误，请重新生成");
    safe(items);
    for (const item of items) {
      if (
        [...(item.depends ?? []), ...(item.conflicts ?? [])].some(
          (id) => id === item.id || !items.some((i) => i.id === id),
        )
      )
        throw Error("建议之间的关系无效，请重新生成");
      if (p.request.scope === "node" && (item.operations.length !== 1 || item.operations[0].op !== "setPrompt"))
        throw Error("仅允许改写当前步骤的任务要求");
      if (p.request.scope === "node")
        for (const op of item.operations) if ("id" in op && op.id === "current") op.id = p.request.nodeIds[0];
    }
    p.items = items;
    return items;
  }
  /** 只应用用户选择的建议，不信任前端回传的图。 */
  preview(w: Workflow, id: string, selectedIds: string[], editedPrompt?: string) {
    const p = this.checked(w, id);
    const chosen = p.items?.filter((x) => selectedIds.includes(x.id)) ?? [];
    if (
      !chosen.length ||
      chosen.length !== selectedIds.length ||
      chosen.some(
        (x) => x.depends?.some((k) => !selectedIds.includes(k)) || x.conflicts?.some((k) => selectedIds.includes(k)),
      )
    )
      throw Error("请检查建议的依赖与冲突");
    const ops = structuredClone(chosen.flatMap((x) => x.operations));
    const keys = ops.map((op) => ("id" in op ? op.id + ":" + op.op : JSON.stringify(op)));
    if (new Set(keys).size !== keys.length) throw Error("多条建议修改同一字段，请选择其中一条");
    if (editedPrompt !== undefined) {
      if (p.request.scope !== "node" || ops.length !== 1 || ops[0].op !== "setPrompt") throw Error("无法修改此建议");
      ops[0].prompt = editedPrompt;
    }
    const result = patch(w, p.request, ops);
    if (encodeWorkflow(result) === encodeWorkflow(w.definition)) throw Error("内容未变化");
    return result;
  }
  /** 取消或应用后丢弃候选内容。 */
  discard(id: string) {
    this.drafts.delete(id);
  }
}
/** 让模型只规划步骤与任务，端口和固定规则由本机构造。 */
export async function generateWorkflow(tools: Tools, instruction: string, model: Model, signal: AbortSignal) {
  if (!instruction.trim() || instruction.length > 16000) throw Error("请填写希望得到的结果");
  safe(instruction);
  const current = (await tools.catalog()).defaultModel;
  if (!current || JSON.stringify(current) !== JSON.stringify(model)) throw Error("请先确认 Desktop 默认模型");
  const result = await tools.infer(
    current,
    '根据目标设计工作流。仅返回 JSON {"name":"名称","source":"text","agents":[{"name":"步骤名","prompt":"独立的具体任务要求","outputName":"结果名"}],"check":false,"review":false}。source 可用 text、markdown 或 release（仅 Android 和 iOS 双端 PR）。check 只适用于 release。仅用户要求才启用人工确认 review。不要添加不支持的工具。',
    instruction,
    AbortSignal.any([signal, AbortSignal.timeout(120000)]),
  );
  signal.throwIfAborted();
  if (tools.preferred && JSON.stringify(tools.preferred()) !== JSON.stringify(current))
    throw Error("模型已变化，请重新确认");
  return definitionFromPlan(strictJSON(result.text.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/g, "")));
}

/** 会话技能和目标生成共用节点约束、凭据检查及连线规则。 */
export function definitionFromPlan(input: unknown) {
  const parsed = generation.safeParse(input);
  if (!parsed.success) throw Error("生成的工作流格式无效，请重新生成");
  const plan = parsed.data;
  safe(plan);
  if (plan.check && plan.source !== "release") throw Error("只有双端合并记录支持来源校验");
  const nodes: Step[] = [{ id: "s", kind: "start", name: "开始", rules: {} }];
  const dual = plan.source === "release";
  if (dual)
    for (const platform of ["android", "ios"] as const)
      nodes.push({
        id: platform,
        kind: "readPR",
        name: "读取 " + platform + " 合并记录",
        rules: { platform, mergedOnly: true },
      });
  if (plan.source === "markdown")
    nodes.push({ id: "f", kind: "readFile", name: "读取文件", rules: { format: "markdown" } });
  plan.agents.forEach((a, i) =>
    nodes.push({
      id: "g" + i,
      kind: "agent",
      name: a.name,
      prompt: a.prompt,
      rules: { outputName: a.outputName, output: dual ? "release" : "text", timeoutSeconds: 300, formatRetries: 1 },
    }),
  );
  if (dual && plan.check)
    nodes.push({ id: "check", kind: "check", name: "核对来源", rules: { match: "platformAndSource" } });
  if (plan.review) nodes.push({ id: "review", kind: "review", name: "人工确认", rules: { expiresHours: 24 } });
  nodes.push({ id: "e", kind: "end", name: "保存结果", rules: { format: "markdown", onConflict: "suffix" } });
  return validateDefinition({ name: plan.name, nodes, edges: connectSteps(nodes) });
}
