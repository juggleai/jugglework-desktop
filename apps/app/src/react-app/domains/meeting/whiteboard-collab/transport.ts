// HTTP transport for one participant's collaborative whiteboard traffic.
// HTTP is authoritative; a notice only says "fetch now". Every response is
// validated against the shared contract and must belong to the requested board.
import {
  readWhiteboardCapabilities,
  parseWhiteboardElementsPage,
  parseWhiteboardView,
  parseWhiteboardWriteResult,
  type WhiteboardElementsPage,
  type WhiteboardView,
  type WhiteboardWriteResult,
} from "@jugglework/types/meeting-whiteboard";
import { readDenSettings, resolveDenBaseUrls } from "@/app/lib/den";
import { meetingApiUrl } from "../api-url";
import { meetingScope } from "../api";

export type WhiteboardHttpResponse = { status: number; body: unknown; retryAfterMs?: number };
export type WhiteboardHttp = (
  path: string,
  init: { method: "GET" | "POST"; body?: string; signal: AbortSignal },
) => Promise<WhiteboardHttpResponse>;

export type WhiteboardCapabilities = ReturnType<typeof readWhiteboardCapabilities>;

/**
 * - status 0 with `unknown_outcome`: the request may or may not have been applied.
 * - status 0 with `invalid_request` / `invalid_response` / `disposed`: local failures.
 * - otherwise: the server's HTTP status and error code.
 */
export class WhiteboardTransportError extends Error {
  constructor(readonly status: number, readonly code: string, readonly retryAfterMs?: number) {
    super(`whiteboard request failed: ${status} ${code}`);
    this.name = "WhiteboardTransportError";
  }
}

export type WhiteboardTransport = {
  /** Never throws for a disabled feature: 503 meeting_collab_disabled reports enabled:false. */
  capabilities(meetingId: string): Promise<WhiteboardCapabilities>;
  /** Open boards of the meeting; phase one returns at most one. */
  list(meetingId: string): Promise<WhiteboardView[]>;
  get(meetingId: string, boardId: string): Promise<WhiteboardView>;
  create(meetingId: string, input: { requestId: string }): Promise<WhiteboardView>;
  present(meetingId: string, boardId: string, action: "start" | "stop", epoch: number): Promise<WhiteboardView>;
  /** `after` is the fully-synced revision; `cursor` resumes a page inside it. */
  page(meetingId: string, boardId: string, after: number, cursor: string | null): Promise<WhiteboardElementsPage>;
  write(meetingId: string, boardId: string, input: { requestId: string; baseRevision: number; elements: unknown[] }): Promise<WhiteboardWriteResult>;
  control(meetingId: string, boardId: string, action: "lock" | "unlock" | "close"): Promise<WhiteboardView>;
  dispose(): void;
};

function errorCode(body: unknown) {
  if (!body || typeof body !== "object") return "unclassified";
  const error = (body as { error?: unknown }).error;
  if (typeof error === "string") return error;
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : (body as { code?: unknown }).code;
  return typeof code === "string" ? code : "unclassified";
}

const DISABLED: WhiteboardCapabilities = { enabled: false, files: false };

