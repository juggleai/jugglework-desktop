import { expect, mock, test } from "bun:test";
import { createJuggleWorkServerClient } from "../src/app/lib/jugglework-server";
import { directoryServices, mediaServices } from "../src/react-app/shell/workshop-services";

test("no grants: neither server nor directory handles reach the workshop", () => {
  const fake = { unrelatedSecretAccess: mock() } as never;
  expect(Object.keys(mediaServices({ id: "workshop-notes", version: "2.0.0" }, fake, "workspace", "session"))).toEqual([]);
  expect(directoryServices({ capabilities: [] }, fake, "root")).toBeNull();
});

test("media facade binds plugin, version, service, workspace and session; preview is read-only", async () => {
  const generate = mock(async () => ({}));
  const previewFile = mock(async () => ({}));
  const jobs = mock(async () => ({}));
  const workshopMedia = mock(() => ({ generate, jobs, preview: previewFile, unrelated: true }));
  const client = { workshopMedia } as never;
  const grant = { id: "workshop-art", version: "2.1.2", capabilities: ["media:art", "media:../unsafe"] };
  const preview = mediaServices(grant, client, "ws");
  expect(Object.keys(preview)).toEqual(["art"]);
  expect(preview.art.generate).toBeUndefined();
  expect(preview.art.jobs).toBeUndefined();
  await preview.art.preview("object.png");
  expect(previewFile).toHaveBeenCalledWith("object.png");
  const api = mediaServices(grant, client, "ws", "session");
  expect(workshopMedia).toHaveBeenCalledWith("ws", grant.id, grant.version, "art");
  expect(Object.hasOwn(api.art, "unrelated")).toBe(false);
  await api.art.jobs!();
  expect(jobs).toHaveBeenCalledWith("session");
  await api.art.generate!({ mode: "paint", sessionId: "other" });
  expect(generate).toHaveBeenCalledTimes(1);
  expect(generate).toHaveBeenCalledWith({ mode: "paint", sessionId: "session" });
});

const sound = { id: "workshop-sound", version: "2.1.0", capabilities: ["media:audio", "voice:enroll"] };
const server = createJuggleWorkServerClient({ baseUrl: "https://workshop.invalid" });

test("audio requires the sound identity; only an enrolled session gets the extra methods", () => {
  const other = { ...sound, id: "workshop-art" };
  expect(mediaServices(other, server, "ws", "session").audio).toBeUndefined();
  expect(() => server.workshopMedia("ws", other.id, other.version, "audio")).toThrow("invalid_media_scope");
  expect(mediaServices({ ...sound, capabilities: ["voice:enroll"] }, server, "ws", "session").audio).toBeUndefined();
  expect(Object.keys(mediaServices(sound, server, "ws").audio!).sort()).toEqual(["assets", "preview"]);
  const base = ["assets", "generate", "jobs", "models", "preview"];
  const audioOnly = mediaServices({ ...sound, capabilities: ["media:audio"] }, server, "ws", "session");
  expect(Object.keys(audioOnly.audio!).sort()).toEqual(base);
  const both = mediaServices({ ...sound, capabilities: [...sound.capabilities, "media:art"] }, server, "ws", "session");
  expect(Object.keys(both.art).sort()).toEqual(base);
  expect(Object.keys(both.audio!).sort()).toEqual([...base, "voices", "job", "cancel", "audition", "saveVoice", "removeVoice", "discardAudition"].sort());
  expect(Object.isFrozen(both)).toBe(true);
  expect(Object.isFrozen(both.audio)).toBe(true);
});

