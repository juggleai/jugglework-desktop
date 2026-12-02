import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  buildJuggleWorkRuntimeConfig,
  clearHostMarketplaceMcpOverlay,
  keepJuggleWorkRuntimeConfigFileFresh,
  juggleworkRuntimeConfigFilePath,
  writeHostMarketplaceMcpOverlay,
  writeJuggleWorkRuntimeConfigFile,
} from "./jugglework-runtime-config.js";
import { readRuntimeOpencodeConfig, writeRuntimeOpencodeConfig } from "./runtime-opencode-config-store.js";
import type { ServerConfig } from "./types.js";

const roots: string[] = [];
const cleanups: Array<() => void> = [];
let previousDb: string | undefined;

afterEach(async () => {
  while (cleanups.length) cleanups.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
  if (previousDb === undefined) delete process.env.JUGGLEWORK_RUNTIME_DB;
  else process.env.JUGGLEWORK_RUNTIME_DB = previousDb;
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "jugglework-runtime-config-file-"));
  roots.push(root);
  previousDb = process.env.JUGGLEWORK_RUNTIME_DB;
  process.env.JUGGLEWORK_RUNTIME_DB = join(root, "runtime.sqlite");
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    approval: { mode: "auto", timeoutMs: 1000 },
    corsOrigins: ["*"],
    workspaces: [
      { id: "ws_1", name: "Workspace", path: root, preset: "starter", workspaceType: "local" },
    ],
    authorizedRoots: [root],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  return { root, config };
}

async function readConfigFile(config: ServerConfig): Promise<Record<string, unknown>> {
  const raw = await readFile(juggleworkRuntimeConfigFilePath(config), "utf8");
  return JSON.parse(raw) as Record<string, unknown>;
}

