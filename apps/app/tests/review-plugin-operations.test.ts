import { expect, mock, test } from "bun:test";
import { createReviewPluginOperations } from "../src/react-app/domains/reviews/review-plugin-operations";

function setup() {
  const controller = new AbortController();
  const client = {
    getReviewConnection: mock(), listReviews: mock(async () => ({ items: [] })), getReview: mock(),
    listReviewFiles: mock(), getReviewChecks: mock(), listReviewThreads: mock(), getReviewRun: mock(),
    startReviewRun: mock(), cancelReviewRun: mock(), publishReview: mock(async () => ({ ok: true as const })),
    mutatePullRequest: mock(), createReviewFix: mock(),
  };
  const authorize = mock(async () => {});
  const execute = createReviewPluginOperations({ client: client as unknown as Parameters<typeof createReviewPluginOperations>[0]["client"], workspaceId: "bound-workspace", signal: controller.signal, authorize });
  return { execute, client, authorize, controller };
}

test("review operations use only the host-bound workspace and reject unknown operations", async () => {
  const { execute, client, controller } = setup();
  await expect(execute({ method: "inbox", input: { query: "demo", limit: 30 } })).resolves.toEqual({ items: [] });
  expect(client.listReviews).toHaveBeenCalledWith("bound-workspace", { query: "demo", limit: 30 }, { signal: controller.signal });
  await expect(execute({ method: "inbox", workspaceId: "other" })).rejects.toThrow("INVALID_REVIEW_PLUGIN_REQUEST");
  await expect(execute({ method: "fetch", reviewId: "r1" })).rejects.toThrow("INVALID_REVIEW_PLUGIN_REQUEST");
  expect(client.listReviews).toHaveBeenCalledTimes(1);
});

test("review writes require validated input and a current context", async () => {
  const { execute, client, authorize } = setup();
  const input = { requestId: "140a6047-7362-4e98-8cb8-0164df4f278e", expectedHeadRevision: "a".repeat(40), kind: "comment", body: "review note" };
  await expect(execute({ method: "publish", reviewId: "r1", input: { ...input, expectedHeadRevision: "bad" } })).rejects.toThrow();
  authorize.mockRejectedValueOnce(new Error("policy denied"));
  await expect(execute({ method: "publish", reviewId: "r1", input })).rejects.toThrow("policy denied");
  expect(client.publishReview).not.toHaveBeenCalled();
  await expect(execute({ method: "publish", reviewId: "r1", input })).resolves.toEqual({ ok: true });
  expect(client.publishReview).toHaveBeenCalledTimes(1);
  expect(client.publishReview).toHaveBeenCalledWith("bound-workspace", "r1", input);
});

test("revocation discards the in-flight result without repeating the operation", async () => {
  const { execute, client, controller } = setup();
  client.listReviews.mockImplementationOnce(async () => {
    controller.abort(new Error("context revoked"));
    return { items: [] };
  });
  await expect(execute({ method: "inbox" })).rejects.toThrow("context revoked");
  await expect(execute({ method: "inbox" })).rejects.toThrow("context revoked");
  expect(client.listReviews).toHaveBeenCalledTimes(1);
});
