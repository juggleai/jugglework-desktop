import { useEffect, useState, type ReactNode } from "react";
import { CornerDownRight, FileText, Sparkles, Text, type LucideIcon } from "lucide-react";
import type { Attempt, MaterialInfo, Output, Step } from "@jugglework/types/workflows";
import { describe, time } from "./controls";
import type { API, Catalog, Detail } from "./client";
import { modelName } from "./model";
import { Scope, decisions } from "./permissions";
import { duration, type RunStep } from "./run-progress";
import { reportHtml } from "./result-files";

/** 详情主栏的状态标题和补充说明。 */
export function RunTitle({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <>
      <div className="jr-flex">
        <Icon size={22} className="jr-icon" />
        <h1>{title}</h1>
      </div>
      {children && <p className="jr-lead">{children}</p>}
    </>
  );
}

/** 切换同一节点的输入、要求与结果，轮询不重置选择。 */
export function RunTabs({ entries }: { entries: [string, ReactNode][] }) {
  const [tab, setTab] = useState("");
  const current = entries.find(([name]) => name === tab) ?? entries[0];
  return (
    <>
      <div className="jr-rail">
        {entries.map(([name]) => (
          <button key={name} aria-pressed={current[0] === name} onClick={() => setTab(name)}>
            {name}
          </button>
        ))}
      </div>
      <div className="jr-content">{current[1]}</div>
    </>
  );
}

/** 只渲染冻结的单个材料，不跟随当前草稿或项目文件变化。 */
export function RunMaterial({
  api,
  runId,
  node,
  index,
  file,
}: {
  api: API;
  runId: string;
  node: Step;
  index: number;
  file: MaterialInfo;
}) {
  const [data, set] = useState<{ text?: string; url?: string }>();
  const [error, warn] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api
      .call<{ text?: string; url?: string }>(
        `/workflow-runs/${runId}/materials/${node.id}/${index}`,
        "GET",
        undefined,
        controller.signal,
      )
      .then((item) => {
        if (!controller.signal.aborted) set(item);
      })
      .catch((e) => {
        if (!controller.signal.aborted) warn(describe(e));
      });
    return () => controller.abort();
  }, [api, runId, node.id, index]);
  return (
    <>
      <RunTitle title={file.name} icon={FileText}>
        步骤材料 · {node.name} · {Math.ceil(file.bytes / 1024)} KB
      </RunTitle>
      {error ? (
        <p role="alert">{error}</p>
      ) : !data ? (
        <p role="status">正在读取材料…</p>
      ) : data.text ? (
        <div className="jr-prompt">{data.text}</div>
      ) : file.mime.startsWith("image/") ? (
        <img src={data.url} alt={file.name} />
      ) : (
        <a href={data.url} download={file.name}>
          下载本次 PDF 副本
        </a>
      )}
    </>
  );
}

function Content({ value }: { value?: Output }) {
  if (!value) return <p className="jr-muted">未保留本次内容</p>;
  if (value.text) {
    // 中间步骤只做静态展示。文件和来源跳转统一使用最终成果的已核验索引。
    const html = reportHtml(value.text, [], [], false);
    return html.trim() ? (
      <div className="report" dangerouslySetInnerHTML={{ __html: html }} />
    ) : (
      <div className="jr-text">{value.text}</div>
    );
  }
  const items = value.items ?? Object.values(value.sources ?? {});
  return items.length ? (
    <ul>
      {items.map((item) => (
        <li key={item.url}>
          {item.repoId} #{item.number}　{item.title}
        </li>
      ))}
    </ul>
  ) : (
    <p className="jr-muted">{value.items || value.sources ? "本期没有合并记录" : "无文本输入"}</p>
  );
}

/** 根据运行快照展示当时的任务要求，避免误用最新草稿。 */
export function requirements(n: Step, r: Detail) {
  switch (n.kind) {
    case "agent":
      return n.prompt;
    case "readPR":
      return "读取" + (n.rules.platform === "android" ? " Android " : " iOS ") + "已合并的拉取请求。";
    case "start":
      return "准备本次运行的输入。";
    case "readFile":
      return r.inputMode === "sample"
        ? "使用示例正文。"
        : "读取 " + (r.snapshot.binding.file || "指定文件") + " 的正文。";
    case "check":
      return "核对每条记录的平台和来源。";
    case "review":
      return r.mode === "formal" ? "确认正文后保存文件。" : "预览正文，跳过人工确认。";
    case "end":
      return r.mode === "formal" ? "将正文保存为 Markdown 文件，同名时自动添加后缀。" : "仅预览结果，不写入成果文件。";
  }
}

