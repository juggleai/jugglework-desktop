import { createDenClient, readDenSettings } from "@/app/lib/den";
import { managedProviderEpoch, managedProviderSwitchPending } from "@/app/lib/managed-provider-scope";
import type { ResolvedWorkspaceEndpoint } from "@/app/lib/workspace-endpoint";
import type { ReviewConnectionStatus, ReviewListResponse, ReviewRun, ReviewTaskInput } from "@jugglework/types/reviews";
import { resolveOrgMcpConnectionCardState } from "../connections/use-org-mcp-connections";
import { createReviewPluginOperations, reviewPluginRecord, reviewPluginText } from "./review-plugin-operations";

export class ReviewWorkbenchError extends Error {}
export class ReviewWorkbenchRevokedError extends ReviewWorkbenchError {}

type Navigation = { type: "connect" } | { type: "session"; sessionId: string; workspaceId: string };

function linkedReviewSessionWorkspace(run: ReviewRun, sourceWorkspaceId: string, sessionId: string) {
  const targets = new Set<string>();
  for (const entry of [run, ...(run.history ?? [])]) {
    if (entry.sessionId === sessionId && entry.workspaceId) targets.add(entry.workspaceId);
    if (entry.fixSessionId === sessionId || entry.fixTasks?.some(task => task.sessionId === sessionId)) targets.add(sourceWorkspaceId);
  }
  return targets.size === 1 ? targets.values().next().value : undefined;
}

