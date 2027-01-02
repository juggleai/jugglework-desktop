import { createHash } from "node:crypto";
import { parseThreeDGenerationCapabilities } from "@jugglework/types/media-generation";
import { isManagedProvider } from "@jugglework/types/provider-credentials";
import { ApiError } from "../errors.js";
import type { ThreeDExtension, ThreeDInput } from "../extensions/media-generation.js";
import type { WorkspaceProviderCredentialResolver } from "../provider-credential-resolver.js";
import { MediaAccessDenied, requireMediaAccess, type MediaAuthorization } from "./media-service.js";
import { parseThreeDSourceImage, publishGlb, readThreeDImage, validateThreeDImage, type ThreeDSourceImage } from "./three-d-files.js";
import { publicJob, type ThreeDJobs, type ThreeDRow } from "./three-d-jobs.js";
import { ThreeDSubmissionRejected, TokenHub3DAdapter } from "./tokenhub-3d-adapter.js";

type Context = Record<string, unknown>;
type Workspace = { id: string; path: string };
type Mode = ThreeDInput["mode"];
type Model = ThreeDInput["model"];
type WorkshopInput = ThreeDInput | {
  mode: "image-to-3d"; model: Model; clientRequestId: string; sourceImage: ThreeDSourceImage;
};
export type ThreeDHost = {
  decode?: (bytes: Uint8Array) => Promise<{ format: string; width: number; height: number }>;
  confirm: (request: { root: string; model: Model; mode: Mode; source: string; estimatedCny: number }, signal: AbortSignal) => Promise<boolean>;
  confirmAudio?: (input: { mode: string; model: { providerID: string; modelID: string }; operation: string; count?: number }, signal: AbortSignal) => Promise<boolean>;
};
type Options = {
  jobs: ThreeDJobs;
  host?: ThreeDHost;
  workspace: (context: Context, access?: "read") => Promise<Workspace>;
  config: (workspace: Workspace) => Promise<Context>;
  credentials: Pick<WorkspaceProviderCredentialResolver, "resolve" | "organizationProviderProvenance" | "beforeDispatch">;
  bind: (workspaceId: string, sessionId: string, messageId: string, deliveryId: string) => Promise<void>;
  fetchImpl?: typeof fetch;
  now?: () => number;
};
const object = (value: unknown): Context => value && typeof value === "object" && !Array.isArray(value) ? value as Context : {};
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const unavailable = () => ({ ok: false, error: "no_3d_model_available", models: [] });
const invalidImage = () => new ApiError(400, "invalid_3d_image", "请使用单张静态 JPG、PNG 或 WebP 图片，每边 128–5000 像素，最大 6 MiB。");

function submissionSource(input: WorkshopInput) {
  if (!("sourceImage" in input)) {
    const source = input.mode === "text-to-3d" ? input.prompt : input.sourceImagePath;
    return { source, identity: source, reservation: input };
  }
  const { sourceImage, ...request } = input;
  let image: ReturnType<typeof parseThreeDSourceImage>;
  try { image = parseThreeDSourceImage(sourceImage); } catch { throw invalidImage(); }
  const digest = createHash("sha256").update(image.bytes).digest("hex");
  const source = `会话参考图（${image.format.toUpperCase()} · ${digest.slice(0, 12)}）`;
  // Keep the job API source-free: only the display label stands in for the legacy path.
  return { source, identity: { mime: sourceImage.mime, digest }, image, reservation: { ...request, sourceImagePath: source } };
}
export function threeDSessionId(sessionId: unknown) {
  if (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 200) throw new ApiError(400, "3d_session_required", "缺少对话标识。");
  return sessionId;
}
const scopeFor = (workspace: Workspace, context: Context) => ({
  workspaceId: workspace.id, sessionId: threeDSessionId(context.sessionId ?? context.sessionID),
});

export class ThreeDRuntime implements ThreeDExtension {
  private readonly stop = new AbortController();
  private readonly now: () => number;
  private timer?: ReturnType<typeof setInterval>;
  private polling?: Promise<void>;
  private readonly pending = new Set<Promise<unknown>>();
  constructor(private readonly options: Options) { this.now = options.now ?? Date.now; }

