import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AutomationSqlite } from "../automation/sqlite.js";
import { createSourceSnapshot, verifySourceSnapshot, type SourceFile, type SourceSnapshotManifest } from "./snapshot.js";

export type ProjectScope = Readonly<{ workspaceId: string; sessionId: string }>;
type Head = { revision: number };
type Key = [string, string, string];
type Submission = { turnId: string; projectId: string; revision: number };

/** Internal repository. Scope must be resolved by the host, never from tool arguments. */
export class HyperFramesProjectStore {
  constructor(private readonly db: AutomationSqlite, private readonly directory?: string) {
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
      const previous = this.sessionProject(scope);
      const projectId = previous ?? randomUUID();
      const key = this.key(scope, projectId);
      const current = previous ? this.head(key)?.revision : 0;
      if (current === undefined) throw new Error("hyperframes_project_not_found");
      const revision = this.nextRevision(key, current);
      const update = this.db.run(`UPDATE hyperframes_submissions SET project = ?, revision = ?
        WHERE workspace = ? AND session = ? AND submission = ? AND project IS NULL`,
        [projectId, revision, ...this.key(scope, submissionId)]);
      if (update.changes !== 1) throw new Error("hyperframes_submission_not_pending");
      if (previous) {
        this.db.run(`UPDATE hyperframes_projects SET revision = ? WHERE workspace = ? AND session = ? AND project = ?`, [revision, ...key]);
      } else this.db.run("INSERT INTO hyperframes_projects VALUES (?, ?, ?, 1)", key);
      return this.persist(key, revision, sealed, current);
    });
  }

  private sessionProject(scope: ProjectScope) {
    const [workspace, session] = this.key(scope, "");
    return this.db.get<{ project: string }>(`SELECT project FROM hyperframes_submissions
      WHERE workspace = ? AND session = ? AND project IS NOT NULL ORDER BY rowid DESC LIMIT 1`,
      [workspace, session])?.project;
  }

  submissionTarget(scope: ProjectScope, turnId: string): Submission | null {
    return this.db.get<Submission>(`SELECT submission AS turnId, project AS projectId, revision
      FROM hyperframes_submissions JOIN hyperframes_revisions USING (workspace, session, project, revision)
      WHERE workspace = ? AND session = ? AND submission = ?`, this.key(scope, turnId)) ?? null;
  }

  currentSubmission(scope: ProjectScope): Submission | null {
    const project = this.sessionProject(scope);
    if (!project) return null;
    return this.db.get<Submission>(`SELECT submission AS turnId, project AS projectId, revision
      FROM hyperframes_submissions JOIN hyperframes_projects USING (workspace, session, project, revision)
      JOIN hyperframes_revisions USING (workspace, session, project, revision)
      WHERE workspace = ? AND session = ? AND project = ?`, this.key(scope, project)) ?? null;
  }

  readSubmission(scope: ProjectScope, turnId: string) {
    const row = this.submissionTarget(scope, turnId);
    if (!row || (this.directory && this.currentSubmission(scope)?.turnId !== turnId)) return null;
    return this.read(scope, row.projectId, row.revision);
  }

  // Keep linked cuts independent of the mutable workspace head. Blobs deduplicate by digest.
  pinned(scope: ProjectScope, turnId: string, create = false) {
    const row = this.submissionTarget(scope, turnId);
    if (!row) throw new Error("hyperframes_revision_not_found");
    const key = this.key(scope, row.projectId);
    const { manifest } = this.record(key, row.revision);
    if (create && this.currentSubmission(scope)?.turnId === turnId) {
      const verified = this.load(key, row.revision);
      this.db.transaction(() => {
        verified.files.forEach((file, index) => this.db.run(
          "INSERT INTO hyperframes_source_blobs VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
          [...key, manifest.files[index]!.sha256, file.bytes]));
      });
    }
    return { ...row, ...this.load(key, row.revision, { manifest }) };
  }

  restoreSubmission(scope: ProjectScope, target: { turnId: string; html: string } | null) {
    return this.db.transaction(() => {
      const project = this.sessionProject(scope);
      const row = target && this.submissionTarget(scope, target.turnId);
      if (target && (!row || row.projectId !== project)) throw new Error("hyperframes_submission_not_found");
      if (!project) return null;
      const key = this.key(scope, project);
      const current = this.head(key)?.revision;
      if (current === undefined) throw new Error("hyperframes_project_not_found");
      const sealed = row && target ? verifySourceSnapshot(this.record(key, row.revision).manifest,
        [{ path: "index.html", bytes: Buffer.from(target.html) }]) : null;
      // Zero hides an undone creation without losing its project identity or revision index.
      this.db.run(`UPDATE hyperframes_projects SET revision = ? WHERE workspace = ? AND session = ? AND project = ?`,
        [row?.revision ?? 0, ...key]);
      if (this.directory) {
        const previous = this.previousFile(key, current);
        if (sealed && row) this.markWorkspace(key, row.revision, sealed.manifest);
        if (sealed || previous) publish(this.directory, project, previous, sealed);
      } else if (row) this.load(key, row.revision);
      return row;
    });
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
      const revision = this.nextRevision(key, expectedRevision);
      const updated = this.db.run(`UPDATE hyperframes_projects SET revision = ?
        WHERE workspace = ? AND session = ? AND project = ? AND revision = ?`, [revision, ...key, expectedRevision]);
      if (updated.changes !== 1) {
        if (!this.head(key)) throw new Error("hyperframes_project_not_found");
        throw new Error("hyperframes_revision_conflict");
      }
      return this.persist(key, revision, sealed, expectedRevision);
    });
  }

  read(scope: ProjectScope, projectId: string, revision?: number) {
    const key = this.key(scope, projectId);
    return this.db.transaction(() => {
      const head = this.head(key);
      if (!head?.revision) throw new Error("hyperframes_project_not_found");
      const selected = revision ?? head.revision;
      if (!Number.isSafeInteger(selected) || selected < 1 || selected > head.revision ||
          (this.directory && selected !== head.revision)) throw new Error("hyperframes_revision_not_found");
      const record = this.record(key, selected);
      const verified = this.load(key, selected, record);
      if (this.directory && record.storage !== "workspace-v2") {
        this.markWorkspace(key, selected, verified.manifest);
        publish(this.directory, projectId, null, verified);
      }
      return { projectId, revision: selected, ...verified };
    });
  }

  private record(key: Key, selected: number): { storage?: string; manifest: SourceSnapshotManifest } {
    const row = this.db.get<{ manifest: string }>(`SELECT manifest FROM hyperframes_revisions
      WHERE workspace = ? AND session = ? AND project = ? AND revision = ?`, [...key, selected]);
    if (!row) throw new Error("hyperframes_revision_not_found");
    const record = JSON.parse(row.manifest);
    return record.storage ? record : { manifest: record };
  }

  private load(key: Key, selected: number, { storage, manifest } = this.record(key, selected)) {
    if (storage) {
      if (!this.directory) throw new Error('hyperframes_workspace_required');
      if (storage !== "workspace-v1" && storage !== "workspace-v2") throw new Error("hyperframes_invalid_storage");
      const dir = projectDirectory(this.directory, key[2], false, storage === "workspace-v1" ? selected : undefined);
      return readVerified(join(dir, "index.html"), manifest);
    }
    const blobs = manifest.files.map(entry => {
      const blob = this.db.get<{ bytes: Uint8Array }>(`SELECT bytes FROM hyperframes_source_blobs
        WHERE workspace = ? AND session = ? AND project = ? AND digest = ?`, [...key, entry.sha256]);
      if (!blob) throw new Error("hyperframes_source_blob_missing");
      return { path: entry.path, bytes: blob.bytes };
    });
    return verifySourceSnapshot(manifest, blobs);
  }

  private markWorkspace(key: Key, revision: number, manifest: SourceSnapshotManifest) {
    this.db.run(`UPDATE hyperframes_revisions SET manifest = ? WHERE workspace = ? AND session = ? AND project = ? AND revision = ?`,
      [workspaceRecord(manifest), ...key, revision]);
  }

  private previousFile(key: Key, revision: number) {
    if (!revision) return null;
    const record = this.record(key, revision);
    if (record.storage === "workspace-v2") return record.manifest;
    this.load(key, revision, record); // Verify legacy head without materializing an obsolete copy.
    return null;
  }

  /** For an already verified host session; listing does not load any source bytes. */
  list(scope: ProjectScope, afterProjectId?: string) {
    const [workspace, session] = this.key(scope, "");
    const rows = this.db.all<{ projectId: string; revision: number }>(`SELECT project AS projectId, revision
      FROM hyperframes_projects WHERE workspace = ? AND session = ? AND revision > 0 AND project > ?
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

  private nextRevision(key: Key, current: number) {
    const last = this.db.get<Head>(`SELECT revision FROM hyperframes_revisions WHERE workspace = ? AND session = ? AND project = ?
      ORDER BY revision DESC LIMIT 1`, key);
    const revision = Math.max(current, last?.revision ?? 0) + 1;
    if (!Number.isSafeInteger(revision)) throw new Error("hyperframes_invalid_revision");
    return revision;
  }

  private persist(key: Key, revision: number, sealed: ReturnType<typeof createSourceSnapshot>, current = 0) {
    if (!this.directory) for (const [index, file] of sealed.files.entries()) {
      this.db.run(`INSERT INTO hyperframes_source_blobs VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
        [...key, sealed.manifest.files[index]!.sha256, file.bytes]);
    }
    this.db.run("INSERT INTO hyperframes_revisions VALUES (?, ?, ?, ?, ?)", [...key, revision,
      this.directory ? workspaceRecord(sealed.manifest) : JSON.stringify(sealed.manifest)]);
    if (this.directory) publish(this.directory, key[2], this.previousFile(key, current), sealed);
    return { projectId: key[2], revision, manifest: sealed.manifest };
  }
}

