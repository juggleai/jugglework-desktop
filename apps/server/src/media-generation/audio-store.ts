import type { AudioGenerationMode } from "@jugglework/types/media-generation";
import { automationSqliteAdapter, type AutomationSqlite } from "../automation/sqlite.js";
import { ApiError } from "../errors.js";
import { openRuntimeSqliteDatabase, runtimeDbPath } from "../runtime-db.js";
import type { ServerConfig } from "../types.js";
import type { AudioArtifact } from "./audio-files.js";
import type { AudioModel } from "./audio-models.js";

export type Scope = { owner: string; sessionId: string };
export type AudioJob = Scope & {
  jobId: string; model: AudioModel; mode: AudioGenerationMode; createdAt: number; expiresAt?: number;
  clientRequestId: string; fingerprint: string; binding: string; private: boolean;
  status: "queued" | "awaiting_approval" | "submitting" | "publishing" | "preview_ready" | "saving" |
    "succeeded" | "cancelled" | "stopped_locally" | "failed" | "submission_unknown" | "expired";
  error?: { code: string; message: string };
  candidates?: { candidateId: string; status: "queued" | "running" | "ready" | "failed" | "cancelled" }[];
  target?: { model: AudioModel; binding: string };
  temporary?: string;
  // Private rollback handles. Never include these in publicAudioJob or a candidate DTO.
  remoteCandidates?: Record<string,string>;
  upload?: string;
  artifact?: AudioArtifact;
  save?: { request: string; fingerprint: string; voiceRef: string };
};
export const hasTemporary = (row: AudioJob) => Boolean(row.temporary || row.upload || Object.keys(row.remoteCandidates ?? {}).length);
export type Voice = {
  voiceRef: string; name: string; source: "cloned" | "designed"; model: AudioModel;
  remote: string; binding: string; disabled: boolean;
};

export function publicAudioJob(row: AudioJob) {
  const { jobId, model, mode, createdAt, clientRequestId, status, candidates, error } = row;
  return { jobId, model, mode, createdAt, clientRequestId, status, candidates, error,
    ...(status === "preview_ready" && { expiresAt: row.expiresAt }),
    ...(status === "succeeded" && row.artifact ? { artifact: { path: row.artifact.path } } : {}) };
}

export const conflict = () => new ApiError(409, "audio_request_conflict", "请求标识已使用或任务状态已改变。");
type Stored = { data: string };
const job = (row: Stored) => JSON.parse(row.data) as AudioJob;
const voice = (row: Stored) => JSON.parse(row.data) as Voice;

/** Only persist allowlisted job metadata and opaque profile handles, never adapter inputs or audition data. */
export class AudioStore {
  static async open(config: ServerConfig) {
    return new AudioStore(automationSqliteAdapter(await openRuntimeSqliteDatabase(runtimeDbPath(config))));
  }

  constructor(private readonly db: AutomationSqlite) {
    db.exec(`CREATE TABLE IF NOT EXISTS audio_generation_jobs (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, session TEXT NOT NULL, request TEXT NOT NULL,
      created INTEGER NOT NULL, status TEXT NOT NULL, private INTEGER NOT NULL, path TEXT, save_request TEXT,
      data TEXT NOT NULL, UNIQUE(owner,session,request), UNIQUE(owner,session,save_request));
      CREATE INDEX IF NOT EXISTS audio_recent ON audio_generation_jobs(owner,created DESC);
      CREATE TABLE IF NOT EXISTS audio_voice_profiles (
        ref TEXT PRIMARY KEY, owner TEXT NOT NULL, binding TEXT NOT NULL, remote TEXT NOT NULL,
        data TEXT NOT NULL, UNIQUE(binding,remote));`);
    // The sync protocols have no resumable provider job. Do not re-submit on process restart.
    for (const row of db.all<Stored>(`SELECT data FROM audio_generation_jobs WHERE status IN
      ('queued','awaiting_approval','submitting','publishing','preview_ready','saving')`).map(job)) {
      if (row.status === "preview_ready") row.status = "expired";
      else if (row.status === "queued" || row.status === "awaiting_approval") row.status = "cancelled";
      else {
        row.status = "submission_unknown";
        row.error = { code: "submission_unknown", message: "任务中断，请在原服务核对结果。" };
      }
      if (hasTemporary(row)) row.error = { code: "cleanup_pending", message: "临时档案待清理，请重试清理。" };
      this.update(row);
    }
  }

