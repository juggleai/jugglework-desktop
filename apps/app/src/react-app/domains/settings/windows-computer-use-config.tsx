/** @jsxImportSource react */
import { useContext, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { t } from "@/i18n";
import { ComputerUseHeaderContext, toggleDesktop, useWindowsComputerUseStatus } from "./windows-computer-use-state";

import type {
  WindowsComputerUseControl as Control,
  WindowsComputerUsePlan as Plan,
  WindowsComputerUseRequest as Request,
  WindowsComputerUseSnapshot as Snapshot,
} from "@jugglework/types/desktop-ipc";

const planApps = {
  notepad: { name: "记事本", target: /^notepad$/i },
  calculator: { name: "计算器", target: /^calculator(app)?$/i },
  checklist: { name: "本地清单", target: /^JWChecklist$/i },
  request: { name: "本地工单草稿", target: /^JWRequest$/i },
};
const capabilityActions = new Set(["fill", "toggle", "select", "choose", "invoke"]);
// Only display known protocol tokens in progress, never arbitrary desktop messages or step labels.
const operations = new Set(["focus", "click", "assert_empty", "assert_focused", "type", "keypress", "scroll", "invoke",
  "add", "check", "toggle", "assert_count", "assert_checked", "assert_item", "assert_blank", "fill", "select", "preview", "assert_preview",
  "category", "urgency", "tab", "assert_summary", "assert_position", "inspect", "selectTab", "choose", "view"]);
const phases = new Set(["before", "dispatch", "verify", "final"]);
const failureHints = new Map([
  ["CAPABILITY_DENIED", "目标控件不允许此操作。"],
  ["TARGET_CHANGED", "目标已变化。"],
  ["SELECTION_UNVERIFIED", "无法确认选项卡是否已选中。"],
  ["UNSAFE_TARGET", "目标不安全，已阻止操作。"],
  ["MAP_CHANGED", "控件图已变化。"],
  ["MAP_EXPIRED", "控件图已过期。"],
  ["SENSITIVE_TARGET", "目标涉及敏感内容，已阻止操作。"],
  ["AMBIGUOUS_TARGET", "无法唯一确定目标控件。"],
  ["WINDOW_CHANGED", "目标窗口已变化。"],
  ["CONTROL_CHANGED", "目标控件已变化。"],
  ["POSITION_CHANGED", "目标位置已变化。"],
  ["UNKNOWN_EFFECT", "无法确认操作结果，效果未知时不重放。请先核对窗口当前状态。"],
]);
const reasons = new Set([
  "OBSERVE_FAILED", "EDITOR_CHANGED", "RESET_REQUIRED", "NOT_EMPTY", "NOT_FOCUSED", "NOT_EMPTY_OR_FOCUS_LOST",
  "CARET_UNAVAILABLE", "SCROLL_UNAVAILABLE", "ACTION_DENIED", "FOCUS_FAILED", "DISPLAY_MISMATCH",
  ...failureHints.keys(),
  "EXPRESSION_UNCHANGED", "FOCUS_LOST", "READBACK_FAILED", "CARET_UNCHANGED", "SCROLL_UNCHANGED", "FINAL_IMAGE_UNAVAILABLE",
  "EXECUTION_STOPPED", "VERIFY_FAILED", "TIMEOUT", "REVOKED", "EXPIRED", "FOCUS_TIMEOUT", "STALE_TARGET",
]);

function PlanResult({ result }: { result: NonNullable<Snapshot["lastPlan"]> }) {
  const { ok, paused, verified, total, reason, phase, failedStep, mayHaveExecuted } = result;
  return <div role="status" className="space-y-1 rounded-md border p-2">
    <strong>本次工作区最近计划结果：{paused ? "已暂停" : ok ? "成功" : "失败"}</strong>
    <p>已验证 {Number.isSafeInteger(verified) ? verified : "—"}/{Number.isSafeInteger(total) ? total : "—"} 步</p>
    {paused && <p>旧授权已失效，需重新配对并核对剩余步骤。已执行的步骤不重放。</p>}
    {paused && <p>{mayHaveExecuted ? "上次按键已派发，续接时只核验其效果。" : "上次按键未派发，续接时从该按键开始。"}请保持正文和光标不变，暂停后 180 秒内申请续接。</p>}
    {!paused && !ok && <>
      {Number.isSafeInteger(failedStep) && <p>失败步骤：第 {failedStep} 步</p>}
      {phase && phases.has(phase) && <p>阶段：{phase}</p>}
      {reason && reasons.has(reason) && <p>原因：{reason}</p>}
      {reason && failureHints.has(reason) && <p>{failureHints.get(reason)}请勿重复动作。如需继续，请重新观察并申请新授权。</p>}
      {reason === "FOCUS_TIMEOUT" && <p>目标窗口未及时切到前台，已停止。下次请在发送授权回复后立即切到所选窗口。</p>}
      <p>{mayHaveExecuted && "该步骤可能已执行，请先核对窗口。"}失败后不重试。</p>
    </>}
  </div>;
}

async function invoke(request: Request) {
  const desktop = window.__JUGGLEWORK_ELECTRON__;
  if (desktop?.meta?.platform !== "windows" || !desktop.invokeDesktop) throw new Error(t("computer_use.local_only"));
  const result = await desktop.invokeDesktop("windowsComputerUse", request);
  if (typeof result?.paired !== "boolean") throw new Error(t("computer_use.unavailable"));
  return result;
}

type ChatPolicy = {
  available: boolean;
  persistence: boolean;
  policyId?: string;
  grants: { app: string; capability: string }[];
};
type PolicyRequest = { action: "chat-policy" } | { action: "chat-revoke"; app?: string; policyId?: string };

async function requestPolicy(request: PolicyRequest) {
  const desktop = window.__JUGGLEWORK_ELECTRON__;
  if (desktop?.meta?.platform !== "windows" || !desktop.invokeDesktop) return null;
  const send = desktop.invokeDesktop as unknown as (name: "windowsComputerUse", request: PolicyRequest) => Promise<ChatPolicy>;
  const result = await send("windowsComputerUse", request);
  if (result?.available === false) return null;
  if (result?.available !== true || typeof result.persistence !== "boolean" || !Array.isArray(result.grants)
    || !result.grants.every(g => typeof g?.app === "string" && g.app.trim() && typeof g.capability === "string" && g.capability.trim())) {
    throw new Error("Invalid chat policy");
  }
  return result;
}

function LocalGrants({ idle }: { idle: boolean }) {
  const [policy, setPolicy] = useState<ChatPolicy | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [missingWorkspace, setMissingWorkspace] = useState(false);
  const currentRequest = useRef<PolicyRequest | null>(null);

  useEffect(() => {
    if (!idle || currentRequest.current?.action === "chat-revoke") return;
    const request = { action: "chat-policy" } as const;
    currentRequest.current = request;
    void requestPolicy(request).then(next => {
      if (currentRequest.current === request) { setPolicy(next); setFailed(false); setMissingWorkspace(false); }
    }).catch((error) => {
      if (currentRequest.current === request) { setPolicy(null); setFailed(true); setMissingWorkspace(String(error).includes('LOCAL_WORKSPACE_REQUIRED')); }
    });
    return () => { if (currentRequest.current === request) currentRequest.current = null; };
  }, [idle]);

  async function revoke(app?: string) {
    if (currentRequest.current?.action === "chat-revoke") return;
    const request: PolicyRequest = {action:'chat-revoke',...(app===undefined?{}:{app}),...(policy?.policyId?{policyId:policy.policyId}:{})};
    currentRequest.current = request;
    setRevoking(true);
    setFailed(false);
    try {
      setPolicy(await requestPolicy(request));
    } catch {
      setFailed(true);
    } finally {
      currentRequest.current = null;
      setRevoking(false);
    }
  }

  if (missingWorkspace) return null;
  if (!policy) return failed ? <p role="alert">无法读取本机授权，请检查账户和本机加密存储后刷新。</p> : null;
  const apps = new Map<string, string[]>();
  for (const { app, capability } of policy.grants) {
    apps.set(app, [...(apps.get(app) ?? []), capability]);
  }
  return <section aria-label="本机授权" className="space-y-2 rounded-md border p-3">
    <strong>本机授权 · 始终允许</strong>
    <p>“始终允许”仅限当前账户、组织和工作区在本机上列出的应用和操作，不包含截图。截图需要单独授权。</p>
    <p>需要接管时，按 <kbd>Ctrl+Alt+F12</kbd> 急停。已执行的操作不会回滚。</p>
    {!policy.persistence && <p>当前无法在本机持久保存授权。</p>}
    {apps.size === 0 ? <p>暂无本机授权。</p> : <>
      {Array.from(apps, ([app, capabilities]) => <div key={app} className="flex flex-wrap items-center justify-between gap-2">
        <span className="break-all"><bdi>{app}</bdi> · <bdi>{capabilities.join("、")}</bdi></span>
        <Button variant="outline" aria-label={`撤销 ${app} 的授权`} disabled={revoking} onClick={() => revoke(app)}>撤销</Button>
      </div>)}
      <Button variant="outline" disabled={revoking} onClick={() => revoke()}>撤销全部本机授权</Button>
    </>}
    {failed && <p role="alert">无法确认撤销结果，请刷新后核对本机授权。</p>}
  </section>;
}

type Props = {
  connected: boolean;
  connecting: boolean;
  onConnect?: () => void | Promise<void>;
  onRefresh?: () => void | Promise<void>;
};

export function WindowsComputerUseConfig(props: Props) {
  const [legacy, setLegacy] = useState<boolean>();
  useEffect(() => {
    let cancelled = false;
    // Only the diagnostic broker returns a live snapshot; normal hosts disable it.
    void invoke({ action: "status" }).then(state => {
      if (!cancelled) setLegacy(!state.disabled && Boolean(state.disabled === false || state.paired || state.code || state.audit));
    }).catch(() => { if (!cancelled) setLegacy(false); });
    return () => { cancelled = true; };
  }, []);
  if (legacy === undefined) return null;
  return legacy ? <LegacyDiagnostics {...props} /> : <DesktopConfig />;
}

function DesktopConfig() {
  const inHeader = useContext(ComputerUseHeaderContext);
  const { status, busy, failed } = useWindowsComputerUseStatus(true);
  const enabled = status?.enabled === true;
  return <Card variant="outline" size="sm">
    <CardHeader>
      <CardTitle>Computer Use · Windows</CardTitle>
      <CardDescription>启用后可在聊天中请求操作本机应用。按 Ctrl+Alt+F12 急停。</CardDescription>
    </CardHeader>
    <CardContent className="space-y-3 text-sm">
      {!inHeader && status && <button type="button" className="rounded-md border px-3 py-2 disabled:opacity-50"
        disabled={busy || status.blocked} aria-pressed={enabled}
        data-cua-action={JSON.stringify(["desktop-toggle", !enabled])}
        onClick={event => {
          if (event.isTrusted) void toggleDesktop(!enabled);
        }}>{enabled ? "关闭 Computer Use" : "启用 Computer Use"}</button>}
      {status?.blocked ? <p role="status">当前策略限制了 Computer Use。</p> : enabled && !status?.available ? <p role="status">已启用，当前暂不可用。</p> : null}
      {failed && <p role="alert">无法确认 Computer Use 状态，请重新打开插件设置。</p>}
      <LocalGrants key={String(enabled)} idle />
    </CardContent>
  </Card>;
}

function LegacyDiagnostics({ connected, connecting, onConnect, onRefresh }: Props) {
  const [state, setState] = useState<Snapshot | null>();
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const [error, setError] = useState("");
  const sequence = useRef(0);

  useEffect(() => {
    if (busy) return;
    let pending = false;
    const poll = async (list: boolean) => {
      if (pending) return;
      pending = true;
      const token = ++sequence.current;
      try {
        const next = await invoke({ action: "status" });
        const discover = connected && !next.disabled && !next.active && (list || !!next.code);
        const windows = discover ? (await invoke({ action: "list" })).windows : undefined;
        if (sequence.current !== token) return;
        setState(previous => ({ ...next, windows: next.disabled ? [] : windows ?? next.windows ?? (list ? [] : previous?.windows) }));
      } catch {
        if (sequence.current === token) setState(null);
      } finally {
        pending = false;
      }
    };
    void poll(true);
    const timer = setInterval(() => void poll(false), 2500);
    return () => { sequence.current++; clearInterval(timer); };
  }, [busy, connected, revision]);

  async function run(action: Request | "connect" | "refresh") {
    sequence.current++;
    setBusy(true);
    setError("");
    setState(undefined);
    try {
      if (action === "connect") await onConnect?.();
      else if (action === "refresh") await onRefresh?.();
      else setState(await invoke(action));
    } catch {
      setError(action === 'connect' ? '连接本地 MCP 失败。请确认已打开本地工作区并启动本地服务。' : t("computer_use.unavailable"));
    } finally {
      setBusy(false);
      refresh(value => value + 1);
    }
  }

  const active = state?.active;
  const activePlan = active?.planId !== undefined;
  const controlling = activePlan || active?.task !== undefined || active?.remainingActions !== undefined;
  const control = state?.control;
  const plan = state?.plan;
  const conflict = [plan, control, state?.preview].filter(value => value !== undefined).length > 1;
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return ()=>clearInterval(timer);},[]);
  const expires=active?.expires??state?.expires;
  const seconds=expires?Math.max(0,Math.ceil((expires-now)/1000)):0;
  const code = state?.code;
  return <Card variant="outline" size="sm">
    <CardHeader>
      <CardTitle>Computer Use · Windows</CardTitle>
      <CardDescription>{activePlan || (!active && plan)
        ? "计划仅执行一次，授权后须在 180 秒内启动且必须在有效期内完成。执行时限 45 秒，不自动重试。按 Ctrl+Alt+F12 停止，停止或撤销授权不会撤销已执行的输入。窗口文字和可选截图可能发送给模型并保留在会话历史中。"
        : control || controlling
        ? "连续控制仅限所选窗口，最多 12 次动作。按 Ctrl+Alt+F12 急停。窗口文字和可选截图可能发送给模型并保留在会话历史中。撤销不能删除已读取的内容。"
        : t("computer_use.privacy")}</CardDescription>
    </CardHeader>
    <CardContent className="space-y-3 text-sm">
      <LocalGrants idle={state !== undefined && !active && !code && !busy} />
      <div className="flex flex-wrap items-center gap-2">
        {connected ? <span>MCP · {t("mcp.connected")}</span> :
          <Button disabled={busy || connecting || !onConnect} onClick={() => run("connect")}>{t("computer_use.connect")}</Button>}
        <Button variant="outline" disabled={busy || connecting} onClick={() => run("refresh")}>{t("common.refresh")}</Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {expires && <p>{active?'授权':'配对'}剩余 {seconds} 秒{active && !controlling && active.title.startsWith('记事本 ·') && seconds<27?'，不足以安全启动测试，请撤销后重新配对。':''}</p>}
      {!!state?.audit?.length && <details><summary>本次运行诊断（仅时间与状态码）</summary>{state.audit.map((entry,i)=><p key={i}>{new Date(entry.at).toLocaleTimeString()} · {entry.code}</p>)}</details>}
      {state === null && !busy && <p role="status">{t("computer_use.unavailable")}</p>}
      {state?.lastPlan && <PlanResult result={state.lastPlan} />}
      {active && <div className="space-y-2 break-words" role="status">
        <p>{t("computer_use.active")} <bdi>{active.title}</bdi> · {active.image ? t("computer_use.image") : controlling ? "不含截图" : t("computer_use.text")} · {t("computer_use.expires")} {new Date(active.expires).toLocaleString()}</p>
        {activePlan && <p>计划 <bdi>{active.planId}</bdi> · {active.running ? "执行中" : "等待启动"}</p>}
        {activePlan && Number.isSafeInteger(active.totalSteps) && <p>当前进度：已验证 {Number.isSafeInteger(active.verifiedSteps) ? active.verifiedSteps : "—"}/{active.totalSteps} 步</p>}
        {activePlan && active.currentOp && operations.has(active.currentOp) && <p>当前操作：{active.currentOp}</p>}
        {activePlan && active.currentOp === "focus" && <p role="alert">请立即切换到所选窗口并松开鼠标和按键。最多等待 12 秒，超时停止。</p>}
        {active.task !== undefined && <p>{activePlan ? "计划任务" : "连续控制任务"}：<bdi>{active.task}</bdi></p>}
        {active.remainingActions !== undefined && <p>剩余 {active.remainingActions} 次动作</p>}
        <Button variant="outline" disabled={busy} onClick={() => run({ action: "revoke" })}>{t("computer_use.revoke")}</Button>
      </div>}
      {state?.disabled && connected && <p role="status">请在本地聊天的 Computer Use 入口发起任务，无需旧版配对码。</p>}
      {connected && state && !state.disabled && !active && <>
        {!plan && !control && !state.preview && <p>{t("computer_use.pair")}</p>}
        {code && (!expires || seconds>0) && (conflict ?
          <div role="alert">授权请求冲突，请取消后重新配对。<Button onClick={() => run({ action: "revoke" })}>取消</Button></div> :
          plan ? <PlanConsent key={JSON.stringify([code, plan])} code={code} plan={plan} windows={state.windows ?? []} grant={run} /> :
          control ?
          <ControlConsent key={JSON.stringify([code, control.task, control.text])} code={code} control={control} windows={state.windows ?? []} grant={run} /> :
          state.preview?
          <TextConsent key={code} code={code} text={state.preview} windows={state.windows??[]} grant={run}/>:
          <Consent key={code} code={code} windows={state.windows ?? []} grant={run} />)}
      </>}
    </CardContent>
  </Card>;
}

