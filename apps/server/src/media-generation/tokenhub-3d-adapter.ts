import { protectedMediaFetch } from "../protected-media-fetch.js";
import { externalFetch } from "../server-fetch.js";
import { MAX_GLB_BYTES } from "./three-d-files.js";

type TokenHub3DAdapterOptions = {
  modelID: string;
  credential: () => Promise<string | null>;
  beforeDispatch?: () => void;
  fetchImpl?: typeof fetch;
};

type TokenHub3DState =
  | { status: "queued" | "in_progress" }
  | { status: "failed"; error: string }
  | { status: "completed"; url: string; credits?: number };

const API = "https://tokenhub.tencentmaas.com/v1/api/3d";
const MAX_API_BYTES = 1024 * 1024;
const COS_HOST = /^[a-z0-9][a-z0-9-]{0,62}\.cos\.(?:[a-z]{2}-[a-z0-9-]+|accelerate)\.myqcloud\.com$/;
const utf8 = new TextDecoder("utf-8", { fatal: true });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkCosUrl(value: string): void {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("3D 模型下载地址无效"); }
  if (url.protocol !== "https:" || url.username || url.password || url.port || !COS_HOST.test(url.hostname)
    || url.pathname === "/" || /[\s\\#]/.test(value)) {
    throw new Error("3D 模型下载地址不受信任");
  }
}

class SizeLimitError extends Error {}
export class ThreeDSubmissionRejected extends Error {}

// Content-Length may be absent or describe compressed bytes. Always bound the stream itself.
async function readLimited(response: Response, limit: number, signal: AbortSignal): Promise<Uint8Array> {
  if (Number(response.headers.get("content-length")) > limit) {
    void response.body?.cancel().catch(() => undefined);
    throw new SizeLimitError();
  }
  if (!response.body) throw new Error("响应为空");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > limit) throw new SizeLimitError();
      chunks.push(chunk.value);
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length);
}

// Check extensions as well as core buffers/images; never resolve a relative path or remote URI.
function selfContained(value: unknown, depth = 0): boolean {
  if (depth > 128) return false;
  if (Array.isArray(value)) return value.every(item => selfContained(item, depth + 1));
  if (!isRecord(value)) return true;
  for (const [key, item] of Object.entries(value)) {
    if (/^ur[il]$/i.test(key)) {
      if (typeof item !== "string" || !/^data:(?:application\/(?:octet-stream|gltf-buffer)|image\/(?:png|jpeg|webp|avif|ktx2));base64,[A-Za-z0-9+/]+={0,2}$/.test(item)) return false;
    } else if (!selfContained(item, depth + 1)) return false;
  }
  return true;
}

function validGlb(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 20) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (offset: number) => view.getUint32(offset, true);
  if (u32(0) !== 0x46546c67 || u32(4) !== 2 || u32(8) !== bytes.length) return false;

  // GLB 2.0: one JSON chunk and at most one aligned BIN chunk, no trailing payload.
  const jsonEnd = 20 + u32(12);
  if (u32(16) !== 0x4e4f534a || jsonEnd % 4 || jsonEnd > bytes.length) return false;
  let binLength = 0;
  if (jsonEnd < bytes.length) {
    if (jsonEnd + 8 > bytes.length || u32(jsonEnd + 4) !== 0x004e4942) return false;
    binLength = u32(jsonEnd);
    if (!binLength || binLength % 4 || jsonEnd + 8 + binLength !== bytes.length) return false;
  }

  let doc: unknown;
  try { doc = JSON.parse(utf8.decode(bytes.subarray(20, jsonEnd))); } catch { return false; }
  if (!isRecord(doc) || !isRecord(doc.asset) || doc.asset.version !== "2.0" || !selfContained(doc)) return false;
  const buffers = doc.buffers === undefined ? [] : doc.buffers;
  if (!Array.isArray(buffers)) return false;
  if (binLength && (!isRecord(buffers[0]) || buffers[0].uri !== undefined)) return false;
  for (const [index, buffer] of buffers.entries()) {
    if (!isRecord(buffer) || typeof buffer.byteLength !== "number" || !Number.isSafeInteger(buffer.byteLength) || buffer.byteLength <= 0) return false;
    if (buffer.uri === undefined && (index !== 0 || binLength < buffer.byteLength || binLength - buffer.byteLength > 3)) return false;
  }
  if (doc.images === undefined) return true;
  if (!Array.isArray(doc.images)) return false;
  return doc.images.every(image => {
    if (!isRecord(image)) return false;
    if (image.uri !== undefined) return image.bufferView === undefined;
    const index = image.bufferView;
    return typeof index === "number" && Number.isInteger(index) && index >= 0
      && Array.isArray(doc.bufferViews) && index < doc.bufferViews.length;
  });
}

export class TokenHub3DAdapter {
  constructor(private readonly options: TokenHub3DAdapterOptions) {}

