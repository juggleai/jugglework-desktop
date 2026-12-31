import { useState } from "react";
import { ShieldQuestion } from "lucide-react";
import type { Binding, ToolDecision, ToolScope, Workflow } from "@jugglework/types/workflows";
import type { API, Catalog, Detail } from "./client";
import { Field, time, type Act } from "./controls";

export const modes = { off: "不使用工具", ask: "按需询问", full: "完全访问" };
const actionNames: Record<string, string> = {
  read: "读取文件",
  list: "查看目录",
  grep: "搜索内容",
  glob: "查找文件",
  edit: "修改文件",
  write: "写入文件",
  bash: "执行命令",
  external_directory: "访问项目外目录",
  webfetch: "访问网页",
};
export const decisions = {
  once: "允许一次",
  run: "本次运行允许",
  workflow: "此工作流始终允许",
  reject: "已拒绝",
  saved: "已记住的授权",
  full: "完全访问",
};

/** 展示引擎请求的完整操作与目标，不用模型描述替代授权范围。 */
export function Scope({ scope, resources }: { scope: ToolScope; resources: Catalog }) {
  const project = resources.projects.find((p) => p.id === scope.project);
  return (
    <div className="permissionScope">
      <b>{Object.hasOwn(actionNames, scope.action) ? actionNames[scope.action] : scope.action}</b>
      <small>
        {project
          ? project.name +
            (scope.resources.every((x) => x.startsWith(project.path + "/")) && scope.resources.length
              ? ""
              : " · " + project.path)
          : scope.project}
      </small>
      <pre>{scope.resources.join("\n") || "工具未提供具体目标，请核实后再允许。"}</pre>
    </div>
  );
}

/** 草稿权限随启用生效，撤销操作直接作用于本机已授权范围。 */
export function ToolSettings({
  api,
  w,
  b,
  set,
  resources,
  act,
  updated,
}: {
  api: API;
  w: Workflow;
  b: Binding;
  set: (b: Binding) => void;
  resources: Catalog;
  act: Act;
  updated: (w: Workflow) => void;
}) {
  const mode = b.toolMode ?? "off";
  const full = w.active?.binding.toolMode === "full" && w.active.version > (w.revokedThrough ?? 0);
  const allowed = !!b.project && !!resources.canAuthorize;
  const revoke = (grantId: string) =>
    act(async () => {
      const result = await api.call<Workflow>("/workflows/" + w.id + "/revoke", "POST", {
        grantId,
        version: w.active?.version,
        baseRevision: w.revision,
      });
      if (grantId === "full" && mode === "full") set({ ...b, toolMode: "ask" });
      updated(result);
    });
  return (
    <>
      <Field title="AI 工具权限">
        <select
          aria-label="AI 工具权限"
          value={mode}
          onChange={(e) => set({ ...b, toolMode: e.target.value as Binding["toolMode"] })}
        >
          <option value="off">不使用工具</option>
          <option disabled={!allowed} value="ask">
            按需询问
          </option>
          <option disabled={!allowed} value="full">
            完全访问
          </option>
        </select>
      </Field>
      <small>
        {!b.project
          ? "选择本机项目后可开放工具。"
          : !allowed
            ? "当前策略禁止工具授权。"
            : mode === "full"
              ? "所有 AI 步骤都能自动执行命令、修改文件、调用可用连接器。仅对可信流程开启。"
              : mode === "ask"
                ? "遇到未授权操作时暂停，允许后自动继续。"
                : "AI 只处理提供的内容，无法执行命令或操作项目。"}
      </small>
      {mode === "ask" && b.schedule && (
        <Field title="定时授权">
          <select
            value={b.onPermission ?? "wait"}
            onChange={(e) => set({ ...b, onPermission: e.target.value as Binding["onPermission"] })}
          >
            <option value="wait">需要授权时通知我并等待 24 小时</option>
            <option value="stop">需要授权时停止本次运行</option>
          </select>
        </Field>
      )}
      {(full || !!w.grants?.length) && (
        <details className="box">
          <summary>管理本机授权（{Number(full) + (w.grants?.length ?? 0)}）</summary>
          <small>撤销立即生效，取消编辑不会恢复。已执行的操作不会撤回。</small>
          {full && (
            <div className="between">
              <b>v{w.active?.version} · 完全访问</b>
              <button onClick={() => revoke("full")}>撤销完全访问</button>
            </div>
          )}
          {w.grants?.map((g) => (
            <div key={g.id} className="permissionGrant">
              <Scope scope={g} resources={resources} />
              <div className="between">
                <small>{time(g.created)}</small>
                <button onClick={() => revoke(g.id)}>撤销授权</button>
              </div>
            </div>
          ))}
        </details>
      )}
    </>
  );
}

/** 在当前运行内答复同一条请求，不创建新的会话或运行。 */
export function PermissionCard({
  api,
  r,
  resources,
  act,
  refresh,
}: {
  api: API;
  r: Detail;
  resources: Catalog;
  act: Act;
  refresh: () => void;
}) {
  const [sending, set] = useState(false);
  const request = r.permission!;
  const answer = (decision: ToolDecision) =>
    act(async () => {
      set(true);
      try {
        await api.call("/workflow-runs/" + r.id + "/permission", "POST", {
          id: request.id,
          revision: r.revision,
          decision,
        });
      } catch (error) {
        set(false);
        throw error;
      } finally {
        refresh();
      }
    });
  const project = resources.projects.find((p) => p.id === request.project);
  const name = r.snapshot.definition.nodes.find((n) => n.id === request.node)?.name;
  const operation = Object.hasOwn(actionNames, request.action) ? actionNames[request.action] : request.action;
  return (
    <section aria-label="工具授权">
      <div className="jr-flex">
        <ShieldQuestion size={22} className="jr-icon" />
        <h1>需要你允许{operation}</h1>
      </div>
      <p className="jr-lead">
        「{name}」已暂停，请在 {time(request.until)} 前处理。
      </p>
      <dl className="jr-data">
        <dt>请求操作</dt>
        <dd>{operation}</dd>
        <dt>项目</dt>
        <dd>
          {project
            ? project.name +
              (request.resources.length && request.resources.every((x) => x.startsWith(project.path + "/"))
                ? ""
                : " · " + project.path)
            : request.project}
        </dd>
        <dt>操作目标</dt>
        <dd>{request.resources.join("\n") || "工具未提供具体目标，请核实后再允许。"}</dd>
        <dt>使用范围</dt>
        <dd>
          允许后从当前步骤继续，拒绝会中断这一步。{request.reusable && "记住的授权仅匹配本机此项目的相同操作和目标。"}
        </dd>
      </dl>
      <div className="jr-action">
        <button disabled={sending} className="jr-cta" onClick={() => answer("once")}>
          {sending ? "正在处理…" : "允许一次"}
        </button>
        {request.reusable && (
          <>
            <button className="jr-line" disabled={sending} onClick={() => answer("run")}>
              允许本次运行
            </button>
            <button className="jr-line" disabled={sending} onClick={() => answer("workflow")}>
              始终允许此工作流
            </button>
          </>
        )}
        <button className="jr-line" disabled={sending} onClick={() => answer("reject")}>
          拒绝
        </button>
      </div>
    </section>
  );
}
