import { startV2MainWindowTestCloudRuntime } from "../electron/v2-main-window-runtime.mjs";
import { resolveV2TestCloudConnection } from "./v2-test-cloud-connection.mjs";
import { startV2TestCloudRelay } from "./v2-test-cloud-relay.mjs";

/** For the isolated native host, not a renderer command or a fallback model. */
export async function startV2TestCloudRuntime({ action = "provision", cloud, bun, bin, hostStateDir, signal, fetchImpl }) {
  signal?.throwIfAborted();
  const connection = await resolveV2TestCloudConnection({ ...cloud, fetchImpl, signal });
  signal?.throwIfAborted();
  const relay = await startV2TestCloudRelay({ connection, fetchImpl, signal });
  try {
    const runtime = await startV2MainWindowTestCloudRuntime({ action, relay, bun, bin, hostStateDir, signal });
    const stopRelay = () => { void relay.close().catch(() => {}); };
    runtime.signal.addEventListener("abort", stopRelay, { once: true });
    if (runtime.signal.aborted) {
      await runtime.close().catch(() => {});
      runtime.signal.throwIfAborted();
    }
    return Object.freeze({ ...runtime, select: relay.select, async close() {
      try { await runtime.close(); } finally { await relay.close(); }
    } });
  } catch (error) {
    await relay.close().catch(() => {});
    throw error;
  }
}
