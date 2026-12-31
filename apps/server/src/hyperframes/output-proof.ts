import { createHash, randomUUID } from "node:crypto";
import type { ProjectScope } from "./project-store.js";

export type OutputBinding = Readonly<ProjectScope & {
  projectId: string;
  revision: number;
  renderKey: string;
}>;

const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

/** Bounded in-memory proof for an already verified output. No renderer, file IO or authorization. */
export function stageVerifiedOutput(input: OutputBinding, verifiedBytes: Uint8Array) {
  if (!(verifiedBytes instanceof Uint8Array) || verifiedBytes.byteLength === 0 || verifiedBytes.byteLength > 64 * 1024 * 1024) {
    throw new Error("hyperframes_invalid_output_size");
  }
  const binding = Object.freeze({ ...input });
  const sealed = Buffer.from(verifiedBytes);
  const proof = Object.freeze({ id: randomUUID(), ...binding, sha256: digest(sealed), size: sealed.length });

  function check(scope: ProjectScope, proofId: string) {
    if (scope.workspaceId !== binding.workspaceId || scope.sessionId !== binding.sessionId || proofId !== proof.id) {
      throw new Error("hyperframes_output_not_found");
    }
  }

  return {
    proof,
    review(scope: ProjectScope, proofId: string) {
      check(scope, proofId);
      return Buffer.from(sealed);
    },
    // Called by the trusted host after confirmation, never by project code.
    confirmedBytes(scope: ProjectScope, proofId: string, expectedSha256: string) {
      check(scope, proofId);
      if (expectedSha256 !== proof.sha256) throw new Error("hyperframes_output_changed");
      return Buffer.from(sealed);
    },
  };
}
