import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiError } from "../errors.js";
import { requireMediaAccess, type MediaAuthorization } from "./media-service.js";
import { artifactFor, decodeSample, inspectAudio, publishAudio, readAudio, statAudio } from "./audio-files.js";
import { discoverAudio, hash, presets, synthesisFor, type AudioEndpoint, type AudioModel, type AudioOptions, type AudioWorkspace } from "./audio-models.js";
import { AudioStore, conflict, hasTemporary, publicAudioJob, type AudioJob, type Scope } from "./audio-store.js";

const text = (max: number) => z.string().min(1).max(max).refine(v => Boolean(v.trim()) && !v.includes("\0"));
const language = z.string().max(32).regex(/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i);
const clientRequestId = text(200);
const model = z.strictObject({ providerID: text(128), modelID: text(256) });
const mode = z.enum(["text-to-speech", "voice-clone", "voice-design"]);
const common = { clientRequestId, model };
const generation = z.discriminatedUnion("mode", [
  z.strictObject({ ...common, mode: z.literal("text-to-speech"), voiceRef: text(128), text: text(4096),
    language: language.optional(), speed: z.number().min(0.25).max(4).optional(), format: z.enum(["wav", "mp3"]).optional() }),
  z.strictObject({ ...common, mode: z.literal("voice-clone"), language, referenceText: text(1000).optional(), sampleText: text(1000),
    sample: z.strictObject({ mime: z.enum(["audio/wav", "audio/mpeg"]), base64: z.string().max(13981016) }) }),
  z.strictObject({ ...common, mode: z.literal("voice-design"), language, sampleText: text(1000),
    description: text(1000), candidateCount: z.number().int().min(1).max(3) }),
]);
const saveVoice = z.strictObject({ jobId: z.uuid(), candidateId: z.uuid().optional(), name: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}]+$/u), clientRequestId });
type Input = z.infer<typeof generation>;
type Access = { workspace: AudioWorkspace; owner: string; authorize: MediaAuthorization; enroll: MediaAuthorization };
type Session = Access & Scope;
type Clip = { bytes: Uint8Array; contentType: string };
type Audition = {
  clips: Map<string, Clip>; language: string; sampleText: string; expires: number;
  access: Session; timer?: ReturnType<typeof setTimeout>;
};
const invalid = () => new ApiError(400, "invalid_audio_parameters", "请检查音频请求参数。");
const unavailable = () => new ApiError(409, "no_audio_model_available", "个人音频模型不可用或配置已更改。");
const mismatch = () => new ApiError(409, "voice_model_mismatch", "音色不适用于当前模型或已移除。");
const expired = () => new ApiError(410, "sample_expired", "试听已失效，请重新生成。");
const denied = () => new ApiError(403, "audio_not_approved", "未获得本次音色操作授权。");
const cleanupPending = () => new ApiError(502, "cleanup_pending", "远端档案尚未确认删除，请在原服务核对或重试。");
const unknown = () => new ApiError(502, "submission_unknown", "无法确认上游是否受理，请在原服务核对，避免重复提交。");
const failure = (error: unknown) => {
  if (error instanceof ApiError) return error;
  const code = error instanceof Error ? error.message : "";
  if (code === "sound_cleanup_pending") return cleanupPending();
  if (code === 'sound_review_timeout') return new ApiError(504,'audio_review_timeout','音色审核超时，已请求清理，请在服务商核对。');
  if (code === 'sound_provider_rejected') return new ApiError(422,'audio_provider_rejected','服务商未接受请求，请核对模型权限、音色状态和输入。');
  if (/^sound_(transport_failed|response_interrupted|invalid_response|http_5\d\d)$/.test(code)) return unknown();
  return new ApiError(502, "audio_generation_failed", "音频处理失败，请检查模型配置和输入。");
};
const safeError = ({ code, message }: ApiError) => ({ code, message });
const ttl = 15 * 60_000;
const allowed = async (check: MediaAuthorization) => await check().catch(() => false) === true;

