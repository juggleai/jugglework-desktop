import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";

const text = z.string().trim().min(1);
const id = text.max(200);
const scopeSchema = z.strictObject({ userId: id, workspaceId: id, sessionId: id, projectId: id });
const referencePath = z.string().min(1).max(1024).refine((path) =>
  path.trim() === path && !/[:\\\x00-\x1f\x7f]/.test(path) &&
  path.split("/").every((part) => part !== "" && part !== "." && part !== ".."));

const commonArgs = {
  model: z.strictObject({ providerID: id, modelID: id }),
  prompt: text,
  filename: text.max(100).optional(),
};
const requestSchema = z.discriminatedUnion("tool", [
  z.strictObject({
    requestId: id,
    tool: z.literal("jugglework_image_generate"),
    args: z.strictObject({
      ...commonArgs,
      mode: z.enum(["text-to-image", "image-to-image", "multi-image-to-image"]),
      size: id,
      sourceImagePaths: z.array(referencePath).max(16).optional(),
    }),
  }),
  z.strictObject({
    requestId: id,
    tool: z.literal("jugglework_video_generate"),
    args: z.strictObject({
      ...commonArgs,
      mode: z.enum(["text-to-video", "image-to-video"]),
      durationSeconds: z.number().int().positive(),
      resolution: id,
      sourceImagePath: referencePath.optional(),
    }),
  }),
]).superRefine(({ args, tool }, ctx) => {
  if (tool === "jugglework_image_generate") {
    const count = args.sourceImagePaths?.length ?? 0;
    if ((args.mode === "text-to-image" && count !== 0) || (args.mode === "image-to-image" && count !== 1) ||
      (args.mode === "multi-image-to-image" && (count < 2 || new Set(args.sourceImagePaths).size !== count))) {
      ctx.addIssue({ code: "custom", message: "Reference count does not match image mode" });
    }
  } else if ((args.mode === "image-to-video") !== (args.sourceImagePath !== undefined)) {
    ctx.addIssue({ code: "custom", message: "Reference does not match video mode" });
  }
});

const moneyUnits = z.number().int().nonnegative();
const time = z.number().int().nonnegative();
const quote = { evidence: text, expiresAt: time };
const priceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("unknown") }),
  z.strictObject({ kind: z.literal("free"), ...quote }),
  z.strictObject({
    kind: z.literal("priced"), ...quote, unit: id, estimate: moneyUnits,
    // The estimate is for display. Only an independently verified ceiling can satisfy a hard budget.
    upperBound: moneyUnits.optional(),
  }).refine((price) => price.upperBound === undefined || price.upperBound >= price.estimate),
]);
const assessmentSchema = z.strictObject({
  allowed: z.literal(true),
  price: priceSchema.default({ kind: "unknown" }),
  hardBudget: z.strictObject({ unit: id, limit: moneyUnits }).optional(),
  references: z.array(z.strictObject({
    path: referencePath,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    uploadAuthorized: z.boolean().default(false),
  })).max(16).default([]),
});

type Immutable<T> = { readonly [K in keyof T]: Immutable<T[K]> };
export type MediaScope = Immutable<z.infer<typeof scopeSchema>>;
export type MediaRequest = Immutable<z.infer<typeof requestSchema>>;
export type MediaAssessment = Immutable<z.input<typeof assessmentSchema>> | { readonly allowed: false };
type Assessment = Immutable<z.infer<typeof assessmentSchema>>;
type Proposal = Readonly<{
  proposalId: string;
  scope: MediaScope;
  request: MediaRequest;
  assessment: Assessment;
  expiresAt: number;
}>;

const jobId = id.optional();
const outcomeSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("succeeded"), artifactId: id, jobId }),
  z.strictObject({ status: z.literal("failed"), jobId }),
  z.strictObject({ status: z.literal("outcome-unknown"), jobId }),
]);
export type MediaDispatchOutcome = z.infer<typeof outcomeSchema>;

export interface MediaSubmissionLedger {
  read(key: string): { fingerprint: string; outcome: MediaDispatchOutcome | null } | undefined;
  claim(key: string, fingerprint: string): boolean;
  finish(key: string, fingerprint: string, outcome: MediaDispatchOutcome): void;
}

type Denial = "invalid-request" | "not-found" | "request-conflict" | "not-allowed" |
  "unverifiable-budget" | "unverified-references" | "expired" | "review-changed";
export type MediaApprovalState = Readonly<
  | { status: "denied"; reason: Denial }
  | { status: "awaiting-confirmation" | "ready" | "approved"; proposal: Proposal }
  | { status: "declined" | "submitting" }
  | MediaDispatchOutcome
