import type { ComposerDraft, ComposerSubmissionOptions } from "@/app/types";
import type { CloudMcpSubmissionResult } from "../../connections/cloud-mcp-submit-readiness";
import { submitSessionDraft, type SessionDraftSubmissionInput } from "./draft-submission";
import { useComposerStateStore } from "../surface/composer-state-store";
import { t } from "@/i18n";

type LegacySubmission = Extract<SessionDraftSubmissionInput, { client: unknown }>;
type ProductSubmission = Exclude<SessionDraftSubmissionInput, LegacySubmission>;
type SenderHost = {
  sessionId: string;
  canSubmit: () => boolean;
} & (
  | (Omit<LegacySubmission, "draft" | "sessionId" | "submission" | "isCurrent" | "validateGeneration"> & {
    captureContext: (sessionId: string) => { isCurrent: () => boolean; validateGeneration: (draft: ComposerDraft) => boolean; prepare?: LegacySubmission["prepare"] };
  })
  | (Pick<ProductSubmission, "productSubmission" | "hostKind"> & {
    captureContext: (sessionId: string) => { isCurrent: () => boolean };
  })
);

/** 两个入口共用发送装配；每次提交固定宿主上下文并走同一 admission/parts/错误链路。 */
export function createSessionDraftSender(host: SenderHost) {
  const { canSubmit } = host;
  return async (draft: ComposerDraft, sessionId: string, submission: ComposerSubmissionOptions = { delivery: "start" }): Promise<CloudMcpSubmissionResult> => {
    const targetSessionId = sessionId.trim() || host.sessionId;
    if (!targetSessionId || !canSubmit()) return { outcome: "cancelled", reason: "context_changed" };
    if (host.hostKind === "file" && targetSessionId !== host.sessionId) throw new Error(t("file_window.operation_unavailable"));
    const request = (isCurrent: () => boolean) => ({
      draft, sessionId: targetSessionId, submission,
      isCurrent: () => canSubmit() && isCurrent() &&
        (submission.claimId === undefined || useComposerStateStore.getState().queueClaims[targetSessionId] === submission.claimId),
    });
    if (host.productSubmission) return submitSessionDraft({ ...request(host.captureContext(targetSessionId).isCurrent), productSubmission: host.productSubmission });
    const { canSubmit: _canSubmit, captureContext, ...submissionHost } = host;
    const context = captureContext(targetSessionId);
    return submitSessionDraft({
      ...submissionHost, ...request(context.isCurrent),
      prepare: context.prepare ?? host.prepare,
      validateGeneration: () => context.validateGeneration(draft),
    });
  };
}