export class AudioService {
  private readonly stop = new AbortController();
  private readonly running = new Map<string, AbortController>();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly cleaning = new Map<string, Promise<void>>();
  private readonly removing = new Set<string>();
  private readonly saving = new Map<string, Promise<{ voiceRef: string; model: AudioModel }>>();
  private readonly auditions = new Map<string, Audition>();
  private readonly now: () => number;

  constructor(private readonly store: AudioStore, private readonly options: AudioOptions) {
    this.now = options.now ?? Date.now;
  }

  private track<T>(operation: Promise<T>) {
    this.pending.add(operation);
    return operation.finally(() => this.pending.delete(operation));
  }

  async dispose() {
    this.stop.abort();
    await Promise.allSettled([...this.pending]);
    await Promise.allSettled([...this.auditions].map(async ([id, audition]) => {
      this.forget(id, audition);
      const row = this.store.get(audition.access, id);
      if (row.status !== "preview_ready") return;
      row.status = "expired";
      this.store.update(row);
      if (hasTemporary(row)) await this.cleanup(audition.access, row);
    }));
    this.store.close();
  }

  async models(ctx: Access, requested: string | null) {
    const filter = mode.nullable().safeParse(requested);
    if (!filter.success) throw invalid();
    const privateAccess = await allowed(ctx.enroll);
    if (filter.data && filter.data !== "text-to-speech" && !privateAccess) await requireMediaAccess(ctx.enroll);
    const models = await discoverAudio(this.options, ctx.workspace);
    return { models: models.flatMap(item => {
      const { ref, cap } = item, target = synthesisFor(item, models);
      const modes = cap.modes.filter(m => m === "text-to-speech" || privateAccess &&
        (m === "voice-design" && !item.official || Boolean(target && this.options.confirmAudio)));
      if (!modes.length || filter.data && !modes.includes(filter.data)) return [];
      return [{ ref, protocol: cap.protocol, formats: cap.formats, modes,
        ...(modes.includes("voice-design") ? { maxCandidates: 3, canSave: Boolean(target && this.options.confirmAudio),
          synthesisModelID: target?.ref.modelID } : {}) }];
    }) };
  }

  async voices(ctx: Session, params: Record<string, unknown>) {
    const query = model.extend({ mode }).safeParse(params);
    if (!query.success) throw invalid();
    const { providerID, modelID, mode: requested } = query.data;
    const privateAccess = await allowed(ctx.enroll);
    if (!privateAccess && requested !== "text-to-speech") await requireMediaAccess(ctx.enroll);
    const selected = (await discoverAudio(this.options, ctx.workspace, providerID)).find(m => m.ref.modelID === modelID);
    if (!selected?.cap.modes.includes(requested)) throw unavailable();
    const profiles = privateAccess ? this.store.voices(ctx.owner, selected.binding) : [];
    return { items: [...presets(selected), ...profiles.map(({ name, voiceRef, source }) => ({ name, voiceRef, source }))] };
  }

  async jobs(ctx: Session) {
    const rows = this.store.recent(ctx, await allowed(ctx.enroll));
    for (const row of rows) this.expire(row);
    return { items: rows.map(publicAudioJob) };
  }

  private async scoped(ctx: Session, id: string) {
    if (this.store.get(ctx, id).private) await requireMediaAccess(ctx.enroll);
    const row = this.store.get(ctx, id);
    this.expire(row);
    return row;
  }

  async job(ctx: Session, id: string, cancel = false) {
    const row = await this.scoped(ctx, id);
    if (cancel && ["queued", "awaiting_approval", "submitting"].includes(row.status)) {
      this.running.get(id)?.abort();
    }
    return { job: publicAudioJob(row) };
  }

