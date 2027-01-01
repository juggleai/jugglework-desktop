import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { automationSqliteAdapter } from "../automation/sqlite.js";
import { FileDeliveryService } from "../artifacts/delivery.js";
import { callExperimentalExtensionAction } from "../extensions/index.js";
import { resolveWorkspaceArtifactTargets } from "../routes/files.js";
import { publicJob, ThreeDJobs } from "./three-d-jobs.js";
import { ThreeDRuntime } from "./three-d-runtime.js";

const model = { providerID: "personal", modelID: "hy-3d-3.6-flash" };
const context = { workspaceId: "ws", sessionId: "chat", messageId: "answer" };
const text = { model, mode: "text-to-3d", prompt: "mock private penguin", clientRequestId: "r1" };
const image = { model, mode: "image-to-3d", sourceImagePath: "source.webp", clientRequestId: "r2" };
const webp = "UklGRlIAAABXRUJQVlA4IEYAAABwBgCdASqAAIAAPm02mUmkIyKhIIgAgA2JaW7hdJAAT22IvEFRz2xF4gqOe2IvEFRz2xF4gqOe2IvEE2AA/v+VgAAAAAAA";
const signedUrl = "https://fixture-123.cos.ap-guangzhou.myqcloud.com/model.glb?signature=test";
const glb = Buffer.alloc(48, 32);
glb.write("glTF"); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(48, 8); glb.writeUInt32LE(28, 12);
glb.write('JSON{"asset":{"version":"2.0"}}', 16);
const provider = () => ({ npm: "@ai-sdk/openai-compatible", env: ["CUSTOM_PERSONAL_API_KEY"],
  options: { baseURL: "https://tokenhub.tencentmaas.com/v1" },
  models: { [model.modelID]: { threeDGeneration: { protocol: "tencent-tokenhub-3d", textTo3D: true, imageTo3D: true } } } });
let root: string, sqlite: Database, runtime: ThreeDRuntime, delivery: FileDeliveryService;
let now: number, key: string | null, approve: boolean, approvals: number, managed: boolean;
let config: Record<string, unknown>, status: string, submitStatus: number;
let calls: { url: string; body: unknown; auth: string | null }[];
function open() {
  sqlite = new Database(join(root, "test.sqlite"), { create: true });
  const jobs = new ThreeDJobs(automationSqliteAdapter({ kind: "bun", sqlite, db: null as never, close: () => sqlite.close() }));
  delivery = new FileDeliveryService({
    workspace: () => ({ id: "ws", path: root }),
    readMessages: async () => [{ info: { id: "answer", role: "assistant", parentID: "user" }, parts: [] }],
    readMediaJob: (workspaceId, sessionId, id) => {
      const row = jobs.get(id, { workspaceId, sessionId });
      return row ? publicJob(row) : null;
    },
    inspect: async (_, path) => {
      const [file] = await resolveWorkspaceArtifactTargets(root, [{ kind: "file", value: path }]);
      return { value: path, name: String(file.name), preview: String(file.preview), exists: Boolean(file.exists),
        contentType: String(file.contentType), size: Number(file.size), updatedAt: Number(file.updatedAt) };
    },
  });
  runtime = new ThreeDRuntime({ jobs, now: () => now,
    workspace: async ctx => ({ id: String(ctx.workspaceId), path: root }), config: async () => config,
    credentials: { beforeDispatch: () => undefined, resolve: async () => key,
      organizationProviderProvenance: async () => managed ? { cloudProviderId: "managed", organizationId: "org" } : null },
    host: { confirm: async () => { approvals++; return approve; } },
    bind: async (...args) => { await delivery.bindMediaSubmission(...args); },
    fetchImpl: (async (url: string, init: RequestInit) => {
      calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : null, auth: new Headers(init.headers).get("authorization") });
      if (url.endsWith("/submit")) return Response.json({ id: "upstream" }, { status: submitStatus });
      if (url.endsWith("/query")) return Response.json({ status, data: [{ type: "glb", url: signedUrl }], result_credit_consumed: 5 });
      return new Response(glb);
    }) as typeof fetch,
  });
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "jw-three-d-test-"));
  now = 10; key = "fake-fixture-only"; approve = true; approvals = 0; managed = false;
  calls = []; config = { provider: { personal: provider() } }; status = "completed"; submitStatus = 200;
  open(); delivery.preparePrompt("ws", "chat", "run", { messageID: "user" });
});
async function close() { await runtime.dispose(); sqlite.close(); }
afterEach(async () => { await close(); await rm(root, { recursive: true, force: true }); });
async function call(action: string, args: unknown, ctx = context) {
  const response = await callExperimentalExtensionAction({} as never, {} as never,
    { extensionId: "media-generation", action: `three_d_${action}`, args, context: ctx }, undefined,
    { threeD: runtime, status: async () => null, generate: async () => null, listModels: async () => null,
      getJob: async () => null, cancelJob: async () => null });
  return (response as { result: { job: { id: string; status: string; artifact?: { path: string } } } }).result;
}

