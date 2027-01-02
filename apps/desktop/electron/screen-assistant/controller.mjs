import { canInspect, decideNext, interruptPhrase } from "./adaptive-task.mjs";
import { taskPlan } from "./task-planner.mjs";
import { modelPlan, recoveryPlan } from "./model-planner.mjs";
import { locateControl, locateAccessible, visualGoal } from "./task-vision.mjs";
import { createMemory } from "./dialogue.mjs";
import { setTimeout as wait } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { parseOperation, spokenCalculation, calculationPlan } from "./operations.mjs";
import { stopPhrase } from "./mandarin.mjs";
import { appPlan, appCommand, appNames, appHints } from "./app-commands.mjs";
import { controlHint, performControl } from "./generic-controls.mjs";
import { applicationDirectory } from "./app-directory.mjs";
import { launchProbe } from "./probe.mjs";

const clean = (value) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s。，、？！,.?!]/gu, "");
const numbers = "零一二三四五六七八九";
const digit = (value) => (value.length === 1 && numbers.includes(value) ? String(numbers.indexOf(value)) : value);
const idle = { open: false, phase: "idle", mode: "guide", useModel: false, windows: [] };
const focusHints = new Map([
  ["focus", "请让目标窗口在前台完整可见。"],
  ["background", "请切回目标应用。"],
  ["window_focus", "请点一下所选窗口的标题栏。"],
  ["sheet", "请先处理窗口中的弹窗。"],
  ["obscured", "请移开遮挡目标窗口的其他窗口。"],
]);

function windowStep(text, target) {
  const q = clean(text);
  if (/^(这是什么(应用|窗口)|当前(应用|窗口)|whatapp)$/.test(q))
    return { kind: "answer", text: "当前绑定的是「" + target.name + "」" };
  if (/^(1|一|one|定位窗口|标记窗口|窗口在哪[里儿]?|showwindow)$/.test(q)) return { kind: "point", ref: "window" };
}

export function localStep(text, target, scan) {
  const q = clean(text);
  const direct = windowStep(text, target);
  if (direct) return direct;
  if (/^(别|不|停|请勿|不要|取消|算了|no|don’t|dont)/.test(q) || /改成|说错|算了|不要|别点|取消/.test(q)) {
    return { kind: "ask", text: "已暂停，请重新说明要找的控件。" };
  }
  if (scan.ax !== "available" && !scan.revision)
    return {
      kind: "ask",
      text:
        scan.ax === "permission_denied"
          ? "定位控件需要 macOS「设备控制和数据访问」（辅助功能）授权。也可说“定位窗口”。"
          : "无法确认这个窗口的控件，请让窗口完整可见，或说“定位窗口”。",
    };
  if (/^(2|二|two|有哪些(按钮|控件)|列出控件|listcontrols)$/.test(q)) {
    return {
      kind: "answer",
      text:
        "可见控件包括 " +
        scan.elements
          .slice(0, 10)
          .map((e) => e.label)
          .join("、"),
    };
  }
  const label = digit(
    q
      .replace(/^(请)?(帮我)?(找到|查找|定位|标记|点击|按下|打开|点一下|点|找|whereis)/, "")
      .replace(/(在(哪[里儿]?|什么地方)|怎么找|的位置)$/, "")
      .replace(/(按钮|button)$/, ""),
  );
  const hits = scan.elements.filter((e) =>
    [e.label, e.visual].some((name) => name && digit(clean(name).replace(/(按钮|button)$/, "")) === label),
  );
  if (!label || hits.length > 1) return { kind: "ask", text: "无法唯一定位，请换一个更具体的名称。" };
  return hits.length ? { kind: "point", ref: hits[0].ref } : null;
}

export function checkedStep(value, elements) {
  if (!value || Object.keys(value).length !== 2) throw new Error("invalid_step");
  if (value.kind === "point" && elements.some((e) => e.ref === value.ref)) return value;
  if (
    ["answer", "ask"].includes(value.kind) &&
    typeof value.text === "string" &&
    value.text.trim() &&
    value.text.length <= 280
  )
    return value;
  throw new Error("invalid_step");
}

