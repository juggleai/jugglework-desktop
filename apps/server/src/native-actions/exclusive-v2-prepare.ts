import { randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { ApiError } from "../errors.js";
import { OPENCODE_V2_CANDIDATE_VERSION, type ManagedOpencodeServer } from "../managed-opencode.js";
import { createOpencodeV2HistoryTransport } from "../opencode-v2-history.js";
import { createOpencodeV2SessionTransport } from "../opencode-v2-session.js";
import type { NativeActionRequester } from "./bridge.js";
import { createExclusiveV2PluginReadiness, pluginNotReady, type ExclusiveV2PreparePlugin } from "./exclusive-v2-plugin-readiness.js";
import { createOpencodeV2ProposalTools } from "./opencode-v2-proposals.js";
import { createExclusiveV2ProposalTurn } from "./opencode-v2-turn.js";
import type { NativeActionProposals } from "./proposals.js";
import { nativeActionScopeSchema, type NativeActionScope } from "./schema.js";
import { NativeActionsService } from "./service.js";
import { NativeActionTurns } from "./turns.js";

export interface ExclusiveV2PrepareOptions {
  workspaceId: string;
  /** Pinned by the private launcher, never selected from workspace config. */
  requiredPlugin: ExclusiveV2PreparePlugin;
  /** Explicit prepare sink. Qualification must never discover a desktop bridge. */
  requestPrepare: NativeActionRequester;
}

type Engine = Pick<ManagedOpencodeServer, "url" | "username" | "password" | "pid" | "isAlive">;
const id = z.string().min(1).max(256);
const envelope = z.object({
  context: z.object({ sessionID: id.startsWith("ses_"), messageID: id.startsWith("msg_"), id }).strict(),
  input: z.unknown(), // preserve the raw JSON value for the engine-side equality check
}).strict();
const unavailable = () => new ApiError(409, "native_action_turn_unavailable", "Exclusive proposal turn is unavailable");

/** One reservation per opted-in server lifetime. Expose only `host` to its
 * owner; never publish the engine in the workspace/proxy configuration. */
export function createExclusiveV2Prepare({ workspaceId, requestPrepare, requiredPlugin }: ExclusiveV2PrepareOptions,
  proposals: NativeActionProposals, directory: string) {
  const readiness = createExclusiveV2PluginReadiness(directory, requiredPlugin);
  const secret = randomBytes(32).toString("hex");
  let used = false, closed = false, bound = false, submitted = false;
  let turn: Awaited<ReturnType<typeof createExclusiveV2ProposalTurn>> | undefined;
  let alive: (() => boolean) | undefined;
  const live = () => !closed && bound && alive?.() && (submitted || readiness.isFresh());
  const close = () => { closed = true; readiness.close(); turn?.close(); };
  // Only share the proposal ledger with legacy routes; never expose this
  // turn's identity to legacy message resolution or allow prompt re-registration.
  const turns = new NativeActionTurns(1);
  const service = new NativeActionsService(turns, async (request) => {
    if (!live()) throw unavailable();
    const result = await requestPrepare(request);
    if (!live()) throw unavailable();
    return result;
  }, proposals);
  const tools = createOpencodeV2ProposalTools({ workspaceId, service, async resolveOwner(call) {
    if (!live()) return null;
    const owner = await turn!.resolveOwner(call);
    return live() ? owner : null;
  } });

  return {
    host: {
      capability: secret,
      registration: readiness.registration,
      /** Supply the host-verified private candidate, before admitting input. */
      async bind(engine: Engine, scope: NativeActionScope) {
        if (used || closed) throw pluginNotReady();
        used = true;
        try {
          const { pid, url, username, password } = engine;
          readiness.consume(pid);
          const frozen = nativeActionScopeSchema.parse(scope);
          alive = engine.isAlive.bind(engine);
          if (!/^http:\/\/127\.0\.0\.1:[1-9]\d*$/.test(url) || !username || !password || !alive()) throw unavailable();
          const credentials = { url, username, password };
          const info = await fetch(`${url}/api/info`, { redirect: "error", signal: AbortSignal.timeout(5000),
            headers: { authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}` } });
          if (info.status !== 200) {
            await info.body?.cancel().catch(() => undefined);
            throw unavailable();
          }
          const identity = await info.json();
          if (!readiness.isFresh()) throw pluginNotReady();
          if (!alive() || identity?.pid !== pid || identity?.version !== OPENCODE_V2_CANDIDATE_VERSION) throw unavailable();
          const sessions = createOpencodeV2SessionTransport(credentials);
          turn = await createExclusiveV2ProposalTurn({ workspaceId, sessions,
            lookupMessage: createOpencodeV2HistoryTransport(credentials).lookupMessage });
          if (!readiness.isFresh() || !alive()) throw pluginNotReady();
          const { sessionId, userMessageId, submit } = turn;
          // Authenticate the exact newly created root session; never adopt an ID
          // from the client or use a different working directory for input.
          const detail = await sessions.detail(sessionId, directory);
          if ((detail.time.archived ?? 0) > 0) throw unavailable();
          if (!readiness.isFresh() || !alive()) throw pluginNotReady();
          turns.register(workspaceId, sessionId, userMessageId, frozen);
          bound = true;
          return { sessionId, userMessageId, close, async submit(text: string) {
            if (!live()) { close(); throw pluginNotReady(); }
            if (submitted) throw unavailable();
            submitted = true;
            try { return await submit(text); } catch (error) { close(); throw error; }
          } };
        } catch (error) {
          close();
          throw error;
        }
      },
      close,
    },
    authorize(id: string, capability: string | null) {
      if (workspaceId !== id || !capability || !/^[a-f0-9]{64}$/.test(capability) ||
          !timingSafeEqual(Buffer.from(secret), Buffer.from(capability)))
        throw new ApiError(403, "native_action_binding_required", "Invalid prepare capability");
      if (!live()) throw pluginNotReady();
    },
    async prepare(kind: "im" | "meeting" | "calendar", body: unknown) {
      if (!live() || !readiness.allowsTool(`jugglework_prepare_${kind}`)) throw pluginNotReady();
      const parsed = envelope.safeParse(body);
      if (!parsed.success) throw new ApiError(400, "invalid_payload", "Expected tool context and input");
      const tool = tools.find((entry) => entry.name === `jugglework_prepare_${kind}`)!;
      try {
        return await tool.execute(parsed.data.input, parsed.data.context);
      } catch (error) {
        if (error instanceof z.ZodError) throw new ApiError(400, "invalid_payload", "Invalid prepare payload");
        throw error;
      }
    },
  };
}

export type ExclusiveV2Prepare = ReturnType<typeof createExclusiveV2Prepare>;
