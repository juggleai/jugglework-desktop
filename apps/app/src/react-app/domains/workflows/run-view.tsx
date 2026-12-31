import { useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  Check,
  CircleAlert,
  CircleCheck,
  CirclePause,
  CircleStop,
  ClipboardCheck,
  Clock3,
  Copy,
  Download,
  Folder,
  FolderClosed,
  FolderOpen,
  Info,
  RotateCw,
  ShieldQuestion,
  Square,
  Workflow,
} from "lucide-react";
import { blocking, type Run } from "@jugglework/types/workflows";
import { openDesktopPath, openWorkflowResult } from "@/app/lib/desktop";
import type { Detail } from "./client";
import { Modal, status, time } from "./controls";
import { copyReport, kind, Report, source, type ViewProps } from "./history";
import { modelName } from "./model";
import { PermissionCard } from "./permissions";
import { duration, runProgress, type RunStep } from "./run-progress";
import { AttemptLog, RunMaterial, RunTabs, RunTitle, StepInput, StepPanel, requirements } from "./run-step";
import "./run-view.css";

type Props = ViewProps & { r: Detail; compact: boolean; block?: Run };
const labels = { ...status, waiting_review: "待确认", waiting_permission: "待授权", needs_retry: "需要重试" };
const fileName = (path?: string) => path?.split(/[\\/]/).at(-1);
const directory = (path: string) => path.slice(0, -(fileName(path)!.length + 1)) || "/";
const stateIcon = (state: Run["state"]) =>
  state === "waiting_permission"
    ? ShieldQuestion
    : state === "waiting_review" || state === "verifying_delivery"
      ? CirclePause
      : state === "needs_retry"
        ? CircleAlert
        : state === "succeeded"
          ? CircleCheck
          : blocking.includes(state)
            ? Activity
            : CircleStop;

function Timer({ start, end }: { start: number; end?: number }) {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    if (end != null) return;
    const timer = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [end]);
  return <span className="jr-count">{duration((end ?? now) - start)}</span>;
}

