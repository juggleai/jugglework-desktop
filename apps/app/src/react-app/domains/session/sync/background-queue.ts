import type { ResolvedWorkspaceEndpoint } from "@/app/lib/workspace-endpoint";
import { t } from "@/i18n";
import { useSessionActivityStore } from "../status/session-activity-store";
import { useComposerStateStore, type QueuedComposerDraft } from "../surface/composer-state-store";
import { releaseQueuedPreviews } from "../surface/queued-draft-cleanup";
import { isSessionSubmissionPreparing } from "./submission-guard";

export function ownsQueueHead(head: QueuedComposerDraft | undefined, routeId: string, endpoint: ResolvedWorkspaceEndpoint, contextKey: string) {
  if (!head || head.blockedReason || head.petBlockedReason) return false;
  if (head.petWorkspaceId) return head.petWorkspaceId === routeId;
  const origin = head.origin;
  return origin?.routeWorkspaceId === routeId && origin.workspaceId === endpoint.workspaceId &&
    origin.endpoint === endpoint.opencodeBaseUrl && origin.contextKey === contextKey;
}

type QueueHost = {
  endpoint: ResolvedWorkspaceEndpoint;
  eligible: (id: string, head: QueuedComposerDraft) => boolean;
  active?: (id: string, head: QueuedComposerDraft, runs: Set<string>) => boolean;
  send: (id: string, head: QueuedComposerDraft) => Promise<void>;
};

/** 每轮只处理读取运行状态前就存在的队首。查询失败保留原队列，提交失败则暂停。 */
export async function pollBackgroundQueue({ endpoint, eligible, active, send }: QueueHost) {
  const { client, workspaceId } = endpoint;
  const activity = (id: string) => useSessionActivityStore.getState().recordsByWorkspaceId[workspaceId]?.[id];
  const ready = (id: string, head: QueuedComposerDraft) => {
    const state = useComposerStateStore.getState();
    const record = activity(id);
    return state.queuedDrafts[id]?.[0] === head && !state.queueClaims[id] && !isSessionSubmissionPreparing(workspaceId, id) &&
      !record?.waitingPermissionIds.length && !record?.waitingQuestionIds.length && !record?.compacting && eligible(id, head);
  };
  const candidates = Object.entries(useComposerStateStore.getState().queuedDrafts).flatMap(([id, [head]]) =>
    head && ready(id, head) ? [{ id, head, generation: activity(id)?.runGeneration ?? 0 }] : []);
  if (!candidates.length) return;
  const runs = await client.listActiveSessionRuns(workspaceId).catch(() => null);
  if (!Array.isArray(runs?.items)) return;
  const running = new Set(runs.items.map(run => run.sessionId));
  await Promise.all(candidates.map(async ({ id, head, generation }) => {
    if (running.has(id) || active?.(id, head, running) || !ready(id, head)) return;
    const snapshot = await client.getSessionSnapshot(workspaceId, id, { limit: 1 }).catch(() => null);
    const item = snapshot?.item;
    if (item?.session?.id !== id || !item.session.time || item.session.time.archived || item.status?.type !== "idle" ||
        (head.petWorkspaceId && item.session.parentID) || (activity(id)?.runGeneration ?? 0) !== generation || !ready(id, head)) return;

    const store = useComposerStateStore.getState();
    if (!store.claimQueue(id, head.id)) return;
    const refs = head.draft.parts.flatMap(part => part.type === "office-selection" ? part.references.map(ref => ref.referenceId) : []);
    const releaseOffice = store.holdOfficeSubmission(id, refs);
    try {
      if (!store.removeQueuedDraft(id, head.id)) return;
      await send(id, head);
    } catch (error) {
      if (useComposerStateStore.getState().queueClaims[id] === head.id) {
        const reason = t("composer.queued_send_failed");
        store.restoreQueuedDraft(id, head.petWorkspaceId
          ? { ...head, petBlockedReason: error instanceof Error ? error.message : reason }
          : { ...head, blockedReason: reason });
      }
    } finally {
      store.releaseQueue(id, head.id);
      const ids = releaseOffice();
      if (ids.length) void client.releaseOfficeSelections(workspaceId, id, ids).catch(() => {});
      releaseQueuedPreviews([head]);
    }
  }));
}
