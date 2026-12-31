import {
  assertSessionMessagePage, assertSessionMessagesScope, type JuggleWorkSessionMessagesResponse,
  isVerifiedSessionRunId,
  JuggleWorkServerError,
  validateSessionSnapshot,
  validateVerifiedSessionRun,
} from "@/app/lib/jugglework-server";
import { validateProductStartReceipt, type ProductDraftSubmission } from "./product-draft-submission";
import type { ProductSessionSyncBinding } from "./session-sync";

export const MAIN_WINDOW_SESSION_WORKSPACE_ID = "v2-main-window";
// Only satisfies the poller's loopback-origin assertion. This is never a request URL.
const unusedPollerOrigin = "http://127.0.0.1:1";

type ProductSessionIpcArgs = {
  listSessions: [];
  createSession: [title: string];
  getSessionReadCapabilities: [];
  getSessionSnapshot: [sessionId: string];
  getSessionMessages: [sessionId: string, limit: number, before: string];
  cloudAction: [sessionId: string, operation: string, payload: string];
  stopSessionRun: [sessionId: string, runId: string];
  getSessionRun: [sessionId: string, runId: string];
  startSessionRun: [sessionId: string, requestId: string, text: string];
};

export type ProductSessionListItem = { id: string; title: string; time?: { created: number; updated: number } };

export function isProductSessionId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.length <= 256 && !/[^A-Za-z0-9_-]/.test(id);
}

function readSessionListItem(value: unknown): ProductSessionListItem {
  const item = value as Partial<ProductSessionListItem> | null;
  if (!isProductSessionId(item?.id) || typeof item.title !== "string") throw new Error("Invalid product session metadata");
  const { time } = item;
  if (time && Number.isFinite(time.created) && Number.isFinite(time.updated)) {
    return { id: item.id, title: item.title, time: { created: time.created, updated: time.updated } };
  }
  return { id: item.id, title: item.title };
}

export type ProductSessionIpcInvoke = <Operation extends keyof ProductSessionIpcArgs>(
  operation: Operation, args: ProductSessionIpcArgs[Operation],
) => Promise<{ status: number; body: unknown }>;

/** Create once per trusted host binding and pass its workspaceId with productSync.
 * The host owns authorization and RPC deadlines; revoke via hostSignal before replacing it. */
export function bindProductSessionIpc({ invoke, hostSignal }: { invoke: ProductSessionIpcInvoke; hostSignal: AbortSignal }) {
  const workspaceId = MAIN_WINDOW_SESSION_WORKSPACE_ID;
  function assertWorkspace(id: string) {
    if (id !== workspaceId) throw new Error("Product session IPC workspace mismatch");
  }

  async function call<Operation extends keyof ProductSessionIpcArgs, Result>(
    operation: Operation, args: ProductSessionIpcArgs[Operation], requestSignal: AbortSignal | undefined,
    validate: (body: unknown) => Result,
  ): Promise<Result> {
    const signal = requestSignal && requestSignal !== hostSignal ? AbortSignal.any([hostSignal, requestSignal]) : hostSignal;
    signal.throwIfAborted();
    // IPC takes no signal. Let it settle to preserve the poller's single flight,
    // but discard either kind of late result after the caller or host invalidates it.
    let result;
    try {
      result = await invoke(operation, args);
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    }
    signal.throwIfAborted();
    const { status, body } = result ?? {};
    if (typeof status !== "number" || !Number.isInteger(status) || status < 200 || status > 599) {
      throw new Error("Invalid product session IPC response");
    }
    if (status >= 300) {
      const error = body && typeof body === "object" ? body as Record<string, unknown> : undefined;
      throw new JuggleWorkServerError(status,
        typeof error?.code === "string" ? error.code : "request_failed",
        typeof error?.message === "string" ? error.message : "Product session IPC request failed",
        error?.details);
    }
    return validate(body);
  }

  const binding = {
    workspaceId,
    transport: "product-snapshot",
    snapshotPolling: { activeMs: 500, idleMs: 3000, retryMs: 1000 },
    hostSignal,
    productClient: {
      baseUrl: unusedPollerOrigin,
      async getSessionReadCapabilities(id, signal) {
        assertWorkspace(id);
        return call("getSessionReadCapabilities", [], signal, (body) => {
          if ((body as { mode?: unknown } | null)?.mode !== "product-snapshot") throw new Error("Invalid session read capabilities");
          return { mode: "product-snapshot" } as const;
        });
      },
      async getSessionSnapshot(id, sessionId, options) {
        assertWorkspace(id);
        return call("getSessionSnapshot", [sessionId], options?.signal, (body) => validateSessionSnapshot(body, sessionId));
      },
      async getVerifiedSessionRun(expected, signal) {
        assertWorkspace(expected.workspaceId);
        const { sessionId, runId } = expected;
        if (!isVerifiedSessionRunId(runId)) throw new Error("Invalid verified run read target");
        return call("getSessionRun", [sessionId, runId], signal, (body) => validateVerifiedSessionRun(body, expected));
      },
    },
  } satisfies ProductSessionSyncBinding;
  const productSubmission: ProductDraftSubmission = {
    binding,
    async startRun(sessionId, body, signal) {
      const requestId = body.startCommandCorrelationId;
      return call("startSessionRun", [sessionId, requestId, body.prompt.parts[0].text], signal,
        (response) => validateProductStartReceipt(response, workspaceId, sessionId, requestId));
    },
  };
  return {
    binding, productSubmission,
    cloudAction(sessionId: string, operation: string, payload: object) {
      return call("cloudAction", [sessionId, operation, JSON.stringify(payload)], undefined, body => body);
    },
    olderMessages(sessionId: string, before: string) {
      if (!isProductSessionId(sessionId) || !before || before.length > 4096) throw new Error("Invalid history target");
      return call("getSessionMessages", [sessionId, 100, before], undefined, body => {
        const response = body as JuggleWorkSessionMessagesResponse;
        assertSessionMessagesScope(response?.items, sessionId);
        assertSessionMessagePage(response.page);
        if (response.items.length > 100 || response.page.olderCursor === before) throw new Error("Invalid history page");
        return response;
      });
    },
    stopSessionRun(sessionId: string, runId: string) {
      if (!isProductSessionId(sessionId) || !isVerifiedSessionRunId(runId)) throw new Error("Invalid stop target");
      return call("stopSessionRun", [sessionId, runId], undefined, body => {
        const result = body as {requested?: unknown; runId?: unknown} | null;
        if (result?.requested !== true || result.runId !== runId) throw new Error("Invalid stop receipt");
      });
    },
    listSessions(signal?: AbortSignal) {
      return call("listSessions", [], signal, (body) => {
        const items = (body as { items?: unknown } | null)?.items;
        if (!Array.isArray(items)) throw new Error("Invalid product session list");
        const sessions = items.map(readSessionListItem);
        if (new Set(sessions.map(({ id }) => id)).size !== sessions.length) throw new Error("Duplicate product session ID");
        return sessions;
      });
    },
    createSession(title: string) {
      return call("createSession", [title], undefined, (body) => readSessionListItem((body as { item?: unknown } | null)?.item));
    },
  };
}
