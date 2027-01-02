import { externalFetch, loopbackFetch } from "../server-fetch.js";

type SoundAdapterOptions = {
  baseURL: string;
  apiKey?: string;
  protocol: string;
  modelID: string;
  synthesisModelID?: string;
  fetchImpl?: typeof fetch;
};

type Speech = { text: string; voice: string; format: string; speed?: number; language?: string; signal: AbortSignal };
type Design = { description: string; sampleText: string; language: string; signal: AbortSignal };
type Enrollment = {
  name: string;
  language: string;
  bytes: Uint8Array;
  mime: string;
  referenceText: string;
  signal: AbortSignal;
};

const MAX_SAMPLE = 10 * 1024 * 1024;
const MAX_SPEECH = 32 * 1024 * 1024;
const MAX_METADATA = 64 * 1024;
const WAV = ["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"];
const MP3 = ["audio/mpeg", "audio/mp3"];
type Format = "wav" | "mp3";

function serviceRoot(baseURL: string) {
  let url: URL;
  try {
    if (typeof baseURL !== "string" || baseURL.length > 2048 || !/^https?:\/\/[^/]/i.test(baseURL)
      || /[\s\p{Cc}\\@?#{}]/u.test(baseURL)) throw new Error();
    url = new URL(baseURL);
  } catch { throw new Error("sound_invalid_endpoint"); }
  // Match the desktop's explicit loopback policy, not URL's legacy decimal/hex IPv4 aliases.
  const local = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(baseURL);
  if (url.username || url.password || !(url.protocol === "https:" || (local && url.protocol === "http:"))) {
    throw new Error("sound_invalid_endpoint");
  }
  return { local, root: url.href.replace(/\/+$/, "") };
}

// Text limits are UTF-16 code units. Reject rather than truncate or silently split requests.
function required(value: string, max: number) {
  if (typeof value !== "string" || value.length > max || !value.trim() || value.includes("\0")) {
    throw new Error("sound_invalid_input");
  }
}

function checkLanguage(language: string) {
  required(language, 32);
  if (!/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(language)) throw new Error("sound_invalid_language");
}

// IDs may be used as a single path segment. Never accept paths, escapes, dot segments or display names.
function voiceID(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,255}$/.test(value)) {
    throw new Error("sound_invalid_voice_id");
  }
  return value;
}

// Only a wire-format check. Decoding, duration and silence checks belong to the host.
function matchesFormat(bytes: Uint8Array, format: Format) {
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  switch (format) {
    case "wav": return head.startsWith("RIFF") && head.slice(8) === "WAVE";
    case "mp3": return head.startsWith("ID3") || (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2);
  }
}

function checkAbort(signal: AbortSignal) {
  // Do not propagate signal.reason: the caller or the transport may have included private data.
  if (signal.aborted) throw new DOMException("sound_cancelled", "AbortError");
}

