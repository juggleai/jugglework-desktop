import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, realpath, rm, writeFile, readFile, link, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { automationSqliteAdapter, type AutomationSqlite } from "../automation/sqlite.js";
import { ApiError } from "../errors.js";
import { AudioService } from "../media-generation/audio-service.js";
import { AudioStore, type AudioJob } from "../media-generation/audio-store.js";
import { personalAudioConfig, type AudioOptions } from "../media-generation/audio-models.js";
import { openRuntimeSqliteDatabase } from "../runtime-db.js";
import type { WorkspaceInfo } from "../types.js";
import { matchRoute, type RequestContext, type Route } from "./registry.js";
import { registerWorkshopMediaRoutes } from "./workshop-media.js";

function wav(marker = 1) {
  const b = Buffer.alloc(44 + 48000, marker);
  b.write("RIFF"); b.writeUInt32LE(b.length - 8, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(48000, 40);
  return b;
}

const model = { providerID: "local", modelID: "voicebox" };
const shared = { model, sessionId: "s1", language: "zh", sampleText: "测试试听新文案" };
const clone = { ...shared, mode: "voice-clone", clientRequestId: "c1", referenceText: "参考文本内容",
  sample: { mime: "audio/wav", base64: wav().toString("base64") } };
const design = { ...shared, mode: "voice-design", model: { ...model, modelID: "design" },
  clientRequestId: "d1", description: "独立设计描述", candidateCount: 2 };
const save = { sessionId: "s1", name: "测试保存", clientRequestId: "save-1" };
const speech = { sessionId: "s1", mode: "text-to-speech", clientRequestId: "speech", model, text: "不应写入历史" };
const voices = "voices?sessionId=s1&providerID=local&modelID=voicebox&mode=text-to-speech";
const header = "workshop-sound/2.0.0/media/audio";
let root: string, routes: Route[], service: AudioService, db: AutomationSqlite, opts: AudioOptions;
let approved: boolean, enroll: boolean, base: boolean, writable: boolean, clock: number;
let calls: string[], remote: string, provider: Record<string, unknown>;
const cap = (protocol: string, modes: string[], fields = {}) => ({ audioGeneration: {
  version: 1, protocol, modes, formats: ["wav"], localNoAuth: true, ...fields,
} });

async function setup() {
  db = automationSqliteAdapter(await openRuntimeSqliteDatabase(join(root, "db.sqlite")));
  service = new AudioService(new AudioStore(db), opts);
  routes = [];
  registerWorkshopMediaRoutes(routes, {
    services: new Map([["audio", { capability: "media:audio", service }]]),
    resolveWorkspaceWithoutBootstrap: async (_, id) => ({ path: root, workspaceType: "local", id } as WorkspaceInfo),
    verifySession: async (_, id) => { if (!["s1", "s2"].includes(id)) throw new ApiError(404, "session_not_found", "missing"); },
    workshopAllowed: async (_, version, grant) => version === "2.0.0" && (grant === "media:audio" ? base : grant === "voice:enroll" && enroll),
    authorizeWrite() { if (!writable) throw new ApiError(403, "readonly", "readonly"); },
    readJsonBody: async () => { throw Error("audio must use the bounded JSON reader"); },
  });
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "jw-test-audio-")));
  approved = enroll = base = writable = true;
  clock = 1000;
  remote = "http://127.0.0.1:7777";
  calls = [];
  provider = { local: { npm: "@ai-sdk/openai-compatible", get options() { return { baseURL: remote }; }, models: {
    voicebox: cap("voicebox-native", ["text-to-speech", "voice-clone"], { voices: ["configured"] }),
    design: cap("qwen3-voice-design", ["voice-design"], { synthesisModelID: "base" }),
    base: cap("qwen3-voice-design", ["text-to-speech"]),
    preview: cap("qwen3-voice-design", ["voice-design"]),
  } } };
  opts = {
    config: async () => ({ provider }), now: () => clock,
    credentials: { resolve: async () => { calls.push("credential"); return null; }, organizationProviderProvenance: async () => null },
    confirmAudio: async ({ operation }) => { calls.push(`confirm:${operation}`); return approved; },
    adapter: ({ modelID }) => ({
      async speech({ voice }) { calls.push(`speech:${modelID}:${voice}`); return wav(7); },
      async design() { calls.push("design"); return wav(calls.filter(c => c === "design").length); },
      async enroll({ bytes, referenceText }) { calls.push(`enroll:${bytes[44]}:${referenceText}`); return "remote-private-id"; },
      async remove(id) { calls.push(`remove:${id}`); },
    }),
  };
  await setup();
});

