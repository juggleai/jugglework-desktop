import type { JuggleWorkSessionSnapshot } from "./jugglework-server";

export const MOTION_CHAT_TOOL = "jugglework_motion_chat_plan";

const clean = (value: string) => !/[\p{Cs}\x00-\x1f\x7f]/u.test(value);
export type MotionChatSource = { kind: "local" | "https"; value: string };
type Scene = { title: string; frames: number };
export type MotionChatPlan = ({ source: MotionChatSource } | { scenes: Scene[] }) & { aspectRatio?: "16:9" | "9:16" | "1:1" };
export type MotionChatRequest = MotionChatPlan & { sessionId: string; requestId: string };

export function createMotionChatTurnId() {
  // OpenCode also orders messages by ID. Match its timestamp-prefixed layout.
  const prefix = (BigInt(Date.now()) * 0x1000n).toString(16).padStart(12, "0");
  return `msg_${prefix}${crypto.randomUUID().replaceAll("-", "")}`;
}

function record(value: unknown, allowed: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every((key) => allowed.includes(key));
}

function parsePlan(value: unknown, sources: readonly MotionChatSource[]): MotionChatPlan {
  const invalid = () => new Error("JuggleMotion 工具没有返回有效的创建计划。");
  if (!record(value, ["kind", "source", "scenes", "aspectRatio"]) || value.kind !== "jugglemotion-chat-plan" ||
      (value.source === undefined) === (value.scenes === undefined)) throw invalid();
  const { source, scenes, aspectRatio } = value;
  if (aspectRatio !== undefined && aspectRatio !== "16:9" && aspectRatio !== "9:16" && aspectRatio !== "1:1") throw invalid();
  if (source !== undefined) {
    if (!record(source, ["kind", "value"])) throw invalid();
    const authorized = sources.find((item) => item.kind === source.kind && item.value === source.value);
    if (!authorized) throw new Error("JuggleMotion 参考来源与本条消息明确引用的 MP4 不一致。");
    return { source: authorized, aspectRatio };
  }
  if (sources.length) throw new Error("JuggleMotion 未使用本条消息指定的参考视频。");
  if (!Array.isArray(scenes) || !scenes.length || scenes.length > 100) throw invalid();
  return { aspectRatio, scenes: scenes.map((scene: unknown) => {
    if (!record(scene, ["title", "frames"]) || typeof scene.title !== "string" || typeof scene.frames !== "number" ||
        !Number.isInteger(scene.frames) || scene.frames < 1 || scene.frames > 108_000) throw invalid();
    const title = scene.title.trim();
    if (!title || title.length > 96 || !clean(title)) throw invalid();
    return { title, frames: scene.frames };
  }) };
}

function parseReference(value: string): MotionChatSource | undefined {
  if (!value || value.length > 4096 || value !== value.trim() || !clean(value)) return;
  if (value.startsWith("https://")) {
    try {
      const url = new URL(value);
      if (!/[\s\\]/u.test(value) && !url.username && !url.password && !url.hash && /\.mp4$/i.test(url.pathname)) return { kind: "https", value };
    } catch { /* malformed URL */ }
    return;
  }
  if (!/\.mp4$/i.test(value) || /[<>"`|?*#]/u.test(value) ||
      value.replace(/^[A-Za-z]:[\\/]/, "").includes(":") || value.startsWith("//") || value.startsWith("\\\\") ||
      value.split(/[\\/]/).includes("..")) return;
  return { kind: "local", value };
}

/** Recognize a standalone reference or an explicitly introduced inline input. Never normalize it. */
export function motionChatSources(original: string): MotionChatSource[] {
  const input = original.trim();
  const unwrap = (value: string) => /^(?:`([^`]+)`|"([^"]+)"|'([^']+)'|“([^”]+)”|<([^>]+)>)$/u.exec(value)?.slice(1).find(Boolean);
  const whole = unwrap(input) ?? (!/\s/u.test(input) || /^(?:\/[^/]|[A-Za-z]:[\\/]|\.[\\/])[^\r\n]*\.mp4$/i.test(input) ? input : undefined);
  const standalone = whole && parseReference(whole);
  if (standalone) return [standalone];

  const result: MotionChatSource[] = [];
  // The introducer is part of the user message. In particular, an MP4 output
  // name in a storyboard brief ("create intro.mp4") grants no read authority.
  const inline = /^[ \t]*(?:(?:please[ \t]+)?(?:use|import|reference|source(?: video)?|recreate from)(?:[ \t]*[:：][ \t]*|[ \t]+)|(?:请)?(?:使用|导入|参考(?:视频)?|来源|复刻)[ \t]*[:：]?[ \t]*)(`[^`\r\n]+`|"[^"\r\n]+"|'[^'\r\n]+'|“[^”\r\n]+”|<[^>\r\n]+>|[^\s，。；、]+)/gimu;
  for (const match of input.matchAll(inline)) {
    const token = match[1];
    const tail = input.slice((match.index ?? 0) + match[0].length).split(/\r?\n/, 1)[0];
    if (/^\s*(?:as\s+(?:(?:the|an?)\s+)?(?:output|export|destination|file\s*name)|作为(?:输出|导出|文件名|目标))/iu.test(tail)) continue;
    const source = token && parseReference(unwrap(token) ?? token);
    if (source && !result.some((item) => item.kind === source.kind && item.value === source.value)) result.push(source);
  }
  return result;
}