const workspaceRecord = (manifest: SourceSnapshotManifest) => JSON.stringify({ storage: 'workspace-v2', manifest });

// Conversation projects are standalone HTML. Never use a caller-supplied filename.
function htmlEntry(manifest: SourceSnapshotManifest) {
  const entry = manifest.files[0];
  if (manifest.files.length !== 1 || entry?.path !== 'index.html' || !Number.isSafeInteger(entry.size) || entry.size < 1 || entry.size > 2*1024*1024)
    throw new Error('hyperframes_invalid_workspace_revision');
  return entry;
}

function projectDirectory(root: string, project: string, create: boolean, legacy?: number) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(project) || realpathSync(root) !== root)
    throw new Error('hyperframes_unsafe_directory');
  let dir = root;
  const parts = ['HyperFrames', project];
  if (legacy !== undefined) parts.push(`v${legacy}`);
  for (const part of parts) {
    dir = join(dir, part);
    if (create) {
      try { mkdirSync(dir, { mode: 0o700 }); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
    }
    if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== dir) throw new Error('hyperframes_unsafe_directory');
  }
  return dir;
}

function readVerified(file: string, manifest: SourceSnapshotManifest) {
  const entry = htmlEntry(manifest);
  if (!lstatSync(file).isFile()) throw new Error('hyperframes_invalid_file');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== entry.size || realpathSync(file) !== file) throw new Error('hyperframes_invalid_file');
    const bytes = Buffer.alloc(entry.size);
    if (readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) throw new Error('hyperframes_short_read');
    const sealed = verifySourceSnapshot(manifest, [{path: 'index.html', bytes}]);
    const after = lstatSync(file);
    if (!after.isFile() || after.dev !== stat.dev || after.ino !== stat.ino || after.nlink !== 1 || after.ctimeMs !== stat.ctimeMs)
      throw new Error('hyperframes_invalid_file');
    return sealed;
  } finally { closeSync(fd); }
}

function publish(root: string, project: string, previous: SourceSnapshotManifest | null, next: ReturnType<typeof createSourceSnapshot> | null) {
  if (next) htmlEntry(next.manifest);
  const dir = projectDirectory(root, project, !previous);
  const file = join(dir, 'index.html');
  if (!next) {
    if (previous) {
      readVerified(file, previous);
      unlinkSync(file);
    }
    return;
  }
  const temp = join(dir, `.${randomUUID()}.tmp`);
  const fd = openSync(temp, 'wx', 0o600);
  let renamed = false;
  try {
    writeFileSync(fd, next.files[0]!.bytes);
    fsyncSync(fd);
    projectDirectory(root, project, false);
    if (previous) readVerified(file, previous);
    const staged = lstatSync(temp);
    const opened = fstatSync(fd);
    if (!staged.isFile() || staged.nlink !== 1 || staged.dev !== opened.dev || staged.ino !== opened.ino)
      throw new Error('hyperframes_invalid_file');
    if (previous) {
      renameSync(temp, file);
      renamed = true;
    } else linkSync(temp, file); // Exclusive creation, including redo and migration.
  } finally {
    closeSync(fd);
    if (!renamed && realpathSync(dir) === dir) unlinkSync(temp);
  }
}
