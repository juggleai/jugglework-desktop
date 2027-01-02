import { describe, expect, test } from "bun:test";
import type { OfficialTransport } from "./official-audio.js";
import { miniMax } from "./minimax-audio.js";

const signal = new AbortController().signal;
const model = "speech-02-hd";
const speech = { text: "合成测试", voice: "voice-1", format: "wav", signal };
const design = { description: "低沉温和", sampleText: "第一行\n\"第二行\"", language: "zh", signal };
const clone = { bytes: Uint8Array.of(1, 2, 3), mime: "audio/wav", sampleText: design.sampleText, language: "zh", signal };
const ok = { base_resp: { status_code: 0 } };
const rejected = { base_resp: { status_code: 1001, status_msg: "private provider message" } };
const id = "9223372036854775807";
const upload = { ...ok, file: { file_id: id } };
const demo = { ...ok, input_sensitive: { type: 0 }, demo_audio: "https://filecdn.minimax.chat/mock.mp3" };
const preview = Uint8Array.of(0xff, 0x00, 0xab);
const MiB = 1024 * 1024;

function mock(replies: Record<string, unknown>[], audio: Uint8Array | Error = preview) {
  const posts: Parameters<OfficialTransport["post"]>[] = [];
  const downloads: Parameters<OfficialTransport["download"]>[] = [];
  const events: string[] = [];
  const voices: string[] = [];
  const created = (voice: string) => { events.push("created"); voices.push(voice); };
  const file = (value?: string) => { events.push(value === undefined ? "cleared" : `file:${value}`); };
  const client = miniMax({
    model,
    async post(...args) {
      events.push(args[0]);
      posts.push(args);
      const reply = replies[posts.length - 1];
      if (!reply) throw new Error("unexpected request");
      return reply;
    },
    async download(...args) {
      events.push("download");
      downloads.push(args);
      if (audio instanceof Error) throw audio;
      return audio;
    },
  });
  return { client, posts, downloads, events, voices, created, file };
}

describe("MiniMax speech and design", () => {
  test("sends non-streaming wav/mp3 requests and decodes complete hex only", async () => {
    for (const [format, speed] of [["wav", 0.5], ["mp3", 2], ["wav", undefined]] as const) {
      const { client, posts } = mock([{ ...ok, data: { status: 2, audio: "ff00Ab" } }]);
      expect([...await client.speech({ ...speech, format, speed })]).toEqual([...preview]);
      expect(posts[0]).toEqual(["/v1/t2a_v2", {
        text: speech.text, model, stream: false, output_format: "hex",
        voice_setting: { voice_id: speech.voice, speed: speed ?? 1 }, audio_setting: { format },
      }, signal, 64 * MiB + 65536]);
    }
    for (const data of [{ status: 1, audio: "ab" }, { status: "2", audio: "ab" }, { status: 2, audio: "ab".repeat(32 * MiB + 1) }]) {
      await expect(mock([{ ...ok, data }]).client.speech(speech)).rejects.toThrow(/^sound_invalid_response$/);
    }
  });

  test("rejects bad parameters before sending anything", async () => {
    const { client, posts, created, file } = mock([]);
    for (const change of [{ speed: 0.49 }, { speed: 2.01 }, { speed: NaN }, { voice: "" }, { format: "pcm" }, { text: " " }]) {
      await expect(client.speech({ ...speech, ...change })).rejects.toThrow("sound_invalid_input");
    }
    await expect(client.design({ ...design, sampleText: "文".repeat(501) }, created)).rejects.toThrow("sound_invalid_input");
    await expect(client.clone({ ...clone, mime: "text/plain" }, created, file)).rejects.toThrow("sound_invalid_input");
    await expect(client.clone({ ...clone, bytes: new Uint8Array() }, created, file)).rejects.toThrow("sound_invalid_input");
    await expect(client.remove("../voice", "designed", signal)).rejects.toThrow("sound_invalid_input");
    expect(posts).toHaveLength(0);
  });

  test("uses the provider-assigned design ID, including when the preview is unusable", async () => {
    const input = { ...design, sampleText: "文".repeat(500) };
    const result = { ...ok, voice_id: "designed-1", trial_audio: "ff00ab" };
    const { client, posts, created, voices } = mock([result]);
    expect([...await client.design(input, created)]).toEqual([...preview]);
    expect(posts[0]).toEqual(["/v1/voice_design", { prompt: input.description, preview_text: input.sampleText }, signal, 20 * MiB + 65536]);
    expect(voices).toEqual([result.voice_id]);
    for (const trial_audio of [undefined, "", "abc", "00gg", "ab".repeat(10 * MiB + 1)]) {
      const m = mock([{ ...result, trial_audio }]);
      await expect(m.client.design(input, m.created)).rejects.toThrow(/^sound_invalid_response$/);
      expect(m.voices).toEqual([result.voice_id]);
      expect(m.events).toEqual(["/v1/voice_design", "created"]);
    }
  });

  test("requires a numeric zero before recording a voice; never echoes provider messages", async () => {
    for (const response of [{}, { base_resp: { status_code: "0" } }, rejected]) {
      const m = mock([{ ...response, voice_id: "untrusted", trial_audio: "ff" }]);
      await expect(m.client.design(design, m.created)).rejects.toThrow(response === rejected
        ? /^sound_provider_rejected$/ : /^sound_invalid_response$/);
      expect(m.voices).toEqual([]);
    }
  });

  test("explicit removal uses the correct voice type and checks the response", async () => {
    const { client, posts } = mock([ok, rejected, {}]);
    await client.remove("v1", "designed", signal);
    await expect(client.remove("v2", "cloned", signal)).rejects.toThrow(/^sound_provider_rejected$/);
    await expect(client.removeFile!(id, signal)).rejects.toThrow(/^sound_invalid_response$/);
    expect(posts[0][0]).toBe("/v1/delete_voice");
    expect(posts[0][1]).toEqual({ voice_id: "v1", voice_type: "voice_generation" });
    expect(posts[1][1]).toEqual({ voice_id: "v2", voice_type: "voice_cloning" });
  });
});

