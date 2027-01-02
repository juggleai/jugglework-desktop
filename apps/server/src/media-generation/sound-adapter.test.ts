import { describe, expect, test } from "bun:test";
import { createSoundAdapter } from "./sound-adapter.js";

const signal = new AbortController().signal;
const speech = { text: "一段新文案。", voice: "voice-1", format: "wav", language: "zh", signal };
const design = { description: "温柔低沉", sampleText: "雾散了。", language: "zh", signal };
// Container headers suffice here; the host performs decode and duration checks separately.
const wav = new TextEncoder().encode("RIFF0000WAVEfmt ");
const mp3 = Uint8Array.of(0xff, 0xfb, 0x90, 0x64);
const enrollment = { name: "temp-1", bytes: wav, mime: "audio/wav", referenceText: design.sampleText, language: "zh", signal };
const audio = () => new Response(wav, { headers: { "content-type": "audio/wav" } });
const empty = () => new Response(null, { status: 204 });
type Options = Parameters<typeof createSoundAdapter>[0];
type Reply = () => Response | Promise<Response>;

function mock(protocol: string, replies: Reply[], options: Partial<Omit<Options, "fetchImpl">> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const reply = replies[calls.length - 1];
    if (!reply) throw new Error("unexpected request");
    return reply();
  }) as typeof fetch;
  const adapter = createSoundAdapter({ baseURL: "http://127.0.0.1:8080/", modelID: "model-1", protocol, ...options, fetchImpl });
  const json = (index: number) => JSON.parse(calls[index].init.body as string);
  const wire = (index: number) => new Request(calls[index].url, calls[index].init);
  return { adapter, calls, json, wire };
}

