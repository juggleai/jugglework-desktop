import { useEffect, useState, useRef } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { ArrowUpRight, ChevronRight, Clock3, Folder, Paperclip, X } from "lucide-react";
import { type Workflow, type SessionWorkflow, type Binding, type Run, blocking } from "@jugglework/types/workflows";
import { pickFile, pickDirectory } from "@/app/lib/desktop";
import { WorkflowRailIcon } from "../../design-system/navigation-rail-icons";
import { describe, ErrorContext, status, type Act } from "./controls";
import { modes } from "./permissions";
import { MaterialBox } from "./materials";
import { Plan, RunForm } from "./forms";
import type { API, Catalog } from "./client";
import { useSessionSurfaceVisible } from "../session/session-surface-visibility";
import "./workflow.css";

type Card = {
  item: SessionWorkflow;
  flow?: { name: string; revision: number; active: boolean; changed: boolean };
  latest?: Pick<Run, "id" | "state" | "mode">;
};
const scheduleLabel = (s: Binding["schedule"]) => {
  if (!s) return "手动运行";
  if (s.kind === "once") return s.localDate + " " + s.localTime;
  if (s.kind === "interval") return "每 " + s.every + { minute: " 分钟", hour: " 小时", day: " 天" }[s.unit];
  const days =
    s.frequency === "weekly"
      ? "周" + s.weekdays.map((x) => "日一二三四五六日"[x]).join("、")
      : s.frequency === "daily"
        ? "天"
        : s.frequency === "monthly"
          ? "月" + (s.dayOfMonths ?? [s.dayOfMonth]).join("、") + "日"
          : "年" + s.months.join("、") + "月" + s.dayOfMonth + "日";
  return "每" + ((s.every ?? 1) > 1 ? s.every : "") + days + " " + s.localTime;
};
type Props = { api: API; id: string; workspaceId: string; sessionId: string; newer: boolean };

