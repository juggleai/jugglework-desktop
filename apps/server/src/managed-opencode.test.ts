import { access, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

import { createManagedOpencodeServer, OPENCODE_V2_CANDIDATE_VERSION } from "./managed-opencode.js";

async function writeFakeOpencode(root: string, behavior: "ready" | "unready" | "invalid"): Promise<string> {
  const path = join(root, `fake-opencode-${behavior}.mjs`);
  await writeFile(path, [
    "#!/usr/bin/env bun",
    "import { appendFileSync } from 'node:fs';",
    "const logPath = process.env.JUGGLEWORK_MANAGED_TEST_LOG;",
    "const append = (line) => { if (logPath) appendFileSync(logPath, `${line}\\n`); };",
    "process.on('SIGTERM', () => { append('SIGTERM'); process.exit(0); });",
    behavior === "ready"
      ? "console.log('opencode server listening on http://127.0.0.1:43210');"
      : behavior === "invalid"
        ? "console.log('opencode server listening without a URL');"
        : "append('STARTED');",
    "setInterval(() => undefined, 1000);",
  ].join("\n"));
  await chmod(path, 0o755);
  return path;
}

async function logLines(path: string): Promise<string[]> {
  const content = await readFile(path, "utf8").catch(() => "");
  return content.split("\n").filter(Boolean);
}

describe("managed OpenCode lifecycle", () => {
  test("starts, exposes a redacted execution snapshot, and closes idempotently", async () => {
    const root = await mkdtemp(join(tmpdir(), "jugglework-managed-opencode-"));
    const logPath = join(root, "managed.log");
    try {
      const bin = await writeFakeOpencode(root, "ready");
      const managed = await createManagedOpencodeServer({
        bin,
        cwd: root,
        env: {
          JUGGLEWORK_MANAGED_TEST_LOG: logPath,
          JUGGLEWORK_SERVER_TOKEN: "server-secret",
          JUGGLEWORK_VISIBLE_SETTING: "visible",
        },
      });

      expect(managed.url).toBe("http://127.0.0.1:43210");
      expect(managed.isAlive()).toBe(true);
      expect(managed.execution).toMatchObject({
        command: bin,
        cwd: root,
        args: ["serve", "--hostname", "127.0.0.1", "--port", expect.any(String), "--cors", "*"],
      });
      expect(managed.execution.env).toContainEqual({
        name: "JUGGLEWORK_VISIBLE_SETTING",
        value: "visible",
        redacted: false,
      });
      expect(managed.execution.env).toContainEqual({
        name: "JUGGLEWORK_SERVER_TOKEN",
        value: "<redacted>",
        redacted: true,
      });
      const serialized = JSON.stringify(managed.execution);
      expect(serialized).not.toContain("server-secret");
      expect(serialized).not.toContain(managed.username);
      expect(serialized).not.toContain(managed.password);

      const firstClose = managed.close();
      const secondClose = managed.close();
      expect(secondClose).toBe(firstClose);
      await Promise.all([firstClose, secondClose]);
      await expect(managed.close()).resolves.toBeUndefined();
      expect(managed.isAlive()).toBe(false);
      expect((await logLines(logPath)).filter((line) => line === "SIGTERM")).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("handles a split ready line and drains output after startup", async () => {
    const root = await mkdtemp(join(tmpdir(), "jugglework-output-"));
    const file = join(root, "noisy-engine");
    let managed: Awaited<ReturnType<typeof createManagedOpencodeServer>> | undefined;
    try {
      await writeFile(file, [
        "#!/usr/bin/env bun",
        "import { writeFileSync } from 'node:fs';",
        "process.stdout.write('opencode server list');",
        "await Bun.sleep(15);",
        "process.stderr.write('startup diagnostic\\n');",
        "process.stdout.write('ening on http://127.0.0.1:43210\\n');",
        "for (const stream of [process.stdout, process.stderr]) {",
        "  await new Promise(resolve => stream.write('x'.repeat(1 << 20), resolve));",
        "}",
        "writeFileSync('drained', 'ok');",
        "setInterval(() => {}, 1000);",
      ].join("\n"), { mode: 0o755 });
      managed = await createManagedOpencodeServer({ bin: file, cwd: root });
      expect(managed.url).toBe("http://127.0.0.1:43210");
      for (let i = 0; i < 200; i++) {
        if ((await logLines(join(root, "drained"))).length) break;
        await Bun.sleep(10);
      }
      expect(await logLines(join(root, "drained"))).toEqual(["ok"]);
    } finally {
      await managed?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  async function expectReadinessFailureClosesChild(
    behavior: "unready" | "invalid",
    message: string,
  ): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "jugglework-managed-opencode-failure-"));
    const logPath = join(root, "managed.log");
    try {
      const bin = await writeFakeOpencode(root, behavior);
      await expect(createManagedOpencodeServer({
        bin,
        cwd: root,
        timeoutMs: 3000,
        env: { JUGGLEWORK_MANAGED_TEST_LOG: logPath },
      })).rejects.toThrow(message);
      expect((await logLines(logPath)).filter((line) => line === "SIGTERM")).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  test.serial("timeout readiness failure closes the child", async () => {
    await expectReadinessFailureClosesChild("unready", "Timeout waiting for OpenCode server");
  });

  test.serial("parse readiness failure closes the child", async () => {
    await expectReadinessFailureClosesChild("invalid", "Failed to parse OpenCode server URL");
  });

  async function withCandidateFixture(
    behavior: "ready" | "wrong-pid" | "wrong-version" | "public" | "reject-credentials",
    run: (bin: string, cwd: string, logPath: string) => Promise<void>,
  ) {
    const cwd = await mkdtemp(join(tmpdir(), "jugglework-candidate-test-"));
    const bin = join(cwd, "candidate");
    const logPath = join(cwd, "candidate.log");
    try {
      await writeFile(bin, [
        "#!/usr/bin/env bun",
        "import { appendFileSync } from 'node:fs';",
        `const behavior = ${JSON.stringify(behavior)};`,
        "const append = (line) => appendFileSync('candidate.log', `${line}\\n`);",
        "append(process.env.HOME);",
        "if (JSON.parse(process.env.OPENCODE_CONFIG_CONTENT).permission['*'] !== 'deny') process.exit(10);",
        "if (JSON.parse(process.env.OPENCODE_CONFIG_CONTENT).policies[0].action !== 'tool.use') process.exit(11);",
        "process.on('SIGTERM', () => { append('SIGTERM'); process.exit(0); });",
        "const port = Number(process.argv[process.argv.indexOf('--port') + 1]);",
        "const server = Bun.serve({ port, hostname: '127.0.0.1', fetch(request) {",
        "  if (new URL(request.url).pathname !== '/api/info') return new Response(null, { status: 404 });",
        "  const expected = `Basic ${Buffer.from(`opencode:${process.env.OPENCODE_PASSWORD}`).toString('base64')}`;",
        "  if (behavior !== 'public' && (behavior === 'reject-credentials' || request.headers.get('authorization') !== expected)) return new Response(null, { status: 401 });",
        `  return Response.json({ version: behavior === 'wrong-version' ? '2.4.6' : ${JSON.stringify(OPENCODE_V2_CANDIDATE_VERSION)}, pid: process.pid + Number(behavior === 'wrong-pid') });`,
        "}});",
        "console.log(`server listening on ${server.url.origin}`);",
      ].join("\n"), { mode: 0o755 });
      await run(bin, cwd, logPath);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }

  test("v2 authenticates the pinned listener and removes isolated state on close", async () => {
    await withCandidateFixture("ready", async (bin, cwd, logPath) => {
      const engine = await createManagedOpencodeServer({ bin, cwd, candidate: {
        version: OPENCODE_V2_CANDIDATE_VERSION, config: { provider: { fixture: { options: { apiKey: "fixture-secret" } } } },
      } });
      const [state] = await logLines(logPath);
      try {
        expect(engine.username).toBe("opencode");
        expect(engine.isAlive()).toBe(true);
        expect(state).not.toBe(process.env.HOME!);
        expect(engine.execution.env).toContainEqual({ name: "OPENCODE_DB", value: join(state!, "candidate.db"), redacted: false });
        expect(JSON.stringify(engine.execution)).not.toContain("fixture-secret");
        expect(JSON.stringify(engine.execution)).not.toContain(engine.password);
      } finally {
        await engine.close();
      }
      expect(engine.isAlive()).toBe(false);
      await expect(access(state!)).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  for (const config of [{ permissions: [] }, { policies: [] }, { agent: {} }, { plugins: [] }, { mcp: {} }]) {
    test(`v2 rejects qualification override for ${Object.keys(config)[0]}`, async () => {
      await expect(createManagedOpencodeServer({ bin: join(tmpdir(), "not-started"), cwd: tmpdir(), candidate: {
        version: OPENCODE_V2_CANDIDATE_VERSION, config,
      } })).rejects.toThrow("only accepts provider and model configuration");
    });
  }

  for (const [behavior, error] of [
    ["wrong-pid", "unexpected engine identity"],
    ["wrong-version", "unexpected engine identity"],
    ["public", "did not reject an unauthenticated request"],
    ["reject-credentials", "readiness authentication failed"],
  ] as const) {
    test(`v2 rejects ${behavior} listeners and removes isolated state`, async () => {
      await withCandidateFixture(behavior, async (bin, cwd, logPath) => {
        await expect(createManagedOpencodeServer({ bin, cwd, candidate: { version: OPENCODE_V2_CANDIDATE_VERSION } }))
          .rejects.toThrow(error);
        const [state, signal] = await logLines(logPath);
        expect(signal).toBe("SIGTERM");
        await expect(access(state!)).rejects.toMatchObject({ code: "ENOENT" });
      });
    });
  }
});