describe("sound adapter protocols", () => {
  test("OpenAI uses the configured API prefix once and sends only Speech fields", async () => {
    const { adapter, calls, json, wire } = mock("openai-speech", [audio], {
      baseURL: "https://speech.example.test/proxy/v1///", apiKey: "mock-token", modelID: "tts-1",
    });
    expect(await adapter.speech({ ...speech, speed: 1.15 })).toEqual(wav);
    expect(calls[0].url).toBe("https://speech.example.test/proxy/v1/audio/speech");
    expect(calls[0].init).toMatchObject({ method: "POST", redirect: "error", credentials: "omit" });
    expect(calls[0].init.signal).toBe(signal);
    expect(wire(0).headers.get("authorization")).toBe("Bearer mock-token");
    expect(wire(0).headers.get("content-type")).toBe("application/json");
    expect(json(0)).toEqual({ model: "tts-1", input: speech.text, voice: "voice-1", response_format: "wav", speed: 1.15 });
    await expect(adapter.design(design)).rejects.toThrow("unsupported");
    await expect(adapter.enroll(enrollment)).rejects.toThrow("unsupported");
    await expect(adapter.remove("voice-1", signal)).rejects.toThrow("unsupported");
    expect(calls).toHaveLength(1);
  });

  test("Voicebox creates a cloned profile, uploads the exact file and transcript, then speaks and deletes by profile ID", async () => {
    const { adapter, calls, json, wire } = mock("voicebox-native", [
      () => Response.json({ id: "v-2", name: enrollment.name, voice_type: "cloned", sample_count: 0 }),
      () => Response.json({ id: "sample-1", profile_id: "v-2" }), audio, () => Response.json({ message: "ok" }),
    ], { modelID: "qwen-tts-1.7B", baseURL: "http://[::1]:5050" });
    const voice = await adapter.enroll({ ...enrollment, bytes: mp3, mime: "audio/mpeg", language: "zh-CN" });
    expect(voice).toBe("v-2");
    expect(json(0)).toEqual({ name: enrollment.name, language: "zh", voice_type: "cloned" });
    const upload = wire(1);
    expect(upload.headers.get("content-type")).toStartWith("multipart/form-data; boundary=");
    const form = await upload.formData();
    expect([...form.keys()].sort()).toEqual(["file", "reference_text"]);
    expect(form.get("reference_text")).toBe(design.sampleText);
    const file = form.get("file") as File;
    expect(file.name).toBe("sample.mp3");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(mp3);
    expect(await adapter.speech({ ...speech, voice })).toEqual(wav);
    expect(json(2)).toEqual({ model: "qwen-tts-1.7B", input: speech.text, response_format: "wav", voice: "v-2" });
    await adapter.remove(voice, signal);
    expect(calls.map(({ url, init }) => `${init.method} ${url}`)).toEqual([
      "POST http://[::1]:5050/profiles", "POST http://[::1]:5050/profiles/v-2/samples",
      "POST http://[::1]:5050/v1/audio/speech", "DELETE http://[::1]:5050/profiles/v-2",
    ]);
    for (const { init } of calls) {
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).has("authorization")).toBe(false);
    }
    await expect(adapter.design(design)).rejects.toThrow("unsupported");
  });

  for (const protocol of ["qwen3-voice-design", "voxcpm2-design"]) {
    test(`${protocol} separates preview and persistence, reuses the right synthesis model`, async () => {
      const qwen = protocol === "qwen3-voice-design";
      const model = qwen ? "Qwen-Base" : "VoxCPM2";
      const { adapter, calls, json, wire } = mock(protocol, [
        audio, () => Response.json({ id: "voice:123" }, { status: 201 }),
        () => new Response(mp3, { headers: { "content-type": "audio/mpeg" } }), empty,
      ], { modelID: qwen ? "VoiceDesign" : model, synthesisModelID: qwen ? model : undefined, baseURL: "http://localhost/bridge" });
      const bytes = await adapter.design(design);
      expect(bytes).toEqual(wav);
      expect(calls).toHaveLength(1);
      expect(json(0)).toEqual(qwen
        ? { model: "VoiceDesign", language: "zh", instruct: "温柔低沉", text: "雾散了。", response_format: "wav" }
        : { model: "VoxCPM2", language: "zh", text: "(温柔低沉)雾散了。", response_format: "wav" });
      const voice = await adapter.enroll({ ...enrollment, bytes });
      const form = await wire(1).formData();
      const file = form.get("file") as File;
      expect(file.name).toBe("sample.wav");
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(wav);
      form.delete("file");
      expect(Object.fromEntries(form)).toEqual({ model, name: enrollment.name, language: "zh", reference_text: "雾散了。" });
      expect(await adapter.speech({ ...speech, voice, format: "mp3" })).toEqual(mp3);
      expect(json(2)).toEqual({ model, input: speech.text, language: "zh", response_format: "mp3", voice: "voice:123" });
      await adapter.remove(voice, signal);
      expect(calls.map(({ url, init }) => `${init.method} ${new URL(url).pathname}`)).toEqual([
        "POST /bridge/v1/audio/voice-design", "POST /bridge/v1/audio/voices",
        "POST /bridge/v1/audio/speech", "DELETE /bridge/v1/audio/voices/voice%3A123",
      ]);
      expect(calls.every(({ init }) => init.redirect === "error")).toBe(true);
    });
  }

  test("a separately resolved Qwen Base row can reuse a saved voice without the design model", async () => {
    const { adapter, json, wire } = mock("qwen3-voice-design", [() => Response.json({ id: "base-profile" }), audio], { modelID: "Qwen-Base" });
    const voice = await adapter.enroll(enrollment);
    expect((await wire(0).formData()).get("model")).toBe("Qwen-Base");
    await adapter.speech({ ...speech, voice });
    expect(json(1)).toMatchObject({ model: "Qwen-Base", voice: "base-profile", input: speech.text });
  });

  test("rejects incompatible pairings and a spliced VoxCPM2 description delimiter", async () => {
    const qwen = mock("qwen3-voice-design", [], { synthesisModelID: "model-1" });
    await expect(qwen.adapter.enroll(enrollment)).rejects.toThrow("mismatch");
    expect(qwen.calls).toHaveLength(0);
    const vox = mock("voxcpm2-design", [], { synthesisModelID: "other" });
    await expect(vox.adapter.enroll(enrollment)).rejects.toThrow("mismatch");
    await expect(vox.adapter.design({ ...design, description: "描述)插入" })).rejects.toThrow("invalid_description");
    expect(vox.calls).toHaveLength(0);
  });
});

