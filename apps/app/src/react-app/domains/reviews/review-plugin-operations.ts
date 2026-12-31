import type { JuggleWorkServerClient } from "@/app/lib/jugglework-server";
import {
  reviewFixInputSchema, reviewMutationInputSchema, reviewPullRequestActionInputSchema,
  reviewRelationshipSchema, reviewTaskInputSchema,
} from "@jugglework/types/reviews";

type ReviewMethod = "getReviewConnection" | "listReviews" | "getReview" | "listReviewFiles" |
  "getReviewChecks" | "listReviewThreads" | "getReviewRun" | "startReviewRun" | "cancelReviewRun" |
  "publishReview" | "mutatePullRequest" | "createReviewFix";

function invalid(): never { throw new Error("INVALID_REVIEW_PLUGIN_REQUEST"); }

export function reviewPluginRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).some(key => !keys.includes(key))) invalid();
  return value as Record<string, unknown>;
}

export function reviewPluginText(value: unknown, max: number) {
  if (typeof value !== "string" || !value.length || value.length > max) invalid();
  return value;
}

const record = reviewPluginRecord;
const boundedText = reviewPluginText;

function pagination(value: Record<string, unknown>, max: number) {
  const cursor = value.cursor === undefined ? undefined : boundedText(value.cursor, 4096);
  const limit = value.limit;
  if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > max)) invalid();
  return { cursor, limit };
}

/** Host-only operation adapter. Transport must independently authenticate the guest instance. */
export function createReviewPluginOperations({ client, workspaceId, signal, authorize, authorizeReview, authorizeWrite, validateModel }: {
  client: Pick<JuggleWorkServerClient, ReviewMethod>;
  workspaceId: string;
  signal: AbortSignal;
  authorize: () => Promise<void>;
  authorizeReview?: (reviewId: string) => void;
  authorizeWrite?: (reviewId: string) => void;
  validateModel?: (input: ReturnType<typeof reviewTaskInputSchema.parse>) => Promise<ReturnType<typeof reviewTaskInputSchema.parse>>;
}) {
  function operation(request: unknown): () => Promise<unknown> {
    const call = record(request, ["method", "reviewId", "input"]);
    if (call.method === "connection" || call.method === "inbox") {
      if (call.reviewId !== undefined) invalid();
      if (call.method === "connection") {
        if (call.input !== undefined) invalid();
        return () => client.getReviewConnection(workspaceId, { signal });
      }
      const args = record(call.input ?? {}, ["cursor", "limit", "query", "relationship"]);
      const query = args.query === undefined || args.query === "" ? undefined : boundedText(args.query, 512);
      const relationship = reviewRelationshipSchema.optional().parse(args.relationship);
      const options = { ...pagination(args, 100), query, relationship };
      return () => client.listReviews(workspaceId, options, { signal });
    }
    const reviewId = boundedText(call.reviewId, 2048);
    authorizeReview?.(reviewId);
    const noInput = () => { if (call.input !== undefined) invalid(); };
    const write = <T>(perform: () => Promise<T>) => {
      authorizeWrite?.(reviewId);
      signal.throwIfAborted();
      return perform();
    };
    switch (call.method) {
      case "detail": noInput(); return () => client.getReview(workspaceId, reviewId, { signal });
      case "checks": noInput(); return () => client.getReviewChecks(workspaceId, reviewId, { signal });
      case "run": noInput(); return () => client.getReviewRun(workspaceId, reviewId, { signal });
      case "cancelRun": noInput(); return () => write(() => client.cancelReviewRun(workspaceId, reviewId));
      case "files": case "threads": {
        const options = pagination(record(call.input ?? {}, ["cursor", "limit"]), 100);
        return call.method === "files"
          ? () => client.listReviewFiles(workspaceId, reviewId, options, { signal })
          : () => client.listReviewThreads(workspaceId, reviewId, options, { signal });
      }
      case "publish": {
        const input = reviewMutationInputSchema.parse(call.input);
        return () => write(() => client.publishReview(workspaceId, reviewId, input));
      }
      case "pullRequestAction": {
        const input = reviewPullRequestActionInputSchema.parse(call.input);
        return () => write(() => client.mutatePullRequest(workspaceId, reviewId, input));
      }
      case "startRun": {
        const input = reviewTaskInputSchema.parse(call.input);
        return async () => {
          const scopedInput = validateModel ? await validateModel(input) : input;
          return write(() => client.startReviewRun(workspaceId, reviewId, scopedInput));
        };
      }
      case "createFix": {
        const input = reviewFixInputSchema.parse(call.input);
        return () => write(() => client.createReviewFix(workspaceId, reviewId, input));
      }
      default: return invalid();
    }
  }

  return async (request: unknown): Promise<unknown> => {
    signal.throwIfAborted();
    const execute = operation(request);
    await authorize();
    signal.throwIfAborted();
    const result = await execute();
    // Revocation cannot undo an already accepted mutation. Never retry it here.
    signal.throwIfAborted();
    await authorize();
    signal.throwIfAborted();
    return result;
  };
}
