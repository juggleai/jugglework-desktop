import { proposeSessionWorkflow, sessionCandidate, saveSessionCandidate } from "./session-candidates.js";
import { WorkflowPermissions } from "./permissions.js";
import { writeMcpWorkspaceToolPolicy } from "../mcp-workspace-tool-policy.js";
import { collectCopies, pasteMaterial, previewMaterial } from "./materials.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  projectBinding,
  decodeWorkflow,
  encodeWorkflow,
  validateDefinition,
  connectSteps,
  strictJSON,
  type Step,
} from "@jugglework/types/workflows";
import { openRuntimeSqliteDatabase } from "../runtime-db.js";
import { automationSqliteAdapter } from "../automation/sqlite.js";
import { WorkflowStore, migrate } from "./repository.js";
import { Runtime } from "./runtime.js";
import { WorkflowSync } from "./sync.js";
import { occurrence } from "./schedule.js";
import { generateWorkflow, Proposals } from "./proposals.js";
import { readPulls, releaseOutput, type Tools } from "./adapters.js";
import { checkedResultFile, collectResultFiles, readResultFile } from "./result-files.js";
import { resultFile, dates } from "./files.js";

const template = (name: string) =>
  decodeWorkflow(
    fs.readFileSync(
      new URL(
        "../../../../openspec/changes/add-desktop-workflows/contracts/" + name + ".workflow.json",
        import.meta.url,
      ),
    ),
  );
const model = { providerID: "example", modelID: "test" };
async function fixture(fn: (r: Runtime, s: WorkflowStore, tools: Tools, dir: string) => Promise<void>) {
  const dir = fs.mkdtempSync(join(tmpdir(), "jw-workflow-"));
  const prior = process.env.JUGGLEWORK_WORKFLOW_ROOT;
  process.env.JUGGLEWORK_WORKFLOW_ROOT = join(dir, "managed");
  const db = automationSqliteAdapter(await openRuntimeSqliteDatabase(join(dir, "runtime.sqlite")));
  migrate(db);
  const store = new WorkflowStore(db, "one");
  let sessionNumber = 0;
  const tools: Tools = {
    openSession: async () => ({ id: "session-" + ++sessionNumber, project: "local" }),
    rewind: async () => {},
    release: async () => {},
    catalog: async () => ({ projects: [], models: [model], defaultModel: model, agents: [] }),
    infer: async () => ({ messageID: "reply", text: "# 测试结果", model, tokens: 12 }),
    pulls: async () => [],
  };
  const runtime = new Runtime(store, tools);
  try {
    await fn(runtime, store, tools, dir);
  } finally {
    await runtime.close();
    db.close();
    if (prior) process.env.JUGGLEWORK_WORKFLOW_ROOT = prior;
    else delete process.env.JUGGLEWORK_WORKFLOW_ROOT;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
async function wait(store: WorkflowStore, id: string) {
  for (let i = 0; i < 200; i++) {
    const r = store.detail(id);
    if (!["running", "queued"].includes(r.state)) return r;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error("运行未结束");
}
function minutes(store: WorkflowStore, dir: string) {
  const w = store.create(template("minutes"));
  const file = join(dir, "input.md");
  fs.writeFileSync(file, "周五发布");
  w.binding = { file, folder: dir, filename: "结果.md" };
  store.save(w);
  return w;
}
test("严格解析统一文件，拒绝大小写别名、重复键、额外资源和平台错接", () => {
  for (const name of ["release", "minutes"]) {
    const d = template(name),
      raw = encodeWorkflow(d);
    assert.deepEqual(decodeWorkflow(Buffer.from(raw)), d);
    assert.throws(() => strictJSON('{"name":1,"n\\u0061me":2}'));
    assert.throws(() => validateDefinition({ ...d, schedule: {} }));
    assert.throws(() => validateDefinition({ ...d, Name: "额外字段" }));
    assert.throws(() => validateDefinition({ ...d, nodes: [...d.nodes, d.nodes[0]] }));
    assert.throws(() => decodeWorkflow(Buffer.from(raw.replace('"name":"', '"name":"\\ud800'))));
    d.edges[0].in = "ios";
    assert.throws(() => validateDefinition(d));
  }
  assert.equal(dates(Date.parse("2026-12-21T09:00:00+08:00"), "Asia/Shanghai").range[0], "2026-12-13T16:00:00.000Z");
});
test("正式、重复、测试各自隔离，清理保护原件、成果和目录链接", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir);
    await runtime.activate(w.id, 1);
    const request = { mode: "formal" as const, version: 1, requestId: "start" };
    const r = await wait(s, (await runtime.start(w.id, request)).id);
    assert.equal(r.state, "succeeded", r.error);
    assert.equal(r.attempts.find((a) => a.id === "g")?.tokens, 12);
    assert.equal((await runtime.start(w.id, request)).id, r.id);
    const next = await wait(s, (await runtime.start(w.id, { ...request, requestId: "new" })).id);
    assert.notEqual(next.folder, r.folder);
    assert.notEqual(next.target, r.target);
    const trial = await wait(
      s,
      (await runtime.start(w.id, { mode: "trial", draftRevision: 1, requestId: "trial" })).id,
    );
    assert.equal(trial.receipt, undefined);
    assert.equal(s.overview(w).lastSuccess?.id, next.id);
    const link = join(r.folder, "bad");
    fs.symlinkSync(dir, link);
    await assert.rejects(runtime.clean(r.id));
    assert.equal(s.detail(r.id).cleanup, "failed");
    fs.unlinkSync(link);
    await runtime.clean(r.id);
    assert.throws(() => s.detail(r.id));
    assert.equal(fs.existsSync(r.folder), false);
    assert.equal(fs.readFileSync(r.target!, "utf8"), "# 测试结果");
    assert.ok(fs.existsSync(w.binding.file!));
    fs.writeFileSync(next.target!, "其他内容");
    assert.equal(resultFile(next).status, "文件已变更");
    assert.throws(() => new WorkflowStore(s.db, "other").get(w.id));
  }));
test("并行读取失败只续跑失败分支，空集不调用模型", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = s.create(template("release"));
    w.binding = { android: "org/a", ios: "Org/A", folder: dir, filename: "简报.md" };
    s.save(w);
    await assert.rejects(runtime.activate(w.id, 1), /分别配置/);
    w.binding.ios = "org/i";
    s.save(w);
    let count = 0,
      failed = false;
    tools.pulls = async (repo, range, signal, probe) => {
      if (!probe && repo === "org/a") count++;
      if (!probe && repo === "org/i" && !failed) {
        failed = true;
        throw Error("读取失败");
      }
      return [];
    };
    tools.infer = async () => {
      throw Error("不应调用");
    };
    await runtime.activate(w.id, 1);
    const r = await wait(s, (await runtime.start(w.id, { mode: "formal", version: 1, requestId: "pr" })).id);
    assert.equal(r.state, "needs_retry");
    await assert.rejects(runtime.clean(r.id));
    await runtime.action(r.id, "retry", r.revision);
    const next = await wait(s, r.id);
    assert.equal(next.state, "succeeded", next.error);
    assert.equal(count, 1);
    assert.equal(next.preview?.text, "本期没有合并记录");
  }));
test("确认目标重名返回重新确认，等待期间不允许再次启动", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir),
      d = w.definition;
    d.nodes.splice(-1, 0, { id: "review", kind: "review", name: "确认", rules: { expiresHours: 24 } });
    d.edges = connectSteps(d.nodes);
    s.save(w);
    await runtime.activate(w.id, 1);
    const input = { mode: "formal" as const, requestId: "a", version: 1 };
    const r = await wait(s, (await runtime.start(w.id, input)).id);
    assert.equal(r.state, "waiting_review");
    assert.equal((await runtime.start(w.id, { ...input, requestId: "b" })).id, r.id);
    fs.mkdirSync(join(r.target!, ".."), { recursive: true });
    fs.writeFileSync(r.target!, "原有");
    await runtime.action(r.id, "confirm", r.revision, "确认版");
    const next = await wait(s, r.id);
    assert.equal(next.state, "waiting_review");
    assert.notEqual(next.target, r.target);
    await runtime.action(r.id, "confirm", next.revision, "确认版");
    const saved = await wait(s, r.id);
    assert.equal(saved.state, "succeeded", saved.error);
    assert.equal(fs.readFileSync(r.target!, "utf8"), "原有");
  }));
test("改写仅发送当前提示和指令，拒绝过期建议和越界变更", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir);
    const p = new Proposals(s, tools);
    const args = {
      scope: "node" as const,
      intent: "edit" as const,
      nodeIds: ["g"],
      instruction: "简洁",
      baseRevision: 1,
    };
    const q = await p.prepare(w, args);
    assert.deepEqual(Object.keys(q.payload as object), ["prompt", "instruction"]);
    tools.infer = async () => ({
      model,
      text: JSON.stringify({
        items: [{ id: "1", reason: "精简", operations: [{ op: "setPrompt", id: "current", prompt: "列出待办" }] }],
      }),
    });
    await p.generate(w, q.proposalId, new AbortController().signal);
    const d = p.preview(w, q.proposalId, ["1"], "列出负责人");
    assert.equal((d.nodes[2] as Extract<Step, { kind: "agent" }>).prompt, "列出负责人");
    w.revision++;
    s.save(w);
    assert.throws(() => p.preview(w, q.proposalId, ["1"]));
  }));
