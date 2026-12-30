/**
 * Detects an account-level usage limit (quota, plan, balance, points) in the
 * error an engine run ended with. Mirrors the hard-limit signatures the
 * renderer classifies in `provider-limit-classify.ts`; transient rate limits
 * (429 "too many requests") are deliberately not matched because they retry.
 */
const CODE_TOKENS = [
  "insufficient_quota",
  "usage_limit_reached",
  "usage_limit_exceeded",
  "quota_exceeded",
  "billing_hard_limit_reached",
  "payment_required",
  "insufficient_points",
];

const TEXT_PHRASES = [
  "usage limit",
  "exceeded your current quota",
  "quota exceeded",
  "exceeded your quota",
  "quota has been exhausted",
  "plan limit",
  "spending limit",
  "hard limit",
  "insufficient credit",
  "insufficient balance",
  "out of credits",
  "out of credit",
  "does not have enough available points",
  "account balance",
  "arrears",
  "欠费",
  "余额不足",
  "配额不足",
  "额度不足",
  "额度已用完",
  "用量已达上限",
  "积分不足",
  "积分耗尽",
];

function lower(value: unknown): string {
  return typeof value === "string" ? value.toLowerCase() : "";
}

export function isUsageLimitError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as Record<string, unknown>;
  const data = (record.data && typeof record.data === "object" ? record.data : {}) as Record<string, unknown>;
  if (data.statusCode === 402 || data.status === 402) return true;
  const identity = [record.name, record.code, data.code, data.errorCode].map(lower).join("\n");
  if (CODE_TOKENS.some((token) => identity.includes(token))) return true;
  const text = [record.message, data.message, data.responseBody, data.body].map(lower).join("\n");
  return TEXT_PHRASES.some((phrase) => text.includes(phrase));
}

/** The error of the newest assistant message, if that message failed. */
export function latestAssistantError(messages: unknown): unknown {
  if (!Array.isArray(messages)) return null;
  const assistants = messages
    .filter((message) => message?.info?.role === "assistant")
    .sort((a, b) => (a.info.time?.created ?? 0) - (b.info.time?.created ?? 0));
  return assistants.at(-1)?.info?.error ?? null;
}

// Bound history reads. If the window is incomplete, require user review.
export function persistentSessionTokens(messages: unknown, since: number): number | null {
  if (!Array.isArray(messages)) return null;
  let oldest = Infinity;
  let sum = 0;
  let verifiedFailure = false;
  for (const entry of messages) {
    const info = entry?.info;
    const created = info?.time?.created;
    if (!Number.isFinite(created)) return null;
    oldest = Math.min(oldest, created);
    if (created < since || info.role !== "assistant") continue;
    const usage = info.tokens;
    if (!usage) return null;
    const total = usage.total ?? (usage.input + usage.output + (usage.reasoning ?? 0)
      + (usage.cache?.read ?? 0) + (usage.cache?.write ?? 0));
    if (!Number.isSafeInteger(total) || total < 0) return null;
    if (total === 0 && info.error) verifiedFailure = true;
    sum += total;
  }
  return (sum > 0 || verifiedFailure) && (messages.length < 200 || oldest < since) ? sum : null;
}

/** Only retry a clean first model failure. An incomplete transcript or any tool
 * invocation leaves the outcome uncertain and requires an explicit Continue. */
export function retryableGoalFailure(messages: unknown, startedAt: number, goalId: string): boolean {
  if (!Array.isArray(messages) || !Number.isFinite(startedAt)) return false;
  const last = messages.at(-1);
  const info = last?.info;
  const error = info?.error;
  if (info?.role !== "assistant" || !(info.time?.created >= startedAt) || !error || isUsageLimitError(error)) return false;
  const request = messages.at(-2);
  if (!Array.isArray(request?.parts) || !request.parts.some((part: any) => part?.metadata?.jugglework_goal?.goalId === goalId)) return false;
  const prompt = request.info;
  if (prompt?.role !== "user" || !(prompt.time?.created >= startedAt) || !prompt.id || info.parentID !== prompt.id) return false;
  if (!Array.isArray(last.parts) || last.parts.some((part: any) =>
    !["step-start", "step-finish", "reasoning"].includes(part?.type))) return false;
  const status = error.data?.statusCode ?? error.data?.status ?? error.status;
  if (status != null) return [408, 429, 502, 503, 504].includes(Number(status));
  const detail = [error.code, error.data?.code, error.message, error.data?.message].join(" ");
  return /\b(ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|ECONNREFUSED|UND_ERR_CONNECT_TIMEOUT)\b/i.test(detail);
}