  private async models(workspace: Workspace, mode: Mode, only?: Model) {
    const config = await this.options.config(workspace);
    const models = [];
    for (const [providerID, raw] of Object.entries(object(config.provider))) {
      if (only && only.providerID !== providerID) continue;
      const providerConfig = object(raw);
      const { env, whitelist, blacklist } = providerConfig;
      if (providerConfig.npm !== "@ai-sdk/openai-compatible" || !Array.isArray(env) || env.length !== 1 ||
        typeof env[0] !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(env[0]) || isManagedProvider(providerID, providerConfig) ||
        (Array.isArray(config.disabled_providers) && config.disabled_providers.includes(providerID)) ||
        (Array.isArray(config.enabled_providers) && !config.enabled_providers.includes(providerID))) continue;
      const base = object(providerConfig.options).baseURL;
      if (base !== "https://tokenhub.tencentmaas.com/v1" && base !== "https://tokenhub.tencentmaas.com/v1/") continue;
      for (const [modelID, rawModel] of Object.entries(object(providerConfig.models))) {
        if (only && only.modelID !== modelID) continue;
        if (modelID !== "hy-3d-3.6-flash" && modelID !== "hy-3d-3.6") continue;
        const model = object(rawModel);
        const cap = parseThreeDGenerationCapabilities(model.threeDGeneration);
        const image = mode === "image-to-3d";
        if (!(image ? cap?.imageTo3D : cap?.textTo3D) || model.managedMediaBilling !== undefined ||
          (Array.isArray(whitelist) && !whitelist.includes(modelID)) || (Array.isArray(blacklist) && blacklist.includes(modelID))) continue;
        const ref = { providerID, modelID };
        const lookup = { workspaceId: workspace.id, ...ref, declaredEnvKeys: env, providerConfig };
        const credentials = this.options.credentials;
        if (await credentials.organizationProviderProvenance(lookup)) continue;
        const key = await credentials.resolve(lookup, this.stop.signal);
        if (!key?.trim() || /[\r\n]/.test(key)) continue;
        const estimatedCny = modelID.endsWith("-flash") ? (image ? 3 : 3.6) : (image ? 5.4 : 6);
        const binding = hash([workspace.id, workspace.path, ref, base, env, mode, key]);
        const adapter = new TokenHub3DAdapter({ modelID, credential: async () => key, fetchImpl: this.options.fetchImpl,
          beforeDispatch: credentials.beforeDispatch(workspace.id, providerID, providerConfig) });
        models.push({ info: { ref, mode, estimatedCny }, binding, adapter });
      }
    }
    return models;
  }

  async listModels(mode: Mode, context: Context, access?: "read") {
    if (!this.options.host) return unavailable();
    const models = await this.models(await this.options.workspace(context, access), mode);
    return models.length ? { ok: true, models: models.map(item => item.info) } : unavailable();
  }

  async getJob(id: string, context: Context) {
    const workspace = await this.options.workspace(context);
    const row = this.options.jobs.get(id, scopeFor(workspace, context));
    if (!row) throw new ApiError(404, "3d_job_not_found", "当前对话未找到此 3D 任务。");
    return { ok: true, job: publicJob(row) };
  }

  generate(input: ThreeDInput, context: Context, authorize?: MediaAuthorization): Promise<unknown>;
  generate(input: WorkshopInput, context: Context, authorize: MediaAuthorization): Promise<unknown>;
  async generate(input: WorkshopInput, context: Context, authorize?: MediaAuthorization) {
    this.stop.signal.throwIfAborted();
    if ("sourceImage" in input && !authorize) throw new MediaAccessDenied();
    if (this.pending.size >= 3) throw new ApiError(429, "3d_busy", "正在处理其他 3D 请求。");
    const operation = this.submit(input, context, authorize);
    this.pending.add(operation);
    try { return await operation; } finally { this.pending.delete(operation); }
  }