afterEach(async () => {
  await service.dispose();
  await rm(root, { force: true, recursive: true });
});

async function dispatch(endpoint: string, body?: unknown, prefix = header, actor = "actor-1", workspace = "a", signal?: AbortSignal) {
  const method = body === null ? "DELETE" : body === undefined ? "GET" : "POST";
  const url = new URL(`http://fixture.invalid/workspace/${workspace}/workshops/${prefix}/${endpoint}`);
  const route = matchRoute(routes, method, url.pathname)!;
  expect(route.auth).toBe("client");
  const payload = body ? JSON.stringify(body) : undefined;
  const headers = payload ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) } : undefined;
  return route.handler({ url, request: new Request(url, { method, body: payload, headers, signal }),
    params: route.params, actor: { tokenHash: actor }, config: { token: "fixture" } } as RequestContext);
}
async function json(endpoint: string, body?: unknown) { return (await dispatch(endpoint, body)).json(); }
async function submit(body: unknown): Promise<AudioJob> { return (await json("generate", body)).job; }
async function waitFor(id: string, status: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const { job } = await json(`jobs/${id}?sessionId=s1`) as { job: AudioJob };
    if (job.status === status) return job;
    if (["failed", "submission_unknown", "cancelled", "succeeded"].includes(job.status)) throw new Error(JSON.stringify(job));
    await Bun.sleep(2);
  }
  throw new Error(`timeout: ${status}`);
}

test("audio routes check plugin, grants, workspace session, query whitelist and exact per-mode input", async () => {
  await expect(dispatch("models", undefined, header.replace("workshop-sound", "other"))).rejects.toMatchObject({ status: 404 });
  await expect(dispatch("models?mode=text-to-speech&mode=voice-clone")).rejects.toMatchObject({ status: 400 });
  await expect(dispatch(voices + "&url=test")).rejects.toMatchObject({ status: 400 });
  await expect(dispatch("jobs?sessionId=other")).rejects.toMatchObject({ status: 404 });
  await expect(dispatch("jobs/job/cancel", { sessionId: "s1", extra: true })).rejects.toMatchObject({ status: 400 });
  for (const body of [{ ...clone, consent: true }, { ...design, sample: clone.sample }, { ...design, candidateCount: 4 },
    { ...speech, voiceRef: "anything", style: "invalid" }, { ...design, model: { ...model, apiKey: "x" } }]) {
    await expect(submit(body)).rejects.toMatchObject({ status: 400 });
  }
  await expect(submit({ ...clone, sample: { mime: "audio/wav", base64: wav(0).toString("base64") } })).rejects.toMatchObject({ status: 422 });
  writable = false;
  await expect(submit(design)).rejects.toMatchObject({ status: 403 });
  await expect(dispatch("voices/id?sessionId=s1", null)).rejects.toMatchObject({ status: 403 });
  writable = true; enroll = false;
  await expect(submit(clone)).rejects.toMatchObject({ status: 403 });
  await expect(submit(design)).rejects.toMatchObject({ status: 403 });
  expect((await json("models")).models).toMatchObject([{ modes: ["text-to-speech"] }, { modes: ["text-to-speech"] }]);
  expect((await json(voices)).items[0].source).toBe("preset");
  base = false;
  await expect(dispatch("assets")).rejects.toMatchObject({ status: 403 });
  expect(calls).toEqual([]);
});