export function motionChatInstruction(sources: readonly MotionChatSource[]) {
  return `This user selected JuggleMotion for this message only. Call ${MOTION_CHAT_TOOL} exactly once. ${sources.length
    ? "Use only the exact input MP4 path or public HTTPS MP4 URL explicitly supplied in this message. Do not rewrite it."
    : "This is a text storyboard brief: return ordered scenes, never a file or URL source."} Do not use other tools to read, download, analyze or create anything. The desktop validates and delivers the project; do not claim it already exists.`;
}

type Observation = { state: "waiting" | "missing" } | { state: "ready"; plan: MotionChatPlan };

/** Raw server parts only: UI tool names/output are transformed for rendering. */
export function observeMotionChatPlan(
  snapshot: JuggleWorkSessionSnapshot, sessionId: string, turnId: string, sources: readonly MotionChatSource[],
): Observation {
  if (snapshot.session.id !== sessionId) return { state: "waiting" };
  const revertId = snapshot.session.revert?.messageID;
  const ordered = [...snapshot.messages].sort((a, b) => (a.info.time?.created ?? 0) - (b.info.time?.created ?? 0));
  const revertAt = revertId ? ordered.findIndex(({ info }) => info.id === revertId) : -1;
  if (revertId && revertAt < 0) return { state: "missing" };
  const messages = revertAt < 0 ? ordered : ordered.slice(0, revertAt);
  const index = messages.findIndex(({ info }) => info.id === turnId && info.role === "user" && info.sessionID === sessionId);
  if (index < 0) return revertAt < 0 ? { state: "waiting" } : { state: "missing" };

  let finished = false;
  for (const { info, parts } of messages.slice(index + 1)) {
    if (info.role === "user" && !(parts.length && parts.every((part) => part.type === "text" && part.synthetic))) return { state: "missing" };
    if (info.role !== "assistant" || info.parentID !== turnId || info.sessionID !== sessionId || info.summary) continue;
    for (const part of parts) {
      if (part.type !== "tool" || part.tool !== MOTION_CHAT_TOOL || part.state.status !== "completed" ||
          part.sessionID !== sessionId || part.messageID !== info.id || !part.id || !part.callID) continue;
      const output = part.state.output;
      let value: unknown;
      try { value = typeof output === "string" && output.length <= 64 * 1024 ? JSON.parse(output) : null; } catch { value = null; }
      return { state: "ready", plan: parsePlan(value, sources) };
    }
    finished = Boolean(info.time.completed && (info.error || (info.finish && info.finish !== "tool-calls" && info.finish !== "unknown")));
  }
  return { state: finished && snapshot.status.type === "idle" ? "missing" : "waiting" };
}

/** A captured, accepted job outlives its composer even if the user switches tabs. */
export async function awaitMotionChatPlan(
  read: (signal: AbortSignal) => Promise<JuggleWorkSessionSnapshot>,
  sessionId: string, turnId: string, sources: readonly MotionChatSource[],
  signal = AbortSignal.timeout(5 * 60_000),
  pause = () => new Promise<void>((resolve) => setTimeout(resolve, 1500)),
): Promise<MotionChatPlan> {
  for (;;) {
    signal.throwIfAborted();
    const snapshot = await read(signal);
    signal.throwIfAborted();
    const observation = observeMotionChatPlan(snapshot, sessionId, turnId, sources);
    if (observation.state === "ready") return observation.plan;
    if (observation.state === "missing") throw new Error("本条消息没有完成可交付的 JuggleMotion 计划。");
    await pause();
  }
}
