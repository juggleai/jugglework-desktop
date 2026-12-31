import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { automationSqliteAdapter } from "../automation/sqlite.js";
import { openRuntimeSqliteDatabase } from "../runtime-db.js";
import { createMediaApprovalGate } from "./media-approval.js";
import { SqliteMediaSubmissionLedger } from "./media-ledger.js";

test("approved requests cannot be submitted twice across gates or after restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-ledger-"));
  const path = join(root, "state.sqlite");
  const scope = { userId: "u", workspaceId: "w", sessionId: "s", projectId: "p" };
  const request = { requestId: "once", tool: "jugglework_image_generate", args: {
    mode: "text-to-image", prompt: "paint a red square", size: "auto", model: { providerID: "test", modelID: "fixture" },
  } };
  let submissions = 0;
  const options = {
    assess: () => ({ allowed: true as const, price: { kind: "unknown" as const } }),
    dispatch: () => { submissions++; throw new Error("transport timed out"); },
  };
  const open = async () => {
    const runtime = await openRuntimeSqliteDatabase(path);
    return { runtime, gate: createMediaApprovalGate({ ...options, ledger: new SqliteMediaSubmissionLedger(automationSqliteAdapter(runtime)) }) };
  };
  try {
    const first = await open();
    const second = await open();
    try {
      for (const { gate } of [first, second]) {
        const proposal = await gate.requests.propose(scope, request);
        if (proposal.status !== "awaiting-confirmation") throw new Error("expected confirmation");
        gate.host.confirm(scope, proposal.proposal.proposalId);
      }
      const results = await Promise.all([first.gate.requests.submit(scope, request), second.gate.requests.submit(scope, request)]);
      expect(results.map(result => result.status)).toEqual(["outcome-unknown", "outcome-unknown"]);
    } finally { first.runtime.close(); second.runtime.close(); }
    const restarted = await open();
    try {
      expect(await restarted.gate.requests.propose(scope, request)).toEqual({ status: "outcome-unknown" });
      expect(await restarted.gate.requests.submit(scope, request)).toEqual({ status: "outcome-unknown" });
      expect(await restarted.gate.requests.propose(scope, { ...request, args: { ...request.args, prompt: "changed" } })).toEqual({ status: "denied", reason: "request-conflict" });
      expect(submissions).toBe(1);
    } finally { restarted.runtime.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});