  private async post(action: "submit" | "query", fields: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    const { modelID, credential, beforeDispatch, fetchImpl } = this.options;
    if (modelID !== "hy-3d-3.6-flash" && modelID !== "hy-3d-3.6") throw new Error("不支持的 3D 模型");
    if (signal.aborted) throw new ThreeDSubmissionRejected("3D 请求已取消");
    let key: string | undefined;
    try { key = (await credential())?.trim(); } catch { throw new Error("无法读取 3D 模型凭证"); }
    if (!key || /[\r\n]/.test(key)) throw new Error("3D 模型凭证缺失或无效");

    const url = `${API}/${action}`;
    const init: RequestInit = {
      method: "POST", redirect: "error", signal,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: modelID, ...fields }),
    };
    // Mark dispatch only after the scope guard succeeds, including after Electron transport resolution.
    let dispatched = false;
    const guard = () => {
      signal.throwIfAborted();
      beforeDispatch?.();
      signal.throwIfAborted();
      dispatched = true;
    };
    const uncertain = action === "submit" ? "submission_unknown" : "3D 任务查询失败";
    let response: Response;
    try {
      if (fetchImpl) {
        guard();
        response = await fetchImpl(url, init);
      } else {
        response = await externalFetch(url, init, guard);
      }
    } catch {
      if (!dispatched) throw new ThreeDSubmissionRejected(signal.aborted ? "3D 请求已取消" : "3D 请求未获授权");
      throw new Error(uncertain);
    }
    if (!response.ok || response.redirected) {
      void response.body?.cancel().catch(() => undefined);
      if (response.redirected || response.status < 400 || response.status === 408 || response.status >= 500) throw new Error(uncertain);
      if (action === "submit") throw new ThreeDSubmissionRejected(`3D 提交被拒绝（HTTP ${response.status}）`);
      throw new Error(`3D 查询被拒绝（HTTP ${response.status}）`);
    }
    try {
      return JSON.parse(utf8.decode(await readLimited(response, MAX_API_BYTES, signal)));
    } catch {
      throw new Error(uncertain);
    }
  }

  async submit(input: { prompt?: string; image?: Uint8Array }, signal: AbortSignal): Promise<string> {
    const prompt = input.prompt?.trim();
    if (Boolean(prompt) === Boolean(input.image) || input.image?.byteLength === 0) {
      throw new Error("请提供文字提示或一张图片，二选一");
    }
    const payload = await this.post("submit", {
      ...(input.image ? { image_base64: Buffer.from(input.image).toString("base64") } : { prompt }),
      generate_type: "Normal", tex_res: "2k", face_count: 20000,
    }, signal);
    const id = isRecord(payload) && typeof payload.id === "string" ? payload.id.trim() : "";
    if (!id) throw new Error("submission_unknown");
    return id;
  }

  async query(id: string, signal: AbortSignal): Promise<TokenHub3DState> {
    if (!id.trim()) throw new Error("缺少 3D 任务 ID");
    const payload = await this.post("query", { id }, signal);
    if (!isRecord(payload)) throw new Error("3D 任务响应无效");
    switch (payload.status) {
      case "queued":
      case "in_progress": return { status: payload.status };
      case "failed": return { status: "failed", error: "3D 模型生成失败" };
      case "completed": {
        const glb = Array.isArray(payload.data) && payload.data.find(item => isRecord(item) && item.type === "glb");
        if (!isRecord(glb) || typeof glb.url !== "string") throw new Error("3D 任务未返回 GLB 文件");
        checkCosUrl(glb.url);
        const credits = payload.result_credit_consumed;
        return { status: "completed", url: glb.url,
          ...(typeof credits === "number" && Number.isFinite(credits) && credits >= 0 ? { credits } : {}) };
      }
      default: throw new Error("未知的 3D 任务状态");
    }
  }

  async download(url: string, signal: AbortSignal): Promise<Uint8Array> {
    checkCosUrl(url);
    let bytes: Uint8Array;
    try {
      signal.throwIfAborted();
      const response = this.options.fetchImpl
        ? await this.options.fetchImpl(url, { method: "GET", signal, redirect: "error", credentials: "omit" })
        : await protectedMediaFetch(url, { signal, maxRedirects: 0 });
      if (response.status !== 200 || response.redirected) {
        void response.body?.cancel().catch(() => undefined);
        throw new Error("3D 模型下载失败");
      }
      bytes = await readLimited(response, MAX_GLB_BYTES, signal);
    } catch (error) {
      if (error instanceof SizeLimitError) throw new Error("3D 模型超过 64 MiB 限制");
      throw new Error(signal.aborted ? "3D 模型下载已取消" : "3D 模型下载失败");
    }
    if (!validGlb(bytes)) throw new Error("GLB 文件无效或包含外部资源");
    return bytes;
  }
}
