import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import type { OfficialTransport, OfficialClient } from "./official-audio.js";

const MAX_SPEECH = 32 * 1024 * 1024;
const MAX_SAMPLE = 10 * 1024 * 1024;
const MAX_METADATA = 64 * 1024;

function required(value: string, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) {
    throw new Error("sound_invalid_input");
  }
}

function voiceID(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,255}$/.test(id);
}

function fileID(id: unknown): id is string {
  return typeof id === "string" && /^[1-9]\d{0,18}$/.test(id) && (id.length < 19 || id <= "9223372036854775807");
}

// Only the validated int64 is a raw JSON number. Never round-trip it through Number.
function fileBody(id: string, fields: Record<string, string>) {
  if (!fileID(id)) throw new Error("sound_invalid_input");
  return `{"file_id":${id},${JSON.stringify(fields).slice(1)}`;
}

function hexAudio(hex: unknown, limit: number): Uint8Array {
  if (typeof hex !== "string" || !hex.length || hex.length > limit * 2 || hex.length % 2 || /[^0-9a-fA-F]/.test(hex)) {
    throw new Error("sound_invalid_response");
  }
  return Buffer.from(hex, "hex");
}

async function request<T>(signal: AbortSignal, send: () => Promise<T>): Promise<T> {
  if (signal.aborted) throw new DOMException("sound_cancelled", "AbortError");
  try {
    return await send();
  } catch (error) {
    if (signal.aborted) throw new DOMException("sound_cancelled", "AbortError");
    // Never surface provider text, a signed download URL or an arbitrary abort reason.
    if (error instanceof Error && /^sound_(http_\d{3}|transport_failed|response_interrupted|response_too_large|redirect_rejected|provider_rejected)$/.test(error.message)) {
      throw new Error(error.message);
    }
    throw new Error("sound_invalid_response");
  }
}

export function miniMax(transport: OfficialTransport): OfficialClient {
  async function post(path: string, body: Record<string, unknown> | FormData | string, signal: AbortSignal, limit?: number) {
    const result = await request(signal, () => transport.post(path, body, signal, limit));
    const code = result?.base_resp?.status_code;
    if (!Number.isSafeInteger(code)) throw new Error("sound_invalid_response");
    if (code !== 0) throw new Error("sound_provider_rejected");
    return result;
  }

  async function removeFile(id: string, signal: AbortSignal) {
    const result = await post("/v1/files/delete", fileBody(id, { purpose: "voice_clone" }), signal);
    if (result.file_id !== undefined && result.file_id !== id) throw new Error("sound_invalid_response");
  }

  return {
    async speech({ text, voice, format, speed = 1, signal }) {
      required(transport.model, 256);
      required(text, 4096);
      if (!voiceID(voice) || (format !== "wav" && format !== "mp3") || !Number.isFinite(speed) || speed < 0.5 || speed > 2) {
        throw new Error("sound_invalid_input");
      }
      const { data } = await post("/v1/t2a_v2", {
        model: transport.model, text, stream: false, output_format: "hex",
        voice_setting: { voice_id: voice, speed }, audio_setting: { format },
      }, signal, MAX_SPEECH * 2 + MAX_METADATA);
      if (data?.status !== 2) throw new Error("sound_invalid_response");
      return hexAudio(data.audio, MAX_SPEECH);
    },

    async design({ description, sampleText, signal }, created) {
      required(description, 1000);
      required(sampleText, 500);
      const result = await post("/v1/voice_design", { prompt: description, preview_text: sampleText },
        signal, MAX_SAMPLE * 2 + MAX_METADATA);
      if (!voiceID(result.voice_id)) throw new Error("sound_invalid_response");
      created(result.voice_id);
      return hexAudio(result.trial_audio, MAX_SAMPLE);
    },

    async clone({ bytes, mime, sampleText, signal }, created, file) {
      required(transport.model, 256);
      required(sampleText, 1000);
      const format = mime === "audio/wav" ? "wav" : mime === "audio/mpeg" || mime === "audio/mp3" ? "mp3" : null;
      if (!format || !(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > MAX_SAMPLE) {
        throw new Error("sound_invalid_input");
      }
      const form = new FormData();
      form.set("purpose", "voice_clone");
      form.set("file", new Blob([new Uint8Array(bytes)], { type: mime }), `sample.${format}`);
      const upload = await post("/v1/files/upload", form, signal);
      const id = upload.file?.file_id;
      if (!fileID(id)) throw new Error("sound_invalid_response");
      try {
        file(id);
        const voice = `jw${randomUUID().replaceAll("-", "")}`;
        const result = await post("/v1/voice_clone", fileBody(id, {
          voice_id: voice, text: sampleText, model: transport.model,
        }), signal);
        created(voice);
        if (result.input_sensitive !== undefined) {
          const type = result.input_sensitive?.type;
          if (!Number.isSafeInteger(type)) throw new Error("sound_invalid_response");
          if (type !== 0) throw new Error("sound_provider_rejected");
        }
        const url = result.demo_audio;
        if (typeof url !== "string" || !url.trim()) throw new Error("sound_invalid_response");
        const audio = await request(signal, () => transport.download(url, signal, MAX_SAMPLE));
        if (!(audio instanceof Uint8Array) || !audio.byteLength || audio.byteLength > MAX_SAMPLE) {
          throw new Error("sound_invalid_response");
        }
        return audio;
      } finally {
        // The host owns the voice. The uploaded recording must be removed even on cancellation.
        try {
          await removeFile(id, AbortSignal.timeout(5000));
          file(undefined);
        } catch { throw new Error("sound_cleanup_pending"); }
      }
    },

    async remove(id, kind, signal) {
      if (!voiceID(id) || (kind !== "designed" && kind !== "cloned")) throw new Error("sound_invalid_input");
      await post("/v1/delete_voice", {
        voice_id: id, voice_type: kind === "designed" ? "voice_generation" : "voice_cloning",
      }, signal);
    },
    removeFile,
  };
}
