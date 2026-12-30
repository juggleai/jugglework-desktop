import { describe, expect, test } from "bun:test";
import { retryableGoalFailure, persistentSessionTokens, isUsageLimitError, latestAssistantError } from "./goal-usage-limit.js";

describe("goal usage limit detection", () => {
  test("hard account limits are recognised, transient rate limits are not", () => {
    expect(isUsageLimitError({ name: "APIError", data: { statusCode: 402, message: "Payment required" } })).toBe(true);
    expect(isUsageLimitError({ name: "APIError", data: { message: "You exceeded your current quota", statusCode: 429 } })).toBe(true);
    expect(isUsageLimitError({ name: "APIError", data: { code: "insufficient_points" } })).toBe(true);
    expect(isUsageLimitError({ name: "APIError", data: { message: "余额不足，请充值" } })).toBe(true);
    expect(isUsageLimitError({ name: "APIError", data: { message: "Too many requests", statusCode: 429 } })).toBe(false);
    expect(isUsageLimitError({ name: "ProviderAuthError", data: { message: "bad key" } })).toBe(false);
    expect(isUsageLimitError(null)).toBe(false);
    expect(isUsageLimitError("quota exceeded")).toBe(false);
  });

  test("reads the error of the newest assistant message only", () => {
    const messages = [
      { info: { role: "assistant", time: { created: 1 }, error: { name: "APIError", data: { statusCode: 402 } } } },
      { info: { role: "user", time: { created: 2 } } },
      { info: { role: "assistant", time: { created: 3 } } },
    ];
    expect(latestAssistantError(messages)).toBeNull();
    expect(isUsageLimitError(latestAssistantError([messages[0]]))).toBe(true);
    expect(latestAssistantError("nope")).toBeNull();
  });
});

test("session usage sums only in-window assistant messages and fails closed on missing history", () => {
  const entry = (created: number, tokens?: unknown) => ({ info: { role: "assistant", time: { created }, tokens } });
  expect(persistentSessionTokens([entry(1), entry(2, { total: 100 }), entry(3, {
    input: 3, output: 5, reasoning: 2, cache: { read: 1, write: 1 },
  })], 2)).toBe(112);
  expect(persistentSessionTokens([entry(2)], 2)).toBeNull();
  expect(persistentSessionTokens(Array(200).fill(entry(3, { total: 5 })), 2)).toBeNull();
});

test("only transient failures before tool activity are safe to retry", () => {
  const prompt = { parts: [{ metadata: { jugglework_goal: { goalId: "g" } } }], info: { role: "user", id: "u", time: { created: 100 } } };
  const reply = (data: object, parts: unknown[] = []) => ({ info: {
    role: "assistant", parentID: "u", time: { created: 101 }, error: { data },
  }, parts });
  for (const statusCode of [408, 429, 502, 503, 504]) {
    expect(retryableGoalFailure([prompt, reply({ statusCode })], 100, "g")).toBe(true);
  }
  for (const statusCode of [400, 401, 402, 403, 404]) {
    expect(retryableGoalFailure([prompt, reply({ statusCode, message: "ECONNRESET" })], 100, "g")).toBe(false);
  }
  expect(retryableGoalFailure([prompt, reply({ code: "ECONNRESET" })], 100, "g")).toBe(true);
  expect(retryableGoalFailure([prompt, reply({ statusCode: 429, code: "insufficient_quota" })], 100, "g")).toBe(false);
  expect(retryableGoalFailure([prompt, reply({ statusCode: 503 }, [{ type: "tool" }])], 100, "g")).toBe(false);
  expect(retryableGoalFailure([prompt, reply({ statusCode: 503 })], 110, "g")).toBe(false);
  expect(retryableGoalFailure([reply({ statusCode: 503 })], 100, "g")).toBe(false);
});