describe("MiniMax clone lifecycle", () => {
  test("tracks both resources, preserves raw int64 tokens and escapes text independently", async () => {
    const m = mock([upload, demo, ok, upload, demo, ok]);
    expect(await m.client.clone(clone, m.created, m.file)).toEqual(preview);
    expect(m.events).toEqual(["/v1/files/upload", `file:${id}`, "/v1/voice_clone", "created", "download", "/v1/files/delete", "cleared"]);
    const form = m.posts[0][1] as FormData;
    expect(form.get("purpose")).toBe("voice_clone");
    const sample = form.get("file") as File;
    expect(sample.name).toBe("sample.wav");
    expect(new Uint8Array(await sample.arrayBuffer())).toEqual(clone.bytes);
    expect(m.voices[0]).toMatch(/^[a-zA-Z][a-zA-Z0-9_-]{7,255}$/);
    for (const i of [1, 2]) {
      const body = m.posts[i][1] as string;
      expect(body).toContain(`"file_id":${id}`);
      expect(JSON.parse(body.replace(id, `"${id}"`))).toEqual(i === 1
        ? { file_id: id, voice_id: m.voices[0], text: clone.sampleText, model }
        : { file_id: id, purpose: "voice_clone" });
    }
    expect(m.downloads).toEqual([[demo.demo_audio, signal, 10 * MiB]]);
    await m.client.clone({ ...clone, mime: "audio/mpeg" }, m.created, m.file);
    expect(m.voices[1]).not.toBe(m.voices[0]);
    expect(((m.posts[3][1] as FormData).get("file") as File).name).toBe("sample.mp3");
  });

  test("never guesses a recording ID or embeds untrusted JSON", async () => {
    for (const value of ["0", "01", "-1", "1e9", "9223372036854775808", '1,"x":0']) {
      const m = mock([{ ...ok, file: { file_id: value } }]);
      await expect(m.client.clone(clone, m.created, m.file)).rejects.toThrow("sound_invalid_response");
      await expect(m.client.removeFile!(value, signal)).rejects.toThrow("sound_invalid_input");
      expect(m.events).toEqual(["/v1/files/upload"]);
    }
    const m = mock([{ ...upload, ...rejected }]);
    await expect(m.client.clone(clone, m.created, m.file)).rejects.toThrow(/^sound_provider_rejected$/);
    expect(m.events).toEqual(["/v1/files/upload"]);
  });

  test("distinguishes clone rejection from a successful creation with a rejected preview", async () => {
    const failed = mock([upload, rejected, ok]);
    await expect(failed.client.clone(clone, failed.created, failed.file)).rejects.toThrow(/^sound_provider_rejected$/);
    expect(failed.events).toEqual(["/v1/files/upload", `file:${id}`, "/v1/voice_clone", "/v1/files/delete", "cleared"]);
    const sensitive = mock([upload, { ...demo, input_sensitive: { type: 1 } }, ok]);
    await expect(sensitive.client.clone(clone, sensitive.created, sensitive.file)).rejects.toThrow(/^sound_provider_rejected$/);
    expect(sensitive.events).toEqual(["/v1/files/upload", `file:${id}`, "/v1/voice_clone", "created", "/v1/files/delete", "cleared"]);
  });

  test("download errors and invalid previews keep the voice recorded and clear only the upload", async () => {
    for (const result of [new Error("private signed URL"), new Uint8Array(), new Uint8Array(10 * MiB + 1)]) {
      const m = mock([upload, demo, ok], result);
      await expect(m.client.clone(clone, m.created, m.file)).rejects.toThrow(/^sound_invalid_response$/);
      expect(m.events.slice(3)).toEqual(["created", "download", "/v1/files/delete", "cleared"]);
    }
  });

  test("cancellation after creation still deletes using an independent live signal", async () => {
    const controller = new AbortController();
    const m = mock([upload, demo, ok]);
    await expect(m.client.clone({ ...clone, signal: controller.signal }, voice => {
      m.created(voice);
      controller.abort("private reason");
    }, m.file)).rejects.toThrow(/^sound_cancelled$/);
    expect(m.posts[1][2]).toBe(controller.signal);
    expect(m.posts[2][2]).not.toBe(controller.signal);
    expect(m.posts[2][2].aborted).toBe(false);
    expect(m.events.slice(3)).toEqual(["created", "/v1/files/delete", "cleared"]);
  });

  test("unconfirmed deletion takes precedence and leaves the file tracked for retry", async () => {
    for (const cleanup of [rejected, {}, { ...ok, file_id: "123" }]) {
      const m = mock([upload, demo, cleanup], cleanup === rejected ? new Error("download failed") : preview);
      await expect(m.client.clone(clone, m.created, m.file)).rejects.toThrow(/^sound_cleanup_pending$/);
      expect(m.events.slice(3)).toEqual(["created", "download", "/v1/files/delete"]);
    }
  });
});