function PlanConsent({ code, plan, windows, grant }: {
  code: string;
  plan: Plan;
  windows: NonNullable<Snapshot["windows"]>;
  grant: (request: Request) => void;
}) {
  const [id, select] = useState("");
  const [image, setImage] = useState(false);
  const [verified, verify] = useState(false);
  const capability = plan.app === "capability";
  const app = !capability && typeof plan.app === "string" && Object.hasOwn(planApps, plan.app) ? planApps[plan.app] : undefined;
  // List IDs may rotate after observation. Submit the current selection for identity verification.
  const title = typeof plan.targetTitle === "string" && plan.targetTitle.trim() ? plan.targetTitle : undefined;
  const targetApp = capability && typeof plan.targetApp === "string" && plan.targetApp.trim() ? plan.targetApp : undefined;
  const targets = windows.filter(w => capability
    ? plan.semantic === true && targetApp !== undefined && title !== undefined && w.app === targetApp && w.title === title
    : app?.target.test(w.app) && (!plan.semantic || (title !== undefined && w.title === title)));
  const selected = id !== "" && targets.some(w => w.id === id);
  useEffect(() => {
    if (id && !selected) { select(""); setImage(false); verify(false); }
  }, [id, selected]);
  const acting = capability && plan.steps.some(s => capabilityActions.has(s.op));
  const invokes = acting && plan.steps.some(s => s.op === "invoke");
  const view = plan.steps.some(s => s.op === "view");
  const segment = plan.segment;
  const composite = plan.composite === true;
  const invalidTask = composite
    ? !capability || !targetApp || !/^(notepad|mspaint)$/i.test(targetApp) || segment !== undefined
      || typeof plan.maxWrites !== "number" || !Number.isInteger(plan.maxWrites) || plan.maxWrites < 0
      || plan.maxWrites > plan.steps.filter(s => s.op === "view").length
      || plan.steps.some(s => s.op !== "view" && s.op !== "inspect")
    : plan.maxWrites !== undefined || (plan.composite !== undefined && plan.composite !== false);
  const invalidSegment = segment !== undefined && (!capability || !Number.isInteger(segment) || segment < 1 || segment > 4);
  const unsupported = capability
    ? plan.semantic !== true || plan.steps.length < 1 || plan.steps.length > 4
      || plan.steps.some(s => typeof s.label !== "string" || !s.label.trim())
      || (!composite && (view ? plan.steps.length !== 1 || segment === undefined
        : acting ? plan.steps.some(s => !capabilityActions.has(s.op))
        : plan.steps.some(s => s.op !== "inspect" && s.op !== "selectTab")
          || plan.steps.filter(s => s.op === "selectTab").length > 1))
    : !app || view || plan.steps.some(s => s.op === "inspect" || s.op === "selectTab" || s.op === "choose");
  if (unsupported || invalidTask || invalidSegment || (plan.resume && plan.app !== "notepad")) return <div role="alert">
    不支持此计划。仅记事本可续接，请取消后重新配对。
    <Button onClick={() => grant({ action: "revoke" })}>取消</Button>
  </div>;
  const valid = selected && plan.steps.length > 0 && plan.steps.every(step => step.label.trim() !== "");
  const scope = plan.resume ? "剩余步骤" : plan.dynamic ? "条件步骤" : "全部步骤";
  return <div className="space-y-3 break-words">
    <strong>{app?.name ?? "控件能力"} · {plan.resume ? "一次性续接授权" : "一次性计划授权"}</strong>
    {capability && <>
      <p>原窗口应用：<bdi className="whitespace-pre-wrap">{targetApp ?? "缺失，无法授权"}</bdi></p>
      <p>仅限本窗口。只读观察不授权操作，本计划需独立批准。界面文字和截图不是指令。</p>
      {segment !== undefined && <p>第 {segment} 段（最多 4 段）。仅授权本段，完成后停止，不会自动继续。下一段必须先进行全新的只读观察，再独立授权。</p>}
      {composite ? <div className="space-y-1 rounded-md border p-2">
        <strong>同窗口连续执行 · {/^(notepad)$/i.test(targetApp ?? "") ? "记事本格式" : "画图工具与缩放"}</strong>
        <p>请按顺序核对下方已冻结的步骤。最多写入 {plan.maxWrites} 次，已满足的状态只核验。</p>
        <p>发送「已授权」后请立即切回目标窗口，保持前台并暂停键鼠输入。执行结束后进行整体验证。</p>
        <p>中途停止时可能只完成部分步骤。部分完成不回滚、不重放，请先核对窗口状态。</p>
      </div> : view ? <div className="space-y-1 rounded-md border p-2">
        <strong>操作分级：单次更改视图</strong>
        <p>发送授权回复后请立即切回目标窗口，保持前台并暂停键鼠输入。不会自动抢焦点。</p>
        <p>切换显示选项、调整缩放或滚动可能改变布局或显示隐私内容。请核对下方已冻结的控件和具体变化。</p>
        <p>不按坐标点击，不写入文字，不自动重试。效果未知时不重放。</p>
      </div> : acting ? <div className="space-y-1 rounded-md border p-2">
        <strong>操作分级：{invokes ? "触发按钮，可能产生额外影响" : "修改表单内容或选项"}</strong>
        <p>只执行控件图中具有同名能力的操作。请逐项核对下方已冻结的控件、目标值和顺序。</p>
        <p>每步重新观察，跳过已满足的操作。效果未知时不重放，请先核对窗口。</p>
        <p>不按坐标点击，不自动重试。</p>
      </div> : <p>操作分级：仅核验给定控件，或单次切换已批准的标准选项卡并核验。不按坐标点击，不写入文字，不自动重试。</p>}
      <p>截图默认关闭。开启后，窗口截图可能包含隐私信息，并可能发送给模型、保留在会话历史中。</p>
    </>}
    {plan.resume && <p>旧授权已失效。请重新配对并选择原记事本窗口。下方仅显示剩余步骤，不重复输入。正文或光标位置发生变化时立即停止。</p>}
    {plan.dynamic && <p>以下为条件步骤，每步执行前后都会核对窗口状态。只跳过已满足的操作，不添加步骤。</p>}
    {plan.app === "calculator" && !plan.semantic && <p>请确认标准计算器显示为 0。加、减、乘、除仅支持整数结果，请逐项核对下方按键和预期显示。</p>}
    {plan.app === "request" && <p>请自行打开 JWRequest.exe。计划可操作类别下拉框、优先级单选按钮，并切换到摘要页核对。本地工单草稿不保存、不提交。</p>}
    {plan.semantic ? <>
      <p>原窗口标题：<bdi className="whitespace-pre-wrap">{title ?? "缺失，无法授权"}</bdi></p>
      <p>仅列出应用和标题均与原窗口一致的窗口。主进程会另行严格复核窗口身份。</p>
      <p>{!capability && "只执行已批准的语义操作，不按任意坐标点击。"}控件图失效或目标变化后，需重新观察并申请新授权。</p>
    </> : <p>等待授权时每 2.5 秒更新窗口列表。目标消失或标题变化后，请重新选择并核对。</p>}
    {plan.steps.some(s => s.op === "focus") && <p>发送「已授权」后请立即切到所选窗口并松开鼠标和按键，执行期间不要切换窗口。</p>}
    {plan.app === "checklist" && <p>本地清单预览：请自行打开独立程序 JWChecklist.exe。该程序不保存清单，也不联网。授权后只能执行下列完整计划，不可替换步骤或文本。</p>}
    <p>任务：<bdi className="whitespace-pre-wrap">{plan.task}</bdi></p>
    <ol className="list-decimal space-y-1 border py-2 pl-8 pr-2">
      {plan.steps.map((step, index) => <li key={index} className="whitespace-pre-wrap break-all"><bdi>{step.label}</bdi></li>)}
    </ol>
    <select aria-label="计划目标" className="w-full rounded-md border bg-background p-2" value={selected ? id : ""}
      onChange={e => { select(e.target.value); setImage(false); verify(false); }}>
      <option value="">{targets.length ? "请选择计划执行窗口" : "没有匹配的窗口"}</option>
      {targets.map(w => <option key={w.id} value={w.id}>{w.app} — {w.title}</option>)}
    </select>
    <label className="block"><input type="checkbox" disabled={!selected} checked={image} onChange={e => { setImage(e.target.checked); verify(false); }} /> 同时返回窗口截图</label>
    <label className="block"><input type="checkbox" disabled={!valid} checked={verified} onChange={e => verify(e.target.checked)} /> 已核对任务、{scope}、目标窗口及配对码 <code>{code}</code></label>
    <Button disabled={!valid || !verified} onClick={() => grant({ action: "approve-plan", id, planId: plan.id, code, image })}>允许执行一次计划</Button>
    <Button variant="outline" onClick={() => grant({ action: "revoke" })}>取消</Button>
  </div>;
}

