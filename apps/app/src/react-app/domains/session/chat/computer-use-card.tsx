import { useLayoutEffect, useRef, useState, type SyntheticEvent } from "react";

export type Scope = { workspaceId: string; sessionId: string };
type Command = { action: "chat-available" } | { action: "chat-open"; text: string } |
  { action: "chat-approve"; requestId: string; windowId: string; remember: boolean; saved?: boolean } |
  { action: "chat-status" | "chat-stop" | "chat-close" | "chat-pause" | "chat-resume"; requestId: string };
const phases = {
  pending: "等待授权", running: "运行中", paused: "已暂停", stopped: "已停止",
  verified: "已验证完成", partial: "部分完成", unknown: "结果未知，请检查目标窗口", failed: "执行失败",
};
type Target = { id: string; title: string; trusted: boolean; canRemember: boolean };
type Snapshot = {
  available: boolean; requestId?: string; phase?: keyof typeof phases; windows?: Target[]; saved?: boolean;
  app?: string; label?: string; verified?: number; total?: number; reason?: string;
  steps?: ("verified" | "skipped")[]; outcome?: string;
};

async function invoke(scope: Scope, command: Command) {
  const desktop = window.__JUGGLEWORK_ELECTRON__;
  if (desktop?.meta?.platform !== "windows" || !desktop.invokeDesktop) throw new Error("Unavailable");
  const send = desktop.invokeDesktop as unknown as (name: "windowsComputerUse", request: Scope & Command) => Promise<Snapshot>;
  return send("windowsComputerUse", { ...scope, ...command });
}

function trusted(event: SyntheticEvent) {
  return event.isTrusted === true && event.nativeEvent?.isTrusted === true && event.currentTarget.isConnected;
}

const button = "rounded-md border border-border px-2 py-1 hover:bg-gray-3 disabled:opacity-50";
const tasks = ["记事本开启加粗和斜体", "画图放大", "画图缩小", "计算器 72/8"];