  private async bound(ctx: Session, row: AudioJob, signal: AbortSignal) {
    signal.throwIfAborted();
    const models = await discoverAudio(this.options, ctx.workspace, row.model.providerID);
    const source = models.find(m => m.binding === row.binding);
    if (!source || row.target && synthesisFor(source, models)?.binding !== row.target.binding) throw unavailable();
    await requireMediaAccess(row.private ? ctx.enroll : ctx.authorize);
    signal.throwIfAborted();
    return source;
  }

  private resolveVoice(owner: string, selected: AudioEndpoint, ref: string) {
    const preset = presets(selected).find(v => v.voiceRef === ref);
    if (preset) return preset.name;
    const voice = this.store.profile(owner, ref);
    if (!voice || voice.disabled || voice.binding !== selected.binding) throw mismatch();
    return voice.remote;
  }

  async generate(ctx: Session, body: Record<string, unknown>) {
    const parsed = generation.safeParse(body);
    if (!parsed.success) throw invalid();
    const input = parsed.data, { mode, model, clientRequestId } = input;
    const sensitive = input.mode !== "text-to-speech" || !input.voiceRef.startsWith("preset-");
    if (sensitive) await requireMediaAccess(ctx.enroll);
    const fingerprint = hash(input);
    const prior = this.store.replay(ctx, clientRequestId, fingerprint);
    if (prior) return this.job(ctx, prior.jobId);
    const models = await discoverAudio(this.options, ctx.workspace, model.providerID);
    const concurrent = this.store.replay(ctx, clientRequestId, fingerprint);
    if (concurrent) return this.job(ctx, concurrent.jobId);
    const selected = models.find(m => m.ref.modelID === model.modelID && m.cap.modes.includes(mode));
    if (!selected) throw unavailable();
    const target = mode === "text-to-speech" ? undefined : synthesisFor(selected, models);
    if (input.mode === 'voice-clone' && Boolean(input.referenceText) === Boolean(selected.official)) throw invalid();
    if (selected.official) {
      if (input.mode !== 'text-to-speech' && !this.options.confirmAudio) throw denied();
      if (input.mode === 'text-to-speech' && input.speed !== undefined && (input.speed<0.5 || input.speed>2)) throw invalid();
      if (input.mode === 'voice-design') {
        if (selected.cap.protocol === 'bailian-cosyvoice' ?
          !/^(zh|en)(-|$)/i.test(input.language) || input.description.length>500 || input.sampleText.length<15 || input.sampleText.length>200 :
          input.sampleText.length>500) throw invalid();
      }
    }
    if (input.mode === "text-to-speech") {
      if (input.format && !selected.cap.formats.includes(input.format)) throw invalid();
      this.resolveVoice(ctx.owner, selected, input.voiceRef);
    } else if (input.mode === "voice-clone") {
      if (!target) throw unavailable();
      if (!this.options.confirmAudio) throw denied();
    } else if (selected.cap.protocol === "voxcpm2-design" && /[()（）]/.test(input.description)) throw invalid();
    if (this.running.size >= 3 || mode !== "text-to-speech" && this.auditions.size >= 8)
      throw new ApiError(429, "audio_busy", "请等待正在处理的任务或释放未保存的试听。");
    const bytes = input.mode === "voice-clone" ? decodeSample(input.sample, selected.official ? 10 : 3) : undefined;
    if (input.mode === "voice-clone") input.sample.base64 = "";
    const row: AudioJob = { owner: ctx.owner, sessionId: ctx.sessionId, jobId: randomUUID(), model, mode,
      clientRequestId, fingerprint, private: sensitive, binding: selected.binding, createdAt: this.now(),
      status: mode === "voice-clone" || selected.official && mode === 'voice-design' ? "awaiting_approval" : "queued",
      target: target && { binding: target.binding, model: target.ref },
      candidates: input.mode === "voice-design" ? Array.from({ length: input.candidateCount }, () =>
        ({ candidateId: randomUUID(), status: "queued" as const })) : undefined };
    if (!this.store.reserve(row)) return this.job(ctx, this.store.replay(ctx, clientRequestId, fingerprint)!.jobId);
    const control = new AbortController();
    this.running.set(row.jobId, control);
    const signal = AbortSignal.any([control.signal, this.stop.signal, AbortSignal.timeout(360_000)]);
    void this.track(this.run(ctx, row, input, signal, bytes)).catch(() => {}).finally(() => this.running.delete(row.jobId));
    return { job: publicAudioJob(row) };
  }

