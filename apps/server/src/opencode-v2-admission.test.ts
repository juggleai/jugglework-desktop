import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openOpencodeV2Admission, v2AdmissionId } from "./opencode-v2-admission.js";

const identity = { workspaceId: "ws_probe", sessionId: "ses_probe", source: "local-queue", id: "req_1" } as const;
const input = { text: "synthetic prompt", delivery: "queue", resume: false } as const;

async function fixture(run: (path: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "jugglework-v2-admission-test-"));
  try { await run(join(root, "runtime.sqlite")); }
  finally { await rm(root, { recursive: true, force: true }); }
}

test("acknowledged retries and changed-payload conflicts do not write upstream after reopening", () => fixture(async (path) => {
  let sends = 0;
  let deletes = 0;
  const transport = {
    async prompt(sessionID: string, request: { id: string; delivery: "queue" | "steer" }) {
      sends++;
      return { id: request.id, sessionID, type: "user", delivery: request.delivery };
    },
    async cancelPending() { deletes++; },
  };
  const first = await openOpencodeV2Admission({ path, transport });
  const receipt = await first.admit(identity, input).finally(first.close);
  const second = await openOpencodeV2Admission({ path, transport });
  try {
    expect(await second.admit(identity, input)).toEqual(receipt);
    await expect(second.admit(identity, { ...input, text: "changed" })).rejects.toMatchObject({ code: "request_conflict" });
    await second.cancelPending(identity);
  } finally { second.close(); }
  const third = await openOpencodeV2Admission({ path, transport });
  try {
    await expect(third.admit(identity, input)).rejects.toMatchObject({ code: "request_cancelled" });
    expect(sends).toBe(1);
    expect(deletes).toBe(1);
    expect(v2AdmissionId({ ...identity, workspaceId: "ws_other" })).not.toBe(receipt.id);
  } finally { third.close(); }
}));

test("unconfirmed POST and failed DELETE cannot trigger an automatic re-send after reopening", () => fixture(async (path) => {
  let sends = 0;
  const transport = {
    async prompt() { sends++; throw new Error("connection lost"); },
    async cancelPending() { throw new Error("engine unavailable"); },
  };
  const first = await openOpencodeV2Admission({ path, transport });
  await expect(first.admit(identity, input)).rejects.toThrow("connection lost");
  first.close();
  const second = await openOpencodeV2Admission({ path, transport });
  try {
    await expect(second.admit(identity, input)).rejects.toMatchObject({ code: "outcome_unconfirmed" });
    await expect(second.cancelPending(identity)).rejects.toThrow("engine unavailable");
  } finally { second.close(); }
  const third = await openOpencodeV2Admission({ path, transport });
  try {
    await expect(third.admit(identity, input)).rejects.toMatchObject({ code: "request_cancelled" });
    expect(sends).toBe(1);
  } finally { third.close(); }
}));

test("cancel during an in-flight POST cannot mistake an early DELETE for settled cancellation", () => fixture(async (path) => {
  let finish!: () => void;
  const barrier = new Promise<void>((resolve) => { finish = resolve; });
  const deletes: string[] = [];
  const journal = await openOpencodeV2Admission({ path, transport: {
    async prompt(sessionID, request) {
      await barrier;
      return { id: request.id, sessionID, type: "user", delivery: request.delivery };
    },
    async cancelPending(_sessionID, id) { deletes.push(id); },
  } });
  try {
    const pending = journal.admit(identity, input);
    try {
      await expect(journal.cancelPending(identity)).rejects.toMatchObject({ code: "outcome_unconfirmed" });
    } finally { finish(); }
    await expect(pending).rejects.toMatchObject({ code: "request_cancelled" });
    expect(deletes).toEqual([v2AdmissionId(identity), v2AdmissionId(identity)]);
  } finally { journal.close(); }
}));

test("reconciles a lost receipt from matching transcript text without a second POST", () => fixture(async (path) => {
  let sends = 0;
  let body = "not the original text";
  const id = v2AdmissionId(identity);
  const options = { path, transport: {
    async prompt() { sends++; throw new Error("lost receipt"); },
    async cancelPending() {},
  }, evidence: {
    async inbox() { return []; },
    async lookupMessage() { return { id, type: "user" as const, text: body, time: { created: 1 } }; },
  } };
  const first = await openOpencodeV2Admission(options);
  try { await expect(first.admit(identity, input)).rejects.toThrow("lost receipt"); }
  finally { first.close(); }
  const reopened = await openOpencodeV2Admission(options);
  try {
    await expect(reopened.admit(identity, input)).rejects.toMatchObject({ code: "outcome_unconfirmed" });
    body = input.text;
    await expect(reopened.admit(identity, input)).resolves.toMatchObject({ id, delivery: "queue" });
    expect(sends).toBe(1);
  } finally { reopened.close(); }
}));
