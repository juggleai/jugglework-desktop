import { installTrialVoice } from "./trial-voice";
import type { PetSnapshot } from "@/app/lib/desktop-pet-types";

const host = window.__JUGGLEWORK_ELECTRON__?.pet;
if (!host?.guideTrial) throw Error("P16 host required");
const controls = (window as Window & { screenVoice?: {
  command: (kind: string) => Promise<string>;
} }).screenVoice;
if (!controls) throw Error("P16 permissions unavailable");
const el = (id: string) => document.getElementById(id)!;
function permission(id: string, granted?: boolean) {
  el(id).dataset.ok = String(!!granted);
  el(id).textContent = granted === undefined ? "检查中" : granted ? "已开启" : "未开启";
}
let current: PetSnapshot | undefined;
let mic = false;
const start = el("start") as HTMLButtonElement;
function render(snapshot: PetSnapshot) {
  current = snapshot;
  const guide = snapshot.guide;
  const active = !!guide?.crossActive;
  permission("ax", guide?.ax);
  permission("screen", guide?.screenAllowed);
  permission("mic", mic);
  const ready = !!(guide?.operations && guide?.screenAllowed && guide?.adaptiveTasks && guide?.engine === "local" && mic);
  start.disabled = !active && (!ready || guide?.phase !== "idle");
  start.textContent = active ? "停止对话" : "开始智能语音任务";
  for (const id of ["capture","accessibility","microphone","restart","refresh"]) {
    (el(id) as HTMLButtonElement).disabled = !!guide?.continuous;
  }
  el("state").textContent = active ? "任务进行中，识别和执行进度显示在桌宠旁。" :
    !guide?.open ? "点「刷新权限」重新打开屏幕指引。" : guide.phase === "loading" ? "正在连接桌宠…" :
    ready ? "已就绪，点击开始后才会收音。" : "请在系统提示或设置中允许 JuggleWork P16。";
}
async function request(kind: string) {
  try {
    const status = await controls!.command(kind);
    mic = status === "granted";
    if (current) render(current);
  } catch {
    el("state").textContent = "操作未完成，请确认系统权限后刷新。";
  }
}
for (const id of ["capture","accessibility","microphone","refresh","restart","start"]) {
  el(id).onclick = () => void request(id === "start" && current?.guide?.crossActive ? "stop" : id);
}
host.onState(render);
installTrialVoice(host);
void request("status");
window.addEventListener("focus", () => void request("status"));
