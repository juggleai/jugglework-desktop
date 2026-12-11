import { createHash } from "node:crypto";
import type { AdmissionIdentity } from "./opencode-admission.js";
import type { createOpencodeV2HistoryTransport } from "./opencode-v2-history.js";
import type { createOpencodeV2SessionTransport, V2Delivery } from "./opencode-v2-session.js";
import { openRuntimeSqliteDatabase } from "./runtime-db.js";

type Transport = Pick<ReturnType<typeof createOpencodeV2SessionTransport>, "prompt" | "cancelPending">;
type Evidence = Pick<ReturnType<typeof createOpencodeV2SessionTransport>, "inbox"> &
  Pick<ReturnType<typeof createOpencodeV2HistoryTransport>, "lookupMessage">;
type AdmissionRow = {
  fingerprint: string;
  state: "unconfirmed" | "admitted" | "cancelled";
  delivery: V2Delivery | null;
};
type AdmissionPrompt = { text: string; delivery: V2Delivery; resume?: boolean };

export class V2AdmissionError extends Error {
  constructor(readonly code: "request_conflict" | "request_cancelled" | "outcome_unconfirmed" | "request_not_found") {
    super(`OpenCode v2 admission: ${code}`);
  }
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

const fingerprintOf = (prompt: AdmissionPrompt) => digest([prompt.text, prompt.delivery, prompt.resume ?? true]);

/** This namespace is for v2 admissions first submitted through this journal.
 * Legacy in-flight writes must be reconciled before an engine cutover. */
type V2Identity = Omit<AdmissionIdentity, "source"> & { source: AdmissionIdentity["source"] | "workspace-inbox" | "main-window" };

export function v2AdmissionId(identity: V2Identity): string {
  return `msg_${digest(["jugglework-opencode-v2-admission", identity.workspaceId, identity.sessionId, identity.source, identity.id])}`;
}

/** Wrap a workspace-authorized transport, using JuggleWork's DB, not OpenCode's.
 * An unconfirmed POST is never replayed automatically, including after a crash. */
export async function openOpencodeV2Admission(options: { path: string; transport: Transport; evidence?: Evidence }) {
  const db = await openRuntimeSqliteDatabase(options.path);
  try {
    db.sqlite.exec(`CREATE TABLE IF NOT EXISTS opencode_v2_admissions (
      id TEXT PRIMARY KEY NOT NULL,
      fingerprint TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('unconfirmed', 'admitted', 'cancelled')),
      delivery TEXT CHECK (delivery IN ('queue', 'steer'))
    )`);
    const prepare = (sql: string) => db.kind === "bun" ? db.sqlite.query(sql) : db.sqlite.prepare(sql);
    const get = prepare("SELECT fingerprint, state, delivery FROM opencode_v2_admissions WHERE id = ?");
    const reserve = prepare("INSERT INTO opencode_v2_admissions (id, fingerprint, state) VALUES (?, ?, 'unconfirmed') ON CONFLICT(id) DO NOTHING");
    const acknowledge = prepare("UPDATE opencode_v2_admissions SET state = 'admitted', delivery = ? WHERE id = ? AND state = 'unconfirmed'");
    const cancel = prepare("UPDATE opencode_v2_admissions SET state = 'cancelled' WHERE id = ? AND state != 'cancelled'");
    const lookup = (id: string) => get.get(id) as AdmissionRow | null | undefined;

    return {
      close: db.close,

      state(identity: V2Identity) { return lookup(v2AdmissionId(identity))?.state; },

      matches(identity: V2Identity, prompt: AdmissionPrompt) {
        return lookup(v2AdmissionId(identity))?.fingerprint === fingerprintOf(prompt);
      },

      async admit(identity: V2Identity, prompt: AdmissionPrompt, signal?: AbortSignal) {
        const id = v2AdmissionId(identity);
        const sessionID = identity.sessionId;
        const request = { id, text: prompt.text, delivery: prompt.delivery, resume: prompt.resume ?? true };
        const fingerprint = fingerprintOf(request);
        if (Number(reserve.run(id, fingerprint).changes) === 0) {
          const existing = lookup(id);
          if (existing?.state === "cancelled") throw new V2AdmissionError("request_cancelled");
          if (existing?.fingerprint !== fingerprint) throw new V2AdmissionError("request_conflict");
          if (existing.state === "admitted" && existing.delivery) {
            return { id, sessionID, type: "user" as const, delivery: existing.delivery };
          }
          if (!options.evidence) throw new V2AdmissionError("outcome_unconfirmed");
          const matching = (await options.evidence.inbox(sessionID, signal)).find((item) =>
            item.id === id && item.sessionID === sessionID && item.type === "user" && item.payload?.text === request.text);
          const message = matching ? undefined : await options.evidence.lookupMessage(sessionID, id, signal);
          if (!matching && (message?.id !== id || message.type !== "user" || message.text !== request.text)) {
            throw new V2AdmissionError("outcome_unconfirmed");
          }
          acknowledge.run(matching?.delivery ?? request.delivery, id);
          // Cancellation may have occurred during either reads or acknowledgement.
          const reconciled = lookup(id);
          if (reconciled?.state === "cancelled") throw new V2AdmissionError("request_cancelled");
          if (reconciled?.state !== "admitted" || !reconciled.delivery) throw new V2AdmissionError("outcome_unconfirmed");
          return { id, sessionID, type: "user" as const, delivery: reconciled.delivery };
        }
        const receipt = await options.transport.prompt(sessionID, request, signal);
        if (Number(acknowledge.run(receipt.delivery, id).changes) === 0) {
          // A concurrent DELETE may have reached the engine before the POST.
          // Now that we have a receipt, try to remove the pending item again.
          await options.transport.cancelPending(sessionID, id);
          throw new V2AdmissionError("request_cancelled");
        }
        return { id, sessionID, type: "user" as const, delivery: receipt.delivery };
      },

      async cancelPending(identity: V2Identity, signal?: AbortSignal) {
        const id = v2AdmissionId(identity);
        const existing = lookup(id);
        if (!existing) throw new V2AdmissionError("request_not_found");
        // Persist before DELETE, including when the engine is unreachable.
        // A successful DELETE says nothing about messages already delivered.
        cancel.run(id);
        await options.transport.cancelPending(identity.sessionId, id, signal);
        if (!existing.delivery) throw new V2AdmissionError("outcome_unconfirmed");
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
