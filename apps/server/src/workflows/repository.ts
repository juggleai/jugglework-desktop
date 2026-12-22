import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AutomationSqlite } from "../automation/sqlite.js";
import {
  blocking,
  type Attempt,
  type Definition,
  type Workflow,
  type Run,
  type RunDetail,
  type Overview,
} from "@jugglework/types/workflows";

type Row = { data: string };

// 表单会写出显式默认值。只在比较时补齐，保留原始草稿和已启用的运行快照。
function comparableBinding(b: Workflow["binding"]) {
  return {
    ...b,
    schedule: b.schedule ?? null,
    ask: b.ask ?? false,
    text: b.text ?? "",
    days: b.days ?? 0,
    folder: b.folder ?? "",
    toolMode: b.toolMode ?? "off",
    onPermission: b.onPermission ?? "wait",
    assistants: Object.fromEntries(Object.entries(b.assistants ?? {}).filter(([, name]) => name)),
  };
}

function requiredInputs(w: Workflow): Overview["requiredInputs"] {
  const fields: Overview["requiredInputs"] = [];
  const version = w.active ?? w,
    b = version.binding;
  for (const n of version.definition.nodes) {
    const add = (id: string, label: string, type: string, resolved: boolean, required = true) =>
      fields.push({
        id,
        label,
        type,
        required,
        sourceNodeId: n.id,
        resolved,
        reason: required && !resolved ? "请配置" + label : undefined,
      });
    if (n.kind === "start") {
      add("project", "项目", "project", !!b.project, false);
      if (!version.definition.nodes.some((s) => s.kind === "readFile" || s.kind === "readPR"))
        add("text", "本次输入", "text", !!b.text, !!b.ask);
    }
    if (n.kind === "readFile") add("file", "Markdown 文件", "file", !!b.file);
    if (n.kind === "readPR") {
      add(n.rules.platform, n.rules.platform + " 仓库", "repository", !!b[n.rules.platform]);
      if (n.rules.platform === "android") add("days", "统计范围", "period", true);
    }
    if (n.kind === "agent")
      add("model:" + n.id, n.name + "的模型", "model", !!w.models[n.id] || !!b.defaultModel || !!w.providers?.[n.id]);
    if (n.kind === "end") add("folder", "保存位置", "target", b.filename === undefined || !!b.filename.trim());
  }
  return fields;
}
const read = <T>(r: Row): T => JSON.parse(r.data);
export type Filter = {
  state?: string;
  mode?: string;
  version?: string;
  project?: string;
  trigger?: string;
  before?: number;
  after?: number;
  ids?: string[];
};