test("同步回执丢失后保留后继，仅上传定义，新设备只恢复草稿", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir),
      auth = { baseUrl: "https://example.com", token: "test", organizationId: "o", userId: "u" };
    w.binding.defaultModel = model;
    w.binding.isolated = { g: true };
    w.binding.materials = { g: [{ kind: "file", path: w.binding.file! }] };
    s.save(w);
    assert.doesNotMatch(encodeWorkflow(w.definition), /materials|input\.md|isolated|sessionID|defaultModel|providerID/);
    await runtime.activate(w.id, 1);
    let version = 0;
    let data: unknown;
    let calls = 0;
    const fake = (async (url: string, init: RequestInit) => {
      if (url.includes("?"))
        return Response.json({ items: version ? [{ id: w.id, revision: String(version) }] : [], nextCursor: null });
      if (init.method === "PUT") {
        calls++;
        data = JSON.parse(String(init.body));
        assert.deepEqual(Object.keys(data as object), ["name", "nodes", "edges"]);
        assert.doesNotMatch(JSON.stringify(data), /materials|input\.md|isolated|sessionID|defaultModel|providerID/);
        version++;
        if (version === 1) throw Error("lost response");
      }
      return Response.json(
        { id: w.id, revision: String(version), definition: data },
        { headers: { "X-Workflow-Format": "jugglework.workflow/v1", ETag: JSON.stringify(String(version)) } },
      );
    }) as unknown as typeof fetch;
    const sync = new WorkflowSync(s, auth, new AbortController().signal, fake);
    await sync.refresh();
    const b = s.get(w.id);
    b.definition.name = "第二版";
    s.save(b);
    await runtime.activate(w.id, 1);
    await sync.refresh();
    assert.equal(calls, 2);
    assert.equal(s.get(w.id).baseline?.revision, "2");
    assert.equal(s.get(w.id).pending, undefined);
    const restored = new WorkflowStore(s.db, "restored");
    await new WorkflowSync(restored, auth, new AbortController().signal, fake).refresh();
    assert.equal(restored.get(w.id).definition.name, "第二版");
    assert.equal(restored.get(w.id).active, undefined);
    assert.deepEqual(restored.get(w.id).binding, {});
  }));

test("夏令时跳过缺失时间，重复小时只取第一次", () => {
  const s = {
    kind: "calendar" as const,
    version: 1 as const,
    timezone: "America/New_York",
    frequency: "daily" as const,
    localTime: "02:30",
  };
  assert.equal(occurrence(s, Date.parse("2026-03-08T05:00:00Z")), Date.parse("2026-03-09T06:30:00Z"));
  assert.equal(
    occurrence({ ...s, localTime: "01:30" }, Date.parse("2026-11-01T05:30:00Z")),
    Date.parse("2026-11-02T06:30:00Z"),
  );
});
test("过期时刻只消费一次，清空历史不重新触发", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir);
    w.binding.schedule = { kind: "once", version: 1, timezone: "UTC", localDate: "2099-01-01", localTime: "08:00" };
    s.save(w);
    const active = await runtime.activate(w.id, 1);
    active.active!.binding.schedule = {
      kind: "once",
      version: 1,
      timezone: "UTC",
      localDate: "2026-01-01",
      localTime: "08:00",
    };
    active.nextAt = Date.parse("2026-01-01T08:00:00Z");
    s.save(active);
    await runtime.tick();
    const r = s.history(w.id)[0];
    assert.equal(r.state, "skipped");
    await runtime.clean(r.id);
    await runtime.tick();
    assert.equal(s.history(w.id).length, 0);
    assert.equal(s.get(w.id).consumed, active.nextAt);
  }));
test("来源错误直接暂停，不允许改写真实链接", () => {
  const source = {
    repoId: "org/android",
    number: 5,
    title: "修复",
    summary: "",
    mergedAt: "2026-01-01",
    url: "https://github.com/org/android/pull/5",
  };
  const produce = (p: string) =>
    releaseOutput(
      JSON.stringify({ sections: [{ text: "修复", platforms: [p], sourceIds: ["org/android#5"] }] }),
      { "org/android#5": source },
      "org/android",
    );
  assert.match(produce("android").text, /github.com/);
  assert.throws(() => produce("ios"), /来源与平台/);
});
test("两个 AI 步骤保留连线输入，格式错误时仅修正一次", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir),
      d = w.definition;
    d.nodes.splice(-1, 0, { ...d.nodes[2], id: "next" });
    d.edges = connectSteps(d.nodes);
    s.save(w);
    await runtime.activate(w.id, 1);
    const payloads: unknown[] = [];
    tools.infer = async (m, sys, payload) => {
      payloads.push(payload);
      return { model, messageID: "m" + payloads.length, text: payloads.length === 1 ? "" : "第一步结果" };
    };
    const r = await wait(s, (await runtime.start(w.id, { mode: "formal", version: 1, requestId: "second" })).id);
    assert.equal(r.state, "succeeded", r.error);
    assert.deepEqual(payloads, [{ text: "周五发布" }, { text: "周五发布" }, { text: "第一步结果" }]);
  }));
test("局部编排拒绝不连续选区与修改外部节点", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir),
      d = w.definition;
    d.nodes.splice(-1, 0, { ...d.nodes[2], id: "next" });
    d.edges = connectSteps(d.nodes);
    s.save(w);
    const p = new Proposals(s, tools);
    const q = {
      scope: "segment" as const,
      intent: "edit" as const,
      baseRevision: 1,
      nodeIds: ["f", "next"],
      instruction: "处理",
    };
    await assert.rejects(p.prepare(w, q), /补选/);
    const prepared = await p.prepare(w, { ...q, nodeIds: ["g", "next"] });
    tools.infer = async () => ({
      model,
      text: JSON.stringify({
        items: [{ id: "1", reason: "改名", operations: [{ op: "rename", id: "s", name: "不应写入" }] }],
      }),
    });
    await p.generate(w, prepared.proposalId, new AbortController().signal);
    assert.throws(() => p.preview(w, prepared.proposalId, ["1"]), /范围/);
    assert.equal(s.get(w.id).definition.nodes[0].name, "开始");
  }));

function sequence(s: WorkflowStore, dir: string, ...ids: string[]) {
  const w = minutes(s, dir);
  const d = w.definition;
  const first = d.nodes[2];
  if (first.kind !== "agent") throw Error("缺少 AI 步骤");
  for (const id of ids) d.nodes.splice(-1, 0, { ...first, id, prompt: id });
  d.edges = connectSteps(d.nodes);
  s.save(w);
  return w;
}

test("串行步骤跨模型复用主会话，独立步骤只通过连线传递输出，再次运行、试跑和单步均隔离", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = sequence(s, dir, "solo", "reviewer", "finish");
    const fixed = { providerID: "local", modelID: "flow" };
    w.binding.defaultModel = fixed;
    w.binding.isolated = { solo: true };
    w.models.reviewer = model;
    s.save(w);
    tools.catalog = async () => ({ models: [model, fixed], projects: [], agents: [], defaultModel: model });
    const calls: { id?: string; model: string; input: unknown }[] = [];
    const removed: string[] = [];
    tools.release = async (session) => {
      removed.push(session.id);
    };
    tools.infer = async (m, _, input, _signal, _assistant, _project, session) => {
      calls.push({ id: session?.id, model: m.modelID, input });
      return { model: m, text: "输出" + calls.length, messageID: "m" + calls.length };
    };
    await runtime.activate(w.id, 1);
    const run = async (requestId: string) =>
      wait(s, (await runtime.start(w.id, { mode: "formal", version: 1, requestId })).id);
    const a = await run("a");
    assert.equal(a.state, "succeeded", a.error);
    const main = a.sessions!.main!.id;
    assert.notEqual(calls[1].id, main);
    assert.deepEqual(
      calls.map((c) => c.id),
      [main, calls[1].id, main, main],
    );
    assert.deepEqual(removed, [calls[1].id]);
    assert.deepEqual(
      calls.map((c) => c.model),
      ["flow", "flow", "test", "flow"],
    );
    assert.deepEqual(calls[2].input, { text: "输出2" });
    assert.deepEqual(
      a.attempts.filter((x) => x.model).map((x) => x.context),
      ["shared", "independent", "shared", "shared"],
    );
    assert.equal((await run("a")).id, a.id);
    assert.equal(calls.length, 4);
    const b = await run("b");
    const trial = await wait(
      s,
      (await runtime.start(w.id, { mode: "trial", draftRevision: 1, requestId: "trial" })).id,
    );
    const step = await wait(
      s,
      (await runtime.start(w.id, { mode: "step", nodeId: "reviewer", draftRevision: 1, requestId: "step" })).id,
    );
    assert.equal(step.attempts[0].context, "independent");
    assert.equal(
      new Set([main, b.sessions!.main!.id, trial.sessions!.main!.id, step.sessions!.independent!.id]).size,
      4,
    );
    await runtime.clean(a.id);
    assert.equal(removed.at(-1), main);
    assert.ok(!removed.includes(b.sessions!.main!.id));
    assert.ok(!JSON.stringify(s.history(w.id)).includes(b.sessions!.main!.id));
  }));

