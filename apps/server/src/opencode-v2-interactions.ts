import { z } from "zod";
import { isAbsolute } from "node:path";
import { buildSessionAncestry, type SessionAncestryRecord } from "./session-ancestry.js";
import { loopbackFetch } from "./server-fetch.js";

// Wire contract: anomalyco/opencode v2.5.0 (e6b216fd824d02493c7696e0dd012ddead3e6135).
const sessionId = z.string().startsWith("ses");
const permissionId = z.string().startsWith("per");
const formId = z.string().startsWith("frm_");
const decisionSchema = z.enum(["once", "reject"]);
const answerSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]));
const permissionSchema = z.looseObject({
  id: permissionId,
  sessionID: sessionId,
  action: z.string().min(1).refine(value => value === value.trim()),
  resources: z.array(z.string()),
});
const formSchema = z.looseObject({
  id: formId,
  sessionID: sessionId,
  title: z.string(),
  fields: z.array(z.looseObject({
    key: z.string(),
    type: z.enum(["string", "number", "integer", "boolean", "multiselect", "external"]),
  })).min(1),
});
const formDetailSchema = formSchema.extend({
  state: z.discriminatedUnion("status", [
    z.object({ status: z.literal("pending") }),
    z.object({ status: z.literal("answered"), answer: answerSchema }),
    z.object({ status: z.literal("cancelled"), message: z.string().optional() }),
  ]),
});
const sessionPage = z.object({
  data: z.array(z.object({ id: sessionId, parentID: sessionId.nullish(), location: z.object({ directory: z.string() }) })),
  cursor: z.object({ next: z.string().min(1).nullish() }),
  error: z.never().optional(),
});

export type V2InteractionScope = Readonly<{ sessionID: string; id: string }>;
export type V2PermissionDecision = z.infer<typeof decisionSchema>;
export type V2FormAnswer = z.infer<typeof answerSchema>;

type ErrorCode = "invalid_scope" | "invalid_input" | "already_attempted" | "invalid_response" | "http_error" | "unconfirmed";
export class V2InteractionProtocolError extends Error {
  constructor(readonly operation: string, readonly code: ErrorCode, readonly status?: number) {
    super(`OpenCode v2 ${operation}: ${status === undefined ? code : `HTTP ${status}`}`);
    this.name = "V2InteractionProtocolError";
  }
}

type Kind = "permission" | "form";

function sessionPath(operation: string, sessionID: string, kind: Kind): string {
  if (!sessionId.safeParse(sessionID).success) throw new V2InteractionProtocolError(operation, "invalid_scope");
  return `/api/session/${encodeURIComponent(sessionID)}/${kind}`;
}

function scopedPath(operation: string, scope: V2InteractionScope, kind: Kind): string {
  const idSchema = kind === "permission" ? permissionId : formId;
  if (!idSchema.safeParse(scope?.id).success) throw new V2InteractionProtocolError(operation, "invalid_scope");
  return `${sessionPath(operation, scope.sessionID, kind)}/${encodeURIComponent(scope.id)}`;
}

/** One qualification transport per authenticated engine lifetime. Callers must
 * authorize the workspace and actual owner session before calling. The local
 * write guard is instance-local, including for unconfirmed outcomes. */
