import { z } from "zod";

const sessionId = z.string().max(256).regex(/^ses_[a-zA-Z0-9_-]+$/);
const sessionDetail = z.object({
  id: sessionId, title: z.string(), parentID: sessionId.nullish(),
  location: z.object({ directory: z.string() }),
  time: z.object({ created: z.number().nonnegative(), updated: z.number().nonnegative(), archived: z.number().nonnegative().optional() }),
});
const sessionEnvelope = z.object({ data: sessionDetail, error: z.never().optional() });
const sessionPage = z.object({
  data: z.array(z.unknown()).max(200),
  cursor: z.object({ next: z.string().min(1).max(4096).nullish() }),
  error: z.never().optional(),
});
const activityEnvelope = z.object({ data: z.record(z.string(), z.unknown()), error: z.never().optional() });

function projectSession(row: z.infer<typeof sessionDetail>) {
  return { id: row.id, title: row.title, time: row.time, directory: row.location.directory };
}

export type V2Delivery = "queue" | "steer";

type V2Prompt = {
  id: string;
  text: string;
  delivery: V2Delivery;
  resume?: boolean;
};

type V2InboxItem = {
  id: string;
  sessionID: string;
  type: string;
  delivery: V2Delivery;
  payload?: { text?: string };
};

export class V2SessionProtocolError extends Error {
  constructor(readonly operation: string, readonly status?: number) {
    super(`OpenCode v2 ${operation} ${status === undefined ? "outcome could not be confirmed" : `returned HTTP ${status}`}`);
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function isInboxItem(value: unknown, sessionID: string): value is V2InboxItem {
  const item = record(value);
  const payload = record(item?.payload);
  return typeof item?.id === "string" && item.sessionID === sessionID && typeof item.type === "string" &&
    (item.payload === undefined || (payload !== undefined && (payload.text === undefined || typeof payload.text === "string"))) &&
    (item.delivery === "queue" || item.delivery === "steer");
}

/** Qualification transport, not an admission policy. Callers must durably
 * prevent replay of cancelled inputs and conflicting reuse of request IDs
 * before enabling this adapter in a workspace. Never retries writes. */
export function createOpencodeV2SessionTransport(options: {
  url: string;
  username: string;
  password: string;
  fetch?: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;
}) {
  const root = options.url.replace(/\/+$/, "");
  const request = options.fetch ?? fetch;
  const authorization = `Basic ${Buffer.from(`${options.username}:${options.password}`).toString("base64")}`;

  async function send(
    operation: string,
    path: string,
    method: string,
    expectedStatus: number,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await request(`${root}${path}`, {
        method,
        redirect: "error",
        headers: {
          accept: "application/json",
          authorization,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
      });
    } catch {
      throw new V2SessionProtocolError(operation);
    }
    if (response.status !== expectedStatus) {
      await response.body?.cancel().catch(() => undefined);
      throw new V2SessionProtocolError(operation, response.status);
    }
    if (expectedStatus === 204) return;
    try {
      return await response.json();
    } catch {
      throw new V2SessionProtocolError(operation);
    }
  }

  async function activity(signal?: AbortSignal) {
    const active = activityEnvelope.safeParse(await send("read activity", "/api/session/active", "GET", 200, undefined, signal));
    if (!active.success) throw new V2SessionProtocolError("read activity");
    return active.data.data;
  }

  function statusOf(active: Record<string, unknown>, id: string) {
    if (!Object.hasOwn(active, id)) return { type: "idle" } as const;
    if (record(active[id])?.type !== "running") throw new V2SessionProtocolError("read activity");
    return { type: "busy" } as const;
  }

  const sessionPath = (id: string) => `/api/session/${encodeURIComponent(id)}`;
  return {
    async detail(sessionID: string, directory: string, signal?: AbortSignal) {
      const result = sessionEnvelope.safeParse(await send("read session", sessionPath(sessionID), "GET", 200, undefined, signal));
      if (!result.success || result.data.data.id !== sessionID || result.data.data.location.directory !== directory || result.data.data.parentID != null)
        throw new V2SessionProtocolError("read session");
      return projectSession(result.data.data);
    },

    /** The list is evidence, never an adoption source. Check all pages before
     * claiming a complete visible root set (v2 also cursors the last nonempty page). */
    async visibleRoots(directory: string, owned: ReadonlySet<string>, limit: number, signal: AbortSignal) {
      const items: ReturnType<typeof projectSession>[] = [];
      const seen = new Set<string>(), cursors = new Set<string>();
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
      let query = new URLSearchParams({ directory, order: "desc", limit: "200" });
      for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
        const op = "list session roots";
        const page = sessionPage.safeParse(await send(op, `/api/session?${query}`, "GET", 200, undefined, deadline));
        if (!page.success) throw new V2SessionProtocolError(op);
        for (const input of page.data.data) {
          const id = sessionId.safeParse(record(input)?.id);
          if (!id.success || seen.has(id.data)) throw new V2SessionProtocolError(op);
          seen.add(id.data);
          if (!owned.has(id.data)) continue;
          const row = sessionDetail.safeParse(input);
          if (!row.success) throw new V2SessionProtocolError(op);
          if (row.data.location.directory !== directory || row.data.parentID != null || (row.data.time.archived ?? 0) > 0) continue;
          items.push(projectSession(row.data));
          // Consumers use this response to establish a binding. Never present a
          // truncated subset as complete or silently bind from an ambiguous list.
          if (items.length > limit) return { complete: false } as const;
        }
        const cursor = page.data.cursor.next;
        if (!cursor) return { complete: true, items } as const;
        if (!page.data.data.length || cursors.has(cursor)) throw new V2SessionProtocolError(op);
        cursors.add(cursor);
        query = new URLSearchParams({ cursor, limit: "200" });
      }
      throw new V2SessionProtocolError("list session roots");
    },

    async status(sessionID: string, signal?: AbortSignal) {
      return statusOf(await activity(signal), sessionID);
    },

    async rootStatuses(sessionIds: string[], signal?: AbortSignal) {
      if (!sessionIds.length) return {};
      const active = await activity(signal);
      return Object.fromEntries(sessionIds.flatMap(id => Object.hasOwn(active, id) ? [[id, statusOf(active, id)] as const] : []));
    },

    async create(title: string, signal?: AbortSignal) {
      const data = record(record(await send("create session", "/api/session", "POST", 200, { title }, signal))?.data);
      if (typeof data?.id !== "string") throw new V2SessionProtocolError("create session");
      return { id: data.id };
    },

    async prompt(sessionID: string, prompt: V2Prompt, signal?: AbortSignal): Promise<V2InboxItem> {
      const data = record(await send("admit prompt", `${sessionPath(sessionID)}/prompt`, "POST", 200, prompt, signal))?.data;
      if (!isInboxItem(data, sessionID) || data.id !== prompt.id || data.type !== "user") {
        throw new V2SessionProtocolError("admit prompt");
      }
      return data;
    },

    async inbox(sessionID: string, signal?: AbortSignal): Promise<V2InboxItem[]> {
      const data = record(await send("read inbox", `${sessionPath(sessionID)}/inbox`, "GET", 200, undefined, signal))?.data;
      if (!Array.isArray(data) || !data.every((item) => isInboxItem(item, sessionID))) {
        throw new V2SessionProtocolError("read inbox");
      }
      return data;
    },

    async cancelPending(sessionID: string, id: string, signal?: AbortSignal): Promise<void> {
      await send("cancel inbox item", `${sessionPath(sessionID)}/inbox/${encodeURIComponent(id)}`, "DELETE", 204, undefined, signal);
    },

    async interrupt(sessionID: string, signal?: AbortSignal): Promise<boolean> {
      const result = record(await send("interrupt execution", `${sessionPath(sessionID)}/interrupt`, "POST", 200, undefined, signal));
      if (typeof result?.interrupted !== "boolean") throw new V2SessionProtocolError("interrupt execution");
      return result.interrupted;
    },
  };
}
