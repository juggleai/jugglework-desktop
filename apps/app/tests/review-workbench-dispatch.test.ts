import { expect, mock, test } from "bun:test";
import type { ResolvedWorkspaceEndpoint } from "../src/app/lib/workspace-endpoint";

const listMcpConnections = mock(async () => [{ id: "github", credentialMode: "per_member", connectedForMe: true }]);
mock.module("../src/app/lib/den", () => ({
  createDenClient: () => ({ listMcpConnections }),
  readDenSettings: () => ({ baseUrl: "https://work.test", authToken: "host-only", activeOrgId: "org" }),
}));
mock.module("../src/app/lib/managed-provider-scope", () => ({ managedProviderEpoch: () => 0, managedProviderSwitchPending: () => false }));
const { createReviewWorkbenchDispatch } = await import("../src/react-app/domains/reviews/review-workbench-dispatch");

test("binds reviews and linked session navigation to the selected workspace and current grant", async () => {
  let appliedRevision = "rev-1";
  const revision = "a".repeat(40);
  const runId = "01234567-89ab-4def-8123-456789abcdef";
  const client = {
    getReviewConnection: async () => ({ state: "ready", connectionId: "github", action: { url: "host-only" } }),
    getJuggleWorkCloudMcpHealth: async () => ({ workspace: { id: "ws" }, desired: { token: { metadata: { organizationId: "org" } } },
      delivery: { state: "ready", desiredRevision: appliedRevision, appliedRevision } }),
    listReviews: async () => ({ source: { connectionId: "github" }, items: [{ id: "listed" }] }),
    getReviewRun: async () => ({ run: { reviewId: "listed", workspaceId: "hidden", sessionId: "review-task", fixSessionId: "fix-task" } }),
    getSession: mock(async (_workspace: string, id: string) => ({ item: { id } })),
    cancelReviewRun: mock(async () => ({ run: null })),
    publishReview: mock(async () => ({ ok: true })),
    startReviewRun: mock(async () => ({ run: null })),
    createReviewFix: mock(async () => ({ sessionId: "fix-task" })),
    listAutomationDependencies: async () => ({ models: [{ providerId: "fixture", modelId: "model" }] }),
  };
  const dispatch = createReviewWorkbenchDispatch({ endpoint: { client, workspaceId: "ws" } as unknown as ResolvedWorkspaceEndpoint,
    initialReviewId: null, signal: new AbortController().signal, assertCurrent: () => {}, verifyWorkspace: async () => {} });
  await expect(dispatch({ method: "openConnection" })).resolves.toEqual({ navigation: { type: "connect" } });
  expect((await dispatch({ method: "connection" })).result).not.toHaveProperty("action");
  await expect(dispatch({ method: "selectReview", reviewId: "listed" })).rejects.toThrow("outside the current Code Review scope");
  await dispatch({ method: "inbox" });
  await expect(dispatch({ method: "cancelRun", reviewId: "listed" })).rejects.toThrow("Select the pull request");
  expect(client.cancelReviewRun).not.toHaveBeenCalled();
  await dispatch({ method: "selectReview", reviewId: "listed" });
  const publishInput = { requestId: runId, expectedHeadRevision: revision, kind: "comment", body: "Fixture only" };
  await expect(dispatch({ method: "publish", reviewId: "listed", input: publishInput })).resolves.toEqual({ result: { ok: true } });
  expect(client.publishReview).toHaveBeenCalledWith("ws", "listed", publishInput);
  await expect(dispatch({ method: "publish", reviewId: "listed", input: { ...publishInput, expectedHeadRevision: "invalid" } })).rejects.toThrow();
  expect(client.publishReview).toHaveBeenCalledTimes(1);
  const startInput = { expectedHeadRevision: revision, model: { providerID: "fixture", modelID: "model" } };
  await dispatch({ method: "startRun", reviewId: "listed", input: startInput });
  expect(client.startReviewRun).toHaveBeenCalledWith("ws", "listed", startInput);
  const conversationInput = { expectedHeadRevision: revision, mode: "conversation" };
  await dispatch({ method: "startRun", reviewId: "listed", input: conversationInput });
  expect(client.startReviewRun).toHaveBeenCalledWith("ws", "listed", conversationInput);
  const fixInput = { runId, expectedHeadRevision: revision, findingIds: ["fixture-finding"] };
  await expect(dispatch({ method: "createFix", reviewId: "listed", input: fixInput })).resolves.toEqual({ result: { sessionId: "fix-task" } });
  expect(client.createReviewFix).toHaveBeenCalledWith("ws", "listed", fixInput);
  const open = (sessionId: string) => dispatch({ method: "openReviewSession", reviewId: "listed", input: { sessionId } });
  await expect(open("unlinked")).rejects.toThrow("not linked");
  await expect(dispatch({ method: "openReviewSession", reviewId: "listed", input: { sessionId: "review-task", workspaceId: "other" } })).rejects.toThrow();
  expect(client.getSession).not.toHaveBeenCalled();
  await expect(open("review-task")).resolves.toEqual({ navigation: { type: "session", sessionId: "review-task", workspaceId: "hidden" } });
  expect(client.getSession).toHaveBeenCalledWith("hidden", "review-task", { signal: expect.any(AbortSignal) });
  await expect(open("fix-task")).resolves.toEqual({ navigation: { type: "session", sessionId: "fix-task", workspaceId: "ws" } });
  expect(client.getSession).toHaveBeenCalledWith("ws", "fix-task", { signal: expect.any(AbortSignal) });
  appliedRevision = "rev-2";
  await expect(dispatch({ method: "cancelRun", reviewId: "listed" })).rejects.toThrow("GitHub access changed");
  expect(client.cancelReviewRun).not.toHaveBeenCalled();
});
