// Keep at most 20 seconds of mono PCM in this worklet. No playback.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.audio = new Float32Array(sampleRate * 20);
    this.length = 0;
    this.port.onmessage = () => {
      const result = this.audio.slice(0, this.length);
      this.port.postMessage(result, [result.buffer]);
    };
  }
  process(inputs) {
    const data = inputs[0]?.[0];
    if (data && this.length + data.length <= this.audio.length) {
      this.audio.set(data, this.length);
      this.length += data.length;
    }
    return true;
  }
}
registerProcessor("capture", Capture);
