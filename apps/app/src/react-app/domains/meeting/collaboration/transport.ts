// HTTP transport for one participant session's annotation traffic.
// Every request carries the participant sessionId; every response is validated
// against the shared contract and must belong to the requested source.
import {
  MEETING_ANNOTATION_SCHEMA_VERSION,
  parseAnnotationControlRequest, parseAnnotationCreateSourceRequest, parseAnnotationEvent, parseAnnotationEventsPage,
  parseAnnotationSnapshot, parseAnnotationSourceSummary, parseAnnotationSubmitRequest,
  type AnnotationControlRequest, type AnnotationCreateSourceRequest, type AnnotationEvent, type AnnotationEventsPage,
  type AnnotationSnapshot, type AnnotationSourceKey, type AnnotationSourceSummary, type AnnotationSubmitRequest,
} from "@jugglework/types/meeting-annotation";
import { readDenSettings, resolveDenBaseUrls } from "@/app/lib/den";
import { meetingApiUrl } from "../api-url";
import { meetingScope } from "../api";

export type AnnotationHttpResponse = { status: number; body: unknown; retryAfterMs?: number };
export type AnnotationHttp = (
  path: string,
  init: { method: "GET" | "POST"; body?: string; signal: AbortSignal },
) => Promise<AnnotationHttpResponse>;

/**
 * - status 0 with `unknown_outcome`: the request may or may not have been applied.
 * - status 0 with `invalid_request` / `invalid_response` / `disposed`: local failures.
 * - otherwise: the server's HTTP status and error code.
 */
export class AnnotationTransportError extends Error {
  constructor(readonly status: number, readonly code: string, readonly retryAfterMs?: number) {
    super(`annotation request failed: ${status} ${code}`);
    this.name = "AnnotationTransportError";
  }
}

type WithoutSession<T> = T extends unknown ? Omit<T, "sessionId"> : never;
export type AnnotationSubmitInput = Omit<AnnotationSubmitRequest, "sessionId">;
export type AnnotationControlInput = WithoutSession<AnnotationControlRequest>;

export type AnnotationCreateSourceInput = Omit<AnnotationCreateSourceRequest, "sessionId">;
/** `enabled` is true only when the server explicitly opts in for schema version 1. */
export type AnnotationCapabilities = { enabled: boolean; leaseTtlMs: number };
const DISABLED: AnnotationCapabilities = { enabled: false, leaseTtlMs: 0 };

function readCapabilities(body: unknown): AnnotationCapabilities {
  if (!body || typeof body !== "object") return DISABLED;
  const { enabled, schemaVersions, leaseTtlMs } = body as Record<string, unknown>;
  if (enabled !== true || !Array.isArray(schemaVersions) || !schemaVersions.includes(MEETING_ANNOTATION_SCHEMA_VERSION)) return DISABLED;
  if (typeof leaseTtlMs !== "number" || !Number.isSafeInteger(leaseTtlMs) || leaseTtlMs <= 0) return DISABLED;
  return { enabled: true, leaseTtlMs };
}

export type AnnotationTransport = {
  /** Never throws for a disabled feature: 503 meeting_collab_disabled reports enabled:false. */
  capabilities(meetingId: string): Promise<AnnotationCapabilities>;
  /** Creates (or idempotently returns, for the same requestId) a source owned by this session. */
  createSource(meetingId: string, input: AnnotationCreateSourceInput): Promise<AnnotationSnapshot>;
  /** Open (active or paused) sources of the meeting; malformed or foreign entries are dropped. */
  listSources(meetingId: string): Promise<AnnotationSourceSummary[]>;
  snapshot(key: AnnotationSourceKey): Promise<AnnotationSnapshot>;
  events(key: AnnotationSourceKey, after: number): Promise<AnnotationEventsPage>;
  submit(key: AnnotationSourceKey, input: AnnotationSubmitInput): Promise<AnnotationEvent>;
  control(key: AnnotationSourceKey, input: AnnotationControlInput): Promise<AnnotationSnapshot>;
  renewLease(key: AnnotationSourceKey): Promise<void>;
  dispose(): void;
};

const sameSource = (key: AnnotationSourceKey, value: AnnotationSourceKey) =>
  key.schemaVersion === value.schemaVersion && key.meetingId === value.meetingId &&
  key.sourceId === value.sourceId && key.sourceEpoch === value.sourceEpoch;

function errorCode(body: unknown) {
  if (!body || typeof body !== "object") return "unclassified";
  const error = (body as { error?: unknown }).error;
  if (typeof error === "string") return error;
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : (body as { code?: unknown }).code;
  return typeof code === "string" ? code : "unclassified";
}