function Timeline({
  steps,
  current,
  completed,
  selected,
  r,
  select,
  info,
  folder,
}: ReturnType<typeof runProgress> & {
  selected?: string;
  r: Detail;
  select: (id?: string) => void;
  info: () => void;
  folder?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const active = selected ?? current?.node.id;
  useEffect(() => {
    ref.current?.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const Icon = stateIcon(r.state);
  return (
    <div className="jr-side" role="region" aria-label="执行步骤">
      <div className="jr-between jr-side-head">
        <b>执行进度</b>
        <span className="jr-muted jr-count">
          {completed} / {steps.length} 已完成
        </span>
      </div>
      <div className="jr-steps" ref={ref}>
        {steps.map(({ node, phase, last }, i) => {
          const running = phase === "running";
          const sub =
            phase === "finished"
              ? "已完成"
              : phase === "later"
                ? "未开始"
                : phase === "skipped"
                  ? "未执行"
                  : phase === "failed"
                    ? last?.error?.includes("超时")
                      ? "响应超时"
                      : "执行失败"
                    : running && last && last.n > 1
                      ? "正在重试"
                      : labels[r.state];
          return (
            <button
              key={node.id}
              className="jr-node"
              data-status={phase}
              aria-current={active === node.id}
              onClick={() =>
                select(
                  node.id === current?.node.id && !(r.mode === "step" && r.state === "succeeded") ? undefined : node.id,
                )
              }
            >
              <span className="jr-bubble" aria-hidden="true">
                {phase === "finished" ? (
                  <Check size={14} />
                ) : running ? (
                  <span className="jr-ring" />
                ) : phase === "later" || phase === "skipped" ? (
                  i + 1
                ) : phase === "failed" ? (
                  <CircleAlert size={20} />
                ) : (
                  <Icon size={20} />
                )}
              </span>
              <span>
                <span className="jr-node-label">{node.name}</span>
                <span className="jr-node-sub">
                  {sub}
                  {last && phase !== "later" && phase !== "skipped" && (last.end != null || running) && (
                    <>
                      {" "}
                      · <Timer key={last.n} start={last.start} end={last.end} />
                    </>
                  )}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      <div className="jr-side-foot">
        {folder && (
          <button className="jr-low" onClick={folder}>
            <FolderClosed size={15} />
            执行目录
          </button>
        )}
        <button className="jr-low" onClick={info}>
          <Info size={15} />
          运行信息
        </button>
      </div>
    </div>
  );
}

function RunInfo({ props, steps, folder }: { props: Props; steps: RunStep[]; folder?: () => void }) {
  const { r, resources, act, go, w, api } = props;
  const agents = steps.filter((s) => s.node.kind === "agent");
  const names = [...new Set(agents.map((s) => modelName(s.last?.model ?? r.models[s.node.id], resources)))];
  const isolated = agents.filter((s) =>
    s.last?.context ? s.last.context === "independent" : r.mode === "step" || r.snapshot.binding.isolated?.[s.node.id],
  );
  return (
    <>
      <RunTitle icon={Info} title="运行信息" />
      <dl className="jr-data">
        <dt>项目</dt>
        <dd>{projectName(props)}</dd>
        <dt>版本</dt>
        <dd>
          {r.name} · {r.version ? "v" + r.version : "草稿"}
        </dd>
        <dt>触发方式</dt>
        <dd>
          {source[r.trigger]} · {kind(r)}
        </dd>
        <dt>开始时间</dt>
        <dd>{time(r.start)}</dd>
        {r.range && (
          <>
            <dt>统计范围</dt>
            <dd>
              {new Date(r.range[0]).toLocaleDateString("zh-CN", { timeZone: r.zone })} –{" "}
              {new Date(Date.parse(r.range[1]) - 1).toLocaleDateString("zh-CN", { timeZone: r.zone })}
            </dd>
          </>
        )}
        {r.end && (
          <>
            <dt>结束时间</dt>
            <dd>{time(r.end)}</dd>
          </>
        )}
        {r.scheduled && (
          <>
            <dt>原计划</dt>
            <dd>{scheduled(r)}</dd>
          </>
        )}
        {!!agents.length && (
          <>
            <dt>工作流模型</dt>
            <dd>{names.join("、")}</dd>
            <dt>AI 上下文</dt>
            <dd>
              {isolated.length === agents.length
                ? "独立执行"
                : isolated.length
                  ? "本次运行内共享，独立步骤为 " + isolated.map((s) => s.node.name).join("、")
                  : "本次运行内共享"}
            </dd>
          </>
        )}
        {folder && (
          <>
            <dt>执行目录</dt>
            <dd>{r.folder}</dd>
          </>
        )}
        {r.cleanup === "reclaimed" && (
          <>
            <dt>执行目录</dt>
            <dd>中间材料已到期回收</dd>
          </>
        )}
        {r.target && (
          <>
            <dt>保存位置</dt>
            <dd>{r.receipt?.target ?? r.target}</dd>
          </>
        )}
      </dl>
      <div className="jr-action">
        {folder && (
          <>
            <button className="jr-line" onClick={folder}>
              <FolderOpen size={15} />
              打开目录
            </button>
            <button className="jr-low" onClick={() => act(() => navigator.clipboard.writeText(r.folder))}>
              <Copy size={15} />
              复制路径
            </button>
          </>
        )}
        {r.receipt && r.preview && (
          <button className="jr-low" onClick={() => act(() => copyReport(api, r, fileName(r.receipt?.target)!, true))}>
            <Download size={15} />
            下载副本
          </button>
        )}
        {!w.deleted && !w.remoteDeleted && (
          <button className="jr-low" onClick={() => go("edit")}>
            编排
          </button>
        )}
      </div>
      {steps.map(
        ({ node, attempts }) =>
          attempts.length > 0 && (
            <section className="jr-log" key={node.id}>
              <h3>{node.name}</h3>
              <AttemptLog attempts={attempts} resources={resources} />
            </section>
          ),
      )}
    </>
  );
}
function projectName({ r, resources }: Props) {
  return r.project ? resources.projects.find((p) => p.id === r.project)?.name || "原项目不可用" : "本机";
}
function scheduled(r: Detail) {
  return new Date(r.scheduled!).toLocaleString("zh-CN", { timeZone: r.zone }) + "（" + r.zone + "）";
}
function Result(props: Props) {
  const { r, api, act } = props;
  const target = r.receipt?.target;
  const name = fileName(target) ?? kind(r) + "结果";
  const [copied, set] = useState(false);
  useEffect(() => {
    if (copied) {
      const id = setTimeout(() => set(false), 1800);
      return () => clearTimeout(id);
    }
  }, [copied]);
  const open = () => act(() => openWorkflowResult({ scope: api.scope, runId: r.id, key: "main" }));
  const saved = target && r.fileStatus === "已保存";
  return (
    <>
      <div className="jr-summary">
        <div className="jr-between">
          <h1>
            {saved ? (
              <button className="jr-filename" title={target} onClick={open}>
                {name}
              </button>
            ) : (
              name
            )}
          </h1>
          <div className="jr-flex">
            {r.preview && (
              <button
                className="jr-low"
                title="复制正文"
                aria-label="复制正文"
                onClick={() =>
                  act(async () => {
                    await copyReport(api, r, name, false);
                    set(true);
                  })
                }
              >
                {copied ? <Check size={16} /> : <Copy size={16} />}
              </button>
            )}
            {saved && (
              <button className="jr-line" onClick={open}>
                <ArrowUpRight size={16} />
                打开文件
              </button>
            )}
          </div>
        </div>
        <div className="jr-flex jr-muted jr-saved">
          {projectName(props)}
          <span>·</span>
          {saved ? (
            <>
              已保存至{" "}
              <button
                className="jr-low"
                onClick={() => act(() => openDesktopPath(directory(target)))}
                title={directory(target)}
              >
                <Folder size={15} />
                {fileName(directory(target)) || directory(target)}
              </button>
            </>
          ) : target ? (
            r.fileStatus + (r.preview ? " · 运行时副本" : "")
          ) : (
            "仅预览，未保存文件"
          )}
        </div>
      </div>
      <Report r={r} api={api} act={act} />
    </>
  );
}

type Preview = { revision: number; rerun: string[]; reuse: string[]; newer: boolean };
type Panel = { kind: "info" } | { kind: "stop" } | { kind: "node"; id: string; index?: number };

/** 以本次冻结定义和实际尝试驱动时间线。手动查阅步骤时保持选择，返回后继续跟随。 */
export function RunView(props: Props) {
  const { r, w, api, act, open, go, refresh, resources, block } = props;
  const path = "/workflow-runs/" + r.id;
  const progress = runProgress(r);
  const { current, steps, completed } = progress;
  const [panel, show] = useState<Panel>();
  const [confirmation, ask] = useState("");
  const [sending, submit] = useState(false);
  const [retry, info] = useState<Preview>();
  const [draft, edit] = useState<{ revision: number; text: string }>();
  const editing = draft?.revision === r.revision;
  const text = editing ? draft.text : (r.preview?.text ?? "");
  const editable = !r.preview?.sources || !!r.preview.sections;
  const state = r.state;
  const version = r.version ? "v" + r.version : "草稿";
  const conflict = state === "waiting_review" && steps.some((s) => s.node.kind === "end" && s.last?.error);
  const canRun = !w.deleted && !w.remoteDeleted;
  const canStop = ["queued", "running", "waiting_review", "waiting_permission"].includes(state);
  const canRepeat =
    canRun &&
    (r.mode === "formal" ? !!w.active : r.mode === "trial" || w.definition.nodes.some((n) => n.id === r.nodeId));
  const folder =
    state !== "skipped" && r.cleanup !== "reclaimed" ? () => act(() => openDesktopPath(r.folder)) : undefined;
  const Icon = stateIcon(state);
  const selected = panel?.kind === "node" ? steps.find((s) => s.node.id === panel.id) : undefined;
  const select = (id?: string) => show(id ? { kind: "node", id } : undefined);
  const showInfo = () => show({ kind: "info" });
  const stop = () => show({ kind: "stop" });
  const action = (key: string) =>
    act(async () => {
      submit(true);
      try {
        await api.call(path + "/" + key, "POST", {
          revision: key === "retry" ? retry?.revision : r.revision,
          text: key === "confirm" ? text : undefined,
        });
        ask("");
        show(undefined);
      } finally {
        submit(false);
        refresh();
      }
    });
  const failed = steps.find((s) => s.phase === "failed");
  const repeat = () => (block ? go("runs/" + block.id) : open(r.mode, r.mode === "step" ? r.nodeId : undefined));
  const again = canRepeat && (
    <button className="jr-line" onClick={repeat}>
      <RotateCw size={15} />
      {block ? "查看当前运行" : "再次运行"}
    </button>
  );
  const back = (
    <button className="jr-back" onClick={() => show(undefined)}>
      <ArrowLeft size={15} />
      {state === "succeeded"
        ? "返回运行结果"
        : state === "running"
          ? "回到当前步骤"
          : ["waiting_permission", "waiting_review", "needs_retry", "verifying_delivery"].includes(state)
            ? "返回待处理步骤"
            : "返回运行概览"}
    </button>
  );
  const stepPanel = (item: RunStep, follow: boolean) => (
    <StepPanel
      key={item.node.id + ":" + item.phase}
      r={r}
      steps={steps}
      item={item}
      follow={follow}
      resources={resources}
      material={(index) => show({ kind: "node", id: item.node.id, index })}
    />
  );
  const content = () => {
    if (panel?.kind === "stop" && canStop)
      return (
        <>
          <RunTitle icon={CircleStop} title="停止本次运行？">
            后续步骤将取消，已完成的步骤记录会保留。已经执行的操作不会撤回。
          </RunTitle>
          <div className="jr-action">
            <button className="jr-line jr-warn" disabled={sending} onClick={() => action("cancel")}>
              停止运行
            </button>
            <button className="jr-cta" onClick={() => show(undefined)}>
              继续运行
            </button>
          </div>
        </>
      );
    if (panel?.kind === "info")
      return (
        <>
          {back}
          <RunInfo props={props} steps={steps} folder={folder} />
        </>
      );
    if (panel?.kind === "node" && selected) {
      const index = panel.index;
      const file = index != null ? r.snapshot.materialFiles?.[panel.id]?.files[index] : undefined;
      if (file && index != null)
        return (
          <>
            <button className="jr-back" onClick={() => select(current === selected ? undefined : panel.id)}>
              <ArrowLeft size={15} />
              返回{selected.node.name}
            </button>
            <RunMaterial api={api} runId={r.id} node={selected.node} file={file} index={index} />
          </>
        );
      return (
        <>
          {back}
          {stepPanel(selected, false)}
        </>
      );
    }
    if (state === "succeeded") return <Result {...props} />;
    if (state === "waiting_permission" && r.permission) return <PermissionCard key={r.permission.id} {...props} />;
    if (state === "waiting_review")
      return (
        <>
          <RunTitle icon={ClipboardCheck} title={conflict ? "请确认新文件名" : "请确认正文"}>
            {conflict && <span role="status">原文件名已被占用，已有文件不会被覆盖。</span>}
            确认后将保存为「<strong title={r.target}>{fileName(r.target)}</strong>」。请在{" "}
            {time(r.reviewAt! + 86400000)} 前确认。
          </RunTitle>
          {editing && r.preview?.sections && <small>可编辑每项正文，请保留末尾的平台和来源链接。</small>}
          {editing ? (
            <textarea
              autoFocus
              className="jr-review"
              rows={10}
              aria-label="确认正文"
              value={text}
              onChange={(e) => edit({ revision: r.revision, text: e.target.value })}
            />
          ) : (
            <Report r={r} api={api} act={act} />
          )}
          <div className="jr-action">
            <button className="jr-cta" disabled={sending || !text.trim()} onClick={() => action("confirm")}>
              <Check size={16} />
              确认并保存
            </button>
            {editable && (
              <button className="jr-low" onClick={() => edit(editing ? undefined : { revision: r.revision, text })}>
                {editing ? "放弃修改" : "编辑正文"}
              </button>
            )}
          </div>
        </>
      );
    if (state === "needs_retry") {
      const error = failed?.last?.error || r.error;
      const previous = steps.findLast(
        (s) =>
          s.phase === "finished" &&
          (!failed || r.snapshot.definition.edges.some((e) => e.to === failed.node.id && e.from === s.node.id)),
      );
      return (
        <>
          <RunTitle icon={CircleAlert} title={(failed?.node.name ?? "运行") + "失败"}>
            {error}
            {completed > 0 && " · 已保留 " + completed + " 个步骤的结果。"}
          </RunTitle>
          <div className="jr-action">
            {canRun && block ? (
              <button className="jr-cta" onClick={repeat}>
                查看当前运行
              </button>
            ) : (
              canRun && (
                <>
                  <button
                    className="jr-cta"
                    onClick={() =>
                      act(async () => {
                        info(await api.call<Preview>(path + "/retry-preview", "POST"));
                        ask("retry");
                      })
                    }
                  >
                    <RotateCw size={15} />
                    {failed ? "从这一步重试" : "重试"}
                  </button>
                  {/格式/.test(error || "") ? (
                    <button className="jr-line" onClick={() => open("repair", failed?.node.id)}>
                      分析并修复
                    </button>
                  ) : (
                    /模型|配置|仓库|文件|权限|助手|目录/.test(error || "") && (
                      <button className="jr-line" onClick={() => open("resources")}>
                        查看运行设置
                      </button>
                    )
                  )}
                </>
              )
            )}
            {previous && (
              <button className="jr-low" onClick={() => select(previous.node.id)}>
                查看上一步结果
              </button>
            )}
            <button className="jr-low" onClick={() => ask("dismiss")}>
              放弃本次重试
            </button>
          </div>
          {failed && (
            <RunTabs
              entries={[
                [
                  "失败详情",
                  <>
                    {r.error !== error && <p>{r.error}</p>}
                    <p>重试沿用本次运行配置和已完成步骤的结果。</p>
                    <AttemptLog attempts={failed.attempts} resources={resources} />
                  </>,
                ],
                [
                  "本步输入",
                  <StepInput
                    r={r}
                    item={failed}
                    material={(index) => show({ kind: "node", id: failed.node.id, index })}
                  />,
                ],
                ["任务要求", <div className="jr-text">{requirements(failed.node, r)}</div>],
              ]}
            />
          )}
        </>
      );
    }
    if (state === "verifying_delivery")
      return (
        <>
          <RunTitle icon={CircleAlert} title="请核对保存状态">
            请核对文件内容。若目标是其他文件，请先将它移走。确认未写入前，请一并检查并移走临时文件。
          </RunTitle>
          <dl className="jr-data">
            <dt>目标文件</dt>
            <dd>{r.intent?.target}</dd>
            <dt>临时文件</dt>
            <dd>{r.intent?.temp}</dd>
          </dl>
          <div className="jr-action">
            {r.intent && (
              <button className="jr-low" onClick={() => act(() => openDesktopPath(directory(r.intent!.target)))}>
                打开所在文件夹
              </button>
            )}
            <button className="jr-line" onClick={() => action("verified")}>
              确认已保存
            </button>
            <button className="jr-line" onClick={() => ask("not-written")}>
              确认未写入
            </button>
          </div>
          {r.preview && <Report r={r} api={api} act={act} />}
        </>
      );
    if (state === "skipped")
      return (
        <>
          <RunTitle title="本次运行已跳过" icon={CircleStop}>
            {r.error}
          </RunTitle>
          <p>本次未开始，没有执行目录。</p>
          {r.scheduled && <p>原计划 {scheduled(r)}</p>}
          {r.scheduled && canRun && (
            <div className="jr-action">
              {w.paused && w.active?.binding.schedule && (
                <small>计划已暂停。补跑只执行这一次，可在工作流列表的「更多操作」中恢复自动运行。</small>
              )}
              <button className="jr-line" onClick={() => open("formal", r.id)}>
                补跑这一次
              </button>
            </div>
          )}
        </>
      );
    if (state === "running" && current?.phase === "running") return stepPanel(current, true);
    if (blocking.includes(state))
      return <RunTitle icon={Icon} title={state === "running" ? "正在准备下一步" : labels[state]} />;
    return (
      <>
        <RunTitle icon={CircleStop} title={state === "stopped" ? "运行已停止" : labels[state]}>
          {r.error} 已保留 {completed} 个已完成步骤的记录，未生成最终文件。
        </RunTitle>
        {again && <div className="jr-action">{again}</div>}
        {r.preview && <Report r={r} api={api} act={act} />}
      </>
    );
  };
  const end =
    r.end ??
    (state === "needs_retry" ? r.attempts.reduce((last, a) => Math.max(last, a.end ?? a.start), r.start) : undefined);
  const page = panel?.kind === "node" ? panel.id + "-" + panel.index : (panel?.kind ?? state + ":" + current?.node.id);
  const main = useRef<HTMLElement>(null);
  useEffect(() => {
    main.current?.scrollTo(0, 0);
  }, [page, !panel && state === "waiting_review" ? r.target : undefined]);
  useEffect(() => {
    if (!canStop && panel?.kind === "stop") show(undefined);
    ask("");
  }, [state, block?.id]);
  return (
    <div className="runView">
      <section className="jr-shell" data-state={state} aria-label="运行详情">
        <div className={"jr-top" + (props.compact ? " compact" : "")}>
          <div className="jr-flex jr-identity">
            <span className="jr-brand">
              <Workflow size={18} />
            </span>
            <button className="jr-heading" title={r.name} onClick={() => go(canRun ? "" : "runs")}>
              {r.name}
            </button>
            <span className="jr-muted">/</span>
            <button
              className="jr-history"
              title="运行记录"
              aria-label={`运行 #${r.number} · ${version}，查看运行记录`}
              onClick={() => go("runs")}
            >
              运行 #{r.number} · {version}
            </button>
            <span role="status" aria-atomic="true" className="jr-pill">
              <Icon size={14} />
              {labels[state]}
              {current && (
                <span className="sr-only">
                  {current.node.name}，{completed} / {steps.length} 已完成
                </span>
              )}
            </span>
          </div>
          <div className="jr-flex">
            <span className="jr-flex jr-muted">
              <Clock3 size={15} />
              <Timer start={r.start} end={end} />
            </span>
            <button className="jr-extra jr-low" aria-label="运行信息" onClick={showInfo}>
              <Info size={16} />
            </button>
            {canStop && panel?.kind !== "stop" ? (
              <button className="jr-line" onClick={stop}>
                <Square size={14} />
                停止运行
              </button>
            ) : state === "succeeded" ? (
              again
            ) : null}
          </div>
        </div>
        <div className="jr-body">
          <Timeline {...progress} r={r} selected={selected?.node.id} select={select} info={showInfo} folder={folder} />
          <article className="jr-main" ref={main}>
            {content()}
          </article>
        </div>
      </section>
      {confirmation && (
        <Modal
          title={
            confirmation === "retry" ? "确认重试" : confirmation === "dismiss" ? "放弃本次重试？" : "仅重试原目标？"
          }
          close={() => ask("")}
          actions={
            <button className="primary" disabled={sending} onClick={() => action(confirmation)}>
              {confirmation === "retry" ? "确认重试" : confirmation === "dismiss" ? "放弃重试" : "确认未写入"}
            </button>
          }
        >
          {confirmation === "retry" ? (
            <>
              {r.snapshot.binding.toolMode && r.snapshot.binding.toolMode !== "off" && (
                <p className="action">重试可能重复修改文件或执行命令。请先核对已执行的操作。</p>
              )}
              <p>
                {r.version ? "使用原版本 v" + r.version : "使用原测试配置"} 和原运行目录继续。
                {retry?.newer ? "已有更新成果，重试不会覆盖新文件。" : ""}
              </p>
              <small>
                复用{" "}
                {retry?.reuse.map((k) => r.snapshot.definition.nodes.find((n) => n.id === k)?.name).join("、") || "无"}
                <br />
                重新执行　{retry?.rerun.join("、") || "无"}
              </small>
            </>
          ) : confirmation === "not-written" ? (
            "只在目标尚不存在时继续原交付。"
          ) : (
            "保留已有记录和失败信息，结束后不可继续。"
          )}
        </Modal>
      )}
    </div>
  );
}