describe("jugglework runtime config file", () => {
  test("queued workspace writes wait for the current instance to read its configuration", async () => {
    const { config } = await setup();
    for (const id of ["ws_1", "ws_2"]) {
      await writeRuntimeOpencodeConfig(config, id, (current) => ({
        ...current,
        provider: { [id]: { name: id, models: {} } },
      }));
    }
    let started!: () => void;
    const applying = new Promise<void>((resolve) => { started = resolve; });
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const first = writeJuggleWorkRuntimeConfigFile(config, "ws_1", async () => {
      started();
      await wait;
      expect(Object.keys((await readConfigFile(config)).provider as object)).toEqual(["ws_1"]);
    });
    await applying;
    const second = writeJuggleWorkRuntimeConfigFile(config, "ws_2", async () => {
      expect(Object.keys((await readConfigFile(config)).provider as object)).toEqual(["ws_2"]);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    await Promise.all([first, second]);
  });

  test("writes runtime-DB MCPs and jugglework defaults into the file", async () => {
    const { config } = await setup();
    await writeRuntimeOpencodeConfig(config, "ws_1", (current) => ({
      ...current,
      mcp: { posthog: { type: "remote", url: "https://mcp.posthog.com/mcp", enabled: true } },
    }));

    const path = await writeJuggleWorkRuntimeConfigFile(config, "ws_1");
    expect(path).toBe(juggleworkRuntimeConfigFilePath(config));

    const parsed = await readConfigFile(config);
    const mcp = parsed.mcp as Record<string, Record<string, unknown>>;
    expect(mcp.posthog?.enabled).toBe(true);
    expect(parsed.default_agent).toBe("jugglework");
    expect(parsed.permission).toMatchObject({ glob: "deny" });
    expect(parsed.compaction).toEqual({ prune: true, reserved: 20_000 });
    expect(Array.isArray(parsed.plugin)).toBe(true);
    expect((parsed.plugin as string[]).some((entry) => entry.includes("jugglework-context-overflow"))).toBe(true);
    expect((parsed.plugin as string[]).some((entry) => entry.includes("jugglework-screenshot-history"))).toBe(true);
    expect((parsed.plugin as string[]).some((entry) => entry.includes("jugglework-confirmation-gate"))).toBe(true);
    expect((parsed.plugin as string[]).some((entry) => entry.includes("jugglework-goal"))).toBe(true);
    expect(parsed.agent).toMatchObject({
      jugglework: {
        permission: {
          skill: {
            "customize-opencode": "deny",
            "get-started": "deny",
            "command-creator": "deny",
            "agent-creator": "deny",
            "plugin-creator": "deny",
          },
        },
      },
    });
  });

  test("jugglework prompt has a static search-first Memory Bank section, distinct from ## Memory", async () => {
    const { config } = await setup();
    await writeJuggleWorkRuntimeConfigFile(config, "ws_1");

    const parsed = await readConfigFile(config);
    const agent = parsed.agent as Record<string, { prompt?: string }>;
    const prompt = agent.jugglework?.prompt ?? "";

    // The new Memory Bank section is present and distinct from the existing ## Memory section.
    expect(prompt).toContain("## Memory Bank");
    expect(prompt).toContain("## Memory\n");
    // Search-first (B1): never name tools that do not exist.
    expect(prompt).toContain("search_capabilities");
    expect(prompt).toContain("execute_capability");
    expect(prompt).not.toContain("memory_save");
    expect(prompt).not.toContain("memory_search");
    // No-secrets guidance is the only v0 plaintext-at-rest mitigation.
    expect(prompt).toMatch(/secret|credential|API key|token|PII/i);
  });

  test("jugglework prompt keeps progress visible without placeholder or repeated plan output", async () => {
    const { config } = await setup();
    await writeJuggleWorkRuntimeConfigFile(config, "ws_1");

    const parsed = await readConfigFile(config);
    const agent = parsed.agent as Record<string, { prompt?: string }>;
    const prompt = agent.jugglework?.prompt ?? "";

    expect(prompt).toContain("## Output economy");
    expect(prompt).not.toContain("Do not write narration between tool calls");
    expect(prompt).toContain('placeholder such as "..."');
    expect(prompt).toContain("provide concise progress updates between tool calls");
    expect(prompt).toContain("send only what changed since your last version");
    expect(prompt).toContain("Update that file in place on each iteration");
  });

  test("jugglework prompt keeps the todo list truthful, including when pausing for the user", async () => {
    const { config } = await setup();
    await writeJuggleWorkRuntimeConfigFile(config, "ws_1");

    const parsed = await readConfigFile(config);
    const agent = parsed.agent as Record<string, { prompt?: string }>;
    const prompt = agent.jugglework?.prompt ?? "";

    expect(prompt).toContain("## Task progress");
    expect(prompt).toContain("Mark an item completed as soon as it is done");
    expect(prompt).toContain("Never mark an item completed unless the work is actually done");
    expect(prompt).toContain("leave the unfinished items pending or in progress");
    expect(prompt).toContain("When all the work is finished, update the todo list once more");
    expect(prompt).not.toContain("no item stays pending or in progress");
  });

  test("jugglework prompt requires structured questions for blocking decisions", async () => {
    const { config } = await setup();
    await writeJuggleWorkRuntimeConfigFile(config, "ws_1");

    const parsed = await readConfigFile(config);
    const agent = parsed.agent as Record<string, { prompt?: string }>;
    const prompt = agent.jugglework?.prompt ?? "";

    expect(prompt).toContain("built-in `question` tool");
    expect(prompt).toContain("Never ask a blocking question only in prose");
    expect(prompt).toContain("do not call Bash, editing, delegation, or any other tool except `question`");
    expect(prompt).toContain("end the turn after the question and wait for a new user message");
  });

  test("keepJuggleWorkRuntimeConfigFileFresh rewrites the file on runtime-DB writes", async () => {
    const { config } = await setup();
    await writeJuggleWorkRuntimeConfigFile(config, "ws_1");
    cleanups.push(keepJuggleWorkRuntimeConfigFileFresh(config, "ws_1"));

    await writeRuntimeOpencodeConfig(config, "ws_1", (current) => ({
      ...current,
      mcp: { stripe: { type: "remote", url: "https://mcp.stripe.com", enabled: false } },
    }));

    // The refresh is fire-and-forget; poll briefly for the rewrite.
    let mcp: Record<string, Record<string, unknown>> = {};
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const parsed = await readConfigFile(config);
      mcp = (parsed.mcp ?? {}) as Record<string, Record<string, unknown>>;
      if (mcp.stripe) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(mcp.stripe?.enabled).toBe(false);
  });

  test("writes for other workspaces do not rewrite the primary file", async () => {
    const { config } = await setup();
    await writeJuggleWorkRuntimeConfigFile(config, "ws_1");
    cleanups.push(keepJuggleWorkRuntimeConfigFileFresh(config, "ws_1"));

    await writeRuntimeOpencodeConfig(config, "ws_other", (current) => ({
      ...current,
      mcp: { other: { type: "remote", url: "https://example.com/mcp", enabled: true } },
    }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    const parsed = await readConfigFile(config);
    const mcp = (parsed.mcp ?? {}) as Record<string, Record<string, unknown>>;
    expect(mcp.other).toBeUndefined();
  });

  test("builds byte-stable config for repeated snapshots", async () => {
    const { config } = await setup();
    await writeRuntimeOpencodeConfig(config, "ws_1", (current) => ({
      ...current,
      mcp: { posthog: { type: "remote", url: "https://mcp.posthog.com/mcp" } },
    }));

    const first = await buildJuggleWorkRuntimeConfig(config, "ws_1");
    const second = await buildJuggleWorkRuntimeConfig(config, "ws_1");

    expect(second).toBe(first);
  });

  test("builds byte-stable config for equivalent snapshots with different key order", async () => {
    const { config } = await setup();
    await writeRuntimeOpencodeConfig(config, "ws_1", () => ({
      mcp: {
        zeta: { url: "https://z.example/mcp", type: "remote" },
        alpha: { type: "remote", url: "https://a.example/mcp" },
      },
      provider: {
        zeta: { npm: "@ai-sdk/openai-compatible", name: "Zeta" },
        alpha: { name: "Alpha", npm: "@ai-sdk/openai-compatible" },
      },
    }));
    const first = await buildJuggleWorkRuntimeConfig(config, "ws_1");

    await writeRuntimeOpencodeConfig(config, "ws_1", () => ({
      provider: {
        alpha: { npm: "@ai-sdk/openai-compatible", name: "Alpha" },
        zeta: { name: "Zeta", npm: "@ai-sdk/openai-compatible" },
      },
      mcp: {
        alpha: { url: "https://a.example/mcp", type: "remote" },
        zeta: { type: "remote", url: "https://z.example/mcp" },
      },
    }));
    const second = await buildJuggleWorkRuntimeConfig(config, "ws_1");

    expect(second).toBe(first);
  });

  test("preserves explicit compaction overrides over managed defaults", async () => {
    const { config } = await setup();
    await writeRuntimeOpencodeConfig(config, "ws_1", (current) => ({
      ...current,
      compaction: { auto: false, prune: false, reserved: 30_000 },
    }));

    const parsed = JSON.parse(await buildJuggleWorkRuntimeConfig(config, "ws_1")) as Record<string, unknown>;
    expect(parsed.compaction).toEqual({ auto: false, prune: false, reserved: 30_000 });
  });

  test("adds bounded transport timeouts only to managed providers", async () => {
    const { config } = await setup();
    await writeRuntimeOpencodeConfig(config, "ws_1", () => ({
      provider: {
        lpr_managed: {
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: "https://work.juggle.im/jwork/api/gateway/v1/lpr_managed" },
        },
        ollama: {
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: "http://127.0.0.1:11434/v1" },
        },
      },
    }));

    const parsed = JSON.parse(await buildJuggleWorkRuntimeConfig(config, "ws_1")) as {
      provider: Record<string, { options: Record<string, unknown> }>;
    };
    expect(parsed.provider.lpr_managed?.options).toMatchObject({
      headerTimeout: 90_000,
      chunkTimeout: 330_000,
    });
    expect(parsed.provider.ollama?.options).toEqual({ baseURL: "http://127.0.0.1:11434/v1" });
  });

  test("merges the host Marketplace MCP overlay without mutating workspace runtime config", async () => {
    const { config } = await setup();
    await writeRuntimeOpencodeConfig(config, "ws_1", () => ({
      mcp: { workspace: { type: "remote", url: "https://workspace.example/mcp" } },
    }));
    writeHostMarketplaceMcpOverlay(config, {
      marketplace: { type: "local", command: ["marketplace-mcp"] },
    });
    try {
      const built = JSON.parse(await buildJuggleWorkRuntimeConfig(config, "ws_1")) as {
        mcp: Record<string, Record<string, unknown>>;
      };
      expect(built.mcp).toMatchObject({
        workspace: { url: "https://workspace.example/mcp" },
        marketplace: { command: ["marketplace-mcp"] },
      });
      expect(await readRuntimeOpencodeConfig(config, "ws_1")).toEqual({
        mcp: { workspace: { type: "remote", url: "https://workspace.example/mcp" } },
      });
    } finally {
      clearHostMarketplaceMcpOverlay(config);
    }
  });
});
