import { JuggleWorkServerError } from "@/app/lib/jugglework-server";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { modelName } from "./model";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  AlarmClock,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Clock3,
  Ellipsis,
  FileUp,
  FlaskConical,
  Folder,
  HardDrive,
  History as HistoryIcon,
  LayoutGrid,
  Pencil,
  Play,
  Plus,
  Share2,
  Sparkles,
  Trash2,
  Undo2,
} from "lucide-react";
import {
  ordered,
  validateDefinition,
  type Definition,
  type Draft,
  type Workflow,
  type Overview,
  type Run,
  type Model,
} from "@jugglework/types/workflows";
import { pickWorkflow, saveFileContent } from "@/app/lib/desktop";
import { templates } from "./templates";
import type { API, Catalog, Summary, Detail } from "./client";
import { Editor } from "./editor";
import { RunForm, Plan } from "./forms";
import { Assistant, Steps } from "./ai";
import { modes as accessModes } from "./permissions";
import { History, Results } from "./history";
import { RunView } from "./run-view";
import { WorkflowRailIcon } from "../../design-system/navigation-rail-icons";
import { Field, Modal, describe, status, time, ErrorContext, type Act } from "./controls";
import { AppSecondarySidebarTopControls } from "../../shell/app-secondary-sidebar-top-controls";
import { useUiStateStore } from "../../shell/ui-state-store";
import "./workflow.css";

type Index = { items: Summary[]; total: number; available: boolean; failed?: number };
type Import = { name: string; previewId: string; definition: Definition };
const triggers = { once: "只运行一次", calendar: "按日历重复", interval: "固定间隔" };
function WorkflowStatus({ item }: { item: Summary }) {
  if (item.remoteDeleted) return <small>云端已删除</small>;
  const draft = !item.version ? "草稿" : item.hasDraftChanges ? "有未启用的修改" : "";
  const sync = item.conflict ? "云端有更新" : item.syncError ? "同步失败" : "";
  const label = [sync, draft].filter(Boolean).join(" · ");
  return label ? <small title={label}>{label}</small> : null;
}
const activeLabel = (r: Run) =>
  r.mode !== "formal"
    ? "查看试运行"
    : r.state === "waiting_permission"
      ? "查看授权"
      : r.state === "waiting_review"
        ? "查看待确认内容"
        : r.state === "verifying_delivery"
          ? "核对保存状态"
          : "查看进度";
const modes = ["rewrite", "repair", "optimize", "segment", "workflow"];
const asDraft = (w: Workflow): Draft => ({ definition: w.definition, binding: w.binding, positions: w.positions });