export function createOpencodeV2InteractionTransport(options: {
  url: string;
  username: string;
  password: string;
  fetch?: typeof loopbackFetch;
}) {
  const root = options.url.replace(/\/+$/, "");
  const request = options.fetch ?? loopbackFetch;
  const authorization = `Basic ${Buffer.from(`${options.username}:${options.password}`).toString("base64")}`;
  const attempted = new Set<string>();

  async function send(operation: string, path: string, method: string, expected: number, signal?: AbortSignal, body?: string) {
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
        body,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
      });
    } catch {
      throw new V2InteractionProtocolError(operation, "unconfirmed");
    }
    if (response.status !== expected) {
      await response.body?.cancel().catch(() => undefined);
      throw new V2InteractionProtocolError(operation, "http_error", response.status);
    }
    return response;
  }

  async function read<T>(operation: string, path: string, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
    const response = await send(operation, path, "GET", 200, signal);
    const parsed = z.object({ data: schema, error: z.never().optional() }).safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw new V2InteractionProtocolError(operation, "invalid_response");
    return parsed.data.data;
  }

  function requireOwner(operation: string, item: V2InteractionScope, sessionID: string, id?: string) {
    if (item.sessionID !== sessionID || (id !== undefined && item.id !== id)) {
      throw new V2InteractionProtocolError(operation, "invalid_response");
    }
  }

  function requireOwnedList(operation: string, items: V2InteractionScope[], sessionID: string) {
    const ids = new Set<string>();
    for (const item of items) {
      requireOwner(operation, item, sessionID);
      if (ids.has(item.id)) throw new V2InteractionProtocolError(operation, "invalid_response");
      ids.add(item.id);
    }
  }

  async function settle(operation: string, key: string, suffix: string, method: "POST" | "DELETE", signal?: AbortSignal, body?: string) {
    if (attempted.has(key)) throw new V2InteractionProtocolError(operation, "already_attempted");
    // Reserve before I/O. Both form actions share the key, and no response or
    // readback clears it: a timed-out write may already have settled upstream.
    attempted.add(key);
    await send(operation, `${key}${suffix}`, method, 204, signal, body);
  }

  return {
    async readWorkspaceAncestry(directory: string, signal?: AbortSignal) {
      const op = "read workspace sessions";
      if (!isAbsolute(directory)) throw new V2InteractionProtocolError(op, "invalid_scope");
      const records: SessionAncestryRecord[] = [];
      const ids = new Set<string>(), cursors = new Set<string>();
      let query = new URLSearchParams({ directory, order: "asc" });
      for (;;) {
        const response = await send(op, `/api/session?${query}`, "GET", 200, signal);
        const page = sessionPage.safeParse(await response.json().catch(() => undefined));
        if (!page.success) throw new V2InteractionProtocolError(op, "invalid_response");
        for (const item of page.data.data) {
          if (ids.has(item.id) || item.location.directory !== directory) throw new V2InteractionProtocolError(op, "invalid_response");
          ids.add(item.id);
          records.push({ id: item.id, parentId: item.parentID ?? null, valid: true });
        }
        const cursor = page.data.cursor.next;
        if (!cursor) return buildSessionAncestry(records);
        if (!page.data.data.length || cursors.has(cursor)) throw new V2InteractionProtocolError(op, "invalid_response");
        cursors.add(cursor);
        query = new URLSearchParams({ cursor });
      }
    },
    async listPermissions(sessionID: string, signal?: AbortSignal) {
      const op = "list permissions";
      const data = await read(op, sessionPath(op, sessionID, "permission"), z.array(permissionSchema), signal);
      requireOwnedList(op, data, sessionID);
      return data;
    },

    async getPermission(scope: V2InteractionScope, signal?: AbortSignal) {
      const op = "get permission";
      const { sessionID, id } = scope;
      const data = await read(op, scopedPath(op, scope, "permission"), permissionSchema, signal);
      requireOwner(op, data, sessionID, id);
      return data;
    },

    async replyPermission(scope: V2InteractionScope, decision: V2PermissionDecision, message?: string, signal?: AbortSignal) {
      const op = "reply to permission";
      const path = scopedPath(op, scope, "permission");
      if (!decisionSchema.safeParse(decision).success || (message !== undefined && typeof message !== "string")) {
        throw new V2InteractionProtocolError(op, "invalid_input");
      }
      await settle(op, path, "/reply", "POST", signal, JSON.stringify({ decision, message }));
    },

    async listForms(sessionID: string, signal?: AbortSignal) {
      const op = "list forms";
      const data = await read(op, sessionPath(op, sessionID, "form"), z.array(formSchema), signal);
      requireOwnedList(op, data, sessionID);
      return data;
    },

    async getForm(scope: V2InteractionScope, signal?: AbortSignal) {
      const op = "get form";
      const { sessionID, id } = scope;
      const data = await read(op, scopedPath(op, scope, "form"), formDetailSchema, signal);
      requireOwner(op, data, sessionID, id);
      return data;
    },

    async replyForm(scope: V2InteractionScope, answer: V2FormAnswer, signal?: AbortSignal) {
      const op = "reply to form";
      const path = scopedPath(op, scope, "form");
      const parsed = answerSchema.safeParse(answer);
      if (!parsed.success) throw new V2InteractionProtocolError(op, "invalid_input");
      await settle(op, path, "/reply", "POST", signal, JSON.stringify({ answer: parsed.data }));
    },

    async cancelForm(scope: V2InteractionScope, message?: string, signal?: AbortSignal) {
      const op = "cancel form";
      const path = scopedPath(op, scope, "form");
      if (message !== undefined && typeof message !== "string") throw new V2InteractionProtocolError(op, "invalid_input");
      const query = message === undefined ? "" : `?${new URLSearchParams({ message })}`;
      await settle(op, path, query, "DELETE", signal);
    },
  };
}