test("model catalog binds only ready personal credentials, explicit loopback no-auth and configured compatible targets", async () => {
  const simulated = personalAudioConfig({ provider: { local: { options: { baseURL: "https://changed.invalid" } },
    managed: provider.local, kept: provider.local } }, { provider: { local: provider.local, kept: provider.local } });
  expect(Object.keys(simulated.provider)).toEqual(["kept"]);
  const defs = (await json("models?mode=voice-design")).models;
  expect(defs).toMatchObject([{ canSave: true, synthesisModelID: "base" }, { canSave: false }]);
  expect(calls).toEqual([]);
  remote = "https://remote.invalid";
  expect(await json("models")).toEqual({ models: [] });
  const audio = cap("openai-speech", ["text-to-speech"], { localNoAuth: false });
  const connection = { npm: "@ai-sdk/openai-compatible", options: { baseURL: remote }, models: { a: audio, b: audio }, whitelist: ["a"] };
  provider = { personal: { ...connection, env: ["CUSTOM_PERSONAL_API_KEY"] },
    other: { ...connection, env: ["ARBITRARY_SECRET"] }, blocked: { ...connection, env: ["CUSTOM_BLOCKED_API_KEY"], blacklist: ["a"] } };
  expect(await json("models")).toEqual({ models: [] });
  expect(calls).toEqual(["credential"]);
  opts.credentials.resolve = async () => "test-only";
  const result = await json("models");
  expect(result.models).toHaveLength(1);
  expect(result.models[0].ref).toEqual({ providerID: "personal", modelID: "a" });
  expect(JSON.stringify(result)).not.toMatch(/test-only|remote.invalid/);
  opts.credentials.organizationProviderProvenance = async () => ({ organizationId: "org", cloudProviderId: "cloud" });
  expect(await json("models")).toEqual({ models: [] });
});

test("10 MiB WAV plus base64 and JSON fits the audio reader; an oversized body fails before approval", async () => {
  const bytes = Buffer.alloc(10 * 1024 * 1024, 1);
  wav().copy(bytes, 0, 0, 44);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.writeUInt32LE(192000, 24);
  bytes.writeUInt32LE(384000, 28);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  const sample = { mime: "audio/wav", base64: bytes.toString("base64") };
  expect(sample.base64.length).toBe(13_981_016);
  await waitFor((await submit({ ...clone, sample })).jobId, "preview_ready");
  await expect(submit({ ...clone, sample: { ...sample, base64: "A".repeat(14 * 1024 * 1024) } }))
    .rejects.toMatchObject({ status: 413 });
  expect(calls.filter(c => c === "confirm:clone")).toHaveLength(1);
});

test("existing custom credential aliases require a unique personal store entry and matching resolver result", async () => {
  const audio = cap("openai-speech", ["text-to-speech"], { localNoAuth: false, voices: ["alloy"] });
  const connection = { npm: "@ai-sdk/openai-compatible", options: { baseURL: "https://service.invalid/v1" },
    env: ["CUSTOM_EXISTING_KEY"], models: { speech: { ...audio, modalities: { input: ["text"], output: ["audio"] } },
      mixed: { ...audio, modalities: { output: ["text", "audio"] } }, chat: { name: "Chat" } } };
  provider = { relay: connection };
  opts.credentials.resolve = async () => "fixture";
  expect(await json("models")).toEqual({ models: [] });
  opts.storedCredential = async () => "different";
  expect(await json("models")).toEqual({ models: [] });
  opts.storedCredential = async name => name === "CUSTOM_EXISTING_KEY" ? "fixture" : undefined;
  expect((await json("models")).models).toMatchObject([{ ref: { providerID: "relay", modelID: "speech" } }]);
  provider.other = connection;
  expect(await json("models")).toEqual({ models: [] });
});

test("VoxCPM2 design without an explicit synthesis target is preview-only as shown by the editor", async () => {
  provider = { local: { npm: "@ai-sdk/openai-compatible", options: { baseURL: remote }, models: {
    preview: cap("voxcpm2-design", ["text-to-speech", "voice-design"]),
    vox: cap("voxcpm2-design", ["text-to-speech", "voice-design"], { synthesisModelID: "vox" }),
  } } };
  expect((await json("models?mode=voice-design")).models).toMatchObject([
    { canSave: false }, { canSave: true, synthesisModelID: "vox" },
  ]);
});

