import { randomUUID } from "node:crypto";
import type { AutomationSqlite } from "../automation/sqlite.js";
import { ApiError } from "../errors.js";
import type { ThreeDInput } from "../extensions/media-generation.js";
import { parseGlbArtifact, type publishGlb } from "./three-d-files.js";

type Status = "submitting" | "queued" | "running" | "downloading" | "completed" | "failed" | "submission_unknown";
type Artifact = Awaited<ReturnType<typeof publishGlb>>;
type Scope = { workspaceId: string; sessionId: string };
export type ThreeDRow = {
  id: string; workspace_id: string; session_id: string; request_hash: string; binding: string;
  provider_id: string; model_id: string; mode: ThreeDInput["mode"]; upstream_id: string | null;
  status: Status; created_at: number; failures: number; artifact: string | null; credits: number | null;
  error_code: string | null; error_message: string | null;
};

type JobSummary = Pick<ThreeDRow, "id" | "status" | "mode" | "provider_id" | "model_id" | "created_at" |
  "credits" | "error_code" | "error_message" | "artifact">;

function jobFields(row: JobSummary) {
  return {
    id: row.id, status: row.status, mode: row.mode, model: { providerID: row.provider_id, modelID: row.model_id },
    ...(row.credits !== null ? { credits: row.credits } : {}),
    ...(row.error_code ? { error: { code: row.error_code, message: row.error_message! } } : {}),
  };
}

export function publicJob(row: ThreeDRow) {
  return { ...jobFields(row), ...(row.artifact ? { artifact: JSON.parse(row.artifact) as Artifact } : {}) };
}

// Only an accepted upstream ID is resumable. Never persist source bytes, prompts, keys or result URLs.
export class ThreeDJobs {
  constructor(private readonly db: AutomationSqlite) {
    db.exec(`CREATE TABLE IF NOT EXISTS three_d_jobs (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, session_id TEXT NOT NULL, request_id TEXT NOT NULL,
      request_hash TEXT NOT NULL, binding TEXT NOT NULL, provider_id TEXT NOT NULL, model_id TEXT NOT NULL,
      mode TEXT NOT NULL, upstream_id TEXT, status TEXT NOT NULL, created_at INTEGER NOT NULL,
      next_poll INTEGER, failures INTEGER NOT NULL DEFAULT 0, artifact TEXT, credits REAL,
      error_code TEXT, error_message TEXT, UNIQUE(workspace_id, session_id, request_id)
    ); CREATE INDEX IF NOT EXISTS three_d_due ON three_d_jobs(next_poll) WHERE next_poll IS NOT NULL;
    CREATE INDEX IF NOT EXISTS three_d_completed ON three_d_jobs(workspace_id, created_at DESC, id DESC)
      WHERE status='completed';
    CREATE INDEX IF NOT EXISTS three_d_session ON three_d_jobs(workspace_id, session_id, created_at DESC, id DESC);`);
  }

  recent(scope: Scope) {
    const rows = this.db.all<JobSummary>(`SELECT id,status,mode,provider_id,model_id,created_at,credits,error_code,error_message,artifact
      FROM three_d_jobs WHERE workspace_id=? AND session_id=? ORDER BY created_at DESC,id DESC LIMIT 50`,
      [scope.workspaceId, scope.sessionId]);
    return rows.map(row => {
      const artifact = row.artifact && parseGlbArtifact(row.artifact);
      return { ...jobFields(row), createdAt: row.created_at, ...(artifact ? { artifact } : {}) };
    });
  }

  // Page past missing artifacts without holding a SQLite statement open during filesystem checks.
  *completed(workspaceId: string) {
    type Candidate = Pick<ThreeDRow, "id" | "created_at" | "artifact" | "model_id" | "mode" | "credits">;
    let cursor: Candidate | undefined;
    for (;;) {
      const rows: Candidate[] = this.db.all<Candidate>(`SELECT id,created_at,artifact,model_id,mode,credits FROM three_d_jobs
        WHERE workspace_id=? AND status='completed' AND artifact IS NOT NULL
        ${cursor ? "AND (created_at,id) < (?,?)" : ""} ORDER BY created_at DESC,id DESC LIMIT 101`,
        cursor ? [workspaceId, cursor.created_at, cursor.id] : [workspaceId]);
      yield* rows;
      if (rows.length < 101) return;
      cursor = rows[rows.length - 1];
    }
  }

  get(id: string, scope: Scope) {
    return this.db.get<ThreeDRow>("SELECT * FROM three_d_jobs WHERE id=? AND workspace_id=? AND session_id=?",
      [id, scope.workspaceId, scope.sessionId]);
  }

  replay(scope: Scope, requestId: string, hash: string) {
    const row = this.db.get<ThreeDRow>("SELECT * FROM three_d_jobs WHERE workspace_id=? AND session_id=? AND request_id=?",
      [scope.workspaceId, scope.sessionId, requestId]);
    if (row && row.request_hash !== hash) throw new ApiError(409, "3d_request_conflict", "该请求已绑定其他生成参数，未重复提交。");
    return row;
  }

  reserve(scope: Scope, input: ThreeDInput, hash: string, binding: string, now: number) {
    // The insert, concurrency limit and duplicate guard are one atomic statement, even across processes.
    const id = `3d_${randomUUID()}`;
    this.db.run(`INSERT INTO three_d_jobs
      (id,workspace_id,session_id,request_id,request_hash,binding,provider_id,model_id,mode,status,created_at,next_poll)
      SELECT ?,?,?,?,?,?,?,?,?,'submitting',?,? WHERE
      (SELECT count(*) FROM three_d_jobs WHERE model_id=? AND next_poll IS NOT NULL) < 3 ON CONFLICT DO NOTHING`,
      [id, scope.workspaceId, scope.sessionId, input.clientRequestId, hash, binding, input.model.providerID,
        input.model.modelID, input.mode, now, now + 300_000, input.model.modelID]);
    const row = this.replay(scope, input.clientRequestId, hash);
    if (!row) throw new ApiError(429, "3d_busy", "此 3D 模型已有三个任务，请等待完成。");
    return { row, claimed: row.id === id };
  }

  submitted(id: string, remote: string, now: number) {
    this.db.run("UPDATE three_d_jobs SET status='queued',upstream_id=?,next_poll=? WHERE id=? AND status='submitting'", [remote, now, id]);
  }

  due(now: number) {
    return this.db.all<ThreeDRow>("SELECT * FROM three_d_jobs WHERE next_poll<=? ORDER BY next_poll LIMIT 3", [now]);
  }

  schedule(id: string, status: "queued" | "running" | "downloading", next: number, failures = 0) {
    this.db.run("UPDATE three_d_jobs SET status=?,next_poll=?,failures=? WHERE id=? AND next_poll IS NOT NULL AND upstream_id IS NOT NULL",
      [status, next, failures, id]);
  }

  fail(id: string, code: string, message: string) {
    this.db.run("UPDATE three_d_jobs SET status=?,next_poll=NULL,error_code=?,error_message=? WHERE id=? AND next_poll IS NOT NULL",
      [code === "submission_unknown" ? code : "failed", code, message, id]);
  }

  unknown(id: string) {
    this.fail(id, "submission_unknown", "无法确认腾讯是否已接收任务，可能已计费。请先在腾讯侧核对，不要重复提交。");
  }

  complete(id: string, artifact: Artifact, credits?: number) {
    this.db.run("UPDATE three_d_jobs SET status='completed',next_poll=NULL,artifact=?,credits=? WHERE id=? AND status='downloading'",
      [JSON.stringify(artifact), credits ?? null, id]);
  }
}
