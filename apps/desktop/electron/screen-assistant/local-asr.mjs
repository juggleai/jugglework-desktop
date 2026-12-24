import { createRequire } from "node:module";
import { join } from "node:path";

// One bounded, asynchronous decode at a time. Never persist the PCM or transcript.
export function localDecoder(root) {
  let model, busy = false;
  return async samples => {
    if (!(samples instanceof Float32Array) || !samples.length || samples.length > 320000 || busy) {
      throw new Error("invalid_audio");
    }
    busy = true;
    try {
      if (!model) {
        const sherpa = createRequire(import.meta.url)(join(root, "sherpa-onnx-node"));
        model = new sherpa.OfflineRecognizer({
          modelConfig: {
            paraformer: { model: join(root, "model.int8.onnx") },
            tokens: join(root, "tokens.txt"), numThreads: 2,
          },
        });
      }
      const stream = model.createStream();
      stream.acceptWaveform({ samples, sampleRate: 16000 });
      const { text } = await model.decodeAsync(stream);
      return text.trim();
    } finally { busy = false; }
  };
}