>;

type DispatchArgs =
  | Pick<Extract<MediaRequest, { tool: "jugglework_image_generate" }>, "tool" | "args">
  | { tool: "jugglework_video_generate"; args: Extract<MediaRequest, { tool: "jugglework_video_generate" }>["args"] &
      { readonly clientRequestId: string } };

type Dependencies = {
  // Read-only preflight: attest current capability, policy, model readiness, quote and actual reference bytes.
  // Never upload or submit here. Missing/failed policy checks must deny; an absent price means unknown.
  assess?: (scope: MediaScope, request: MediaRequest) => MediaAssessment | Promise<MediaAssessment>;
  // Single call into the existing tool adapter. It must upload only the attested bytes (seal them or
  // verify at use), pass these exact args, and never retry a submission. A timeout may include a jobId.
  dispatch?: (invocation: Readonly<DispatchArgs>, proposal: Proposal) => MediaDispatchOutcome | Promise<MediaDispatchOutcome>;
  ledger?: MediaSubmissionLedger;
  now?: () => number;
};

type Entry = { proposal: Proposal; state: MediaApprovalState };
const proposalTtlMs = 5 * 60_000;
const denied = (reason: Denial): MediaApprovalState => Object.freeze({ status: "denied", reason });
const isOpen = (state: MediaApprovalState) =>
  state.status === "awaiting-confirmation" || state.status === "approved" || state.status === "ready";

// Only used after schema parsing, on detached, JSON-shaped values.
function immutable<T>(value: T): Immutable<T> {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
}

/**
 * Process-local foundation. Share one instance; never expose `host` to Agent/tool or composition input.
 * The host derives scope from authenticated context and calls confirm/decline only for trusted UI events
 * on the exact displayed proposal. All HyperFrames generation paths (including ordinary tool entrypoints
 * in these turns) must pass through `requests`. The host must keep request IDs stable across delivery
 * retries and issue a new ID only for a distinct generation intent, never for transport recovery.
 * Production must supply a durable ledger. Pending proposals expire on restart; consumed requests
 * remain protected. Artifact import, file sealing, pricing/policy and routing are integration responsibilities.
 */
