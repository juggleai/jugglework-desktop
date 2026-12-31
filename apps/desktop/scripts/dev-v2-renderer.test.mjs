import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("V2 renderer compiles annotated React modules from an isolated working directory", async t => {
  const appRoot = fileURLToPath(new URL("../../app/", import.meta.url));
  const cwd = process.cwd();
  const profile = await mkdtemp(join(tmpdir(), "jw-dev-v2-renderer-"));
  t.after(async () => {
    process.chdir(cwd);
    await rm(profile, { recursive: true, force: true });
  });
  process.chdir(profile);
  const { createServer } = await import("../../app/node_modules/vite/dist/node/index.js");
  const vite = await createServer({
    root: appRoot,
    envFile: false,
    cacheDir: join(profile, "vite"),
    server: { middlewareMode: true, ws: false, watch: null, preTransformRequests: false },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    let compiled = false;
    for (const url of [
      "/src/react-app/design-system/extension-detail-modal.tsx",
      "/src/components/chat/message-list.tsx",
      "/src/components/chat/message-list-provider.tsx",
    ]) {
      const result = await vite.transformRequest(url);
      assert.ok(result?.code, url);
      compiled ||= result.code.includes("compiler-runtime");
    }
    assert.ok(compiled, "React Compiler should remain enabled for annotated components");
  } finally {
    await vite.close();
  }
});