  private async submit(input: WorkshopInput, context: Context, authorize?: MediaAuthorization) {
    const { jobs, host } = this.options;
    const workspace = await this.options.workspace(context);
    const scope = scopeFor(workspace, context);
    const messageId = context.messageId ?? context.messageID;
    const { source, identity, image, reservation } = submissionSource(input);
    const fingerprint = hash([input.model.providerID, input.model.modelID, input.mode, identity]);
    const prior = jobs.replay(scope, input.clientRequestId, fingerprint);
    if (prior) return { ok: true, job: publicJob(prior) };
    if (!host) return unavailable();
    const [selected] = await this.models(workspace, input.mode, input.model);
    if (!selected) return unavailable();
    const payload = input.mode === "text-to-3d" ? { prompt: input.prompt } : {
      image: await (image ? validateThreeDImage(image.bytes, image.format, host.decode)
        : readThreeDImage(workspace.path, source, host.decode)).catch(() => { throw invalidImage(); }),
    };
    this.stop.signal.throwIfAborted();
    const { row, claimed } = jobs.reserve(scope, reservation, fingerprint, selected.binding, this.now());
    if (!claimed) return { ok: true, job: publicJob(row) };
    let dispatching = false;
    try {
      const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(120_000)]);
      const approved = await host.confirm({ root: workspace.path, source, mode: input.mode, model: input.model,
        estimatedCny: selected.info.estimatedCny }, signal);
      if (!approved || signal.aborted) {
        jobs.fail(row.id, "3d_not_approved", "未确认上传和费用，任务未提交。");
      } else {
        if (typeof messageId === "string" && messageId) await this.options.bind(workspace.id, scope.sessionId, messageId, row.id);
        // Recheck the workspace, capability and personal credential after the approval dialog.
        const [current] = await this.models(await this.options.workspace(context), input.mode, input.model);
        if (authorize) await requireMediaAccess(authorize);
        if (current?.binding !== row.binding || signal.aborted) throw new Error("3d_binding_changed");
        dispatching = true;
        const remote = await current.adapter.submit(payload, AbortSignal.any([this.stop.signal, AbortSignal.timeout(45_000)]));
        jobs.submitted(row.id, remote, this.now());
      }
    } catch (error) {
      if (error instanceof MediaAccessDenied) {
        jobs.fail(row.id, error.code, error.message);
        throw error;
      }
      if (dispatching && !(error instanceof ThreeDSubmissionRejected)) jobs.unknown(row.id);
      else jobs.fail(row.id, "3d_submit_failed", "3D 请求未提交或被拒绝，请检查工作区和个人模型配置。");
    }
    return { ok: true, job: publicJob(jobs.get(row.id, scope)!) };
  }

  private async reconcile(row: ThreeDRow) {
    const { jobs } = this.options;
    const now = this.now();
    if (!row.upstream_id) return jobs.unknown(row.id);
    if (now >= row.created_at + 86_400_000) return jobs.fail(row.id, "3d_expired", "腾讯任务已超过 24 小时查询期限。");
    let downloading = false;
    try {
      const context = { workspaceId: row.workspace_id };
      const workspace = await this.options.workspace(context);
      const [selected] = await this.models(workspace, row.mode, { providerID: row.provider_id, modelID: row.model_id });
      if (selected?.binding !== row.binding) {
        // Credentials can be temporarily unavailable during startup. Do not use a replacement account.
        jobs.schedule(row.id, row.status === "queued" ? "queued" : "running", now + 60_000);
        return;
      }
      const timed = (ms: number) => AbortSignal.any([this.stop.signal, AbortSignal.timeout(ms)]);
      const result = await selected.adapter.query(row.upstream_id, timed(30_000));
      if (result.status === "failed") return jobs.fail(row.id, "3d_generation_failed", result.error);
      if (result.status !== "completed") return jobs.schedule(row.id, result.status === "queued" ? "queued" : "running", this.now() + 5_000);
      downloading = true;
      jobs.schedule(row.id, "downloading", this.now(), row.failures);
      const bytes = await selected.adapter.download(result.url, timed(120_000));
      this.stop.signal.throwIfAborted();
      if ((await this.options.workspace(context)).path !== workspace.path) throw new Error("3d_workspace_changed");
      jobs.complete(row.id, await publishGlb(workspace.path, row.id, bytes), result.credits);
    } catch {
      if (this.stop.signal.aborted) return;
      if (row.failures >= 5) return jobs.fail(row.id, downloading ? "3d_download_failed" : "3d_query_failed",
        downloading ? "无法下载、验证或保存 GLB 文件，请核对腾讯任务。" : "无法查询腾讯任务，请核对服务状态和原模型配置。");
      jobs.schedule(row.id, downloading ? "downloading" : "running", this.now() + 5_000 * 2 ** row.failures, row.failures + 1);
    }
  }

  async tick() {
    if (this.stop.signal.aborted || this.polling) return this.polling;
    const due = this.options.jobs.due(this.now());
    this.polling = Promise.allSettled(due.map(row => this.reconcile(row))).then(() => undefined);
    try { await this.polling; } finally { this.polling = undefined; }
  }

  start() {
    this.timer = setInterval(() => { void this.tick().catch(() => undefined); }, 1000);
    this.timer.unref();
  }

  async dispose() {
    clearInterval(this.timer);
    this.stop.abort();
    await Promise.allSettled([...this.pending, this.polling]);
  }
}