  close() { this.db.close(); }

  get(scope: Scope, id: string) {
    const result = this.db.get<Stored>("SELECT data FROM audio_generation_jobs WHERE owner=? AND session=? AND id=?",
      [scope.owner, scope.sessionId, id]);
    if (!result) throw new ApiError(404, "audio_job_not_found", "当前会话没有此音频任务。");
    return job(result);
  }

  recent(scope: Scope, includePrivate: boolean) {
    return this.db.all<Stored>(`SELECT data FROM audio_generation_jobs WHERE owner=? AND session=? AND private<=?
      ORDER BY created DESC,rowid DESC LIMIT 100`, [scope.owner, scope.sessionId, Number(includePrivate)]).map(job);
  }

  completed(owner: string, path?: string) {
    return this.db.all<Stored>(`SELECT data FROM audio_generation_jobs WHERE owner=? AND status='succeeded'
      AND path IS NOT NULL AND (? IS NULL OR path=?) ORDER BY created DESC LIMIT 500`, [owner, path ?? null, path ?? null]).map(job);
  }

  replay(scope: Scope, request: string, fingerprint: string) {
    const result = this.db.get<Stored>("SELECT data FROM audio_generation_jobs WHERE owner=? AND session=? AND request=?",
      [scope.owner, scope.sessionId, request]);
    if (!result) return;
    const row = job(result);
    if (row.fingerprint !== fingerprint) throw conflict();
    return row;
  }

  reserve(row: AudioJob) {
    const result = this.db.run(`INSERT INTO audio_generation_jobs(id,owner,session,request,created,status,private,data)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`, [row.jobId, row.owner, row.sessionId, row.clientRequestId,
      row.createdAt, row.status, Number(row.private), JSON.stringify(row)]);
    return result.changes === 1;
  }

  update(row: AudioJob) {
    this.db.run("UPDATE audio_generation_jobs SET status=?,path=?,save_request=?,data=? WHERE id=?",
      [row.status, row.artifact?.path ?? null, row.save?.request ?? null, JSON.stringify(row), row.jobId]);
  }

  claimSave(row: AudioJob, save: NonNullable<AudioJob["save"]>) {
    const claimed: AudioJob = { ...row, status: "saving", save };
    const result = this.db.run(`UPDATE OR IGNORE audio_generation_jobs SET status='saving',save_request=?,data=?
      WHERE id=? AND status='preview_ready'`, [save.request, JSON.stringify(claimed), row.jobId]);
    if (!result.changes) throw conflict();
    return claimed;
  }

  hasProfile(binding: string, remote: string) {
    return Boolean(this.db.get("SELECT ref FROM audio_voice_profiles WHERE binding=? AND remote=?", [binding, remote]));
  }

  commitVoice(row: AudioJob, profile: Voice) {
    this.db.transaction(() => {
      this.db.run("INSERT INTO audio_voice_profiles(ref,owner,binding,remote,data) VALUES(?,?,?,?,?)",
        [profile.voiceRef, row.owner, profile.binding, profile.remote, JSON.stringify(profile)]);
      const remoteCandidates = Object.fromEntries(Object.entries(row.remoteCandidates ?? {}).filter(([,id])=>id!==profile.remote));
      // Persist the selected voice and remove it from the rollback list atomically.
      this.update({ ...row, temporary: undefined, remoteCandidates, status: "succeeded",
        error: Object.keys(remoteCandidates).length ? { code:'cleanup_pending', message:'其余候选待清理。' } : undefined });
    });
  }

  voices(owner: string, binding: string) {
    return this.db.all<Stored>("SELECT data FROM audio_voice_profiles WHERE owner=? AND binding=?",
      [owner, binding]).map(voice).filter(v => !v.disabled);
  }

  profile(owner: string, ref: string) {
    const result = this.db.get<Stored>("SELECT data FROM audio_voice_profiles WHERE owner=? AND ref=?", [owner, ref]);
    return result && voice(result);
  }

  disable(owner: string, profile: Voice) {
    this.db.run("UPDATE audio_voice_profiles SET data=? WHERE owner=? AND ref=?",
      [JSON.stringify({ ...profile, disabled: true }), owner, profile.voiceRef]);
  }

  deleted(owner: string, ref: string) {
    this.db.run("DELETE FROM audio_voice_profiles WHERE owner=? AND ref=?", [owner, ref]);
  }
}