export function createMediaApprovalGate({ assess, dispatch, ledger, now = Date.now }: Dependencies = {}) {
  const entries = new Map<string, Entry>();
  const proposals = new Map<string, Entry>();
  const keyFor = (scope: MediaScope, requestId: string) => JSON.stringify([scope, requestId]);
  const fingerprint = (request: MediaRequest) => createHash("sha256").update(JSON.stringify(request)).digest("hex");
  const recorded = (key: string, request: MediaRequest): MediaApprovalState | undefined => {
    const prior = ledger?.read(key);
    if (!prior) return undefined;
    if (prior.fingerprint !== fingerprint(request)) return denied("request-conflict");
    return prior.outcome ? Object.freeze(outcomeSchema.parse(prior.outcome)) : Object.freeze({ status: "outcome-unknown" });
  };

  function parse(scopeInput: MediaScope, raw: unknown) {
    const scope = scopeSchema.safeParse(scopeInput);
    const request = requestSchema.safeParse(raw);
    if (!scope.success || !request.success) return undefined;
    return { scope: immutable(scope.data), request: immutable(request.data), key: keyFor(scope.data, request.data.requestId) };
  }

  async function preflight(scope: MediaScope, request: MediaRequest): Promise<Assessment | Denial> {
    let result: ReturnType<typeof assessmentSchema.safeParse>;
    try {
      result = assessmentSchema.safeParse(await assess?.(scope, request));
    } catch {
      return "not-allowed";
    }
    if (!result.success || !dispatch) return "not-allowed";
    const { price, hardBudget, references } = result.data;
    if (price.kind !== "unknown" && price.expiresAt <= now()) return "expired";
    if (hardBudget && price.kind !== "free" && (price.kind === "unknown" || price.unit !== hardBudget.unit ||
      price.upperBound === undefined || price.upperBound > hardBudget.limit)) return "unverifiable-budget";

    const paths = request.tool === "jugglework_image_generate" ? request.args.sourceImagePaths ?? [] :
      request.args.sourceImagePath === undefined ? [] : [request.args.sourceImagePath];
    if (paths.length !== references.length || paths.some((path, i) => path !== references[i]?.path)) {
      return "unverified-references";
    }
    return immutable(result.data);
  }

  function current(entry: Entry) {
    if (isOpen(entry.state) && entry.proposal.expiresAt <= now()) entry.state = denied("expired");
    return entry.state;
  }

  function matching(entry: Entry, request: MediaRequest) {
    return JSON.stringify(entry.proposal.request) === JSON.stringify(request) ? current(entry) : denied("request-conflict");
  }

  function hostDecision(scopeInput: MediaScope, proposalId: string, approve: boolean): MediaApprovalState {
    const scope = scopeSchema.safeParse(scopeInput);
    const entry = proposals.get(proposalId);
    if (!scope.success || !entry || keyFor(scope.data, proposalId) !== keyFor(entry.proposal.scope, proposalId)) {
      return denied("not-found");
    }
    const state = current(entry);
    if (!approve && isOpen(state)) return entry.state = Object.freeze({ status: "declined" });
    if (approve && state.status === "awaiting-confirmation") {
      return entry.state = Object.freeze({ status: "approved", proposal: entry.proposal });
    }
    return state;
  }

  return {
    host: {
      confirm: (scope: MediaScope, proposalId: string) => hostDecision(scope, proposalId, true),
      decline: (scope: MediaScope, proposalId: string) => hostDecision(scope, proposalId, false),
    },
    requests: {
      async propose(scopeInput: MediaScope, raw: unknown): Promise<MediaApprovalState> {
        const parsed = parse(scopeInput, raw);
        if (!parsed) return denied("invalid-request");
        const { scope, request, key } = parsed;
        const existing = entries.get(key);
        if (existing) return matching(existing, request);
        const prior = recorded(key, request);
        if (prior) return prior;
        const assessment = await preflight(scope, request);
        const concurrent = entries.get(key);
        if (concurrent) return matching(concurrent, request);
        if (typeof assessment === "string") return denied(assessment);

        const { price, references } = assessment;
        const expiresAt = Math.min(now() + proposalTtlMs, price.kind === "unknown" ? Infinity : price.expiresAt);
        const proposal = Object.freeze({ proposalId: randomUUID(), scope, request, assessment, expiresAt });
        const needsConfirmation = price.kind !== "free" || references.some((ref) => !ref.uploadAuthorized);
        const entry: Entry = { proposal, state: Object.freeze({
          status: needsConfirmation ? "awaiting-confirmation" : "ready", proposal,
        }) };
        entries.set(key, entry);
        proposals.set(proposal.proposalId, entry);
        return current(entry);
      },
      async submit(scopeInput: MediaScope, raw: unknown): Promise<MediaApprovalState> {
        const parsed = parse(scopeInput, raw);
        if (!parsed) return denied("invalid-request");
        const entry = entries.get(parsed.key);
        if (!entry) return recorded(parsed.key, parsed.request) ?? denied("not-found");
        const state = matching(entry, parsed.request);
        if (state.status !== "ready" && state.status !== "approved") return state;

        const { proposal } = entry;
        const assessment = await preflight(proposal.scope, proposal.request);
        const latest = current(entry);
        if (latest.status !== "ready" && latest.status !== "approved") return latest;
        if (typeof assessment === "string") return entry.state = denied(assessment);
        if (JSON.stringify(assessment) !== JSON.stringify(proposal.assessment)) {
          return entry.state = denied("review-changed");
        }
        if (!dispatch) return entry.state = denied("not-allowed");

        const requestFingerprint = fingerprint(proposal.request);
        if (ledger && !ledger.claim(parsed.key, requestFingerprint)) {
          return entry.state = recorded(parsed.key, proposal.request) ?? denied("not-allowed");
        }

        // No await between the last state check and consuming it, including for reentrant dispatchers.
        entry.state = Object.freeze({ status: "submitting" });
        const request = proposal.request;
        const invocation: DispatchArgs = request.tool === "jugglework_image_generate"
          ? { tool: request.tool, args: request.args }
          : { tool: request.tool, args: Object.freeze({ ...request.args, clientRequestId: proposal.proposalId }) };
        let outcome: MediaDispatchOutcome = { status: "outcome-unknown" };
        try {
          const result = outcomeSchema.safeParse(await dispatch(Object.freeze(invocation), proposal));
          if (result.success) outcome = result.data;
        } catch {
          // A transport error does not prove the provider didn't accept (or bill) the request.
        }
        try {
          ledger?.finish(parsed.key, requestFingerprint, outcome);
        } catch {
          outcome = { status: "outcome-unknown", ...(outcome.jobId ? { jobId: outcome.jobId } : {}) };
        }
        return entry.state = Object.freeze(outcome);
      },
    },
  };
}
