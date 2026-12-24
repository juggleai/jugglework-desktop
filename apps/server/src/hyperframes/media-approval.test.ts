import { expect, mock, test } from "bun:test";
import { createMediaApprovalGate, type MediaApprovalState, type MediaAssessment, type MediaDispatchOutcome } from "./media-approval.js";

const scope = { userId: "user", workspaceId: "workspace", sessionId: "session", projectId: "project" };
const image = () => ({
  requestId: "request-1",
  tool: "jugglework_image_generate" as const,
  args: { mode: "text-to-image" as const, prompt: "Title art", model: { providerID: "provider", modelID: "image" }, size: "1024x1024" },
});
const video = () => ({
  requestId: "request-2",
  tool: "jugglework_video_generate" as const,
  args: { mode: "image-to-video" as const, prompt: "Pan across art", model: { providerID: "provider", modelID: "video" },
    durationSeconds: 5, resolution: "720p", sourceImagePath: "assets/title.png", filename: "intro" },
});
const reference = { path: "assets/title.png", sha256: "a".repeat(64), uploadAuthorized: true };
const free = { kind: "free", evidence: "included without billed usage", expiresAt: 10_000 } as const;
const priced = { kind: "priced", evidence: "provider quote", expiresAt: 10_000, unit: "credits", estimate: 4 } as const;
const success = { status: "succeeded", artifactId: "asset-1" } as const;
type Denied = Extract<MediaApprovalState, { status: "denied" }>;
const denial = (reason: Denied["reason"]): Denied => ({ status: "denied", reason });

function fixture(initial: MediaAssessment = { allowed: true }, fn: () => MediaDispatchOutcome | Promise<MediaDispatchOutcome> = () => success) {
  let assessment = initial;
  let now = 1000;
  const assess = mock(() => assessment);
  const dispatch = mock((_invocation: unknown) => fn());
  const gate = createMediaApprovalGate({ assess, dispatch, now: () => now });
  return { ...gate, dispatch, assess, setAssessment: (value: MediaAssessment) => { assessment = value; },
    setTime: (value: number) => { now = value; } };
}

async function propose(gate: ReturnType<typeof createMediaApprovalGate>, request: unknown, status: MediaApprovalState["status"] = "awaiting-confirmation") {
  const state = await gate.requests.propose(scope, request);
  expect(state.status).toBe(status);
  if (!("proposal" in state)) throw new Error("Missing proposal");
  return state.proposal;
}

test("defaults to denial; submit and forged approval fields cannot create or approve a proposal", async () => {
  const request = image();
  const unconfigured = createMediaApprovalGate();
  expect(await unconfigured.requests.propose(scope, request)).toEqual(denial("not-allowed"));
  const gate = fixture();
  expect(await gate.requests.submit(scope, request)).toEqual(denial("not-found"));
  expect(await gate.requests.propose(scope, { ...request, approved: true, price: free })).toEqual(denial("invalid-request"));
  const proposal = await propose(gate, request);
  expect(proposal.assessment.price).toEqual({ kind: "unknown" });
  expect(await gate.requests.submit(scope, { ...request, proposalId: proposal.proposalId })).toEqual(denial("invalid-request"));
  expect(await gate.requests.submit(scope, request)).toEqual({ status: "awaiting-confirmation", proposal });
  expect(gate.dispatch).not.toHaveBeenCalled();
  expect(gate.host.confirm(scope, proposal.proposalId).status).toBe("approved");
  expect(await gate.requests.submit(scope, request)).toEqual(success);
  expect(gate.dispatch).toHaveBeenCalledTimes(1);
});

test("model, mode and effective sizing are explicit; callers cannot select the video dedupe key", async () => {
  const gate = fixture({ allowed: true, price: free });
  for (const args of [{ model: undefined }, { mode: undefined }, { size: undefined }]) {
    const request = image();
    expect(await gate.requests.propose(scope, { ...request, args: { ...request.args, ...args } })).toEqual(denial("invalid-request"));
  }
  const request = video();
  for (const args of [{ clientRequestId: "chosen" }, { sourceImagePath: "../secret.png" }, { sourceImagePath: undefined },
    { durationSeconds: undefined }, { resolution: undefined }]) {
    expect(await gate.requests.propose(scope, { ...request, args: { ...request.args, ...args } })).toEqual(denial("invalid-request"));
  }
  expect(gate.assess).not.toHaveBeenCalled();
  expect(gate.dispatch).not.toHaveBeenCalled();
});

