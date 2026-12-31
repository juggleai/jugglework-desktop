import { captureCloudDocTurn } from "@/app/lib/cloud-doc-turn";
import { managedProviderConfirmationCurrent, managedProviderEpoch } from "@/app/lib/managed-provider-scope";
import { isManagedProvider } from "@jugglework/types/provider-credentials";
import type { Client, ComposerDraft, ComposerSubmissionOptions, ModelRef } from "@/app/types";
import type { JuggleWorkServerClient } from "@/app/lib/jugglework-server";
import type { ResolvedWorkspaceEndpoint } from "@/app/lib/workspace-endpoint";
import type { CloudMcpSubmitReadiness } from "../../connections/use-cloud-mcp-submit-readiness";
import type { CloudMcpSubmissionResult } from "../../connections/cloud-mcp-submit-readiness";
import { compactSession, isCompactSessionCommand, shellInSession } from "@/app/lib/opencode-session";
import { isNewSessionCommand } from "../surface/composer/slash-command";
import { needsCloudPreflight } from "../surface/composer/capability-tags";
import { officeSubmissionFromDraft } from "../surface/composer/office-selection-draft";
import { useComposerStateStore } from "../surface/composer-state-store";
import { mergeImageGenerationSystemContext } from "../surface/composer/image-generation";
import { mergeVideoGenerationSystemContext } from "../surface/composer/video-generation";
import { buildJuggleWorkEnvSystemContext } from "./env-context";
import { submitImageDraft } from "./image-submission";
import { draftToParts } from "./draft-parts";
import { claimSessionSubmission } from "./submission-guard";
import { detectResponseLanguage } from "./response-language";
import { readSessionAgentChoice } from "@/react-app/kernel/session-agent-store";
import { currentLocale, t } from "@/i18n";
import { captureAnalyticsEvent, markTaskRunStart } from "@/app/lib/analytics";
import { trackSessionActive, trackTaskStarted } from "@/app/lib/den-telemetry";
import { readWorkspaceProjectDimension } from "@/react-app/shell/session-memory";
import { clearSessionTodos } from "./session-sync";
import { liveNativeActionScope } from "../../native-actions/native-actions-responder";
import { submitProductDraft, type ProductDraftSubmission } from "./product-draft-submission";

export type SessionDraftSubmissionInput = {
  draft: ComposerDraft; sessionId: string; submission?: ComposerSubmissionOptions;
  isCurrent: () => boolean;
} & (LegacyDraftSubmissionInput | {
  productSubmission: ProductDraftSubmission;
  hostKind?: "main";
});

type LegacyDraftSubmissionInput = {
  productSubmission?: never;
  workspaceId: string; workspaceRoot: string;
  client: Client; host: JuggleWorkServerClient; endpoint: ResolvedWorkspaceEndpoint | null;
  runtimeKey?: string; workspaceType?: string;
  /** 目标项目的模型可用性、Connect恢复及插件准备。 */
  prepare: () => Promise<{ model: ModelRef | null; variant: string | null } | CloudMcpSubmissionResult>;
  cloudSubmit: CloudMcpSubmitReadiness["submit"];
  validateGeneration: () => boolean;
  /** 受限宿主仅允许普通立即发送，不触发未桥接的后台或命令操作。 */
  hostKind?: "main" | "file";
  agent?: string | null;
  systemContext?: string;
};

/** POST发出后的传输中断无法证明服务端未接收；保留待确认状态，避免用户重复提交。 */
function isUnconfirmedSubmissionError(error: unknown) {
  const value = error && typeof error === "object" ? error as { name?: unknown; message?: unknown; code?: unknown; status?: unknown; cause?: unknown } : undefined;
  const cause = value?.cause && typeof value.cause === "object" ? value.cause as { message?: unknown; code?: unknown } : undefined;
  const details = [typeof error === "string" ? error : undefined, value?.name, value?.message, value?.code, cause?.message, cause?.code].filter((part) => typeof part === "string").join(" ");
  return (typeof value?.status === "number" && value.status >= 500) ||
    /timeout|timed out|network|fetch failed|failed to fetch|load failed|AbortError|ECONN|EPIPE|ENET|EHOST|UND_ERR_|net::ERR_|status[ :=]+5\d\d/i.test(details);
}