describe("sound adapter boundaries", () => {
  test("refuses unsafe destinations, bearer injection, missing remote authentication and unknown protocols", () => {
    for (const baseURL of ["http://api.example.test", "http://127.0.0.1.evil.test", "http://localhost@evil.test", "http://2130706433",
      "http://192.168.0.1", "file://localhost/x", "ftp://127.0.0.1", "https://user:password@example.test",
      "https://host.test/?key=private", "https://host.test/#private", "https://host.test\\path", "not-a-url"]) {
      expect(() => mock("openai-speech", [], { baseURL, apiKey: "mock" })).toThrow("sound_invalid_endpoint");
    }
    expect(() => mock("openai-speech", [], { baseURL: "https://speech.example.test" })).toThrow("credential");
    expect(() => mock("openai-speech", [], { apiKey: "mock\r\nX-Test: injected" })).toThrow("credential");
    expect(() => mock("voicebox-native", [], { baseURL: "http://localhost/v1" })).toThrow("root");
    expect(() => mock("typo", [])).toThrow("unsupported_protocol");
  });

  test("rejects invalid or oversized input before making even a profile request", async () => {
    const { adapter, calls } = mock("voicebox-native", []);
    for (const patch of [{ text: " " }, { text: "字".repeat(4097) }, { voice: "" }, { speed: NaN }, { speed: 4.1 }, { format: "json" }]) {
      await expect(adapter.speech({ ...speech, ...patch })).rejects.toThrow();
    }
    for (const patch of [{ name: "x".repeat(101) }, { referenceText: " " }, { referenceText: "x".repeat(1001) },
      { language: "auto" }, { mime: "text/plain" }, { bytes: mp3 }, { bytes: new Uint8Array(0) },
      { bytes: new Uint8Array(10 * 1024 * 1024 + 1) }]) {
      await expect(adapter.enroll({ ...enrollment, ...patch })).rejects.toThrow();
    }
    await expect(adapter.speech({ ...speech, signal: AbortSignal.abort("private") })).rejects.toThrow("sound_cancelled");
    expect(calls).toHaveLength(0);
  });

  test("never uses an unsafe/ambiguous creation response for upload or deletion", async () => {
    for (const id of [".", "..", "../other", "a%2fb", "?key=a", "x#y", "", "x".repeat(257), 23]) {
      const { adapter, calls } = mock("voicebox-native", [() => Response.json({ id })]);
      await expect(adapter.enroll(enrollment)).rejects.toThrow("invalid_voice_id");
      if (typeof id === "string") await expect(adapter.remove(id, signal)).rejects.toThrow("invalid_voice_id");
      expect(calls).toHaveLength(1);
    }
    const { adapter, calls } = mock("voicebox-native", [() => Response.json({ id: "old", sample_count: 1 })]);
    await expect(adapter.enroll(enrollment)).rejects.toThrow("invalid_response");
    expect(calls).toHaveLength(1);
  });

  test("redacts HTTP, redirect, transport, stream and JSON errors without following or retrying", async () => {
    const secret = "mock-private";
    const { adapter, calls } = mock("voxcpm2-design", [
      () => new Response(secret, { status: 401, statusText: secret }),
      () => Response.redirect("https://other.example.test/" + secret, 307),
      () => Object.defineProperty(audio(), "redirected", { value: true }),
      () => { throw new Error(secret); },
      () => new Response(new ReadableStream({ start(controller) { controller.error(new Error(secret)); } })),
      () => new Response(`{"id":"${secret}`),
    ], { apiKey: secret });
    for (const code of ["sound_http_401", "sound_http_307", "sound_redirect_rejected", "sound_transport_failed", "sound_response_interrupted", "sound_invalid_response"]) {
      const error = await adapter.enroll(enrollment).catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(code);
      expect((error as Error).cause).toBeUndefined();
    }
    expect(calls).toHaveLength(6);
    expect(calls.every(({ init }) => init.redirect === "error")).toBe(true);
  });

  test("bounds declared and streamed sizes even with missing or false Content-Length, and cancels the reader", async () => {
    let cancelled = 0;
    const stream = (pieces: Uint8Array[], length?: string) => new Response(new ReadableStream({
      start(controller) { for (const piece of pieces) controller.enqueue(piece); },
      cancel() { cancelled++; },
    }), { headers: length ? { "Content-Length": length } : {} });
    const { adapter } = mock("voxcpm2-design", [
      () => stream([], String(32 * 1024 * 1024 + 1)),
      () => stream([wav, new Uint8Array(10 * 1024 * 1024)], "16"),
      () => stream([new Uint8Array(65536), Uint8Array.of(1)]),
      () => stream([], "65537"),
    ]);
    await expect(adapter.speech(speech)).rejects.toThrow("too_large");
    await expect(adapter.design(design)).rejects.toThrow("too_large");
    await expect(adapter.enroll(enrollment)).rejects.toThrow("too_large");
    await expect(adapter.remove("id", signal)).rejects.toThrow("too_large");
    expect(cancelled).toBe(4);
  });

  test("reassembles multi-chunk bodies and accepts an exact-limit metadata response", async () => {
    const { adapter } = mock("voxcpm2-design", [
      () => new Response(new ReadableStream({ start(controller) {
        controller.enqueue(wav.slice(0, 3));
        controller.enqueue(wav.slice(3));
        controller.enqueue(new Uint8Array(8192));
        controller.close();
      } })),
      () => new Response('{"id":"v"}'.padEnd(65536), { headers: { "content-length": "65536" } }),
    ]);
    const bytes = await adapter.design(design);
    expect(bytes.length).toBe(8192 + wav.length);
    expect(bytes.slice(0, wav.length)).toEqual(wav);
    expect(await adapter.enroll({ ...enrollment, bytes })).toBe("v");
  });

  test("rejects empty, truncated and wrong-format responses, including disguised error pages", async () => {
    const { adapter } = mock("voxcpm2-design", [empty, () => new Response(mp3),
      () => new Response(wav, { headers: { "Content-Type": "text/html" } }),
      () => new Response("<html>private</html>", { headers: { "Content-Type": "audio/wav" } }),
      () => new Response(wav, { headers: { "Content-Length": "2000" } }),
    ]);
    for (let i = 0; i < 4; i++) await expect(adapter.design(design)).rejects.toThrow("invalid_audio");
    await expect(adapter.speech(speech)).rejects.toThrow("interrupted");
  });
});