test("approval cannot authorize a changed connection or revoked workshop grant", async () => {
  opts.confirmAudio = async () => { remote = "http://localhost:8888"; return true; };
  const denied = await waitFor((await submit(clone)).jobId, "failed");
  expect(denied.error?.code).toBe("no_audio_model_available");
  opts.confirmAudio = async () => { enroll = false; return true; };
  const { jobId } = await submit({ ...clone, clientRequestId: "revoked" });
  await Bun.sleep(5);
  expect(calls).toEqual([]);
  await expect(json(`jobs/${jobId}?sessionId=s1`)).rejects.toMatchObject({ status: 403 });
  enroll = true;
  expect((await waitFor(jobId, "failed")).error?.code).toBe("media_access_denied");
});

test("failed speech cleans up a known profile; failed cleanup can be retried without replaying enrollment", async () => {
  const adapter = opts.adapter!;
  opts.adapter = options => ({ ...adapter(options),
    async speech() { throw new Error("private-upstream-data"); },
    async remove() { throw new Error("private-upstream-data"); },
  });
  const { jobId, error } = await waitFor((await submit(clone)).jobId, "failed");
  expect(error?.code).toBe("cleanup_pending");
  expect(JSON.stringify(await json("jobs?sessionId=s1"))).not.toContain("private-upstream-data");
  opts.adapter = adapter;
  await dispatch(`jobs/${jobId}/audition?sessionId=s1`, null);
  expect((await submit(clone)).jobId).toBe(jobId);
  expect(calls).toEqual(["confirm:clone", `enroll:1:${clone.referenceText}`, "remove:remote-private-id"]);
});

test("clone consent is independent from save, private clips are scoped and only saved references survive restart", async () => {
  approved = false;
  await waitFor((await submit({ ...clone, clientRequestId: "deny" })).jobId, "cancelled");
  expect(calls).toEqual(["confirm:clone"]);
  approved = true;
  const [first, replay] = await Promise.all([submit(clone), submit(clone)]);
  expect(first.jobId).toBe(replay.jobId);
  await expect(submit({ ...clone, sampleText: "不同" })).rejects.toMatchObject({ status: 409 });
  const { jobId } = await waitFor(first.jobId, "preview_ready");
  const path = `jobs/${jobId}/audition?sessionId=s1`;
  expect(calls.slice(1)).toEqual(["confirm:clone", `enroll:1:${clone.referenceText}`, "speech:voicebox:remote-private-id"]);
  expect((await dispatch(path)).headers.get("cache-control")).toBe("no-store");
  await expect(dispatch(path + "&candidateId=abc")).rejects.toMatchObject({ status: 400 });
  await expect(dispatch(path.replace("s1", "s2"))).rejects.toMatchObject({ status: 404 });
  await expect(dispatch(path, undefined, header, "actor-2")).rejects.toMatchObject({ status: 404 });
  await expect(dispatch(path, undefined, header, "actor-1", "b")).rejects.toMatchObject({ status: 404 });
  expect(await json("assets")).toEqual({ items: [] });
  expect(JSON.stringify(db.all("SELECT * FROM audio_generation_jobs"))).not.toMatch(/参考文本内容|测试试听新文案|UklGR/);
  enroll = false;
  await expect(dispatch(path)).rejects.toMatchObject({ status: 403 });
  expect(await json("jobs?sessionId=s1")).toEqual({ items: [] });
  enroll = true; approved = false;
  await expect(json("voices", { ...save, jobId })).rejects.toMatchObject({ status: 403 });
  approved = true;
  const saved = await json("voices", { ...save, jobId });
  expect(await json("voices", { ...save, jobId })).toEqual(saved);
  expect(calls.filter(c => c.startsWith("enroll"))).toHaveLength(1);
  await expect(dispatch(path)).rejects.toMatchObject({ status: 410 });
  await dispatch(path, null);
  await service.dispose(); await setup();
  const list = await json(voices.replace("s1", "s2"));
  expect(list.items[1]).toEqual({ voiceRef: saved.voiceRef, name: save.name, source: "cloned" });
  expect(JSON.stringify(list)).not.toContain("remote-private-id");
  enroll = false;
  expect((await json(voices)).items).toHaveLength(1);
  await expect(submit({ ...speech, voiceRef: saved.voiceRef })).rejects.toMatchObject({ status: 403 });
  enroll = true;
  await waitFor((await submit({ ...speech, voiceRef: saved.voiceRef })).jobId, "succeeded");
  await dispatch(`voices/${saved.voiceRef}?sessionId=s1`, null);
  expect(calls.slice(-2)).toEqual(["confirm:remove", "remove:remote-private-id"]);
  expect((await json(voices)).items).toHaveLength(1);
  expect((await json("assets")).items).toHaveLength(1);
});

