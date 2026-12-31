// Whether a new share uses multi-user annotation. The local gate is on for
// packaged clients and opt-in for unpackaged clients. The server must also
// report enabled:true for schema version 1. Any other outcome
// keeps today's local-only annotation, so a misconfigured server never breaks sharing.
import type { AnnotationCapabilities } from "./transport";

export type CollabAnnotationGate =
  | { enabled: true; leaseTtlMs: number }
  | { enabled: false; reason: "local-disabled" | "server-disabled" | "capabilities-failed" };

export async function resolveCollabAnnotationGate(input: {
  localFlag: boolean | undefined;
  capabilities: () => Promise<AnnotationCapabilities>;
}): Promise<CollabAnnotationGate> {
  if (input.localFlag !== true) return { enabled: false, reason: "local-disabled" };
  let caps: AnnotationCapabilities;
  try {
    caps = await input.capabilities();
  } catch {
    return { enabled: false, reason: "capabilities-failed" };
  }
  return caps.enabled ? { enabled: true, leaseTtlMs: caps.leaseTtlMs } : { enabled: false, reason: "server-disabled" };
}