test("失败回退至最后成功消息，重启后仍使用原会话、原模型和原对话范围", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = sequence(s, dir, "second");
    await runtime.activate(w.id, 1);
    let count = 0;
    const checkpoints: string[] = [];
    tools.rewind = async (session) => {
      checkpoints.push(session.id + ":" + session.checkpoint);
    };
    tools.infer = async (m, _sys, _input, _signal, _assistant, _project, session) => {
      count++;
      assert.equal(m.modelID, "test");
      assert.equal(session?.id, "session-1");
      return { model: m, text: count === 1 || count === 4 ? "成功" : "", messageID: "m" + count };
    };
    const failed = await wait(s, (await runtime.start(w.id, { mode: "formal", version: 1, requestId: "failed" })).id);
    assert.equal(failed.state, "needs_retry");
    assert.equal(failed.sessions?.main?.pending, true);
    const updated = s.get(w.id);
    const other = { providerID: "example", modelID: "other" };
    updated.models.second = other;
    updated.binding.isolated = { second: true };
    s.save(updated);
    tools.catalog = async () => ({ projects: [], agents: [], models: [model, other], defaultModel: other });
    await runtime.activate(w.id, 1);
    await runtime.close();
    const resumed = new Runtime(s, tools);
    try {
      await resumed.tick(true);
      await resumed.action(failed.id, "retry", failed.revision);
      const result = await wait(s, failed.id);
      assert.equal(result.state, "succeeded", result.error);
      assert.equal(count, 4);
      assert.deepEqual(checkpoints, ["session-1:m1", "session-1:m1"]);
      assert.equal(result.sessions?.main?.checkpoint, "m4");
      assert.equal(result.sessions?.main?.pending, undefined);
    } finally {
      await resumed.close();
    }
  }));

test("对话清理失败时保留历史与文件，再清理只删除剩余会话", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = sequence(s, dir, "solo");
    w.binding.isolated = { solo: true };
    s.save(w);
    await runtime.activate(w.id, 1);
    const r = await wait(s, (await runtime.start(w.id, { mode: "formal", version: 1, requestId: "clean" })).id);
    const ids: string[] = [];
    tools.release = async (session) => {
      ids.push(session.id);
      if (ids.length === 2) throw Error("连接断开");
    };
    await assert.rejects(runtime.clean(r.id), /断开/);
    assert.equal(s.detail(r.id).cleanup, "failed");
    assert.ok(fs.existsSync(r.folder));
    await runtime.clean(r.id);
    assert.deepEqual(ids, [r.sessions!.independent!.id, r.sessions!.main!.id, r.sessions!.main!.id]);
    assert.ok(fs.existsSync(r.target!));
    assert.ok(!fs.existsSync(r.folder));
  }));

test("恢复运行默认值后清除草稿提示，保留真实的设置和任务差异", () =>
  fixture(async (runtime, store, _tools, dir) => {
    const { id } = minutes(store, dir);
    await runtime.activate(id, 1);
    const flow = store.get(id);
    const agent = flow.definition.nodes.find((n) => n.kind === "agent")!;
    const changed = () => store.overview(flow).hasDraftChanges;
    flow.revision++;
    flow.positions = { [agent.id]: { x: 100, y: 200 } };
    assert.equal(changed(), false);
    flow.binding.schedule = null;
    assert.equal(changed(), false);
    flow.binding.assistants = { [agent.id]: "writer" };
    assert.equal(changed(), true);
    flow.binding.assistants[agent.id] = "";
    assert.equal(changed(), false);
    flow.binding.ask = false;
    flow.binding.text = "";
    flow.binding.toolMode = "off";
    assert.equal(changed(), false);
    flow.binding.toolMode = "ask";
    assert.equal(changed(), true);
    flow.binding.toolMode = "off";
    const prompt = agent.prompt;
    agent.prompt += "保留原文";
    assert.equal(changed(), true);
    agent.prompt = prompt;
    assert.equal(changed(), false);
  }));

test("未确认扩大对话范围的旧计划暂停，不触发模型请求", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = sequence(s, dir, "next");
    w.binding.schedule = { kind: "once", version: 1, timezone: "UTC", localDate: "2099-01-01", localTime: "08:00" };
    s.save(w);
    const old = await runtime.activate(w.id, 1);
    delete old.active!.sharedConversation;
    old.nextAt = Date.now() - 1000;
    s.save(old);
    const r = await runtime.start(w.id, { mode: "formal", version: 1, requestId: "due" }, old.nextAt);
    assert.equal(r.state, "skipped");
    assert.match(r.error!, /共享对话/);
    assert.ok(s.get(w.id).paused);
    assert.deepEqual(s.detail(r.id).sessions, {});
  }));

test("项目绑定互相隔离，临时覆盖不改变映射，重复请求优先返回原结果", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir);
    const home = { ...w.binding, text: "私有材料", project: "a", defaultModel: model };
    const b = projectBinding(home, "b", true);
    assert.equal(b.text, undefined);
    assert.equal(b.file, undefined);
    assert.equal(b.folder, undefined);
    assert.equal(b.defaultModel, model);
    w.binding = projectBinding({ ...b, text: "另一个项目" }, "a", true);
    assert.equal(w.binding.file, home.file);
    assert.equal(projectBinding(w.binding, "b").text, "另一个项目");
    s.save(w);
    tools.catalog = async () => ({
      projects: [
        { id: "a", name: "A", path: dir },
        { id: "b", name: "B", path: dir },
      ],
      models: [model],
      defaultModel: model,
      agents: [],
    });
    await runtime.activate(w.id, 1);
    const input = { requestId: "one", version: 1, mode: "formal" as const };
    await assert.rejects(runtime.start(w.id, { ...input, inputs: { project: "b" } }), /文件/);
    const r = await wait(s, (await runtime.start(w.id, input)).id);
    assert.equal(r.state, "succeeded", r.error);
    assert.equal(r.snapshot.binding.projects, undefined);
    assert.equal(r.snapshot.binding.text, undefined);
    assert.equal((await runtime.start(w.id, { ...input, bindingRevision: 0 })).id, r.id);
    assert.equal(s.history(w.id).length, 1);
  }));

test("只读 PR 逐页合并去重，跳过未合并与区间外记录，拒绝权限错误和缺失字段", async () => {
  const original = globalThis.fetch;
  const signal = new AbortController().signal;
  const range: [string, string] = ["2026-01-01", "2026-02-01"];
  const row = { title: "提交", number: 1, merged_at: "2026-01-03", updated_at: "2026-01-05", body: null };
  let page = 0;
  try {
    globalThis.fetch = (async (url: string, options: RequestInit) => {
      assert.equal(options.redirect, "error");
      assert.equal(options.method ?? "GET", "GET");
      assert.equal(
        url,
        "https://api.github.com/repos/owner/app/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=" +
          ++page,
      );
      return page === 1
        ? Response.json([row, { ...row, number: 3, merged_at: null }], {
            headers: { link: '<https://example.invalid>; rel="next"' },
          })
        : Response.json([row, { ...row, number: 2 }, { ...row, number: 4, merged_at: range[1] }]);
    }) as unknown as typeof fetch;
    assert.deepEqual(
      (await readPulls("owner/app", range, signal)).map((r) => r.number),
      [1, 2],
    );
    globalThis.fetch = (async () => new Response(null, { status: 403 })) as unknown as typeof fetch;
    await assert.rejects(readPulls("owner/app", range, signal), /授权/);
    globalThis.fetch = (async () => Response.json([{ ...row, merged_at: undefined }])) as unknown as typeof fetch;
    await assert.rejects(readPulls("owner/app", range, signal), /不完整/);
  } finally {
    globalThis.fetch = original;
  }
});

test("失败后原材料改变禁止续跑，旧运行晚完成不会挤掉新成果，过期与清理中断可恢复", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir);
    await runtime.activate(w.id, 1);
    const infer = tools.infer;
    tools.infer = async () => {
      throw Error("请求超时");
    };
    const start = async (requestId: string) =>
      wait(s, (await runtime.start(w.id, { mode: "formal", version: 1, requestId })).id);
    const old = await start("old");
    assert.equal(old.state, "needs_retry");
    fs.writeFileSync(w.binding.file!, "周六发布");
    await assert.rejects(runtime.action(old.id, "retry", old.revision), /文件已变化/);
    tools.infer = infer;
    const latest = await start("new");
    assert.equal(latest.state, "succeeded");
    fs.writeFileSync(w.binding.file!, "周五发布");
    await runtime.action(old.id, "retry", old.revision);
    const done = await wait(s, old.id);
    assert.equal(done.state, "succeeded");
    assert.notEqual(done.target, latest.target);
    assert.equal(s.overview(s.get(w.id)).lastSuccess?.id, latest.id);
    done.end = Date.now() - 31 * 86400000;
    s.record(done);
    await runtime.tick();
    assert.equal(s.detail(done.id).cleanup, "reclaimed");
    assert(!fs.existsSync(done.folder));
    assert(fs.existsSync(done.target!));
    assert(!s.detail(done.id).attempts.some((a) => a.input || a.output));
    latest.cleanup = "deleting";
    s.record(latest);
    await runtime.tick(true);
    assert.equal(s.detail(latest.id).cleanup, "failed");
    await runtime.clean(latest.id);
    assert(fs.existsSync(latest.target!));
  }));