/** 在会话中展示宿主核验过的候选。用户明确保存后才可以发起试运行或启用。 */
export function SessionWorkflowCard({ api, id, workspaceId, sessionId, newer }: Props) {
  const navigate = useNavigate();
  const visible = useSessionSurfaceVisible();
  const [visited, visit] = useState(false);
  const [card, setCard] = useState<Card>(),
    [draft, edit] = useState<SessionWorkflow>();
  const [busy, wait] = useState(false),
    [error, warn] = useState(""),
    [drawer, show] = useState(false);
  const [adding, changeCount] = useState(0);
  const [modal, open] = useState("");
  const [form, setup] = useState<{ w: Workflow; resources: Catalog }>();
  const path = "/workflows/session-proposals/" + id;
  const query = "?project=" + encodeURIComponent(workspaceId) + "&session=" + encodeURIComponent(sessionId);
  const current = useRef(0);
  const act: Act = (fn) => {
    if (busy) return;
    wait(true);
    warn("");
    void fn()
      .catch((e) => warn(describe(e)))
      .finally(() => wait(false));
  };
  const reload = async () => {
    const ticket = ++current.current;
    const data = await api.call<Card>(path + query);
    if (ticket === current.current) setCard(data);
  };
  const running = !!card?.latest && blocking.includes(card.latest.state);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    const refresh = () => {
      void reload().catch((e) => {
        if (live) warn(describe(e));
      });
    };
    refresh();
    window.addEventListener("focus", refresh);
    const timer = running ? setInterval(refresh, 2000) : undefined;
    return () => {
      live = false;
      current.current++;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [api, path, query, newer, running, visible]);
  useEffect(() => {
    if (!visible) {
      show(false);
      open("");
      return;
    }
    if (!drawer) return;
    visit(true);
    const hide = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !modal && !document.querySelector("dialog[open]")) show(false);
    };
    window.addEventListener("keydown", hide);
    return () => window.removeEventListener("keydown", hide);
  }, [drawer, modal, visible]);
  if (!card)
    return error ? (
      <div role="alert" className="text-sm text-dls-secondary">
        {error} <button onClick={() => act(reload)}>重试</button>
      </div>
    ) : null;
  const { item, flow, latest } = card;
  const c = draft ?? item;
  const b = c.binding;
  const nodes = c.definition.nodes.filter((n) => n.kind !== "start");
  const labels = nodes.map((n) => n.name);
  const count = Object.values(b.materials ?? {}).flat().length + Number(!!b.file);
  const missing = c.missing.filter((reason) => {
    if (reason === "选择 Markdown 文件") return !b.file;
    if (reason === "选择已存在的保存目录") return b.folder === undefined;
    if (reason === "配置两个仓库") return !b.android || !b.ios;
    if (reason === "设置定时运行的默认输入") return !!b.schedule && !!b.ask;
    const step = nodes.find((n) => reason.startsWith(n.name + " · 请重新选择"));
    if (!step) return true;
    const name = reason.slice((step.name + " · 请重新选择").length);
    return !b.materials?.[step.id]?.some(
      (ref) => (ref.kind === "paste" ? ref.name : ref.path.split(/[\\/]/).pop()) === name,
    );
  });
  const target = "/workflows/" + item.saved;
  const runPath = target + "/runs/" + latest?.id;
  const stale = newer || !!item.next;
  const setBinding = (delta: Partial<Binding>) => edit({ ...c, binding: { ...b, ...delta } });
  const save = (copy = false) =>
    act(async () => {
      const data = await api.call<Card>(path + "/save" + query, "POST", {
        copy,
        edit: draft && { definition: c.definition, binding: b },
      });
      current.current++;
      setCard(data);
      edit(undefined);
      show(false);
    });
  const launch = (kind: string) =>
    act(async () => {
      const w = await api.call<Workflow>(target);
      const resources = await api.call<Catalog>(
        "/workflows/resources?project=" + encodeURIComponent(w.binding.project ?? ""),
      );
      setup({ w, resources });
      open(kind);
    });
  const saved = !!flow;
  const ready = flow?.active && !flow.changed;
  const trial = latest?.mode === "trial";
  const success = latest?.state === "succeeded";
  const action = () => {
    if (!saved)
      return (
        <button disabled={busy || !!adding} className="primary" onClick={() => save()}>
          {item.saved ? "重新创建" : item.baseId ? "更新草稿" : missing.length ? "保存为草稿" : "保存为工作流"}
        </button>
      );
    if (running)
      return (
        <button className="primary" onClick={() => navigate(runPath)}>
          查看进度
        </button>
      );
    if (latest?.state === "needs_retry")
      return (
        <button className="primary" onClick={() => navigate(runPath + "?action=repair")}>
          AI 修复
        </button>
      );
    if (ready && success && !trial)
      return (
        <button className="primary" onClick={() => navigate(runPath)}>
          查看结果
        </button>
      );
    if (ready)
      return (
        <button disabled={busy} className="primary" onClick={() => launch("formal")}>
          立即运行
        </button>
      );
    if (trial && success && flow.revision === item.revision)
      return (
        <button disabled={busy} className="primary" onClick={() => launch("activate")}>
          启用工作流
        </button>
      );
    return (
      <button disabled={busy} className="primary" onClick={() => launch("trial")}>
        试运行
      </button>
    );
  };
  const pick = () =>
    act(async () => {
      const file = await pickFile({
        title: "选择 Markdown 文件",
        filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
      });
      if (typeof file === "string") setBinding({ file });
    });
  const folder = () =>
    act(async () => {
      const dir = await pickDirectory({});
      if (typeof dir === "string") setBinding({ folder: dir });
    });
  const close = () => {
    open("");
    warn("");
  };
  const body = (
    <>
      <div className="between">
        <b className="gap">
          <WorkflowRailIcon active size={19} />
          {flow?.name ?? c.definition.name}
        </b>
        <small>
          {stale
            ? "已有更新"
            : saved
              ? running
                ? status[latest!.state]
                : ready
                  ? "已启用"
                  : "已保存 · 草稿"
              : item.saved
                ? "已删除"
                : missing.length
                  ? "待补充 " + missing.length + " 项"
                  : item.baseId
                    ? "待确认修改"
                    : "待保存"}
        </small>
      </div>
      <div>{c.description}</div>
      <div className="sessionSteps">
        {(labels.length <= 4 ? labels : [labels[0], labels[1], "…", labels.at(-1)!]).map((n, i) => (
          <span key={i}>
            {i > 0 && <ChevronRight size={13} />}
            {n}
          </span>
        ))}
      </div>
      <div className="gap muted">
        <Folder size={14} />
        {c.projectName}
        {!!count && (
          <>
            <Paperclip size={14} />
            {count} 个材料
          </>
        )}
        <Clock3 size={14} />
        {scheduleLabel(b.schedule)}
        {b.schedule && !ready ? "（未开启）" : ""}
      </div>
      {!saved && !stale && c.change && <small>本次调整 · {c.change}</small>}
      {!stale &&
        (!saved || flow?.revision === item.revision) &&
        missing.map((s, i) => (
          <div key={i} className="between">
            <small>{s}</small>
            {!saved && s === "选择可用模型" ? (
              <small>保存后在运行设置中选择</small>
            ) : (
              <button
                className="plain sm"
                onClick={() =>
                  saved
                    ? navigate(target + "/edit")
                    : s === "选择 Markdown 文件"
                      ? pick()
                      : s.includes("保存目录")
                        ? folder()
                        : show(true)
                }
              >
                {saved ? "打开编排" : "补充设置"}
              </button>
            )}
          </div>
        ))}
      {saved && trial && success && !ready && <small>试运行已完成，未调用实际工具或交付文件。</small>}
      {error && !modal && !drawer && <small role="alert">{error}</small>}
      {stale && saved && (
        <button className="plain sm" onClick={() => navigate(target)}>
          打开工作流
          <ArrowUpRight size={14} />
        </button>
      )}
      {!stale && (
        <div className="between">
          <div className="gap">
            {saved ? (
              <button className="plain sm" onClick={() => navigate(target + (ready ? "" : "/edit"))}>
                打开工作流
                <ArrowUpRight size={14} />
              </button>
            ) : (
              <button className="plain sm" onClick={() => show(true)}>
                查看详情
                <ChevronRight size={14} />
              </button>
            )}
            {!saved && item.baseId && (
              <button disabled={busy || !!adding} className="plain sm" onClick={() => save(true)}>
                另存为新工作流
              </button>
            )}
            {ready && success && !trial ? (
              <button disabled={busy} className="plain sm" onClick={() => launch("formal")}>
                再次运行
              </button>
            ) : (
              saved &&
              latest &&
              !running && (
                <button className="plain sm" onClick={() => navigate(runPath)}>
                  {success ? "查看结果" : "查看记录"}
                </button>
              )
            )}
          </div>
          {action()}
        </div>
      )}
    </>
  );
  return (
    <div data-workflow-proposal={id} className="wf-root sessionFlow">
      {body}
      {createPortal(
        <div className="wf-root">
          <ErrorContext.Provider value={error}>
            {(visited || drawer) && !saved && !stale && (
              <aside hidden={!drawer} className="sessionFlowDrawer" aria-label="工作流详情">
                <div className="between">
                  <b>工作流详情</b>
                  <button className="icon" aria-label="关闭详情" onClick={() => show(false)}>
                    <X size={16} />
                  </button>
                </div>
                <div className="stack">
                  <label>
                    工作流名称
                    <input
                      value={c.definition.name}
                      onChange={(e) => edit({ ...c, definition: { ...c.definition, name: e.target.value } })}
                    />
                  </label>
                  <b>执行步骤</b>
                  {nodes.map((n, i) => (
                    <details key={n.id}>
                      <summary>
                        {i + 1}　{n.name}
                      </summary>
                      {n.kind === "agent" ? (
                        <>
                          <MaterialBox
                            api={api}
                            project={b.project}
                            items={b.materials?.[n.id] ?? []}
                            busy={(v) => changeCount((x) => x + (v ? 1 : -1))}
                            change={(refs) => setBinding({ materials: { ...b.materials, [n.id]: refs } })}
                          >
                            <textarea
                              aria-label={n.name + "的任务要求"}
                              rows={5}
                              value={n.prompt}
                              onChange={(e) =>
                                edit({
                                  ...c,
                                  definition: {
                                    ...c.definition,
                                    nodes: c.definition.nodes.map((x) =>
                                      x.id === n.id ? { ...n, prompt: e.target.value } : x,
                                    ),
                                  },
                                })
                              }
                            />
                          </MaterialBox>
                          <small>输出 · {n.rules.outputName}</small>
                        </>
                      ) : n.kind === "readFile" ? (
                        <>
                          <small>{b.file || "每次运行时选择"}</small>
                          <button onClick={pick}>选择文件</button>
                        </>
                      ) : n.kind === "end" ? (
                        <small>{b.filename}</small>
                      ) : n.kind === "readPR" ? (
                        <input
                          aria-label={n.name}
                          placeholder="账号/仓库"
                          value={b[n.rules.platform] ?? ""}
                          onChange={(e) => setBinding({ [n.rules.platform]: e.target.value })}
                        />
                      ) : (
                        <small>{n.kind === "review" ? "保存前等待人工确认" : "核对原始来源"}</small>
                      )}
                    </details>
                  ))}
                  <b>运行设置</b>
                  <div className="between">
                    项目<span>{c.projectName}</span>
                  </div>
                  <div className="between">
                    工作流模型<span>{c.modelName || "待配置"}</span>
                  </div>
                  <div className="between">
                    AI 工具权限<span>{modes[b.toolMode ?? "off"]}</span>
                  </div>
                  <div className="between">
                    触发方式
                    <button className="plain" onClick={() => open("schedule")}>
                      {scheduleLabel(b.schedule)}
                      <ChevronRight size={14} />
                    </button>
                  </div>
                  {!nodes.some((n) => n.kind === "readFile" || n.kind === "readPR") && (
                    <>
                      <label>
                        输入方式
                        <select
                          value={b.ask ? "ask" : "default"}
                          onChange={(e) => setBinding({ ask: e.target.value === "ask", text: "" })}
                        >
                          <option value="ask" disabled={!!b.schedule}>
                            每次运行前填写
                          </option>
                          <option value="default">使用默认内容</option>
                        </select>
                      </label>
                      {!b.ask && (
                        <label>
                          默认输入
                          <textarea
                            value={b.text ?? ""}
                            placeholder="可选"
                            onChange={(e) => setBinding({ text: e.target.value })}
                          />
                        </label>
                      )}
                    </>
                  )}
                  <div className="between">
                    保存位置
                    <button className="plain" onClick={folder}>
                      选择文件夹
                    </button>
                  </div>
                  <small>{b.folder || "本次运行目录 / outputs"}</small>
                  {b.folder && (
                    <button className="plain" onClick={() => setBinding({ folder: "" })}>
                      恢复默认
                    </button>
                  )}
                  <label>
                    文件名
                    <input value={b.filename ?? ""} onChange={(e) => setBinding({ filename: e.target.value })} />
                  </label>
                </div>
                {error && <small role="alert">{error}</small>}
                <footer className="between">
                  <small>保存后不会自动执行</small>
                  {action()}
                </footer>
              </aside>
            )}
            {modal === "schedule" && (
              <Plan
                api={api}
                w={{ ...c, models: {}, revision: 1, counter: 0, updated: 0, planRevision: 0 }}
                close={close}
                act={act}
                open={close}
                save={(binding) => {
                  edit({ ...c, binding });
                  close();
                }}
              />
            )}
            {modal && modal !== "schedule" && form && (
              <RunForm
                key={modal}
                api={api}
                w={form.w}
                resources={form.resources}
                act={act}
                close={close}
                open={open}
                kind={modal}
                nodeId=""
                onUpdate={(w) => setup({ ...form, w })}
                save={(binding) =>
                  act(async () => {
                    const w = await api.call<Workflow>(target + "/draft", "PUT", {
                      baseRevision: form.w.revision,
                      definition: form.w.definition,
                      positions: form.w.positions,
                      binding,
                    });
                    setup({ ...form, w });
                    open("activate");
                  })
                }
                onRun={async (request) => {
                  await api.call(target + "/runs", "POST", request);
                  close();
                  await reload();
                }}
                onActivate={async (models, confirmFull) => {
                  await api.call(target + "/activate", "POST", { baseRevision: form.w.revision, models, confirmFull });
                  close();
                  await reload();
                }}
              />
            )}
          </ErrorContext.Provider>
        </div>,
        document.body,
      )}
    </div>
  );
}
