import { modelName, WorkflowModel } from "./model";
import { useEffect, useState } from "react";
import { ToolSettings, modes } from "./permissions";
import { MaterialBox } from "./materials";
import { Folder, FileText, LoaderCircle, Sparkles } from "lucide-react";
import { pickDirectory, pickFile } from "@/app/lib/desktop";
import type { AutomationSchedule as Schedule } from "@jugglework/types/automation";
import {
  ordered,
  projectBinding,
  isWorkflowRepository,
  type Binding,
  type Definition,
  type Workflow,
  type Run,
  type RunDetail,
  type RunInput,
  type StepMaterials,
  type Model,
} from "@jugglework/types/workflows";
import type { API, Catalog, WorkflowPlan } from "./client";
import { Field, Modal, describe, type Act } from "./controls";

type Form = { api: API; w: Workflow; close: () => void; save: (binding: Binding) => void; act: Act };
const trigger = { once: "只运行一次", calendar: "按日历重复", interval: "固定间隔", manual: "仅手动" };
function repositoryIssue(b: Binding) {
  if (b.android && !isWorkflowRepository(b.android)) return "请检查 Android 仓库地址。";
  if (b.ios && !isWorkflowRepository(b.ios)) return "请检查 iOS 仓库地址。";
  if (b.android && b.android.toLowerCase() === b.ios?.toLowerCase()) return "Android 和 iOS 需要两个不同的仓库。";
  return "";
}
/** 以计划时区描述已配置的执行周期。 */
export const scheduleLabel = (s: Binding["schedule"]) => {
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
/** 同一份计划驱动预览和实际调度。 */
export function Plan(
  props:
    | (Form & { open: (name: string) => void })
    | {
        api: API;
        task: WorkflowPlan;
        openEditor?: () => void;
        close: () => void;
        busy: boolean;
        returnFocusId: string;
        updatePlan: (schedule: Schedule, confirmFull: boolean) => void;
      },
) {
  const { api, close } = props;
  const w = "w" in props ? props.w : undefined;
  const task = "task" in props ? props.task : undefined;
  const now = new Date(Date.now() + 3600000);
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [editingZone, editZone] = useState(false);
  const creating = !!task && !task.schedule;
  const [confirmed, confirm] = useState(false);
  const [s, set] = useState<Schedule | null>(
    creating
      ? {
          version: 1,
          kind: "calendar",
          timezone: localZone,
          frequency: "daily",
          localTime: "09:00",
        }
      : (task?.schedule ?? w?.binding.schedule ?? null),
  );
  const [preview, times] = useState<number[]>([]),
    [error, warn] = useState("");
  const zone = s?.timezone ?? localZone;
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(now);
  const base = { version: 1 as const, timezone: zone };
  const update = (change: object) => set({ ...s, ...change } as Schedule);
  const toggle = (arr: number[], v: number) => (arr.includes(v) ? arr.filter((i) => i !== v) : [...arr, v]);
  useEffect(() => {
    let live = true;
    times([]);
    warn("");
    if (s)
      void api
        .call<number[]>("/workflows/schedule", "POST", { schedule: s })
        .then((x) => {
          if (live) {
            times(x);
            if (!x.length) warn("请设置未来的执行时间");
          }
        })
        .catch((e) => {
          if (live) warn(describe(e));
        });
    return () => {
      live = false;
    };
  }, [s]);
  const source = w?.definition.nodes.find((n) => n.kind === "readFile" || n.kind === "readPR");
  const missing = !w
    ? false
    : source?.kind === "readFile"
      ? !w.binding.file
      : source?.kind === "readPR"
        ? !w.binding.android || !w.binding.ios || !!repositoryIssue(w.binding)
        : w.binding.ask;
  return (
    <Modal
      title={creating ? "设置定时运行" : task ? "编辑计划" : "触发方式"}
      returnFocusId={"task" in props ? props.returnFocusId : undefined}
      close={close}
      actions={
        <>
          <button disabled={"task" in props && props.busy} onClick={close}>
            取消
          </button>
          <button
            disabled={
              (!!s && (!preview.length || missing)) ||
              ("task" in props && (props.busy || !s || (creating && !!task?.fullAccess && !confirmed)))
            }
            className="primary"
            onClick={() =>
              "task" in props ? s && props.updatePlan(s, confirmed) : props.save({ ...props.w.binding, schedule: s })
            }
          >
            {creating ? "开启定时运行" : task ? "保存计划" : "保存到草稿"}
          </button>
        </>
      }
    >
      {task ? (
        <div>
          <b>{task.name}</b>
          <small>
            {creating
              ? "使用已启用版本，在这台电脑上运行。请保持 JuggleWork 运行并登录。"
              : task.paused
                ? "保存后仍暂停，恢复时将从下一个计划时间开始。"
                : "新时间只应用于已启用的工作流。草稿中单独设置的时间会保留。"}
          </small>
        </div>
      ) : (
        <small>始终支持手动运行。定时运行时，请保持这台电脑上的 JuggleWork 运行并登录。</small>
      )}
      {creating && task.fullAccess && (
        <label className="check">
          <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />
          确认定时运行使用完全访问，可自动执行命令和修改文件
        </label>
      )}
      {"task" in props && props.openEditor && <button onClick={props.openEditor}>前往编排</button>}
      {missing && (
        <div className="action">
          {source?.kind === "readFile"
            ? "自动运行需要默认的 Markdown 文件。"
            : source?.kind === "readPR"
              ? "自动运行需要分别设置 Android 和 iOS 仓库。"
              : "自动运行需要固定输入，请在运行设置中选择「使用默认内容」。"}
          <button onClick={() => "open" in props && props.open("configureBeforeSchedule")}>打开运行设置</button>
        </div>
      )}
      <select
        aria-label="触发方式"
        value={s?.kind ?? "manual"}
        onChange={(e) =>
          set(
            e.target.value === "manual"
              ? null
              : e.target.value === "once"
                ? {
                    ...base,
                    kind: "once",
                    localDate: day,
                    localTime: now.toLocaleTimeString("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit" }),
                  }
                : e.target.value === "interval"
                  ? {
                      ...base,
                      kind: "interval",
                      anchorLocalDate: day,
                      anchorLocalTime: "09:00",
                      unit: "hour",
                      every: 1,
                    }
                  : { ...base, kind: "calendar", localTime: "09:00", frequency: "weekly", weekdays: [1] },
          )
        }
      >
        {Object.entries(trigger)
          .filter(([k]) => !task || k !== "manual")
          .map(([k, v]) => (
            <option key={k} value={k} disabled={!!missing && k !== "manual"}>
              {v}
            </option>
          ))}
      </select>
      {s && (
        <>
          {s.kind === "calendar" ? (
            <>
              <Field title="重复周期">
                <select
                  value={s.frequency}
                  onChange={(e) =>
                    set({
                      ...base,
                      kind: "calendar",
                      localTime: s.localTime,
                      ...(e.target.value === "weekly"
                        ? { frequency: "weekly", weekdays: [1] }
                        : e.target.value === "monthly"
                          ? { frequency: "monthly", dayOfMonths: [1] }
                          : e.target.value === "yearly"
                            ? { frequency: "yearly", months: [1], dayOfMonth: 1 }
                            : { frequency: "daily" }),
                    })
                  }
                >
                  <option value="daily">每天</option>
                  <option value="weekly">每周</option>
                  <option value="monthly">每月</option>
                  <option value="yearly">每年</option>
                </select>
              </Field>
              {s.frequency === "weekly" && (
                <div className="gap weekdays" role="group" aria-label="每周运行日">
                  {Array.from("一二三四五六日").map((v, i) => (
                    <button
                      key={i}
                      aria-label={"周" + v}
                      aria-pressed={s.weekdays.includes(i + 1)}
                      className={s.weekdays.includes(i + 1) ? "primary" : ""}
                      onClick={() => update({ weekdays: toggle(s.weekdays, i + 1) })}
                    >
                      {v}
                    </button>
                  ))}
                </div>
              )}
              {s.frequency === "yearly" && (
                <Field title="月份">
                  <select value={s.months[0]} onChange={(e) => update({ months: [+e.target.value] })}>
                    {Array.from({ length: 12 }, (_, i) => (
                      <option key={i} value={i + 1}>
                        {i + 1} 月
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              {(s.frequency === "monthly" || s.frequency === "yearly") && (
                <Field title="日期" hint="遇到没有这一天的月份会跳过。">
                  <input
                    type="number"
                    min={1}
                    max={31}
                    value={s.frequency === "monthly" ? s.dayOfMonths[0] : s.dayOfMonth}
                    onChange={(e) =>
                      update(
                        s.frequency === "monthly"
                          ? { dayOfMonths: [+e.target.value] }
                          : { dayOfMonth: +e.target.value },
                      )
                    }
                  />
                </Field>
              )}
            </>
          ) : (
            <>
              {s.kind === "interval" && (
                <div className="gap">
                  每
                  <input
                    aria-label="间隔"
                    type="number"
                    min={1}
                    max={999}
                    value={s.every}
                    onChange={(e) => update({ every: +e.target.value })}
                  />
                  <select aria-label="单位" value={s.unit} onChange={(e) => update({ unit: e.target.value })}>
                    <option value="minute">分钟</option>
                    <option value="hour">小时</option>
                    <option value="day">天</option>
                  </select>
                </div>
              )}
              <Field title="开始日期">
                <input
                  type="date"
                  value={s.kind === "interval" ? s.anchorLocalDate : s.localDate}
                  onChange={(e) =>
                    update({ [s.kind === "interval" ? "anchorLocalDate" : "localDate"]: e.target.value })
                  }
                />
              </Field>
            </>
          )}
          <div className="scheduleTime">
            <Field title="运行时间">
              <input
                type="time"
                value={s.kind === "interval" ? s.anchorLocalTime : s.localTime}
                onChange={(e) => update({ [s.kind === "interval" ? "anchorLocalTime" : "localTime"]: e.target.value })}
              />
            </Field>
            <div className="between">
              <small>{editingZone ? "时区" : (zone === localZone ? "本机时间" : "指定时区") + " · " + zone}</small>
              <button className="plain sm" aria-expanded={editingZone} onClick={() => editZone(!editingZone)}>
                {editingZone ? "收起时区" : "更改时区"}
              </button>
            </div>
            {editingZone && (
              <select aria-label="时区" value={zone} onChange={(e) => update({ timezone: e.target.value })}>
                {[...new Set([localZone, zone, ...Intl.supportedValuesOf("timeZone")])].map((x) => (
                  <option key={x} value={x}>
                    {x === localZone ? "本机时间 · " + x : x}
                  </option>
                ))}
              </select>
            )}
          </div>
          {error ? (
            <p className="danger">{error}</p>
          ) : (
            <div className="box">
              <b>{task?.paused ? "恢复后的运行时间" : "下次运行"}</b>
              {preview.map((t) => (
                <small key={t}>{new Date(t).toLocaleString("zh-CN", { timeZone: zone })}</small>
              ))}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
function Materials({
  b,
  d,
  set,
  run,
  act,
}: {
  b: Binding;
  d: Definition;
  set: React.Dispatch<React.SetStateAction<Binding>>;
  run: boolean;
  act: Act;
}) {
  const git = d.nodes.some((n) => n.kind === "readPR"),
    file = d.nodes.some((n) => n.kind === "readFile");
  if (git)
    return (
      <>
        {(["android", "ios"] as const).map((k) => (
          <Field key={k} title={(k === "android" ? "Android" : "iOS") + " 仓库"}>
            <input
              placeholder="账号/仓库名，或粘贴 GitHub 仓库链接"
              value={b[k] ?? ""}
              onChange={(e) => {
                const value = e.target.value.trim();
                const url = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)\/?$/i.exec(value);
                set({ ...b, [k]: url ? url[1] : value });
              }}
            />
          </Field>
        ))}
        <Field title="统计范围">
          <select value={b.days ?? 0} onChange={(e) => set({ ...b, days: +e.target.value })}>
            <option value={0}>上周</option>
            <option value={7}>最近 7 天</option>
            <option value={-1}>本月</option>
          </select>
        </Field>
      </>
    );
  if (file)
    return (
      <Field title="Markdown 文件" hint={b.file || "未指定时，每次运行前选择。"}>
        <button
          aria-label={b.file ? "更换文件" : "选择文件"}
          onClick={() =>
            act(async () => {
              const f = await pickFile({
                title: "选择 Markdown 文件",
                filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
              });
              if (typeof f === "string")
                set((current) => (current.project === b.project ? { ...current, file: f } : current));
            })
          }
        >
          <FileText size={15} />
          {b.file ? "更换文件" : "选择文件"}
        </button>
      </Field>
    );
  return (
    <>
      {!run && (
        <Field title="输入方式">
          <select
            aria-label="输入方式"
            value={b.ask ? "ask" : "fixed"}
            onChange={(e) => set({ ...b, ask: e.target.value === "ask" })}
          >
            <option value="fixed">使用默认内容</option>
            <option value="ask">每次运行前填写</option>
          </select>
        </Field>
      )}
      {(run || !b.ask) && (
        <Field
          title={run ? "内容" + (b.ask ? "（必填）" : "（可选）") : "默认内容"}
          hint={b.ask ? undefined : "留空时按任务要求执行。"}
        >
          <textarea
            data-focus={run && b.ask ? true : undefined}
            required={run && b.ask}
            placeholder={run && b.ask ? "输入或粘贴本次要处理的内容" : undefined}
            value={b.text ?? ""}
            onChange={(e) => set({ ...b, text: e.target.value })}
          />
        </Field>
      )}
    </>
  );
}
/** 运行只修改本次参数，资源配置与计划另存草稿。 */
export function RunForm({
  api,
  w,
  close,
  save,
  act,
  kind,
  nodeId,
  resources: initial,
  open,
  onRun,
  onActivate,
  onUpdate,
  catchup,
  repeat,
}: Form & {
  kind: string;
  nodeId: string;
  resources: Catalog;
  open: (name: string) => void;
  onRun: (input: RunInput) => Promise<void>;
  onUpdate: (w: Workflow) => void;
  onActivate: (models: Record<string, Model>, confirmFull: boolean) => Promise<void>;
  catchup?: Run;
  repeat?: RunDetail;
}) {
  const formal = kind === "formal",
    activate = kind === "activate",
    config = ["resources", "configureBeforeActivation", "configureBeforeSchedule"].includes(kind),
    test = kind === "step" || kind === "trial";
  const { definition: d, binding } = formal ? w.active! : w;
  const defaultFilename = d.name.replace(/[\\/:*?"<>|]/g, "-") + ".md";
  // 仅同一版本、同一项目可预填上次文本。一次性材料、模型和授权不从历史复制。
  const prior =
    repeat && repeat.version === w.active?.version && repeat.project === binding.project
      ? repeat.snapshot.binding
      : undefined;
  const [b, set] = useState<Binding>({
    ...binding,
    text: prior?.text ?? binding.text,
    filename: binding.filename || defaultFilename,
  });
  const [confirmed, confirmFull] = useState(false);
  const [submitting, wait] = useState(false);
  const [mode, change] = useState<RunInput["inputMode"]>("sample");
  const [temporary, adjust] = useState<StepMaterials>({});
  const [adding, addCount] = useState(0);
  const [include, includeDefaults] = useState(false);
  const [past, list] = useState<Run[]>([]),
    [source, choose] = useState("");
  const [request] = useState(() => crypto.randomUUID());
  const [catalog, load] = useState<{ key: string; data?: Catalog; error?: string }>();
  const key = b.project || "";
  const [refreshIndex, refreshModels] = useState(0);
  const override = key !== (w.binding.project || "") || refreshIndex > 0;
  useEffect(() => {
    load(undefined);
    if (!override) return;
    let live = true;
    api
      .call<Catalog>("/workflows/resources?project=" + encodeURIComponent(key))
      .then((data) => {
        if (live) load({ key, data });
      })
      .catch((e) => {
        if (live) load({ key, error: describe(e) });
      });
    return () => {
      live = false;
    };
  }, [key, override, api, refreshIndex]);
  const currentCatalog = override && catalog?.key === key ? catalog : undefined;
  const loadingProject = override && !currentCatalog;
  const resources = currentCatalog?.data ?? initial;
  const nodes = ordered(d).filter((n) => kind !== "step" || n.id === nodeId);
  const agents = nodes.filter((n) => n.kind === "agent");
  const models = Object.fromEntries(
    agents.map((n) => [n.id, w.models[n.id] ?? b.defaultModel ?? resources.defaultModel]),
  );
  const useDefaults = !test || mode === "readOnly" || include;
  const defaults = useDefaults ? (b.materials ?? {}) : {};
  const materials: StepMaterials = Object.fromEntries(
    agents.map((n) => [n.id, temporary[n.id] ?? defaults[n.id] ?? []]),
  );
  const attachmentCount = agents.reduce((total, n) => total + materials[n.id].length, 0);
  // 只在打开窗口时决定初始展开项，撤销授权和删减材料时保持用户的展开状态。
  const [showMaterials] = useState(!formal && (!config || attachmentCount > 0));
  const [showPermissions] = useState(
    !!w.grants?.length ||
      w.active?.binding.toolMode === "full" ||
      binding.toolMode === "full" ||
      !!binding.defaultModel ||
      (binding.toolMode === "ask" && (!binding.project || !initial.canAuthorize)),
  );
  const shared = agents.filter((n) => kind !== "step" && !b.isolated?.[n.id]);
  const sameModel = agents.every((n) => JSON.stringify(models[n.id]) === JSON.stringify(models[agents[0].id]));
  const multipleProviders = new Set(shared.map((n) => models[n.id]?.providerID)).size > 1;
  const project = resources.projects.find((x) => x.id === b.project);
  const active = w.active,
    oldPlan = active?.binding.schedule,
    plan = b.schedule;
  const file = nodes.some((n) => n.kind === "readFile");
  const pulls = nodes.some((n) => n.kind === "readPR");
  const real = activate || formal || mode === "readOnly";
  const missing = agents.find(
    (n) =>
      !resources.models.some(
        (m) =>
          m.modelID === models[n.id]?.modelID &&
          m.providerID === models[n.id]?.providerID &&
          m.variant === models[n.id]?.variant,
      ),
  );
  // 项目连接恢复期间，第一次返回的模型列表可能不完整。保留用户输入与指定的模型。
  const needsModels = !config && !!missing && !loadingProject && resources.projects.length > 0;
  useEffect(() => {
    if (!needsModels || refreshIndex || currentCatalog?.error) return;
    const timer = setTimeout(() => refreshModels(1), 1000);
    return () => clearTimeout(timer);
  }, [needsModels, refreshIndex, key, currentCatalog?.error]);
  const tools =
    test || !agents.length
      ? "off"
      : formal && b.toolMode === "full" && (w.revokedThrough ?? 0) >= (active?.version ?? 0)
        ? "ask"
        : (b.toolMode ?? "off");
  const needsText = real && !activate && !file && !pulls && b.ask && !b.text?.trim();
  function checkForm() {
    if (formal && nodeId && !catchup?.scheduled) return "原计划记录已变化，请返回运行记录重新选择。";
    if (tools !== "off" && (!b.project || !resources.canAuthorize)) return "工具授权不可用，请检查项目或关闭工具。";
    if (b.project && !project) return "项目不可用，请重新选择项目。";
    if (
      (config || formal || activate) &&
      (!b.filename?.trim() || /[\\/:*?"<>|\x00-\x1f]/.test(b.filename) || !b.filename.endsWith(".md"))
    )
      return "请填写以 .md 结尾的有效文件名。";
    const repoError = pulls && (config || real) && repositoryIssue(b);
    if (repoError) return repoError;
    if (config) return "";
    if (agents.length && !resources.projects.length) return "请先打开一个本机项目，以便加载模型和助手。";
    if (missing) return missing.name + " 缺少可用模型，请检查工作流模型或步骤的高级设置。";
    const unsupported =
      tools !== "off" &&
      agents.find((n) =>
        resources.inputs?.some(
          (m) => m.providerID === models[n.id]?.providerID && m.modelID === models[n.id]?.modelID && m.tools === false,
        ),
      );
    if (unsupported) return unsupported.name + " 的模型不支持工具，请更换模型或关闭工具。";
    const unbound = agents.find((n) => b.assistants?.[n.id] && !resources.agents.includes(b.assistants[n.id]));
    if (unbound) return unbound.name + " 的助手已不可用，请在步骤的高级设置中重新选择。";
    if (real && file && (!activate || plan) && !b.file) return "请选择 Markdown 文件。";
    if (real && pulls && (!b.android || !b.ios)) return "请分别填写 Android 和 iOS 仓库。";
    if (activate && plan && !file && !pulls && b.ask)
      return "自动运行需要固定输入，请在运行设置中选择「使用默认内容」。";
    return "";
  }
  const problem = loadingProject ? "" : currentCatalog?.error || checkForm();
  const [upcoming, times] = useState<number[]>([]);
  useEffect(() => {
    if (!activate || !plan) return;
    let live = true;
    api
      .call<number[]>("/workflows/schedule", "POST", { schedule: plan })
      .then((x) => {
        if (live) times(x);
      })
      .catch(() => {
        if (live) times([]);
      });
    return () => {
      live = false;
    };
  }, [activate, plan, api]);
  const label = activate
    ? oldPlan && !plan
      ? "启用并关闭自动运行"
      : plan && (w.paused || JSON.stringify(plan) !== JSON.stringify(oldPlan))
        ? plan.kind === "once"
          ? "启用并预约一次"
          : "启用并开启自动运行"
        : active
          ? "启用新版"
          : "启用工作流"
    : formal
      ? catchup
        ? "开始补跑"
        : "开始运行"
      : test
        ? kind === "step"
          ? "测试这一步"
          : "开始试运行"
        : kind === "configureBeforeActivation"
          ? "保存草稿并返回确认"
          : kind === "configureBeforeSchedule"
            ? "保存草稿并返回触发方式"
            : "保存到草稿";
  useEffect(() => {
    if (mode === "localOutput")
      act(async () => {
        const items: Run[] = [];
        let total = 0;
        do {
          const page = await api.call<{ items: Run[]; total: number }>(
            "/workflows/" +
              w.id +
              "/runs?limit=100&offset=" +
              items.length +
              "&filter=" +
              encodeURIComponent(JSON.stringify({ state: "succeeded" })),
          );
          total = page.total;
          if (!page.items.length) break;
          items.push(...page.items);
        } while (items.length < total);
        list(items.filter((x) => !x.cleanup && x.mode !== "step"));
      });
  }, [mode]);
  return (
    <Modal
      title={
        activate
          ? "确认启用"
          : catchup
            ? "补跑这一次"
            : formal
              ? "运行工作流"
              : config
                ? "运行设置"
                : kind === "step"
                  ? "测试这一步"
                  : "试运行"
      }
      close={close}
      actions={
        <>
          <button onClick={close}>取消</button>
          <button
            className="primary"
            aria-busy={loadingProject}
            disabled={
              loadingProject ||
              (activate && tools === "full" && !confirmed) ||
              adding > 0 ||
              submitting ||
              needsText ||
              !!problem ||
              (mode === "localOutput" && !source)
            }
            onClick={() =>
              act(async () => {
                wait(true);
                try {
                  if (config) save(!file && !pulls && b.ask ? { ...b, text: "" } : b);
                  else if (activate) await onActivate(models, confirmed);
                  else
                    await onRun({
                      bindingRevision: w.revision,
                      requestId: request,
                      mode: formal ? "formal" : kind === "step" ? "step" : "trial",
                      inputMode: test ? mode : undefined,
                      inputs: formal || mode === "readOnly" ? b : undefined,
                      materials,
                      version: formal ? active?.version : undefined,
                      draftRevision: w.revision,
                      models,
                      nodeId: kind === "step" ? nodeId : undefined,
                      sourceId: mode === "localOutput" ? source : undefined,
                      catchupId: catchup?.id,
                    });
                } finally {
                  wait(false);
                }
              })
            }
          >
            {submitting ? (activate ? "正在启用…" : "正在启动…") : label}
          </button>
        </>
      }
    >
      <b>
        {d.name} ·{" "}
        {formal
          ? "v" + active?.version
          : activate
            ? (active ? "v" + active.version + " → " : "") + "v" + ((active?.version ?? 0) + 1)
            : "草稿"}
      </b>
      {repeat && (
        <small>
          将新建一次运行。{prior?.text ? "已填入上次文本。" : ""}使用当前版本的默认材料，请按需补充本次附件。
        </small>
      )}
      {catchup?.scheduled && (
        <div className="box">
          <b>
            补跑 #{catchup.number} · 原计划{" "}
            {new Date(catchup.scheduled).toLocaleString("zh-CN", { timeZone: catchup.zone })}（{catchup.zone}）
          </b>
          <small>使用当前启用版本和本次选择的材料。统计与保存日期按原计划时刻计算，不改变后续计划。</small>
        </div>
      )}
      {test && (
        <>
          <Field title="测试材料">
            <select
              value={mode}
              onChange={(e) => {
                adjust({});
                includeDefaults(false);
                change(e.target.value as RunInput["inputMode"]);
              }}
            >
              <option value="sample">使用样本</option>
              {kind === "step" ? (
                !["start", "readPR", "readFile"].includes(nodes[0]?.kind) && (
                  <option value="localOutput">选择本机已有输出</option>
                )
              ) : (
                <option value="readOnly">使用真实只读数据</option>
              )}
            </select>
          </Field>
          {mode === "localOutput" && (
            <select aria-label="历史运行" value={source} onChange={(e) => choose(e.target.value)}>
              <option value="">{past.length ? "选择运行记录" : "暂无可用记录，请先试运行或选择样本"}</option>
              {past.map((r) => (
                <option key={r.id} value={r.id}>
                  #{r.number} {r.name}
                </option>
              ))}
            </select>
          )}
          <small>试运行不调用工具，不交付文件，不改变计划。</small>
        </>
      )}
      {(config || formal || mode === "readOnly") && (
        <section className="runSection">
          <b>{formal ? "本次输入" : "输入"}</b>
          {(resources.projects.length > 0 || b.project) && (
            <Field title="项目">
              <span className="projectSelect">
                <select
                  aria-busy={loadingProject}
                  disabled={formal && tools !== "off"}
                  value={b.project ?? ""}
                  onChange={(e) => {
                    adjust({});
                    refreshModels(0);
                    const projectId = e.target.value;
                    const next = projectBinding(b, projectId, config);
                    set({
                      ...next,
                      ask: config && b.ask && !Object.hasOwn(b.projects ?? {}, projectId) ? true : next.ask,
                      toolMode: formal
                        ? binding.toolMode
                        : !config || !agents.length || !next.project || !initial.canAuthorize
                          ? "off"
                          : next.project === binding.project && binding.toolMode
                            ? binding.toolMode
                            : "full",
                      filename: next.filename ?? defaultFilename,
                    });
                  }}
                >
                  <option value="">本机文件</option>
                  {b.project && !project && (
                    <option value={b.project} disabled>
                      原项目不可用
                    </option>
                  )}
                  {resources.projects.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </select>
                {loadingProject && (
                  <span role="status" aria-label="正在加载项目资源">
                    <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
                  </span>
                )}
              </span>
            </Field>
          )}
          <Materials d={d} b={b} set={set} act={act} run={!config} />
        </section>
      )}
      {agents.length > 0 && (!activate || agents.some((n) => materials[n.id].length)) && (
        <details className="runOptions" open={showMaterials}>
          <summary>
            步骤材料<small>{attachmentCount ? attachmentCount + " 个附件" : "可选"}</small>
          </summary>
          <div className="matReview">
            {test && mode !== "readOnly" && agents.some((n) => b.materials?.[n.id]?.length) && (
              <label>
                <input
                  type="checkbox"
                  checked={include}
                  onChange={(e) => {
                    includeDefaults(e.target.checked);
                    adjust({});
                  }}
                />{" "}
                同时发送这些步骤的真实默认材料
              </label>
            )}
            {agents
              .filter((n) => !activate || materials[n.id].length)
              .map((n) => {
                const model = models[n.id];
                const list = config ? (b.materials?.[n.id] ?? []) : materials[n.id];
                return (
                  <details
                    key={n.id + ":" + key + ":" + mode + ":" + include}
                    open={(!config && !!list.length) || kind === "step"}
                  >
                    <summary>
                      <Sparkles size={15} />
                      <span className="cut">{n.name}</span>
                      <small>{list.length ? list.length + " 个附件" : config ? "添加默认材料" : "仅本次添加"}</small>
                    </summary>
                    <MaterialBox
                      api={api}
                      project={b.project}
                      isolated={kind === "step" || b.isolated?.[n.id]}
                      items={list}
                      defaults={config ? undefined : (defaults[n.id] ?? [])}
                      busy={(on) => addCount((c) => c + (on ? 1 : -1))}
                      capability={resources.inputs?.find(
                        (x) => x.modelID === model?.modelID && x.providerID === model?.providerID,
                      )}
                      change={
                        activate
                          ? undefined
                          : (refs) => {
                              if (config)
                                set((current) => ({ ...current, materials: { ...current.materials, [n.id]: refs } }));
                              else adjust((current) => ({ ...current, [n.id]: refs }));
                            }
                      }
                    />
                  </details>
                );
              })}
            {agents.some((n) => materials[n.id].length) && (
              <small>
                {activate ? "运行时读取最新文件和目录。" : "材料会随本步任务发送给所选模型。"}
                {!config && !activate && "本次增减不会更改默认配置。"}
              </small>
            )}
          </div>
        </details>
      )}
      {formal && (
        <small>
          {b.folder
            ? "结果将保存到 " +
              b.folder +
              " / " +
              (catchup?.scheduled
                ? new Date(catchup.scheduled).toLocaleDateString("sv-SE", { timeZone: catchup.zone })
                : "运行日期") +
              " / " +
              b.filename
            : "结果将自动保存到本次运行目录的 outputs 文件夹。"}
        </small>
      )}
      {config && (
        <section className="runSection">
          <b>保存结果</b>
          <Field
            title="保存位置"
            hint={
              b.folder
                ? b.folder + " / 运行日期 / " + b.filename
                : "默认保存到本次运行目录下的 outputs 文件夹。清理历史记录会保留成果。"
            }
          >
            <button
              aria-label={b.folder ? "更换文件夹" : "选择文件夹"}
              onClick={() =>
                act(async () => {
                  const folder = await pickDirectory({ defaultPath: project?.path });
                  if (typeof folder === "string")
                    set((current) => (current.project === b.project ? { ...current, folder } : current));
                })
              }
            >
              <Folder size={15} />
              {b.folder ? "更换文件夹" : "选择文件夹"}
            </button>
            {b.folder && (
              <button className="plain" onClick={() => set({ ...b, folder: "" })}>
                恢复默认
              </button>
            )}
          </Field>
          <Field title="文件名">
            <input value={b.filename ?? ""} onChange={(e) => set({ ...b, filename: e.target.value })} />
          </Field>
        </section>
      )}
      {config && (agents.length > 0 || w.grants?.length || w.active?.binding.toolMode === "full") ? (
        <details className="runOptions" open={showPermissions}>
          <summary>
            模型与权限
            <small className="cut">
              {b.defaultModel ? modelName(b.defaultModel, resources) : "跟随默认"} · {modes[tools]}
            </small>
          </summary>
          <div className="runSection">
            {agents.length > 0 && (
              <div className="field">
                <strong>工作流模型</strong>
                <WorkflowModel
                  resources={resources}
                  value={b.defaultModel}
                  fallback={resources.defaultModel}
                  disabled={loadingProject || !!currentCatalog?.error}
                  onChange={(defaultModel) => set({ ...b, defaultModel })}
                />
              </div>
            )}

            <ToolSettings api={api} w={w} b={b} set={set} resources={resources} act={act} updated={onUpdate} />
          </div>
        </details>
      ) : null}
      {activate && (
        <>
          <p>{nodes.map((n) => n.name).join(" → ")}</p>
          <div className="box">
            {project?.name || "本机"} ·{" "}
            {active && JSON.stringify(oldPlan) !== JSON.stringify(plan) && trigger[oldPlan?.kind ?? "manual"] + " → "}
            {trigger[plan?.kind ?? "manual"]}
            {plan && (
              <small>
                {plan.timezone} ·{" "}
                {upcoming.length
                  ? upcoming.map((t) => new Date(t).toLocaleString(undefined, { timeZone: plan.timezone })).join("、")
                  : "暂无未来执行时间，请检查计划"}
              </small>
            )}
            <small>
              {b.folder ? b.folder + " / 运行日期 / " + b.filename : "本次运行目录 / outputs / " + b.filename}
            </small>
            {nodes.some((n) => n.kind === "review") ? "保存前等待确认" : "自动保存"}
          </div>
          {active &&
            active.definition.nodes.some((n) => n.kind === "review") &&
            !nodes.some((n) => n.kind === "review") && <p className="action">新版将取消人工确认，执行后直接保存。</p>}
        </>
      )}
      {agents.length > 0 && !config && tools !== "off" && (
        <div className={tools === "full" ? "action" : "box"}>
          <b>AI 工具权限 · {modes[tools]}</b>
          {tools === "full" ? (
            <>
              <p>
                所有 AI 步骤可在「{project?.name}
                」中自动执行命令、修改文件或调用连接器。操作可能影响项目外的文件或外部服务，人工确认仅控制最终保存。
              </p>
              {activate && (
                <label>
                  <input type="checkbox" checked={confirmed} onChange={(e) => confirmFull(e.target.checked)} />{" "}
                  我信任此版本，允许{plan ? "手动和定时运行" : "此工作流"}使用完全访问
                </label>
              )}
            </>
          ) : tools === "ask" ? (
            <small>
              遇到未授权操作时暂停，允许后继续。
              {plan && (b.onPermission === "stop" ? "定时运行遇到未授权操作会停止。" : "定时运行最多等待 24 小时。")}
            </small>
          ) : null}
        </div>
      )}
      {activate && !problem && (
        <button className="plain" onClick={() => open("configureBeforeActivation")}>
          更改运行设置
        </button>
      )}
      {problem && (
        <div className="action" role="status">
          {problem}
          {(needsModels || currentCatalog?.error) && (
            <button onClick={() => refreshModels((n) => n + 1)}>刷新模型</button>
          )}
          {activate && <button onClick={() => open("configureBeforeActivation")}>打开运行设置</button>}
        </div>
      )}
      {!config && agents.length > 0 && (
        <div className="box modelPreview">
          <b>{test ? "试运行模型" : "预计使用的模型"}</b>
          {loadingProject && <small role="status">正在加载模型…</small>}
          {sameModel && shared.length === agents.length ? (
            <div>
              <span>共享对话</span>
              <b>{modelName(models[agents[0].id], resources)}</b>
            </div>
          ) : (
            agents.map((n) => (
              <div key={n.id}>
                <span>
                  {n.name} · {shared.includes(n) ? "共享对话" : "独立执行"}
                </span>
                <b>{modelName(models[n.id], resources)}</b>
              </div>
            ))
          )}
          <small>
            {kind === "step"
              ? "单步测试使用新对话，只发送本步要求和测试材料。"
              : "每次运行都新建对话。共享步骤可参考前文，独立步骤只接收本步要求和输入。"}
          </small>
          {multipleProviders && (
            <p className="action">
              共享对话会把前文发送给上面列出的不同模型提供方。要限制发送范围，请在对应步骤的高级设置中选择「独立执行」。
            </p>
          )}
          <small>
            {tools !== "off" ? (
              `共 ${agents.length} 个 AI 步骤。工具调用可能增加模型请求次数和费用。`
            ) : (
              <>
                正常执行调用 {agents.length} 次模型
                {agents.some((n) => n.rules.formatRetries) ? "，格式修正可能增加费用。" : "。"}
              </>
            )}
          </small>
        </div>
      )}
    </Modal>
  );
}