/** 工作流独立导航与结果工作台。 */
export function WorkflowPage({ client, issue, retry }: { client?: API; issue?: string; retry?: () => void }) {
  if (client) return <Workbench key={client.scope} api={client} issue={issue} retry={retry} />;
  return (
    <div className="wf-root">
      <div className="ready" role="status">
        {issue ? (
          <>
            <p>{issue}</p>
            <button onClick={retry}>重新连接</button>
          </>
        ) : (
          "正在连接本机工作流服务…"
        )}
      </div>
    </div>
  );
}
function Workbench({ api, issue, retry }: { api: API; issue?: string; retry?: () => void }) {
  const { pathname, search } = useLocation(),
    navigate = useNavigate();
  const [, , id, tab, runId] = pathname.split("/");
  const plans = search.includes("plans=1");
  const [materialJobs, addJob] = useState(0);
  const [runLoadError, setRunLoadError] = useState("");
  const [resourceError, resourceWarn] = useState("");
  const [loaded, ready] = useState(false);
  const [templatesOpen, showTemplates] = useState(true);
  const [applying, setApplying] = useState("");
  const [syncing, sync] = useState(false),
    [syncMessage, reportSync] = useState("");
  const [index, update] = useState<Index>({ items: [], total: 0, available: false });
  const [current, set] = useState<Workflow>(),
    [overview, summary] = useState<Overview>(),
    [detail, show] = useState<Detail>();
  const [resources, catalog] = useState<Catalog>({ projects: [], models: [], agents: [] });
  const [modal, popup] = useState(""),
    [nodeId, target] = useState(""),
    [name, rename] = useState(""),
    [goal, input] = useState(""),
    [imported, read] = useState<Import>(),
    [generated, generatedDraft] = useState<Definition>();
  const sidebarOpen = useUiStateStore((state) => state.sidebarOpen);
  const toggleSidebar = useUiStateStore((state) => state.toggleSidebar);
  const [selection, select] = useState<string[]>([]),
    [segment, scope] = useState(false),
    [query, filter] = useState("");
  const [error, warn] = useState(""),
    [pending, mark] = useState(false),
    [busy, wait] = useState(false),
    [revision, reload] = useState(0);
  const [selectedId, pickNode] = useState<string>();
  const [undo, stack] = useState<{ draft: Draft; node?: string }[]>([]);
  const version = useRef(0),
    buffer = useRef<Workflow | undefined>(undefined),
    timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    serial = useRef(Promise.resolve()),
    dirty = useRef(false);
  const container = useRef<HTMLDivElement>(null),
    scroll = useRef(0),
    abort = useRef<AbortController | undefined>(undefined);
  const path = "/workflows/" + id;
  const w = current?.id === id ? current : undefined;
  const go = (suffix: string) => navigate(path + (suffix ? "/" + suffix : ""));
  const refresh = () => reload((n) => n + 1);
  const close = () => {
    abort.current?.abort();
    popup("");
    warn("");
    refresh();
  };
  const act: Act = (fn) => {
    warn("");
    void fn().catch((e) => warn(describe(e)));
  };
  function flush() {
    clearTimeout(timer.current);
    const save = async () => {
      const current = buffer.current;
      if (!current || !dirty.current) return;
      const stamp = version.current;
      const result = await api.call<Workflow>("/workflows/" + current.id + "/draft", "PUT", {
        baseRevision: current.revision,
        ...asDraft(current),
      });
      if (buffer.current?.id !== current.id) return;
      if (stamp !== version.current) {
        buffer.current = { ...buffer.current, revision: result.revision };
        return;
      }
      buffer.current = result;
      set(result);
      dirty.current = false;
      mark(false);
      warn("");
      refresh();
    };
    const task = serial.current.then(save);
    serial.current = task.catch(() => {});
    return task;
  }
  function change(patch: Partial<Draft>, remember = true) {
    const old = buffer.current!;
    if (remember) stack((s) => [...s.slice(-39), { draft: asDraft(old), node: selectedId }]);
    buffer.current = { ...old, ...patch };
    set(buffer.current);
    mark(true);
    dirty.current = true;
    version.current++;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => act(flush), 450);
  }
  function apply(updated: Workflow) {
    if (w) {
      stack((s) => [...s.slice(-39), { draft: asDraft(w), node: selectedId }]);
      const inserted = updated.definition.nodes.find((n) => !w.definition.nodes.some((old) => old.id === n.id));
      if (inserted || !updated.definition.nodes.some((n) => n.id === selectedId)) pickNode(inserted?.id);
      select([]);
    }
    buffer.current = updated;
    set(updated);
    scope(false);
    close();
    go("edit");
  }
  const open = (key: string, node = "") =>
    act(async () => {
      if (materialJobs) throw Error("请等待材料添加完成");
      if (dirty.current) await flush();
      if (dirty.current) return;
      const flow = buffer.current;
      if (["share", "activate", "trial"].includes(key) && flow) validateDefinition(flow.definition);
      if (key === "storage") reportSync("");
      if (key === "rename") rename(flow?.definition.name ?? "");
      if (key === "create") {
        input("");
        generatedDraft(undefined);
      }
      target(node);
      popup(key);
    });
  useEffect(() => {
    return () => {
      if (dirty.current && buffer.current?.id === id) {
        clearTimeout(timer.current);
        const outgoing = buffer.current;
        void api
          .call("/workflows/" + id + "/draft", "PUT", { baseRevision: outgoing.revision, ...asDraft(outgoing) })
          .catch(() => {});
      }
    };
  }, [id]);
  useEffect(() => {
    warn("");
    scope(false);
    select([]);
    stack([]);
    pickNode(undefined);
    buffer.current = undefined;
    set(undefined);
    dirty.current = false;
    mark(false);
    summary(undefined);
    show(undefined);
    version.current++;
  }, [id]);
  useEffect(() => {
    popup("");
    warn("");
    scope(false);
    setRunLoadError("");
    show(undefined);
  }, [pathname]);
  useEffect(() => {
    let live = true;
    const load = async () => {
      const first = await api.call<Index>("/workflows?limit=100");
      for (let i = 100; i < first.total; i += 100)
        first.items.push(...(await api.call<Index>("/workflows?offset=" + i + "&limit=100")).items);
      if (!live) return;
      update(first);
      ready(true);
      if (!id) return;
      if (buffer.current?.deleted && !first.items.some((x) => x.id === id)) {
        navigate("/workflows", { replace: true });
        return;
      }
      const [flow, o] = await Promise.all([api.call<Workflow>(path), api.call<Overview>(path + "/overview")]);
      if (!live) return;
      if (!dirty.current && !modal) {
        buffer.current = flow;
        set(flow);
      }
      summary(o);
      const rid = runId || (!tab ? o.lastSuccess?.id : undefined);
      if (rid) {
        const r = await api.call<Detail>("/workflow-runs/" + rid);
        if (!live) return;
        if (r.workflowId !== id || r.id !== rid) throw Error("本机没有该次记录");
        show(r);
        setRunLoadError("");
      } else show(undefined);
    };
    let loading = false;
    const run = () => {
      if (loading) return;
      loading = true;
      void load()
        .catch((e) => {
          if (live) {
            if (!runId) return warn(describe(e));
            // 暂时断连时保留当前详情及未提交的正文，记录失效或主体不匹配则立即移除。
            const transient =
              e instanceof JuggleWorkServerError
                ? e.status >= 500
                : e instanceof TypeError || /timed out|network|failed to fetch|ECONNREFUSED/i.test(describe(e));
            if (!transient) show(undefined);
            setRunLoadError(transient ? "运行详情暂时无法刷新，正在自动重试。" : describe(e));
          }
        })
        .finally(() => (loading = false));
    };
    run();
    const handle = setInterval(
      () => {
        if (!modal && !dirty.current) run();
      },
      runId ? 1600 : 6000,
    );
    return () => {
      live = false;
      clearInterval(handle);
    };
  }, [api, pathname, search, revision, modal]);
  useEffect(() => {
    let live = true;
    void api
      .call<Catalog>("/workflows/resources?project=" + encodeURIComponent(w?.binding.project || ""))
      .then((x) => {
        if (live) {
          catalog(x);
          resourceWarn("");
        }
      })
      .catch(() => {
        if (live) {
          catalog((old) => ({ ...old, models: [], agents: [], defaultModel: undefined }));
          resourceWarn("无法加载本机模型和助手，请检查项目连接。");
        }
      });
    return () => {
      live = false;
    };
  }, [id, w?.binding.project, modal, revision, api]);
  useEffect(() => {
    if (!id && container.current) container.current.scrollTop = scroll.current;
  }, [id, index.total]);
  useEffect(() => {
    if (!runId || detail?.id !== runId || !w || new URLSearchParams(search).get("action") !== "repair") return;
    navigate(pathname, { replace: true });
    popup("repair");
  }, [runId, detail?.id, w?.id, search]);
  const list = index.items.filter((x) => !x.deleted),
    visible = list.filter((x) =>
      plans ? x.scheduled && !x.remoteDeleted : x.name.toLowerCase().includes(query.trim().toLowerCase()),
    ),
    alerts = list.flatMap((x) => x.alerts);
  const library = !id,
    history = tab === "runs" && !runId,
    edit = !!w && !history && !runId && (tab === "edit" || !w.active) && !w.deleted && !w.remoteDeleted;
  const home = !!w && !history && !runId && !edit && !w.deleted && !w.remoteDeleted;
  const missingAgent = edit && !w?.definition.nodes.some((n) => n.kind === "agent");
  const changed = !!(pending || overview?.hasDraftChanges || !w?.active || w?.paused);
  const block = overview?.blockingRun;
  const [narrow, resize] = useState(window.innerWidth <= 1160);
  useEffect(() => {
    const check = () => resize(window.innerWidth <= 1160);
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);
  const hidden = !sidebarOpen || narrow;
  const move = (to: string) =>
    act(async () => {
      await flush();
      if (dirty.current) return;
      if (container.current) scroll.current = container.current.scrollTop;
      close();
      navigate(to);
    });
  const tabs = w && (
    <>
      {w.active && !w.deleted && !w.remoteDeleted && (
        <button className={"tab " + (home ? "on" : "")} onClick={() => move(path)}>
          概览
        </button>
      )}
      {!w.deleted && !w.remoteDeleted && (
        <button className={"tab " + (edit ? "on" : "")} onClick={() => move(path + "/edit")}>
          编排{home && changed && <span className="unsaved" />}
        </button>
      )}
      <button className={"tab " + (history || runId ? "on" : "")} onClick={() => move(path + "/runs")}>
        运行记录
      </button>
    </>
  );
  const sidebar = (
    <>
      <button className={"side " + (library && !plans ? "active" : "")} onClick={() => move("/workflows")}>
        <LayoutGrid size={16} />
        <span className="grow" style={{ textAlign: "left" }}>
          全部工作流
        </span>
        {!!alerts.length && <span className="num">{alerts.length}</span>}
      </button>
      <div className="between group">
        我的工作流
        <button className="icon" title="新建工作流" aria-label="新建工作流" onClick={() => open("create")}>
          <Plus size={16} />
        </button>
      </div>
      {list.map((x) => (
        <button
          key={x.id}
          className={"side " + (x.id === id ? "active" : "")}
          onClick={() => move("/workflows/" + x.id)}
        >
          <WorkflowRailIcon active={x.id === id} size={16} />
          <span className="cut" title={x.name}>
            {x.name}
          </span>
        </button>
      ))}
      <div className="group">本机</div>
      <button className={"side " + (library && plans ? "active" : "")} onClick={() => move("/workflows?plans=1")}>
        <AlarmClock size={16} />
        工作流计划
      </button>
      <button className="side" onClick={() => open("storage")}>
        <HardDrive size={16} />
        存储与同步
      </button>
    </>
  );
  const runButton = block ? (
    <button className="primary" onClick={() => go("runs/" + block.id)}>
      {activeLabel(block)}
      <ArrowRight size={15} />
    </button>
  ) : (
    <button className="primary" onClick={() => open("formal")}>
      <Play size={15} />
      {changed ? "运行 v" + w?.active?.version : overview?.latestAttempt?.state === "needs_retry" ? "新建运行" : "运行"}
    </button>
  );
  const pick = () =>
    act(async () => {
      const data = await pickWorkflow();
      if (!data) return;
      const item = await api.call<Import>("/workflows/import-preview", "POST", { data });
      read(item);
      rename(item.name);
      popup("import");
    });
  const created = (flow: Workflow) => {
    close();
    navigate("/workflows/" + flow.id + "/edit");
  };
  const create = (definition?: Definition, askForText = false) =>
    act(async () => {
      if (applying) return;
      setApplying(definition?.name ?? "未命名工作流");
      try {
        created(await api.call<Workflow>("/workflows", "POST", { definition, askForText }));
      } finally {
        setApplying("");
      }
    });
  const templateGrid = (compact: boolean) => (
    <div className={"templateGrid" + (compact ? " compact" : "")} role="group" aria-label="常用模板">
      {templates.map(({ definition, description, Icon, tone, askForText }) => (
        <button
          key={definition.name}
          className="templateCard"
          aria-label={"使用" + definition.name + "模板"}
          aria-description={description}
          disabled={!!applying || busy}
          onClick={() => create(definition, askForText)}
        >
          <span className={"tile " + tone}>
            <Icon size={19} />
          </span>
          <b>{definition.name}</b>
          <small>{description}</small>
          <span className="templateUse">
            {applying === definition.name ? (
              "创建中…"
            ) : compact ? (
              <Plus size={16} />
            ) : (
              <>
                使用模板 <ArrowRight size={14} />
              </>
            )}
          </span>
        </button>
      ))}
    </div>
  );
  const common = w
    ? {
        api,
        w,
        close,
        act,
        resources,
        save: (binding: Workflow["binding"]) => {
          change({ binding });
          if (modal === "configureBeforeActivation") open("activate");
          else if (modal === "configureBeforeSchedule") open("schedule");
          else close();
        },
        open,
        go,
        refresh,
      }
    : null;
  const row = index.items.find((x) => x.id === nodeId);
  return (
    <ErrorContext.Provider
      value={
        error ||
        ([
          "activate",
          "configureBeforeActivation",
          "configureBeforeSchedule",
          "resources",
          "formal",
          "trial",
          "step",
          "create",
        ].includes(modal)
          ? resourceError
          : "")
      }
    >
      <AppSecondarySidebarTopControls
        sidebarOpen={!hidden}
        onToggleSidebar={() => (narrow ? open("menu") : toggleSidebar())}
      />
      <div className="wf-root">
        {!hidden && (
          <nav data-app-secondary-sidebar-frame>
            <div className="navTitle">
              <b>工作流</b>
            </div>
            {sidebar}
          </nav>
        )}
        <section className="workArea">
          {runId ? null : home ? (
            <div className={"bar quickTop " + (hidden ? "compact" : "")}>
              <h3 className="cut resultName" title={w.active?.definition.name}>
                {w.active?.definition.name}
              </h3>
              <span className="sep" />
              {tabs}
              <div className="grow" />
              <button className="plain quickClock" onClick={() => open("info")}>
                <Clock3 size={15} />
                <span>
                  {w.paused
                    ? "计划已暂停"
                    : w.nextAt
                      ? "下次 " + time(w.nextAt)
                      : w.active?.binding.schedule?.kind === "once"
                        ? "预约已结束"
                        : "仅手动"}
                </span>
              </button>
              {(block || overview?.latestAttempt) && runButton}
            </div>
          ) : (
            <>
              <header>
                {library ? (
                  <b>{plans ? "工作流计划" : "工作流"}</b>
                ) : (
                  <>
                    <button className="crumb" onClick={() => move("/workflows")}>
                      工作流
                    </button>
                    <ChevronRight size={14} />
                    <h3 className="cut" title={w?.definition.name}>
                      {w?.definition.name}
                    </h3>
                    {edit && (
                      <button
                        className="icon"
                        title="重命名工作流"
                        aria-label="重命名工作流"
                        onClick={() => open("rename")}
                      >
                        <Pencil size={14} />
                      </button>
                    )}
                    {edit && w?.active && <small className="activeVersion">已启用 v{w.active.version}</small>}
                  </>
                )}
                <div className="grow" />
                {library && !plans ? (
                  <>
                    <button onClick={pick}>
                      <FileUp size={15} />
                      导入工作流
                    </button>
                    <button className="primary" onClick={() => open("create")}>
                      <Plus size={15} />
                      新建工作流
                    </button>
                  </>
                ) : (
                  edit && (
                    <>
                      <span className="saved" role="status">
                        {pending
                          ? error
                            ? "保存失败"
                            : "正在保存…"
                          : !w.active
                            ? "草稿已保存"
                            : overview?.hasDraftChanges
                              ? "有未启用的修改"
                              : null}
                      </span>
                      <button className="ai" disabled={missingAgent || !!materialJobs} onClick={() => open("ai")}>
                        <Sparkles size={15} />
                        AI 调整
                      </button>
                      <button disabled={!!block || missingAgent || !!materialJobs} onClick={() => open("trial")}>
                        <FlaskConical size={15} />
                        试运行
                      </button>
                      {changed ? (
                        <button
                          className="primary"
                          disabled={missingAgent || !!materialJobs}
                          onClick={() => open("activate")}
                        >
                          <Check size={15} />
                          {w.active ? "启用新版" : "启用工作流"}
                        </button>
                      ) : (
                        runButton
                      )}
                    </>
                  )
                )}
              </header>
              {w && (
                <div className="bar">
                  {tabs}
                  <div className="grow" />
                  {edit && (
                    <>
                      {!!undo.length && (
                        <button
                          className="plain"
                          onClick={() => {
                            const last = undo.at(-1)!;
                            change(last.draft, false);
                            pickNode(last.node);
                            stack(undo.slice(0, -1));
                          }}
                        >
                          <Undo2 size={15} />
                          撤销
                        </button>
                      )}
                      <button className="plain" disabled={missingAgent || !!materialJobs} onClick={() => open("share")}>
                        <Share2 size={15} />
                        分享文件
                      </button>
                      <span className="sep" />
                      <button className="plain" onClick={() => open("resources")}>
                        <Folder size={15} />
                        运行设置
                      </button>
                      <span className="sep" />
                      <button className="plain" onClick={() => open("schedule")}>
                        <Clock3 size={15} />
                        {w.binding.schedule ? triggers[w.binding.schedule.kind] : "仅手动"}
                      </button>
                    </>
                  )}
                </div>
              )}
            </>
          )}
          {runId && runLoadError && !modal && (
            <div role="alert" className="action between">
              <span>{runLoadError}</span>
              {detail?.id !== runId && <button onClick={() => move("/workflows")}>返回工作流</button>}
              <button onClick={refresh}>重试</button>
            </div>
          )}
          {runId && detail?.id !== runId && !runLoadError && !error && (
            <div className="ready" role="status">
              正在加载运行详情…
            </div>
          )}
          {issue && !modal && (
            <div className="action between" role="alert">
              {issue}
              <button onClick={retry}>重新连接</button>
            </div>
          )}
          {resourceError && edit && !error && !modal && (
            <div role="alert" className="action between">
              {resourceError}
              <button onClick={refresh}>重新加载</button>
            </div>
          )}
          {error && !modal && (
            <div role="alert" className="action between">
              <span>{error}</span>
              {id && (!w || runId) && <button onClick={() => move("/workflows")}>返回工作流</button>}
              <button
                onClick={() => {
                  warn("");
                  if (pending) act(flush);
                  else refresh();
                }}
              >
                重试
              </button>
            </div>
          )}
          {w?.syncError && !w.remote && (
            <div className="importBanner">
              {w.syncError}　<button onClick={() => open("storage")}>存储与同步</button>
            </div>
          )}
          {w?.remote && (
            <div className="importBanner">
              云端有更新　<button onClick={() => open("diff")}>查看差异</button>
            </div>
          )}
          {library ? (
            <div className="content" ref={container}>
              <div className="between">
                <h1>{plans ? "工作流计划" : "全部工作流"}</h1>
                {!plans && (!!list.length || !!query) && (
                  <input
                    type="search"
                    aria-label="搜索工作流"
                    style={{ width: 215, padding: "6px 11px" }}
                    placeholder="搜索工作流"
                    value={query}
                    onChange={(e) => filter(e.target.value)}
                  />
                )}
              </div>
              {plans && <small>由这台电脑执行，退出 Desktop 后暂停。修改计划请前往编排。</small>}
              {!plans && !!alerts.length && (
                <>
                  <h3 className="section">需要处理　{alerts.length}</h3>
                  {alerts.map((r) => (
                    <div className="action between" key={r.id}>
                      <b>
                        {r.name}　#{r.number} · {r.error || status[r.state]}
                      </b>
                      <button onClick={() => move("/workflows/" + r.workflowId + "/runs/" + r.id)}>
                        {r.state === "needs_retry" ? "查看失败" : activeLabel(r)}
                      </button>
                    </div>
                  ))}
                </>
              )}
              {loaded && !plans && !query.trim() && (
                <section className="templateShelf">
                  <div className="between">
                    <h2>常用模板</h2>
                    {list.length > 0 && (
                      <button
                        className="plain sm"
                        aria-expanded={templatesOpen}
                        onClick={() => showTemplates(!templatesOpen)}
                      >
                        {templatesOpen ? "收起模板" : "展开模板"}
                        <ChevronDown size={14} style={{ transform: templatesOpen ? "rotate(180deg)" : undefined }} />
                      </button>
                    )}
                  </div>
                  {!list.length && <p className="muted">选择模板创建独立草稿，修改步骤和运行设置后再启用。</p>}
                  {(!list.length || templatesOpen) && templateGrid(!!list.length)}
                </section>
              )}
              {!loaded ? (
                !error && (
                  <div className="ready" role="status">
                    正在读取工作流…
                  </div>
                )
              ) : !visible.length && plans ? (
                <div className="ready">
                  <h1>暂无自动运行计划</h1>
                  <p>打开工作流的「编排」，点击「仅手动」设置计划，再确认启用。</p>
                  <button onClick={() => move("/workflows")}>查看全部工作流</button>
                </div>
              ) : !list.length && !query.trim() ? null : !visible.length ? (
                <div className="ready" role="status">
                  <h1>没有匹配的工作流</h1>
                  <p>请尝试其他名称，或清除当前搜索。</p>
                  <button onClick={() => filter("")}>清除搜索</button>
                </div>
              ) : (
                <>
                  <div className="list head section">
                    <span>工作流</span>
                    <span>下次运行</span>
                    <span>最近运行</span>
                    <span>操作</span>
                  </div>
                  {visible.map((x) => (
                    <div className="list entry" key={x.id}>
                      <button className="left plain" onClick={() => move("/workflows/" + x.id)}>
                        <span className="tile">
                          <WorkflowRailIcon active={false} size={18} />
                        </span>
                        <div className="grow">
                          <b className="cut" title={x.name}>
                            {x.name}
                          </b>
                          <WorkflowStatus item={x} />
                        </div>
                      </button>
                      <span>
                        {x.remoteDeleted
                          ? "已停止"
                          : x.paused
                            ? "计划已暂停"
                            : x.nextAt
                              ? time(x.nextAt)
                              : x.trigger === "once"
                                ? "预约已结束"
                                : x.version
                                  ? "仅手动"
                                  : "未启用"}
                        {x.trigger && x.nextAt && !x.paused && <small>{triggers[x.trigger]}</small>}
                      </span>
                      <span>
                        {x.latest ? (
                          <button
                            className="plain sm"
                            onClick={() => move("/workflows/" + x.id + "/runs/" + x.latest!.id)}
                          >
                            {status[x.latest.state]}
                            <ChevronRight size={13} />
                          </button>
                        ) : (
                          "暂无记录"
                        )}
                      </span>
                      <div className="gap">
                        <button onClick={() => move("/workflows/" + x.id + (plans ? "/edit" : ""))}>
                          {x.remoteDeleted ? "查看" : plans ? "修改" : x.version ? "概览" : "编排"}
                        </button>
                        <DropdownMenu modal={false}>
                          <DropdownMenuTrigger
                            id={"workflow-more-" + x.id}
                            className="icon"
                            aria-label={x.name + "的更多操作"}
                            title="更多操作"
                          >
                            <Ellipsis size={16} />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" sideOffset={4} className="w-56">
                            <DropdownMenuItem onClick={() => move("/workflows/" + x.id + "/runs")}>
                              <HistoryIcon />
                              运行记录
                            </DropdownMenuItem>
                            {!x.remoteDeleted && (
                              <DropdownMenuItem onClick={() => move("/workflows/" + x.id + "/edit")}>
                                <Pencil />
                                编排与分享
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive" onClick={() => open("delete", x.id)}>
                              <Trash2 />
                              {x.remoteDeleted ? "移除本机副本" : "删除工作流"}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                  ))}
                </>
              )}
              {index.items.some((x) => x.deleted) && (
                <details className="section">
                  <summary>已删除工作流的记录</summary>
                  {index.items
                    .filter((x) => x.deleted)
                    .map((x) => (
                      <button key={x.id} onClick={() => move("/workflows/" + x.id + "/runs")}>
                        {x.name} · {x.count} 条
                        {x.conflict ? " · 云端有更新，请查看差异" : x.pending ? " · 删除待同步" : ""}
                      </button>
                    ))}
                </details>
              )}
            </div>
          ) : (
            common &&
            w && (
              <>
                {edit && (
                  <Editor
                    api={api}
                    adding={(on) => addJob((count) => count + (on ? 1 : -1))}
                    selectedId={selectedId}
                    pick={pickNode}
                    w={w}
                    resources={resources}
                    save={change}
                    open={open}
                    selection={selection}
                    select={select}
                    scope={segment}
                    setScope={scope}
                    chooseModel={(id, model) =>
                      act(async () => {
                        await flush();
                        const updated = await api.call<Workflow>(path + "/bindings", "PUT", {
                          baseRevision: buffer.current!.revision,
                          nodeId: id,
                          model,
                        });
                        buffer.current = updated;
                        set(updated);
                        refresh();
                      })
                    }
                  />
                )}
                {home && overview && (
                  <Results
                    {...common}
                    overview={overview}
                    r={detail?.id === overview.lastSuccess?.id ? detail : undefined}
                  />
                )}
                {history && <History {...common} />}
                {runId && detail?.id === runId && (
                  <RunView key={runId} {...common} r={detail} compact={hidden} block={block} />
                )}
                {w.remoteDeleted && !history && !runId && (
                  <div className="ready">
                    <p>云端已删除，已停止未来计划。</p>
                    <button onClick={() => create(w.definition)}>另存为新工作流</button>
                  </div>
                )}
              </>
            )
          )}
        </section>

        {modal === "menu" && (
          <Modal title="工作流" close={close}>
            <div className="stack">{sidebar}</div>
          </Modal>
        )}
        {modal === "storage" && (
          <Modal title="存储与同步" close={close}>
            <b>{index.available ? "已连接个人同步服务" : "仅本机或等待连接"}</b>
            <p>
              仅同步已启用的名称、节点、连线、任务要求和规则。对话与运行记录仅存本机。重装后需重新配置项目、模型、独立步骤、材料、工具权限和计划。
            </p>
            <small>
              运行记录仅在本机。中间文件保存在系统文档目录 JuggleWork / Workflows 下，结束 30
              天后自动回收。清理历史不会删除交付文件。
            </small>
            {index.available && !!index.failed && (
              <p role="alert">有 {index.failed} 个工作流未能同步，请检查连接或更新客户端后重试。</p>
            )}
            {index.items
              .filter((x) => !x.conflict && (x.syncError || x.pending))
              .map((x) => (
                <small key={x.id}>
                  {x.name} · {x.syncError || (x.deleted ? "删除待同步" : "待同步")}
                </small>
              ))}
            {syncMessage && <p role="status">{syncMessage}</p>}
            <button
              disabled={syncing}
              onClick={() =>
                act(async () => {
                  sync(true);
                  reportSync("");
                  try {
                    const result = await api.call<{ available: boolean; failed?: number }>("/workflows/sync", "POST");
                    reportSync(
                      result.available
                        ? result.failed
                          ? ""
                          : "已刷新同步状态。"
                        : "暂时无法同步。可以继续在本机工作，连接恢复后会自动重试。",
                    );
                    refresh();
                  } finally {
                    sync(false);
                  }
                })
              }
            >
              {syncing ? "同步中…" : "立即同步"}
            </button>
          </Modal>
        )}
        {modal === "create" && (
          <Modal title="新建工作流" close={close}>
            {generated ? (
              <>
                <b>{generated.name}</b>
                <Steps d={generated} />
                <button className="primary" onClick={() => create(generated)}>
                  创建草稿
                </button>
                <button onClick={() => generatedDraft(undefined)}>返回修改</button>
              </>
            ) : (
              <>
                <Field
                  title="描述你想拿到的结果"
                  hint={"仅把本次描述发给 " + modelName(resources.defaultModel, resources)}
                >
                  <textarea
                    data-focus
                    rows={3}
                    value={goal}
                    onChange={(e) => input(e.target.value)}
                    placeholder="例如，把本周工作记录整理成周报，列出成果、风险和下周计划。"
                  />
                </Field>
                <button
                  className="primary"
                  disabled={!goal.trim() || busy || !resources.defaultModel}
                  onClick={() =>
                    act(async () => {
                      const controller = new AbortController();
                      abort.current = controller;
                      wait(true);
                      try {
                        const d = await api.call<Definition>(
                          "/workflows/generate",
                          "POST",
                          { instruction: goal, model: resources.defaultModel },
                          controller.signal,
                        );
                        if (!controller.signal.aborted) generatedDraft(d);
                      } finally {
                        wait(false);
                      }
                    })
                  }
                >
                  <Sparkles size={16} />
                  {busy ? "生成中…" : "AI 生成草稿"}
                </button>
                {!resources.defaultModel && (
                  <small>设置 Desktop 默认模型后可用 AI 生成。也可以先使用模板或从空白开始。</small>
                )}
                <button className="pick" disabled={!!applying || busy} onClick={() => create()}>
                  <Plus size={18} />
                  <div>
                    从空白开始<small>先设置输入和结果，再插入处理步骤。</small>
                  </div>
                </button>
                <div className="templateShelf">
                  <h3>常用模板</h3>
                  {templateGrid(true)}
                </div>
              </>
            )}
          </Modal>
        )}
        {modal === "import" && imported && (
          <Modal
            title="导入工作流"
            close={close}
            actions={
              <>
                <button onClick={close}>取消</button>
                <button
                  className="primary"
                  disabled={!name.trim()}
                  onClick={() =>
                    act(async () =>
                      created(await api.call("/workflows/import", "POST", { previewId: imported.previewId, name })),
                    )
                  }
                >
                  创建草稿副本
                </button>
              </>
            }
          >
            <Field title="工作流名称">
              <input value={name} onChange={(e) => rename(e.target.value)} />
            </Field>
            <p>仅在本机创建独立草稿。请检查所有任务要求，检查材料和模型，成果默认保存在本次运行目录。不会自动运行。</p>
            <Steps d={imported.definition} />
          </Modal>
        )}
        {modal === "delete" && row && (
          <Modal
            title={row.remoteDeleted ? "移除本机副本？" : "删除工作流？"}
            returnFocusId={"workflow-more-" + row.id}
            close={close}
            actions={
              <>
                <button onClick={close}>取消</button>
                <button
                  className="danger"
                  onClick={() =>
                    act(async () => {
                      await api.call("/workflows/" + row.id, "DELETE", {
                        baseRevision: row.revision,
                        localOnly: !!row.remoteDeleted,
                      });
                      close();
                    })
                  }
                >
                  {row.remoteDeleted ? "移除本机副本" : "删除工作流"}
                </button>
              </>
            }
          >
            {row.remoteDeleted
              ? "云端已删除「" + row.name + "」。移除本机副本会丢弃未同步的草稿。如需保留，请先另存为新工作流。"
              : "删除「" + row.name + "」的本机和云端定义，并停止本机计划。其他设备联网前可能继续运行。"}
            已分享的文件、历史记录和已保存成果仍然保留。
          </Modal>
        )}
        {common && w && (
          <>
            {modal === "info" && w.active && (
              <Modal
                title="运行设置"
                close={close}
                actions={
                  <button className="primary" onClick={() => move(path + "/edit")}>
                    前往编排
                  </button>
                }
              >
                <b>
                  {w.active.definition.name} · v{w.active.version}
                </b>
                <p>
                  这台电脑 ·{" "}
                  {w.active.binding.project
                    ? resources.projects.find((x) => x.id === w.active?.binding.project)?.name || "原项目不可用"
                    : "本机文件"}
                </p>
                <p>
                  {w.active.binding.schedule
                    ? triggers[w.active.binding.schedule.kind] + " · " + w.active.binding.schedule.timezone
                    : "仅手动"}
                  　{w.nextAt && time(w.nextAt)}
                </p>
                <p>
                  {ordered(w.active.definition)
                    .map((n) => n.name)
                    .join(" → ")}
                </p>
                <p className="monoPath">
                  {w.active.binding.folder ? w.active.binding.folder + " / 运行日期" : "本次运行目录 / outputs"} /{" "}
                  {w.active.binding.filename}
                </p>
                <p>
                  AI 工具权限 ·{" "}
                  {
                    accessModes[
                      w.active.binding.toolMode === "full" && w.active.version <= (w.revokedThrough ?? 0)
                        ? "ask"
                        : (w.active.binding.toolMode ?? "off")
                    ]
                  }
                </p>
                <button onClick={() => open("resources")}>运行设置</button>
                {changed && <small>当前运行仍使用已启用的版本。</small>}
              </Modal>
            )}
            {modal === "rename" && (
              <Modal
                title="重命名工作流"
                close={close}
                actions={
                  <button
                    className="primary"
                    disabled={!name.trim()}
                    onClick={() => {
                      change({ definition: { ...w.definition, name } });
                      close();
                    }}
                  >
                    保存
                  </button>
                }
              >
                <input data-focus aria-label="工作流名称" value={name} onChange={(e) => rename(e.target.value)} />
              </Modal>
            )}
            {modal === "share" && (
              <Modal
                title="分享工作流文件"
                close={close}
                actions={
                  <>
                    <button onClick={close}>取消</button>
                    <button
                      className="primary"
                      onClick={() =>
                        act(async () => {
                          const { data } = await api.call<{ data: string }>(path + "/export-preview", "POST", {
                            draftRevision: w.revision,
                          });
                          const saved = await saveFileContent({
                            defaultPath: w.definition.name.replace(/[\\/:*?"<>|]/g, "-") + ".workflow.json",
                            title: "导出工作流文件",
                            filters: [{ name: "工作流", extensions: ["json"] }],
                            atomic: true,
                            dataBase64: data,
                          });
                          if (saved) close();
                        })
                      }
                    >
                      导出工作流文件
                    </button>
                  </>
                }
              >
                <b>
                  {w.definition.name} · {changed ? "未启用草稿" : "v" + w.active?.version}
                </b>
                <p>文件包含下列任务要求和规则，分享后无法撤回。请检查是否包含敏感信息。</p>
                <Steps d={w.definition} />
                <small>
                  不包含节点附件、本机路径绑定、项目、模型、对话设置、权限、计划或运行记录。接收者需重新选择所需材料，保存位置可选。
                </small>
              </Modal>
            )}
            {modal === "diff" && w.remote && (
              <Modal
                title="查看差异"
                wide
                close={close}
                actions={
                  <>
                    <button onClick={() => create(w.definition)}>另存为新工作流</button>
                    <button
                      className="primary"
                      onClick={() =>
                        act(async () => {
                          const updated = await api.call<Workflow>(path + "/adopt", "POST", {
                            baseRevision: w.revision,
                            revision: w.remote!.revision,
                          });
                          if (updated.deleted) {
                            close();
                            navigate("/workflows");
                          } else apply(updated);
                        })
                      }
                    >
                      {w.deleted ? "确认删除云端新版" : "采用云端版本"}
                    </button>
                  </>
                }
              >
                <p>
                  {w.deleted
                    ? "确认后将删除云端新版，其他设备将停止后续计划。本机历史与已交付文件保留。"
                    : "采用前将保留本机草稿副本，当前计划仍使用已启用版本。"}
                </p>
                <div className="wf-compare">
                  <div>
                    <b>本机 · {w.definition.name}</b>
                    <Steps d={w.definition} />
                  </div>
                  <div>
                    <b>云端 · {w.remote.definition.name}</b>
                    <Steps d={w.remote.definition} />
                  </div>
                </div>
              </Modal>
            )}
            {modal === "schedule" && <Plan {...common} />}
            {[
              "trial",
              "step",
              "formal",
              "resources",
              "activate",
              "configureBeforeActivation",
              "configureBeforeSchedule",
            ].includes(modal) && (
              <RunForm
                key={modal}
                {...common}
                kind={modal}
                nodeId={nodeId}
                repeat={
                  modal === "formal" && !nodeId && detail?.id === runId && detail?.mode === "formal"
                    ? detail
                    : undefined
                }
                catchup={modal === "formal" && detail?.id === nodeId ? detail : undefined}
                onRun={async (request) => {
                  const r = await api.call<Run>(path + "/runs", "POST", request);
                  close();
                  go("runs/" + r.id);
                }}
                onUpdate={(updated) => {
                  buffer.current = updated;
                  set(updated);
                  refresh();
                }}
                onActivate={async (models, confirmFull) => {
                  const updated = await api.call<Workflow>(path + "/activate", "POST", {
                    confirmFull,
                    baseRevision: w.revision,
                    models,
                  });
                  buffer.current = updated;
                  set(updated);
                  close();
                  go("");
                }}
              />
            )}
            {modal === "ai" && (
              <Modal title="AI 调整" close={close}>
                <button className="pick" onClick={() => popup("workflow")}>
                  调整整个工作流
                </button>
                <button
                  className="pick"
                  onClick={() => {
                    close();
                    scope(true);
                  }}
                >
                  重新编排部分步骤
                </button>
                <button className="pick" onClick={() => popup("optimize")}>
                  检查可优化的步骤
                </button>
              </Modal>
            )}
            {modes.includes(modal) && (
              <Assistant
                resources={resources}
                api={api}
                w={w}
                kind={modal}
                nodeId={nodeId}
                ids={selection}
                run={detail}
                close={close}
                apply={apply}
              />
            )}
          </>
        )}
      </div>
    </ErrorContext.Provider>
  );
}