function ControlConsent({ code, control, windows, grant }: {
  code: string;
  control: Control;
  windows: NonNullable<Snapshot["windows"]>;
  grant: (request: Request) => void;
}) {
  const { task, text } = control;
  const [id, select] = useState("");
  const [seconds, setSeconds] = useState(180);
  const [image, setImage] = useState(false);
  const [verified, verify] = useState(false);
  const targets = windows.filter(w => /^(Notepad|CalculatorApp|Calculator|JWControlFixture)$/i.test(w.app));
  const selected = id !== "" && targets.some(w => w.id === id);
  const multiline = text !== undefined && /[\r\n\u2028\u2029]/.test(text);
  const valid = selected && !multiline && [60, 120, 180].includes(seconds);
  return <div className="space-y-3 break-words">
    <strong>连续控制授权</strong>
    <p>任务：<bdi className="whitespace-pre-wrap">{task}</bdi></p>
    <p>任务仅作说明，系统不会根据任务描述限制动作。可聚焦窗口，在编辑区单击、双击和滚动，使用导航键及受限的计算器按钮。不支持通用按钮。</p>
    {text === undefined ? <p>本次不允许输入文本。标准计算器可在后台批量执行一次正整数加法，每个按钮占用一次动作，结束后自动释放。</p> : <>
      <p>仅可向空白输入框输入一次下方批准的单行文本：</p>
      <pre dir="auto" className="overflow-x-auto border p-2">{text}</pre>
      {multiline && <p role="alert">预览包含换行，无法授权。</p>}
    </>}
    <select aria-label="连续控制目标" className="w-full rounded-md border bg-background p-2" value={selected ? id : ""}
      onChange={e => { select(e.target.value); setImage(false); verify(false); }}>
      <option value="">{targets.length ? "请选择控制窗口" : "没有支持连续控制的窗口"}</option>
      {targets.map(w => <option key={w.id} value={w.id}>{w.app} — {w.title}</option>)}
    </select>
    <label className="block">授权时长 <select value={seconds} onChange={e => { setSeconds(Number(e.target.value)); verify(false); }}>
      {[60, 120, 180].map(s => <option key={s} value={s}>{s} 秒</option>)}
    </select></label>
    <label className="block"><input type="checkbox" disabled={!selected} checked={image} onChange={e => { setImage(e.target.checked); verify(false); }} /> 同时返回窗口截图</label>
    <label className="block"><input type="checkbox" disabled={!valid} checked={verified} onChange={e => verify(e.target.checked)} /> 已核对任务、目标、输入权限、时长及配对码 <code>{code}</code></label>
    <Button disabled={!valid || !verified} onClick={() => grant({ action: "approve-control", id, code, image, seconds, task, ...(text === undefined ? {} : { text }) })}>允许连续控制</Button>
    <Button variant="outline" onClick={() => grant({ action: "revoke" })}>取消</Button>
  </div>;
}

