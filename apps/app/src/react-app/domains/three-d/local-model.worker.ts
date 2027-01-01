import { importLocalModel } from "./local-model";

// One selection per worker. Transfer the final buffer instead of copying it to the UI.
self.onmessage = async ({ data }: MessageEvent<File[]>) => {
  try {
    const model = await importLocalModel(data);
    self.postMessage({ model }, { transfer: [model.data] });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : "invalid" });
  }
};