  private async confirm(row: Pick<AudioJob, "mode" | "model" | "candidates">, operation: "clone" | "save" | "remove" | 'clone-remote' | 'design-remote' | 'save-remote', signal: AbortSignal) {
    const requested = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
    if (requested.aborted || !this.options.confirmAudio) throw denied();
    try {
      const approved = await this.options.confirmAudio({ mode: row.mode, model: { ...row.model }, operation,
        ...(operation==='design-remote' && {count:row.candidates?.length}) }, requested);
      if (approved === true && !requested.aborted) return;
    } catch { /* Host errors and cancellation never authorize an operation. */ }
    throw denied();
  }

  private rememberTemporary(row: AudioJob, remote: string, source: AudioEndpoint, candidate?: string) {
    if (this.store.hasProfile(row.target!.binding, remote) || source.cap.voices?.includes(remote) ||
      Object.values(row.remoteCandidates ?? {}).includes(remote)) throw unknown();
    if (candidate) (row.remoteCandidates ??= {})[candidate]=remote;
    else row.temporary = remote;
    this.store.update(row);
  }

  private async run(ctx: Session, row: AudioJob, input: Input, signal: AbortSignal, sample?: Uint8Array) {
    const { jobId } = row;
    try {
      if (row.status==='awaiting_approval') {
        const selected=await this.bound(ctx,row,signal);
        await this.confirm(row, selected.official ? input.mode==='voice-design'?'design-remote':'clone-remote' : 'clone', signal);
      }
      const source = await this.bound(ctx, row, signal);
      const format = input.mode === "text-to-speech" && input.format || source.cap.formats[0];
      row.status = "submitting";
      this.store.update(row);
      if (input.mode === "text-to-speech") {
        const voice = this.resolveVoice(ctx.owner, source, input.voiceRef);
        const bytes = await (source.official?.() ?? source.adapter()).speech({ voice, format, text: input.text, speed: input.speed, language: input.language, signal });
        await this.bound(ctx, row, signal);
        row.artifact = artifactFor(jobId, format, bytes);
        row.status = "publishing";
        this.store.update(row);
        await publishAudio(ctx.workspace.path, row.artifact, bytes, signal);
        row.status = "succeeded";
      } else {
        const preview: Audition = { clips: new Map(), language: input.language, sampleText: input.sampleText,
          expires: Infinity, access: ctx };
        this.auditions.set(jobId, preview);
        if (input.mode === 'voice-clone' && source.official) {
          const bytes=await source.official().clone({bytes:sample!,mime:input.sample.mime,sampleText:input.sampleText,
            language:input.language,signal}, id=>this.rememberTemporary(row,id,source), id=>{
              row.upload=id;
              this.store.update(row);
            });
          sample=undefined;
          await this.bound(ctx,row,signal);
          if (!row.temporary || bytes.length>10*1024*1024) throw invalid();
          preview.clips.set('',{bytes,contentType:inspectAudio(bytes)});
        } else if (input.mode === "voice-clone") {
          const remote = await source.adapter().enroll({ name: `jw-${jobId}`, language: input.language, bytes: sample!,
            mime: input.sample.mime, referenceText: input.referenceText!, signal });
          this.rememberTemporary(row, remote, source);
          sample = undefined;
          const current = await this.bound(ctx, row, signal);
          const bytes = await current.adapter().speech({ voice: remote, format, text: input.sampleText, language: input.language, signal });
          await this.bound(ctx, row, signal);
          preview.clips.set("", { bytes, contentType: inspectAudio(bytes, format) });
        } else {
          for (const candidate of row.candidates!) {
            const current = await this.bound(ctx, row, signal);
            candidate.status = "running";
            this.store.update(row);
            try {
              const params={description:input.description,sampleText:input.sampleText,language:input.language,signal};
              const bytes = current.official ? await current.official().design(params,
                id=>this.rememberTemporary(row,id,current,candidate.candidateId)) : await current.adapter().design(params);
              signal.throwIfAborted();
              if (current.official && !row.remoteCandidates?.[candidate.candidateId]) throw invalid();
              preview.clips.set(candidate.candidateId, { bytes, contentType: inspectAudio(bytes, current.official ? undefined : "wav") });
              candidate.status = "ready";
            } catch (error) {
              signal.throwIfAborted();
              candidate.status = "failed";
              row.error = safeError(failure(error));
              if (current.official && row.error.code === 'submission_unknown') {
                for (const other of row.candidates!) if (other.status==='queued') other.status='cancelled';
                break;
              }
            }
            this.store.update(row);
          }
          if (!preview.clips.size) throw new ApiError(502, row.error!.code, row.error!.message);
          await this.bound(ctx, row, signal);
        }
        this.ready(row, preview);
      }
    } catch (error) {
      const preview = this.auditions.get(jobId);
      for (const c of row.candidates ?? []) if (c.status === "queued" || c.status === "running") c.status = "cancelled";
      if (signal.aborted && preview?.clips.size) this.ready(row, preview);
      else {
        if (preview) this.forget(jobId, preview);
        const reason = failure(error);
        row.error = safeError(reason);
        if (signal.aborted && row.status === "submitting") {
          row.status = "stopped_locally";
          row.error = { code: "stopped_locally", message: "已在本地停止，上游可能仍会处理或计费。" };
        } else if (signal.aborted || reason.code === "audio_not_approved") row.status = "cancelled";
        else row.status = reason.code === "submission_unknown" ? "submission_unknown" : "failed";
        if (hasTemporary(row)) await this.cleanup(ctx, row);
      }
    } finally { this.store.update(row); }
  }