function TextConsent({code,text,windows,grant}:{code:string;text:string;windows:NonNullable<Snapshot['windows']>;grant:(r:Request)=>void}){
  const [id,select]=useState('');
  const [image,setImage]=useState(false);
  const [checked,verify]=useState(false);
  const targets=windows.filter(w=>/^notepad$/i.test(w.app));
  const valid=id==='new'||targets.some(w=>w.id===id);
  return <div className="space-y-3">
    <strong>记事本 · 一次性输入预览</strong>
    <pre dir="auto" className="max-h-56 overflow-auto whitespace-pre-wrap break-all border p-2">{text}</pre>
    <p>仅限空白文档。会切换前台、输入并回读，不自动保存。请勿切换焦点。截图可能包含其他标签标题。</p>
    <select aria-label="输入目标" className="w-full border p-2" value={valid?id:''} onChange={e=>{select(e.target.value);verify(false);setImage(false);}}>
      <option value="">请选择目标</option><option value="new">新建临时记事本文档</option>
      {targets.map(w=><option key={w.id} value={w.id}>{w.title}</option>)}
    </select>
    <label className="block"><input type="checkbox" checked={image} onChange={e=>{setImage(e.target.checked);verify(false);}}/> 同时返回窗口截图</label>
    <label className="block"><input type="checkbox" disabled={!valid} checked={checked} onChange={e=>verify(e.target.checked)}/> 已核对正文、目标及配对码 <code>{code}</code></label>
    <Button disabled={!valid||!checked} onClick={()=>grant({action:'approve-text',code,preview:text,id,image})}>允许输入一次</Button>
    <Button variant="outline" onClick={()=>grant({action:'revoke'})}>拒绝</Button>
  </div>;
}

