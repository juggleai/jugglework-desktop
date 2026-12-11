import { expect, test } from "bun:test";
import { normalizeBlueprintSessionTemplates } from "./blueprint-sessions.js";
import { prepareOpencodeV2BlueprintImport, type V2BlueprintRequest } from "./opencode-v2-blueprint.js";

const workspace = { projectID: "synthetic-project", directory: "/tmp/synthetic-workspace" };
const now = 1_750_000_000_000;
const [template] = normalizeBlueprintSessionTemplates({ blueprint: { sessions: [{
  id: "welcome", title: " Synthetic starter ", openOnFirstLoad: true,
  messages: [{ role: "assistant", text: " 欢迎 🌱\n开始吧 " }, { role: "user", text: "第一步" }, { role: "assistant", text: "收到" }],
}] } });
const prepare = () => prepareOpencodeV2BlueprintImport({ template, workspace, now });
const notFound = (sessionID: string) => Response.json({ _tag: "SessionNotFoundError", sessionID, message: "Session not found" }, { status: 404 });

type ImportBody = { info: Record<string, unknown>; messages: Array<Record<string, unknown>> };
type Change = (stage: "receipt" | "detail" | "export", info: ImportBody["info"], messages: ImportBody["messages"]) => Response | undefined;

function harness(change?: Change) {
  const attempt = prepare();
  let snapshot: ImportBody | undefined;
  const calls: string[] = [];
  const request: V2BlueprintRequest = async (path, init) => {
    calls.push(`${init.method} ${path}`);
    if (init.method === "POST") {
      expect(path).toBe("/api/experimental/session/import");
      const body = JSON.parse(init.body);
      snapshot = { info: { ...body.info, time: { ...body.info.time, updated: now + 100 } }, messages: body.messages };
      return change?.("receipt", snapshot.info, snapshot.messages) ?? Response.json({ data: snapshot.info });
    }
    if (path === `/api/session/${attempt.sessionId}`) {
      return !snapshot ? notFound(attempt.sessionId) :
        change?.("detail", snapshot.info, snapshot.messages) ?? Response.json({ data: snapshot.info });
    }
    expect(path).toBe(`/api/experimental/session/${attempt.sessionId}/export`);
    if (!snapshot) return notFound(attempt.sessionId);
    return change?.("export", snapshot.info, snapshot.messages) ?? Response.json({ data: snapshot });
  };
  return { attempt, request, calls, read: () => snapshot };
}

test("normalized assistant-first starter round trips with fresh IDs, historical labels and no fabricated legacy linkage", async () => {
  const { attempt, request, read, calls } = harness();
  expect(attempt.openOnFirstLoad).toBe(true);
  expect(attempt.sessionId).not.toBe(prepare().sessionId);
  expect(await attempt.submit(request)).toEqual({ status: "confirmed", sessionId: attempt.sessionId, templateId: "welcome" });
  const saved = read()!;
  expect(saved.info).toMatchObject({
    id: attempt.sessionId, projectID: workspace.projectID, title: "Synthetic starter", location: { directory: workspace.directory },
  });
  expect(saved.info).not.toHaveProperty("parentID");
  expect(saved.messages.map((row) => row.type)).toEqual(["assistant", "user", "assistant"]);
  const [first, second, third] = saved.messages;
  expect(first).toMatchObject({ time: { created: now, completed: now }, content: [{ type: "text", text: "欢迎 🌱\n开始吧" }],
    agent: "jugglework", model: { providerID: "openai", id: "gpt-5.4" }, cost: 0 });
  expect(second).toEqual({ id: expect.stringMatching(/^msg_[a-f0-9]{26}$/), type: "user", time: { created: now + 1 }, text: "第一步" });
  expect(third).toMatchObject({ time: { created: now + 2 }, content: [{ type: "text", text: "收到" }] });
  expect(new Set(saved.messages.map((row) => row.id)).size).toBe(3);
  for (const row of saved.messages) {
    expect(row).not.toHaveProperty("parentID");
    expect(row).not.toHaveProperty("parts");
    expect(row).not.toHaveProperty("sessionID");
  }
  expect(calls.map((call) => call.split(" ")[0])).toEqual(["GET", "POST", "GET", "GET"]);
});