test("remove requires fresh consent and the same identity, authorization and active request before local disable", async () => {
  const { jobId } = await waitFor((await submit(clone)).jobId, "preview_ready");
  const { voiceRef } = await json("voices", { ...save, jobId });
  const path = `voices/${voiceRef}?sessionId=s1`;
  const controller = new AbortController();
  const remove = () => dispatch(path, null, header, "actor-1", "a", controller.signal);
  const attempted: unknown[] = [];
  opts.confirmAudio = async input => { attempted.push(input); return false; };
  await expect(remove()).rejects.toMatchObject({ status: 403, code: "audio_not_approved" });
  expect(attempted).toEqual([{ mode: "voice-clone", model, operation: "remove" }]);
  opts.confirmAudio = undefined;
  await expect(remove()).rejects.toMatchObject({ status: 403 });
  opts.confirmAudio = async () => { throw Error("host unavailable"); };
  await expect(remove()).rejects.toMatchObject({ status: 403 });
  opts.confirmAudio = async () => { enroll = false; return true; };
  await expect(remove()).rejects.toMatchObject({ code: "media_access_denied" });
  enroll = true;
  const original = remote;
  opts.confirmAudio = async () => { remote = "http://localhost:8888"; return true; };
  await expect(remove()).rejects.toMatchObject({ code: "no_audio_model_available" });
  remote = original;
  opts.confirmAudio = async () => { controller.abort(); return true; };
  await expect(remove()).rejects.toMatchObject({ status: 403 });
  expect(calls.filter(c => c.startsWith("remove:"))).toHaveLength(0);
  expect((await json(voices)).items[1].voiceRef).toBe(voiceRef);
  await waitFor((await submit({ ...speech, voiceRef })).jobId, "succeeded");
});

test("design freezes the chosen candidate, saves once and synthesizes new text on the bound target", async () => {
  const { jobId, candidates } = await waitFor((await submit(design)).jobId, "preview_ready");
  const candidateId = candidates![1].candidateId;
  const audition = `jobs/${jobId}/audition?sessionId=s1`;
  await expect(dispatch(audition)).rejects.toMatchObject({ status: 400 });
  expect(new Uint8Array(await (await dispatch(`${audition}&candidateId=${candidateId}`)).arrayBuffer())[44]).toBe(2);
  const request = { ...save, jobId, candidateId };
  remote = "http://localhost:7778";
  await expect(json("voices", request)).rejects.toMatchObject({ status: 409 });
  remote = "http://127.0.0.1:7777";
  const [saved, replay] = await Promise.all([json("voices", request), json("voices", request)]);
  expect(replay).toEqual(saved);
  expect(saved.model.modelID).toBe("base");
  expect(await json("voices", request)).toEqual(saved);
  await expect(json("voices", { ...request, candidateId: candidates![0].candidateId })).rejects.toMatchObject({ status: 409 });
  expect(calls.filter(c => c.startsWith("enroll"))).toEqual([`enroll:2:${design.sampleText}`]);
  await service.dispose(); await setup();
  const restored = await json(voices.replace("voicebox", "base"));
  expect(restored.items).toEqual([{ name: save.name, source: "designed", voiceRef: saved.voiceRef }]);
  const before = calls.length;
  await waitFor((await submit({ ...speech, ...saved })).jobId, "succeeded");
  expect(calls.slice(before)).toEqual(["speech:base:remote-private-id"]);
  const data = JSON.stringify(await json("jobs?sessionId=s1"));
  expect(data).not.toMatch(/remote-private-id|测试试听新文案|独立设计描述|不应写入历史/);
  const confirmations: unknown[] = [];
  opts.confirmAudio = async input => { confirmations.push(input); return true; };
  expect(await json(`voices/${saved.voiceRef}?sessionId=s1`, null)).toEqual({ ok: true });
  expect(confirmations).toEqual([{ mode: "voice-design", operation: "remove", model: saved.model }]);
});