/** Keep workspace IDs, credentials and navigation targets under host control. */
export function createReviewWorkbenchDispatch({ endpoint, initialReviewId, signal, assertCurrent, verifyWorkspace }: {
  endpoint: ResolvedWorkspaceEndpoint;
  initialReviewId: string | null;
  signal: AbortSignal;
  assertCurrent: () => void;
  verifyWorkspace: () => Promise<void>;
}) {
  const { workspaceId, client } = endpoint;
  const settings = readDenSettings();
  const orgId = settings.activeOrgId;
  const den = createDenClient({ baseUrl: settings.baseUrl, token: settings.authToken });
  let selectedReviewId = initialReviewId;
  let connectionId: string | undefined;
  let credentialRevision: string | undefined;
  const reviewIds = new Set<string>(initialReviewId ? [initialReviewId] : []);

  const assertScope = () => {
    signal.throwIfAborted();
    assertCurrent();
  };

  async function checkWorkspace() {
    assertScope();
    await verifyWorkspace();
    assertScope();
  }

  // Share only concurrent checks. A subsequent request (or the post-operation
  // check) must not rely on an earlier positive decision.
  let checking: Promise<ReviewConnectionStatus> | undefined;
  function checkConnection() {
    return checking ??= (async (): Promise<ReviewConnectionStatus> => {
      await checkWorkspace();
      if (!settings.authToken || !orgId) return { schemaVersion: 1, provider: "github", state: "not_connected" };
      const connection = await client.getReviewConnection(workspaceId, { signal });
      assertScope();
      if (connectionId && (connection.state !== "ready" || connection.connectionId !== connectionId)) {
        throw new ReviewWorkbenchRevokedError("GitHub access changed. Retry Code Review to continue.");
      }
      if (connection.state !== "ready") {
        // No setup URLs or machine-derived error details cross into the guest.
        return { schemaVersion: 1, provider: "github", state: connection.state };
      }
      const [health, grants] = await Promise.all([
        client.getJuggleWorkCloudMcpHealth(workspaceId), den.listMcpConnections(orgId, "usable"),
      ]);
      assertScope();
      const granted = grants.find(grant => grant.id === connection.connectionId);
      if (health.workspace.id !== workspaceId || health.desired.token.metadata.organizationId !== orgId ||
          health.delivery.state !== "ready" || !health.delivery.desiredRevision ||
          health.delivery.appliedRevision !== health.delivery.desiredRevision ||
          !connection.connectionId || !granted || !resolveOrgMcpConnectionCardState(granted).connected) {
        const message = "GitHub access could not be verified for this workspace and organization. Check Settings > Connect, then retry.";
        throw connectionId ? new ReviewWorkbenchRevokedError(message) : new ReviewWorkbenchError(message);
      }
      if (credentialRevision && credentialRevision !== health.delivery.appliedRevision) {
        throw new ReviewWorkbenchRevokedError("GitHub access changed. Retry Code Review to continue.");
      }
      connectionId = connection.connectionId;
      credentialRevision = health.delivery.appliedRevision;
      return {
        schemaVersion: 1, provider: "github", state: "ready", connectionId,
        connectionName: connection.connectionName, accountLogin: connection.accountLogin,
        accountAvatarUrl: connection.accountAvatarUrl, operations: connection.operations,
      };
    })().finally(() => { checking = undefined; });
  }

  async function authorize() {
    if ((await checkConnection()).state !== "ready") {
      throw new ReviewWorkbenchError("GitHub is not ready for this workspace. Check Settings > Connect.");
    }
    assertScope();
  }

  function authorizeReview(reviewId: string) {
    if (!reviewIds.has(reviewId)) throw new ReviewWorkbenchError("This pull request is outside the current Code Review scope. Refresh the inbox or open its review route.");
  }

  async function models(epoch = managedProviderEpoch()) {
    const { models } = await client.listAutomationDependencies(workspaceId);
    assertScope();
    if (managedProviderSwitchPending() || managedProviderEpoch() !== epoch) {
      throw new ReviewWorkbenchError("AI model access is changing. Retry after the account or model switch finishes.");
    }
    return models.map(({ providerId, providerName, modelId, modelName, variants }) => ({ providerId, providerName, modelId, modelName, variants }));
  }

  async function validateModel(input: ReviewTaskInput) {
    const epoch = managedProviderEpoch();
    if (input.model && !(await models(epoch)).some(model => model.providerId === input.model?.providerID && model.modelId === input.model?.modelID)) {
      throw new ReviewWorkbenchError("That AI model is not available in this workspace. Choose another model.");
    }
    await authorize();
    if (managedProviderSwitchPending() || managedProviderEpoch() !== epoch) {
      throw new ReviewWorkbenchError("AI model access is changing. Retry after the account or model switch finishes.");
    }
    return input;
  }

  const execute = createReviewPluginOperations({ client, workspaceId, signal, authorize, authorizeReview, validateModel,
    authorizeWrite: reviewId => {
      if (selectedReviewId !== reviewId) throw new ReviewWorkbenchError("Select the pull request before taking review actions.");
    },
  });

  return async (request: unknown): Promise<{ result?: unknown; navigation?: Navigation }> => {
    assertScope();
    const call = reviewPluginRecord(request, ["method", "reviewId", "input"]);
    if (call.method === "connection" || call.method === "openConnection" || call.method === "models") {
      if (call.reviewId !== undefined || call.input !== undefined) throw new ReviewWorkbenchError("Invalid Code Review request.");
      if (call.method === "connection") return { result: await checkConnection() };
      if (call.method === "openConnection") {
        await checkWorkspace();
        return { navigation: { type: "connect" } };
      }
      await authorize();
      const epoch = managedProviderEpoch();
      const available = await models(epoch);
      await authorize();
      if (managedProviderSwitchPending() || managedProviderEpoch() !== epoch) {
        throw new ReviewWorkbenchError("AI model access is changing. Retry after the account or model switch finishes.");
      }
      return { result: { models: available, agents: [], skills: [] } };
    }

    if (call.method === "selectReview") {
      if (call.input !== undefined) throw new ReviewWorkbenchError("Invalid Code Review selection.");
      const reviewId = call.reviewId === null ? null : reviewPluginText(call.reviewId, 2048);
      if (reviewId) authorizeReview(reviewId);
      await authorize();
      selectedReviewId = reviewId;
      return {};
    }
    if (call.method === "openReviewSession") {
      const reviewId = reviewPluginText(call.reviewId, 2048);
      const sessionId = reviewPluginText(reviewPluginRecord(call.input, ["sessionId"]).sessionId, 256);
      authorizeReview(reviewId);
      if (selectedReviewId !== reviewId) throw new ReviewWorkbenchError("Select the review associated with this task first.");
      await authorize();
      const { run } = await client.getReviewRun(workspaceId, reviewId, { signal });
      const targetWorkspaceId = run?.reviewId === reviewId ? linkedReviewSessionWorkspace(run, workspaceId, sessionId) : undefined;
      if (!targetWorkspaceId) throw new ReviewWorkbenchError("This task is not linked to the selected review.");
      const { item } = await client.getSession(targetWorkspaceId, sessionId, { signal });
      await authorize();
      if (item.id !== sessionId || selectedReviewId !== reviewId) throw new ReviewWorkbenchError("The linked review task is no longer available.");
      return { navigation: { type: "session", sessionId, workspaceId: targetWorkspaceId } };
    }

    const result = await execute(request);
    if (call.method === "inbox") {
      const page = result as ReviewListResponse;
      if (page.source.connectionId !== connectionId) throw new ReviewWorkbenchRevokedError("GitHub access changed. Retry Code Review to continue.");
      for (const item of page.items) reviewIds.add(item.id);
    }
    return { result };
  };
}
