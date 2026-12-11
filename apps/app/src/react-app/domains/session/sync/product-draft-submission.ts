import type { ComposerDraft, ComposerSubmissionOptions } from "@/app/types";
import { isVerifiedSessionRunId, JuggleWorkServerError, type JuggleWorkServerClient, type JuggleWorkSessionStartResult } from "@/app/lib/jugglework-server";
import { productSessionSyncReady, refreshProductSessionSync, watchProductSessionRun, type ProductSessionSyncBinding } from "./session-sync";
import { claimSessionSubmission } from "./submission-guard";

/** The main host supplies a product run adapter bound to the same workspace
 * and lifetime as the read client. A read capability alone never enables send. */
export type ProductDraftSubmission = {
  binding: ProductSessionSyncBinding;
  startRun: (sessionId: string, input: {
    origin: "local-renderer";
    startCommandCorrelationId: string;
    prompt: { parts: [{ type: "text"; text: string }] };
  }, signal: AbortSignal) => Promise<JuggleWorkSessionStartResult>;
};

export function bindProductDraftSubmission(
  binding: ProductSessionSyncBinding & { productClient: ProductSessionSyncBinding["productClient"] & Pick<JuggleWorkServerClient, "startSessionRun" | "getVerifiedSessionRun"> },
): ProductDraftSubmission {
  return {
    binding,
    startRun: (sessionId, body, signal) => binding.productClient.startSessionRun(binding.workspaceId, sessionId, body, { signal }),
  };
}

export function validateProductStartReceipt(response: unknown, workspaceId: string, sessionId: string, requestId: string) {
  const receipt = response as JuggleWorkSessionStartResult | null;
  if (receipt?.disposition !== "started" || receipt.run?.workspaceId !== workspaceId || receipt.run.sessionId !== sessionId ||
      receipt.run.startCommandCorrelationId !== requestId || receipt.run.origin !== "local-renderer" || receipt.run.status !== "starting" ||
      !isVerifiedSessionRunId(receipt.run.runId) || !Number.isSafeInteger(receipt.run.generation) || receipt.run.generation < 1) {
    throw new Error("Invalid product run receipt");
  }
  return receipt;
}

export async function submitProductDraft(input: {
  productSubmission: ProductDraftSubmission;
  draft: ComposerDraft;
  sessionId: string;
  submission?: ComposerSubmissionOptions;
  isCurrent: () => boolean;
}) {
  const { binding, startRun } = input.productSubmission;
  const { draft, sessionId, submission } = input;
  if (!input.isCurrent() || binding.hostSignal.aborted) return { outcome: "cancelled", reason: "context_changed" } as const;
  if (!productSessionSyncReady(binding, sessionId)) throw new Error("当前会话尚未确认可发送，请等待同步后重试。");

  const text = draft.parts.map((part) => part.type === "text" || part.type === "paste" ? part.text : "").join("");
  if (draft.mode !== "prompt" || draft.command || draft.attachments.length || draft.imageGeneration || draft.videoGeneration ||
      draft.cloudDocTurn?.activeDoc || draft.cloudDocTurn?.references.length || draft.parts.some((part) => part.type !== "text" && part.type !== "paste") ||
      /\[cloud-doc\b/.test(text) || submission?.delivery === "steer" || submission?.messageID || submission?.editHistory || submission?.intent || submission?.claimId) {
    throw new Error("当前 v2 运行时只支持直接发送纯文本消息。");
  }
  if (!text.trim() || text !== (draft.resolvedText ?? draft.text) || new TextEncoder().encode(text).length > 200_000) {
    throw new Error("当前 v2 运行时无法按原样发送这条消息。");
  }

  const release = claimSessionSubmission(binding.workspaceId, sessionId);
  try {
    const requestId = crypto.randomUUID();
    try {
      const response = await startRun(sessionId, {
        origin: "local-renderer", startCommandCorrelationId: requestId,
        prompt: { parts: [{ type: "text", text }] },
      }, binding.hostSignal);
      if (!input.isCurrent() || binding.hostSignal.aborted) return { outcome: "cancelled", reason: "context_changed" } as const;
      const receipt = validateProductStartReceipt(response, binding.workspaceId, sessionId, requestId);
      watchProductSessionRun(binding, { workspaceId: binding.workspaceId, sessionId, requestId, runId: receipt.run.runId, generation: receipt.run.generation });
    } catch (error) {
      if (!input.isCurrent() || binding.hostSignal.aborted) return { outcome: "cancelled", reason: "context_changed" } as const;
      // Only explicit rejections known to precede dispatch are safe to surface
      // as rejections. An ambiguous response never triggers another POST.
      if (error instanceof JuggleWorkServerError && (
        (error.status === 409 && ["session_busy", "request_conflict"].includes(error.code)) ||
        (error.status === 400 && error.code === "invalid_payload") || error.status === 401 || error.status === 403
      )) throw error;
      throw new Error(`发送结果待确认，请先打开原任务核对，再决定是否重试（请求 ID：${requestId}）`, { cause: error });
    } finally {
      refreshProductSessionSync(binding);
    }
    return { outcome: "sent", bypassed: true } as const;
  } finally {
    release();
  }
}