test("待确认时计划跳过，重启后到期禁止写入，补跑仍使用原时刻", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir),
      d = w.definition;
    d.nodes.splice(-1, 0, { kind: "review", id: "review", name: "保存前确认", rules: { expiresHours: 24 } });
    d.edges = connectSteps(d.nodes);
    w.binding.schedule = {
      version: 1,
      kind: "interval",
      timezone: "UTC",
      anchorLocalDate: "2020-01-01",
      anchorLocalTime: "00:00",
      unit: "hour",
      every: 1,
    };
    s.save(w);
    await runtime.activate(w.id, 1);
    const input = { mode: "formal" as const, version: 1, requestId: "waiting" };
    const r = await wait(s, (await runtime.start(w.id, input)).id);
    assert.equal(r.state, "waiting_review");
    const due = Date.now() - 2000;
    const skipped = await runtime.start(w.id, { ...input, requestId: "plan" }, due);
    assert.equal(skipped.state, "skipped");
    await assert.rejects(runtime.clean(r.id));
    r.reviewAt = Date.now() - 86400001;
    s.record(r);
    await runtime.tick(true);
    assert.equal(s.detail(r.id).state, "expired");
    await assert.rejects(runtime.action(r.id, "confirm", r.revision, "迟到"));
    assert(!fs.existsSync(r.target!));
    const updated = s.get(w.id);
    updated.binding.schedule!.timezone = "Asia/Shanghai";
    s.save(updated);
    await runtime.activate(w.id, updated.revision);
    const next = await wait(
      s,
      (await runtime.start(w.id, { ...input, version: 2, requestId: "catchup", catchupId: skipped.id })).id,
    );
    assert.equal(next.zone, "UTC");
    assert.equal(next.scheduled, due);
    assert.equal(next.version, 2);
    assert.equal(next.trigger, "catchup");
    await runtime.action(next.id, "cancel", next.revision);
    assert.equal(s.detail(next.id).state, "stopped");
  }));

test("确认未写入后只重做保存步骤，旧输出不能代替文件回执", () =>
  fixture(async (runtime, s, _tools, dir) => {
    const w = minutes(s, dir);
    await runtime.activate(w.id, 1);
    const r = await wait(s, (await runtime.start(w.id, { mode: "formal", version: 1, requestId: "missing" })).id);
    const { target, digest } = r.receipt!;
    fs.unlinkSync(target);
    r.intent = { target, digest, temp: join(dir, ".jw-1.tmp") };
    delete r.receipt;
    delete r.end;
    r.state = "verifying_delivery";
    s.record(r);
    const pending = s.detail(r.id);
    await assert.rejects(runtime.action(r.id, "verified", pending.revision), /未找到目标文件/);
    await runtime.action(r.id, "not-written", pending.revision);
    const saved = await wait(s, r.id);
    assert.equal(saved.state, "succeeded");
    assert.equal(saved.receipt?.target, target);
    assert.equal(fs.readFileSync(target, "utf8"), r.preview!.text);
    assert.equal(saved.attempts.length, r.attempts.length + 1);
    assert.equal(saved.attempts.at(-1)?.id, r.attempts.at(-1)?.id);
  }));

test("在途请求停止时不启动交付，重启有意图无回执必须核对，文件变化不可确认为成功", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir);
    await runtime.activate(w.id, 1);
    let started!: () => void;
    const ready = new Promise<void>((ok) => {
      started = ok;
    });
    const infer = tools.infer;
    tools.infer = async (_m, _system, _input, signal) => {
      started();
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    };
    const input = { mode: "formal" as const, version: 1, requestId: "stop" };
    const job = await runtime.start(w.id, input);
    await ready;
    await runtime.action(job.id, "cancel", s.detail(job.id).revision);
    assert.equal(s.detail(job.id).state, "stopped");
    assert(!fs.existsSync(job.target!));
    tools.infer = infer;
    const r = await wait(s, (await runtime.start(w.id, { ...input, requestId: "verify" })).id);
    const receipt = r.receipt!;
    r.intent = { digest: receipt.digest, target: receipt.target, temp: join(receipt.target, "..", ".jw-1.tmp") };
    delete r.receipt;
    r.state = "stopping";
    delete r.end;
    s.record(r);
    await runtime.tick(true);
    const pending = s.detail(r.id);
    assert.equal(pending.state, "verifying_delivery");
    fs.writeFileSync(receipt.target, "变更");
    await assert.rejects(runtime.action(r.id, "verified", pending.revision), /不一致/);
    await assert.rejects(runtime.action(r.id, "not-written", pending.revision));
    fs.writeFileSync(receipt.target, r.preview!.text);
    fs.linkSync(receipt.target, r.intent.temp);
    await runtime.action(r.id, "verified", pending.revision);
    assert.equal(s.detail(r.id).state, "succeeded");
    assert.equal(fs.existsSync(r.intent.temp), false);
    assert.equal(fs.readFileSync(receipt.target, "utf8"), r.preview!.text);
    // 恢复前若有人用独立文件替代临时链接，即使内容相同也不能误删。
    r.state = "running";
    r.receipt = receipt;
    fs.writeFileSync(r.intent.temp, r.preview!.text);
    s.record(r);
    await runtime.tick(true);
    assert.equal(s.detail(r.id).state, "succeeded");
    assert.equal(fs.readFileSync(r.intent.temp, "utf8"), r.preview!.text);
    // 旧版本的成功记录仍可能保留写入意图，清理历史同样不能删除替换后的文件。
    const legacy = s.detail(r.id);
    legacy.intent = r.intent;
    s.record(legacy);
    await runtime.clean(r.id);
    assert.equal(fs.readFileSync(r.intent.temp, "utf8"), r.preview!.text);
    assert.equal(fs.readFileSync(receipt.target, "utf8"), r.preview!.text);
  }));

test("优化建议校验依赖互斥、模型变化、恶意字段、取消和无建议，禁止回传本机凭据", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = sequence(s, dir, "next"),
      p = new Proposals(s, tools);
    const request = {
      baseRevision: w.revision,
      scope: "workflow" as const,
      intent: "optimize" as const,
      nodeIds: [],
      instruction: "",
    };
    const q = await p.prepare(w, request);
    const signal = new AbortController().signal;
    const suggestion = (id: string, node: string) => ({
      id,
      reason: "精简",
      operations: [{ op: "setPrompt", id: node, prompt: "按时间列出" }],
    });
    const answer = (items: unknown[]) => {
      tools.infer = async () => ({ model, text: JSON.stringify({ items }) });
    };
    answer([]);
    assert.deepEqual(await p.generate(w, q.proposalId, signal), []);
    answer([{ ...suggestion("1", "g"), tool: "unexpected" }]);
    await assert.rejects(p.generate(w, q.proposalId, signal), /格式/);
    answer([
      suggestion("1", "g"),
      { ...suggestion("2", "next"), depends: ["1"] },
      { ...suggestion("3", "next"), conflicts: ["1"] },
    ]);
    await p.generate(w, q.proposalId, signal);
    assert.throws(() => p.preview(w, q.proposalId, ["2"]), /依赖/);
    assert.throws(() => p.preview(w, q.proposalId, ["1", "3"]), /冲突/);
    const next = p.preview(w, q.proposalId, ["1", "2"]);
    assert.deepEqual(next.edges, w.definition.edges);
    assert.deepEqual(
      next.nodes.map((n) => n.rules),
      w.definition.nodes.map((n) => n.rules),
    );
    tools.preferred = () => ({ ...model, modelID: "new" });
    assert.throws(() => p.preview(w, q.proposalId, ["1"]), /模型/);
    p.discard(q.proposalId);
    assert.throws(() => p.preview(w, q.proposalId, ["1"]));
    await assert.rejects(p.prepare(w, { ...request, intent: "edit", instruction: "password = sensitive" }), /凭据/);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(generateWorkflow(tools, "整理任务", model, controller.signal), /abort/i);
  }));

test("修复只针对失败的格式尝试，修改草稿、清理或放弃后拒绝应用，保留原失败原因", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir);
    await runtime.activate(w.id, 1);
    tools.infer = async () => ({ model, messageID: "e", text: "" });
    const r = await wait(s, (await runtime.start(w.id, { mode: "formal", version: 1, requestId: "format" })).id);
    const a = r.attempts.at(-1)!;
    const p = new Proposals(s, tools);
    const request = {
      scope: "workflow" as const,
      intent: "repair" as const,
      nodeIds: [],
      baseRevision: w.revision,
      instruction: "",
      source: { runId: r.id, runRevision: r.revision, nodeId: a.id, attempt: a.n },
    };
    const q = await p.prepare(w, request);
    assert.doesNotMatch(JSON.stringify(q.payload), /周五发布|input.md|providerID/);
    const other = structuredClone(w);
    other.definition.nodes[2].name = "不同要求";
    await assert.rejects(p.prepare(other, request), /版本不同/);
    await runtime.action(r.id, "dismiss", r.revision);
    assert.match(s.detail(r.id).error!, /格式/);
    assert.throws(() => p.preview(w, q.proposalId, ["1"]), /故障已更新/);
    await runtime.clean(r.id);
    await assert.rejects(p.prepare(w, request));
  }));

test("修订未变沿用原条件重发，详情缺失不隐式创建，远端删除保留未决交付", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir);
    w.definition.nodes.splice(-1, 0, { kind: "review", name: "确认", id: "review", rules: { expiresHours: 24 } });
    w.definition.edges = connectSteps(w.definition.nodes);
    s.save(w);
    await runtime.activate(w.id, 1);
    const r = await wait(s, (await runtime.start(w.id, { mode: "formal", version: 1, requestId: "pending" })).id);
    const local = s.get(w.id);
    local.baseline = { definition: { ...w.definition, name: "旧版" }, revision: "9007199254740993" };
    local.sending = w.definition;
    s.save(local);
    let status = 404;
    const calls: string[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      if (url.includes("?")) return Response.json({ items: [], nextCursor: null });
      const update = init.method === "PUT";
      if (update) calls.push(new Headers(init.headers).get("If-Match")!);
      const revision = update ? "9007199254740994" : "9007199254740993";
      return status === 200
        ? Response.json(
            { id: w.id, revision, definition: local.baseline!.definition },
            { headers: { "X-Workflow-Format": "jugglework.workflow/v1", ETag: JSON.stringify(revision) } },
          )
        : new Response(null, { status });
    }) as unknown as typeof fetch;
    const sync = new WorkflowSync(
      s,
      { token: "test", baseUrl: "https://example.invalid", userId: "alice", organizationId: "org" },
      new AbortController().signal,
      fake,
    );
    await sync.refresh();
    assert.equal(calls.length, 0);
    status = 200;
    await sync.refresh();
    assert.deepEqual(calls, ['"9007199254740993"']);
    status = 410;
    await sync.refresh();
    assert(s.get(w.id).remoteDeleted);
    assert.equal(s.detail(r.id).state, "waiting_review");
    await runtime.action(r.id, "cancel", r.revision);
    assert.equal(s.detail(r.id).state, "stopped");
    await assert.rejects(runtime.start(w.id, { mode: "formal", version: 1, requestId: "now" }));
  }));