export function createWhiteboardTransport(options: { http: WhiteboardHttp; sessionId: string }): WhiteboardTransport {
  const { http, sessionId } = options;
  const controller = new AbortController();
  const boards = (meetingId: string) => `/${encodeURIComponent(meetingId)}/whiteboards`;
  const board = (meetingId: string, boardId: string) => `${boards(meetingId)}/${encodeURIComponent(boardId)}`;
  const query = (params: Record<string, string>) => new URLSearchParams({ ...params, sessionId }).toString();

  async function request(path: string, method: "GET" | "POST", body?: unknown): Promise<unknown> {
    if (controller.signal.aborted) throw new WhiteboardTransportError(0, "disposed");
    let response: WhiteboardHttpResponse;
    try {
      response = await http(path, { method, body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal });
    } catch {
      if (controller.signal.aborted) throw new WhiteboardTransportError(0, "disposed");
      throw new WhiteboardTransportError(0, "unknown_outcome");
    }
    if (controller.signal.aborted) throw new WhiteboardTransportError(0, "disposed");
    if (response.status >= 200 && response.status < 300) return response.body;
    throw new WhiteboardTransportError(response.status, errorCode(response.body), response.retryAfterMs);
  }

  const invalidResponse = () => new WhiteboardTransportError(0, "invalid_response");

  return {
    async capabilities(meetingId) {
      try {
        return readWhiteboardCapabilities(await request(`/${encodeURIComponent(meetingId)}/whiteboard-capabilities`, "GET"));
      } catch (error) {
        if (error instanceof WhiteboardTransportError && error.status === 503 && error.code === "meeting_collab_disabled") return DISABLED;
        throw error;
      }
    },
    async list(meetingId) {
      const body = await request(`${boards(meetingId)}?${query({})}`, "GET");
      const rows = body && typeof body === "object" ? (body as { whiteboards?: unknown }).whiteboards : undefined;
      if (!Array.isArray(rows)) throw invalidResponse();
      return rows.flatMap(entry => {
        const parsed = parseWhiteboardView(entry);
        return parsed.ok && parsed.value.meetingId === meetingId && parsed.value.status !== "closed" ? [parsed.value] : [];
      });
    },
    async get(meetingId, boardId) {
      const parsed = parseWhiteboardView(await request(`${board(meetingId, boardId)}?${query({})}`, "GET"));
      if (!parsed.ok || parsed.value.meetingId !== meetingId || parsed.value.id !== boardId) throw invalidResponse();
      return parsed.value;
    },
    async create(meetingId, input) {
      const parsed = parseWhiteboardView(await request(boards(meetingId), "POST", { sessionId, requestId: input.requestId }));
      if (!parsed.ok || parsed.value.meetingId !== meetingId) throw invalidResponse();
      return parsed.value;
    },
    async present(meetingId, boardId, action, epoch) {
      const parsed = parseWhiteboardView(await request(`${board(meetingId, boardId)}/presentation`, "POST", { sessionId, action, epoch }));
      if (!parsed.ok || parsed.value.meetingId !== meetingId || parsed.value.id !== boardId || !parsed.value.presentation) throw invalidResponse();
      return parsed.value;
    },
    async page(meetingId, boardId, after, cursor) {
      const params: Record<string, string> = { after: String(after) };
      // The cursor is opaque: forward it verbatim and never synthesize one.
      if (cursor !== null) params.cursor = cursor;
      const parsed = parseWhiteboardElementsPage(await request(`${board(meetingId, boardId)}/elements?${query(params)}`, "GET"));
      if (!parsed.ok) throw invalidResponse();
      return parsed.value;
    },
    async write(meetingId, boardId, input) {
      const parsed = parseWhiteboardWriteResult(await request(`${board(meetingId, boardId)}/elements`, "POST", {
        sessionId, requestId: input.requestId, baseRevision: input.baseRevision, elements: input.elements,
      }));
      if (!parsed.ok) throw invalidResponse();
      return parsed.value;
    },
    async control(meetingId, boardId, action) {
      const parsed = parseWhiteboardView(await request(`${board(meetingId, boardId)}/control`, "POST", { sessionId, action }));
      if (!parsed.ok || parsed.value.id !== boardId) throw invalidResponse();
      return parsed.value;
    },
    dispose() {
      controller.abort();
    },
  };
}

// Largest legitimate response is one 2 MiB element page plus envelope.
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024 + 64 * 1024;
// Reported with a non-2xx status so the transport surfaces a local invalid_response.
const OVERSIZED: WhiteboardHttpResponse = { status: 413, body: { error: "invalid_response" } };

/**
 * Production HTTP binding. Same auth, URL base and scope guard as the annotation
 * transport; it must not dispatch `meeting:changed`, or every remote stroke would
 * refetch the meeting list.
 */
export const meetingWhiteboardHttp: WhiteboardHttp = async (path, init) => {
  const config = readDenSettings();
  if (!config.authToken || !config.activeOrgId) return { status: 401, body: { error: "unauthorized" } };
  const scope = meetingScope();
  const headers = new Headers({ Authorization: `Bearer ${config.authToken}`, "x-jugglework-legacy-org-id": config.activeOrgId });
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  const timeout = AbortSignal.timeout(12_000);
  const response = await fetch(meetingApiUrl(resolveDenBaseUrls(config).apiBaseUrl, path), {
    method: init.method, body: init.body, headers, signal: AbortSignal.any([init.signal, timeout]),
  });
  // A response for a different account or organization must not reach this session.
  if (scope !== meetingScope()) return { status: 401, body: { error: "scope_changed" } };
  const declared = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) return OVERSIZED;
  const text = response.status === 204 ? "" : await response.text();
  if (text.length > MAX_RESPONSE_BYTES) return OVERSIZED;
  let body: unknown;
  try { body = text ? JSON.parse(text) : undefined; } catch { body = undefined; }
  const retryAfter = Number(response.headers.get("Retry-After"));
  return { status: response.status, body, retryAfterMs: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined };
};
