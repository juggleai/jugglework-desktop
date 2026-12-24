import { randomUUID } from "node:crypto";
import type { AutomationSqlite } from "../automation/sqlite.js";
import { createSourceSnapshot, verifySourceSnapshot, type SourceFile, type SourceSnapshotManifest } from "./snapshot.js";

export type ProjectScope = Readonly<{ workspaceId: string; sessionId: string }>;
type Head = { revision: number };

/** Internal repository. Scope must be resolved by the host, never from tool arguments. */
export class HyperFramesProjectStore {
  constructor(private readonly db: AutomationSqlite) {
    db.exec(`CREATE TABLE IF NOT EXISTS hyperframes_projects (
      workspace TEXT NOT NULL, session TEXT NOT NULL, project TEXT NOT NULL, revision INTEGER NOT NULL,
      PRIMARY KEY (workspace, session, project)
    ); CREATE TABLE IF NOT EXISTS hyperframes_revisions (
      workspace TEXT NOT NULL, session TEXT NOT NULL, project TEXT NOT NULL, revision INTEGER NOT NULL, manifest TEXT NOT NULL,
      PRIMARY KEY (workspace, session, project, revision)
    ); CREATE TABLE IF NOT EXISTS hyperframes_source_blobs (
      workspace TEXT NOT NULL, session TEXT NOT NULL, project TEXT NOT NULL, digest TEXT NOT NULL, bytes BLOB NOT NULL,
      PRIMARY KEY (workspace, session, project, digest)
    ); CREATE TABLE IF NOT EXISTS hyperframes_submissions (
      workspace TEXT NOT NULL, session TEXT NOT NULL, submission TEXT NOT NULL, project TEXT, revision INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (workspace, session, submission)
    );`);
    // Legacy submissions always referred to revision 1, even if the head moved.
    if (!db.get("SELECT 1 FROM pragma_table_info('hyperframes_submissions') WHERE name = 'revision'")) {
      db.exec("ALTER TABLE hyperframes_submissions ADD COLUMN revision INTEGER NOT NULL DEFAULT 1");
    }
  }

  /** An unresolved claim is never retried automatically, even after restart. */
  claimSubmission(scope: ProjectScope, submissionId: string) {
    return this.db.run(`INSERT INTO hyperframes_submissions (workspace, session, submission) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`,
      this.key(scope, submissionId)).changes === 1;
  }

  createForSubmission(scope: ProjectScope, submissionId: string, files: readonly SourceFile[]) {
    const sealed = createSourceSnapshot(files);
    return this.db.transaction(() => {
      const previous = this.db.get<{ project: string }>(`SELECT project FROM hyperframes_submissions
        WHERE workspace = ? AND session = ? AND project IS NOT NULL ORDER BY rowid DESC LIMIT 1`,
        [scope.workspaceId, scope.sessionId]);
      const projectId = previous?.project ?? randomUUID();
      const key = this.key(scope, projectId);
      const revision = previous ? (this.head(key)?.revision ?? NaN) + 1 : 1;
      if (!Number.isSafeInteger(revision)) throw new Error("hyperframes_invalid_revision");
      const update = this.db.run(`UPDATE hyperframes_submissions SET project = ?, revision = ?
        WHERE workspace = ? AND session = ? AND submission = ? AND project IS NULL`,
        [projectId, revision, ...this.key(scope, submissionId)]);
      if (update.changes !== 1) throw new Error("hyperframes_submission_not_pending");
      if (previous) {
        this.db.run(`UPDATE hyperframes_projects SET revision = ? WHERE workspace = ? AND session = ? AND project = ?`, [revision, ...key]);
      } else this.db.run("INSERT INTO hyperframes_projects VALUES (?, ?, ?, 1)", key);
      return this.persist(key, revision, sealed);
    });
  }

  readSubmission(scope: ProjectScope, submissionId: string) {
    const row = this.db.get<{ project: string | null; revision: number }>(`SELECT project, revision FROM hyperframes_submissions
      WHERE workspace = ? AND session = ? AND submission = ?`, this.key(scope, submissionId));
    return row?.project ? this.read(scope, row.project, row.revision) : null;
  }