describe("Voicebox rollback", () => {
  test("deletes exactly the new profile when sample upload fails or has a mismatched acknowledgement", async () => {
    for (const reply of [() => new Response("private", { status: 422 }), () => Response.json({ profile_id: "other" }),
      () => { throw new Error("private"); }]) {
      const { adapter, calls } = mock("voicebox-native", [() => Response.json({ id: "created" }), reply, empty]);
      await expect(adapter.enroll(enrollment)).rejects.toThrow(/^sound_/);
      expect(calls).toHaveLength(3);
      expect(calls[2].init.method).toBe("DELETE");
      expect(calls[2].url).toBe("http://127.0.0.1:8080/profiles/created");
    }
  });

  test("cancelling a stalled response cleans up with a fresh signal", async () => {
    const controller = new AbortController();
    let cancelled = false;
    const { adapter, calls } = mock("voicebox-native", [() => Response.json({ id: "created" }),
      () => new Response(new ReadableStream({
        pull() { setTimeout(() => controller.abort(new Error("private")), 0); },
        cancel() { cancelled = true; },
      })), empty,
    ]);
    await expect(adapter.enroll({ ...enrollment, signal: controller.signal })).rejects.toThrow("sound_cancelled");
    expect(cancelled).toBe(true);
    expect(calls[2].init.method).toBe("DELETE");
    expect(calls[2].init.signal?.aborted).toBe(false);
  });

  test("reports pending cleanup if rollback fails; never guesses or retries an unknown create", async () => {
    const fail = () => { throw new Error("private detail"); };
    const { adapter, calls } = mock("voicebox-native", [() => Response.json({ id: "created" }), fail, fail, fail]);
    await expect(adapter.enroll(enrollment)).rejects.toThrow("sound_cleanup_pending");
    expect(calls).toHaveLength(3);
    await expect(adapter.enroll(enrollment)).rejects.toThrow("sound_transport_failed");
    expect(calls).toHaveLength(4);
  });
});