/** 提取状态码与原因供「待确认」提示附带，便于定位；单行截断，避免长响应体撑满提示。 */
function describeUnconfirmedCause(error: unknown) {
  const value = error && typeof error === "object" ? error as { name?: unknown; message?: unknown; code?: unknown; status?: unknown; cause?: unknown } : undefined;
  const cause = value?.cause && typeof value.cause === "object" ? value.cause as { message?: unknown; code?: unknown } : undefined;
  const pick = (part: unknown) => typeof part === "string" && part.trim() ? part.trim() : undefined;
  const parts = [
    typeof value?.status === "number" ? `HTTP ${value.status}` : undefined,
    pick(value?.code), pick(typeof error === "string" ? error : value?.message), pick(cause?.code), pick(cause?.message),
  ].filter((part, index, all): part is string => Boolean(part) && all.indexOf(part) === index);
  const text = parts.join(" ").replace(/\s+/g, " ");
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

/** 主输入栏与后台队列共用完整提交链路；异步准备期间目标项目和原会话固定。 */
export async function submitSessionDraft(input: SessionDraftSubmissionInput) {
  if (input.productSubmission) return submitProductDraft(input);
  const { draft, sessionId, workspaceId, client, host } = input;
  const scopeEpoch = managedProviderEpoch();
  // TIPS: 兼容旧队列时只恢复显式标签，不能借用发送时才打开的文档。
  const cloudDocTurn = draft.cloudDocTurn ?? captureCloudDocTurn(sessionId, draft.text, false);
  const submission = input.submission ?? { delivery: "start" };
  if (input.hostKind === "file" && draft.parts.some((part) => part.type === "file" || part.type === "agent" || part.type === "app")) {
    throw new Error(t("file_window.mentions_unavailable"));
  }
  if (input.hostKind === "file" && (submission.delivery !== "start" || draft.mode === "shell" || draft.command || draft.imageGeneration || draft.videoGeneration || draft.attachments.length || draft.parts.some((part) => part.type === "capability" || part.type === "skill"))) {
    throw new Error(t("file_window.operation_unavailable"));
  }
  const release = claimSessionSubmission(input.endpoint?.workspaceId ?? workspaceId, sessionId);
  let finishOffice: () => string[] = () => [];
  try {
    const text = (draft.resolvedText ?? draft.text).trim();
    if (!input.isCurrent() || (!text && !draft.attachments.length)) return { outcome: "cancelled", reason: "context_changed" } as const;
    if (isNewSessionCommand(draft.command)) throw new Error("/new must be handled by the session interface.");
    if (submission.delivery === "steer" && (draft.mode !== "prompt" || draft.command)) throw new Error("Commands and shell tasks cannot steer an active task.");
    const office = officeSubmissionFromDraft(draft);
    if (office.officeInstructions?.length && (draft.mode !== "prompt" || draft.command)) throw new Error("选区修改要求请作为普通消息发送");
    // TIPS: 后台队列同样持有并验证Office引用；预检失败保留完整草稿，不降级成纯文本。
    finishOffice = useComposerStateStore.getState().holdOfficeSubmission(sessionId, office.officeSelectionRefs ?? []);
    if (office.officeSelectionRefs?.length) await host.validateOfficeSelections(input.endpoint?.workspaceId ?? workspaceId, sessionId, office.officeSelectionRefs);
    if (draft.imageGeneration?.sessionImageJobs) {
      if (submission.delivery === "steer" || submission.editHistory || !input.endpoint) throw new Error(t("image.prompt"));
      const endpoint = input.endpoint;
      const available = () => input.isCurrent() && input.validateGeneration() &&
        (!draft.imageGeneration?.managedScope || managedProviderConfirmationCurrent(scopeEpoch));
      return await input.cloudSubmit({
        skipGate: true, sessionId, validateBeforeSend: available,
        send: () => submitImageDraft(draft, endpoint.client, endpoint.workspaceId, sessionId, available),
      });
    }
    if (draft.imageGeneration && draft.attachments.length) throw new Error(t("image.incompatible"));
    const prepared = await input.prepare();
    if ("outcome" in prepared) return prepared;
    const { model, variant } = prepared;
    if (!input.isCurrent()) return { outcome: "cancelled", reason: "context_changed" } as const;
    const compact = isCompactSessionCommand(draft.command);
    if (compact && !model) throw new Error("Choose a model before compacting this session.");
    const usesManagedModel = Boolean(draft.imageGeneration?.managedScope || draft.videoGeneration?.managedScope ||
      [draft.mode === "shell" ? null : model, draft.imageGeneration?.model, draft.videoGeneration?.model]
        .some((ref) => ref && isManagedProvider(ref.providerID)));
    const canDispatch = () => input.isCurrent() && input.validateGeneration()
      && (!usesManagedModel || managedProviderConfirmationCurrent(scopeEpoch));
    return await input.cloudSubmit({
      skipGate: !draft.parts.some((part) => part.type === "capability" && needsCloudPreflight(part.kind, part.name)),
      sessionId, providerModel: model ? { provider: model.providerID, model: model.modelID } : undefined,
      validateBeforeSend: canDispatch,
      send: async () => {
        let parts: Awaited<ReturnType<typeof draftToParts>> = [];
        let system: string | undefined;
        if (draft.mode !== "shell" && !compact && !draft.command) {
          parts = await draftToParts(draft, input.workspaceRoot, sessionId, input.endpoint);
          if (submission.delivery !== "steer" && submission.syntheticText) {
            parts.push({ type: "text", text: submission.syntheticText, synthetic: true });
          }
          system = mergeVideoGenerationSystemContext(draft, mergeImageGenerationSystemContext(draft,
            input.hostKind === "file" ? undefined : await buildJuggleWorkEnvSystemContext(host, { cacheKey: sessionId, runtimeKey: input.runtimeKey })));
          system = [system, input.systemContext].filter(Boolean).join("\n\n") || undefined;
        }
        // TIPS: 文件上传或环境准备期间供应商可能变化，紧邻POST再次检查，避免发送已失效的生成模型。
        if (!canDispatch()) return false;
        // Only reset after all gates pass, immediately before submission.
        // Steer/compact continue the existing task and retain its plan.
        if (submission.delivery !== "steer" && !compact) {
          clearSessionTodos(input.endpoint?.workspaceId ?? workspaceId, sessionId);
        }
        captureAnalyticsEvent("task_message_sent", { mode: draft.mode ?? "prompt", delivery: submission.delivery ?? "start", is_command: Boolean(draft.command), attachment_count: draft.attachments.length, text_length: text.length, workspace_type: input.workspaceType ?? "unknown", provider_id: model?.providerID ?? null, model_id: model?.modelID ?? null });
        if (input.hostKind !== "file") {
          const dimension = readWorkspaceProjectDimension(workspaceId);
          const dimensions = dimension ? [{ type: "project", label: dimension.label }] : undefined;
          trackSessionActive(sessionId, dimensions);
          if (submission.delivery !== "steer") { markTaskRunStart(sessionId); trackTaskStarted(sessionId, dimensions); }
        }
        try {
          if (draft.mode === "shell") { await shellInSession(client, sessionId, text); return; }
          if (compact && model) { await compactSession(client, sessionId, model, { directory: input.workspaceRoot || undefined, variant: variant ?? undefined }); return; }
          if (draft.command) {
            const result = await client.session.command({ sessionID: sessionId, command: draft.command.name, arguments: draft.command.arguments });
            if (result.error) throw result.error;
            return;
          }
          const request = {
            ...(submission.delivery !== "steer" && submission.editHistory ? { juggleworkEditHistory: submission.editHistory } : {}),
            sessionID: sessionId, parts, juggleworkOfficeSelections: office, juggleworkCloudDocTurn: cloudDocTurn,
            juggleworkNativeActionScope: liveNativeActionScope(),
            ...(submission.delivery !== "steer" && submission.messageID ? { messageID: submission.messageID } : {}),
            juggleworkDetectedResponseLanguage: detectResponseLanguage(draft) ?? undefined,
            juggleworkDefaultResponseLanguage: currentLocale() === "zh" ? "zh" as const : "en" as const,
            model: model ?? undefined, variant: variant ?? undefined,
            agent: (input.agent !== undefined ? input.agent : readSessionAgentChoice(workspaceId, sessionId)) ?? undefined,
            ...(system ? { system } : {}),
            ...(submission.delivery === "steer" ? { juggleworkDelivery: "steer" as const, juggleworkAdmissionId: submission.admissionId } : {}),
          };
          const result = await client.session.promptAsync(request);
          if (result.error) throw result.error;
        } catch (error) {
          const message = error instanceof Error ? error.message : typeof error === "string" ? error : JSON.stringify(error);
          if (isUnconfirmedSubmissionError(error)) {
            // TIPS: 保留固定前缀，桌面宠物主进程按「结果待确认」识别未知状态；原始原因仅追加在末尾。
            const base = input.hostKind === "file"
              ? t("file_window.submission_unconfirmed")
              : "发送结果待确认，请先打开原任务核对，再决定是否重试";
            const cause = describeUnconfirmedCause(error);
            throw new Error(cause ? `${base}（${cause}）` : base);
          }
          throw error instanceof Error ? error : new Error(message);
        }
      },
    });
  } finally {
    const ids = finishOffice();
    if (ids.length) void host.releaseOfficeSelections(input.endpoint?.workspaceId ?? workspaceId, sessionId, ids).catch(() => {});
    release();
  }
}
