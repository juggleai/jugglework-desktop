import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { ApiError } from "./errors.js";
import { projectOpencodeV2HistoryPage } from "./opencode-v2-history-projection.js";
import type { createOpencodeV2HistoryTransport } from "./opencode-v2-history.js";
import { boundReadToolPayload, type SessionMessageReadModel } from "./session-read-model.js";

/** One reader per binding. Product continuations are authenticated for this
 * process and exact session: clients cannot substitute an engine cursor/order. */
export function productHistory(history: Pick<ReturnType<typeof createOpencodeV2HistoryTransport>, "list">) {
  const key = randomBytes(32);
  const signature = (id: string, data: string) => createHmac("sha256", key).update(JSON.stringify([id, data])).digest("base64url");
  const invalid = () => new ApiError(400, "invalid_query", "Invalid history continuation");
  function encode(id: string, cursor: string) {
    const data = Buffer.from(cursor).toString("base64url");
    const token = `${signature(id, data)}.${data}`;
    if (token.length > 4096) throw new ApiError(502, "history_unavailable", "Invalid upstream continuation");
    return token;
  }
  function decodeBefore(id: string, token: string | null) {
    if (token === null) return undefined;
    if (token.length > 4096) throw invalid();
    const match = /^([\w-]{43})\.([\w-]+)$/.exec(token);
    if (!match || !timingSafeEqual(Buffer.from(signature(id, match[2]!)), Buffer.from(match[1]!))) throw invalid();
    return Buffer.from(match[2]!, "base64url").toString();
  }

  async function read(id: string, limit: number, cursor: string | undefined, signal: AbortSignal) {
    const items: SessionMessageReadModel[] = [], seen = new Set<string>(), ids = new Set<string>();
    if (cursor) seen.add(cursor);
    // The wire returns next even on its last nonempty page. Look through
    // invisible rows, not just one raw row, before promising another page.
    // Bound sparse/corrupt histories; don't silently report end on failure.
    for (let pages = 0; pages < 64; pages++) {
      const probing = items.length === limit;
      const size = probing ? 32 : Math.min(200, limit - items.length);
      const page = await history.list(id, cursor ? { cursor, limit: size } : { order: "desc", limit: size }, signal);
      if (page.data.length > size) break;
      const next = page.cursor.next;
      if (!page.data.length) {
        if (next || page.cursor.previous) break;
        return { items: boundReadToolPayload(items.reverse()), page: { hasOlder: false, olderCursor: null } };
      }
      // Even a lookahead page must advance. Otherwise we'd publish a cursor
      // which is known to fail when a client actually follows it.
      if (!next || seen.has(next)) break;
      for (const row of page.data) {
        if ((row.sessionID !== undefined && row.sessionID !== id) || ids.has(row.id))
          throw new ApiError(502, "history_unavailable", "Inconsistent session history");
        ids.add(row.id);
      }
      const display = projectOpencodeV2HistoryPage(id, page).messages;
      if (probing && display.length && cursor) return { items: boundReadToolPayload(items.reverse()), page: { hasOlder: true, olderCursor: encode(id, cursor) } };
      items.push(...display);
      seen.add(next);
      cursor = next;
    }
    throw new ApiError(502, "history_unavailable", "History pagination could not be confirmed");
  }
  return { decodeBefore, read };
}