test("默认提供方变更拒绝旧预览，暂停自动运行，确认新版后恢复", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir);
    w.binding.schedule = { kind: "once", version: 1, timezone: "UTC", localDate: "2099-01-01", localTime: "08:00" };
    s.save(w);
    await runtime.activate(w.id, 1, { g: model });
    const next = { ...model, providerID: "next" };
    tools.catalog = async () => ({ projects: [], models: [next], defaultModel: next, agents: [] });
    const input = { mode: "formal" as const, version: 1, requestId: "prior" };
    await assert.rejects(runtime.start(w.id, { ...input, models: { g: model } }), /模型已变化/);
    const skipped = await runtime.start(w.id, input, Date.now() - 1000);
    assert.equal(skipped.state, "skipped");
    assert.match(skipped.error!, /提供方/);
    assert.ok(s.get(w.id).paused);
    const updated = await runtime.activate(w.id, 1, { g: next });
    assert.equal(updated.paused, false);
    assert.equal(updated.providers?.g, next.providerID);
  }));

test("旧服务不支持同步时保留本机队列，删除尚未上传的草稿不误创建远端", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir);
    await runtime.activate(w.id, 1);
    const calls: string[] = [];
    const fake = (async (_url: string, init: RequestInit) => {
      calls.push(init.method ?? "GET");
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch;
    const sync = new WorkflowSync(
      s,
      { baseUrl: "https://example.invalid", organizationId: "org", token: "test", userId: "alice" },
      new AbortController().signal,
      fake,
    );
    await sync.refresh();
    assert.equal(sync.available, false);
    assert.ok(s.get(w.id).pending);
    const r = await wait(s, (await runtime.start(w.id, { mode: "formal", requestId: "offline", version: 1 })).id);
    assert.equal(r.state, "succeeded");
    const local = s.get(w.id);
    local.deleted = true;
    delete local.pending;
    s.save(local);
    await sync.refresh();
    assert.deepEqual(calls, ["GET", "GET"]);
    assert.equal(s.detail(r.id).workflowId, w.id);
    await runtime.clean(r.id);
    assert.ok(fs.existsSync(r.target!));
    assert.throws(() => s.get(w.id), /不存在/);
    assert.equal(s.db.get("SELECT 1 FROM workflow_version WHERE id=?", [w.id]) == null, true);
  }));

test("局部新增步骤只重连选区边界，保留原始来源及人工确认", () =>
  fixture(async (_runtime, s, tools) => {
    const d = template("release");
    d.nodes.splice(-1, 0, { id: "review", kind: "review", name: "交付确认", rules: { expiresHours: 24 } });
    d.edges = connectSteps(d.nodes);
    const w = s.create(d),
      p = new Proposals(s, tools);
    const req = {
      intent: "edit" as const,
      scope: "segment" as const,
      nodeIds: ["a", "i", "g"],
      baseRevision: w.revision,
      instruction: "追加润色",
    };
    await assert.rejects(p.prepare(w, { ...req, nodeIds: ["i", "g"] }), /补选/);
    const q = await p.prepare(w, req);
    assert.doesNotMatch(JSON.stringify(q.payload), /交付确认/);
    const node = { ...d.nodes.find((n) => n.id === "g")!, id: "polish", name: "润色" };
    tools.infer = async () => ({
      model,
      text: JSON.stringify({
        items: [
          {
            id: "1",
            reason: "润色",
            operations: [
              { op: "insert", node },
              { op: "connect", edge: { from: "g", out: "document", to: "polish", in: "document" } },
            ],
          },
        ],
      }),
    });
    await p.generate(w, q.proposalId, new AbortController().signal);
    const result = p.preview(w, q.proposalId, ["1"]);
    assert.ok(result.edges.some((e) => e.from === "polish" && e.to === "review"));
    assert.deepEqual(
      result.nodes.filter((n) => n.kind !== "agent"),
      d.nodes.filter((n) => n.kind !== "agent"),
    );
    assert.ok(w.definition.edges.some((e) => e.from === "g" && e.to === "review"));
  }));

test("节点材料按运行冻结，跨步骤去重范围独立，失败重试不读取新内容，清理保留原文件", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = sequence(s, dir, "solo");
    const folder = join(dir, "周报");
    fs.mkdirSync(folder);
    const file = join(folder, "上周.md");
    fs.writeFileSync(file, "第一版");
    fs.writeFileSync(join(folder, ".hidden.md"), "隐藏");
    fs.symlinkSync(file, join(folder, "link.md"));
    const temp = join(dir, "补充.csv");
    fs.writeFileSync(temp, "临时");
    w.binding.materials = {
      g: [
        { kind: "folder", path: folder },
        { kind: "file", path: file },
      ],
      solo: [{ kind: "file", path: temp }],
    };
    w.binding.isolated = { solo: true };
    s.save(w);
    const inputs: string[][] = [];
    tools.infer = async (m, system, input, signal, a, p, session, materials) => {
      inputs.push(materials!.map((f) => f.text!));
      if (inputs.length === 1) throw Error("模拟断开");
      return { messageID: "ok", text: "已整理", model: m };
    };
    await runtime.activate(w.id, 1);
    const run = async (requestId: string) =>
      wait(s, (await runtime.start(w.id, { mode: "formal", version: 1, requestId })).id);
    const first = await run("1");
    assert.equal(first.state, "needs_retry", first.error);
    fs.writeFileSync(file, "第二版");
    fs.writeFileSync(join(folder, "今天.md"), "新增");
    await runtime.action(first.id, "retry", first.revision);
    const done = await wait(s, first.id);
    assert.equal(done.state, "succeeded", done.error);
    assert.deepEqual(inputs, [["第一版"], ["第一版"], ["临时"]]);
    assert.doesNotMatch(JSON.stringify(done), /第一版|隐藏|link\.md/);
    assert.equal((await run("2")).state, "succeeded");
    assert.deepEqual(inputs[3].sort(), ["第二版", "新增"].sort());
    const latest = await wait(
      s,
      (
        await runtime.start(w.id, {
          mode: "formal",
          version: 1,
          requestId: "3",
          materials: { g: [{ kind: "file", path: temp }] },
        })
      ).id,
    );
    assert.equal(latest.state, "succeeded");
    assert.deepEqual(inputs.slice(-2), [["临时"], []]);
    assert.deepEqual(s.get(w.id).active?.binding.materials, w.binding.materials);
    await runtime.clean(first.id);
    assert.equal(fs.existsSync(first.folder), false);
    assert.equal(fs.readFileSync(file, "utf8"), "第二版");
    assert.ok(fs.existsSync(done.target!));
  }));

test("剪贴板副本按主体隔离，图片按模型校验，样本测试不携带真实材料，删除历史后默认副本仍可用", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir);
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+X2fFOAAAAABJRU5ErkJggg==";
    const ref = pasteMaterial(s.scope, "截图.png", png);
    assert.throws(() => previewMaterial("other", ref), /找不到/);
    w.binding.materials = { g: [ref] };
    s.save(w);
    await assert.rejects(runtime.activate(w.id, 1), /不支持图片/);
    const seen: string[][] = [];
    tools.infer = async (m, sys, i, sig, a, p, session, files) => {
      seen.push(files!.map((f) => f.url!));
      return { model: m, text: "完成", messageID: "ok" };
    };
    const trial = await wait(
      s,
      (await runtime.start(w.id, { requestId: "sample", mode: "trial", draftRevision: 1 })).id,
    );
    assert.equal(trial.state, "succeeded", trial.error);
    assert.deepEqual(seen, [[]]);
    tools.catalog = async () => ({
      projects: [],
      models: [model],
      defaultModel: model,
      agents: [],
      inputs: [{ ...model, image: true, pdf: false }],
    });
    await runtime.activate(w.id, 1);
    const first = await wait(s, (await runtime.start(w.id, { requestId: "img", mode: "formal", version: 1 })).id);
    assert.equal(first.state, "succeeded", first.error);
    assert.deepEqual(seen[1], ["data:image/png;base64," + png]);
    assert.doesNotMatch(encodeWorkflow(w.definition), /截图|materials|base64/);
    await runtime.clean(first.id, true);
    assert.equal(s.detail(first.id).snapshot.materialFiles, undefined);
    if (ref.kind !== "paste") throw Error("缺少本机副本");
    collectCopies(s, new Set([ref.id]));
    assert.equal(previewMaterial(s.scope, ref, undefined, true).url, seen[1][0]);
  }));

