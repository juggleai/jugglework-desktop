import { createRecorder } from "../screen-assistant-p0/recorder.js";
const bridge = window.__JUGGLEWORK_ELECTRON__.pet;
const offline = window.offline;
let active;
const recorder = createRecorder(async (kind, id, data) => {
  if (active !== id) return;
  if (kind === "ended") return offline.ended(id);
  if (kind !== "pcm") return bridge.guideResult({ id, kind });
  try {
    const { text } = await offline.decode(data);
    if (active === id) bridge.guideResult({ id, kind: "final", text });
  } catch { bridge.guideResult({ id, kind: "error" }); }
});
bridge.onGuideVoice(async ({ kind, id }) => {
  if (kind === "start") {
    active = id;
    const sample = await offline.sample();
    if (id === active) void recorder.record(id, sample?.samples, sample?.sampleRate);
  } else if (active === id) {
    if (kind === "release") recorder.flush(id);
    else { active = undefined; recorder.cleanup(); }
  }
});
bridge.onAction(async () => ({}));
bridge.publish({ ready: true, contextKey: "local-preview", tasks: [], syncing: false, partial: false,
  locale: "zh", theme: "light", editing: false, voicePhase: "idle",
  guideConfig: { operations: new URLSearchParams(location.search).get("mode") === "operate", workspaceId: "local-preview", voiceEnabled: true } });
