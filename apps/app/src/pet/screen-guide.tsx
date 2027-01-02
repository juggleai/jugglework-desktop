import { useEffect, useRef, useState } from "react";
import { ArrowUp, Mic, RefreshCw, ScanSearch, Square, X } from "lucide-react";
import type { GuideView, PetTarget, PetWindowBridge } from "@/app/lib/desktop-pet-types";

export function ScreenGuide({ view, bridge, onDraft }: {
  view: GuideView; bridge: PetWindowBridge; onDraft: (target: PetTarget, text: string) => void;
}) {
  const [sessions, setSessions] = useState<PetTarget[]>();
  useEffect(() => {
    if (!view.handoff) return;
    let active = true;
    void bridge.action({ type: "sessions" }).then(result => {
      if (active) setSessions((result?.targets ?? []).filter(item => item.workspaceId === view.handoff));
    }).catch(() => { if (active) setSessions([]); });
    return () => { active = false; };
  }, [bridge, view.handoff]);
  const field = useRef<HTMLInputElement>(null);
  const [visual, setVisual] = useState(true);
  const [drill, setDrill] = useState(false);
  const [tasks, setTasks] = useState(false);
  const [controls, setControls] = useState(false);
  const [restricted, setRestricted] = useState(false);
  const [question, setQuestion] = useState("");
  const send = bridge.guide!;
  const busy = view.phase !== "idle";
  const auto = view.continuous;
  const visualOperation = view.dialogue && (view.demo || view.operationApp === "calculator");
  const allowTalk = view.dialogue && view.engine === "local" && view.voiceEnabled;
  const active = view.phase === "starting" || view.phase === "listening";
  useEffect(() => () => bridge.keyboard(false), [bridge]);
  const vision = view.vision;
  const operating = view.mode === "operate";
  const handsFree = view.automaticCalculator && operating && view.operationApp === "calculator" && view.engine === "local" && view.voiceEnabled;
  const confirmation = view.confirmation;
  if (view.handoff && view.summary) return <section className="pet-guide" data-pet-hit>
    <header><strong>选择会话 · 仅添加草稿</strong><button onClick={() => void send({ type: "close" })}><X size={16}/></button></header>
    <div>{view.summary}</div>
    <small>已释放窗口控制。选择下方会话后可编辑，需手动发送。</small>
    <div className="guide-list">{sessions?.map(target =>
      <button key={target.key} onClick={() => onDraft(target, view.summary!)}>{target.project} · {target.title}</button>)}</div>
    {sessions?.length === 0 && <small>当前项目没有可用会话。</small>}
  </section>;
  if (view.crossActive) return <section className="pet-guide guide-cross" data-pet-hit data-dialogue data-phase={view.phase} aria-label="跨应用语音">
    <header><ScanSearch size={16}/><strong>{view.target ? view.target.name + " · #" + view.target.number : "跨应用语音"}</strong>
      <button aria-label="关闭指引" onClick={() => void send({ type: "close" })}><X size={16}/></button>
    </header>
    <div className="guide-row"><Mic size={14}/><strong>{view.phase === "listening" ? "正在听" : view.phase === "starting" ? "准备聆听…" :
      view.phase === "switching" ? "正在切换窗口…" : view.phase === "decoding" ? "正在识别…" : "正在核对…"}</strong>
      <small>{view.interruptListening ? "可说「停止操作」" : vision?.revision ? "画面 " + vision.revision + " · 控件 " + vision.controls : view.target ? "系统控件" : "本机中文"}</small></div>
    {view.heard && <small className="guide-heard">你说　{view.heard}</small>}
    <div role="status" aria-live="polite">{view.message}</div>
    {view.sequence && <small>{view.sequence}</small>}
    {view.notice && <small className="guide-change">{view.notice}</small>}
    <div className="guide-sight"><small>{view.drill ? "验收已开启 · 首次定位将重新规划" : view.adaptiveTasks && view.taskMode && view.operationApp==="finder" ? "可说「切到列表视图」或「访达窗口居中」" : view.crossHint || (view.modelTasks && view.taskMode ? "还可以说「看看活动监视器的内存」" : "试说「打开计算器，三加二等于」")}</small>
      <small>{view.adaptiveTasks && view.taskMode ? "可追问「刚才的结果是多少」或说「再乘以五」" : view.taskMode && view.robustTasks ? "试说「先看内存，再打开秒表，最后算七加八」" : view.taskMode && view.modelTasks ? "试说「打开秒表，顺便算七加八」" : view.taskMode ? "试说「打开秒表，再算七加八」" : "可说「切到时钟」「打开字体册」「切回计算器」"}</small>
    </div>
    <div className="guide-row"><small style={{flex:1}}>说「结束对话」或按 Esc</small>
      <button className="guide-auto" aria-pressed="true" onClick={() => void send({type:"stop"})}><Square size={11}/>停止</button></div>
  </section>;
  return <section className="pet-guide" data-pet-hit data-dialogue={view.dialogue} data-phase={view.phase} aria-label="屏幕指引">
    <header><ScanSearch size={16} /><strong>{view.target ? view.target.name + " · #" + view.target.number : "选择指引窗口"}</strong>
      <button title={view.target ? "切换窗口" : "刷新"} disabled={busy} onClick={() => void send({ type: "open" })}><RefreshCw size={14}/></button>
      <button aria-label="关闭指引" onClick={() => void send({ type: "close" })}><X size={16}/></button>
    </header>
    {view.engine && !view.demo && view.ax === false && <button disabled={busy} onClick={() => void send({ type: "permissions" })}>
      允许 JuggleWork {view.extended ? "" : view.crossApp ? "P7" : view.automaticCalculator ? "P6" : view.dialogue ? "P5" : view.canVision ? "P4" : "P3"} 控制设备 · 开启后刷新
    </button>}
    {view.crossApp && allowTalk && !auto && !view.demo && <div className="guide-sight">
      {view.adaptiveTasks && view.screenAllowed && !restricted && !drill && <>
        <button className="guide-auto guide-cross-start" disabled={busy || !view.operations}
          onClick={()=>void send({type:"crossStart",visual:true,controls:true,tasks:true})}>
          <Mic size={14}/>开始智能语音任务</button>
        <small>本机持续听写、读取目标窗口并免确认操作控件。执行中仅响应停止口令，按 Esc 随时退出。</small>
      </>}
      <button className="guide-auto guide-cross-start" disabled={busy || !view.operations} onClick={() => {
        void send({ type: "crossStart", visual, restricted, controls: controls && !restricted, tasks: tasks && controls && !restricted, drill: drill && tasks && controls && !restricted });
        setDrill(false);
      }}>
        <Mic size={14}/>{view.adaptiveTasks ? "按下方选项开始" : "开始跨应用语音"}</button>
      {view.extended ? <>
        <small>本机中文 · 免确认计算、切换时钟页面、搜索字体。说「停止」退出。</small>
        <label><input type="checkbox" checked={restricted} onChange={e=>setRestricted(e.target.checked)}/> 仅允许计算器、时钟和字体册</label>
        {!restricted && view.genericControls && <>
          <label><input type="checkbox" checked={controls} onChange={e=>setControls(e.target.checked)}/> 允许通用控件操作</label>
          {controls && view.visualTasks && view.screenAllowed && <>
            <label><input type="checkbox" checked={tasks} onChange={e=>setTasks(e.target.checked)}/> {view.modelTasks ? "一句话任务 · 本机大模型规划" : "一句话任务 · 本机视觉找控件"}</label>
            {tasks && view.robustTasks && <label><input type="checkbox" checked={drill} onChange={e=>setDrill(e.target.checked)}/> 验收时让首张定位快照失效一次</label>}
            {tasks && <small>{view.robustTasks ? "本机规划并操作目标窗口。试说「先看内存，再打开秒表，最后算七加八」。" : view.modelTasks ? "模型在本机拆分任务，读取目标窗口并自动操作。定位失败时可重新规划一次。试说「帮我看看秒表，顺便算一下七加八」。" : "读取目标窗口并自动执行。试说「打开秒表，再算七加八」。仅切换页面，不启动计时。"}</small>}
          </>}
          {controls && <small>可定位、选择导航标签、滚动和填写空输入框。仅在可信窗口中启用，不会按回车。</small>}
        </>}
        {!restricted && (view.discoverApps ? <details className="guide-directory">
          <summary>可呼叫 {view.installed?.length ?? 0} 款应用 · 查看名称</summary>
          <small>说「打开」加应用名，再说「切回上一个应用」。{controls ? "可说「有哪些控件」。" : "新增应用仅打开和切换，需有可用窗口。"}</small>
          <div>{view.installed?.map(name => <span key={name}>{name}</span>)}</div>
        </details> : <small>可用应用 · {view.installed?.join("、") || "正在检测"}。浏览器和访达仅切换。</small>)}
        {view.screenAllowed ? <label><input type="checkbox" checked={visual} onChange={e=>setVisual(e.target.checked)}/> 在本机核对计算器画面</label> :
          <button disabled={busy} onClick={()=>void send({type:"screenPermission"})}>仅核对控件 · 打开录屏权限设置</button>}
      </> : <small>自动打开、切换并操作计算器、时钟和字体册。{view.screenAllowed ? "只查看计算器画面。" : "只核对系统控件。"}</small>}
      {!view.target && view.message && <div role="status">{view.message}</div>}
    </div>}
    {view.target ? <>
      {view.engine && !auto && (!view.dialogue || view.online) && <>
        <div className="guide-row">
          <button disabled={busy} aria-pressed={view.engine === "local"} onClick={() => void send({ type: "engine", engine: "local" })}>本机中文</button>
          <button disabled={busy || !view.online} aria-pressed={view.engine === "realtime"} onClick={() => void send({ type: "engine", engine: "realtime" })}>实时听写{!view.online && " · 未配置"}</button>
        </div>
        <small>{view.engine === "local" ? "语音留在本机" : "语音发送至已配置的在线听写服务"}</small>
      </>}
      <div className="guide-row">
        <button disabled={busy || auto} aria-pressed={view.mode === "guide"} onClick={() => void send({ type: "mode", mode: "guide" })}>指引</button>
        <button disabled={busy || auto} aria-pressed={view.mode === "preview"} onClick={() => void send({ type: "mode", mode: "preview" })}>预演</button>
        {((view.operations && view.operationApp) || (view.dialogue && view.demo && vision)) && <button className="guide-operate" disabled={busy || auto} aria-pressed={operating}
          onClick={() => void send({ type: "mode", mode: "operate" })}>{visualOperation && vision ? "视觉操作" : "操作"}</button>}
        <small>{handsFree ? "语音算式自动执行" : operating ? "逐步确认" : "只读 · 不点击"}</small>
      </div>
      {view.canVision && (!operating || visualOperation) && <div className="guide-sight">
        <div className="guide-row">
          <button disabled={auto || (busy && !vision)} aria-pressed={!!vision}
            onClick={() => void send({ type: busy ? "stop" : "vision" })}>
            <ScanSearch size={14}/>{vision ? "关闭视觉" : "开启实时视觉"}
          </button>
          {vision?.revision ? <small aria-label="视觉状态">画面 {vision.revision} · 文字 {vision.texts} · 控件 {vision.controls} · 匹配 {vision.matched}</small>
            : !view.demo && !view.screenAllowed ? <button disabled={busy} onClick={() => void send({ type: "screenPermission" })}>屏幕录制设置</button>
            : <small>只看此窗口 · 本机处理</small>}
        </div>
        {vision && <small>{handsFree ? "逐键核对画面 · 按 Esc 可中止" : view.dialogue ? (operating ? "操作前后核对画面 · 每步需确认" : "本机感知 · 仅查看当前窗口") : "实时感知中 · 画面留在本机 · Qwen3-VL"}</small>}
      </div>}
      {view.dialogue && !auto && !vision && operating && view.operationApp === "calculator" && <small>仅核对系统控件。开启实时视觉可同时核对显示区。</small>}
      {allowTalk && <div className="guide-row dialogue-row">
        <button className="guide-auto" aria-pressed={!!auto} disabled={!auto && (busy || (!!vision && !vision.revision))}
          onClick={() => void send({type:"continuous"})}><Mic size={13}/>{auto ? "结束对话" : handsFree ? "连续对话 · 自动计算" : "连续对话"}</button>
        <small aria-live="polite">{auto ? (view.phase === "listening" ? (handsFree ? "正在听 · 请说算式或追问" : "正在听 · 停顿即提问") : view.phase === "starting" ? "准备聆听…" : handsFree && ["preparing", "executing"].includes(view.phase) ? "计算中 · Esc 中止" : "麦克风已暂停") : operating && view.operationApp === "calculator" ? "开始时将前置计算器" : "本机中文 · 静默 60 秒关闭"}</small>
      </div>}
      {view.dialogue && view.notice && view.phase !== "focusing" && <div className="guide-change">{view.notice}</div>}
      {view.heard && <small className="guide-heard">你说　{view.heard}</small>}
      <div role="status" aria-live="polite">{view.message}</div>
      {view.dialogue && !!view.turns && <div className="guide-row guide-memory">
        <small>记住最近 {view.turns} 轮{view.latency != null ? " · " + (view.latency < 1000 ? view.latency+" ms" : (view.latency/1000).toFixed(1)+" 秒") : ""}</small>
        {!busy && !auto && <button onClick={() => void send({type:"forget"})}>清除记忆</button>}
      </div>}
      {confirmation && <div className="guide-confirm" key={confirmation.id}>
        <button className="guide-approve" onClick={event => {
          if (event.nativeEvent.isTrusted && event.detail <= 1) void send({ type: "confirm", id: confirmation.id });
        }}>确认{confirmation.label}</button><small>15 秒内有效</small>
      </div>}
      {view.summary && <button onClick={() => void send({ type: "handoff" })}>将计算结果带到会话草稿</button>}
      {vision && view.demo && operating && !auto && <button disabled={busy || !vision.revision} onClick={()=>void send({type:"ask",text:"交换项目"})}>交换项目并核对画面</button>}
      {vision && view.demo && !auto && !operating && <div className="guide-row">
        {["橙色卡片上写的是什么？", "标记蓝色卡片上的项目"].map((text, i) =>
          <button key={text} disabled={busy || !vision.revision} onClick={() => void send({ type: "ask", text })}>
            {i === 0 ? "读橙色卡片" : "定位蓝色项目"}</button>)}
      </div>}
      {!auto && !operating && !vision && <div className="guide-row">{["定位窗口", "列出控件"].map((label, i) =>
        <button key={label} disabled={busy} onClick={() => void send({ type: "ask", text: label })}>{i + 1}　{label}</button>)}
      </div>}
      {!auto && !busy && !(operating && view.demo) && <form onSubmit={event => {
        event.preventDefault();
        if (busy || !question.trim()) return;
        void send({ type: "ask", text: question });
        setQuestion("");
        field.current?.blur();
        bridge.keyboard(false);
      }}>
        <input type="text" ref={field} placeholder={operating && view.demo ? "交换项目" : operating ? (view.operationApp === "fonts" ? "在搜索框输入宋体" : "七加八等于") : vision ? "问问窗口里有什么…" : view.voiceEnabled ? "输入问题或说出上方序号" : "输入问题，如“搜索按钮在哪”"} maxLength={300} value={question}
          onChange={e => setQuestion(e.target.value)} onPointerDown={() => void bridge.focusEditor().then(() => field.current?.focus())}/>
        <button aria-label="提问" disabled={busy || !question.trim()}><ArrowUp size={16}/></button>
      </form>}
      {!operating && !vision && view.canPlan && <label><input type="checkbox" disabled={busy} checked={view.useModel}
        onChange={e => void send({ type: "model", enabled: e.target.checked })}/>本窗口匹配失败时，将问题和控件名称发给工作区模型</label>}
      <div className="guide-row">
        {auto && <small style={{flex:1}}>最多连续 5 分钟 · 说「结束对话」</small>}
        {!auto && view.voiceEnabled && <button className="guide-talk" disabled={busy && !active} aria-pressed={active}
          onPointerDown={event => {
            if (event.button !== 0 || busy) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            void send({ type: "down" });
          }} onPointerUp={() => void send({ type: "up" })} onPointerCancel={() => void send({ type: "stop" })}
          onKeyDown={e => { if (e.key === " " && !e.repeat) void send({ type: "down" }); }}
          onKeyUp={e => { if (e.key === " ") void send({ type: "up" }); }}>
          <Mic size={14}/>{active ? "松开结束" : "按住说话"}{view.hotkey && "　⌃⌥J"}</button>}
        <button aria-label="停止指引" onClick={() => void send({ type: "stop" })}><Square size={11}/>停止</button>
      </div>
      {!view.demo && view.ax === false && <small>请在“隐私与安全”开启“设备控制和数据访问”（辅助功能）。</small>}
      {operating && !busy && <small>目标需在前台。按 Esc 或点停止可中断。</small>}
    </> : <>
      {view.canVision && <button className="guide-try" disabled={busy} onClick={() => void send({ type: "visionDemo" })}>
        <ScanSearch size={16}/> 试试实时视觉 · 无需录屏授权
      </button>}
      <small>{view.automaticCalculator ? "选择计算器 → 操作 → 连续对话，即可免确认计算。" : view.dialogue ? "选择窗口并开启实时视觉，可连续提问。切换窗口会清除记忆。" : view.canVision ? "选择一个窗口，开启实时视觉。画面仅在本机分析。" : view.engine ? "选择计算器 → 操作 → 按住说话。首次授权后点右上角刷新。" : "只操作选中的窗口，不截屏。"}</small>
      <div className="guide-list">{view.windows.map(w => <button key={w.id} disabled={busy}
        onClick={() => void send({ type: "select", id: w.id })}><strong>{w.name}</strong><small>#{w.number} · {w.width} × {w.height}</small></button>)}
      </div>
      {!view.windows.length && <div role="status" aria-live="polite">{view.message || (busy ? "正在读取窗口…" : "未找到可用窗口，请打开应用并刷新。")}</div>}
    </>}
  </section>;
}