for (const input of [text, image]) test(`${input.mode}: extension → SQLite → restart → GLB delivery`, async () => {
  await writeFile(join(root, image.sourceImagePath), Buffer.from(webp, "base64"));
  expect(await call("models_list", { mode: input.mode })).toMatchObject({ models: [{ ref: model, estimatedCny: input === text ? 3.6 : 3 }] });
  const [{ job }, second] = await Promise.all([call("generate", input), call("generate", input)]);
  expect(second.job.id).toBe(job.id);
  expect(approvals).toBe(1);
  expect(calls).toEqual([{ url: "https://tokenhub.tencentmaas.com/v1/api/3d/submit", auth: `Bearer ${key}`,
    body: { model: model.modelID, generate_type: "Normal", tex_res: "2k", face_count: 20000,
      ...(input === text ? { prompt: text.prompt } : { image_base64: webp }) } }]);
  status = "in_progress"; await runtime.tick();
  expect((await call("job_get", { jobId: job.id })).job.status).toBe("running");
  delivery.registry("ws").finishRun("run");
  await close(); open(); now += 5000; status = "completed"; await runtime.tick();
  const result = await call("job_get", { jobId: job.id });
  const path = `artifacts/${job.id}.glb`;
  expect(result.job).toMatchObject({ status: "completed", credits: 5, artifact: { path, bytes: glb.length, mimeType: "model/gltf-binary" } });
  expect(await readFile(join(root, path))).toEqual(glb);
  expect(calls.at(-1)).toEqual({ url: signedUrl, auth: null, body: null });
  const report = await delivery.list("ws", "chat");
  expect(report.turns[0]?.status).toBe("ready");
  expect(report.files[0]?.relativePath).toBe(path);
  const persisted = JSON.stringify([sqlite.query("SELECT * FROM three_d_jobs").all(), result]);
  for (const hidden of [text.prompt, webp, signedUrl, key!]) expect(persisted).not.toContain(hidden);
  for (const other of [{ sessionId: "other" }, { workspaceId: "other" }]) {
    await expect(call("job_get", { jobId: job.id }, { ...context, ...other })).rejects.toMatchObject({ status: 404 });
  }
});

test("unavailable, disabled, cloud-owned and mismatched models never submit", async () => {
  const list = () => call("models_list", { mode: text.mode });
  const missing = { error: "no_3d_model_available" };
  key = null; expect(await list()).toMatchObject(missing);
  key = "fixture"; managed = true; expect(await list()).toMatchObject(missing); managed = false;
  for (const override of [{ disabled_providers: ["personal"] }, { enabled_providers: ["other"] },
    { provider: { lpr_test: provider() } }, { provider: { personal: { ...provider(), options: { baseURL: "https://example.invalid" } } } },
    { provider: { personal: { ...provider(), models: { [model.modelID]: {} } } } }]) {
    config = { provider: { personal: provider() }, ...override };
    expect(await list()).toMatchObject(missing); expect(await call("generate", text)).toMatchObject(missing);
  }
  expect(approvals).toBe(0); expect(calls).toHaveLength(0);
});

test("bad inputs and declined upload cannot reach Tencent", async () => {
  for (const input of [{ ...text, prompt: "a".repeat(1025) }, { ...image, prompt: "bad" }, { ...text, sourceImagePath: "a.png" },
    { ...image, sourceImagePath: "../source.webp" }, image]) await expect(call("generate", input)).rejects.toMatchObject({ status: 400 });
  approve = false;
  expect((await call("generate", text)).job).toMatchObject({ status: "failed", error: { code: "3d_not_approved" } });
  expect(approvals).toBe(1); expect(calls).toHaveLength(0);
});

test("only workshop submissions can send inline bytes; concurrent requests and restarts reuse one upload", async () => {
  const input = { mode: "image-to-3d", model, clientRequestId: "inline", sourceImage: { mime: "image/webp", base64: webp } } as const;
  const scope = { workspaceId: "ws", sessionId: "chat" };
  await expect(call("generate", input)).rejects.toMatchObject({ status: 400 });
  await expect(runtime.generate(input as never, scope)).rejects.toMatchObject({ status: 403 });
  const submit = () => runtime.generate(input, scope, async () => true);
  const results = await Promise.all([submit(), submit()]);
  expect(calls).toHaveLength(1);
  expect(calls[0].body).toEqual({ model: model.modelID, generate_type: "Normal", tex_res: "2k", face_count: 20000, image_base64: webp });
  await close(); open();
  const replay = await submit();
  expect(replay).toMatchObject({ job: { status: "queued" } });
  expect(results).toContainEqual(replay);
  expect(approvals).toBe(1);
  expect(calls).toHaveLength(1);
});

test("ambiguous submit and interrupted submit are never resubmitted", async () => {
  submitStatus = 503;
  const { job } = await call("generate", text);
  expect(job.status).toBe("submission_unknown");
  sqlite.run("UPDATE three_d_jobs SET status='submitting',next_poll=100");
  await close(); open(); now += 300_000; await runtime.tick();
  expect((await call("generate", text)).job).toEqual(job);
  await expect(call("generate", { ...text, prompt: "changed" })).rejects.toMatchObject({ status: 409 });
  expect(calls).toHaveLength(1);
});

test("credential changes block polling, expired jobs and upstream failures are terminal", async () => {
  const { job } = await call("generate", text);
  const saved = key; key = "different"; await runtime.tick(); expect(calls).toHaveLength(1);
  key = saved; now += 86_400_000; await runtime.tick();
  expect((await call("job_get", { jobId: job.id })).job).toMatchObject({ error: { code: "3d_expired" } });
  const next = await call("generate", { ...text, clientRequestId: "next" });
  status = "failed"; await runtime.tick(); await runtime.tick();
  expect((await call("job_get", { jobId: next.job.id })).job).toMatchObject({ status: "failed", error: { code: "3d_generation_failed" } });
  expect(calls).toHaveLength(3);
});