// Content-Length can be absent, false, or refer to compressed bytes. Bound the decoded stream
// independently, without retaining arbitrarily many tiny chunks or their backing buffers.
export async function readLimited(response: Response, limit: number, signal: AbortSignal): Promise<Uint8Array> {
  const declared = response.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
    void response.body?.cancel().catch(() => {});
    throw new Error("sound_response_too_large");
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  let bytes = new Uint8Array();
  let size = 0;
  try {
    checkAbort(signal);
    while (true) {
      const { done, value } = await reader.read().catch(() => {
        checkAbort(signal);
        throw new Error("sound_response_interrupted");
      });
      checkAbort(signal);
      if (done) break;
      const next = size + value.byteLength;
      if (next > limit) throw new Error("sound_response_too_large");
      if (next > bytes.length) {
        const grown = new Uint8Array(Math.min(limit, Math.max(4096, next, bytes.length * 2)));
        grown.set(bytes);
        bytes = grown;
      }
      bytes.set(value, size);
      size = next;
    }
    if (declared !== null && !response.headers.has("content-encoding") && Number(declared) !== size) {
      throw new Error("sound_response_interrupted");
    }
    return bytes.subarray(0, size);
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

function metadata(bytes: Uint8Array): Record<string, unknown> {
  try {
    const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (data && typeof data === "object" && !Array.isArray(data) && !("error" in data)
      && !("success" in data && data.success === false)) return data as Record<string, unknown>;
  } catch { /* A JSON parser error can quote private response text. */ }
  throw new Error("sound_invalid_response");
}

/**
 * JuggleWork self-hosted bridge contract (NOT an existing Qwen or VoxCPM HTTP standard):
 * POST /v1/audio/voice-design JSON {model, language, response_format:"wav", text, instruct?}
 *   -> WAV bytes. Qwen: instruct=description, text=sampleText. VoxCPM2: text="(description)sampleText".
 * POST /v1/audio/voices multipart {model, name, language, file, reference_text} -> JSON {id:string}.
 *   The bridge atomically stores/rebuilds the Qwen Base clone prompt or VoxCPM2 audio reference.
 * POST /v1/audio/speech JSON {model, input, voice:id, response_format, speed?, language?} -> audio bytes.
 * DELETE /v1/audio/voices/:id -> 200/204 after removing the profile and its dedicated reference.
 * Design always uses modelID. Enrollment/speech use the paired synthesisModelID or the host's
 * independently resolved synthesis row (modelID). The host verifies the pairing before reuse.
 * Language tags (e.g. zh) are mapped to engine-specific names by the bridge. IDs belong to this
 * service identity. The host must check ownership before remove and pass a private, unique enrollment name.
 */
export function createSoundAdapter({ baseURL, apiKey, protocol, modelID, synthesisModelID, fetchImpl }: SoundAdapterOptions) {
  const { local, root } = serviceRoot(baseURL);
  const openai = protocol === "openai-speech";
  const voicebox = protocol === "voicebox-native";
  const qwen = protocol === "qwen3-voice-design";
  const vox = protocol === "voxcpm2-design";
  if (!openai && !voicebox && !qwen && !vox) throw new Error("sound_unsupported_protocol");
  if (!openai && /\/v1$/i.test(root)) throw new Error("sound_service_root_required");
  required(modelID, 256);
  if (synthesisModelID !== undefined) required(synthesisModelID, 256);
  if ((!local && !apiKey) || (apiKey !== undefined && (typeof apiKey !== "string" || apiKey.length > 4096 || /[^\x21-\x7e]/.test(apiKey)))) {
    throw new Error("sound_invalid_credential");
  }
  const send = fetchImpl ?? (local ? loopbackFetch : externalFetch);
  const voices = voicebox ? "/profiles" : "/v1/audio/voices";

  function synthesisModel(): string {
    if (qwen && synthesisModelID === modelID) throw new Error("sound_synthesis_model_mismatch");
    if (qwen) return synthesisModelID ?? modelID;
    if (vox && synthesisModelID && synthesisModelID !== modelID) throw new Error("sound_synthesis_model_mismatch");
    return modelID;
  }

  async function request(path: string, signal: AbortSignal, body: Record<string, unknown> | FormData | undefined,
    limit: number, format?: Format): Promise<Uint8Array> {
    checkAbort(signal);
    const headers: Record<string, string> = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    if (body && !(body instanceof FormData)) headers["Content-Type"] = "application/json";
    let response: Response;
    try {
      response = await send(root + path, {
        method: body ? "POST" : "DELETE", headers, redirect: "error", credentials: "omit", signal,
        body: body instanceof FormData ? body : JSON.stringify(body),
      });
    } catch {
      checkAbort(signal);
      throw new Error("sound_transport_failed");
    }
    const completed = response.status === 200 || (body && response.status === 201) || response.status === 204;
    if (response.redirected || !completed) {
      void response.body?.cancel().catch(() => {});
      checkAbort(signal);
      throw new Error(response.redirected ? "sound_redirect_rejected" : `sound_http_${response.status}`);
    }
    const mime = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    if (format && mime && mime !== "application/octet-stream" && !(format === "wav" ? WAV : MP3).includes(mime)) {
      void response.body?.cancel().catch(() => {});
      throw new Error("sound_invalid_audio");
    }
    const bytes = await readLimited(response, limit, signal);
    checkAbort(signal);
    if (format && !matchesFormat(bytes, format)) throw new Error("sound_invalid_audio");
    return bytes;
  }

  async function remove(voice: string, signal: AbortSignal): Promise<void> {
    if (openai) throw new Error("sound_unsupported_operation");
    const result = await request(`${voices}/${encodeURIComponent(voiceID(voice))}`, signal, undefined, MAX_METADATA);
    if (result.length) metadata(result);
  }

  async function enroll({ name, language, bytes, mime, referenceText, signal }: Enrollment): Promise<string> {
    if (openai) throw new Error("sound_unsupported_operation");
    checkAbort(signal);
    required(name, 100);
    checkLanguage(language);
    required(referenceText, 1000);
    const format = WAV.includes(mime) ? "wav" : MP3.includes(mime) ? "mp3" : null;
    if (!format || !(bytes instanceof Uint8Array) || bytes.byteLength > MAX_SAMPLE || !matchesFormat(bytes, format)) {
      throw new Error("sound_invalid_sample");
    }
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(bytes)], { type: mime }), `sample.${format}`);
    form.set("reference_text", referenceText);
    if (!voicebox) {
      form.set("model", synthesisModel());
      form.set("name", name);
      form.set("language", language);
      return voiceID(metadata(await request(voices, signal, form, MAX_METADATA)).id);
    }

    // Voicebox backend/models.py VoiceProfileCreate takes ISO-639-1 and voice_type="cloned".
    // A model variant is not a default_engine; pin the model on /v1/audio/speech instead.
    const code = language.split("-", 1)[0].toLowerCase();
    if (!/^(zh|en|ja|ko|de|fr|ru|pt|es|it|he|ar|da|el|fi|hi|ms|nl|no|pl|sv|sw|tr)$/.test(code)) {
      throw new Error("sound_invalid_language");
    }
    const profile = metadata(await request(voices, signal, { name, language: code, voice_type: "cloned" }, MAX_METADATA));
    if ((profile.voice_type !== undefined && profile.voice_type !== "cloned") || (profile.name !== undefined && profile.name !== name)
      || (profile.sample_count !== undefined && profile.sample_count !== 0)) throw new Error("sound_invalid_response");
    const id = voiceID(profile.id);
    try {
      const uploaded = await request(`${voices}/${encodeURIComponent(id)}/samples`, signal, form, MAX_METADATA);
      if (uploaded.length) {
        const sample = metadata(uploaded);
        if (sample.profile_id !== undefined && sample.profile_id !== id) throw new Error("sound_invalid_response");
      }
      return id;
    } catch (error) {
      // Never guess an ID or retry a create. Cancellation of the upload must not cancel cleanup.
      try { await remove(id, AbortSignal.timeout(5000)); }
      catch { throw new Error("sound_cleanup_pending"); }
      throw error;
    }
  }

  async function speech({ text, voice, format, speed, language, signal }: Speech): Promise<Uint8Array> {
    required(text, 4096);
    if (language !== undefined) checkLanguage(language);
    if ((format !== "wav" && format !== "mp3") || (speed !== undefined && (!Number.isFinite(speed) || speed < 0.25 || speed > 4))) {
      throw new Error("sound_invalid_input");
    }
    // OpenAI Speech has no language field. Voicebox uses the profile's language.
    return request(openai ? "/audio/speech" : "/v1/audio/speech", signal, {
      model: synthesisModel(), input: text, voice: voiceID(voice), response_format: format, speed,
      language: qwen || vox ? language : undefined,
    }, MAX_SPEECH, format);
  }

  async function design({ description, sampleText, language, signal }: Design): Promise<Uint8Array> {
    if (!qwen && !vox) throw new Error("sound_unsupported_operation");
    required(description, 1000);
    required(sampleText, 1000);
    checkLanguage(language);
    if (vox && /[()（）]/.test(description)) throw new Error("sound_invalid_description");
    return request("/v1/audio/voice-design", signal, {
      model: modelID, language, response_format: "wav",
      ...(qwen ? { instruct: description, text: sampleText } : { text: `(${description})${sampleText}` }),
    }, MAX_SAMPLE, "wav");
  }

  return { speech, design, enroll, remove };
}