// Only the native probe holds AX references and immutable write tickets. Model output
// is confined to the read-only branch and cannot mint an operation or confirm one.
export function createScreenGuide({
  binary,
  publish,
  voice,
  plan = undefined,
  trial = undefined,
  vision = undefined,
  dialogue = false,
  automaticCalculator = false,
  crossApp = false,
  extended = false,
  discoverApps = false,
  genericControls = false,
  visualTasks = false,
  modelTasks = false,
  robustTasks = false,
  adaptiveTasks = false,
  meetingActive = () => false,
  launch = launchProbe,
}) {
  let config,
    probe,
    token,
    run,
    timer,
    abort,
    generation = 0,
    view;
  let pending,
    spoken = false;
  const memory = createMemory();
  let latest, autoTimer, limitTimer, noticeTimer;
  let reconnects = 0, silentUntil;
  let batch, previousResult, completedBatches = 0;
  let binding, switching, calculatorContext, fontEntry, lastApp;
  let available = ["calculator", "clock", "fonts"], allowed = available, verifyScreen = true;
  let directory = applicationDirectory();
  const appLabel = key => directory.names.get(key) ?? appNames[key];
  let genericEnabled = false, previousSearch;
  let drill = false, boundAt = 0, observing = false;
  let interruptRun;
  // A different capability from a normal turn. No speech collected while
  // executing can ever enter ask(), become a write or start a subsequent turn.
  function cancelInterrupt() {
    if (!interruptRun) return;
    const id=interruptRun;
    interruptRun=undefined;
    voice({id,kind:"cancel"});
    if (view?.interruptListening) update({interruptListening:false});
  }
  function monitorStop() {
    if (!adaptiveTasks || !taskMode || !view?.continuous || !view.crossActive || meetingActive()) return;
    interruptRun=randomUUID();
    voice({kind:"start",id:interruptRun,engine:"local",continuous:true,stableSpeech:true,interruptOnly:true});
  }
  function recentResult() {
    if (calculatorContext && performance.now()-calculatorContext.at < 120000) return calculatorContext.display;
  }
  let taskMode = false, taskTurn = 0, focusTimer;
  function resetBindings() {
    drill = observing = taskMode = false;
    boundAt = 0;
    clearTimeout(focusTimer);
    previousSearch = undefined;
    binding = switching = calculatorContext = fontEntry = lastApp = undefined;
  }
  function autoCalculatorMode() {
    return automaticCalculator && dialogue && view?.mode === "operate" && view.engine === "local" &&
      view.operationApp === "calculator" && view.operations;
  }
  function finishLoop() {
    previousResult = undefined;
    clearTimeout(autoTimer);
    clearTimeout(limitTimer);
    if (view?.continuous) update({ continuous: false });
  }
  function resume() {
    clearTimeout(autoTimer);
    if (!view?.continuous || view.phase !== "idle") return;
    const epoch = generation;
    autoTimer = setTimeout(() => {
      if (epoch === generation && view?.continuous && view.phase === "idle") void startTurn(false);
    }, view.crossActive || autoCalculatorMode() ? 80 : 220);
  }
  function calculatorLoop() {
    return dialogue && view?.continuous && view.mode === "operate" && view.operationApp === "calculator";
  }
  // No pending ticket or utterance survives refocusing. Only the explicit start
  // button may raise the bound window, never a timer, a model or a voice result.
  async function startTurn(raise, interrupted = false) {
    if (!calculatorLoop()) return listen(true);
    if (interrupted) previousResult = undefined;
    invalidate();
    const epoch = generation;
    const deadline = performance.now() + 20000;
    const waiting = () => generation === epoch && calculatorLoop() && view.phase === "focusing";
    const initial = raise;
    let retry = interrupted;
    let stable = 0;
    update({ phase: "focusing", heard: undefined, confirmation: undefined,
      ...(raise || retry ? { message: "正在核对计算器窗口…" } : {}) });
    while (waiting()) {
      if (meetingActive()) return close();
      if (performance.now() >= deadline) return stop("等待计算器超时，已关闭麦克风。请检查窗口后重新开始。");
      try {
        const state = await probe.calculatorFocus(token, raise);
        if (!waiting()) return;
        if (!state.focused) throw Error("focus");
        if (++stable >= (initial || retry ? 2 : 1)) {
          trial?.report({ focusStatus: "ready" });
          if (retry || initial) update({ message: retry ? "窗口已恢复，请重新说出指令。" : "计算器已就绪，请说出指令。" });
          return listen(true);
        }
      } catch (error) {
        if (!waiting()) return;
        const hint = focusHints.get(error.message);
        if (!hint) return fail(epoch, error);
        stable = 0;
        retry = true;
        const message = hint + "恢复后自动续听，20 秒内有效。";
        if (view.message !== message) {
          trial?.report({ focusStatus: error.message });
          update({ message });
        }
      }
      raise = false;
      await wait(220);
    }
  }
  function listen(auto) {
    if (meetingActive()) return close();
    if (!auto) stop("准备麦克风…");
    run = randomUUID();
    if (auto && !silentUntil) silentUntil = performance.now() + 60000;
    timer = setTimeout(() => stop("语音启动超时，请检查麦克风权限后重试。"), extended && !binding ? 45000 : 12000);
    update({ phase: "starting", heard: undefined });
    trial?.report({ started: true, recording: false, final: false, verifiedKeys: 0, passed: false });
    voice({
      id: run,
      kind: "start",
      ...(trial ? { engine: view.engine } : {}),
      ...(auto ? { continuous: true } : {}),
      ...(auto && taskMode ? { longTurn: true, ...(adaptiveTasks ? {fastSpeech:true} : {}), ...(robustTasks ? {stableSpeech:true} : {}) } : {}),
    });
  }
  function forget() {
    previousResult = undefined;
    memory.reset();
    latest = undefined;
    clearTimeout(noticeTimer);
    if (view) view = { ...view, turns: undefined, notice: undefined, latency: undefined };
  }
  function update(patch) {
    view = { ...view, ...patch };
    trial?.report({
      ...(dialogue ? { continuous: Boolean(view.continuous), turns: view.turns, latencyMs: view.latency } : {}),
      ...(vision
        ? {
            vision: Boolean(view.vision),
            revision: view.vision?.revision,
            controls: view.vision?.controls,
            texts: view.vision?.texts,
            matched: view.vision?.matched,
            screen: view.screenAllowed,
          }
        : {}),
      ...(crossApp ? { crossActive: Boolean(view.crossActive) } : {}),
      ...(adaptiveTasks ? {interruptListening:Boolean(view.interruptListening)} : {}),
      phase: view.phase,
      ax: view.ax,
      online: view.online,
      hotkey: view.hotkey,
      target: view.operationApp,
      mode: view.mode,
      engine: view.engine,
    });
    publish();
  }
  function invalidate() {
    cancelInterrupt();
    if (batch) {
      trial?.report({ batch: "cancelled" });
      batch = undefined;
    }
    generation++;
    pending = null;
    clearTimeout(timer);
    abort?.abort();
    abort = null;
    if (run) voice({ id: run, kind: "cancel" });
    run = null;
  }
  // Only counts leave main for the pet. Images remain inside the local helper/model path.
  let watching, refresh, lastAnswer;
  function endVision() {
    finishLoop();
    detachVision();
  }
  function detachVision(keepUnusedWorker = false) {
    clearTimeout(refresh);
    forget();
    if (!keepUnusedWorker) vision?.reset?.();
    lastAnswer = undefined;
    if (watching) void watching.probe.stopVision(watching.token).catch(() => {});
    watching = undefined;
    if (view?.vision) {
      view = { ...view, vision: undefined, ...(dialogue && !view.crossActive && view.mode === "operate" ? { mode: "guide" } : {}) };
      trial?.report({ vision: false });
    }
  }
  function observed(state) {
    if (!dialogue || !state.ready || state.revision === latest?.revision) return;
    latest = state;
    // Wait for the display to settle before announcing an update.
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      if (latest !== state || !watching || batch) return;
      const notice = memory.observe(state);
      if (notice) {
        update({ notice });
        trial?.report({ changeRevision: state.revision });
      }
    }, 360);
  }
  async function monitor(owner) {
    if (watching !== owner) return;
    try {
      if (meetingActive()) return close("会议中已暂停屏幕指引。");
      const state = await owner.probe.visionStatus(owner.token);
      if (watching !== owner) return;
      if (state.ready && state.revision !== view.vision?.revision) {
        observed(state);
        const { revision, texts, controls, matched } = state;
        const stale =
          lastAnswer &&
          lastAnswer !== revision &&
          (view.phase === "idle" || (view.continuous && view.phase === "listening"));
        const first = !view.vision?.revision && view.phase === "idle";
        update({
          vision: { revision, texts, controls, matched },
          ...(stale
            ? { message: "画面已更新，请重新提问。", heard: undefined }
            : first
              ? { message: view.demo ? "试问“橙色卡片上写的是什么？”" : "可问画面内容，或说出要找的控件。" }
              : {}),
        });
        if (stale) lastAnswer = undefined;
      }
      refresh = setTimeout(() => void monitor(owner), dialogue ? 180 : 550);
    } catch (error) {
      if (watching !== owner) return;
      endVision();
      fail(generation, error);
    }
  }
  async function beginVision() {
    const epoch = generation;
    const owner = (watching = { probe, token });
    update({ vision: {}, useModel: false, message: "正在读取所选窗口…" });
    try {
      await probe.startVision(token);
      if (watching === owner) {
        if (dialogue && !view.crossActive) vision?.warm?.();
        await monitor(owner);
      }
    } catch (error) {
      if (watching !== owner) return;
      endVision();
      fail(epoch, error);
    }
  }
  function close(message) {
    endVision();
    invalidate();
    resetBindings();
    probe?.close();
    probe = token = null;
    view = config ? { ...idle, open: Boolean(message), message } : undefined;
    publish();
  }
  function stop(message = "已停止") {
    finishLoop();
    lastAnswer = undefined;
    invalidate();
    if (view?.crossActive) {
      detachVision();
      resetBindings();
      token = null;
      const epoch = generation;
      void probe.cancelSwitch().catch(() => {});
      // The old catalogue was invalidated when opening a new application.
      void probe.windows().then(({ windows }) => {
        if (epoch === generation && !view.crossActive && !token) update({ windows });
      }).catch(() => {});
      trial?.report({ binding: "released", boundWindow: 0 });
      return update({ crossActive: false, taskMode:false, drill:false, phase: "idle", windows: [], target: undefined, operationApp: "",
        mode: "guide", heard: undefined, confirmation: undefined, message, crossHint: undefined, sequence: undefined });
    }
    if (token) void probe.clear(token).catch(() => {});
    update({ phase: "idle", message, heard: undefined, confirmation: undefined, summary: undefined });
  }
  // Cancel the utterance immediately. Coalesce pointer/scroll bursts and
  // retain the binding only after two checks of the original focused window.
  function recoverFocus(source) {
    const first = view.phase !== "focusing";
    invalidate();
    clearTimeout(focusTimer);
    const epoch = generation;
    if (first) {
      trial?.report({interruptSource:source,focusStatus:"checking"});
      update({phase:"focusing", heard:undefined, sequence:undefined, message:"已暂停收音，正在核对原窗口…"});
    }
    focusTimer = setTimeout(async () => {
      if (epoch !== generation) return;
      let ok = false;
      for (let i=0; token && i<4; i++) {
        const state = await probe.boundFocus(token).catch(()=>null);
        if (epoch !== generation) return;
        if (ok && state?.focused) {
          trial?.report({focusStatus:"restored"});
          update({phase:"idle",message:"原窗口已恢复，请重说指令。"});
          return resume();
        }
        ok = Boolean(state?.focused);
        await wait(140);
        if (epoch !== generation) return;
      }
      detachVision();
      if (token) void probe.release(token).catch(()=>{});
      token = binding = lastApp = previousSearch = undefined;
      trial?.report({focusStatus:"released",binding:"waiting",boundWindow:0});
      update({phase:"idle",target:undefined,operationApp:"",crossHint:undefined,message:"请重新说应用名和操作。"});
      resume();
    },300);
  }
  function canObserve(state) {
    if (state.focused) return true;
    const reason = ["obscured","background","sheet","changed","window_focus","permission"].includes(state.reason) ? state.reason : "unknown";
    const readOnly = robustTasks && taskMode && observing && state.observing === true && reason === "obscured";
    if (robustTasks && taskMode) trial?.report({diagnosis:readOnly?"captureOverlap":reason});
    return readOnly;
  }
  async function stableBinding(epoch, consecutive=2) {
    const owner=token;
    let stable=0;
    for (let i=0;i<consecutive+3;i++) {
      if (epoch!==generation || !owner || token!==owner || !view.crossActive) return false;
      const state=await probe.boundFocus(owner);
      if (epoch!==generation || token!==owner) return false;
      if (meetingActive()) {close();return false;}
      if (canObserve(state)) {
        if (++stable===consecutive) {
          trial?.report({focusCheck:i>=consecutive?"settled":"confirmed"});
          return true;
        }
      } else stable=0;
      await wait(95);
    }
    trial?.report({focusCheck:"lost"});
    throw Error("window_focus");
  }
  async function open() {
    close();
    const epoch = generation;
    update({
      open: true,
      dialogue,
      automaticCalculator, crossApp, extended,
      phase: "loading",
      canPlan: Boolean(config.model && plan),
      voiceEnabled: config.voiceEnabled,
    });
    probe = launch(
      binary(),
      (key, app, reason = undefined) => {
        if (key === "interrupt" || key === "activation") {
          if (view?.crossActive) {
            // LaunchServices activation is expected only for the requested app.
            // Never ignore Esc, an unrelated foreground app or a manual takeover.
            if (key === "activation" && app && (app === switching ||
                (view.phase === "switching" && binding?.operationApp === app))) return;
            // macOS may deliver a second activation for the app that just
            // launched. Defer only during a read. A fresh identity/focus
            // check is mandatory after observation and before prepare.
            if (robustTasks && taskMode && key==="activation" && app && app===binding?.operationApp &&
                (observing || adaptiveTasks) && view.phase==="thinking" && performance.now()-boundAt<2200) {
              trial?.report({focusCheck:"lateActivation"});
              return;
            }
            if (!switching && ["idle", "focusing", "starting", "listening", "decoding"].includes(view.phase)) {
              // Revoke every pending utterance. Only a completed calculator
              // result may survive until an explicit, identity-checked return.
              if (!binding && view.phase === "starting") return;
              if (visualTasks && (key === "activation" || ["scroll","pointer","key"].includes(reason)))
                return recoverFocus(key === "activation" ? "activation" : reason);
              if (extended) trial?.report({ interruptSource: key === "activation" ? "activation" :
                ["scroll","key","pointer"].includes(reason) ? reason : "manual" });
              invalidate();
              detachVision();
              if (token) void probe.release(token).catch(() => {});
              previousSearch = undefined;
              token = binding = lastApp = undefined;
              if (!extended) calculatorContext = undefined;
              trial?.report({ binding: "waiting", boundWindow: 0, outcome: "interrupted" });
              update({ phase: "idle", heard: undefined, target: undefined, operationApp: "",
                crossHint: undefined, sequence: undefined, message: "已解除绑定，请重新说应用名和操作。" });
              return resume();
            }
            if (modelTasks) trial?.report({taskStage:"interrupted",interruptSource:key==="activation"?"activation":
              ["key","scroll","pointer"].includes(reason)?reason:"manual",sequenceState:"blocked"});
            return stop("检测到手动接管或窗口切换，已结束跨应用语音。");
          }
          if (calculatorLoop() && view.phase === "focusing") return;
          if (calculatorLoop() && ["starting", "listening", "decoding"].includes(view.phase)) {
            void startTurn(false, true);
            return;
          }
          if (view?.mode === "operate" && view.phase !== "idle") stop("检测到手动操作，已停止。请核对窗口。");
          return;
        }
        void command({ type: key === "escape" ? "stop" : key });
      },
      () => close("窗口服务已断开，请刷新重试。"),
      config.voiceEnabled,
      config.operations === true,
      dialogue, crossApp, discoverApps, genericControls,
    );
    const info = await probe.ready;
    if (epoch !== generation) return;
    if (info.version !== 2) throw new Error("helper_version");
    const { windows } = await probe.windows();
    if (epoch !== generation) return;
    if (extended && crossApp && info.operations) {
      const catalog = await probe.catalog();
      if (epoch !== generation) return;
      available = Object.keys(appNames).filter(name => catalog.installed.includes(name));
      directory = applicationDirectory(discoverApps ? catalog.additional : []);
      available.push(...directory.names.keys());
      update({ installed: available.map(appLabel), discoverApps, genericControls, visualTasks, modelTasks, robustTasks, adaptiveTasks });
    }
    if (trial) {
      const online = await trial.configured().catch(() => false);
      if (epoch !== generation) return;
      update({ engine: "local", online });
    }
    if (epoch === generation)
      update({
        phase: "idle",
        windows,
        canVision: Boolean(vision),
        screenAllowed: info.permissions.screenRecording,
        operations: config.operations === true && info.operations === true,
        hotkey: info.hotkey === 0,
        ax: info.permissions.accessibility,
      });
  }
  // The batch is owned by this generation only. Never publish an automatic
  // ticket or dispatch a synthetic UI confirmation. A write is never retried.
  async function calculate(intent, epoch, started) {
    let initial;
    try {
      const { display, result } = await probe.calculatorReading(token);
      initial = { display, result };
    } catch (error) {
      if (epoch !== generation) return;
      if (calculatorLoop() && focusHints.has(error.message)) {
        trial?.report({ focusStatus: error.message });
        return startTurn(false, true);
      }
      throw error;
    }
    if (epoch !== generation) return;
    const operation = calculationPlan(intent, initial, previousResult);
    if (!operation) {
      previousResult = calculatorContext = undefined;
      return update({ phase: "idle", message: "上次结果无法核对，请说完整算式。" });
    }
    previousResult = calculatorContext = undefined;
    memory.observe(initial);
    clearTimeout(noticeTimer);
    lastAnswer = undefined;
    batch = { initial, started, epoch };
    trial?.report({ batch: "running", batchSize: operation.steps.length });
    update({ notice: undefined, latency: undefined });
    return prepare(operation, 0);
  }
  async function prepare(operation, index, receipt, display) {
    const epoch = generation;
    const { kind, steps, title } = operation;
    const argument = steps[index];
    if (batch && meetingActive()) return close();
    const progress = steps.length > 1 ? " · 第 " + (index + 1) + "/" + steps.length + " 步" : "";
    update({ phase: "preparing", message: batch ? title + progress : "正在核对目标…", confirmation: undefined });
    const before = dialogue && watching ? await probe.visionStatus(token) : null;
    if (epoch !== generation) return;
    if (
      before &&
      (!before.ready || !before.revision || (kind === "swap" ? !before.card : !before.strip || !before.display))
    )
      throw Error("stale_snapshot");
    if (before && !batch) {
      const notice = memory.observe(before);
      if (notice) update({ notice });
    }
    let ticket;
    try {
      ticket = kind === "swap" ? randomUUID() :
        (await probe.prepare(token, kind, argument, receipt, before?.revision, index === 0 ? batch?.initial : undefined)).ticket;
    } catch (error) {
      if (epoch !== generation) return;
      if (index === 0 && calculatorLoop() && focusHints.has(error.message)) {
        trial?.report({ focusStatus: error.message });
        return startTurn(false, true);
      }
      throw error;
    }
    if (epoch !== generation) return;
    if (!ticket) throw new Error("unsupported");
    if (batch) {
      if (batch.epoch !== epoch || meetingActive() || !autoCalculatorMode()) return close();
      if (performance.now() - batch.started >= 15000) throw Error("expired");
      return execute({ operation, index, ticket, before }, title + progress);
    }
    const id = randomUUID();
    pending = { operation, index, ticket, before, id, expires: performance.now() + 15000 };
    timer = setTimeout(() => stop("确认已过期，请重新说出指令。"), 15000);
    const label =
      kind === "swap"
        ? "交换项目"
        : kind === "press"
          ? "点击 " + argument.replace("*", "×").replace("/", "÷")
          : kind === "fill"
            ? "填写「" + argument + "」"
            : title;
    update({
      phase: "confirming",
      message: (display ? "当前显示 " + display + " · " : "") + title + progress,
      confirmation: { id, label },
    });
  }
  async function checkChange(epoch, before, expected, swap, transition = false) {
    const until = performance.now() + 4500;
    let candidate;
    while (performance.now() < until) {
      await wait(batch ? (extended ? 55 : 75) : 115);
      if (epoch !== generation) return;
      const next = await probe.visionStatus(token);
      if (epoch !== generation) return;
      if (!next.ready || next.revision <= before.revision) continue;
      const expressionChanged = extended && transition && before.display === expected &&
        before.expressionStrip && next.expressionStrip && next.expressionStrip !== before.expressionStrip;
      const matches = swap
        ? next.card && next.card !== before.card
        : next.strip && (next.strip !== before.strip || expressionChanged) && next.display === expected;
      if (!matches) {
        candidate = undefined;
        continue;
      }
      if (candidate === next.revision) {
        observed(next);
        trial?.report({
          visualCheck: swap ? "cards" : expressionChanged ? "expression+ax" : next.corroborated ? "ocr" : "pixels+ax",
          verifiedFrame: next.revision,
          result: "operation",
        });
        return next;
      }
      candidate = next.revision;
    }
    throw Error("visual_mismatch");
  }
  async function confirm(id) {
    if (view.mode !== "operate" || !pending || pending.id !== id || view.phase !== "confirming") return;
    const action = pending;
    pending = null;
    clearTimeout(timer);
    if (performance.now() >= action.expires) return stop("确认已过期，请重试。");
    return execute(action, "正在读取操作结果…");
  }
  async function execute({ operation, index, ticket, before }, messageText) {
    const epoch = generation;
    update({ phase: "executing", message: messageText, confirmation: undefined });
    if (operation.kind === "swap") {
      const result = await probe.swap(token, before.revision);
      if (epoch !== generation) return;
      if (!result.clicked) throw Error("visual_mismatch");
      const current = await checkChange(epoch, before, null, true);
      if (!current || epoch !== generation) return;
      const message = "已核对画面 · 橙色卡片从" + before.card + "变成了" + current.card;
      update({ phase: "idle", message, latency: undefined, turns: memory.remember("交换项目", message) });
      return resume();
    }
    const result = await probe.commit(token, ticket, before?.revision);
    if (epoch !== generation) return;
    if (result.verified !== true || !result.receipt) throw new Error("unknown");
    const proof = before ? await checkChange(epoch, before, String(result.display), false, result.previousResult === true && result.result === false) : null;
    if (epoch !== generation) return;
    if (proof) trial?.report({ visualKeys: index + 1 });
    if (spoken && operation.kind === "press")
      trial?.report({
        verifiedKeys: index + 1,
        passed: operation.steps.join("") === "7+8=" && index === 3 && String(result.display) === "15",
      });
    if (index + 1 < operation.steps.length) {
      await prepare(operation, index + 1, result.receipt, result.display);
      return;
    }
    if (batch) {
      const duration = Math.round(performance.now() - batch.started);
      batch = undefined;
      previousResult = result.display;
      if (view.crossActive) calculatorContext = { identity: binding.identity, display: result.display, at: performance.now() };
      const notice = memory.observe({ display: result.display });
      const reply = operation.title + " " + result.display;
      trial?.report({ batch: "completed", completedBatches: ++completedBatches, batchMs: duration });
      update({
        phase: "idle", notice, message: reply + (proof ? " · 已核对画面和控件" : " · 已核对控件"),
        latency: duration, turns: memory.remember(view.heard, reply),
      });
      return;
    }
    const message =
      operation.kind === "press"
        ? "计算器显示 " + result.display
        : operation.kind === "fill"
          ? "已核对搜索框内容，未按回车。"
          : "已核对滚动位置。";
    const summary = config.handoff && operation.kind === "press" ? operation.title + "，" + message : undefined;
    const reply = proof
      ? message + (proof.corroborated ? " · 画面文字与控件一致" : " · 显示区已变化，已回读控件")
      : message;
    update({
      phase: "idle",
      message: reply,
      latency: undefined,
      summary,
      ...(proof ? { turns: memory.remember(operation.title, reply) } : {}),
    });
    resume();
  }
  async function switchApp(app, epoch) {
    const started = performance.now();
    previousSearch = undefined;
    switching = app;
    if (binding && binding.operationApp !== app) lastApp = binding.operationApp;
    // A text-only plan may share warm weights with its first window only.
    detachVision(modelTasks && taskMode && (adaptiveTasks || (!binding && !watching)));
    token = binding = undefined;
    update({ phase: "switching", operationApp: "", target: undefined, crossHint: undefined,
      message: "正在打开" + appLabel(app) + "并核对前台窗口…" });
    trial?.report({ binding: "switching", boundWindow: 0 });
    const bound = await probe.activateApp(app);
    if (epoch !== generation) return;
    if (!bound.token || !bound.identity || bound.operationApp !== app || !Number.isSafeInteger(bound.number) ||
        bound.number <= 0 || meetingActive()) throw Error("unbound");
    binding = bound;
    if (modelTasks && typeof bound.cold === "boolean") trial?.report({cold:bound.cold});
    switching = undefined;
    token = bound.token;
    boundAt=performance.now();
    if (robustTasks && taskMode && !await stableBinding(epoch)) return;
    const target = { id: app, name: appLabel(app), number: bound.number };
    update({ target, operationApp: app, crossHint: genericEnabled && !["calculator","clock","fonts"].includes(app) ? controlHint() : appHints[app] ?? "仅切换 · 可说「切回上一个应用」" });
    if (app === "calculator") {
      if (calculatorContext?.identity === bound.identity &&
          (!extended || performance.now() - calculatorContext.at < 120000)) {
        const saved = calculatorContext;
        const reading = extended ? await probe.calculatorReading(token) : null;
        if (epoch !== generation) return;
        if (!extended || (reading?.result && reading.display === saved.display)) {
          previousResult = saved.display;
          if (extended) trial?.report({ outcome:"contextVerified" });
        } else calculatorContext = undefined;
      } else calculatorContext = undefined;
      if (view.screenAllowed && view.canVision && verifyScreen) {
        await beginVision();
        const deadline = performance.now() + 4000;
        while (epoch === generation && !view.vision?.revision && performance.now() < deadline) await wait(65);
        if (epoch !== generation) return;
        if (!view.vision?.revision) throw Error("stale_snapshot");
      }
    }
    if (generation !== epoch || !view.crossActive) return;
    trial?.report({ binding: "ready", boundWindow: bound.number, switchMs: Math.round(performance.now() - started) });
  }

  async function appOperation(intent, epoch, started, selection = undefined) {
    const { app, action, reply } = intent;
    if (meetingActive()) return close();
    const allowed = app === "clock" ? action === "tab" :
      (app === "fonts" && ["fill", "clearSearch", "scroll"].includes(action)) || (extended && app === "editor" && action === "scroll");
    if (!allowed || watching || !view.crossActive || !token) throw Error("unsupported");
    let argument = intent.argument;
    if (action === "clearSearch") {
      if (fontEntry?.identity !== binding.identity)
        return update({ phase: "idle", message: "没有本轮填写的搜索内容，未清空。" });
      argument = fontEntry.value;
    }
    update({ phase: "preparing", message: "正在核对" + appLabel(app) + "控件…" });
    trial?.report({ appAction: action, outcome: "preparing" });
    let pendingAction;
    try {
      pendingAction = await probe.prepare(token, action === "fill" ? "searchFonts" : action, argument,
        ...(selection ? [undefined,undefined,undefined,selection] : []));
    } catch (error) {
      if (epoch !== generation) return;
      if (error.message !== "initial" || app !== "fonts") throw error;
      trial?.report({ outcome: "unchanged" });
      return update({ phase: "idle", message: action === "scroll" ? "已到滚动边界。" :
        action === "fill" ? "搜索框已有内容，未覆盖。可说「清空搜索」清除本轮输入。" : "搜索内容已变化，未清空。" });
    }
    if (epoch !== generation) return;
    if (!pendingAction.ticket || !view.crossActive || meetingActive()) throw Error("interrupted");
    update({ phase: "executing", message: "正在执行并核对结果…" });
    const result = await probe.commit(token, pendingAction.ticket);
    if (epoch !== generation) return;
    if (!result.verified || !result.receipt) throw Error("unknown");
    if (action === "fill") fontEntry = { identity: binding.identity, value: argument };
    if (action === "clearSearch") fontEntry = undefined;
    const latency = Math.round(performance.now() - started);
    trial?.report({ outcome: "verified", appMs: latency });
    update({ phase: "idle", message: reply + " · 已核对控件", latency });
    return true;
  }

  async function question(text) {
    try {
      return await ask(text);
    } catch (error) {
      // Only retry the read side once. Never replay a confirmation or a write.
      if (
        error.message !== "stale_snapshot" ||
        !dialogue ||
        !watching ||
        view.phase !== "thinking" ||
        view.mode !== "guide"
      )
        throw error;
      const epoch = generation;
      update({ message: "画面刚刚变化，正在重新读取…" });
      await wait(420);
      if (epoch === generation && watching) return ask(text, true);
    }
  }
  async function ask(text, retry = false) {
    if (typeof text !== "string" || !text.trim() || text.length > 300) return stop("请输入 1 至 300 个字。");
    const started = performance.now();
    if ((adaptiveTasks && taskMode && interruptPhrase(text)) || (extended && view.crossActive && stopPhrase(text)) || /^(停|停止|取消|算了|结束对话|停止对话|别听了|停止聆听|stop|cancel)$/.test(clean(text)) ||
        (automaticCalculator && /^(?:请)?(?:结束|停止|关闭|退出)(?:连续)?(?:对话|会话|监听|收音|录音|聆听)?(?:吧|了)?$/.test(clean(text)))) {
      if (dialogue && view.continuous && spoken) trial?.report({ voiceStop: true });
      endVision();
      return stop();
    }
    if (!retry) invalidate();
    const epoch = generation;
    update({ phase: "thinking", heard: text, message: "正在定位…", summary: undefined });
    if (view.crossActive) {
      if (!spoken || !view.continuous || view.engine !== "local" || !view.operations) return stop();
      if (extended) {
        let parsed;
        if (taskMode && modelTasks) {
          if (adaptiveTasks && /^(?:刚才|上次|上一步|前面)(?:的)?(?:计算|算的)?(?:结果|答案|算出来的)(?:是|为)?(?:多少|几)(?:呢|啊)?$/.test(clean(text))) {
            const value=recentResult();
            silentUntil=undefined;
            trial?.report({contextAnswer:value===undefined?"missing":"verified"});
            return update({phase:"idle",sequence:undefined,message:value===undefined?"近两分钟没有已核对的计算结果。":"上次计算结果是 "+value+"。"});
          }
          monitorStop();
          abort=new AbortController();
          const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(20000)]);
          trial?.report({taskStage:"planning",unboundStart:!binding});
          update({phase:"thinking",sequence:undefined,message:"本机大模型正在规划任务…"});
          try {
            parsed=await modelPlan({text,current:binding?.operationApp,last:lastApp,installed:allowed,
              directory,generate:vision.structured,signal,robust:robustTasks,adaptive:adaptiveTasks,hasResult:recentResult()!==undefined});
          } catch {
            if (epoch!==generation) return;
            trial?.report({taskStage:"rejected",planner:"error",outcome:"plan_failed"});
            return update({phase:"idle",message:"本机规划未成功，未执行操作。请重说。"});
          }
          if (epoch!==generation) return;
          if (meetingActive()) return close();
          if (robustTasks && parsed?.corrected) trial?.report({diagnosis:"planCorrected"});
          trial?.report({planner:parsed?.planner??"rejected",planMs:Math.round(performance.now()-started)});
        } else parsed = taskMode ? taskPlan(text, binding?.operationApp, lastApp, allowed, directory) :
          appPlan(text, binding?.operationApp, lastApp, allowed, directory, genericEnabled);
        if (taskMode) trial?.report({taskTurn:++taskTurn,taskStage:parsed?"planned":"rejected",intentCount:parsed?.steps.length ?? 0});
        if (!parsed) {
          trial?.report({ outcome: "unmatched", recognition:"rejected" });
          if (robustTasks && taskMode) {
            const unsafe=/不要|别|不对|取消|撤销|删除|提交|发送|支付|密码|授权|关闭|退出/.test(text);
            const incomplete=/(?:再|打开|顺便|最后|然后|加|减|乘以|除以)[,。！？]*$/.test(text);
            trial?.report({diagnosis:unsafe?"veto":incomplete?"incomplete":"unsupported"});
            return update({phase:"idle",sequence:undefined,message:unsafe?"这句话含取消或受限操作，未执行。":
              incomplete?"指令不完整，请重说整句。":"未匹配，未执行。可说「看内存，打开秒表，再算七加八」。"});
          }
          return update({ phase: "idle", sequence:undefined, message: taskMode ? "整句未匹配，未执行。试说「打开秒表，再算七加八」。" : genericEnabled ?
            "未执行。请说「打开词典」或「有哪些控件」。" : "未执行。请重说，例如「打开时钟，切到秒表」。" });
        }
        if (robustTasks && taskMode) silentUntil=undefined;
        const count = parsed.steps.length;
        const recovery = modelTasks && taskMode ? {used:false,omitted:false,remaining:[]} : undefined;
        trial?.report({ recognition:parsed.normalized ? "normalized" : "exact", sequenceLength:count, sequenceState:"running" });
        for (const [i,intent] of parsed.steps.entries()) {
          if (epoch !== generation || meetingActive() || !view.crossActive) return;
          trial?.report({ sequenceStep:i+1 });
          update({ phase:"thinking", sequence:count > 1 ? "第 " + (i+1) + " / " + count + " 步" + (adaptiveTasks && intent.app ? " · "+appLabel(intent.app) : "") : undefined });
          if (recovery) recovery.remaining=parsed.steps.slice(i+1).map(step=>step.action);
          const done = await runStep(intent,epoch,recovery);
          if (epoch !== generation) return;
          if (!done) {
            trial?.report({ sequenceState:"blocked", ...(taskMode ? {taskStage:"blocked"} : {}) });
            if (count > 1) update({sequence:"已暂停 · 后续步骤未执行"});
            return;
          }
        }
        trial?.report({sequenceState:"completed", ...(taskMode ? {taskStage:"completed"} : {})});
        if (adaptiveTasks && recovery?.omitted)
          return update({sequence:"文稿已有内容，已按要求跳过写入 · 其余步骤已完成"});
        return update({sequence:count > 1 ? "已完成 " + count + " 步" : undefined});
      }
      const intent = appCommand(text, binding?.operationApp, lastApp);
      if (!intent) {
        trial?.report({ outcome: "unmatched" });
        return update({ phase: "idle", message: "没有执行，请说应用名和具体操作。" });
      }
      if (intent.action === "where") return update({ phase: "idle",
        message: binding ? "当前是" + appLabel(binding.operationApp) : "尚未绑定应用，请说「打开计算器」。" });
      if (intent.activate && (!binding || binding.operationApp !== intent.app || intent.action === "open")) {
        await switchApp(intent.app, epoch);
        if (epoch !== generation) return;
      }
      if (!binding || binding.operationApp !== intent.app || token !== binding.token) throw Error("unbound");
      if (intent.action === "open")
        return update({ phase: "idle", message: "已绑定" + appLabel(intent.app) + "，请继续说。" });
      if (intent.app !== "calculator") return appOperation(intent, epoch, started);
      if (!("text" in intent)) return stop();
      text = intent.text;
    }
    if (spoken && autoCalculatorMode()) return calculatorTurn(text, epoch, started);
    return regularTurn(text, epoch, started);
  }
  async function runStep(intent, epoch, recovery = undefined) {
    const started = performance.now();
    if (intent.action === "where") {
      update({phase:"idle", message:binding ? "当前是"+appLabel(binding.operationApp) : "尚未绑定应用，请说应用名称。"});
      return true;
    }
    if (intent.activate && (!binding || binding.operationApp !== intent.app || intent.action === "open")) {
      await switchApp(intent.app, epoch);
      if (epoch !== generation) return false;
    }
    if (!binding || binding.operationApp !== intent.app || token !== binding.token || meetingActive()) throw Error("unbound");
    if (intent.action === "open") {
      update({phase:"idle",message:"已绑定"+appLabel(intent.app)+"，请继续说。"});
      return true;
    }
    let goal = taskMode && visualGoal(intent);
    if (adaptiveTasks && taskMode && canInspect.has(intent.action) && !(drill && goal)) {
      const owner=token;
      const active=()=>generation===epoch && token===owner && view.crossActive && !meetingActive();
      if (!await stableBinding(epoch,1) || !active()) return false;
      if (intent.action==="axDraft") {
        const value=recentResult();
        if (value===undefined) {
          update({phase:"idle",message:"没有可用的近期计算结果，未写入。"});
          return false;
        }
        intent={...intent,argument:value};
      }
      const inspect=()=>probe.inspect(owner,intent.action,intent.argument);
      let state;
      try { ({state}=await inspect()); }
      catch (error) {
        if (!active()) return false;
        if (!["ambiguous","unsupported"].includes(error.message)) throw error;
        update({phase:"idle",message:intent.action==="axDraft"?"请先准备一个未命名的空白文本编辑文稿。":"未找到唯一可操作的控件，已暂停。"});
        trial?.report({decision:"unavailable"});
        return false;
      }
      if (!active()) return false;
      const optional=state==="occupied" && intent.action==="axDraft" && intent.skipOccupied===true;
      if (state==="occupied" && !optional) {
        trial?.report({decision:"occupied"});
        update({phase:"idle",message:"已有内容，未覆盖。请换一个空白目标。"});
        return false;
      }
      abort=new AbortController();
      const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(8000)]);
      const began=performance.now();
      update({phase:"thinking",message:"正在核对当前状态并选择下一步…"});
      let method;
      try {
        method=await decideNext({state:optional?"optionalOccupied":state,action:intent.action,visual:Boolean(goal),
          remaining:recovery?.remaining??[],generate:vision.structured,signal});
      } catch { method="stop"; }
      if (!active()) return false;
      trial?.report({decision:method,decisionMs:Math.round(performance.now()-began)});
      if (method==="stop") {
        update({phase:"idle",message:"无法确认下一步，已暂停。"});
        return false;
      }
      if (method==="skip") {
        const fresh=await inspect();
        if (!active()) return false;
        if (fresh.state!==state) throw Error("changed");
        if (optional) {
          if (recovery) recovery.omitted=true;
          trial?.report({appAction:intent.action,outcome:"skippedOccupied"});
          update({phase:"idle",message:"文稿已有内容，按要求跳过写入。"});
          return true;
        }
        trial?.report({appAction:intent.action,outcome:"satisfied"});
        update({phase:"idle",message:"已核对目标状态，无需重复操作。"});
        return true;
      }
      if (method==="native") goal=undefined;
    }
    if (!goal) {
      if (robustTasks && taskMode && !await stableBinding(epoch,1)) return false;
      return executeBound(intent,epoch,started);
    }
    const owner = token, session = probe;
    const active = () => epoch === generation && token === owner && view.crossActive && !meetingActive();
    const ownFeed = !watching;
    abort = new AbortController();
    const signal = AbortSignal.any([abort.signal,AbortSignal.timeout(30000)]);
    trial?.report({taskStage:"locating",appAction:intent.action});
    update({phase:"thinking",message:"本机视觉模型正在查找「"+goal.labels[0]+"」…"});
    try {
      observing=true;
      if (ownFeed) await session.startVision(owner);
      if (!active()) return false;
      const context={probe:session,token:owner,vision,goal,signal};
      let selection;
      // Only a read failure before prepare is eligible. The catch must never
      // surround prepare/commit, a calculator batch or a completed step.
      try {
        selection=await locateControl(context);
        if (!active()) return false;
        // Explicit, single-use acceptance exercise. Revoke the real native
        // snapshot before a ticket exists. The helper must reject the old
        // reference; normal recovery has to obtain a new observation.
        if (drill && !goal.read && recovery && !recovery.used) {
          drill=false;
          update({drill:false,message:"验收中 · 正在撤销首次定位快照…"});
          await session.clear(owner);
          if (!active()) return false;
          trial?.report({drill:"revoked"});
          await session.checkVision(owner,selection.snapshot);
          throw Error("invalidation_failed");
        }
      } catch (error) {
        if (!active() || !recovery || recovery.used || goal.read ||
            !["no_match","vision_reply","stale_snapshot"].includes(error.message)) throw error;
        recovery.used=true;
        const began=performance.now();
        trial?.report({taskStage:"replanning",outcome:error.message});
        update({phase:"thinking",message:"定位未通过，正在重新规划当前步骤…"});
        const method=await recoveryPlan({failure:error.message,action:intent.action,remaining:recovery.remaining,
          generate:vision.structured,signal});
        if (!active()) return false;
        trial?.report({repair:method??"stop",repairMs:Math.round(performance.now()-began)});
        if (!method) throw error;
        const focus=await session.boundFocus(owner);
        if (!active() || !canObserve(focus)) throw Error("window_focus");
        signal.throwIfAborted();
        update({message:method==="observe"?"正在重新读取当前画面…":"正在核对系统控件树…"});
        selection=method==="observe"?await locateControl(context):await locateAccessible(context);
      }
      if (!active()) return false;
      signal.throwIfAborted();
      if (robustTasks && !await stableBinding(epoch,1)) return false;
      if (!active()) return false;
      observing=false;
      signal.throwIfAborted();
      trial?.report({taskStage:"matched",modelMs:Math.round(performance.now()-started)});
      if (goal.read) {
        const mark = await session.mark(owner,selection.snapshot,selection.ref);
        if (!active()) return false;
        if (!mark.shown) throw Error("no_match");
        update({phase:"thinking",message:"已标出模型找到的位置。"});
        if (ownFeed) await wait(1400,undefined,{signal});
        if (!active()) return false;
        update({phase:"idle"});
        return true;
      }
      return await executeBound(intent,epoch,started,selection);
    } finally {
      if (epoch === generation) {
        observing=false;
        if (ownFeed) await session.stopVision(owner).catch(()=>{});
      }
    }
  }
  async function executeBound(intent,epoch,started,selection = undefined) {
    if (genericEnabled && intent.action.startsWith("ax")) {
      const owner = token;
      const active = () => epoch === generation && token === owner && !!binding && view.crossActive && !meetingActive();
      const read = ["axPoint","axList"].includes(intent.action);
      update({phase:read?"thinking":"executing",message:read?"正在识别控件…":"正在核对目标并操作…"});
      trial?.report({appAction:intent.action,outcome:"preparing"});
      if (intent.action==="axDraft" && recentResult()!==intent.argument) {
        update({phase:"idle",message:"计算结果已过期，未写入。"});
        return false;
      }
      const result = await performControl({intent, token:owner, probe, active, previous:previousSearch, selection});
      if (!result || !active()) return false;
      if (intent.action==="axDraft") trial?.report({transfer:result.ok?"verified":"blocked"});
      if (result.ok && ["axSearch","axType"].includes(intent.action)) previousSearch = {token:owner,value:intent.argument};
      if (result.ok && ["axClear","axPlace"].includes(intent.action)) previousSearch = undefined;
      const latency=Math.round(performance.now()-started);
      trial?.report({appAction:intent.action,outcome:result.ok?"verified":"unchanged",appMs:latency});
      update({phase:"idle",message:result.message,latency});
      return result.ok;
    }
    if (directory.names.has(intent.app)) throw Error("unsupported");
    if (intent.action === "point" && "text" in intent) {
      await regularTurn(intent.text,epoch,started,true);
      return true;
    }
    if (intent.app !== "calculator") return appOperation(intent, epoch, started,selection);
    if (!autoCalculatorMode() || !("text" in intent)) throw Error("unsupported");
    const before = completedBatches;
    const answered = await calculatorTurn(intent.text, epoch, started);
    return intent.action === "calculate" ? completedBatches === before+1 : answered === true;
  }
  async function calculatorTurn(text, epoch, started) {
      const intent = spokenCalculation(text);
      if (intent) return calculate(intent, epoch, started);
      // Incomplete or ambiguous speech can only read, never enter the manual ticket path.
      const reading = watching ? await probe.visionStatus(token) : await probe.calculatorReading(token);
      if (epoch !== generation) return;
      if (!reading.display || (watching && !reading.ready)) throw Error("stale_snapshot");
      const notice = memory.observe(reading);
      const answer = memory.query(text, reading);
      if (!answer.step) return update({ phase: "idle", message: "没有执行。请说完整算式，或问「现在显示多少」。" });
      const latency = Math.round(performance.now() - started);
      trial?.report({ result: "answer", verifiedFrame: reading.revision, route: answer.source === "记忆" ? "memory" : "local" });
      update({ phase: "idle", message: answer.source + " · " + answer.step.text,
        ...(notice ? { notice } : {}), latency, turns: memory.remember(text, answer.step.text) });
      return true;
  }
  async function regularTurn(text, epoch, started, pointOnly = false) {
    const operation = pointOnly ? null :
      dialogue && watching && view.demo && /^(请)?(点击)?交换项目$/.test(clean(text))
        ? { kind: "swap", steps: ["swap"], title: "交换试用卡片" }
        : parseOperation(view.operationApp, text);
    if (
      !pointOnly && view.mode === "operate" &&
      !(dialogue && watching && !operation && /刚才|多少|变了|现在|显示|之前|上次|读数|结果/.test(text))
    ) {
      if (!(view.operations || (dialogue && view.demo)) || !operation)
        return update({ phase: "idle", message: "指令不在允许范围内。请说一条明确指令。" });
      return prepare(operation, 0);
    }
    if (dialogue && operation?.kind === "press" && operation.steps.length > 1 && view.mode === "guide") {
      return update({ phase: "idle", message: "当前仅指引。请先结束对话，选择「" +
        (watching ? "视觉操作" : "操作") + "」后再说算式。" });
    }
    if (operation && view.mode === "preview") {
      await probe.scan(token, false);
      if (epoch === generation)
        update({
          phase: "idle",
          message:
            "预演 · " +
            operation.title +
            (operation.kind === "fill" ? "「" + operation.steps[0] + "」" : "") +
            "。未点击或输入。",
        });
      return;
    }
    const scan = await probe.scan(token, !windowStep(text, view.target));
    if (epoch !== generation) return;
    const live = dialogue && watching && scan.revision;
    let info;
    if (live) {
      const state = await probe.visionStatus(token);
      if (epoch !== generation) return;
      if (!state.ready || state.revision !== scan.revision) throw Error("stale_snapshot");
      observed(state);
      const notice = memory.observe(state);
      if (notice) update({ notice });
      info = memory.query(text, state);
    }
    const goal = info?.goal ?? text;
    let step = info?.step ?? localStep(goal, view.target, scan);
    let usedVision = false;
    if (!step && scan.revision && watching) {
      abort = new AbortController();
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]);
      update({ message: "本机视觉模型正在查看窗口…" });
      const { jpeg } = await probe.visionImage(token, scan.snapshot);
      if (epoch !== generation) return;
      const result = await vision(
        goal,
        { jpeg, elements: scan.elements, ...(live ? { context: memory.context(goal) } : {}) },
        signal,
      );
      if (epoch !== generation) return;
      step = checkedStep(result, scan.elements);
      usedVision = true;
    } else if (!step && view.useModel && !watching) {
      abort = new AbortController();
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(12000)]);
      const result = await plan(config, { goal: text, elements: scan.elements, mode: view.mode }, signal);
      if (epoch !== generation) return;
      step = checkedStep(result, scan.elements);
      // An answer can also go stale while inference is pending.
      await probe.observe(token);
      if (epoch !== generation) return;
    }
    if (scan.revision) {
      await probe.checkVision(token, scan.snapshot);
      if (epoch !== generation) return;
      lastAnswer = scan.revision;
    }
    let message = step?.text || "未找到同名控件，请说出按钮上的名称。";
    if (step?.kind === "point") {
      const label =
        step.ref === "window" ? view.target.name + "窗口" : scan.elements.find((e) => e.ref === step.ref).label;
      if (view.mode === "preview") message = "拟定位「" + label + "」，请先核对目标。未点击或输入。";
      else {
        const { shown } = await probe.mark(token, scan.snapshot, step.ref);
        if (epoch !== generation) return;
        message = shown ? "已标记「" + label + "」" : "无法显示标记，请重新选择窗口。";
      }
    }
    if (usedVision) {
      trial?.report({ result: step.kind, verifiedFrame: scan.revision });
      message = "视觉模型 · " + message;
    } else if (scan.revision && step?.kind === "point")
      message = (step.ref.startsWith("v") ? "画面文字 · " : "系统控件 · ") + message;
    if (live) {
      if (info.source) message = info.source + " · " + message;
      const latency = Math.round(performance.now() - started);
      const turns = memory.remember(text, step?.text ?? message, info.source ? undefined : goal);
      trial?.report({
        result: step?.kind,
        verifiedFrame: scan.revision,
        route: usedVision ? "model" : info.source === "记忆" ? "memory" : "local",
      });
      update({ latency, turns });
    }
    update({
      phase: "idle",
      message,
      ax: scan.revision || scan.ax === "skipped" ? view.ax : scan.ax !== "permission_denied",
    });
  }
  function fail(epoch, error) {
    if (epoch !== generation) return;
    if (taskMode && view?.crossActive) {
      trial?.report({taskStage:"blocked", sequenceState:"blocked",outcome:
        ["no_match","vision_reply","vision_private","vision_unavailable","vision_engine","stale_snapshot","changed","unsupported","ambiguous","unknown","window_focus","obscured","background","initial"].includes(error.message) ? error.message : "blocked"});
      if (error.message === "no_match" || error.message === "vision_reply") {
        update({phase:"idle",sequence:"已暂停 · 后续步骤未执行",message:"模型未找到唯一可核对的控件，请换个说法。"});
        return resume();
      }
    }
    if (!taskMode && extended && view?.crossActive) trial?.report({ sequenceState:"blocked", outcome:
      ["visual_mismatch","stale_snapshot","window_focus","obscured","background","initial","unknown"].includes(error.message) ?
        error.message : "blocked" });
    if (extended && view?.crossActive && error.message === "initial" && !batch) {
      previousResult = calculatorContext = undefined;
      trial?.report({ outcome:"initial", sequenceState:"blocked" });
      update({phase:"idle",sequence:undefined,message:"计算器里有未完成的输入，未执行。请核对后清零，或说其他应用名称。"});
      return resume();
    }
    if (extended && view?.crossActive && view.phase === "switching" && ["unsupported","unbound","window_focus","background","sheet","obscured","ambiguous"].includes(error.message)) {
      switching = binding = token = undefined;
      detachVision();
      void probe.cancelSwitch().catch(() => {});
      trial?.report({ binding:"waiting", boundWindow:0, outcome:"switchFailed", sequenceState:"blocked" });
      update({phase:"idle", operationApp:"", target:undefined, sequence:undefined, crossHint:undefined,
        message:"没有找到可用的前台窗口，未执行后续操作。请说应用名重试。"});
      return resume();
    }
    if (view?.crossActive && ["unsupported", "unbound", "ambiguous", "changed", "initial", "unknown"].includes(error.message)) {
      trial?.report({ outcome: "blocked" });
      return stop("未能核对窗口或操作结果，已停止，不会重试。");
    }
    if (focusHints.has(error.message)) return stop(focusHints.get(error.message) + "已停止，请核对显示后再说。");
    const visionErrors = {
      visual_mismatch: "操作后未能核对新画面。已停止，请检查结果，不会重试。",
      vision_unavailable: "无法读取画面，请检查屏幕录制权限或重新选择窗口。",
      vision_private: "无法安全识别输入框，已停止查看此窗口。",
      vision_ax: "请先开启设备控制权限，刷新后重试。",
      vision_permission: "请允许屏幕录制，重启应用后再试。",
      vision_engine: "本机视觉模型启动失败，请检查试用包。",
      vision_reply: "画面中没有明确答案，请换个问法。",
      stale_snapshot: "画面或控件已变化，旧结果已丢弃，请重试。",
    };
    if (visionErrors[error.message]) return stop(visionErrors[error.message]);
    if (view.mode === "operate") {
      if (error.message === "initial" && autoCalculatorMode() && view.continuous) {
        if (!batch) {
          previousResult = undefined;
          update({ phase: "idle", message: "计算器里有未完成的输入，未执行。请清零后再说。" });
          return resume();
        }
      }
      if (error.message === "changed") return close("窗口或控件已变化，请重新选择。");
      const messages = {
        initial: "请先清空输入区或检查当前位置，再重新说话。",
        busy: "其他操作正在使用电脑，请稍后重试。",
        expired: "确认已失效，请重新说话。",
        permission: "请开启设备控制和数据访问权限，并重新打开助手。",
        interrupted: "检测到手动操作，已停止。",
        ambiguous: "没有找到唯一的可用控件，请检查应用模式。",
        unsupported: "只支持普通计算器和字体册的指定控件。",
      };
      return stop(messages[error.message] || "未能验证操作结果，已停止。请核对窗口，不会自动重试。");
    }
    if (["target_changed", "unbound", "target_missing"].includes(error.message))
      return close("窗口已变化，请重新选择。");
    if (view.phase === "loading") return close("无法加载窗口，请检查本机助手版本并刷新。");
    stop(
      error.message === "covered"
        ? "窗口被遮挡，请将它移到前台再试。"
        : error.message === "stale_snapshot"
          ? "控件已变化，请重试。"
          : "未取得有效指引，请重试。",
    );
  }
  async function command(action) {
    if (!config || !action) return;
    const { type } = action;
    if (type === "close") return close();
    if (meetingActive()) return close("会议中已暂停屏幕指引。");
    if (type === "handoff" && view.summary && config.handoff && view.phase === "idle") {
      const summary = view.summary;
      close();
      update({ open: true, summary, handoff: config.workspaceId });
      return;
    }
    if (type === "open") {
      const task = open();
      const epoch = generation;
      return task.catch((e) => fail(epoch, e));
    }
    if (!view.open || !probe) return;
    if (type === "stop") {
      endVision();
      return view.phase === "loading" ? close() : stop();
    }
    if (view.continuous && (type === "down" || type === "up")) return;
    if (type === "continuous" && view.crossActive) return stop();
    if (type === "continuous" && dialogue && view.continuous) {
      if (autoCalculatorMode()) return stop("已关闭连续对话。");
      finishLoop();
      if (["listening", "starting", "decoding", "focusing"].includes(view.phase)) {
        invalidate();
        update({ phase: "idle", heard: undefined, message: "已关闭连续对话。" });
      }
      return;
    }
    if (type === "confirm") {
      const epoch = generation;
      return confirm(action.id).catch((e) => fail(epoch, e));
    }
    if (type === "up") {
      if (view.phase === "starting") return stop("请等待“正在听”再说话。");
      if (view.phase !== "listening") return;
      clearTimeout(timer);
      timer = setTimeout(() => stop("识别超时，请重试。"), 15000);
      update({ phase: "decoding", message: "正在识别…" });
      return voice({ id: run, kind: "release" });
    }
    if (view.phase !== "idle" || view.continuous) return;
    if (type === "crossStart" && crossApp && dialogue && automaticCalculator && view.operations &&
        view.voiceEnabled && view.engine === "local" && !view.demo) {
      invalidate();
      endVision();
      resetBindings();
      if (token) void probe.release(token).catch(() => {});
      token = null;
      genericEnabled = genericControls && !action.restricted && action.controls === true;
      taskMode = Boolean(visualTasks && genericEnabled && action.tasks === true && view.screenAllowed && view.canVision);
      drill=robustTasks && taskMode && action.drill===true;
      if (drill) trial?.report({drill:"armed"});
      if (modelTasks && taskMode) vision.warm?.();
      verifyScreen = !extended || action.visual !== false;
      allowed = extended && action.restricted ? available.filter(x => ["calculator","clock","fonts"].includes(x)) : available;
      completedBatches = reconnects = 0;
      silentUntil = undefined;
      trial?.report({ voiceStop: false, reconnects, completedBatches, batch: "idle", binding: "waiting", boundWindow: 0 });
      update({ crossActive: true, taskMode, drill, continuous: true, mode: "operate", target: undefined, operationApp: "",
        confirmation: undefined, summary: undefined, useModel: false, message: taskMode && robustTasks ? "请说「先看内存，再打开秒表，最后算七加八」。" : taskMode && modelTasks ?
          "试说「打开秒表，顺便算七加八」。" : "请说「打开计算器」或「打开时钟，切到秒表」。" });
      limitTimer = setTimeout(() => stop("已满 5 分钟，跨应用语音已结束。"), 300000);
      return listen(true);
    }
    if (
      dialogue &&
      type === "continuous" &&
      token &&
      view.engine === "local" &&
      view.voiceEnabled &&
      (!watching || view.vision?.revision)
    ) {
      reconnects = 0;
      if (autoCalculatorMode()) {
        previousResult = undefined;
        completedBatches = 0;
        trial?.report({ batch: "idle", batchSize: 0, completedBatches, batchMs: 0 });
      }
      silentUntil = undefined;
      trial?.report({ voiceStop: false, focusStatus: undefined, reconnects: 0 });
      update({ continuous: true, message: "停顿后自动提问，答完继续听。" });
      limitTimer = setTimeout(() => stop("连续对话已满 5 分钟，已关闭麦克风。"), 300000);
      return startTurn(true);
    }
    if (dialogue && type === "forget" && token) {
      forget();
      vision?.reset?.();
      lastAnswer = undefined;
      return update({ message: "已清除本窗口的对话记忆。", heard: undefined });
    }
    if (type === "visionDemo" && view.canVision && !token && view.phase === "idle") {
      const epoch = generation;
      update({ phase: "loading" });
      try {
        const demo = await probe.demo();
        if (generation !== epoch) return;
        token = demo.token;
        update({ phase: "idle", demo: true, target: { name: "视觉试用", number: demo.number }, windows: [] });
        await beginVision();
      } catch (error) {
        fail(epoch, error);
      }
      return;
    }
    if (type === "screenPermission" && view.canVision && trial) return trial.screenPermission();
    if (
      type === "vision" &&
      view.canVision &&
      token &&
      (view.mode !== "operate" || (dialogue && (view.demo || view.operationApp === "calculator")))
    ) {
      if (watching) {
        endVision();
        return stop("已关闭实时视觉。");
      }
      return beginVision();
    }
    if (trial && type === "permissions" && view.ax === false) return trial.permissions();
    if (
      trial &&
      type === "engine" &&
      (action.engine === "local" || (view.online && action.engine === "realtime"))
    ) {
      stop("");
      return update({ engine: action.engine });
    }
    if (type === "select" && !token) {
      const target = view.windows.find((w) => w.id === action.id);
      if (!target) return;
      const epoch = generation;
      update({ phase: "loading" });
      try {
        const result = await probe.select(target.id);
        if (generation !== epoch) return;
        token = result.token;
        update({
          target,
          operationApp: result.operationApp,
          windows: [],
          phase: "idle",
          message: "试试说“定位窗口”或“搜索按钮在哪”。",
        });
      } catch (e) {
        fail(epoch, e);
      }
    }
    if (!token) return;
    if (
      type === "mode" &&
      action.mode === "operate" &&
      ((view.operations && ["calculator", "fonts"].includes(view.operationApp)) ||
        (dialogue && view.demo && watching))
    ) {
      if (!(dialogue && watching && (view.operationApp === "calculator" || view.demo))) endVision();
      stop(
        view.demo
          ? "说“交换项目”，确认后会核对画面。"
          : view.operationApp === "calculator"
            ? automaticCalculator && view.engine === "local"
              ? "说「三加二等于」自动计算，再说「再乘以四」或「现在显示多少」。"
              : "试说“七加八等于”。每次只确认一个键。"
            : "试说“在搜索框输入宋体”或“向下滚动”。",
      );
      update({ mode: "operate", useModel: false });
      return;
    }
    if (type === "mode" && ["guide", "preview"].includes(action.mode)) {
      stop("");
      update({ mode: action.mode });
    }
    if (type === "model" && view.mode !== "operate" && view.canPlan && !watching)
      update({ useModel: action.enabled === true });

    if ((type === "ask" || type === "down") && watching && !view.vision?.revision) return;
    if (type === "ask") {
      spoken = false;
      const task = question(action.text);
      const epoch = generation;
      return task.catch((e) => fail(epoch, e));
    }
    if (type === "down" && view.voiceEnabled) {
      listen(false);
    }
  }
  return {
    state: () => view,
    command,
    close,
    canDecode(id, engine) {
      if (interruptRun && id===interruptRun) return engine==="local" && !!view?.crossActive && !meetingActive();
      return Boolean(
        trial &&
        run &&
        run === id &&
        view.engine === engine &&
        (engine === "local" ? ["listening", "decoding"].includes(view.phase) : view.phase === "starting"),
      );
    },
    configure(next) {
      if (JSON.stringify(config) === JSON.stringify(next)) return;
      config = next;
      close();
    },
    voiceResult(result) {
      if (interruptRun && result?.id===interruptRun) {
        if (meetingActive()) return close();
        if (result.kind==="recording") return update({interruptListening:true});
        if (["partial","final"].includes(result.kind) && (stopPhrase(result.text) || interruptPhrase(result.text))) {
          trial?.report({voiceStop:true,bargeIn:true});
          return stop("已停止任务和聆听，已完成的操作保留。");
        }
        if (result.kind==="error") return cancelInterrupt();
        if (result.kind==="final") {
          cancelInterrupt();
          monitorStop();
        }
        return;
      }
      if (!run || result?.id !== run) return;
      if (meetingActive()) return close();
      if (result.kind === "error") {
        // Only recover the capture path. Never re-submit audio, answers or pending actions.
        if (view.continuous && !result.busy && view.engine === "local" &&
            ["listening", "decoding"].includes(view.phase) && reconnects < 2 &&
            silentUntil > performance.now() + 1000) {
          invalidate();
          trial?.report({ reconnects: ++reconnects });
          update({ phase: "idle", heard: undefined, message: "语音中断，正在恢复。请等「正在听」后重说。" });
          return resume();
        }
        if (!["starting", "listening", "decoding"].includes(view.phase)) return;
        return stop(
          result.busy ? "麦克风占用中，请先结束听写。" : "语音不可用，请检查麦克风权限与语音服务，或输入文字。",
        );
      }
      if (result.kind === "recording" && view.phase === "starting") {
        clearTimeout(timer);
        if (view.continuous) {
          const remaining = silentUntil - performance.now();
          if (remaining <= 0) return stop("已静默 60 秒，已关闭麦克风。");
          timer = setTimeout(() => stop("已静默 60 秒，已关闭麦克风。"), remaining);
          trial?.report({ recording: true });
          return update({ phase: "listening" });
        }
        timer = setTimeout(() => void command({ type: "up" }), 20000);
        trial?.report({ recording: true });
        update({ phase: "listening", message: "正在听，松开结束" });
      }
      if (result.kind === "endpoint" && view.continuous && view.phase === "listening") {
        clearTimeout(timer);
        timer = setTimeout(() => stop("识别超时，请重试。"), 15000);
        return update({ phase: "decoding", message: "正在识别…" });
      }
      if (result.kind === "partial" && view.phase === "listening" && typeof result.text === "string") {
        // Early cancellation is the only effect a partial hypothesis can have.
        if (extended && view.crossActive && /^(停止对话|结束对话|停止聆听)$/.test(clean(result.text))) {
          trial?.report({ voiceStop:true });
          return stop();
        }
        update({ heard: result.text.slice(0, 100) });
      }
      if (result.kind === "final" && view.phase === "decoding") {
        clearTimeout(timer);
        update({ phase: "idle" });
        if (typeof result.text !== "string" || !result.text.trim()) {
          if (!view.continuous) return stop("没有听清，请重试。");
          update({ message: robustTasks && taskMode ? "未听清完整口令，请靠近麦克风重说。" : "没有听清，请再说一次。" });
          return resume();
        }
        spoken = true;
        if (!robustTasks || !taskMode) silentUntil = undefined;
        trial?.report({ final: true });
        const task = question(result.text);
        const epoch = generation;
        return task
          .catch((e) => fail(epoch, e))
          .then(() => {
            if (epoch === generation) {
              cancelInterrupt();
              resume();
            }
          });
      }
    },
  };
}
