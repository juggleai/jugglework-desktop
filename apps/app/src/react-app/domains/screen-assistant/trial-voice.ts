import type { DesktopPetBridge, GuideReply } from "@/app/lib/desktop-pet-types";
import { acquireMicrophone, releaseMicrophone, requestMicrophoneAccess } from "../session/voice/microphone";
import { VoiceDictationController } from "../session/surface/composer/voice-dictation";
import captureUrl from "./capture.js?url&no-inline";

type Reply = (reply: Omit<GuideReply, "id">) => void;
type Trial = NonNullable<DesktopPetBridge["guideTrial"]>;

function localVoice(id: string, trial: Trial, reply: Reply, continuous = false, longTurn = false, stableSpeech = false, fastSpeech = false, interruptOnly = false) {
  const owner = "screen-guide:" + id;
  const pcm = new Float32Array(16000 * 20);
  let stream: MediaStream | undefined, context: AudioContext | undefined, node: AudioWorkletNode | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let size = 0, disposed = false, releasing = false;
  let decoding: Promise<void> | undefined;
  function disconnect() {
    source?.disconnect();
    source = undefined;
    stream?.getTracks().forEach(track => track.stop());
    stream = undefined;
    node?.disconnect();
    node?.port.close();
    node = undefined;
    void context?.close();
    context = undefined;
    releaseMicrophone(owner);
  }
  function dispose() { disposed = true; disconnect(); pcm.fill(0); }
  function fail() { if (!disposed) { dispose(); reply({ kind: "error" }); } }
  async function receive({ data }: MessageEvent<{ samples: Float32Array; final?: boolean }>) {
    if (disposed) return;
    const block = data.samples.subarray(0, pcm.length - size);
    pcm.set(block, size);
    size += block.length;
    if (!data.final) {
      // Drop intermediate requests while busy. The final pass always includes all blocks.
      if (!decoding && !releasing) {
        decoding = trial.decode(id, pcm.slice(0, size)).then(text => {
          if (!disposed && !releasing) reply({ kind: "partial", text });
        // Interim captions are optional. A failed partial must not discard the final utterance.
        }).catch(() => {}).finally(() => { decoding = undefined; });
      }
      return;
    }
    if (continuous) {
      releasing = true;
      reply({ kind: "endpoint" });
    }
    disconnect();
    await decoding;
    if (disposed) return;
    try {
      const text = size >= 3200 ? await trial.decode(id, pcm.slice(0, size)) : "";
      if (!disposed) reply({ kind: "final", text });
    } catch { fail(); } finally { dispose(); }
  }
  async function start() {
    if (!acquireMicrophone(owner).ok) return reply({ kind: "error", busy: true });
    try {
      const permission = await requestMicrophoneAccess();
      if (disposed) return;
      if (!permission.granted) return fail();
      const tracks = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: true, ...(stableSpeech ? { echoCancellation: true, autoGainControl:true } : {}) } });
      if (disposed) { tracks.getTracks().forEach(t => t.stop()); return; }
      stream = tracks;
      tracks.getAudioTracks()[0]?.addEventListener("ended", fail, { once: true });
      const audio = context = new AudioContext({ sampleRate: 16000 });
      await audio.audioWorklet.addModule(captureUrl);
      if (disposed) return;
      await audio.resume();
      if (disposed) return;
      node = new AudioWorkletNode(audio, "guide-capture", { processorOptions: { continuous, longTurn, stableSpeech, fastSpeech, interruptOnly } });
      node.port.onmessage = receive;
      node.onprocessorerror = fail;
      source = audio.createMediaStreamSource(tracks);
      source.connect(node);
      node.connect(audio.destination);
      reply({ kind: "recording" });
    } catch { fail(); }
  }
  return { start, dispose, stop() { releasing = true; node?.port.postMessage("flush"); } };
}

export function installTrialVoice(bridge: DesktopPetBridge) {
  const trial = bridge.guideTrial;
  if (!trial || !bridge.onGuideVoice) return;
  let current: string | undefined;
  let recording: VoiceDictationController | ReturnType<typeof localVoice> | undefined;
  function cancel() {
    current = undefined;
    recording?.dispose();
    recording = undefined;
  }
  const off = bridge.onGuideVoice(({ id, kind, engine, continuous, longTurn, stableSpeech, fastSpeech, interruptOnly }) => {
    if (kind !== "start" && current !== id) return;
    if (kind === "release") { void recording?.stop(); return; }
    cancel();
    if (kind !== "start") return;
    current = id;
    const reply: Reply = result => { if (id === current) bridge.guideResult?.({ id, ...result }); };
    recording = engine === "realtime" ? new VoiceDictationController({
      sessionId: "screen-guide:" + id, language: "zh",
      createSession: () => trial.session(id),
      onSnapshot: state => {
        if (state.phase === "recording") reply({ kind: "recording" });
        if (state.phase === "error") reply({ kind: "error", busy: state.errorCode === "microphone_busy" });
      },
      onTranscript: text => reply({ kind: "final", text }),
      onEmpty: () => reply({ kind: "final", text: "" }),
    }) : localVoice(id, trial, reply, continuous, longTurn, stableSpeech, fastSpeech, interruptOnly);
    void recording.start().catch(() => reply({ kind: "error" }));
  });
  window.addEventListener("pagehide", () => { off(); cancel(); }, { once: true });
  trial.ready();
}
