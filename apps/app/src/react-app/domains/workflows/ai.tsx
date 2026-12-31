import { modelName } from "./model";
import { useState, useEffect, useRef } from "react";
import { Sparkles } from "lucide-react";
import { ordered, type Definition, type Model, type Workflow, type Suggestion } from "@jugglework/types/workflows";
import { Modal, Field, describe } from "./controls";
import type { API, Catalog, Detail } from "./client";
/** 完整展示可移植配置，供分享与导入前检查。 */
export function Steps({ d }: { d: Definition }) {
  return (
    <div className="stack">
      {ordered(d).map((n) => (
        <div key={n.id} className="box">
          <b>{n.name}</b>
          {n.kind !== "start" && (
            <small>
              接收来自{" "}
              {d.edges
                .filter((e) => e.to === n.id)
                .map((e) => d.nodes.find((x) => x.id === e.from)?.name)
                .join("、")}{" "}
              的结果
            </small>
          )}
          {n.kind === "agent" ? (
            <>
              <p style={{ whiteSpace: "pre-wrap" }}>{n.prompt}</p>
              <small>
                {n.rules.outputName} · {n.rules.timeoutSeconds / 60} 分钟 ·{" "}
                {n.rules.formatRetries ? "格式错误修正一次" : "格式错误直接暂停"}
              </small>
            </>
          ) : (
            <small>
              {n.kind === "readFile"
                ? "读取 Markdown 文件"
                : n.kind === "readPR"
                  ? n.rules.platform + " 已合并的 PR"
                  : n.kind === "check"
                    ? "核对来源和平台"
                    : n.kind === "review"
                      ? "等待确认 24 小时"
                      : n.kind === "end"
                        ? "保存 Markdown，重名时自动编号"
                        : "接收本次输入"}
            </small>
          )}
        </div>
      ))}
    </div>
  );
}
/** 预览发送内容与差异，用户点击应用时才写入草稿。 */
export function Assistant({
  resources,
  api,
  w,
  kind,
  nodeId,
  ids,
  run,
  close,
  apply,
}: {
  resources: Catalog;
  api: API;
  w: Workflow;
  kind: string;
  nodeId: string;
  ids: string[];
  run?: Detail;
  close: () => void;
  apply: (next: Workflow) => void;
}) {
  const [goal, input] = useState(""),
    [proposal, set] = useState<{ proposalId: string; payload: unknown; model: Model }>();
  const [items, list] = useState<Suggestion[]>(),
    [selected, choose] = useState<string[]>([]);
  const [next, preview] = useState<Definition>(),
    [prompt, edit] = useState(""),
    [error, warn] = useState(""),
    [busy, wait] = useState(false);
  const rewrite = kind === "rewrite",
    repair = kind === "repair",
    opt = kind === "optimize";
  const path = "/workflows/" + w.id;
  const controller = useRef(new AbortController());
  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    return () => current.abort();
  }, []);
  const node = w.definition.nodes.find((n) => n.id === nodeId);
  const old = node?.kind === "agent" ? node.prompt : "";
  const failed = run?.attempts.findLast((a) => a.error && (!nodeId || a.id === nodeId));
  const post = <T,>(data: object) => api.call<T>(path + "/proposals", "POST", data, controller.current.signal);
  const cancel = () => {
    if (proposal) void post({ stage: "cancel", proposalId: proposal.proposalId }).catch(() => {});
    close();
  };
  const title = rewrite
    ? items
      ? "预览改写"
      : "改写任务要求"
    : repair
      ? "分析并修复"
      : opt
        ? "检查可优化的步骤"
        : kind === "segment"
          ? "重新编排所选步骤"
          : "调整整个工作流";
  async function compare(id: string, selection: string[]) {
    preview(undefined);
    choose(selection);
    warn("");
    if (!selection.length) return;
    const result = await post<Definition>({ stage: "preview", proposalId: id, selected: selection });
    preview(result);
    const updated = result.nodes.find((n) => n.id === nodeId);
    if (updated?.kind === "agent") edit(updated.prompt);
  }
  async function submit() {
    if (!proposal) {
      const p = await post<NonNullable<typeof proposal>>({
        stage: "prepare",
        intent: repair ? "repair" : opt ? "optimize" : "edit",
        scope: rewrite ? "node" : kind === "segment" ? "segment" : "workflow",
        baseRevision: w.revision,
        nodeIds: rewrite ? [nodeId] : ids,
        instruction: goal,
        source:
          repair && run && failed
            ? { runId: run.id, runRevision: run.revision, nodeId: failed.id, attempt: failed.n }
            : undefined,
      });
      set(p);
      return;
    }
    const data = { proposalId: proposal.proposalId, baseRevision: w.revision };
    if (!items) {
      const result = await post<Suggestion[]>({ ...data, stage: "generate" });
      list(result);
      if (result.length && !opt)
        await compare(
          proposal.proposalId,
          result.map((i) => i.id),
        );
    } else if (next) {
      const updated = await api.call<Workflow>(path + "/draft", "PUT", {
        ...data,
        selected,
        editedPrompt: rewrite ? prompt : undefined,
      });
      apply(updated);
    }
  }
  function runAction(action: () => Promise<void>) {
    wait(true);
    warn("");
    void action()
      .catch((e) => warn(describe(e)))
      .finally(() => wait(false));
  }
  const count = (d: Definition) => d.nodes.filter((n) => n.kind === "agent").length;
  return (
    <Modal
      title={title}
      close={cancel}
      wide={!!items && !rewrite}
      actions={
        <>
          <button onClick={cancel}>{items?.length === 0 ? "关闭" : "取消"}</button>
          {proposal && !busy && (
            <button
              onClick={() => {
                void post({ stage: "cancel", proposalId: proposal.proposalId }).catch(() => {});
                set(undefined);
                list(undefined);
                preview(undefined);
                warn("");
              }}
            >
              返回修改
            </button>
          )}
          {items?.length !== 0 && (
            <button
              className="primary"
              disabled={
                busy ||
                (!proposal && !opt && !repair && !goal.trim()) ||
                (!!items &&
                  (!next || (rewrite && (!prompt.trim() || Array.from(prompt).length > 16000 || old === prompt))))
              }
              onClick={() => runAction(submit)}
            >
              {busy
                ? "处理中…"
                : items
                  ? rewrite
                    ? "应用改写"
                    : "应用到草稿"
                  : proposal
                    ? repair
                      ? "开始分析"
                      : opt
                        ? "开始检查"
                        : rewrite
                          ? "生成改写"
                          : "生成建议"
                    : "预览发送内容"}
            </button>
          )}
        </>
      }
    >
      {rewrite && (
        <div className="aiContext">
          <Sparkles size={15} />
          {node?.name} · 只改这一步的任务要求
        </div>
      )}
      {error && (
        <p role="alert" className="danger">
          {error}
        </p>
      )}
      {!proposal ? (
        <>
          {rewrite && (
            <>
              <b>当前要求</b>
              <p>{old}</p>
            </>
          )}
          {opt ? (
            "检查重复步骤、输入传递与输出要求。不会自动应用任何修改。"
          ) : repair ? (
            <p>{failed?.error} · 仅分析本次失败步骤，不发送材料、日志或运行正文。</p>
          ) : (
            <>
              <Field title="想怎么改？">
                <textarea
                  data-focus
                  rows={4}
                  value={goal}
                  onChange={(e) => input(e.target.value)}
                  placeholder={rewrite ? "例如，按条列出，每条保留来源。" : "描述希望调整的步骤和结果"}
                />
              </Field>
              {rewrite && (
                <div className="gap">
                  {["精简表达", "分条说明", "保留来源"].map((x) => (
                    <button key={x} onClick={() => input(x)}>
                      {x}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </>
      ) : !items ? (
        <>
          <b>即将发送给 {modelName(proposal.model, resources)}</b>
          <pre>{JSON.stringify(proposal.payload, null, 2)}</pre>
          <small>请检查任务要求中是否含有敏感信息。此操作可能产生模型费用。</small>
        </>
      ) : !items.length ? (
        <p>没有发现需要调整的内容。</p>
      ) : rewrite ? (
        <>
          <div className="aiMinus">原要求　{old}</div>
          <Field title="改写后（可编辑）">
            <textarea rows={5} value={prompt} onChange={(e) => edit(e.target.value)} />
          </Field>
          <small>不会改动输入、输出、模型、连线或运行设置。</small>
        </>
      ) : (
        <>
          {items.map((i) => (
            <label className="check" key={i.id}>
              <input
                type="checkbox"
                disabled={busy}
                checked={selected.includes(i.id)}
                onChange={() =>
                  runAction(() =>
                    compare(
                      proposal.proposalId,
                      selected.includes(i.id) ? selected.filter((k) => k !== i.id) : [...selected, i.id],
                    ),
                  )
                }
              />
              <span>
                {i.id} · {i.reason}
                {!!i.depends?.length && <small>需同时选择 {i.depends.join("、")}</small>}
                {!!i.conflicts?.length && <small>不可与 {i.conflicts.join("、")} 同时应用</small>}
              </span>
            </label>
          ))}
          {next && (
            <>
              {w.definition.nodes
                .filter((n) => !next.nodes.some((x) => x.id === n.id))
                .map((n) => (
                  <p key={n.id} className="action">
                    移除「{n.name}」后，将无法单独查看该步的中间结果或重试。
                  </p>
                ))}
              <p>
                AI 步骤数　{count(w.definition)} → {count(next)}　新增 AI 步骤默认共享本次对话，跟随工作流模型。
              </p>
              <div className="wf-compare">
                <div>
                  <h3>当前草稿</h3>
                  <Steps d={w.definition} />
                </div>
                <div>
                  <h3>应用后</h3>
                  <Steps d={next} />
                </div>
              </div>
            </>
          )}
          <small>应用后可以撤销。试运行确认结果后再启用，不会修改原运行。</small>
        </>
      )}
    </Modal>
  );
}