/** 初始化本机表。运行索引与大体积步骤输出分开读取。 */
export function migrate(db: AutomationSqlite) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS workflow(scope TEXT,id TEXT,data TEXT,updated INTEGER,PRIMARY KEY(scope,id));
 CREATE TABLE IF NOT EXISTS workflow_candidate(scope TEXT,id TEXT,project TEXT,session TEXT,data TEXT,PRIMARY KEY(scope,id));
 CREATE TABLE IF NOT EXISTS workflow_binding(scope TEXT,id TEXT,data TEXT,PRIMARY KEY(scope,id));
 CREATE TABLE IF NOT EXISTS workflow_version(scope TEXT,id TEXT,version INTEGER,data TEXT,PRIMARY KEY(scope,id,version));
 CREATE TABLE IF NOT EXISTS workflow_run(scope TEXT,id TEXT,flow TEXT,number INTEGER,request TEXT,data TEXT,snapshot TEXT,PRIMARY KEY(scope,id),UNIQUE(scope,flow,request));
 CREATE INDEX IF NOT EXISTS workflow_history ON workflow_run(scope,flow,number DESC);
 CREATE TABLE IF NOT EXISTS workflow_step_run(scope TEXT,run TEXT,node TEXT,attempt INTEGER,data TEXT,PRIMARY KEY(scope,run,node,attempt));`);
}

/** 按服务、组织与账号隔离的本机工作流仓储。 */
export class WorkflowStore {
  constructor(
    readonly db: AutomationSqlite,
    readonly scope: string,
  ) {}
  /** 创建未启用草稿。文本模板可要求每次填写输入，副本不继承本机资源。 */
  create(definition: Definition, id: string = randomUUID(), askForText = false) {
    const w: Workflow = {
      id,
      definition,
      binding: askForText ? { ask: true } : {},
      models: {},
      revision: 1,
      counter: 0,
      planRevision: 0,
      updated: Date.now(),
    };
    this.save(w);
    return w;
  }
  /** 读取当前主体的定义和模型偏好。 */
  get(id: string): Workflow {
    const w = this.find(id);
    if (!w) throw Error("工作流不存在，请刷新");
    return w;
  }
  /** 会话卡片可能晚于草稿删除，按 ID 查询避免加载无关定义。 */
  find(id: string): Workflow | undefined {
    const row = this.db.get<Row>("SELECT data FROM workflow WHERE scope=? AND id=?", [this.scope, id]);
    if (!row) return undefined;
    const models = this.db.get<Row>("SELECT data FROM workflow_binding WHERE scope=? AND id=?", [this.scope, id]);
    return { ...read<Workflow>(row), models: models ? read<Workflow["models"]>(models) : {} };
  }
  /** 按编辑时间读取本机工作流。 */
  all() {
    return this.db
      .all<Row & { models: string | null }>(
        "SELECT w.data, b.data AS models FROM workflow w LEFT JOIN workflow_binding b ON b.scope=w.scope AND b.id=w.id WHERE w.scope=? ORDER BY w.updated DESC",
        [this.scope],
      )
      .map((row) => ({
        ...read<Workflow>(row),
        models: row.models ? (JSON.parse(row.models) as Workflow["models"]) : {},
      }));
  }
  /** 原子保存草稿、计划游标、同步队列及偏好。 */
  save(w: Workflow, afterWrite?: () => void) {
    this.db.transaction(() => {
      this.write(w);
      this.prune(w);
      afterWrite?.();
    });
  }
  private prune(w: Workflow) {
    this.db.run(
      `DELETE FROM workflow_version WHERE scope=? AND id=? AND version<>?
        AND version NOT IN (SELECT COALESCE(json_extract(data,'$.version'),0) FROM workflow_run WHERE scope=? AND flow=?)`,
      [this.scope, w.id, w.deleted ? 0 : (w.active?.version ?? 0), this.scope, w.id],
    );
    if (!w.deleted || w.pending || w.sending || w.remote) return;
    const key = [this.scope, w.id];
    if (this.db.get("SELECT 1 FROM workflow_run WHERE scope=? AND flow=? LIMIT 1", key)) return;
    this.db.run("DELETE FROM workflow_binding WHERE scope=? AND id=?", key);
    this.db.run("DELETE FROM workflow WHERE scope=? AND id=?", key);
  }
  private write(w: Workflow) {
    const { models, ...data } = w;
    this.db.run("INSERT OR REPLACE INTO workflow VALUES(?,?,?,?)", [this.scope, w.id, JSON.stringify(data), w.updated]);
    this.db.run("INSERT OR REPLACE INTO workflow_binding VALUES(?,?,?)", [this.scope, w.id, JSON.stringify(models)]);
    if (w.active)
      this.db.run("INSERT OR IGNORE INTO workflow_version VALUES(?,?,?,?)", [
        this.scope,
        w.id,
        w.active.version,
        JSON.stringify(w.active),
      ]);
  }
  /** 以运行编号倒序列出符合条件的摘要。 */
  history(flow: string, filter: Filter = {}) {
    const { before, after, ids } = filter;
    return this.db
      .all<Row>("SELECT data FROM workflow_run WHERE scope=? AND flow=? ORDER BY number DESC", [this.scope, flow])
      .map(read<Run>)
      .filter(
        (r) =>
          (!ids || ids.includes(r.id)) &&
          (!before || r.start < before) &&
          (!after || r.start >= after) &&
          (["state", "mode", "version", "project", "trigger"] as const).every(
            (k) => !filter[k] || String(r[k]) === filter[k],
          ),
      );
  }
  /** 比较已启用的定义和运行设置，忽略画布位置、同步进度和草稿修订号。 */
  hasDraftChanges(w: Workflow) {
    return (
      !!w.active &&
      (!isDeepStrictEqual(w.active.definition, w.definition) ||
        !isDeepStrictEqual(comparableBinding(w.active.binding), comparableBinding(w.binding)))
    );
  }
  /** 按正式登记顺序分别选择最近一次尝试和最近成功成果。 */
  overview(w: Workflow): Overview {
    const history = this.history(w.id),
      formal = history.filter((r) => r.mode === "formal" && (!r.cleanup || r.cleanup === "reclaimed"));
    const a = w.active;
    return {
      blockingRun: history.find((r) => blocking.includes(r.state)),
      latestAttempt: formal[0],
      lastSuccess: formal.find((r) => r.state === "succeeded" && r.receipt),
      hasDraftChanges: this.hasDraftChanges(w),
      activeVersion: a?.version,
      draftRevision: w.revision,
      schedule: a?.binding.schedule,
      nextAt: w.nextAt,
      requiredInputs: requiredInputs(w),
    };
  }
  /** 仅返回正式运行的本机状态，供桌面通知跳转。 */
  activity() {
    return this.db.all<{ id: string; flow: string; state: string; revision: number; request: string | null }>(
      "SELECT id,flow,json_extract(data,'$.state') AS state,json_extract(data,'$.revision') AS revision,CASE WHEN json_extract(data,'$.state')='waiting_permission' THEN json_extract(snapshot,'$.permission.id') END AS request FROM workflow_run WHERE scope=? AND json_extract(data,'$.mode')='formal' AND json_extract(data,'$.cleanup') IS NULL ORDER BY (json_extract(data,'$.state')='waiting_permission') DESC, rowid DESC LIMIT 100",
      [this.scope],
    );
  }
  /** 按请求标识查重。 */
  requested(flow: string, request: string) {
    const row = this.db.get<Row>("SELECT data FROM workflow_run WHERE scope=? AND flow=? AND request=?", [
      this.scope,
      flow,
      request,
    ]);
    return row ? read<Run>(row) : undefined;
  }
  /** 取出完整快照及历次尝试。 */
  detail(id: string): RunDetail {
    const row = this.db.get<Row & { snapshot: string }>(
      "SELECT data,snapshot FROM workflow_run WHERE scope=? AND id=?",
      [this.scope, id],
    );
    if (!row) throw Error("原记录已清理，请重新选择");
    const attempts = this.db
      .all<Row>("SELECT data FROM workflow_step_run WHERE scope=? AND run=? ORDER BY rowid", [this.scope, id])
      .map(read<Attempt>);
    return { ...read<Run>(row), ...JSON.parse(row.snapshot), attempts };
  }
  /** 登记运行及步骤尝试，修订只在状态变动时推进。 */
  record(r: RunDetail, w?: Workflow) {
    r.revision++;
    const { snapshot, models, attempts, preview, resultFiles, sessions, permission, ...summary } = r;
    this.db.transaction(() => {
      if (w) this.write(w);
      this.db.run(
        "INSERT INTO workflow_run VALUES(?,?,?,?,?,?,?) ON CONFLICT(scope,id) DO UPDATE SET data=excluded.data,snapshot=excluded.snapshot",
        [
          this.scope,
          r.id,
          r.workflowId,
          r.number,
          r.requestId,
          JSON.stringify(summary),
          JSON.stringify({ snapshot, models, preview, resultFiles, sessions, permission }),
        ],
      );
      for (const a of attempts)
        this.db.run(
          "INSERT INTO workflow_step_run VALUES(?,?,?,?,?) ON CONFLICT(scope,run,node,attempt) DO UPDATE SET data=excluded.data",
          [this.scope, r.id, a.id, a.n, JSON.stringify(a)],
        );
    });
  }
  /** 清理完成才删除索引和步骤内容。 */
  forget(r: RunDetail) {
    this.db.transaction(() => {
      this.db.run("DELETE FROM workflow_step_run WHERE scope=? AND run=?", [this.scope, r.id]);
      this.db.run("DELETE FROM workflow_run WHERE scope=? AND id=?", [this.scope, r.id]);
      this.prune(this.get(r.workflowId));
    });
  }
}