export function createAnnotationTransport(options: { http: AnnotationHttp; sessionId: string }): AnnotationTransport {
  const { http, sessionId } = options;
  const controller = new AbortController();
  const base = (key: AnnotationSourceKey) =>
    `/${encodeURIComponent(key.meetingId)}/annotation-sources/${encodeURIComponent(key.sourceId)}/${encodeURIComponent(key.sourceEpoch)}`;
  const query = (params: Record<string, string>) => new URLSearchParams({ ...params, sessionId }).toString();

  async function request(path: string, method: "GET" | "POST", body?: unknown): Promise<unknown> {
    if (controller.signal.aborted) throw new AnnotationTransportError(0, "disposed");
    let response: AnnotationHttpResponse;
    try {
      response = await http(path, { method, body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal });
    } catch {
      if (controller.signal.aborted) throw new AnnotationTransportError(0, "disposed");
      throw new AnnotationTransportError(0, "unknown_outcome");
    }
    if (controller.signal.aborted) throw new AnnotationTransportError(0, "disposed");
    if (response.status >= 200 && response.status < 300) return response.body;
    throw new AnnotationTransportError(response.status, errorCode(response.body), response.retryAfterMs);
  }
  const invalidResponse = () => new AnnotationTransportError(0, "invalid_response");

  return {
    async capabilities(meetingId) {
      try {
        return readCapabilities(await request(`/${encodeURIComponent(meetingId)}/annotation-capabilities`, "GET"));
      } catch (error) {
        if (error instanceof AnnotationTransportError && error.status === 503 && error.code === "meeting_collab_disabled") return DISABLED;
        throw error;
      }
    },
    async createSource(meetingId, input) {
      const checked = parseAnnotationCreateSourceRequest({ ...input, sessionId });
      if (!checked.ok) throw new AnnotationTransportError(0, "invalid_request");
      const parsed = parseAnnotationSnapshot(await request(`/${encodeURIComponent(meetingId)}/annotation-sources`, "POST", checked.value));
      if (!parsed.ok || parsed.value.meetingId !== meetingId || parsed.value.sourceId !== input.sourceId ||
          parsed.value.ownerSessionId !== sessionId || parsed.value.kind !== input.kind) throw invalidResponse();
      return parsed.value;
    },
    async listSources(meetingId) {
      const body = await request(`/${encodeURIComponent(meetingId)}/annotation-sources?${query({})}`, "GET");
      const sources = body && typeof body === "object" ? (body as { sources?: unknown }).sources : undefined;
      if (!Array.isArray(sources)) throw invalidResponse();
      return sources.flatMap(entry => {
        const parsed = parseAnnotationSourceSummary(entry);
        return parsed.ok && parsed.value.meetingId === meetingId && parsed.value.status !== "closed" ? [parsed.value] : [];
      });
    },
    async snapshot(key) {
      const parsed = parseAnnotationSnapshot(await request(`${base(key)}/snapshot?${query({})}`, "GET"));
      if (!parsed.ok || !sameSource(key, parsed.value)) throw invalidResponse();
      return parsed.value;
    },
    async events(key, after) {
      const parsed = parseAnnotationEventsPage(await request(`${base(key)}/events?${query({ after: String(after) })}`, "GET"));
      if (!parsed.ok || !parsed.value.events.every(event => sameSource(key, event))) throw invalidResponse();
      return parsed.value;
    },
    async submit(key, input) {
      const checked = parseAnnotationSubmitRequest({ ...input, sessionId });
      if (!checked.ok) throw new AnnotationTransportError(0, "invalid_request");
      const parsed = parseAnnotationEvent(await request(`${base(key)}/operations`, "POST", checked.value));
      if (!parsed.ok || !sameSource(key, parsed.value) || parsed.value.opId !== input.opId) throw invalidResponse();
      return parsed.value;
    },
    async control(key, input) {
      const checked = parseAnnotationControlRequest({ ...input, sessionId });
      if (!checked.ok) throw new AnnotationTransportError(0, "invalid_request");
      const parsed = parseAnnotationSnapshot(await request(`${base(key)}/control`, "POST", checked.value));
      if (!parsed.ok || !sameSource(key, parsed.value)) throw invalidResponse();
      return parsed.value;
    },
    async renewLease(key) {
      await request(`${base(key)}/lease`, "POST", { sessionId });
    },
    dispose() {
      controller.abort();
    },
  };
}

// Largest legitimate response is an 8 MiB snapshot plus envelope.
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024 + 64 * 1024;
// Reported with a non-2xx status so the transport surfaces a local invalid_response.
const OVERSIZED: AnnotationHttpResponse = { status: 413, body: { error: "invalid_response" } };

/**
 * Production HTTP binding. Reuses the meeting API's auth headers and URL base.
 * Unlike meetingRequest it keeps the status and error code, enforces a response
 * size limit, and does not dispatch the global `meeting:changed` event, which
 * would make every stroke refetch the meeting list.
 */
export const meetingAnnotationHttp: AnnotationHttp = async (path, init) => {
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