test("a trusted free quote only auto-allows verified, already-authorized reference uploads", async () => {
  const request = video();
  const gate = fixture({ allowed: true, price: free });
  expect(await gate.requests.propose(scope, request)).toEqual(denial("unverified-references"));
  gate.setAssessment({ allowed: true, price: free, references: [{ path: reference.path, sha256: reference.sha256 }] });
  const pending = await propose(gate, request);
  expect(await gate.requests.submit(scope, request)).toEqual({ status: "awaiting-confirmation", proposal: pending });
  expect(gate.dispatch).not.toHaveBeenCalled();
  gate.host.confirm(scope, pending.proposalId);
  expect(await gate.requests.submit(scope, request)).toEqual(success);
  expect(gate.dispatch.mock.calls[0]?.[0]).toEqual({ tool: request.tool, args: { ...request.args, clientRequestId: pending.proposalId } });

  gate.setAssessment({ allowed: true, price: free, references: [reference] });
  const next = { ...request, requestId: "request-3" };
  await propose(gate, next, "ready");
  expect(await gate.requests.submit(scope, next)).toEqual(success);
  expect(gate.dispatch).toHaveBeenCalledTimes(2);
});

test("unknown, estimated-only, wrong-unit, and over-budget prices cannot pass a hard budget", async () => {
  const hardBudget = { unit: "credits", limit: 5 };
  const gate = fixture();
  for (const price of [undefined, priced, { ...priced, unit: "USD", upperBound: 5 }, { ...priced, upperBound: 6 }]) {
    gate.setAssessment({ allowed: true, price, hardBudget });
    expect(await gate.requests.propose(scope, image())).toEqual(denial("unverifiable-budget"));
  }
  expect(gate.dispatch).not.toHaveBeenCalled();
  gate.setAssessment({ allowed: true, price: { ...priced, upperBound: 5 }, hardBudget });
  const proposal = await propose(gate, image());
  gate.host.confirm(scope, proposal.proposalId);
  expect(await gate.requests.submit(scope, image())).toEqual(success);
});

test("approval binds every scope dimension, request ID and tool arguments", async () => {
  const request = video();
  const original = video();
  const gate = fixture({ allowed: true, price: priced, references: [reference] });
  const proposal = await propose(gate, request);
  for (const field of Object.keys(scope) as (keyof typeof scope)[]) {
    const other = { ...scope, [field]: "other" };
    expect(gate.host.confirm(other, proposal.proposalId)).toEqual(denial("not-found"));
    expect(await gate.requests.submit(other, original)).toEqual(denial("not-found"));
  }
  gate.host.confirm(scope, proposal.proposalId);
  for (const args of [{ prompt: "different" }, { model: { ...request.args.model, modelID: "other" } },
    { model: { ...request.args.model, providerID: "other" } }, { resolution: "1080p" }, { durationSeconds: 6 },
    { filename: "different" }, { sourceImagePath: "assets/other.png" }, { mode: "text-to-video", sourceImagePath: undefined }]) {
    const changed = { ...original, args: { ...original.args, ...args } };
    expect(await gate.requests.propose(scope, changed)).toEqual(denial("request-conflict"));
    expect(await gate.requests.submit(scope, changed)).toEqual(denial("request-conflict"));
  }
  expect(await gate.requests.submit(scope, imageWithRequestId(request.requestId))).toEqual(denial("request-conflict"));
  expect(await gate.requests.submit(scope, { ...original, requestId: "new" })).toEqual(denial("not-found"));
  expect(gate.dispatch).not.toHaveBeenCalled();
  request.args.model.modelID = "mutated";
  expect(Object.isFrozen(proposal.request.args.model)).toBe(true);
  expect(proposal.request).toEqual(original);
  expect(await gate.requests.submit(scope, original)).toEqual(success);
});

const imageWithRequestId = (requestId: string) => ({ ...image(), requestId });

test("policy, price, budget and reference digest are rechecked before dispatch", async () => {
  const initial = { allowed: true, price: priced, references: [reference] } as const;
  const cases = [
    [{ allowed: false }, "not-allowed"],
    [{ ...initial, price: { kind: "unknown" } }, "review-changed"],
    [{ ...initial, price: { ...priced, estimate: 5 } }, "review-changed"],
    [{ ...initial, price: { ...priced, expiresAt: 20_000 } }, "review-changed"],
    [{ ...initial, hardBudget: { unit: "credits", limit: 5 } }, "unverifiable-budget"],
    [{ ...initial, references: [{ ...reference, sha256: "b".repeat(64) }] }, "review-changed"],
    [{ ...initial, references: [{ ...reference, uploadAuthorized: false }] }, "review-changed"],
  ] as const satisfies readonly (readonly [MediaAssessment, Denied["reason"]])[];
  for (const [changed, reason] of cases) {
    const gate = fixture(initial);
    const proposal = await propose(gate, video());
    gate.host.confirm(scope, proposal.proposalId);
    gate.setAssessment(changed);
    expect(await gate.requests.submit(scope, video())).toEqual(denial(reason));
    gate.setAssessment(initial);
    expect(await gate.requests.submit(scope, video())).toEqual(denial(reason));
    expect(gate.dispatch).not.toHaveBeenCalled();
  }
});

