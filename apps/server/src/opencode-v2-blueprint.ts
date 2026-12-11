import { createHash, randomBytes } from "node:crypto";
import { isAbsolute, normalize } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

const maxMessages = 100;
const maxImportBytes = 256 * 1024;
const normalizedText = z.string().min(1).max(maxImportBytes)
  .refine((value) => value.trim() === value && !/[\0\uD800-\uDFFF]/u.test(value));
const textStarter = z.strictObject({
  id: normalizedText,
  title: normalizedText,
  openOnFirstLoad: z.boolean(),
  messages: z.array(z.strictObject({ role: z.enum(["user", "assistant"]), text: normalizedText })).max(maxMessages),
});
const workspaceIdentity = z.strictObject({
  projectID: z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/),
  directory: z.string().refine((path) => isAbsolute(path) && normalize(path) === path && !path.includes("\0")),
});

const zeroTokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
const freshID = (prefix: "ses" | "msg") => `${prefix}_${randomBytes(13).toString("hex")}`;
const importPath = "/api/experimental/session/import";

export type V2BlueprintRequest = (path: string, request: { method: "GET" } | { method: "POST"; body: string }) => Promise<Response>;

export type V2BlueprintImportResult =
  | { status: "confirmed"; sessionId: string; templateId: string }
  | { status: "not_sent"; reason: "id_occupied" | "preflight_unconfirmed" | "attempt_consumed" }
  | { status: "conflict" }
  | { status: "unknown"; reason: "receipt_unconfirmed" | "readback_unconfirmed" };

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

async function responseRecord(response: Response) {
  return record(await response.json());
}

async function successData(response: Response) {
  const envelope = await responseRecord(response);
  return envelope && !Object.hasOwn(envelope, "error") ? envelope.data : undefined;
}

/** Qualification only: one normalized, text-only starter from blueprint-sessions.ts.
 * Pass a host-verified project/directory and an authenticated, no-retry request
 * bound to one pinned, privately controlled engine. Never get scope from an import.
 * New IDs are not v1 IDs. The assistant model label is historical only; no v1
 * parts, user model/agent, parent linkage or v2 model/agent switches are authored.
 * Use the blueprint journal for cross-process deduplication; never replay an
 * unconfirmed attempt by preparing fresh IDs. */
export function prepareOpencodeV2BlueprintImport(input: {
  template: unknown;
  workspace: { projectID: string; directory: string };
  now?: number;
}) {
  const template = textStarter.safeParse(input.template);
  const workspace = workspaceIdentity.safeParse(input.workspace);
  const now = input.now ?? Date.now();
  if (!template.success || !workspace.success || !Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(now + maxMessages)) {
    throw new TypeError("Unsupported OpenCode v2 text starter or workspace identity");
  }

  const { id: templateId, title, openOnFirstLoad, messages } = template.data;
  const { projectID, directory } = workspace.data;
  const id = freshID("ses");
  const info = {
    id, projectID, title, location: { directory }, cost: 0, tokens: zeroTokens,
    time: { created: now, updated: now + messages.length },
  };
  const rows = messages.map(({ role, text }, index) => {
    const created = now + index;
    const id = freshID("msg");
    if (role === "user") return { id, type: role, time: { created }, text };
    return {
      id, type: role, time: { created, completed: created },
      // Match the label assigned by the v1 starter seeder, without configuring a provider.
      agent: "jugglework", model: { providerID: "openai", id: "gpt-5.4" },
      content: [{ type: "text", text }], cost: 0, tokens: zeroTokens,
    };
  });
  const body = JSON.stringify({ info, messages: rows });
  if (Buffer.byteLength(body) > maxImportBytes) throw new RangeError("OpenCode v2 text starter is too large");
  const fingerprint = createHash("sha256").update(JSON.stringify([
    "opencode-v2-blueprint-text-v1", projectID, directory, title, openOnFirstLoad,
    messages.map(({ role, text }) => [role, text]),
  ])).digest("hex");

  const sessionPath = `/api/session/${id}`;
  const exportPath = `/api/experimental/session/${id}/export`;
  let attempted = false;

  function matchesInfo(value: unknown) {
    const actual = record(value);
    const time = record(actual?.time);
    const updated = time?.updated;
    if (!actual || typeof updated !== "number" || !Number.isSafeInteger(updated) || updated < now) return false;
    // Experimental import rewrites updated time. Compare every other field,
    // including exact workspace/project, root shape, title and creation time.
    return isDeepStrictEqual({ ...actual, time: { ...time, updated: info.time.updated } }, info);
  }

  async function inspect(request: V2BlueprintRequest): Promise<"matching_snapshot" | "unconfirmed"> {
    try {
      const detail = await request(sessionPath, { method: "GET" });
      if (detail.status !== 200) {
        await detail.body?.cancel();
        return "unconfirmed";
      }
      if (!matchesInfo(await successData(detail))) return "unconfirmed";
      const exported = await request(exportPath, { method: "GET" });
      if (exported.status !== 200) {
        await exported.body?.cancel();
        return "unconfirmed";
      }
      const snapshot = record(await successData(exported));
      return matchesInfo(snapshot?.info) && isDeepStrictEqual(snapshot?.messages, rows) ? "matching_snapshot" : "unconfirmed";
    } catch {
      return "unconfirmed";
    }
  }

  return {
    sessionId: id,
    templateId,
    openOnFirstLoad,
    fingerprint,
    // Read-only evidence: an exact snapshot is not proof that our POST won.
    inspect,
    async submit(request: V2BlueprintRequest): Promise<V2BlueprintImportResult> {
      if (attempted) return { status: "not_sent", reason: "attempt_consumed" };
      attempted = true;
      try {
        const existing = await request(sessionPath, { method: "GET" });
        if (existing.status === 200 && record(await successData(existing))?.id === id) {
          return { status: "not_sent", reason: "id_occupied" };
        }
        if (existing.status !== 404) {
          if (!existing.bodyUsed) await existing.body?.cancel();
          return { status: "not_sent", reason: "preflight_unconfirmed" };
        }
        const missing = await responseRecord(existing);
        if (missing?._tag !== "SessionNotFoundError" || missing.sessionID !== id || typeof missing.message !== "string") {
          return { status: "not_sent", reason: "preflight_unconfirmed" };
        }
      } catch {
        return { status: "not_sent", reason: "preflight_unconfirmed" };
      }
      try {
        const receipt = await request(importPath, { method: "POST", body });
        if (receipt.status === 409) {
          await receipt.body?.cancel();
          return { status: "conflict" };
        }
        if (receipt.status !== 200) {
          await receipt.body?.cancel();
          return { status: "unknown", reason: "receipt_unconfirmed" };
        }
        if (!matchesInfo(await successData(receipt))) return { status: "unknown", reason: "receipt_unconfirmed" };
      } catch {
        return { status: "unknown", reason: "receipt_unconfirmed" };
      }
      if (await inspect(request) !== "matching_snapshot") return { status: "unknown", reason: "readback_unconfirmed" };
      return { status: "confirmed", sessionId: id, templateId };
    },
  };
}