test("the adapter boundary refuses rich or malformed starter data rather than silently stripping it", () => {
  for (const extra of [{ parentID: "ses_legacy" }, { model: "synthetic" }, { parts: [] }, { tool: "fixture" }, { files: [] }]) {
    expect(() => prepareOpencodeV2BlueprintImport({ workspace, now,
      template: { ...template, messages: [{ role: "user", text: "Text", ...extra }] },
    })).toThrow(TypeError);
  }
  for (const text of ["", " text ", "invalid\uD800", "invalid\0"]) {
    expect(() => prepareOpencodeV2BlueprintImport({ workspace, now, template: { ...template, messages: [{ role: "user", text }] } })).toThrow(TypeError);
  }
  expect(() => prepareOpencodeV2BlueprintImport({ workspace, now, template: { ...template, messages: [{ role: "user", text: "字".repeat(100_000) }] } })).toThrow(RangeError);
  expect(() => prepareOpencodeV2BlueprintImport({ template, now, workspace: { ...workspace, directory: "./relative" } })).toThrow(TypeError);
});

test("pre-existing exact ID and unproven absence both stop before POST", async () => {
  for (const [makeResponse, reason] of [
    [(id: string) => Response.json({ data: { id, title: template.title } }), "id_occupied"],
    [() => new Response("not found", { status: 404 }), "preflight_unconfirmed"],
    [() => notFound("ses_different"), "preflight_unconfirmed"],
    [() => new Response(null, { status: 401 }), "preflight_unconfirmed"],
  ] as const) {
    const attempt = prepare();
    const methods: string[] = [];
    const request: V2BlueprintRequest = async (_path, init) => {
      methods.push(init.method);
      return makeResponse(attempt.sessionId);
    };
    expect(await attempt.submit(request)).toEqual({ status: "not_sent", reason });
    expect(methods).toEqual(["GET"]);
  }
});

test("an exact snapshot after a lost receipt or 409 is evidence only, and does not permit replay", async () => {
  for (const conflict of [false, true]) {
    const { attempt, request, calls } = harness((stage) => {
      if (stage !== "receipt") return;
      if (conflict) return new Response(null, { status: 409 });
      throw new Error("Synthetic connection drop after commit");
    });
    const result = await attempt.submit(request);
    expect(result).toEqual(conflict ? { status: "conflict" } : { status: "unknown", reason: "receipt_unconfirmed" });
    expect(await attempt.inspect(request)).toBe("matching_snapshot");
    expect(await attempt.submit(request)).toEqual({ status: "not_sent", reason: "attempt_consumed" });
    expect(calls.filter((call) => call.startsWith("POST"))).toHaveLength(1);
  }
});

test("one attempt cannot be submitted twice concurrently", async () => {
  const { attempt, request, calls } = harness();
  const [first, second] = await Promise.all([attempt.submit(request), attempt.submit(request)]);
  expect(first.status).toBe("confirmed");
  expect(second).toEqual({ status: "not_sent", reason: "attempt_consumed" });
  expect(calls.filter((call) => call.startsWith("POST"))).toHaveLength(1);
});

test("non-200, malformed or foreign receipts do not confer ownership", async () => {
  for (const makeResponse of [
    () => new Response("not JSON"), () => new Response(null, { status: 503 }),
    () => new Response(null, { status: 400 }),
    (info: Record<string, unknown>) => Response.json({ data: { ...info, id: "ses_other" } }),
    (info: Record<string, unknown>) => Response.json({ data: info, error: "ambiguous" }),
  ]) {
    const { attempt, request, calls } = harness((stage, info) => stage === "receipt" ? makeResponse(info) : undefined);
    expect(await attempt.submit(request)).toEqual({ status: "unknown", reason: "receipt_unconfirmed" });
    expect(calls.map((call) => call.split(" ")[0])).toEqual(["GET", "POST"]);
  }
});

test("a matching receipt cannot hide foreign scope, parent linkage, or a changed or partial transcript", async () => {
  const changes: Change[] = [
    (stage, info) => stage === "detail" ? Response.json({ data: { ...info, projectID: "foreign" } }) : undefined,
    (stage, info) => stage === "detail" ? Response.json({ data: { ...info, location: { directory: "/tmp/other" } } }) : undefined,
    (stage, info) => stage === "detail" ? Response.json({ data: { ...info, parentID: "ses_other" } }) : undefined,
    (stage, info, messages) => stage === "export" ? Response.json({ data: { info, messages: messages.slice(1) } }) : undefined,
    (stage, info, messages) => stage === "export" ? Response.json({ data: { info, messages: messages.slice().reverse() } }) : undefined,
    (stage, info, messages) => stage === "export" ? Response.json({ data: { info, messages: [messages[0], { ...messages[1], text: "changed" }, messages[2]] } }) : undefined,
    (stage) => stage === "export" ? new Response(null, { status: 404 }) : undefined,
  ];
  for (const change of changes) {
    const { attempt, request } = harness(change);
    expect(await attempt.submit(request)).toEqual({ status: "unknown", reason: "readback_unconfirmed" });
    expect(await attempt.submit(request)).toEqual({ status: "not_sent", reason: "attempt_consumed" });
  }
});