  private ready(row: AudioJob, preview: Audition) {
    row.status = "preview_ready";
    row.expiresAt = preview.expires = this.now() + ttl;
    preview.timer = setTimeout(() => this.expire(this.store.get(row, row.jobId)), ttl);
    preview.timer.unref();
  }

  private forget(id: string, preview: Audition) {
    clearTimeout(preview.timer);
    preview.clips.clear();
    this.auditions.delete(id);
  }

  private expire(row: AudioJob) {
    const preview = this.auditions.get(row.jobId);
    if (row.status !== "preview_ready" || !preview || preview.expires > this.now()) return;
    this.forget(row.jobId, preview);
    row.status = "expired";
    this.store.update(row);
    if (hasTemporary(row)) void this.cleanup(preview.access, row).catch(() => {});
  }

  private clip(row: AudioJob, candidate?: string) {
    if (row.mode === "text-to-speech" || (row.mode === "voice-design") !== (candidate !== undefined) || candidate === "") throw invalid();
    const preview = this.auditions.get(row.jobId);
    if (!preview || preview.expires <= this.now()) throw expired();
    const clip = preview.clips.get(candidate ?? "");
    if (!clip) throw invalid();
    return { preview, clip };
  }

  async audition(ctx: Session, id: string, candidate?: string) {
    const row = await this.scoped(ctx, id);
    await this.bound(ctx, row, this.stop.signal);
    const { clip } = this.clip(row, candidate);
    return { bytes: new Uint8Array(clip.bytes), contentType: clip.contentType };
  }

