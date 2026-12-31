export function createRecorder(send) {
  let current;
  function cleanup() {
    const active = current;
    current = null;
    if (!active) return;
    active.stream?.getTracks().forEach(track => track.stop());
    active.node?.disconnect();
    void active.context?.close();
  }
  async function record(id, sample, sampleRate = 16000) {
    cleanup();
    const active = current = { id };
    try {
      const stream = sample ? null : await navigator.mediaDevices.getUserMedia({ audio: true });
      if (current !== active) { stream?.getTracks().forEach(track => track.stop()); return; }
      active.stream = stream;
      const context = active.context = new AudioContext({ sampleRate: 16000 });
      await context.audioWorklet.addModule(new URL("./capture.js", import.meta.url));
      await context.resume();
      if (current !== active) return;
      const node = active.node = new AudioWorkletNode(context, "capture");
      node.connect(context.destination);
      if (sample) {
        const wav = context.createBuffer(1, sample.length, sampleRate);
        wav.copyToChannel(sample, 0);
        const src = context.createBufferSource();
        src.buffer = wav;
        src.connect(node);
        src.onended = () => { if (current === active) send("ended", id); };
        src.start();
      } else {
        context.createMediaStreamSource(stream).connect(node);
      }
      node.port.onmessage = ({ data }) => {
        if (current !== active) return;
        cleanup();
        send("pcm", id, data);
      };
      send("recording", id);
    } catch (error) {
      if (current !== active) return;
      cleanup();
      send("error", id, error.name);
    }
  }
  return { record, cleanup, flush(id) { if (current?.id === id) current.node?.port.postMessage("stop"); } };
}
