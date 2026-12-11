import { z } from "zod";
import { ApiError } from "./errors.js";
import { InteractionResolutionError, type InteractionResolutionCoordinator, type InteractionScope } from "./interaction-resolution-coordinator.js";
import { V2InteractionProtocolError, type createOpencodeV2InteractionTransport } from "./opencode-v2-interactions.js";
import type { PendingPermission, PendingQuestion, parsePermissionBody, parseQuestionBody } from "./routes/interactions.js";

type Transport = ReturnType<typeof createOpencodeV2InteractionTransport>;
type Form = Awaited<ReturnType<Transport["getForm"]>>;
type PermissionBody = ReturnType<typeof parsePermissionBody>;
type QuestionBody = ReturnType<typeof parseQuestionBody>;

// The pinned engine's question tool emits string/multiselect fields, with
// question text in description, heading in title and stable ids in key.
// Never present a hidden, conditional, constrained or external field as text.
const text = (max: number) => z.string().max(max).refine(value => !!value.trim());
const field = z.strictObject({
  key: text(256).refine(key => key === key.trim() && !/[\x00-\x1f\x7f]/.test(key) && key !== "__proto__"),
  type: z.enum(["string", "multiselect"]), title: text(5000).optional(), description: text(5000).optional(),
  required: z.boolean().optional(), hidden: z.literal(false).optional(), custom: z.boolean().optional(),
  options: z.array(z.object({ label: text(1000), value: z.string(), description: z.string().optional() })).max(100).optional(),
});

function unsupported(): never {
  throw new ApiError(502, "opencode_snapshot_incomplete", "OpenCode form cannot be represented as product questions");
}

function question(form: Pick<Form, "id" | "sessionID" | "fields">): PendingQuestion {
  const fields = z.array(field).min(1).max(100).safeParse(form.fields);
  if (!fields.success || new Set(fields.data.map(f => f.key)).size !== fields.data.length) return unsupported();
  return { id: form.id, sessionID: form.sessionID, protocol: "v2", questions: fields.data.map(f => {
    const options = f.options ?? [];
    // Product replies identify an option by its label, including custom answers.
    if (options.some(o => o.value !== o.label) || new Set(options.map(o => o.label)).size !== options.length ||
      (f.type === "multiselect" && !f.options)) return unsupported();
    return { id: f.key, question: f.description ?? f.title ?? f.key, header: f.title ?? f.key,
      options: options.map(o => ({ label: o.label, description: o.description ?? "" })),
      multiple: f.type === "multiselect", custom: !f.options || f.custom === true };
  }) };
}

function formAnswer(pending: PendingQuestion, answers: QuestionBody["answers"]) {
  const invalid = () => new ApiError(400, "invalid_question_answers", "Answers do not match the pending form");
  const byId = new Map(answers.map(a => [a.questionId, a.values]));
  if (byId.size !== answers.length || answers.length !== pending.questions.length) throw invalid();
  return Object.fromEntries(pending.questions.map(q => {
    const values = byId.get(q.id!);
    if (!values?.length || values.length > 100 || (!q.multiple && values.length !== 1) ||
        new Set(values).size !== values.length || values.some(v => !v.trim() || v.length > 10000 ||
          (!q.custom && !q.options.some(o => o.label === v)))) throw invalid();
    return [q.id!, q.multiple ? values : values[0]!];
  }));
}

function notFound(): never { throw new ApiError(404, "interaction_not_found", "The interaction was not found"); }

/** One verified candidate/authorized workspace binding. The route supplies parsed
 * product bodies after its normal collaborator/writable checks. The directory
 * comes from the server's workspace binding, never the interaction payload.
 * Share transport and coordinator for the engine lifetime, including between windows. */