  create(scope: ProjectScope, files: readonly SourceFile[]) {
    const sealed = createSourceSnapshot(files);
    const projectId = randomUUID();
    const key = this.key(scope, projectId);
    return this.db.transaction(() => {
      this.db.run("INSERT INTO hyperframes_projects VALUES (?, ?, ?, 1)", key);
      return this.persist(key, 1, sealed);
    });
  }

  write(scope: ProjectScope, projectId: string, expectedRevision: number, files: readonly SourceFile[]) {
    const key = this.key(scope, projectId);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1 || expectedRevision >= Number.MAX_SAFE_INTEGER) {
      throw new Error("hyperframes_invalid_revision");
    }
    const sealed = createSourceSnapshot(files);
    return this.db.transaction(() => {
      const updated = this.db.run(`UPDATE hyperframes_projects SET revision = revision + 1
        WHERE workspace = ? AND session = ? AND project = ? AND revision = ?`, [...key, expectedRevision]);
      if (updated.changes !== 1) {
        if (!this.head(key)) throw new Error("hyperframes_project_not_found");
        throw new Error("hyperframes_revision_conflict");
      }
      return this.persist(key, expectedRevision + 1, sealed);
    });
  }

  read(scope: ProjectScope, projectId: string, revision?: number) {
    const key = this.key(scope, projectId);
    const head = this.head(key);
    if (!head) throw new Error("hyperframes_project_not_found");
    const selected = revision ?? head.revision;
    if (!Number.isSafeInteger(selected) || selected < 1 || selected > head.revision) throw new Error("hyperframes_revision_not_found");
    const row = this.db.get<{ manifest: string }>(`SELECT manifest FROM hyperframes_revisions
      WHERE workspace = ? AND session = ? AND project = ? AND revision = ?`, [...key, selected]);
    if (!row) throw new Error("hyperframes_revision_not_found");
    const manifest = JSON.parse(row.manifest) as SourceSnapshotManifest;
    const blobs = manifest.files.map(entry => {
      const blob = this.db.get<{ bytes: Uint8Array }>(`SELECT bytes FROM hyperframes_source_blobs
        WHERE workspace = ? AND session = ? AND project = ? AND digest = ?`, [...key, entry.sha256]);
      if (!blob) throw new Error("hyperframes_source_blob_missing");
      return { path: entry.path, bytes: blob.bytes };
    });
    return { projectId, revision: selected, ...verifySourceSnapshot(manifest, blobs) };
  }

  /** For an already verified host session; listing does not load any source bytes. */
  list(scope: ProjectScope, afterProjectId?: string) {
    const [workspace, session] = this.key(scope, "");
    const rows = this.db.all<{ projectId: string; revision: number }>(`SELECT project AS projectId, revision
      FROM hyperframes_projects WHERE workspace = ? AND session = ? AND project > ?
      ORDER BY project LIMIT 51`, [workspace, session, afterProjectId ?? ""]);
    const projects = rows.slice(0, 50);
    return { projects, nextCursor: rows.length > 50 ? projects[49]!.projectId : null };
  }

  private key(scope: ProjectScope, projectId: string): [string, string, string] {
    if (!scope.workspaceId?.trim() || !scope.sessionId?.trim()) throw new Error("hyperframes_scope_required");
    return [scope.workspaceId, scope.sessionId, projectId];
  }

  private head(key: [string, string, string]) {
    return this.db.get<Head>(`SELECT revision FROM hyperframes_projects
      WHERE workspace = ? AND session = ? AND project = ?`, key);
  }

  private persist(key: [string, string, string], revision: number, sealed: ReturnType<typeof createSourceSnapshot>) {
    for (const [index, file] of sealed.files.entries()) {
      this.db.run(`INSERT INTO hyperframes_source_blobs VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
        [...key, sealed.manifest.files[index]!.sha256, file.bytes]);
    }
    this.db.run("INSERT INTO hyperframes_revisions VALUES (?, ?, ?, ?, ?)", [...key, revision, JSON.stringify(sealed.manifest)]);
    return { projectId: key[2], revision, manifest: sealed.manifest };
  }
}
