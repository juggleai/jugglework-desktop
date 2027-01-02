import { setTimeout as wait } from "node:timers/promises";

const tabs = {
  stopwatch:["秒表","Stopwatch"], world:["世界时钟","World Clock"],
  timer:["计时器","Timer","Timers"], alarm:["闹钟","Alarm","Alarms"],
};
const fold = s => s.normalize("NFKC").replace(/\s+/gu,"").toLowerCase();
export function visualGoal(intent) {
  switch (intent.action) {
    case "tab": return {labels:tabs[intent.argument],roles:["AXRadioButton"]};
    case "axFocus":
    case "axSearch": return {labels:["搜索框"],roles:["AXTextField","AXSearchField","AXComboBox"]};
    case "axClick": return {labels:[intent.argument],roles:["AXButton","AXRadioButton","AXTab"]};
    case "axPoint": return {labels:[intent.argument],read:true};
  }
}

async function frame(probe, token, signal) {
  const until = performance.now()+8000;
  do {
    signal.throwIfAborted();
    if ((await probe.visionStatus(token)).ready) {
      try {
        const scan = await probe.scan(token,true);
        const {jpeg} = await probe.visionImage(token,scan.snapshot);
        return {...scan,jpeg};
      } catch (e) {
        if (e.message !== "stale_snapshot") throw e;
      }
    }
    await wait(90,undefined,{signal});
  } while (performance.now()<until);
  throw Error("stale_snapshot");
}

// Read-only grounding. The native helper independently resolves the requested
// action and requires the very same AX element before issuing a write ticket.
export async function locateControl({probe, token, vision, goal, signal}) {
  const eligible = e => goal.read || (/^e\d+$/.test(e.ref) && goal.roles.includes(e.role));
  const matches = e => eligible(e) && goal.labels.some(label=>fold(label) === fold(e.label));
  vision.warm?.();
  const scan = await frame(probe,token,signal);
  const elements = scan.elements.filter(eligible);
  if (!elements.length) throw Error("no_match");
  const result = await vision("请根据画面定位「" + goal.labels[0] + "」对应的控件", {jpeg:scan.jpeg,elements},signal);
  signal.throwIfAborted();
  const chosen = elements.find(e=>e.ref===result.ref);
  if (result.kind !== "point" || !chosen || (!goal.read &&
      (!matches(chosen) || elements.filter(matches).length !== 1))) throw Error("no_match");
  try {
    await probe.checkVision(token,scan.snapshot);
    return {ref:chosen.ref,snapshot:scan.snapshot};
  } catch (error) {
    // A blinking caret or a clock tick may change pixels during inference.
    // Allow one fresh observation, never retry an action or reuse a stale ref.
    if (error.message !== "stale_snapshot" || goal.read) throw error;
    const fresh = await frame(probe,token,signal);
    const hits = fresh.elements.filter(matches);
    if (hits.length !== 1 || hits[0].label !== chosen.label || hits[0].role !== chosen.role ||
        !chosen.box || JSON.stringify(hits[0].box) !== JSON.stringify(chosen.box)) throw Error("no_match");
    return {ref:hits[0].ref,snapshot:fresh.snapshot};
  }
}

// A separate recovery strategy for a failed visual nomination. It observes
// again and requires one current AX match. No OCR, fuzzy or coordinate fallback.
export async function locateAccessible({probe,token,goal,signal}) {
  if (goal.read || !goal.roles?.length) throw Error("no_match");
  const scan=await frame(probe,token,signal);
  const matches=scan.elements.filter(e=>/^e\d+$/.test(e.ref) && goal.roles.includes(e.role) &&
    goal.labels.some(label=>fold(label)===fold(e.label)));
  if (matches.length!==1) throw Error("no_match");
  await probe.checkVision(token,scan.snapshot);
  signal.throwIfAborted();
  return {ref:matches[0].ref,snapshot:scan.snapshot};
}
