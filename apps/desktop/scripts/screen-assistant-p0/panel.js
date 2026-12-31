const $ = s => document.querySelector(s);
const talk = $("#talk");
const send = window.p0.send;
import { createRecorder } from "./recorder.js";
const { record, cleanup, flush } = createRecorder((kind, ...args) => { if (kind !== "ended") send(kind, ...args); });
window.p0.on(msg => {
  if (msg.kind === "info") {
    $("#info").textContent = msg.text;
    talk.disabled = false;
    if (!msg.hotkey) talk.textContent = "按住说话";
  }
  if (msg.kind === "begin") void record(msg.id, msg.sample);
  if (msg.kind === "flush") flush(msg.id);
  if (msg.kind === "abort") cleanup();
  if (msg.kind === "state") {
    $("#phase").textContent = msg.phase;
    $("#result").textContent = msg.text || "";
    $("#metrics").textContent = msg.metrics || "";
    talk.dataset.live = String(msg.phase === "请说话");
  }
});
talk.onpointerdown = e => {
  if (e.button !== 0 || !e.isPrimary) return;
  talk.setPointerCapture(e.pointerId);
  send("down");
};
talk.onpointerup = () => send("up");
talk.onpointercancel = () => send("stop");
$("#stop").onclick = () => send("stop");
document.querySelector("form").onsubmit = e => { e.preventDefault(); send("text", null, $("input").value); };
for (const el of document.querySelectorAll("[data-text]")) el.onclick = () => send("text", null, el.textContent);
window.addEventListener("pagehide", cleanup);