test("文件夹过滤排除越界和隐藏文件，失效材料暂停计划，拒绝超限与不受支持的材料", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = minutes(s, dir);
    const folder = join(dir, "参考");
    fs.mkdirSync(folder);
    fs.mkdirSync(join(folder, "历史"));
    const ref = { kind: "folder" as const, path: folder };
    const file = join(folder, "历史", "事项.md");
    fs.writeFileSync(file, "跟进");
    assert.equal(previewMaterial(s.scope, { kind: "file", path: folder }, undefined, false, true).ref.kind, "folder");
    assert.throws(() => previewMaterial(s.scope, ref), /没有符合条件/);
    assert.equal(previewMaterial(s.scope, { ...ref, recursive: true }).files.length, 1);
    fs.writeFileSync(join(folder, "表格.csv"), "条目");
    fs.writeFileSync(join(folder, "可执行.exe"), "binary");
    assert.equal(previewMaterial(s.scope, ref).files.length, 1);
    assert.deepEqual(
      previewMaterial(s.scope, { ...ref, filter: "markdown", recursive: true }).files.map((f) => f.name),
      ["参考/历史/事项.md"],
    );
    assert.throws(() => previewMaterial(s.scope, { kind: "file", path: join(folder, "可执行.exe") }), /请选择/);
    assert.throws(() => previewMaterial(s.scope, { kind: "file", path: w.binding.file }, folder), /项目内/);
    assert.throws(
      () => previewMaterial(s.scope, { kind: "file", path: join(dir, "managed", "input.md") }),
      /执行目录外/,
    );
    fs.writeFileSync(file, Buffer.alloc(129 * 1024, 65));
    assert.throws(() => previewMaterial(s.scope, { ...ref, recursive: true }), /128 KiB/);
    w.binding.materials = { g: [ref] };
    w.binding.schedule = {
      version: 1,
      kind: "interval",
      unit: "hour",
      every: 1,
      timezone: "UTC",
      anchorLocalDate: "2026-01-01",
      anchorLocalTime: "09:00",
    };
    s.save(w);
    await runtime.activate(w.id, 1);
    fs.unlinkSync(join(folder, "表格.csv"));
    const row = await runtime.start(w.id, { version: 1, requestId: "scheduled", mode: "formal" }, Date.now());
    assert.equal(row.state, "skipped");
    assert.match(row.error!, /没有符合条件的文件/);
    assert.equal(s.get(w.id).paused, true);
  }));

test("PDF、累计上下文预算及快照被修改时禁止继续发送", () =>
  fixture(async (runtime, s, tools, dir) => {
    const w = sequence(s, dir, "second");
    const pdf = join(dir, "资料.pdf");
    fs.writeFileSync(pdf, "%PDF-1.7\n%%EOF");
    w.binding.materials = { g: [{ kind: "file", path: pdf }] };
    s.save(w);
    await assert.rejects(runtime.activate(w.id, 1), /不支持 PDF/);
    tools.catalog = async () => ({
      projects: [],
      models: [model],
      agents: [],
      defaultModel: model,
      inputs: [{ ...model, image: true, pdf: true, context: 8100 }],
    });
    w.binding.materials.second = [{ kind: "file", path: pdf }];
    s.save(w);
    await assert.rejects(runtime.activate(w.id, 1), /上下文预算/);
    w.binding.isolated = { second: true };
    s.save(w);
    await runtime.activate(w.id, 1);
    let calls = 0;
    tools.infer = async (_m, _s, _i, _sig, _a, _p, _session, materials) => {
      calls++;
      assert.match(materials![0].url!, /^data:application\/pdf;base64,/);
      throw Error("模拟超时");
    };
    const row = await wait(s, (await runtime.start(w.id, { mode: "formal", requestId: "pdf", version: 1 })).id);
    assert.match(row.error!, /模拟超时/);
    fs.writeFileSync(join(row.folder, "materials", "g.json"), "[]");
    await assert.rejects(runtime.action(row.id, "retry", row.revision), /快照已变化/);
    assert.equal(calls, 1);
  }));