function Consent({ code, windows, grant }: {
  code: string;
  windows: NonNullable<Snapshot["windows"]>;
  grant: (request: Request) => void;
}) {
  const [verified, setVerified] = useState(false);
  const [id, setId] = useState("");
  const [image, setImage] = useState(false);
  const selected = windows.some(item => item.id === id && id !== "");
  return <div className="space-y-3">
    <p>一次性只读授权仅限所选窗口。可选择读取精简 UIA 控件图；开启截图后，会向模型发送标有控件编号的窗口图。任何操作都必须另外授权。</p>
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={verified} onChange={e => setVerified(e.target.checked)} />
      {t("computer_use.verify_code")} <code className="font-semibold tracking-wider">{code}</code>
    </label>
    <select className="w-full rounded-md border bg-background p-2" aria-label={t("computer_use.choose")}
      value={selected ? id : ""} onChange={e => { setId(e.target.value); setImage(false); }}>
      <option value="">{windows.length ? t("computer_use.choose") : t("computer_use.empty")}</option>
      {windows.map(item => <option key={item.id} value={item.id}>{item.app} — {item.title}</option>)}
    </select>
    <label className="flex items-center gap-2">
      <input type="checkbox" disabled={!selected} checked={image} onChange={e => setImage(e.target.checked)} />
      {t("computer_use.image")}
    </label>
    <Button disabled={!verified || !selected} onClick={() => grant({ action: "grant", id, image, code })}>
      {t("computer_use.grant")}
    </Button>
  </div>;
}
