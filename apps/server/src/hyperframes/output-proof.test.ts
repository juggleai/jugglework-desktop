import { expect, test } from "bun:test";
import { stageVerifiedOutput } from "./output-proof.js";

const scope = { workspaceId: "workspace", sessionId: "session" };
const binding = { ...scope, projectId: "project", revision: 3, renderKey: "render-3" };

test("confirmed bytes are exactly the reviewed revision despite later edits or buffer mutations", () => {
  const bytes = Uint8Array.of(1, 2, 3);
  const job = stageVerifiedOutput(binding, bytes);
  bytes.fill(0);
  const review = job.review(scope, job.proof.id);
  const original = Buffer.from(review);
  review.fill(0);
  const newer = stageVerifiedOutput({ ...binding, revision: 4 }, Uint8Array.of(4));
  expect(job.proof.revision).toBe(3);
  expect(job.confirmedBytes(scope, job.proof.id, job.proof.sha256)).toEqual(original);
  expect(original).toEqual(Buffer.from([1, 2, 3]));
  expect(() => job.confirmedBytes(scope, newer.proof.id, newer.proof.sha256)).toThrow("output_not_found");
});

test("rejects mismatched review digests, proof IDs, scope and empty outputs", () => {
  const job = stageVerifiedOutput(binding, Uint8Array.of(7));
  expect(() => job.confirmedBytes(scope, job.proof.id, "bad-digest")).toThrow("output_changed");
  expect(() => job.review(scope, "another-proof")).toThrow("output_not_found");
  expect(() => job.review({ ...scope, sessionId: "other" }, job.proof.id)).toThrow("output_not_found");
  expect(() => job.confirmedBytes({ ...scope, workspaceId: "other" }, job.proof.id, job.proof.sha256)).toThrow("output_not_found");
  expect(() => stageVerifiedOutput(binding, new Uint8Array())).toThrow("invalid_output_size");
});