function officialFixture() {
  const model = {providerID:'personal',modelID:'speech-2.8-hd'};
  provider = {personal:{npm:'@ai-sdk/openai-compatible',env:['CUSTOM_PERSONAL_API_KEY'],options:{baseURL:'https://api.minimax.cn'},
    models:{[model.modelID]:cap('minimax-speech',['text-to-speech','voice-clone','voice-design'],{localNoAuth:false})}}};
  opts.credentials.resolve=async()=> 'fixture';
  let count=0;
  opts.official=()=>({
    async design(_,created){const id=`remote-${++count}`;created(id);calls.push(`design:${id}`);return wav(count);},
    async clone(_,created,file){file('123');created('cloned-private');file(undefined);calls.push('clone');return wav();},
    async speech({voice}){calls.push(`speech:${voice}`);return wav();},
    async remove(id,kind){calls.push(`delete:${kind}:${id}`);},
  });
  return model;
}

test('official: refusal prevents creation; saving B deletes only A and reuses B across restart',async()=>{
  const model=officialFixture();
  const body={...design,model};
  expect((await json('models?mode=voice-design')).models[0]).toMatchObject({canSave:true,ref:model});
  approved=false;
  await waitFor((await submit({...body,clientRequestId:'refused'})).jobId,'cancelled');
  expect(calls).toEqual(['confirm:design-remote']);
  approved=true;
  const row=await waitFor((await submit(body)).jobId,'preview_ready');
  expect(JSON.stringify(row)).not.toContain('remote-');
  const request={...save,jobId:row.jobId,candidateId:row.candidates![1].candidateId};
  const result=await json('voices',request);
  expect(await json('voices',request)).toEqual(result);
  await service.dispose();await setup();
  expect(calls.slice(1)).toEqual(['confirm:design-remote','design:remote-1','design:remote-2','confirm:save-remote','delete:designed:remote-1']);
  await waitFor((await submit({...speech,...result})).jobId,'succeeded');
  expect(calls.at(-1)).toBe('speech:remote-2');
  await dispatch(`voices/${result.voiceRef}?sessionId=s1`,null);
  expect(calls.at(-1)).toBe('delete:designed:remote-2');
});

test('official: cleanup failure remains retryable without touching the saved candidate',async()=>{
  const model=officialFixture();
  const factory=opts.official!;
  opts.official=options=>({...factory(options),async remove(){throw Error('offline');}});
  const row=await waitFor((await submit({...design,model})).jobId,'preview_ready');
  await json('voices',{...save,jobId:row.jobId,candidateId:row.candidates![0].candidateId});
  await service.dispose();await setup();
  const item=(await json('jobs?sessionId=s1')).items[0];
  expect(item.error.code).toBe('cleanup_pending');
  opts.official=factory;
  await dispatch(`jobs/${row.jobId}/audition?sessionId=s1`,null);
  expect(calls.filter(c=>c.startsWith('delete:'))).toEqual(['delete:designed:remote-2']);
  expect((await json('jobs?sessionId=s1')).items[0].error).toBeUndefined();
});