// Deliberately outside the transcript and composer/control actions. Only this
// card's local draft can become chat-open; the host owns remembered matches.
export function ComputerUseCard({ workspaceId, sessionId }: Scope) {
  const scope = { workspaceId, sessionId };
  const [snapshot, setSnapshot] = useState<Snapshot>({ available: false });
  const [expanded, setExpanded] = useState(false);
  const [text, setText] = useState("");
  const [choice, setChoice] = useState({ key: "", remember: false });
  const [busy, setBusy] = useState<Command["action"] | null>(null);
  const state = useRef({ serial: 0, id: "", busy: false, timer: undefined as ReturnType<typeof setTimeout> | undefined });

  function release() {
    const current = state.current;
    current.serial++;
    current.busy = false;
    clearTimeout(current.timer);
    if (current.id) void invoke(scope, { action: "chat-close", requestId: current.id }).catch(() => {});
    current.id = "";
  }

  useLayoutEffect(() => {
    const serial = ++state.current.serial;
    const checkAvailability = async () => {
      const result = await invoke(scope, { action: "chat-available" }).catch(() => null);
      if (state.current.serial !== serial) return;
      if (result?.available === true) setSnapshot({ available: true });
      else state.current.timer = setTimeout(checkAvailability, 5000);
    };
    void checkAvailability();
    return release;
  }, [workspaceId, sessionId]);

  async function run(command: Command) {
    const current = state.current;
    if (current.busy && command.action !== "chat-stop") return;
    if ("requestId" in command && command.requestId !== current.id) return;
    clearTimeout(current.timer);
    const serial = ++current.serial;
    current.busy = command.action !== "chat-status";
    if (current.busy) setBusy(command.action);
    try {
      const result = await invoke(scope, command);
      if (current.serial !== serial) {
        // Closing or changing panes before open resolves must also revoke a
        // host-started remembered run, using its ORIGINAL chat scope.
        if (command.action === "chat-open" && result?.requestId) {
          void invoke(scope, { action: "chat-close", requestId: result.requestId }).catch(() => {});
        }
        return;
      }
      if (command.action === "chat-open") current.id = result.requestId?.trim() ? result.requestId : "";
      if (result.available !== true) {
        release();
        setBusy(null);
        setChoice({key:'',remember:false});
        setSnapshot({available:true,phase:command.action==='chat-open'?'failed':'unknown',reason:'连接或授权已失效。请核对目标窗口；不会自动重试。'});
        return;
      }
      if ((result.requestId !== undefined && result.requestId !== current.id) || !result.phase || !Object.hasOwn(phases, result.phase)) {
        throw new Error("Invalid chat response");
      }
      const requestId = current.id;
      if (command.action === 'chat-open' && result.phase === 'pending' && result.saved && result.windows?.length === 1 && result.windows[0].trusted && result.windows[0].canRemember && document.hasFocus()) {
        current.busy = false;
        void run({action:'chat-approve',requestId,windowId:result.windows[0].id,remember:false,saved:true});
        return;
      }
      if (["pending", "running", "paused"].includes(result.phase)) {
        if (!requestId) throw new Error("Missing request");
        current.timer = setTimeout(() => {
          if (current.serial === serial) void run({ action: "chat-status", requestId });
        }, 600);
      }
      setSnapshot(previous => ({ ...previous, ...result, requestId, reason: result.reason }));
    } catch {
      if (current.serial !== serial) return;
      release();
      setSnapshot({ available: true, phase: "unknown" });
      setBusy(null);
    } finally {
      if (current.serial === serial) {
        current.busy = false;
        setBusy(null);
      }
    }
  }

  if (!snapshot.available) return null;
  const { phase, windows = [], label, app, verified, total, reason, requestId = "" } = snapshot;
  const active = phase === "pending" || phase === "running" || phase === "paused";
  const key = (target: Target) => JSON.stringify([requestId, label, target.id, target.title, target.trusted, target.canRemember]);
  const selected = windows.find(target => key(target) === choice.key) ?? (windows.length===1 && windows[0].trusted ? windows[0] : undefined);
  const canRemember = selected?.trusted === true && selected.canRemember === true;
  return <div className="mx-auto mb-2 w-full max-w-[800px] px-4 text-xs">
    {!expanded ? <button type="button" className={button} onClick={event => {
      if (trusted(event)) setExpanded(true);
    }}>Computer Use</button> : <section data-cua-pane={JSON.stringify([workspaceId,sessionId])} aria-label="Computer Use" className="max-h-[40vh] space-y-2 overflow-auto rounded-xl border border-border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <strong>Computer Use</strong><span className="grow">仅授权所选窗口内标签列出的操作 · 截图关闭</span>
        {active && <button type="button" className={`${button} text-red-11`} disabled={busy === "chat-stop"} onClick={event => {
          if (trusted(event)) void run({ action: "chat-stop", requestId });
        }}>停止</button>}
        <button type="button" className={button} onClick={event => {
          if (!trusted(event)) return;
          release();
          setExpanded(false);
          setSnapshot({ available: true });
          setBusy(null);
          setChoice({ key: "", remember: false });
          setText("");
        }}>{active || busy ? "取消并关闭" : "关闭"}</button>
      </div>
      {!phase ? <>
        <p>空白记事本格式、画图缩放或计算器。唯一可信匹配已记住的目标时，点击发起将直接运行。</p>
        <div className="flex flex-wrap gap-1">{tasks.map(task => <button key={task} type="button" className={button} disabled={!!busy}
          onClick={event => { if (trusted(event)) setText(task); }}>{task}</button>)}</div>
        <div className="flex gap-2">
          <input aria-label="操作任务" placeholder="输入要执行的操作" className="min-w-0 grow rounded-md border border-border bg-transparent px-2"
            value={text} disabled={!!busy} onChange={event => { if (trusted(event)) setText(event.currentTarget.value); }} />
          <button type="button" className={button} data-cua-action={JSON.stringify(['chat-open',workspaceId,sessionId,text.trim()])} disabled={!!busy || !text.trim()} onClick={event => {
            if (trusted(event) && text.trim()) void run({ action: "chat-open", text: text.trim() });
          }}>{busy ? "正在发起…" : "发起任务"}</button>
        </div>
      </> : <>
        <p className="break-words"><bdi>{app}</bdi> · <bdi>{label || text}</bdi></p>
        <p role="status">{phase === 'verified' && snapshot.outcome === 'already_satisfied' ? '已满足，无需修改' : phases[phase]} {total != null && `· 已验证 ${verified ?? 0}/${total}`} <bdi>{reason}</bdi></p>
        {!!snapshot.steps?.length && <ol className="flex flex-wrap gap-2">{snapshot.steps.map((step,index)=><li key={index}>第 {index+1} 步：{step==='skipped'?'已满足，跳过':'已执行并核验'}</li>)}</ol>}
        {phase === "pending" && <>
          <p>允许激活所选窗口、读取控件状态并执行上述操作，最多 {total} 步，最长 45 秒。不截屏。可按 Ctrl+Alt+F12 停止。</p>
          {!windows.length && <p>等待可用窗口</p>}
          {windows.map(target => <label key={key(target)} className="flex items-center gap-2">
            <input type="radio" disabled={!!busy || !target.id || target.trusted !== true} checked={selected === target}
              onChange={event => { if (trusted(event)) setChoice({ key: key(target), remember: false }); }} />
            <bdi className="break-all">{target.title}</bdi>{target.trusted !== true && "（不可信）"}
          </label>)}
          {canRemember && <label className="mr-3"><input type="checkbox" checked={choice.remember} disabled={!!busy}
            onChange={event => { if (trusted(event) && selected) setChoice({ key:key(selected), remember: event.currentTarget.checked }); }} /> 始终允许此应用（{app==='Paint'?'画图缩放':'空白记事本格式'}）</label>}
          <button type="button" className={button} data-cua-action={JSON.stringify(['chat-approve',workspaceId,sessionId,requestId,selected?.id,canRemember && choice.remember])} disabled={!!busy || !label?.trim() || !selected?.trusted} onClick={event => {
            if (trusted(event) && label?.trim() && selected?.trusted === true && selected.id) {
              void run({ action: "chat-approve", requestId, windowId: selected.id, remember: canRemember && choice.remember });
            }
          }}>授权并运行</button>
        </>}
        {(phase === "running" || phase === "paused") && <button type="button" className={button} data-cua-action={phase==='paused'?JSON.stringify(['chat-resume',workspaceId,sessionId,requestId]):undefined} disabled={!!busy} onClick={event => {
          if (trusted(event)) void run({ action: phase === "paused" ? "chat-resume" : "chat-pause", requestId });
        }}>{phase === "paused" ? "继续" : "暂停"}</button>}
      </>}
    </section>}
  </div>;
}
