// 16 kHz mono. In continuous mode use 20ms RMS frames, 320ms pre-roll
// and a 540ms end pause. Emit no audio until speech is sustained.
class GuideCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.auto = options?.processorOptions?.continuous === true;
    // Task clauses often contain a natural pause before the second app.
    this.stableSpeech = options?.processorOptions?.stableSpeech === true;
    this.previous = this.filtered = 0;
    this.endFrames = options?.processorOptions?.longTurn === true ? 50 : 27;
    if (this.stableSpeech) this.endFrames = 59;
    // Shorter chunks improve interim captions. The stop-only channel can
    // finish early because it cannot execute a compound instruction.
    const {fastSpeech,interruptOnly}=options?.processorOptions ?? {};
    if (fastSpeech) this.endFrames = 46;
    if (interruptOnly) this.endFrames = 15;
    this.block = new Float32Array(fastSpeech || interruptOnly ? 3840 : 6400);
    this.frame = new Float32Array(320);
    this.pending = [];
    this.noise = 0.002;
    this.used = this.offset = this.active = this.quiet = this.frames = 0;
    this.done = this.started = false;
    this.port.onmessage = () => this.finish();
  }
  finish() {
    if (this.done) return;
    this.done = true;
    this.port.postMessage({ samples: this.block.slice(0, this.used), final: true });
  }
  append(data) {
    for (const value of data) {
      this.block[this.used++] = value;
      if (this.used === this.block.length) {
        this.port.postMessage({ samples: this.block });
        this.used = 0;
      }
    }
  }
  detect(frame) {
    let energy = 0;
    // Ignore DC offsets and low-frequency rumble for endpoint detection.
    // Preserve the original waveform for the independent full-utterance pass.
    for (const x of frame) {
      if (this.stableSpeech) {
        this.filtered = 0.97 * this.filtered + x - this.previous;
        this.previous = x;
        energy += this.filtered * this.filtered;
      } else energy += x * x;
    }
    const rms = Math.sqrt(energy / frame.length);
    if (!this.started) {
      this.pending.push(frame.slice());
      if (this.pending.length > (this.stableSpeech ? 20 : 16)) this.pending.shift();
      if (rms > Math.max(this.stableSpeech ? 0.005 : 0.006, this.noise * 2.6)) this.active++;
      else {
        this.active = 0;
        this.noise += 0.05 * (Math.min(rms, 0.02) - this.noise);
      }
      if (this.active < (this.stableSpeech ? 4 : 3)) return;
      this.started = true;
      for (const part of this.pending) this.append(part);
      this.pending = [];
      return;
    }
    this.append(frame);
    this.quiet = rms < Math.max(0.005, this.noise * 1.8) ? this.quiet + 1 : 0;
    if (this.quiet >= this.endFrames || ++this.frames >= 900) this.finish();
  }
  process(inputs) {
    if (this.done) return false;
    const input = inputs[0]?.[0];
    if (!input) return true;
    if (!this.auto) this.append(input);
    else for (const x of input) {
      this.frame[this.offset++] = x;
      if (this.offset === this.frame.length) {
        this.offset = 0;
        this.detect(this.frame);
        if (this.done) return false;
      }
    }
    return true;
  }
}
registerProcessor("guide-capture", GuideCapture);