test('official clone: no transcript, ten seconds minimum, no formal speech for MiniMax preview',async()=>{
  const model=officialFixture();
  const bytes=Buffer.alloc(160044,1);
  wav().copy(bytes,0,0,44);bytes.writeUInt32LE(bytes.length-8,4);bytes.writeUInt32LE(bytes.length-44,40);
  const {referenceText,...input}=clone;
  await expect(submit({...input,model})).rejects.toMatchObject({status:422});
  const body={...input,model,sample:{mime:'audio/wav',base64:bytes.toString('base64')}};
  await expect(submit({...body,referenceText})).rejects.toMatchObject({status:400});
  const row=await waitFor((await submit(body)).jobId,'preview_ready');
  expect(calls).toEqual(['confirm:clone-remote','clone']);
  await dispatch(`jobs/${row.jobId}/audition?sessionId=s1`,null);
  expect(calls.at(-1)).toBe('delete:cloned:cloned-private');
});

test("auditions expire after 15 minutes; discard is idempotent and remote cleanup observes binding", async () => {
  const { jobId, expiresAt } = await waitFor((await submit(clone)).jobId, "preview_ready");
  expect(expiresAt).toBe(clock + 900_000);
  expect((await json("jobs?sessionId=s1")).items[0].expiresAt).toBe(expiresAt);
  const path = `jobs/${jobId}/audition?sessionId=s1`;
  clock += 900_001;
  await expect(dispatch(path)).rejects.toMatchObject({ status: 410 });
  const expired = (await json(`jobs/${jobId}?sessionId=s1`)).job;
  expect(expired.status).toBe("expired");
  expect(expired.expiresAt).toBeUndefined();
  await dispatch(path, null);
  expect(calls.filter(c => c.startsWith("remove"))).toHaveLength(1);
  const second = await waitFor((await submit({ ...clone, clientRequestId: "next" })).jobId, "preview_ready");
  remote = "http://localhost:8080";
  await expect(dispatch(`jobs/${second.jobId}/audition?sessionId=s1`, null)).rejects.toMatchObject({ code: "cleanup_pending" });
  expect(calls.filter(c => c.startsWith("remove"))).toHaveLength(1);
});

test("preset audio is an exclusive, registered file; aliases, substitution, missing and unregistered files fail closed", async () => {
  enroll = false;
  const { voiceRef } = (await json(voices)).items[0];
  await expect(submit({ ...speech, voiceRef: "preset-fake" })).rejects.toMatchObject({ code: "voice_model_mismatch" });
  const body = { ...speech, voiceRef };
  const { jobId } = await submit(body);
  const job = await waitFor(jobId, "succeeded");
  const path = job.artifact!.path;
  expect(path).toBe(`artifacts/jugglework-audio-${jobId}.wav`);
  expect((await submit(body)).jobId).toBe(jobId);
  expect(calls).toEqual(["speech:voicebox:configured"]);
  const preview = `preview?path=${path}`;
  expect((await dispatch(preview)).headers.get("content-type")).toBe("audio/wav");
  const actual = join(root, path), alias = join(root, "other.wav");
  expect(await readFile(actual)).toEqual(wav(7));
  await link(actual, alias);
  await expect(dispatch(preview)).rejects.toMatchObject({ status: 404 });
  await expect(dispatch("preview?path=other.wav")).rejects.toMatchObject({ status: 404 });
  await unlink(alias);
  await writeFile(actual, wav(4));
  await expect(dispatch(preview)).rejects.toMatchObject({ status: 404 });
  await unlink(actual);
  expect(await json("assets")).toEqual({ items: [] });
});

test("cancel stops the pending design request, keeping the first successful clip", async () => {
  const original = opts.adapter!;
  const started = Promise.withResolvers<void>();
  opts.adapter = options => ({ ...original(options), async design({ signal }) {
    if (!calls.length) { calls.push("design"); return wav(); }
    started.resolve();
    return new Promise<Uint8Array>((_, reject) => signal.addEventListener("abort", () => reject(new Error("private"))));
  } });
  const { jobId } = await submit(design);
  await started.promise;
  await json(`jobs/${jobId}/cancel`, { sessionId: "s1" });
  const row = await waitFor(jobId, "preview_ready");
  expect(row.candidates?.map(c => c.status)).toEqual(["ready", "cancelled"]);
  await service.dispose(); await setup();
  expect((await json(`jobs/${jobId}?sessionId=s1`)).job.status).toBe("expired");
});
