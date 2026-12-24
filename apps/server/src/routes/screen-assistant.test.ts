import { expect, test } from "bun:test";
import { parseGuideRequest, parseGuideStep, planGuideStep } from "./screen-assistant.js";

const elements = [{ ref: "e1", role: "AXButton", label: "搜索" }];
const input = { goal: "怎么查询", mode: "guide" as const, elements, model: { providerID: "local", modelID: "example" } };

test("strict guide input rejects screenshots, field values and ambiguous refs", () => {
  expect(parseGuideRequest(input)).toEqual(input);
  for (const extra of [{ image: "png" }, { elements: [...elements, ...elements] }, { elements: [{ ...elements[0], value: "x" }] },
    { mode: "execute" }, { goal: "x".repeat(301) }, { model: { ...input.model, baseURL: "foo" } }]) {
    expect(() => parseGuideRequest({ ...input, ...extra })).toThrow();
  }
});
test("only plain answers, clarifying questions and existing refs are accepted", () => {
  for (const kind of ["ask", "answer"] as const) expect(parseGuideStep(JSON.stringify({ kind, text: "hello" }), elements).kind).toBe(kind);
  for (const output of [null, "not json", '{"kind":"point","ref":"e9"}', '{"kind":"point","ref":"e1","action":"click"}',
    '{"kind":"press","ref":"e1"}', '{"kind":"answer","text":"ok","tools":[]}']) {
    expect(() => parseGuideStep(output, elements)).toThrow();
  }
});
test("single-step inference round-trip over loopback with no tools or history", async () => {
  let body: any;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    body = await request.json();
    return Response.json({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: '{"kind":"point","ref":"e1"}' } }] });
  } });
  try {
    const signal = AbortSignal.timeout(3000);
    const result = await planGuideStep(parseGuideRequest(input), { protocol: "openai-completions",
      baseURL: server.url.origin, key: "test", modelId: "demo", upstreamModelId: "demo", headers: {}, provider: {}, model: {} }, signal, signal);
    expect(result).toEqual({ kind: "point", ref: "e1" });
    expect(body.tools).toBeUndefined();
    expect(body.messages).toHaveLength(2);
    expect(JSON.parse(body.messages[1].content)).toEqual({ goal: input.goal, mode: "guide", elements });
  } finally { server.stop(true); }
});