  async save(ctx: Session, body: Record<string, unknown>) {
    const parsed = saveVoice.safeParse(body);
    if (!parsed.success) throw invalid();
    const { jobId, candidateId, name, clientRequestId } = parsed.data;
    await this.scoped(ctx, jobId);
    const current = this.store.get(ctx, jobId), fingerprint = hash(parsed.data);
    if (!current.target) throw unavailable();
    if (current.save) {
      if (current.save.fingerprint !== fingerprint) throw conflict();
      const saving = this.saving.get(jobId);
      if (saving) return saving;
      if (current.status !== "succeeded") throw conflict();
      return { voiceRef: current.save.voiceRef, model: current.target.model };
    }
    const { preview, clip } = this.clip(current, candidateId);
    const voiceRef = `voice-${randomUUID()}`;
    const row = this.store.claimSave(current, { request: clientRequestId, fingerprint, voiceRef });
    const operation = this.track(this.persist(ctx, row, preview, clip, name, voiceRef, candidateId));
    this.saving.set(jobId, operation);
    try { return await operation; } finally { this.saving.delete(jobId); }
  }

  private async persist(ctx: Session, row: AudioJob, preview: Audition, clip: Clip, name: string, voiceRef: string, candidateId?:string) {
    const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(240_000)]);
    const target = row.target!;
    let enrolling = false;
    try {
      const origin=await this.bound(ctx, row, signal);
      await this.confirm(row, origin.official && row.mode==='voice-design' ? 'save-remote' : 'save', signal);
      const source = await this.bound(ctx, row, signal);
      if (preview.expires <= this.now()) throw expired();
      if (row.mode === "voice-design" && !source.official) {
        enrolling = true;
        const remote = await source.adapter().enroll({ name: `jw-${row.jobId}`, language: preview.language,
          referenceText: preview.sampleText, bytes: clip.bytes, mime: clip.contentType, signal });
        this.rememberTemporary(row, remote, source);
        await this.bound(ctx, row, signal);
      }
      const remote = source.official && candidateId ? row.remoteCandidates?.[candidateId] : row.temporary;
      if (!remote) throw expired();
      this.store.commitVoice(row, { voiceRef, name, model: target.model, binding: target.binding, remote,
        source: row.mode === "voice-clone" ? "cloned" : "designed", disabled: false });
    } catch (error) {
      const reason = enrolling && signal.aborted ? unknown() : failure(error);
      row.error = safeError(reason);
      if (enrolling && (row.temporary || reason.code === "submission_unknown")) {
        row.status = "submission_unknown";
        this.forget(row.jobId, preview);
        if (row.temporary) await this.cleanup(ctx, row);
      } else {
        row.status = "preview_ready";
        row.save = undefined;
      }
      this.store.update(row);
      this.expire(row);
      throw reason;
    }
    this.forget(row.jobId, preview);
    // Cleanup runs outside the save rollback handler and only sees unselected handles.
    if (row.remoteCandidates) {
      const committed=this.store.get(ctx,row.jobId);
      if (hasTemporary(committed)) await this.cleanup(ctx,committed).catch(()=>{});
    }
    return { voiceRef, model: target.model };
  }

  private cleanup(ctx: Session, row: AudioJob) {
    const existing = this.cleaning.get(row.jobId);
    if (existing) return existing;
    const task = this.track(this.removeTemporary(ctx, row)).finally(() => this.cleaning.delete(row.jobId));
    this.cleaning.set(row.jobId, task);
    return task;
  }

  private async removeTemporary(ctx: Session, row: AudioJob) {
    if (!hasTemporary(row)) return;
    const attempt = async (id:string, kind:'file'|'designed'|'cloned', clear:()=>void) => {
      try {
        const signal = AbortSignal.timeout(5_000);
        const source = await this.bound(ctx,row,signal);
        const official = source.official?.();
        if (kind==='file') {
          if (!official?.removeFile) throw unavailable();
          await official.removeFile(id,signal);
        } else {
          if (this.store.hasProfile(row.target!.binding,id)) throw conflict();
          if (official) await official.remove(id,kind,signal);
          else await source.adapter().remove(id,signal);
        }
        clear();
        this.store.update(row);
      } catch { /* Keep individual handles until deletion is confirmed. */ }
    };
    if (row.upload) await attempt(row.upload,'file',()=>{row.upload=undefined;});
    if (row.temporary) await attempt(row.temporary,row.mode==='voice-clone'?'cloned':'designed',()=>{row.temporary=undefined;});
    for (const [key,id] of Object.entries(row.remoteCandidates ?? {})) {
      await attempt(id,'designed',()=>{delete row.remoteCandidates![key];});
    }
    if (hasTemporary(row)) row.error=safeError(cleanupPending());
    else if (row.error?.code==='cleanup_pending') row.error=undefined;
    this.store.update(row);
  }

  async discard(ctx: Session, id: string) {
    await this.scoped(ctx, id);
    const row = this.store.get(ctx, id);
    if (row.mode === "text-to-speech") throw invalid();
    if (row.status === "succeeded") {
      if (hasTemporary(row)) await this.cleanup(ctx,row);
      if (hasTemporary(this.store.get(ctx,id))) throw cleanupPending();
      return { ok:true };
    }
    if (row.status === "saving" || this.running.has(id)) throw conflict();
    const preview = this.auditions.get(id);
    if (preview) this.forget(id, preview);
    row.status = "expired";
    this.store.update(row);
    await this.cleanup(ctx, row);
    if (hasTemporary(this.store.get(ctx, id))) throw cleanupPending();
    return { ok: true };
  }

  async remove(ctx: Session, ref: string, request: AbortSignal) {
    await requireMediaAccess(ctx.enroll);
    const profile = this.store.profile(ctx.owner, ref);
    if (!profile) throw mismatch();
    if (this.removing.has(ref)) throw conflict();
    this.removing.add(ref);
    const signal = AbortSignal.any([this.stop.signal, request]);
    const verify = async () => {
      const models = await discoverAudio(this.options, ctx.workspace, profile.model.providerID);
      const source = models.find(m => m.binding === profile.binding && m.ref.modelID === profile.model.modelID);
      if (!source) throw unavailable();
      await requireMediaAccess(ctx.enroll);
      const current = this.store.profile(ctx.owner, ref);
      if (!current || current.binding !== profile.binding || current.remote !== profile.remote ||
          current.disabled !== profile.disabled || current.source !== profile.source) throw mismatch();
      if (signal.aborted) throw denied();
      return source;
    };
    const execute = async () => {
      await verify();
      const mode = profile.source === "cloned" ? "voice-clone" : "voice-design";
      await this.confirm({ mode, model: profile.model }, "remove", signal);
      const source = await verify();
      this.store.disable(ctx.owner, profile);
      try {
        const timeout=AbortSignal.any([signal,AbortSignal.timeout(15_000)]);
        if (source.official) await source.official().remove(profile.remote,profile.source,timeout);
        else await source.adapter().remove(profile.remote, timeout);
      }
      catch { throw cleanupPending(); }
      this.store.deleted(ctx.owner, ref);
      return { ok: true };
    };
    try { return await this.track(execute()); } finally { this.removing.delete(ref); }
  }

  async assets(ctx: Access, signal: AbortSignal) {
    const items = [];
    for (const row of this.store.completed(ctx.owner)) {
      signal.throwIfAborted();
      const file = row.artifact;
      if (!file || !await statAudio(ctx.workspace.path, file).catch(() => null)) continue;
      items.push({ path: file.path, bytes: file.bytes, mime: file.mime, createdAt: row.createdAt, modelID: row.model.modelID });
      if (items.length >= 100) break;
    }
    return { items };
  }

  async preview(ctx: Access, path: string) {
    const file = this.store.completed(ctx.owner, path)[0]?.artifact;
    if (file && file.path === path) {
      const data = await readAudio(ctx.workspace.path, file).catch(() => null);
      if (data) return data;
    }
    throw new ApiError(404, "audio_file_not_found", "未找到有效音频作品。");
  }
}
