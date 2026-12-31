import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "./server.js";
import {
  importSessionPins,
  MAX_SESSION_PINS_PER_WORKSPACE,
  normalizeSessionPinId,
  readSessionPins,
  SessionPinLimitError,
  setSessionPinned,
} from "./session-pins.js";
import type { ServerConfig } from "./types.js";

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];
const previousRuntimeDb = process.env.JUGGLEWORK_RUNTIME_DB;

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
  if (previousRuntimeDb === undefined) delete process.env.JUGGLEWORK_RUNTIME_DB;
  else process.env.JUGGLEWORK_RUNTIME_DB = previousRuntimeDb;
});

async function createWorkspaceRoot() {
  const root = await mkdtemp(join(tmpdir(), "jugglework-session-pins-"));
  roots.push(root);
  process.env.JUGGLEWORK_RUNTIME_DB = join(root, "runtime.sqlite");
  return root;
}

function configFor(workspaceRoot: string): ServerConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    approval: { mode: "auto", timeoutMs: 1000 },
    corsOrigins: ["*"],
    workspaces: [{ id: "ws_1", name: "Workspace", path: workspaceRoot, preset: "starter", workspaceType: "local" }],
    authorizedRoots: [workspaceRoot],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
}

const headers = { Authorization: "Bearer owt_test_token", "Content-Type": "application/json" };

describe("session pins", () => {
  test("pins newest first, keeps the original time on re-pin, and unpins idempotently", async () => {
    const config = configFor(await createWorkspaceRoot());
    await setSessionPinned(config, "ws_1", "ses_a", true, 1_000);
    await setSessionPinned(config, "ws_1", "ses_b", true, 2_000);
    await setSessionPinned(config, "ws_1", "ses_a", true, 3_000);
    expect((await readSessionPins(config, "ws_1")).pins).toEqual([
      { sessionId: "ses_b", pinnedAt: 2_000 },
      { sessionId: "ses_a", pinnedAt: 1_000 },
    ]);

    await setSessionPinned(config, "ws_1", "ses_a", false);
    await setSessionPinned(config, "ws_1", "ses_a", false);
    expect((await readSessionPins(config, "ws_1")).pins).toEqual([{ sessionId: "ses_b", pinnedAt: 2_000 }]);
    expect((await readSessionPins(config, "ws_other")).pins).toEqual([]);
  });

  test("imports old pins in order without overwriting existing ones", async () => {
    const config = configFor(await createWorkspaceRoot());
    await setSessionPinned(config, "ws_1", "ses_b", true, 50);
    const result = await importSessionPins(config, "ws_1", ["ses_a", "ses_b", "ses_c"], 100);
    expect(result.pins).toEqual([
      { sessionId: "ses_c", pinnedAt: 101 },
      { sessionId: "ses_a", pinnedAt: 100 },
      { sessionId: "ses_b", pinnedAt: 50 },
    ]);
  });

  test("rejects pins beyond the per-workspace limit", async () => {
    const config = configFor(await createWorkspaceRoot());
    await importSessionPins(
      config,
      "ws_1",
      Array.from({ length: MAX_SESSION_PINS_PER_WORKSPACE }, (_, index) => `ses_${index}`),
    );
    await expect(setSessionPinned(config, "ws_1", "ses_extra", true)).rejects.toBeInstanceOf(SessionPinLimitError);
    // Re-pinning an existing pin at the limit still succeeds.
    await setSessionPinned(config, "ws_1", "ses_0", true);
  });

  test("normalizes session IDs", () => {
    expect(normalizeSessionPinId("  ses_a ")).toBe("ses_a");
    expect(normalizeSessionPinId("")).toBe("");
    expect(normalizeSessionPinId("bad\nid")).toBe("");
    expect(normalizeSessionPinId("x".repeat(257))).toBe("");
    expect(normalizeSessionPinId(42)).toBe("");
  });

  test("HTTP routes pin, list, unpin, import and emit sidebar events", async () => {
    const root = await createWorkspaceRoot();
    const server = await startServer(configFor(root));
    stops.push(() => server.stop());
    const base = `http://127.0.0.1:${server.port}/workspace/ws_1`;

    const pinned = await fetch(`${base}/session-pins/ses_a`, { method: "PUT", headers });
    expect(pinned.status).toBe(200);
    expect((await pinned.json()).pins.map((pin: { sessionId: string }) => pin.sessionId)).toEqual(["ses_a"]);

    await fetch(`${base}/session-pins/ses_b`, { method: "PUT", headers });

    // Invalid entries are dropped before the workspace session lookup, so an
    // import with nothing usable succeeds without touching OpenCode.
    const imported = await fetch(`${base}/session-pins/import`, {
      method: "POST",
      headers,
      body: JSON.stringify({ sessionIds: [7, "", "bad\nid"] }),
    });
    expect(imported.status).toBe(200);
    expect((await imported.json()).pins.map((pin: { sessionId: string }) => pin.sessionId).sort()).toEqual(["ses_a", "ses_b"]);

    const unpinned = await fetch(`${base}/session-pins/ses_a`, { method: "DELETE", headers });
    expect(unpinned.status).toBe(200);
    const listed = await fetch(`${base}/session-pins`, { headers });
    expect((await listed.json()).pins.map((pin: { sessionId: string }) => pin.sessionId)).toEqual(["ses_b"]);

    const events = await (await fetch(`${base}/session-groups/events`, { headers })).json();
    expect(events.items.map((event: { action: string }) => event.action)).toEqual(["pinned", "pinned", "pinned", "unpinned"]);

    const badImport = await fetch(`${base}/session-pins/import`, { method: "POST", headers, body: JSON.stringify({}) });
    expect(badImport.status).toBe(400);
  });
});