export function createOpencodeV2InteractionAdapter(options: {
  workspaceId: string; transport: Transport; resolutions: InteractionResolutionCoordinator;
  directory: string;
  ownsRoot: (sessionId: string) => boolean;
  evaluatePermissionCeiling: (workspaceId: string, pending: PendingPermission) => Promise<{ allowed: boolean }>;
}) {
  const { transport, resolutions, workspaceId } = options;
  async function ownedTree(sessionId: string, onMissing: () => never) {
    const ancestry = await transport.readWorkspaceAncestry(options.directory);
    const root = ancestry.rootOf(sessionId);
    // Directory membership alone grants no access. Missing, orphaned, cyclic
    // and unowned trees must not be distinguishable via the snapshot API.
    if (!root || !options.ownsRoot(root)) return onMissing();
    return { ancestry, root };
  }
  async function prepare(sessionId: string, interactionId: string, kind: InteractionScope["kind"], body: PermissionBody | QuestionBody) {
    if (body.origin === "remote-control" && !options.ownsRoot(body.rootSessionId)) return notFound();
    const { root } = await ownedTree(sessionId, notFound);
    if (body.origin === "remote-control" && root !== body.rootSessionId) return notFound();
    const scope = { workspaceId, sessionId, interactionId, kind };
    const status = resolutions.status(scope);
    if (status === "reserved" || status === "resolved") throw new InteractionResolutionError("already_resolved");
    if (status === "expired") throw new InteractionResolutionError("interaction_expired");
    return scope;
  }

  async function detail<T>(read: Promise<T>) {
    try { return await read; } catch (e) {
      if (e instanceof V2InteractionProtocolError && e.status === 404) return notFound();
      throw e;
    }
  }

  async function settle(scope: InteractionScope, body: PermissionBody | QuestionBody, write: () => Promise<void>) {
    resolutions.observePending(scope);
    const reservation = resolutions.reserve({ ...scope, origin: body.origin, commandCorrelationId: body.commandCorrelationId });
    // All policy/input checks preceded the reservation. On dispatch failure leave
    // it reserved (not resolved, not pending); reconciliation is read-only.
    try { await write(); } catch (e) {
      if (e instanceof V2InteractionProtocolError && (e.code === "unconfirmed" || e.code === "http_error")) {
        throw new ApiError(409, "outcome_unconfirmed", "Interaction settlement could not be confirmed");
      }
      throw e;
    }
    resolutions.accept(reservation);
    return { interactionId: scope.interactionId, status: "resolved" as const };
  }

  return {
    async snapshot(sessionId: string, includeDescendants: boolean) {
      const snapshotStartedAt = Date.now();
      const { ancestry, root: rootSessionId } = await ownedTree(sessionId, () => { throw new ApiError(404, "session_not_found", "Session not found"); });
      if (includeDescendants && rootSessionId !== sessionId) throw new ApiError(400, "session_not_root", "includeDescendants requires a root session");
      const permissions = [], questions = [];
      for (const targetSessionId of includeDescendants ? ancestry.descendantsOf(rootSessionId) : [sessionId]) {
        const owner = { targetSessionId, parentSessionId: ancestry.parentOf(targetSessionId), rootSessionId, ancestryPath: ancestry.pathOf(targetSessionId)! };
        const [perms, forms] = await Promise.all([transport.listPermissions(targetSessionId), transport.listForms(targetSessionId)]);
        for (const p of perms) permissions.push({ ...p, protocol: "v2" as const, ...owner });
        for (const f of forms) questions.push({ ...question(f), ...owner });
      }
      return { snapshotStartedAt, rootSessionId, includeDescendants, permissions, questions };
    },
    async replyPermission(sessionId: string, interactionId: string, body: PermissionBody) {
      const { response } = body;
      if (response !== "allow_once" && response !== "reject") throw new ApiError(400, "unsupported_permission_response", "Only one-time responses are supported");
      const scope = await prepare(sessionId, interactionId, "permission", body);
      const pending = await detail(transport.getPermission({ sessionID: sessionId, id: interactionId }));
      if (response === "allow_once" && !(await options.evaluatePermissionCeiling(workspaceId, { ...pending, protocol: "v2" })).allowed) {
        throw new ApiError(403, "permission_policy_blocked", "Blocked by server permission policy");
      }
      return settle(scope, body, () => transport.replyPermission(pending, response === "allow_once" ? "once" : "reject"));
    },
    async replyQuestion(sessionId: string, interactionId: string, body: QuestionBody) {
      const scope = await prepare(sessionId, interactionId, "question", body);
      const form = await detail(transport.getForm({ sessionID: sessionId, id: interactionId }));
      if (form.state.status !== "pending") throw new InteractionResolutionError("already_resolved");
      const answer = formAnswer(question(form), body.answers);
      return settle(scope, body, () => transport.replyForm(form, answer));
    },
  };
}