test("scoped audio maps verbs, session, model keys and binary responses without network access", async () => {
  const previous = globalThis.fetch;
  const calls: { url: string; method?: string; body: unknown }[] = [];
  const bytes = Uint8Array.of(0, 128, 255);
  const model = { providerID: "a&sessionId=bad", modelID: "中文/a +#" };
  const mode = "voice-design";
  const jobId = "08451dff-8411-49bb-bd74-ab58cfaf3adb";
  const candidateId = "0448faee-b688-48de-9561-ac4240aa4ebf";
  const voiceRef = `voice-${jobId}`;
  const sessionId = "ses_1";
  const job = { jobId, model, mode, status: "preview_ready", createdAt: 1, clientRequestId: "r" };
  const input = { model, mode, language: "zh", description: "明亮", sampleText: "你好", candidateCount: 1, clientRequestId: "r" };
  const save = { jobId, candidateId, name: "样本", clientRequestId: "s" };
  const spoof = { sessionId: "bad", toJSON: () => ({ sessionId: "bad" }) };
  const root = "https://workshop.invalid/workspace/ws%201/workshops/workshop-sound/2.1.0/media/audio/";
  let response: Response;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method, body: init.body === undefined ? undefined : JSON.parse(String(init.body)) });
    return response;
  }) as typeof fetch;
  try {
    const audio = mediaServices(sound, server, "ws 1", sessionId).audio!;
    const check = async (call: () => Promise<unknown>, result: unknown, method: string, path: string, body?: unknown) => {
      response = result === bytes ? new Response(bytes, { headers: { "Content-Type": "audio/wav" } }) : Response.json(result);
      const value = await call();
      expect(calls.splice(0)).toEqual([{ url: root + path, method, body }]);
      if (result === bytes) {
        expect(value).toBeInstanceOf(ArrayBuffer);
        expect(new Uint8Array(value as ArrayBuffer)).toEqual(bytes);
      } else expect(value).toEqual(result);
    };
    await check(() => audio.models!(mode), { models: [{ ref: model }] }, "GET", "models?mode=voice-design");
    await check(() => audio.generate!({ ...input, ...spoof }), { job }, "POST", "generate", { ...input, sessionId });
    await check(() => audio.jobs!(), { items: [job] }, "GET", "jobs?sessionId=ses_1");
    await check(() => audio.assets(), { items: [] }, "GET", "assets");
    const file = "作品/音频 #1&2.wav";
    await check(() => mediaServices(sound, server, "ws 1").audio!.preview(file), bytes, "GET", `preview?path=${encodeURIComponent(file)}`);
    const query = { ...model, sessionId: "bad", other: "ignored" };
    await check(() => audio.voices!(query, mode), { items: [{ voiceRef, name: "样本", source: "designed" }] }, "GET",
      `voices?sessionId=ses_1&providerID=${encodeURIComponent(model.providerID)}&modelID=${encodeURIComponent(model.modelID)}&mode=voice-design`);
    await check(() => audio.job!(jobId), { job }, "GET", `jobs/${jobId}?sessionId=ses_1`);
    await check(() => audio.cancel!(jobId), { job }, "POST", `jobs/${jobId}/cancel`, { sessionId });
    const audition = `jobs/${jobId}/audition?sessionId=ses_1`;
    await check(() => audio.audition!(jobId), bytes, "GET", audition);
    await check(() => audio.audition!(jobId, candidateId), bytes, "GET", `${audition}&candidateId=${candidateId}`);
    await check(() => audio.saveVoice!({ ...save, ...spoof, sample: "ignored" }), { voiceRef, model }, "POST", "voices", { ...save, sessionId });
    await check(() => audio.removeVoice!(voiceRef), { ok: true }, "DELETE", `voices/${voiceRef}?sessionId=ses_1`);
    await check(() => audio.discardAudition!(jobId), { ok: true }, "DELETE", audition);
  } finally {
    globalThis.fetch = previous;
  }
});

test("audio rejects path escapes before transport and forwards server errors without retries", async () => {
  const previous = globalThis.fetch;
  const fetch = mock(async () => Response.json({ code: "cleanup_pending", message: "pending" }, { status: 502 }));
  globalThis.fetch = fetch as unknown as typeof globalThis.fetch;
  try {
    const audio = mediaServices(sound, server, "ws", "ses").audio!;
    for (const bad of ["", ".", "..", "../voices", "%2e%2e", "a\\b", "id?sessionId=other", "id#fragment"]) {
      expect(() => audio.removeVoice!(bad)).toThrow("invalid_media_parameters");
      expect(() => audio.discardAudition!(bad)).toThrow("invalid_media_parameters");
      expect(() => audio.cancel!(bad)).toThrow("invalid_media_parameters");
      expect(() => audio.job!(bad)).toThrow("invalid_media_parameters");
      await expect(audio.audition!(bad)).rejects.toThrow("invalid_media_parameters");
    }
    expect(fetch).not.toHaveBeenCalled();
    await expect(audio.removeVoice!("voice-id")).rejects.toMatchObject({ status: 502, code: "cleanup_pending" });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    globalThis.fetch = previous;
  }
});

test("directory adapter binds root and does not forward secondary options or traversal", async () => {
  const list = mock(async () => ({}));
  const reader = directoryServices({ capabilities: ["directory:list"] }, { file: { list } } as never, "root")!;
  for (const path of ["../outside", "/outside", "dir/.hidden", "a\\b", "D:/x"]) {
    expect(() => reader.file.list({ path })).toThrow("invalid_directory");
  }
  await reader.file.list({ path: "art", directory: "other" });
  expect(list).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledWith({ path: "art", directory: "root" });
});
