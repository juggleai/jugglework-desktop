// 仅用于 Electron 自动化验收。实际注册本机工作流路由，使用隔离目录和可复现的模型回答。
import { registerWorkflows } from "../src/workflows/routes.js";
import { matchRoute, type Route } from "../src/routes/registry.js";
import {
  readWorkflowFile,
  resolveWorkflowResultFile,
  writeAtomicFile,
} from "../../desktop/electron/workflow-files.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
const dir = process.argv[2];
assert(dir && dir.includes("jw-ui-"));
process.env.JUGGLEWORK_RUNTIME_DB = join(dir, "runtime.sqlite");
process.env.JUGGLEWORK_WORKFLOW_ROOT = join(dir, "managed");
const input = join(dir, "input.md"),
  output = join(dir, "shared.workflow.json");
writeFileSync(input, "周五上线");
const folder = join(dir, "往期周报");
mkdirSync(folder);
writeFileSync(join(folder, "上周.md"), "上周跟进");
writeFileSync(join(folder, "记录.csv"), "额外记录");
writeFileSync(join(dir, "分工表.csv"), "验收,设计组");
const routes: Route[] = [];
const model = { providerID: "mock", modelID: "demo" };
const ok = (data: unknown) => ({ data, response: { status: 200 } });
const sessions = new Map<string, string>();
let pending: { id: string; sessionID: string; resume: () => void } | undefined;
const empty = { list: async () => ok({ data: [] }) };
const sdk = {
  v2: {
    permission: { request: { list: async () => ok({ location: { directory: dir }, data: [] }) } },
    session: { permission: empty, question: empty },
  },
  question: { list: async () => ok([]) },
  permission: {
    list: async () =>
      ok(
        pending
          ? [{ id: pending.id, sessionID: pending.sessionID, permission: "read", patterns: [input], always: ["*"] }]
          : [],
      ),
    reply: async ({ requestID, reply }: any) => {
      assert(pending && requestID === pending.id && reply === "once");
      pending.resume();
      pending = undefined;
      return ok(true);
    },
  },
  provider: {
    list: async () =>
      ok({
        connected: ["mock"],
        all: [
          {
            id: "mock",
            name: "测试服务商",
            models: {
              demo: {
                id: "demo",
                name: "Demo Chat",
                variants: { high: {}, low: {} },
                capabilities: { input: { image: true, pdf: true } },
              },
              alternate: { id: "alternate", name: "Alternate Chat" },
              image: { id: "image", name: "仅生成图片", capabilities: { output: { image: true } } },
            },
          },
        ],
      }),
  },
  app: { agents: async () => ok([]) },
  session: {
    abort: async ({ sessionID }: { sessionID: string }) => ok(sessions.has(sessionID)),
    messages: async ({ sessionID }: { sessionID: string }) => ({
      response: new Response(),
      data: sessions.has(sessionID)
        ? []
        : [
            {
              info: { role: "user", id: "user", sessionID },
              parts: [
                {
                  type: "file",
                  id: "part1",
                  filename: "记录.md",
                  url: "data:text/markdown;base64," + Buffer.from("周五发布").toString("base64"),
                },
              ],
            },
            {
              info: { role: "assistant", id: "reply", sessionID, providerID: "mock", modelID: "alternate" },
              parts: [],
            },
          ],
    }),
    list: async () => ok([...sessions.keys()].map((id) => ({ id }))),
    create: async (args: any) => {
      const id = crypto.randomUUID();
      sessions.set(id, args.permission[0].action);
      return ok({ id });
    },
    delete: async () => ok(true),
    prompt: async (args: any) => {
      assert.equal(args.tools, undefined);
      // 由验收脚本控制模型返回时机，观察真实运行中的步骤与跨轮询选择。
      while (existsSync(join(dir, "hold-model"))) await Bun.sleep(40);
      if (existsSync(join(dir, "fail-model"))) throw Error("请求超时");
      if (sessions.get(args.sessionID) === "ask") {
        assert(!args.system.includes("禁止调用工具"));
        await new Promise<void>((resume) => {
          pending = { id: crypto.randomUUID(), sessionID: args.sessionID, resume };
        });
      } else assert(args.system.includes("禁止调用工具"));
      writeFileSync(join(dir, "last-parts.json"), JSON.stringify(args.parts));
      if (existsSync(join(dir, "weekly"))) {
        const second = existsSync(join(dir, "facts"));
        if (!second) writeFileSync(join(dir, "facts"), "");
        else while (existsSync(join(dir, "weekly"))) await Bun.sleep(40);
        return ok({
          info: { id: crypto.randomUUID(), ...args.model, tokens: { total: 21 } },
          parts: [
            {
              type: "text",
              text: second
                ? "## 进展\n\n- 核对了 17 笔退款。\n- 完成 6 个导出测试。\n\n## 风险\n\n- 还有 3 笔退款待银行确认。\n\n## 下周计划\n\n- 下周三安排回归。"
                : "已完成　核对 17 笔退款，完成 6 个导出测试。\n\n待确认　还有 3 笔退款待银行确认。\n\n下周计划　下周三安排回归。",
            },
          ],
        });
      }
      const text = args.system.includes("根据目标设计")
        ? JSON.stringify({
            name: "AI 待办",
            source: "text",
            agents: [{ name: "汇总", prompt: "列出待办", outputName: "待办" }],
            review: false,
            check: false,
          })
        : args.system.includes("当前为节点改写")
          ? JSON.stringify({
              items: [
                { id: "1", reason: "简化", operations: [{ op: "setPrompt", id: "current", prompt: "列出截止时间" }] },
              ],
            })
          : args.system.includes("operations")
            ? JSON.stringify({
                items: [
                  { id: "1", reason: "明确输出", operations: [{ op: "setPrompt", id: "g", prompt: "汇总两端的更新" }] },
                ],
              })
            : "验收结果\n\n[行动清单](<行动 清单.csv>) · [查看摘要](摘要.md) · [会议回放](回放.webm)\n\n[外部视频](https://video.example.test/watch.mp4)";
      return ok({
        info: { id: crypto.randomUUID(), ...args.model, tokens: { total: 17 } },
        parts: [{ type: "text", text }],
      });
    },
  },
};
await registerWorkflows(
  routes,
  { workspaces: [{ id: "local", name: "测试项目", path: dir }] } as any,
  () => sdk as any,
);
const identity = { baseUrl: "", organizationId: "test", userId: "alice", token: "", model };
const scope = JSON.stringify(["", "test", "alice"]);
async function dispatch(request: Request) {
  const url = new URL(request.url);
  url.searchParams.set("scope", scope);
  const route = matchRoute(routes, request.method, url.pathname);
  if (!route) return new Response(null, { status: 404 });
  return route.handler({ request, url, params: route.params } as any);
}
await dispatch(new Request("http://localhost/workflows/scope", { method: "PUT", body: JSON.stringify(identity) }));
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get("origin") && request.headers.get("origin") !== url.origin)
      return new Response(null, { status: 403 });
    if (url.pathname === "/")
      return new Response(
        '<!DOCTYPE html><meta charset="utf-8"><link rel="stylesheet" href="/ui.css"><body style="margin:0"><div id="root" style="height:100vh"></div><script src="/ui.js"></script>',
        { headers: { "content-type": "text/html" } },
      );
    if (["/ui.js", "/ui.css"].includes(url.pathname)) return new Response(Bun.file(join(dir, url.pathname)));
    try {
      if (url.pathname === "/native") {
        const { action, dataBase64, multiple, result } = await request.json();
        if (action === "workflowResult") {
          const path = await resolveWorkflowResultFile({ baseUrl: url.origin, hostToken: "test" }, result, fetch);
          return Response.json({ path });
        }
        if (multiple) return Response.json([action === "dir" ? folder : join(dir, "分工表.csv")]);
        if (action === "share") await writeAtomicFile(output, Buffer.from(dataBase64, "base64"));
        return Response.json(
          action === "pick"
            ? await readWorkflowFile(output)
            : action === "file"
              ? input
              : action === "dir"
                ? dir
                : output,
        );
      }
      return await dispatch(request);
    } catch (e) {
      return Response.json({ message: (e as Error).message }, { status: 400 });
    }
  },
});
console.log(server.url.href);
