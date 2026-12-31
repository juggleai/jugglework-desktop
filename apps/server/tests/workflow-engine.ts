// 使用独立 HOME、临时项目和回环模型验证真实引擎权限，不加载用户凭证。
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import { isolatedEnv } from "../../desktop/scripts/real-engine-acceptance.mjs";
import { configureSyntheticProvider } from "../../desktop/scripts/real-engine-acceptance-provider";
import { createManagedOpencodeServer } from "../src/managed-opencode";
import { modelTools } from "../src/workflows/adapters";
import { WorkflowPermissions } from "../src/workflows/permissions";
import { Runtime } from "../src/workflows/runtime";
import { WorkflowStore, migrate } from "../src/workflows/repository";
import { automationSqliteAdapter } from "../src/automation/sqlite";
import { openRuntimeSqliteDatabase } from "../src/runtime-db";
import type { ServerConfig, WorkspaceInfo } from "../src/types";

if (!process.env.REAL_ENGINE_ACCEPTANCE_ROOT) {
  const bin = realpathSync(process.argv[2]);
  const root = realpathSync(mkdtempSync(join(tmpdir(), "jw-wf-engine-")));
  try {
    for (const dir of [
      "home",
      "appData",
      "config",
      "cache",
      "state",
      "tmp",
      "workspace",
      "opencode",
      "data",
      "empty-ca",
    ])
      mkdirSync(join(root, dir));
    writeFileSync(join(root, "empty-ca.pem"), "");
    writeFileSync(join(root, "models.json"), "{}");
    const child = Bun.spawn([process.execPath, import.meta.path], {
      cwd: root,
      env: { ...isolatedEnv(root), REAL_ENGINE_BIN: bin, JUGGLEWORK_WORKFLOW_ROOT: join(root, "runs") },
      stdout: "inherit",
      stderr: "inherit",
    });
    assert.equal(await child.exited, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
} else {
  const dir = join(process.env.REAL_ENGINE_ACCEPTANCE_ROOT, "workspace");
  const target = join(dir, "example.txt");
  writeFileSync(target, "LOCAL_WORKFLOW_CANARY");
  let reads = 0;
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as any;
      const tool = body.messages.find((m: any) => m.role === "tool");
      if (tool && JSON.stringify(tool).includes("LOCAL_WORKFLOW_CANARY")) reads++;
      const delta = tool
        ? { content: "已读取" }
        : {
            tool_calls: [
              {
                index: 0,
                id: "call_file",
                type: "function",
                function: { name: "read", arguments: JSON.stringify({ filePath: target }) },
              },
            ],
          };
      const chunk = (delta: object, finish_reason: string | null = null) =>
        "data: " +
        JSON.stringify({
          id: "chatcmpl-wf",
          object: "chat.completion.chunk",
          created: 1,
          model: "synthetic",
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        "\n\n";
      return new Response(
        chunk({ role: "assistant", content: "" }) +
          chunk(delta) +
          chunk({}, tool ? "stop" : "tool_calls") +
          "data: [DONE]\n\n",
        { headers: { "Content-Type": "text/event-stream" } },
      );
    },
  });
  await configureSyntheticProvider(provider.port!);
  const configFile = process.env.OPENCODE_CONFIG!;
  const cfg = JSON.parse(readFileSync(configFile, "utf8"));
  cfg.provider.fixture.models.synthetic.toolcall = true;
  cfg.permission = { "*": "ask" };
  writeFileSync(configFile, JSON.stringify(cfg));
  const engine = await createManagedOpencodeServer({ bin: process.env.REAL_ENGINE_BIN, cwd: dir, timeoutMs: 15000 });
  const db = automationSqliteAdapter(await openRuntimeSqliteDatabase(process.env.JUGGLEWORK_RUNTIME_DB!));
  migrate(db);
  const store = new WorkflowStore(db, "fixture");
  const ws = { id: "fixture", path: dir, name: "示例项目" } as WorkspaceInfo;
  const config = { workspaces: [ws] } as ServerConfig;
  const client = createOpencodeClient({
    baseUrl: engine.url,
    directory: dir,
    headers: { Authorization: "Basic " + Buffer.from(engine.username + ":" + engine.password).toString("base64") },
  });
  const tools = modelTools(
    () => [ws],
    () => client,
    () => ({ providerID: "fixture", modelID: "synthetic" }),
  );
  const permissions = new WorkflowPermissions(store, config, () => client);
  const runtime = new Runtime(store, tools, permissions);
  try {
    const w = store.create(
      JSON.parse(
        readFileSync(
          new URL("../../../openspec/changes/add-desktop-workflows/contracts/minutes.workflow.json", import.meta.url),
          "utf8",
        ),
      ).definition,
    );
    const file = join(dir, "input.md");
    writeFileSync(file, "请读取示例文件");
    w.binding = { project: ws.id, folder: dir, file, filename: "report.md", toolMode: "ask" };
    store.save(w);
    const wait = async (id: string, answered = false) => {
      for (let i = 0; i < 130; i++) {
        const r = store.detail(id);
        if (!["running", "queued"].includes(r.state) && !(answered && r.state === "waiting_permission")) return r;
        await Bun.sleep(100);
      }
      throw Error("运行超时");
    };
    for (const mode of ["reject", "ask", "full"] as const) {
      const current = store.get(w.id);
      current.binding.toolMode = mode === "reject" ? "ask" : mode;
      store.save(current);
      const active = await runtime.activate(w.id, current.revision, undefined, mode === "full");
      const run = await runtime.start(w.id, { mode: "formal", version: active.active!.version, requestId: mode });
      let r = await wait(run.id);
      if (mode !== "full") {
        assert.equal(r.state, "waiting_permission", r.error);
        assert.equal(reads, 0);
        assert.equal(r.permission?.action, "read");
        assert.equal(r.permission?.reusable, true);
        permissions.answer(r.id, r.permission!.id, r.revision, mode === "reject" ? "reject" : "once");
        r = await wait(run.id, true);
        if (mode === "reject") {
          assert.equal(r.state, "needs_retry");
          assert.equal(reads, 0);
          assert.match(r.error!, /拒绝/);
          console.log("PASS reject", r.state);
          continue;
        }
      }
      assert.equal(r.state, "succeeded", r.error);
      assert.equal(reads, mode === "ask" ? 1 : 2);
      assert.equal(r.attempts.find((a) => a.id === "g")?.decisions?.[0].decision, mode === "ask" ? "once" : "full");
      console.log("PASS", mode, r.state);
    }
  } finally {
    await runtime.close();
    db.close();
    await engine.close();
    await provider.stop(true);
  }
}
