import { expect, test } from "bun:test";
import { resolveCollabAnnotationGate } from "../src/react-app/domains/meeting/collaboration/gate";

const caps = (enabled: boolean) => async () => ({ enabled, leaseTtlMs: enabled ? 15000 : 0 });

test("collaboration needs both the local development flag and the server opt-in", async () => {
  expect(await resolveCollabAnnotationGate({ localFlag: true, capabilities: caps(true) })).toEqual({ enabled: true, leaseTtlMs: 15000 });
  expect(await resolveCollabAnnotationGate({ localFlag: true, capabilities: caps(false) })).toEqual({ enabled: false, reason: "server-disabled" });
  expect(await resolveCollabAnnotationGate({ localFlag: undefined, capabilities: caps(true) })).toEqual({ enabled: false, reason: "local-disabled" });
});

test("the server is not asked when the local flag is off", async () => {
  let asked = 0;
  await resolveCollabAnnotationGate({ localFlag: false, capabilities: async () => { asked++; return { enabled: true, leaseTtlMs: 15000 }; } });
  expect(asked).toBe(0);
});

test("a failed capabilities request falls back to local-only annotation instead of failing the share", async () => {
  expect(await resolveCollabAnnotationGate({ localFlag: true, capabilities: () => Promise.reject(new Error("offline")) }))
    .toEqual({ enabled: false, reason: "capabilities-failed" });
});