/** 在独立数据库中驱动真实权限解析、审批、运行和重试，模拟引擎等待回复。 */
async function permissionFixture(
  fn: (data: {
    runtime: Runtime;
    store: WorkflowStore;
    w: ReturnType<typeof minutes>;
    request: { action: string; resources: string[]; save: string[] };
    replies: string[];
    config: import("../types.js").ServerConfig;
    start: () => Promise<ReturnType<WorkflowStore["detail"]>>;
  }) => Promise<void>,
) {
  await fixture(async (_, store, tools, dir) => {
    const prior = process.env.JUGGLEWORK_RUNTIME_DB;
    process.env.JUGGLEWORK_RUNTIME_DB = join(dir, "policies.sqlite");
    const w = minutes(store, dir);
    const project = { id: "local", name: "测试项目", path: dir };
    const config = { workspaces: [project] } as import("../types.js").ServerConfig;
    w.binding = { ...w.binding, project: "local", toolMode: "ask" };
    store.save(w);
    const request = { action: "read", resources: ["report.txt"], save: ["*"] };
    const replies: string[] = [];
    let sessionID = "",
      id = "",
      finish: () => void;
    const ok = (data: unknown) => ({ data });
    const client = {
      session: { list: async () => ok([{ id: sessionID }, { id: "unrelated" }]) },
      permission: {
        list: async () => ok([{ id: "other", sessionID: "unrelated", permission: "edit", patterns: ["other"] }]),
      },
      question: { list: async () => ok([]) },
      v2: {
        permission: {
          request: {
            list: async () => ok({ location: { directory: dir }, data: id ? [{ ...request, id, sessionID }] : [] }),
          },
        },
        session: {
          permission: {
            list: async () => ok({ data: id ? [{ ...request, id, sessionID }] : [] }),
            reply: async (args: any) => {
              assert.equal(args.sessionID, sessionID);
              assert.equal(args.requestID, id);
              replies.push(args.reply);
              id = "";
              finish();
              return ok(true);
            },
          },
          question: { list: async () => ok({ data: [] }) },
        },
      },
    };
    tools.catalog = async () => ({ projects: [project], models: [model], defaultModel: model, agents: [] });
    tools.infer = async (m, system, input, signal, assistant, project, session, materials, enabled) => {
      if (enabled) {
        sessionID = session!.id;
        id = crypto.randomUUID();
        await new Promise<void>((resolve, reject) => {
          finish = resolve;
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      return { messageID: "msg", text: "完成", model };
    };
    const permissions = new WorkflowPermissions(store, config, () => client as any);
    const runtime = new Runtime(store, tools, permissions);
    const start = async () =>
      wait(
        store,
        (
          await runtime.start(w.id, {
            mode: "formal",
            version: store.get(w.id).active!.version,
            requestId: crypto.randomUUID(),
          })
        ).id,
      );
    try {
      await runtime.activate(w.id, 1);
      await fn({ runtime, store, w, request, replies, config, start });
    } finally {
      await runtime.close();
      if (prior) process.env.JUGGLEWORK_RUNTIME_DB = prior;
      else delete process.env.JUGGLEWORK_RUNTIME_DB;
    }
  });
}
async function afterReply(store: WorkflowStore, id: string) {
  for (let i = 0; i < 300; i++) {
    const r = store.detail(id);
    if (!["running", "waiting_permission", "queued"].includes(r.state)) return r;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error("授权未完成");
}
test("按需授权只允许精确范围，等待时禁止清理和并发，重试与新运行隔离", () =>
  permissionFixture(async ({ runtime, store, w, start, request, replies }) => {
    const r = await start();
    assert.equal(r.state, "waiting_permission");
    assert.equal(store.activity()[0].request, r.permission!.id);
    assert.equal((await start()).id, r.id);
    await assert.rejects(runtime.clean(r.id, false));
    const answer = runtime.permissions!.answer.bind(runtime.permissions);
    assert.throws(() => answer(r.id, "stale", r.revision, "once"));
    assert.throws(() => answer(r.id, r.permission!.id, r.revision - 1, "once"));
    answer(r.id, r.permission!.id, r.revision, "run");
    assert.throws(() => answer(r.id, r.permission!.id, r.revision, "once"));
    assert.equal((await afterReply(store, r.id)).state, "succeeded");
    assert.equal(store.get(w.id).grants, undefined);
    const next = await start();
    assert.equal(next.state, "waiting_permission");
    answer(next.id, next.permission!.id, next.revision, "workflow");
    assert.equal((await afterReply(store, next.id)).state, "succeeded");
    await runtime.clean(next.id, false);
    assert.throws(() => store.detail(next.id));
    assert.equal((await start()).state, "succeeded");
    request.resources = ["other.txt"];
    const other = await start();
    assert.equal(other.state, "waiting_permission");
    answer(other.id, other.permission!.id, other.revision, "reject");
    const rejected = await afterReply(store, other.id);
    assert.equal(rejected.state, "needs_retry");
    assert.match(rejected.error!, /已拒绝/);
    assert.deepEqual(replies, ["once", "once", "once", "reject"]);
    assert(!encodeWorkflow(store.get(w.id).definition).includes("report.txt"));
  }));
test("命令不可持久授权，目标变化不回复，停止后旧点击失效", () =>
  permissionFixture(async ({ runtime, store, request, replies, start }) => {
    request.action = "bash";
    request.resources = ["pwd"];
    const r = await start();
    assert.equal(r.permission?.reusable, false);
    assert.throws(() => runtime.permissions!.answer(r.id, r.permission!.id, r.revision, "workflow"));
    request.resources = ["date"];
    runtime.permissions!.answer(r.id, r.permission!.id, r.revision, "once");
    assert.match((await afterReply(store, r.id)).error!, /变化/);
    const next = await start();
    const stopped = await runtime.action(next.id, "cancel", next.revision);
    assert.equal(stopped.state, "stopped");
    assert.equal(stopped.permission, undefined);
    assert.throws(() => runtime.permissions!.answer(next.id, next.permission!.id, next.revision, "once"));
    assert.deepEqual(replies, []);
  }));
test("完全访问须确认，不能跨项目、穿透工作区策略或进入测试", () =>
  permissionFixture(async ({ runtime, store, w, start, request, replies, config }) => {
    const latest = store.get(w.id);
    latest.binding.toolMode = "full";
    store.save(latest);
    await assert.rejects(runtime.activate(w.id, 1), /确认/);
    await runtime.activate(w.id, 1, undefined, true);
    await assert.rejects(
      runtime.start(w.id, { mode: "formal", requestId: "change", version: 2, inputs: { project: "other" } }),
      /项目/,
    );
    const project = config.workspaces[0]!;
    const original = project.path;
    project.path = join(original, "moved");
    await assert.rejects(runtime.start(w.id, { mode: "formal", requestId: "moved", version: 2 }), /项目目录已变化/);
    project.path = original;
    const trial = await runtime.start(w.id, {
      mode: "trial",
      requestId: "trial",
      draftRevision: 1,
      inputMode: "sample",
    });
    assert.equal((await wait(store, trial.id)).state, "succeeded");
    assert.equal(replies.length, 0);
    request.action = "edit";
    assert.equal((await start()).state, "succeeded");
    await writeMcpWorkspaceToolPolicy(config, "local", ["disabled"]);
    request.action = "disabled_list";
    assert.match((await start()).error!, /策略/);
    assert.deepEqual(replies, ["once"]);
    const revoked = store.get(w.id);
    revoked.revokedThrough = 2;
    store.save(revoked);
    request.action = "edit";
    assert.equal((await start()).state, "waiting_permission");
  }));
test("计划遇到新权限按设置停止，保留下一次计划", () =>
  permissionFixture(async ({ runtime, store, w, replies }) => {
    const latest = store.get(w.id);
    latest.binding.onPermission = "stop";
    latest.binding.schedule = {
      version: 1,
      kind: "interval",
      every: 1,
      unit: "hour",
      timezone: "UTC",
      anchorLocalDate: "2026-01-01",
      anchorLocalTime: "09:00",
    };
    store.save(latest);
    await runtime.activate(w.id, 1);
    const run = await runtime.start(w.id, { mode: "formal", version: 2, requestId: "scheduled" }, Date.now());
    const r = await wait(store, run.id);
    assert.equal(r.state, "stopped", r.error);
    assert(store.get(w.id).nextAt);
    assert.equal(replies.length, 0);
  }));

test("引擎没有提供可复用范围时只允许单次答复，退出时中止等待", () =>
  permissionFixture(async ({ runtime, store, start, request, replies }) => {
    request.save = [];
    const r = await start();
    assert.equal(r.permission?.reusable, false);
    assert.throws(() => runtime.permissions!.answer(r.id, r.permission!.id, r.revision, "run"));
    await runtime.close();
    assert.equal(store.detail(r.id).state, "needs_retry");
    assert.equal(store.detail(r.id).permission, undefined);
    assert.deepEqual(replies, []);
  }));

test("保存位置日期目录被文件占用时记录跳过、暂停计划且不创建运行目录", () =>
  fixture(async (runtime, store, tools, dir) => {
    const w = minutes(store, dir);
    w.binding.schedule = {
      version: 1,
      kind: "interval",
      timezone: "UTC",
      anchorLocalDate: "2026-01-01",
      anchorLocalTime: "09:00",
      unit: "hour",
      every: 1,
    };
    store.save(w);
    await runtime.activate(w.id, 1);
    const due = Date.now() - 1000;
    const blocker = join(dir, dates(due, "UTC").day);
    fs.writeFileSync(blocker, "保留");
    const input = { version: 1, requestId: "schedule", mode: "formal" as const };
    const r = await runtime.start(w.id, input, due);
    assert.equal(r.state, "skipped");
    assert.match(r.error!, /保存位置/);
    assert.equal(store.get(w.id).paused, true);
    assert.equal(store.get(w.id).consumed, due);
    assert.equal(fs.existsSync(r.folder), false);
    await runtime.tick();
    assert.equal(store.history(w.id).length, 1);
    await runtime.clean(r.id);
    assert.equal(fs.readFileSync(blocker, "utf8"), "保留");
  }));

test("新设备索引可用而定义下载失败时报告部分失败，重试恢复且不自动启用", () =>
  fixture(async (_, store) => {
    const id = crypto.randomUUID();
    let offline = true;
    const request = (async (url: string) => {
      if (url.includes("?")) return Response.json({ items: [{ id, revision: "1" }], nextCursor: null });
      if (offline) return new Response(null, { status: 503 });
      return Response.json(
        { id, revision: "1", definition: template("minutes") },
        { headers: { "X-Workflow-Format": "jugglework.workflow/v1", ETag: '"1"' } },
      );
    }) as unknown as typeof fetch;
    const sync = new WorkflowSync(
      store,
      { token: "test", baseUrl: "https://example.invalid", userId: "alice", organizationId: "org" },
      new AbortController().signal,
      request,
    );
    await Promise.all([sync.refresh(), sync.refresh()]);
    assert.equal(sync.available, true);
    assert.equal(sync.failed, 1);
    assert.equal(sync.lastSyncedAt, undefined);
    assert.equal(store.all().length, 0);
    offline = false;
    await sync.refresh();
    assert.equal(sync.failed, 0);
    assert(sync.lastSyncedAt);
    assert.equal(store.get(id).active, undefined);
    assert.deepEqual(store.get(id).binding, {});
  }));

test("云端删除后终止等待中的工具请求，迟到的授权不能执行", () =>
  permissionFixture(async ({ runtime, store, w, start, replies }) => {
    const r = await start();
    const local = store.get(w.id);
    local.baseline = { definition: local.definition, revision: "1" };
    store.save(local);
    const request = (async (url: string) =>
      url.includes("?")
        ? Response.json({ items: [], nextCursor: null })
        : new Response(null, { status: 410 })) as unknown as typeof fetch;
    const sync = new WorkflowSync(
      store,
      { token: "test", baseUrl: "https://example.invalid", userId: "alice", organizationId: "org" },
      new AbortController().signal,
      request,
    );
    await sync.refresh();
    await runtime.tick();
    assert.equal(store.detail(r.id).state, "stopped");
    assert.equal(store.detail(r.id).permission, undefined);
    assert.throws(() => runtime.permissions!.answer(r.id, r.permission!.id, r.revision, "once"));
    assert.deepEqual(replies, []);
  }));

test("成果只登记本次引用和工具写入的文件，拒绝越界、替换、链接与已清理的记录", () =>
  fixture(async (runtime, store, tools, dir) => {
    const w = minutes(store, dir);
    const video = join(dir, "周会 回放.mp4");
    fs.writeFileSync(video, "video");
    fs.writeFileSync(join(dir, "清单.csv"), "任务,负责人");
    fs.writeFileSync(join(dir, "无关.md"), "其他文件");
    fs.writeFileSync(join(dir, ".secret.txt"), "不可读");
    fs.symlinkSync(video, join(dir, "link.mp4"));
    tools.infer = async () => ({
      messageID: "reply",
      model,
      text: "[播放](<周会 回放.mp4>) [重复](周会%20回放.mp4) [链接](link.mp4) [越界](../../outside.md) [隐藏](.secret.txt)",
    });
    await runtime.activate(w.id, 1);
    const r = await wait(store, (await runtime.start(w.id, { mode: "formal", version: 1, requestId: "files" })).id);
    assert.equal(r.state, "succeeded");
    assert.deepEqual(
      r.resultFiles?.map((f) => f.name),
      ["周会 回放.mp4"],
    );
    const file = r.resultFiles![0];
    assert.equal(file.refs.length, 2);
    const response = await readResultFile(checkedResultFile(r, file.id));
    assert.equal(response.headers.get("content-type"), "video/mp4");
    assert.equal(await response.text(), "video");
    assert.throws(() => checkedResultFile(r, "无关.md"));
    r.attempts.find((a) => a.id === "g")!.written = ["清单.csv"];
    assert.deepEqual(
      collectResultFiles(r).map((f) => f.name),
      ["周会 回放.mp4", "清单.csv"],
    );
    fs.writeFileSync(video, "another file");
    assert.throws(() => checkedResultFile(r, file.id), /已变更/);
    await runtime.clean(r.id);
    assert.throws(() => store.detail(r.id));
    assert.ok(fs.existsSync(video));
  }));

test("默认成果与步骤目录并列，每次隔离，清理只删除过程文件", () =>
  fixture(async (runtime, store, _tools, dir) => {
    const w = minutes(store, dir);
    delete w.binding.folder;
    delete w.binding.filename;
    store.save(w);
    await runtime.activate(w.id, w.revision);
    for (const requestId of ["first", "second"]) {
      const run = await wait(store, (await runtime.start(w.id, { mode: "formal", version: 1, requestId })).id);
      assert.equal(run.state, "succeeded", run.error);
      const target = join(run.folder, "outputs", w.definition.name + ".md");
      assert.equal(run.receipt?.target, target);
      assert(fs.existsSync(join(run.folder, "steps")));
      fs.writeFileSync(join(run.folder, "outputs", "结果.png"), "image");
      const linked = { ...run, preview: { ...run.preview!, text: "[结果](结果.png) [过程](../steps/hidden.md)" } };
      fs.writeFileSync(join(run.folder, "steps", "hidden.md"), "internal");
      assert.deepEqual(
        collectResultFiles(linked).map((f) => f.name),
        ["结果.png"],
      );
      fs.unlinkSync(join(run.folder, "steps", "hidden.md"));
      await runtime.clean(run.id);
      assert(!fs.existsSync(join(run.folder, "steps")));
      assert.equal(fs.readFileSync(target, "utf8"), run.preview?.text);
    }
  }));

test("会话候选按项目模型填入附件，保存幂等，调整不能覆盖已修改草稿或当前启用版本", () =>
  fixture(async (_runtime, store, tools, dir) => {
    const project = { id: "local", path: dir, name: "演示项目" };
    const chosen = { providerID: "project", modelID: "current", variant: "high" };
    tools.catalog = async () => ({ models: [model, chosen], agents: [], projects: [project], defaultModel: model });
    const source = { session: "chat", project: project.id };
    const mock = {
      session: {
        messages: async () => ({
          response: new Response(),
          data: [
            {
              info: { id: "q", role: "user", sessionID: "chat" },
              parts: [
                {
                  type: "file",
                  id: "a1",
                  filename: "会议.md",
                  url:
                    "data:application/x-jugglework-file-reference;base64," + Buffer.from("周五交付").toString("base64"),
                },
              ],
            },
            { info: { id: "answer", role: "assistant", sessionID: "chat", ...chosen }, parts: [] },
          ],
        }),
      },
    };
    const generate = async (input: object) => {
      const result = await proposeSessionWorkflow(
        store,
        tools,
        project as any,
        mock as any,
        "chat",
        "answer",
        { name: "整理会议", description: "列出行动项", ...input },
        new AbortController().signal,
      );
      if (!result.proposalId) throw Error("未生成候选");
      return result.proposalId;
    };
    const save = (id: string, copy = false) =>
      saveSessionCandidate(store, source, id, undefined, copy, project as any, (_, name) => name);
    const first = await generate({
      template: "minutes",
      file: "a1",
      schedule: { kind: "calendar", frequency: "weekly", weekdays: [5], localTime: "18:00" },
    });
    assert.equal(store.all().length, 0);
    assert.throws(() => sessionCandidate(store, { ...source, session: "other" }, first));
    assert.throws(() => sessionCandidate(new WorkflowStore(store.db, "other"), source, first));
    const item = sessionCandidate(store, source, first).item;
    assert.deepEqual(item.binding.defaultModel, chosen);
    assert.equal(item.binding.materials?.g0?.[0].kind, "paste");
    assert(!JSON.stringify(item.definition).includes("周五交付"));
    const id = save(first).item.saved!;
    assert.equal(save(first).item.saved, id);
    const w = store.get(id);
    assert(!w.active && !w.pending && !w.nextAt);
    assert.equal(w.binding.schedule?.kind, "calendar");
    w.active = { version: 1, definition: w.definition, binding: w.binding };
    store.save(w);
    const second = await generate({
      name: "每周行动项",
      previous: first,
      disableTools: true,
      schedule: null,
      change: "改为手动",
    });
    assert.throws(() => save(first), /已有更新/);
    assert.equal(save(second).item.saved, id);
    assert.equal(store.get(id).active?.definition.name, "整理会议");
    assert.equal(store.get(id).definition.name, "每周行动项");
    assert.equal(store.get(id).binding.schedule, null);
    assert.equal(store.get(id).active?.binding.toolMode, "full");
    assert.equal(store.get(id).binding.toolMode, "off");
    assert.equal(store.get(id).binding.materials?.g0?.[0].kind, "paste");
    const original = store.get(id);
    original.models.g0 = model;
    store.save(original);
    const retained = original.definition.nodes
      .filter((n) => n.kind === "agent")
      .map((n) => ({ name: n.name, prompt: n.prompt, outputName: n.rules.outputName }));
    const third = await generate({
      previous: second,
      agents: [{ name: "核实日期", prompt: "标记不确定的日期", outputName: "日期" }, ...retained],
    });
    const reordered = sessionCandidate(store, source, third).item;
    assert.equal(reordered.binding.toolMode, "off");
    const ids = reordered.definition.nodes.filter((n) => n.kind === "agent").map((n) => n.id);
    assert.notEqual(ids[0], "g0");
    assert.equal(ids[1], "g0");
    assert.equal(reordered.binding.materials?.g0?.[0].kind, "paste");
    const changed = store.get(id);
    changed.revision++;
    store.save(changed);
    assert.throws(() => save(third), /草稿已变化/);
    assert.notEqual(save(third, true).item.saved, id);
    await assert.rejects(generate({ template: "weekly", text: "password=12345678" }), /凭据/);
  }));

test("列表只为已启用版本创建一个本机计划，完全访问需确认，保留独立草稿", () =>
  permissionFixture(async ({ runtime, store, w }) => {
    const current = store.get(w.id);
    current.binding.toolMode = "full";
    store.save(current);
    await runtime.activate(w.id, current.revision, undefined, true);
    const schedule = { kind: "calendar", frequency: "daily", version: 1, timezone: "UTC", localTime: "09:00" } as const;
    const create = () => {
      const x = store.get(w.id);
      return {
        action: "create",
        schedule,
        baseRevision: x.revision,
        version: x.active!.version,
        planRevision: x.planRevision,
      } as const;
    };
    const draft = store.get(w.id);
    draft.binding.schedule = { ...schedule, localTime: "12:00" };
    store.save(draft);
    await assert.rejects(runtime.updatePlan(w.id, create()), /确认/);
    assert(!store.get(w.id).nextAt);
    await runtime.updatePlan(w.id, { ...create(), confirmFull: true });
    const planned = store.get(w.id);
    assert(planned.nextAt);
    assert.deepEqual(planned.active!.binding.schedule, schedule);
    assert.deepEqual(planned.binding.schedule, draft.binding.schedule);
    await assert.rejects(runtime.updatePlan(w.id, { ...create(), confirmFull: true }), /计划已更新/);
  }));

test("计划开关、编辑和移除只改变本机调度，保护草稿和历史快照", () =>
  fixture(async (runtime, store, tools, dir) => {
    const w = minutes(store, dir);
    const original = { kind: "calendar", frequency: "daily", version: 1, timezone: "UTC", localTime: "08:00" } as const;
    w.binding.schedule = original;
    store.save(w);
    const first = await runtime.activate(w.id, w.revision);
    const { id } = await runtime.start(w.id, { mode: "formal", version: 1, requestId: "manual" });
    await wait(store, id);
    const draft = store.get(w.id);
    const initialName = draft.definition.name;
    draft.definition.name = "未启用的草稿";
    draft.revision++;
    store.save(draft);
    const params = () => {
      const flow = store.get(w.id);
      return { baseRevision: flow.revision, planRevision: flow.planRevision, version: 1 };
    };
    const old = params();
    await runtime.updatePlan(w.id, { ...old, action: "pause" });
    assert.equal(store.get(w.id).nextAt, null);
    await assert.rejects(runtime.updatePlan(w.id, { ...old, action: "remove" }), /计划已更新/);
    const modified = { ...original, localTime: "11:00" };
    await runtime.updatePlan(w.id, { ...params(), action: "edit", schedule: modified });
    assert(store.get(w.id).paused);
    assert.equal(store.get(w.id).nextAt, null);
    const catalog = tools.catalog;
    const other = { ...model, providerID: "other" };
    tools.catalog = async () => ({ projects: [], models: [other], defaultModel: other, agents: [] });
    await assert.rejects(runtime.updatePlan(w.id, { ...params(), action: "resume" }), /提供方/);
    assert(store.get(w.id).paused);
    tools.catalog = catalog;
    await runtime.updatePlan(w.id, { ...params(), action: "resume" });
    const resumed = store.get(w.id);
    assert(resumed.nextAt! > Date.now());
    assert.equal(resumed.nextAt, occurrence(modified, Date.now()));
    assert.equal(resumed.binding.schedule?.kind, "calendar");
    assert.deepEqual(resumed.binding.schedule, resumed.active!.binding.schedule);
    assert.deepEqual(resumed.pending, first.pending);
    assert.equal(resumed.active!.definition.name, initialName);
    assert.equal(resumed.definition.name, draft.definition.name);
    await runtime.updatePlan(w.id, { ...params(), action: "remove" });
    const kept = store.get(w.id);
    assert.equal(kept.active!.version, 1);
    assert.equal(kept.binding.schedule, null);
    assert.equal(kept.active!.binding.schedule, null);
    assert.deepEqual(store.detail(id).snapshot.binding.schedule, original);
    assert.equal(store.detail(id).state, "succeeded");
    assert.equal((await runtime.start(w.id, { mode: "formal", version: 1, requestId: "after-remove" })).mode, "formal");
  }));

test("暂停后不再消费正在预检的旧时刻，重新启用过期预约需重新选时间", () =>
  fixture(async (runtime, store, tools, dir) => {
    const w = minutes(store, dir);
    w.binding.schedule = { kind: "once", version: 1, timezone: "UTC", localDate: "2099-01-01", localTime: "08:00" };
    store.save(w);
    const active = await runtime.activate(w.id, w.revision);
    const catalog = tools.catalog;
    tools.catalog = async (project) => {
      await runtime.updatePlan(w.id, {
        action: "pause",
        baseRevision: active.revision,
        version: 1,
        planRevision: active.planRevision,
      });
      return catalog(project);
    };
    await assert.rejects(
      runtime.start(w.id, { mode: "formal", version: 1, requestId: "old" }, Date.now()),
      /计划已更新/,
    );
    assert.equal(store.history(w.id).length, 0);
    const paused = store.get(w.id);
    await assert.rejects(
      runtime.updatePlan(w.id, {
        action: "edit",
        baseRevision: paused.revision,
        version: 1,
        planRevision: paused.planRevision,
        schedule: { kind: "once", version: 1, timezone: "UTC", localDate: "2020-01-01", localTime: "08:00" },
      }),
      /未来/,
    );
    assert.equal(store.get(w.id).nextAt, null);
  }));
