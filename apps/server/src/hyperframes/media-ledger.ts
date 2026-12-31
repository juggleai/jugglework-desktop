import type { AutomationSqlite } from "../automation/sqlite.js";
import type { MediaDispatchOutcome, MediaSubmissionLedger } from "./media-approval.js";

/** Stores only request identity and terminal result, never prompts or input paths. */
export class SqliteMediaSubmissionLedger implements MediaSubmissionLedger {
  constructor(private readonly db: AutomationSqlite) {
    db.exec(`CREATE TABLE IF NOT EXISTS hyperframes_media_submissions (
      request_key TEXT PRIMARY KEY NOT NULL, fingerprint TEXT NOT NULL, outcome TEXT
    )`);
  }

  read(key: string) {
    const row = this.db.get<{ fingerprint: string; outcome: string | null }>(
      "SELECT fingerprint, outcome FROM hyperframes_media_submissions WHERE request_key = ?", [key],
    );
    return row ? { fingerprint: row.fingerprint, outcome: row.outcome ? JSON.parse(row.outcome) as MediaDispatchOutcome : null } : undefined;
  }

  claim(key: string, fingerprint: string) {
    return this.db.run("INSERT INTO hyperframes_media_submissions VALUES (?, ?, NULL) ON CONFLICT DO NOTHING", [key, fingerprint]).changes === 1;
  }

  finish(key: string, fingerprint: string, outcome: MediaDispatchOutcome) {
    const update = this.db.run(`UPDATE hyperframes_media_submissions SET outcome = ?
      WHERE request_key = ? AND fingerprint = ? AND outcome IS NULL`, [JSON.stringify(outcome), key, fingerprint]);
    if (update.changes !== 1) throw new Error("hyperframes_media_claim_missing");
  }
}
