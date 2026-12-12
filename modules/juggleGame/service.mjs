import { createProjectStore } from "./projectStore.mjs";

const store = createProjectStore(process.argv[2]);
let queue = Promise.resolve();
process.parentPort.on("message", ({ data: { id, input } }) => {
  queue = queue.then(async () => {
    try {
      const handle = await store;
      process.parentPort.postMessage({ id, result: await handle(input) });
    } catch (error) {
      process.parentPort.postMessage({ id, error: error.message });
    }
  });
});
await store.catch(() => {});
