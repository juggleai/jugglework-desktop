// Wire contract: anomalyco/opencode v2.5.0 (e6b216fd824d02493c7696e0dd012ddead3e6135),
// packages/protocol/src/groups/{message,session}.ts and packages/server/src/handlers/{message,session}.ts.
const messageTypes = [
  "agent-switched", "model-switched", "location-switched", "user", "synthetic",
  "system", "skill", "shell", "assistant", "compaction", "idle",
] as const;
type MessageType = typeof messageTypes[number];
type Order = "asc" | "desc";

export type V2HistoryQuery = { limit?: number; type?: MessageType } & (
  { order?: Order; cursor?: never } | { order?: never; cursor: string }
);

/** The common wire fields. Variant payloads are kept intact for downstream projection. */
export type V2HistoryMessage = Record<string, unknown> & {
  id: string;
  time: Record<string, unknown> & { created: number };
} & ({ type: "user"; text: string } | { type: Exclude<MessageType, "user"> });

export type V2HistoryPage = {
  data: V2HistoryMessage[];
  cursor: { previous?: string; next?: string };
};

type Operation = "read history" | "look up message";

export class V2HistoryProtocolError extends Error {
  constructor(
    readonly operation: Operation,
    readonly code: "http_error" | "invalid_response" | "request_failed",
    readonly status?: number,
  ) {
    super(`OpenCode v2 ${operation}: ${code === "http_error" ? `HTTP ${status}` : code.replaceAll("_", " ")}`);
    this.name = "V2HistoryProtocolError";
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function isMessageType(value: unknown): value is MessageType {
  return messageTypes.some((type) => type === value);
}

function isMessage(value: unknown): value is V2HistoryMessage {
  const message = record(value);
  if (!message || typeof message.id !== "string" || !message.id.startsWith("msg_") || !isMessageType(message.type)) return false;
  const created = record(message.time)?.created;
  return typeof created === "number" && Number.isFinite(created) &&
    (message.type !== "user" || typeof message.text === "string");
}

function isCursor(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function historyQuery({ limit, type, order, cursor }: V2HistoryQuery): string {
  const params = new URLSearchParams();
  if (cursor !== undefined) {
    if (!isCursor(cursor) || order !== undefined) throw new TypeError("Invalid OpenCode v2 history cursor or order");
    params.set("cursor", cursor);
  } else if (order !== undefined) {
    if (order !== "asc" && order !== "desc") throw new TypeError("Invalid OpenCode v2 history order");
    params.set("order", order);
  }
  if (limit !== undefined) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new RangeError("OpenCode v2 history limit must be 1–200");
    params.set("limit", String(limit));
  }
  if (type !== undefined) {
    if (!isMessageType(type)) throw new TypeError("Invalid OpenCode v2 history message type");
    params.set("type", type);
  }
  return params.size ? `?${params}` : "";
}

const historyPath = (sessionID: string) => {
  if (!sessionID.startsWith("ses_")) throw new TypeError("Invalid OpenCode v2 session ID");
  return `/api/session/${encodeURIComponent(sessionID)}/message`;
};

/** Read-only transport for an already authorized session on the pinned engine. */
export function createOpencodeV2HistoryTransport(options: {
  url: string;
  username: string;
  password: string;
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}) {
  const root = options.url.replace(/\/+$/, "");
  const request = options.fetch ?? fetch;
  const authorization = `Basic ${Buffer.from(`${options.username}:${options.password}`).toString("base64")}`;

  async function get(operation: Operation, path: string, signal?: AbortSignal): Promise<Response> {
    try {
      const timeout = AbortSignal.timeout(15000);
      return await request(`${root}${path}`, {
        method: "GET",
        redirect: "error",
        headers: { accept: "application/json", authorization },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch {
      throw new V2HistoryProtocolError(operation, "request_failed");
    }
  }

  async function failHttp(operation: Operation, response: Response): Promise<never> {
    await response.body?.cancel().catch(() => undefined);
    throw new V2HistoryProtocolError(operation, "http_error", response.status);
  }

  async function readEnvelope(operation: Operation, response: Response) {
    if (response.status !== 200) return failHttp(operation, response);
    return record(await response.json().catch(() => undefined));
  }

  return {
    /** Pass the same type filter when following either cursor. An empty page is a valid result. */
    async list(sessionID: string, query: V2HistoryQuery = {}, signal?: AbortSignal): Promise<V2HistoryPage> {
      const operation = "read history";
      const response = await get(operation, historyPath(sessionID) + historyQuery(query), signal);
      const result = await readEnvelope(operation, response);
      const cursor = record(result?.cursor);
      const data = result?.data;
      if (!Array.isArray(data) || !data.every((value) => isMessage(value) && (query.type === undefined || value.type === query.type)) ||
          !cursor || (cursor.previous != null && !isCursor(cursor.previous)) || (cursor.next != null && !isCursor(cursor.next))) {
        throw new V2HistoryProtocolError(operation, "invalid_response", response.status);
      }
      return {
        data,
        cursor: {
          ...(isCursor(cursor.previous) ? { previous: cursor.previous } : {}),
          ...(isCursor(cursor.next) ? { next: cursor.next } : {}),
        },
      };
    },

    /** Undefined means a matching message-not-found response. Absence in the transcript
     * says nothing about the inbox or whether an uncertain admission may be replayed. */
    async lookupMessage(sessionID: string, messageID: string, signal?: AbortSignal): Promise<V2HistoryMessage | undefined> {
      const operation = "look up message";
      if (!messageID.startsWith("msg_")) throw new TypeError("Invalid OpenCode v2 message ID");
      const response = await get(operation, `${historyPath(sessionID)}/${encodeURIComponent(messageID)}`, signal);
      if (response.status === 404) {
        const error = record(await response.json().catch(() => undefined));
        if (error?._tag === "MessageNotFoundError" && error.sessionID === sessionID &&
            error.messageID === messageID && typeof error.message === "string") return undefined;
        throw new V2HistoryProtocolError(operation, "http_error", 404);
      }
      const data = (await readEnvelope(operation, response))?.data;
      if (!isMessage(data) || data.id !== messageID) {
        throw new V2HistoryProtocolError(operation, "invalid_response", response.status);
      }
      return data;
    },
  };
}