/** 展示各次尝试的上下文、工具、权限决策和输入输出。 */
export function AttemptLog({ attempts, resources }: { attempts: Attempt[]; resources: Catalog }) {
  return (
    <>
      {attempts.map((a) => (
        <details key={a.n} className="wf-step">
          <summary>
            第 {a.n} 次 · {time(a.start)} {a.end && " · " + ((a.end - a.start) / 1000).toFixed(1) + " 秒"}
          </summary>
          {a.context && <small>{a.context === "shared" ? "共享本次运行的对话" : "独立执行"}</small>}
          {a.model && (
            <small>
              {modelName(a.model, resources)} · {a.tokens ?? "未知"} tokens {a.cost != null ? " · $" + a.cost : ""}
            </small>
          )}
          {!!a.tools?.length && <small>已调用工具 · {a.tools.join("、")}</small>}
          {!!a.decisions?.length && (
            <details>
              <summary>授权记录（{a.decisions.length}）</summary>
              {a.decisions.map((item, i) => (
                <div className="permissionGrant" key={i}>
                  <Scope scope={item} resources={resources} />
                  <small>
                    {time(item.at)} · {decisions[item.decision]} ·{" "}
                    {item.result === "sent" ? "已回复" : item.result === "failed" ? "回复失败" : "结果待核对"}
                  </small>
                </div>
              ))}
            </details>
          )}
          {a.error && <p>{a.error}</p>}
          {(a.input != null || a.output) && (
            <details>
              <summary>本步输入和输出</summary>
              <pre>{JSON.stringify({ 输入: a.input, 输出: a.output }, null, 2)}</pre>
            </details>
          )}
        </details>
      ))}
    </>
  );
}

/** 运行和失败详情共用实际输入，仅从本次快照读取材料。 */
export function StepInput({ r, item, material }: { r: Detail; item: RunStep; material: (index: number) => void }) {
  const input = item.last?.input as Output | undefined;
  const files = r.snapshot.materialFiles?.[item.node.id]?.files ?? [];
  return (
    <>
      <Content value={input} />
      {!!files.length && (
        <div className="jr-format">
          <span className="jr-muted">本次材料</span>
          {files.map((f, i) => (
            <button key={i} className="jr-file" onClick={() => material(i)} title={Math.ceil(f.bytes / 1024) + " KB"}>
              <FileText size={15} />
              {f.name}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** 查看真实节点内容或自动跟随当前步骤。 */
export function StepPanel({
  r,
  steps,
  item,
  resources,
  material,
  follow,
}: {
  r: Detail;
  steps: RunStep[];
  item: RunStep;
  resources: Catalog;
  material: (index: number) => void;
  follow: boolean;
}) {
  const { node: n, last, phase } = item;
  const index = steps.indexOf(item);
  const model = last?.model ?? r.models[n.id];
  const input = last?.input as Output | undefined;
  const source =
    steps.find((x) => x.node.kind === "readFile" && x.last?.output) ??
    steps.find((x) => x.node.kind === "start" && x.last?.output?.text);
  const original = source?.last?.output;
  const fromPrevious =
    !!original?.text && !r.snapshot.definition.edges.some((e) => e.to === n.id && e.from === source?.node.id);
  const files = r.snapshot.materialFiles?.[n.id]?.files ?? [];
  const content = <StepInput r={r} item={item} material={material} />;
  const live = phase === "running";
  const entries: [string, ReactNode][] = [];
  if (phase === "finished")
    entries.push([n.kind === "start" ? "本次输入" : "输出结果", <Content value={last?.output} />]);
  if (n.kind !== "start" && (input || (files.length && last)))
    entries.push([live ? (fromPrevious ? "上一步结果" : "本步输入") : "输入内容", content]);
  entries.push(["任务要求", <div className="jr-text">{requirements(n, r)}</div>]);
  if (live && fromPrevious) entries.push(["本次输入", <Content value={original} />]);
  const next = steps.find(
    (s) => s.phase === "later" && r.snapshot.definition.edges.some((e) => e.from === n.id && e.to === s.node.id),
  );
  const filename = r.target?.split(/[\\/]/).at(-1);
  const label = live
    ? "第 " + (index + 1) + " 步，共 " + steps.length + " 步"
    : phase === "finished"
      ? "已完成"
      : phase === "later"
        ? "未开始，等待前序步骤完成。"
        : phase === "skipped"
          ? "未执行"
          : phase === "failed"
            ? "执行失败"
            : phase === "stopped"
              ? "已停止"
              : "等待处理";
  return (
    <>
      <RunTitle
        icon={n.kind === "agent" ? Sparkles : n.kind === "start" ? Text : FileText}
        title={live ? "正在" + (n.kind === "start" ? "读取本次输入" : n.name) : n.name}
      >
        {label}
        {last?.end != null && " · 耗时 " + duration(last.end - last.start)}
        {model && "　·　" + modelName(model, resources)}
      </RunTitle>
      {last?.error && <p>{last.error}</p>}
      {entries.length === 1 ? <div className="jr-prompt">{entries[0][1]}</div> : <RunTabs entries={entries} />}
      {live && follow && next && (
        <div className="jr-bottom">
          <div className="jr-next">
            <CornerDownRight size={15} />
            {next.node.kind === "end" && filename
              ? "生成后自动保存为「" + filename + "」"
              : "下一步将" + next.node.name}
          </div>
        </div>
      )}
    </>
  );
}
