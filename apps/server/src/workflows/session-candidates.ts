import type { AutomationSchedule } from "@jugglework/types/automation";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import type { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import {
  connectSteps,
  workflowTemplates,
  validateDefinition,
  type Binding,
  type Model,
  type SessionWorkflow,
  type Workflow,
  type MaterialRef,
} from "@jugglework/types/workflows";
import type { WorkspaceInfo } from "../types.js";
import type { Tools } from "./adapters.js";
import type { WorkflowStore } from "./repository.js";
import { sessionPlan } from "./session-plan.js";
import { validateAutomationSchedule } from "../automation/validation.js";
import { checkBinding, inside } from "./files.js";
import { normalizeMaterials, pasteMaterial, previewMaterial } from "./materials.js";
import { definitionFromPlan, safe } from "./proposals.js";

type Source = { project: string; session: string };
type Entry = { data: string };
type Attachment = { id: string; name: string; url: string };

const sameModel = (a: Model, b?: Model) => a.providerID === b?.providerID && a.modelID === b.modelID;
const agentsOf = (d: SessionWorkflow["definition"]) => d.nodes.filter((n) => n.kind === "agent");
const templates = workflowTemplates.map(({ key, definition, description, askForText }) => ({
  key,
  name: definition.name,
  description,
  askForText,
  source: definition.nodes.some((n) => n.kind === "readFile") ? "markdown" : "text",
  agents: agentsOf(definition).map((n) => ({ name: n.name, prompt: n.prompt, outputName: n.rules.outputName })),
}));

function lookup(store: WorkflowStore, source: Source, id: string) {
  const row = store.db.get<Entry>(
    "SELECT data FROM workflow_candidate WHERE scope=? AND project=? AND session=? AND id=?",
    [store.scope, source.project, source.session, id],
  );
  if (!row) throw Error("本机没有这份工作流方案，请在原项目重新生成。");
  return JSON.parse(row.data) as SessionWorkflow;
}
function write(store: WorkflowStore, source: Source, item: SessionWorkflow) {
  store.db.run("INSERT OR REPLACE INTO workflow_candidate VALUES(?,?,?,?,?)", [
    store.scope,
    item.id,
    source.project,
    source.session,
    JSON.stringify(item),
  ]);
}
function local(root: string, value: string) {
  const p = path.resolve(root, value);
  if (
    !inside(root, p) ||
    path
      .relative(root, p)
      .split(path.sep)
      .some((part) => part.startsWith("."))
  )
    throw Error("请选择当前项目内的可见文件");
  return p;
}
function material(store: WorkflowStore, root: string, files: Attachment[], ref: string): MaterialRef {
  const part = files.find((f) => f.id === ref);
  if (part?.url.startsWith("data:")) {
    const match = /^data:[^,]*;base64,/.exec(part.url);
    if (!match) throw Error("请重新添加附件");
    return pasteMaterial(store.scope, part.name, part.url.slice(match[0].length));
  }
  const value = part ? fileURLToPath(part.url) : ref;
  // 输入栏上传的文件在会话收件箱，复制选中的材料后不再依赖聊天历史。
  if (part && inside(path.join(root, ".opencode/jugglework/inbox/chat-attachments"), value)) {
    previewMaterial(store.scope, { kind: "file", path: value }, root);
    return pasteMaterial(store.scope, part.name, fs.readFileSync(value).toString("base64"));
  }
  const target = local(root, value);
  return previewMaterial(store.scope, { kind: "file", path: target }, root, false, true).ref;
}

/** 只采集发起工具调用的项目模型和用户附件，聊天正文由当前模型在原会话内理解。 */
async function sessionSource(
  client: ReturnType<typeof createOpencodeClient>,
  sessionID: string,
  messageId: string,
  refs?: string[],
) {
  const files: Attachment[] = [];
  let model: Model | undefined;
  let before: string | undefined;
  for (let page = 0; page < 8; page++) {
    const res = await client.session.messages({ sessionID, limit: 64, before });
    if (!res.data) throw Error("无法读取当前项目会话");
    for (const { info, parts } of res.data) {
      if (info.sessionID !== sessionID) continue;
      if (info.role === "assistant" && info.id === messageId)
        model = { providerID: info.providerID, modelID: info.modelID, variant: info.variant };
      if (info.role !== "user") continue;
      for (const p of parts)
        if (p.type === "file" && p.filename && /^(data:|file:)/.test(p.url) && files.length < 100)
          files.push({ id: p.id, name: path.basename(p.filename), url: p.url });
    }
    if (model && refs?.every((ref) => files.some((file) => file.id === ref))) break;
    const cursor = res.response.headers.get("x-next-cursor");
    if (!cursor || cursor === before || !res.data.length || files.length >= 100) break;
    before = cursor;
  }
  if (!model) throw Error("未找到发起请求的项目会话消息，请重试。");
  return { model, files };
}

/** 生成本地候选。客户端工具没有保存草稿、授权、启用或执行的能力。 */
export async function proposeSessionWorkflow(
  store: WorkflowStore,
  tools: Tools,
  project: WorkspaceInfo,
  client: ReturnType<typeof createOpencodeClient>,
  session: string,
  messageId: string,
  raw: unknown,
  signal: AbortSignal,
) {
  const source = { project: project.id, session };
  const p = raw === undefined ? undefined : sessionPlan.parse(raw);
  const refs = p ? [...(p.file ? [p.file] : []), ...(p.materials ?? []).map((m) => m.ref)] : undefined;
  const { model, files } = await sessionSource(client, session, messageId, refs);
  signal.throwIfAborted();
  if (!p)
    return {
      templates,
      attachments: files.map(({ id, name }) => ({ id, name })),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  safe(p);
  const old = p.previous ? lookup(store, source, p.previous) : undefined;
  if (old?.next) throw Error("已有更新，请基于最新方案继续修改");
  const template = templates.find((t) => t.key === p.template);
  const sourceKind =
    p.source ??
    template?.source ??
    (old?.definition.nodes.some((n) => n.kind === "readFile")
      ? "markdown"
      : old?.definition.nodes.some((n) => n.kind === "readPR")
        ? "release"
        : "text");
  const attachment = files.find((f) => f.id === p.file);
  const fixedMarkdown =
    sourceKind === "markdown" &&
    attachment &&
    /\.(md|markdown)$/i.test(attachment.name) &&
    (attachment.url.startsWith("data:") || attachment.url.includes("/.opencode/jugglework/inbox/chat-attachments/"));
  const input = fixedMarkdown ? "text" : sourceKind;
  const retained =
    old && agentsOf(old.definition).map((n) => ({ name: n.name, prompt: n.prompt, outputName: n.rules.outputName }));
  const definition = definitionFromPlan({
    name: p.name,
    source: input,
    agents: p.agents ?? template?.agents ?? retained,
    check: p.check ?? old?.definition.nodes.some((n) => n.kind === "check") ?? false,
    review: p.review ?? old?.definition.nodes.some((n) => n.kind === "review") ?? false,
  });
  if (old) {
    // 同一任务沿用节点标识，新增任务不能误用已启用版本的单独模型。
    const previous = agentsOf(old.definition);
    for (const node of agentsOf(definition)) {
      const index = previous.findIndex((candidate) => candidate.name === node.name);
      node.id = index < 0 ? "g" + randomUUID() : previous.splice(index, 1)[0].id;
    }
    definition.edges = connectSteps(definition.nodes);
    validateDefinition(definition);
  }
  if (JSON.stringify(definition).includes(JSON.stringify(project.path).slice(1, -1)))
    throw Error("请把本机路径放在材料或保存设置中");
  const catalog = await tools.catalog(project.id);
  signal.throwIfAborted();
  const available = (m?: Model) => catalog.models.find((t) => sameModel(t, m) && t.variant === m?.variant);
  const selected =
    available(model) ??
    catalog.models.find((t) => sameModel(t, model)) ??
    available(catalog.defaultModel) ??
    catalog.models[0];
  const info = catalog.inputs?.find((item) => sameModel(item, selected));
  const agents = agentsOf(definition);
  const b: Binding = {
    project: project.id,
    defaultModel: selected,
    toolMode: p.disableTools || info?.tools === false ? "off" : (old?.binding.toolMode ?? "full"),
    filename: p.filename ?? old?.binding.filename ?? p.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "-") + ".md",
    schedule:
      p.schedule === undefined
        ? old?.binding.schedule
        : p.schedule
          ? validateAutomationSchedule({
              ...p.schedule,
              version: 1,
              timezone: p.schedule.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
            } as AutomationSchedule)
          : null,
  };
  const missing: string[] = [];
  if (!selected) missing.push("选择可用模型");
  if (p.folder) {
    const folder = local(project.path, p.folder);
    if (fs.existsSync(folder)) b.folder = folder;
    else missing.push("选择已存在的保存目录");
  } else if (p.folder === undefined) b.folder = old?.binding.folder;
  checkBinding(b, project.path, false, true);
  if (input === "markdown") {
    if (p.file) {
      const part = files.find((f) => f.id === p.file);
      try {
        b.file = local(project.path, part ? fileURLToPath(part.url) : p.file);
        checkBinding(b, project.path, true, false);
      } catch {
        delete b.file;
        missing.push("选择 Markdown 文件");
      }
    } else b.file = old?.binding.file;
    if (b.schedule && !b.file && !missing.includes("选择 Markdown 文件")) missing.push("选择 Markdown 文件");
  } else if (input === "release") {
    b.android = p.android ?? old?.binding.android;
    b.ios = p.ios ?? old?.binding.ios;
    b.days = p.days ?? old?.binding.days ?? 0;
    if (!b.android || !b.ios) missing.push("配置两个仓库");
  } else {
    b.text = p.text ?? old?.binding.text;
    b.ask = fixedMarkdown ? false : (p.ask ?? old?.binding.ask ?? (!b.text && !!template?.askForText));
    if (b.schedule && b.ask) missing.push("设置定时运行的默认输入");
  }
  b.materials = {};
  if (!p.materials && old) {
    const previous = agentsOf(old.definition);
    for (const n of agents) {
      const prior = previous.find((a) => a.id === n.id);
      const refs = prior && old.binding.materials?.[prior.id];
      if (refs) b.materials[n.id] = refs;
    }
  }
  const references = p.materials?.slice() ?? [];
  if (fixedMarkdown && !references.some((ref) => ref.step === 1 && ref.ref === attachment.id))
    references.push({ step: 1, ref: attachment.id });
  for (const item of references) {
    const n = agents[item.step - 1];
    if (!n) throw Error("材料指定的步骤不存在");
    try {
      const ref = material(store, project.path, files, item.ref);
      (b.materials[n.id] ??= []).push(
        ref.kind === "folder" ? { ...ref, filter: item.filter, period: item.period, recursive: item.recursive } : ref,
      );
    } catch {
      missing.push(n.name + " · 请重新选择" + (files.find((f) => f.id === item.ref)?.name ?? path.basename(item.ref)));
    }
  }
  normalizeMaterials(b, new Set(agents.map((n) => n.id)));
  const item: SessionWorkflow = {
    id: randomUUID(),
    definition,
    binding: b,
    description: p.description,
    missing,
    projectName: project.name,
    modelName: info?.modelName ?? selected?.modelID,
    baseId: old?.saved ?? old?.baseId,
    baseRevision: old?.revision ?? old?.baseRevision,
    change: p.change,
  };
  store.db.transaction(() => {
    if (old) write(store, source, { ...old, next: item.id });
    write(store, source, item);
  });
  return {
    proposalId: item.id,
    name: p.name,
    toolMode: b.toolMode,
    steps: definition.nodes.map((n) => n.name),
    missing,
  };
}

/** 查询卡片时合并最新草稿及执行状态。历史对话不复制运行快照。 */
export function sessionCandidate(store: WorkflowStore, source: Source, id: string) {
  const item = lookup(store, source, id);
  const saved = item.saved ? store.find(item.saved) : undefined;
  const flow = saved && !saved.deleted && !saved.remoteDeleted ? saved : undefined;
  const row =
    flow &&
    store.db.get<Entry>(
      "SELECT data FROM workflow_run WHERE scope=? AND flow=? AND number>? AND json_extract(data,'$.cleanup') IS NULL ORDER BY number DESC LIMIT 1",
      [store.scope, flow.id, item.afterRun ?? 0],
    );
  const latest = row && JSON.parse(row.data);
  return {
    item,
    flow: flow && {
      name: flow.definition.name,
      revision: flow.revision,
      active: !!flow.active,
      changed:
        !!flow.active &&
        (JSON.stringify(flow.active.definition) !== JSON.stringify(flow.definition) ||
          JSON.stringify(flow.active.binding) !== JSON.stringify(flow.binding)),
    },
    latest: latest && { id: latest.id, state: latest.state, mode: latest.mode },
  };
}

/** 保存会话方案为草稿，重复操作返回原草稿，已启用的快照和执行计划保持原状。 */
export function saveSessionCandidate(
  store: WorkflowStore,
  source: Source,
  id: string,
  edit: Pick<SessionWorkflow, "definition" | "binding"> | undefined,
  copy: boolean,
  project: WorkspaceInfo,
  copyName: (s: WorkflowStore, n: string) => string,
) {
  const item = lookup(store, source, id);
  if (item.next) throw Error("已有更新，请使用最新的工作流卡片");
  const saved = item.saved ? store.find(item.saved) : undefined;
  if (saved && !saved.deleted && !saved.remoteDeleted) return sessionCandidate(store, source, id);
  const definition = validateDefinition(edit?.definition ?? item.definition);
  const b = edit?.binding ?? item.binding;
  safe([definition, b.text]);
  if (item.binding.toolMode === "off") b.toolMode = "off";
  if (b.project !== project.id) throw Error("请在原项目中保存工作流");
  if (b.schedule) b.schedule = validateAutomationSchedule(b.schedule);
  checkBinding(b, project.path, !!b.file, true);
  const ids = new Set(agentsOf(definition).map((n) => n.id));
  normalizeMaterials(b, ids);
  for (const list of Object.values(b.materials ?? {}))
    for (const ref of list) previewMaterial(store.scope, ref, project.path, false, true);
  const existing = !item.saved && !copy && item.baseId ? store.get(item.baseId) : undefined;
  if (existing && (existing.revision !== item.baseRevision || existing.deleted || existing.remoteDeleted))
    throw Error("草稿已变化，请打开最新版本或另存为新工作流。");
  if (!existing) definition.name = copyName(store, definition.name);
  const flow: Workflow = existing
    ? { ...existing }
    : { id: randomUUID(), definition, binding: b, revision: 0, updated: 0, models: {}, planRevision: 0, counter: 0 };
  flow.definition = definition;
  flow.binding = b;
  delete flow.positions;
  if (existing) {
    // 保留已启用版本的绑定，草稿只继承标识未变的节点设置。
    const original = existing;
    if (original.binding.project !== b.project) throw Error("项目已切换，请另存为新工作流");
    if (b.toolMode !== "off") b.toolMode = original.binding.toolMode;
    b.onPermission = original.binding.onPermission;
    b.projects = original.binding.projects;
    const previous = agentsOf(original.definition);
    for (const node of agentsOf(definition)) {
      const prior = previous.find((a) => a.id === node.id);
      if (!prior) continue;
      if (original.binding.isolated?.[prior.id]) (b.isolated ??= {})[node.id] = true;
      const assistant = original.binding.assistants?.[prior.id];
      if (assistant) (b.assistants ??= {})[node.id] = assistant;
    }
  }
  flow.revision++;
  flow.updated = Date.now();
  store.save(flow, () =>
    write(store, source, {
      ...item,
      definition,
      binding: b,
      saved: flow.id,
      revision: flow.revision,
      afterRun: flow.counter,
    }),
  );
  return sessionCandidate(store, source, id);
}