test("declined and expired proposals cannot be revived by confirmation or replay", async () => {
  const gate = fixture({ allowed: true, price: priced });
  const declined = await propose(gate, image());
  const next = imageWithRequestId("expires");
  const expired = await propose(gate, next);
  const approvedRequest = imageWithRequestId("approved-before-expiry");
  const approved = await propose(gate, approvedRequest);
  expect(gate.host.decline(scope, declined.proposalId)).toEqual({ status: "declined" });
  gate.host.confirm(scope, approved.proposalId);
  gate.setTime(priced.expiresAt);
  expect(gate.host.confirm(scope, declined.proposalId)).toEqual({ status: "declined" });
  expect(await gate.requests.submit(scope, image())).toEqual({ status: "declined" });
  expect(gate.host.confirm(scope, expired.proposalId)).toEqual(denial("expired"));
  expect(await gate.requests.submit(scope, approvedRequest)).toEqual(denial("expired"));
  expect(gate.dispatch).not.toHaveBeenCalled();
});

test("overlapping proposals, confirmations and submissions dispatch once and return stored state", async () => {
  let finish!: (result: MediaDispatchOutcome) => void;
  const pending = new Promise<MediaDispatchOutcome>((resolve) => { finish = resolve; });
  const gate = fixture({ allowed: true, price: priced }, () => pending);
  const [first, second] = await Promise.all([propose(gate, image()), propose(gate, image())]);
  expect(second).toBe(first);
  expect(gate.host.confirm(scope, first.proposalId)).toEqual(gate.host.confirm(scope, second.proposalId));
  const start = gate.requests.submit(scope, image());
  expect(await gate.requests.submit(scope, image())).toEqual({ status: "submitting" });
  expect(gate.dispatch).toHaveBeenCalledTimes(1);
  finish(success);
  expect(await start).toEqual(success);
  expect(await gate.requests.submit(scope, image())).toEqual(success);
  expect(await gate.requests.propose(scope, image())).toEqual(success);
  expect(gate.host.confirm(scope, first.proposalId)).toEqual(success);
  expect(gate.dispatch).toHaveBeenCalledTimes(1);
});

test("a decline during async preflight blocks an already-started submit", async () => {
  const assessment = { allowed: true, price: priced } as const;
  let complete!: (value: MediaAssessment) => void;
  const recheck = new Promise<MediaAssessment>((resolve) => { complete = resolve; });
  const assess = mock((): MediaAssessment | Promise<MediaAssessment> => assessment);
  const dispatch = mock(() => success);
  const gate = createMediaApprovalGate({ assess, dispatch, now: () => 1000 });
  const proposal = await propose(gate, image());
  gate.host.confirm(scope, proposal.proposalId);
  assess.mockImplementation(() => recheck);
  const submitting = gate.requests.submit(scope, image());
  expect(assess).toHaveBeenCalledTimes(2);
  expect(gate.host.decline(scope, proposal.proposalId)).toEqual({ status: "declined" });
  complete(assessment);
  expect(await submitting).toEqual({ status: "declined" });
  expect(dispatch).not.toHaveBeenCalled();
});

test("provider failure and ambiguous outcomes retain state and never resubmit", async () => {
  const cases = [
    [() => ({ status: "failed", jobId: "job-1" }), { status: "failed", jobId: "job-1" }],
    [() => ({ status: "outcome-unknown", jobId: "job-2" }), { status: "outcome-unknown", jobId: "job-2" }],
    [async () => { throw new Error("timeout after send"); }, { status: "outcome-unknown" }],
  ] as const satisfies readonly (readonly [() => MediaDispatchOutcome | Promise<MediaDispatchOutcome>, MediaDispatchOutcome])[];
  for (const [dispatch, outcome] of cases) {
    const gate = fixture({ allowed: true, price: priced }, dispatch);
    const proposal = await propose(gate, image());
    gate.host.confirm(scope, proposal.proposalId);
    expect(await gate.requests.submit(scope, image())).toEqual(outcome);
    expect(gate.host.confirm(scope, proposal.proposalId)).toEqual(outcome);
    expect(await gate.requests.submit(scope, image())).toEqual(outcome);
    expect(await gate.requests.propose(scope, image())).toEqual(outcome);
    const next = imageWithRequestId("user-requested-regeneration");
    await propose(gate, next);
    expect((await gate.requests.submit(scope, next)).status).toBe("awaiting-confirmation");
    expect(gate.dispatch).toHaveBeenCalledTimes(1);
  }
});
