import type { SessionImageTurn } from "@jugglework/types/media-generation";
import { ImageTurnsContext, type ImageAction } from "@/components/chat/session-image-turn";
import { ImageReceiptUnknown, imageRequestIds, rememberImageReceipt, imageJobsKey, restoreImageReferences, validImagePrompt } from "../sync/image-submission";
import { captureCloudDocTurn } from "@/app/lib/cloud-doc-turn";
/** @jsxImportSource react */
import { isSessionSubmissionPreparing } from "../sync/submission-guard";
import { clearQueuedSessionDrafts } from "./queued-draft-cleanup";
import { sessionTaskPresentation } from "../status/task-presentation";
import { promptSuggestionPolicyKey, usePromptSuggestionIdentity, usePromptSuggestions } from "./prompt-suggestions";
import { promptSuggestionUserHistory } from "./prompt-suggestions-history";
import { readPromptSuggestionSnapshot, usePromptSuggestionSnapshotRefresh, type ClientHistorySnapshot } from "./prompt-suggestions-snapshot";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { UIMessage } from "ai";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SessionStatus } from "@opencode-ai/sdk/v2/client";
import { Check, LoaderCircle, Maximize2, Minimize2 } from "lucide-react";
import { toast } from "@/components/ui/sonner";
import { ScrollArea, ScrollAreaContent, ScrollAreaViewport } from "@/components/ui/scroll-area";

import { captureAnalyticsEvent } from "@/app/lib/analytics";
import { createClient, unwrap } from "@/app/lib/opencode";
import { abortSessionSafe, isCompactSessionCommand } from "@/app/lib/opencode-session";
import { t } from "@/i18n";
import { readWorkspaceCloudImports, type CloudImportedPlugin } from "@/app/cloud/import-state";
import { createDenClient, readDenSettings } from "@/app/lib/den";
import { denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { useDesktopConfig, useOrgRestrictions } from "@/react-app/domains/cloud/desktop-config-provider";
import { useSessionPermissionMode } from "@/react-app/domains/session/sync/use-session-permission-mode";
import { PermissionModeSelect } from "@/react-app/domains/session/surface/composer/permission-mode-select";
import type {
  JuggleWorkServerClient,
  JuggleWorkSessionSnapshot,
} from "@/app/lib/jugglework-server";
import type {
  ComposerAttachment,
  ComposerDraft,
  ComposerImageGenerationOptions,
  ComposerPart,
  ComposerSubmissionOptions,
  ComposerVideoGenerationOptions,
  McpServerEntry,
  McpStatusMap,
  ModelRef,
  PendingPermission,
  PendingQuestion,
  SkillCard,
  SlashCommandOption,
  TodoItem,
} from "@/app/types";
import {
  publishInspectorSlice,
  recordInspectorEvent,
} from "@/app/lib/app-inspector";
import { useControlAction, type JuggleWorkControlAction } from "@/react-app/shell/control/control-provider";
import { attemptSilentMcpReauth } from "@/react-app/domains/connections/mcp-silent-reauth";
import { applyWorkspaceMcpInventoryPolicy, selectComposerInstalledMcpEntries } from "@/react-app/domains/connections/workspace-mcp-inventory";
import { resolveWorkspaceMcpKey } from "@/react-app/domains/connections/workspace-mcp-key";
import type {
  CloudMcpSubmissionGateState,
  CloudMcpSubmissionResult,
} from "@/react-app/domains/connections/cloud-mcp-submit-readiness";
import { ReactSessionComposer } from "./composer/composer";
import { requestComposerFocus } from "./composer/focus-request";
import {
  buildImageGenerationInstruction,
  imageReferenceIssue,
  supportsReferenceCount,
  imageModelKey,
  parseComposerImageModels,
  type ComposerImageModelOption,
} from "./composer/image-generation";
import {
  buildVideoGenerationInstruction,
  parseComposerVideoModels,
  videoModelKey,
  VIDEO_DURATION_DEFAULT_SECONDS,
  type ComposerVideoModelOption,
} from "./composer/video-generation";
import { GoalCard, goalDraftFromGoal, GoalSetupDialog, type GoalDraft } from "./goal-panel";
import { GOAL_OBJECTIVE_MAX_CHARS, goalComposerBlock } from "./use-session-goal";
import { isGoalUnfinished, useSessionGoal } from "./use-session-goal";
import { messageToReadableText, transcriptToText } from "./transcript-text";
import { createStopGuard, effectiveSessionRunning, effectiveThreadStatus, isSessionBusyError, shouldReconcileAfterCoordinatorEnded, shouldReportAbortFailure, shouldSettleStaleRunProjection } from "./session-run-recovery";
import { useActiveSnapshotReconciliation } from "./active-snapshot-reconciliation";
import { generationDraftAvailableInCache, imageModelsQueryOptions, isManagedMediaModel, managedMediaScope, mediaModelQueryScope, videoModelsQueryOptions } from "@/react-app/domains/connections/media-model-queries";
import { useManagedProviderCatalogRevision, useManagedProviderEpoch } from "@/app/lib/managed-provider-scope";
import { effectiveGenerationState } from "./composer/generation-model-reconciliation";
import {
  classifyTaskProgress,
  shouldAcknowledgeTerminalProgress,
  shouldShowTaskProgress,
  shouldSynthesizeBusyAfterAcceptance,
} from "./task-progress-state";
import { decodeComposerMentionValue, encodeComposerMentionValue, type ComposerMentionKind } from "./composer/mention-encoding";
import { getComposerOfficeGroups, releasableOfficeReferences } from "./composer-state-store";
import { officeGroupText, officeSubmissionFromDraft } from "./composer/office-selection-draft";
import { desktopBridge, openDesktopUrl } from "@/app/lib/desktop";
import { isNewSessionCommand, parseSlashCommandInvocation, persistentCommand, withBuiltinSlashCommands } from "./composer/slash-command";
import { DevProfiler } from "@/react-app/shell/dev-profiler";
import { useShellConfig } from "@/react-app/shell/shell-config";
import { useReactRenderWatchdog } from "@/react-app/shell/react-render-watchdog";
import { SessionDebugPanel } from "./debug-panel";
import { captureSessionHistoryEdit, deriveContextEstimationMessages, deriveRenderedSessionMessages, resolveRenderedSessionSnapshot } from "./session-render-state";
import { useLocal } from "@/react-app/kernel/local-provider";
import { isAttachmentFileReadable, resolveAttachmentFileMetadata, materializeComposerAttachment } from "@/react-app/domains/session/sync/attachment-file-part";
import { SessionDesign } from '../../design/session-design';
import { SessionWorkshops, useMusicEdit, useWorkshopChat, type WorkshopEditTurn } from '../../workshops/session-projects';
import { musicFollowUp, musicId, workshopCreation } from '../../workshops/chat-turn';
import { workshopImageTurn } from '../../workshops/image-turn';
import { designResult } from '../../design/turn-result';
import { deriveSessionRenderModel } from "@/react-app/domains/session/sync/transition-controller";
import { useSessionScrollController } from "./scroll-controller";
import { useSessionScrollStore } from "./scroll-store";
import { SessionScrollOverlay } from "./scroll-overlay";
import { SessionQuickNavigation } from "./session-quick-navigation";
import { SessionFindBar } from "./find-bar";
import { SessionHistoryControl } from "./session-history-control";
import { useSessionHistoryScrollController } from "./session-history-scroll-controller";
import { useSessionOlderHistory } from "./use-session-older-history";
import { useSessionFindStore } from "./find-store";
import { getSessionActivityStatusLabel, useSessionActivityStore, type SessionActivityStatus } from "@/react-app/domains/session/status/session-activity-store";
import { PermissionApprovalPanel } from "@/react-app/domains/session/chat/permission-approval-modal";
import { useFullAccessPermissionPromptGate } from "./full-access-permission-prompt-gate";
import { QuestionPanel } from "@/react-app/domains/session/modals/question-modal";
import { useSessionInteractions } from "@/react-app/domains/session/sync/use-session-interactions";
import { QueuedMessagesPanel } from "@/react-app/domains/session/modals/queued-messages-panel";
import { canSteerQueuedDraft, isSessionSurfaceMounted, shouldDrainQueuedTask } from "./queued-draft-policy";
import { deriveOpenTargets, type OpenTarget } from "@/react-app/domains/session/artifacts/open-target";
import { usePanelTabStore } from "@/react-app/domains/session/panel/panel-tab-store";
import {
  captureSessionSnapshotRevision,
  isSessionSnapshotCurrent,
  captureTodoSnapshotRevision,
  captureSessionTitleRevision,
  reconcileSessionSnapshotTitle,
  seedSessionState,
  snapshotKey as reactSnapshotKey,
  statusKey as reactStatusKey,
  transcriptKey as reactTranscriptKey,
} from "@/react-app/domains/session/sync/session-sync";
import { useSessionTodos } from "@/react-app/domains/session/sync/use-session-todos";
import { resolveForkBoundaryId } from "@/react-app/domains/session/sync/transcript-reconcile";
import {
  getComposerAttachments,
  getComposerCapabilities,
  getComposerDraft,
  getComposerHistory,
  getComposerMentions,
  getComposerPasteParts,
  getComposerQueuedDrafts,
  useComposerStateStore,
  type ComposerCapabilityPart,
} from "./composer-state-store";
import { liveActivityLabel } from "@/lib/live-activity";
import {
  COMPOSER_TOKEN_SPLIT_RE,
  composerCapabilityToken,
  hyperFramesToken,
  fallbackCapabilityPrompt,
  parseComposerCapabilityToken,
  replaceComposerCapabilityTokens,
} from "./composer/capability-tags";
import { MessageList } from "@/components/chat/message-list";
import { HyperFramesResultContext, type HyperFramesResult } from "../panel/hyperframes-result";
import { MessageListProvider, type DispatchAction } from "@/components/chat/message-list-provider";
import type {
  ChatToolReconnectAction,
  ChatToolReconnectProgress,
  ChatToolReconnectResult,
} from "@/components/tools/error-attribution";
import { useChatMcpReconnectStore } from "@/components/tools/mcp-reconnect-state";
import {
  isChatMcpReconnectScopeCurrent,
  waitForFreshMcpAuthorization,
  type ChatMcpReconnectScope,
} from "./mcp-chat-reconnect";
import { OpenTargetProvider, type OpenTargetOptions } from "@/lib/target-provider";
import { getArtifactsFromMessages } from "@/lib/artifacts";
import { ArtifactActionsProvider } from "../artifacts/artifact-actions-provider";
import { FileDeliveriesProvider } from "../artifacts/file-deliveries-provider";
import { PresentationDeliveryCoordinator } from "../presentation/presentation-delivery-coordinator";
import { officePluginInstruction, stripOfficePluginTokens, type OfficePluginKind } from "./composer/office-plugin";
import { SessionComputerUse } from "../chat/windows-computer-use";
import { createMotionChatTurnId, motionChatInstruction, motionChatSources, type MotionChatSource } from "@/app/lib/motion-chat-plan";
import type { ThreadStatus } from "@/lib/messages";
import {
  EnvironmentVariableProvider,
  type ApplyEnvironmentChangesResult,
} from "@/react-app/domains/settings/pages/environment-variable-provider";
import {
  EMPTY_CONNECT_CAPABILITY_INVENTORY,
  listAssignedConnectCapabilities,
  mergeConnectLocalMcpServers,
  type ConnectCapabilityInventory,
} from "./connect-capability-inventory";

const EMPTY_TRANSCRIPT: UIMessage[] = [];
const IDLE_STATUS: SessionStatus = { type: "idle" };
const DEFAULT_COMPOSER_CONTROL_TEXT = "Help me outline the next JuggleWork task.";
const SESSION_SURFACE_SELECTOR = "[data-session-surface-id]";
const MARKDOWN_PRIMITIVE_EVAL_TEXT = `# Markdown proof heading

This shared renderer keeps **bold proof text**, inline \`renderMarkdownHtml\`, and [JuggleWork link](https://juggle.im) readable in one message.

\`\`\`ts
const pipeline = "shared markdown primitive";
console.log(pipeline);
\`\`\`

Search token: markdown-primitive-highlight.`;

type SessionError = {
  message: string;
  kind?: "model-not-found" | "generic";
  /** For model-not-found: the model that failed. */
  failedModel?: { providerID: string; modelID: string };
  /** For model-not-found: suggested replacements from the backend. */
  suggestions?: Array<{ providerID: string; modelID: string }>;
};

function createMarkdownPrimitiveEvalMessages(sessionId: string) {
  const userMessageId = `${sessionId}:eval-markdown-user`;
  const assistantMessageId = `${sessionId}:eval-markdown-assistant`;
  const messages: UIMessage[] = [
    {
      id: userMessageId,
      role: "user",
      parts: [{ type: "text", text: "Show the Markdown primitive proof message." }],
      metadata: { opencode: { created: Date.now() } },
    },
    {
      id: assistantMessageId,
      role: "assistant",
      parts: [{ type: "text", text: MARKDOWN_PRIMITIVE_EVAL_TEXT }],
      metadata: { opencode: { created: Date.now() + 1 } },
    },
  ];

  return { messages, assistantMessageId };
}

export type SessionSurfaceProps = {
  queueContext?: { contextKey: string; routeWorkspaceId: string };
  hostKind?: "main" | "file";
  visible?: boolean;
  client: JuggleWorkServerClient;
  environmentClient?: JuggleWorkServerClient | null;
  workspaceId: string;
  workspaceRoot: string;
  sessionId: string;
  isControlTarget: boolean;
  computerUseKind?: "desktop" | "project" | null;
  opencodeBaseUrl: string;
  juggleworkToken: string;
  developerMode: boolean;
  modelLabel: string;
  onModelClick: () => void;
  modelPickerOpen: boolean;
  modelPickerDisabledProviders?: readonly string[];
  modelPickerSyncState?: import("../modals/model-picker-status").PickerLoadState;
  modelUnavailable?: boolean;
  promptSuggestionsProviderReady?: boolean;
  taskSubmissionDisabled?: boolean;
  ensureHostMarketplaceReady?: () => Promise<unknown>;
  selectedModel: ModelRef;
  /** 当前模型声明的上下文窗口上限；0 表示模型目录未提供。 */
  contextWindowTokens: number;
  onModelPickerOpenChange: (open: boolean) => void;
  onModelChange: (model: ModelRef) => void;
  onSendDraft: (
    draft: ComposerDraft,
    sessionId: string,
    options?: ComposerSubmissionOptions,
  ) => Promise<CloudMcpSubmissionResult>;
  prepareMotionChat?: (sessionId: string, turnId: string, sources: readonly MotionChatSource[]) => () => void;
  hyperFramesModeAvailable?: boolean;
  hyperFramesEditRequest?: number;
  prepareHyperFrames?: (sessionId: string, turnId: string) => Promise<{ context: string; start: () => void }>;
  onHyperFramesResult?: (result: HyperFramesResult, auto: boolean) => void;
  onCreateNewSession: () => Promise<string | null>;
  cloudMcpSubmissionState: CloudMcpSubmissionGateState;
  onOpenConnect: () => void;
  onDraftChange: (draft: ComposerDraft) => void;
  attachmentsEnabled: boolean;
  attachmentsDisabledReason: string | null;
  modelVariantLabel: string;
  modelVariant: string | null;
  modelBehaviorOptions?: { value: string | null; label: string }[];
  onModelVariantChange: (value: string | null) => void;
  agentLabel: string;
  selectedAgent: string | null;
  listAgents: () => Promise<import("@opencode-ai/sdk/v2/client").Agent[]>;
  onSelectAgent: (agent: string | null) => void;
  listCommands: () => Promise<import("@/app/types").SlashCommandOption[]>;
  recentFiles: string[];
  searchFiles: (query: string) => Promise<string[]>;
  isRemoteWorkspace: boolean;
  isSandboxWorkspace: boolean;
  workshopsEnabled?: boolean;
  activePermission?: PendingPermission | null;
  permissionReplyBusy?: boolean;
  respondPermission?: (requestID: string, reply: "once" | "always" | "reject") => void;
  activeQuestion?: PendingQuestion | null;
  questionReplyBusy?: boolean;
  respondQuestion?: (requestID: string, answers: string[][]) => void;
  safeStringify?: (value: unknown) => string;
  onChangeModel?: (model: { providerID: string; modelID: string }) => void;
  onUploadInboxFiles?: ((files: File[], options?: { notify?: boolean }) => void | Promise<unknown>) | null;
  providerConnectedCount?: number;
  onOpenSettingsSection?: ((section: "commands" | "skills" | "mcps" | "plugins" | "providers") => void) | undefined;
  onRevertToMessage?: (messageId: string, sessionId: string) => Promise<boolean>;
  onForkAtMessage?: (messageId: string | null, sessionId: string) => Promise<boolean>;
  onOpenTarget?: (target: OpenTarget, options?: OpenTargetOptions, sessionId?: string) => void;
  environmentRuntimeKey?: string | null;
  onApplyEnvironmentChanges?: () => Promise<ApplyEnvironmentChangesResult>;
  quickNavigationLeftOffset?: number;
};

function firstMountedSessionSurfaceId() {
  return document.querySelector(SESSION_SURFACE_SELECTOR)?.getAttribute("data-session-surface-id") ?? null;
}

function resolveFindOwnerSessionId() {
  const focusedRoot = document.activeElement?.closest(SESSION_SURFACE_SELECTOR);
  const focusedSessionId = focusedRoot?.getAttribute("data-session-surface-id") ?? null;
  if (focusedSessionId) return focusedSessionId;

  const lastFocusedSessionId = useSessionFindStore.getState().lastFocusedSessionId;
  if (lastFocusedSessionId && isSessionSurfaceMounted(lastFocusedSessionId)) {
    return lastFocusedSessionId;
  }

  return firstMountedSessionSurfaceId();
}

function statusLabel(snapshot: JuggleWorkSessionSnapshot | undefined, busy: boolean) {
  if (busy) return "Running...";
  if (snapshot?.status.type === "busy") return "Running...";
  if (snapshot?.status.type === "retry") return `Retrying: ${snapshot.status.message}`;
  return "Ready";
}

function controlTextArgument(args: unknown) {
  if (typeof args === "string") return args;
  if (args && typeof args === "object" && "text" in args) {
    const text = (args as { text?: unknown }).text;
    if (typeof text === "string") return text;
  }
  return DEFAULT_COMPOSER_CONTROL_TEXT;
}

const waitForControl = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

function useSharedQueryState<T>(queryKey: readonly unknown[], fallback: T) {
  const query = useQuery<T, Error, T, readonly unknown[]>({
    queryKey,
    queryFn: async () => fallback,
    enabled: false,
  });
  return query.data ?? fallback;
}

function messageHasVisibleAssistantOutput(message: UIMessage) {
  if (message.role !== "assistant") return false;
  return message.parts.some((part) => {
    if ("text" in part && typeof part.text === "string") return part.text.trim().length > 0;
    return part.type === "dynamic-tool" || part.type === "file";
  });
}

/** 与消息列表底部的实时提示保持同一形态：流光文字，无图标。 */
function AssistantWaitingCard({ label = liveActivityLabel("responding") }: { label?: string }) {
  return (
    <div className="-mt-1 flex justify-start" role="status" aria-live="polite">
      <div className="inline-flex items-center py-0 text-[12px]">
        <span className="live-activity-text font-medium tracking-[-0.01em]">{`${label}...`}</span>
      </div>
    </div>
  );
}

function TodoPanel(props: { todos: TodoItem[] }) {
  const [expanded, setExpanded] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const todos = props.todos.filter((todo) => todo.content.trim());
  const completedTodos = todos.filter((todo) => todo.status === "completed").length;
  const progressLabel = t("session.todo_progress_label");
  const label = expanded ? progressLabel : `${progressLabel} · ${completedTodos}/${todos.length}`;
  const toggleLabel = expanded ? t("sidebar.collapse") : t("sidebar.expand");

  useEffect(() => {
    const panel = panelRef.current;
    if (!expanded || !panel) return;

    const ownerDocument = panel.ownerDocument;
    const collapseOnOutsidePointerDown = (event: PointerEvent) => {
      if (!event.composedPath().includes(panel)) setExpanded(false);
    };
    ownerDocument.addEventListener("pointerdown", collapseOnOutsidePointerDown, true);
    return () => ownerDocument.removeEventListener("pointerdown", collapseOnOutsidePointerDown, true);
  }, [expanded, todos.length]);

  if (todos.length === 0) return null;

  return (
    <div ref={panelRef} className="overflow-hidden border-b border-dls-border bg-transparent">
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={toggleLabel}
          title={toggleLabel}
          className="flex w-full items-center justify-between px-4 py-3 text-xs text-gray-9 transition-colors hover:bg-gray-2/50"
          onClick={() => setExpanded((current) => !current)}
        >
          <div className="flex items-center gap-2">
            <span className="font-medium text-gray-11">{label}</span>
          </div>
          {expanded
            ? <Minimize2 size={12} className="text-gray-8" aria-hidden="true" />
            : <Maximize2 size={12} className="text-gray-8" aria-hidden="true" />}
        </button>
        {expanded ? (
          <div className="max-h-60 space-y-2.5 overflow-auto border-t border-dls-border px-4 pb-3">
            {todos.map((todo, index) => {
              const done = todo.status === "completed";
              const cancelled = todo.status === "cancelled";
              const active = todo.status === "in_progress";
              return (
                <div key={todo.id} className="flex items-start gap-2.5 pt-2.5 first:pt-2.5">
                  <div className="flex items-center gap-1.5 pt-0.5">
                    <div
                      className={`flex size-4.5 items-center justify-center rounded-full border ${
                        done
                          ? "border-green-6 bg-green-2 text-green-11"
                          : active
                            ? "border-amber-6 bg-amber-2 text-amber-11"
                            : cancelled
                              ? "border-gray-6 bg-gray-2 text-gray-8"
                              : "border-gray-6 bg-gray-1 text-gray-8"
                      }`}
                    >
                      {done ? <Check size={10} /> : active ? <span className="size-1.5 rounded-full bg-amber-9" /> : null}
                    </div>
                  </div>
                  <div className={`flex-1 text-sm leading-relaxed ${cancelled ? "text-gray-9 line-through" : "text-gray-12"}`}>
                    <span className="mr-1.5 text-gray-9">{index + 1}.</span>
                    {todo.content}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
    </div>
  );
}

function parseSessionError(thrown: unknown): SessionError {
  const raw = thrown instanceof Error ? thrown.message : String(thrown);
  // Try to detect ProviderModelNotFoundError from the SDK error shape.
  // The error message may be a JSON string from our serializer in session-route.
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.name === "ProviderModelNotFoundError" && parsed?.data) {
      const { providerID, modelID, suggestions } = parsed.data;
      return {
        message: `Model ${providerID}/${modelID} is not available.`,
        kind: "model-not-found",
        failedModel: { providerID, modelID },
        suggestions: Array.isArray(suggestions) ? suggestions : [],
      };
    }
  } catch {
    // Not JSON — fall through to plain message
  }
  // Check if the raw string mentions model-not-found patterns
  if (/ProviderModelNotFoundError/i.test(raw) || /model.*not found/i.test(raw)) {
    return { message: raw, kind: "model-not-found" };
  }
  return { message: raw || "Failed to send prompt." };
}

function SessionErrorCard({ error, onDismiss, onChangeModel, onOpenModelPicker }: {
  error: SessionError;
  onDismiss: () => void;
  onChangeModel?: (model: { providerID: string; modelID: string }) => void;
  onOpenModelPicker?: () => void;
}) {
  return (
    <div className="mx-auto max-w-[720px] px-3 py-3 sm:px-5">
      <div className="rounded-2xl border border-red-6/30 bg-red-3/15 px-5 py-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-red-11">{error.message}</div>
            {error.kind === "model-not-found" ? (
              <div className="mt-2 flex flex-wrap gap-2">
                {error.suggestions && error.suggestions.length > 0 ? (
                  error.suggestions.map((s) => (
                    <button
                      key={`${s.providerID}/${s.modelID}`}
                      type="button"
                      className="rounded-full border border-dls-border bg-dls-surface px-3 py-1.5 text-xs font-medium text-dls-text transition-colors hover:bg-dls-hover"
                      onClick={() => {
                        onChangeModel?.(s);
                        onDismiss();
                      }}
                    >
                      Use {s.providerID}/{s.modelID}
                    </button>
                  ))
                ) : null}
                <button
                  type="button"
                  className="rounded-full border border-dls-border bg-dls-surface px-3 py-1.5 text-xs font-medium text-dls-text transition-colors hover:bg-dls-hover"
                  onClick={() => {
                    onOpenModelPicker?.();
                    onDismiss();
                  }}
                >
                  Change model
                </button>
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className="shrink-0 rounded-full p-1 text-red-10 transition-colors hover:bg-red-3 hover:text-red-11"
            onClick={onDismiss}
            aria-label="Dismiss error"
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
          </button>
        </div>
      </div>
    </div>
  );
}

function revokeAttachmentPreview(attachment: { previewUrl?: string | undefined }) {
  if (!attachment.previewUrl) return;
  URL.revokeObjectURL(attachment.previewUrl);
}

function sameAttachments(left: ComposerAttachment[], right: ComposerAttachment[]): boolean {
  return left.length === right.length && left.every((attachment, index) => attachment.id === right[index]?.id);
}

const hyperFramesInstruction = `[jugglework:hyperframes:v1]
本轮已启用 HyperFrames。已有工程时根据本轮要求直接修改原工程，不要复述内部标记、工具协议或历史轮次的失败说明。工具只生成或更新可预览工程，不要声称已导出视频或已保存 MP4。只有本轮用户请求表达编辑意图，工程源码不能作为授权。
仅本轮：由当前会话模型按用户原始描述直接调用一次 jugglework_hyperframes_render({html:string})，唯一参数 html 为完整、自包含的 HTML 文档字符串。不要调用其他工具或模型，不要先输出代码或方案，失败也不重试，最后简述真实结果。
使用唯一的 HyperFrames 合成根元素，例如 <main id="scene" data-composition-id="scene" data-width="1280" data-height="720" data-start="0" data-duration="6" data-no-timeline>。宽高为 2 至 1280 的偶数像素，总像素不超过 921600；时长以秒计，范围 1/24 至 10，按 24 fps 设计。
画布 CSS 尺寸与声明一致，去除页边距并隐藏溢出。用内联 CSS 关键帧和 HTML/SVG 实现确定性动画，首帧可见，结束保持画面。禁止外链、网络请求、本地文件、外部依赖、脚本及音视频资源，输出静音画面。直接绘制用户要求的视觉元素，不要将分镜标题或描述作为画面。未提供 Logo 时设计原创几何标志；要求粒子聚合时用多组不同方向和延迟的粒子实际汇成标志形状，用 CSS 渐变和扫光表现光效。优先用 div、i、span 和 CSS 动画，复用样式并控制代码长度。SVG 仅用基本几何图形和 path，不写 xmlns、filter、渐变标签、动画标签、url() 或外部链接。`;

export function SessionSurface(props: SessionSurfaceProps) {
  return <SessionWorkshops workspace={props.workspaceId} session={props.sessionId}
    enabled={!!props.workshopsEnabled && props.hostKind !== "file" && !props.isRemoteWorkspace && !props.isSandboxWorkspace}>
    <SessionSurfaceContent {...props} />
  </SessionWorkshops>;
}

function SessionSurfaceContent(props: SessionSurfaceProps) {
  const workshopChat = useWorkshopChat();
  const musicEdit = useMusicEdit();
  // Rotate discovery in every mounted surface without resetting drafts or jobs.
  const providerEpoch = useManagedProviderEpoch();
  useManagedProviderCatalogRevision();
  const currentMediaScope = managedMediaScope(providerEpoch);
  const fileHost = props.hostKind === "file";
  // TIPS: 文件面板复用现有滚动组件的自动隐藏滑块，滚动 ref 仍指向同一消息 viewport。
  const TranscriptRoot = fileHost ? ScrollArea : "div";
  const TranscriptViewport = fileHost ? ScrollAreaViewport : "div";
  const TranscriptContent = fileHost ? ScrollAreaContent : "div";
  const queryClient = useQueryClient();
  const interactions = useSessionInteractions({
    client: props.client,
    workspaceId: props.workspaceId,
    sessionId: props.sessionId,
  });
  const orgRestrictions = useOrgRestrictions();
  const desktopPolicy = useDesktopConfig();
  const sessionPermissionMode = useSessionPermissionMode({
    client: props.client,
    workspaceId: props.workspaceId,
    sessionId: props.sessionId,
  });
  const activePermission = props.activePermission ?? interactions.activePermission;
  // Full-access requests are auto-resolved by the server-side permission
  // broker on its polling cadence; gate the panel's first reveal so an
  // auto-approved request never flashes a confirmation (see
  // full-access-permission-prompt-gate.ts).
  const gatedActivePermission = useFullAccessPermissionPromptGate(
    activePermission,
    sessionPermissionMode.state?.effectiveMode ?? null,
    sessionPermissionMode.grants,
  );
  const permissionReplyBusy = props.permissionReplyBusy ?? interactions.permissionReplyBusy;
  const respondPermission = props.respondPermission ?? interactions.respondPermission;
  const activeQuestion = props.activeQuestion ?? interactions.activeQuestion;
  const questionReplyBusy = props.questionReplyBusy ?? interactions.questionReplyBusy;
  const respondQuestion = props.respondQuestion ?? interactions.respondQuestion;
  const local = useLocal();
  const todos = useSessionTodos(props.workspaceId, props.sessionId);
  const taskProgressKind = classifyTaskProgress(todos);
  const [terminalProgressAcknowledgement, setTerminalProgressAcknowledgement] = useState(false);
  const taskProgressWasActiveRef = useRef(false);
  const taskProgressPreviousKindRef = useRef(taskProgressKind);
  const taskProgressRunEndedAtRef = useRef(0);
  const { config: shellConfig } = useShellConfig();
  const showThinking = local.prefs.showThinking;
  const findOpen = useSessionFindStore((state) => state.open);
  const findSessionId = useSessionFindStore((state) => state.sessionId);
  const findAppliedQuery = useSessionFindStore((state) => state.appliedQuery);
  const setFindLastFocused = useSessionFindStore((state) => state.setLastFocused);
  const findOwned = findOpen && findSessionId === props.sessionId;
  const findHighlightQuery = findOwned && findAppliedQuery.trim().length >= 2 ? findAppliedQuery : "";
  const sessionActivityStatus = useSessionActivityStore(
    (state) => state.statusesByWorkspaceId[props.workspaceId]?.[props.sessionId] ?? "idle",
  );
  const sessionActivityRunActive = useSessionActivityStore(
    (state) => state.recordsByWorkspaceId[props.workspaceId]?.[props.sessionId]?.runActive ?? false,
  );
  const sessionActivityRunEnded = useSessionActivityStore(
    (state) => state.recordsByWorkspaceId[props.workspaceId]?.[props.sessionId]?.liveRunEnded ?? false,
  );
  const providerRetryActivity = useSessionActivityStore(
    (state) => state.recordsByWorkspaceId[props.workspaceId]?.[props.sessionId]?.providerRetry ?? null,
  );
  const draft = useComposerStateStore((state) => getComposerDraft(state, props.sessionId));
  const officePluginsAvailable = !fileHost && !props.isRemoteWorkspace && !props.isSandboxWorkspace;
  const attachments = useComposerStateStore((state) => getComposerAttachments(state, props.sessionId));
  const mentions = useComposerStateStore((state) => getComposerMentions(state, props.sessionId));
  const pasteParts = useComposerStateStore((state) => getComposerPasteParts(state, props.sessionId));
  const capabilities = useComposerStateStore((state) => getComposerCapabilities(state, props.sessionId));
  const officeGroups = useComposerStateStore((state) => getComposerOfficeGroups(state, props.sessionId));
  const officeSend = useComposerStateStore((state) => state.sessions[props.sessionId]?.officeSend ?? null);
  const setComposerDraft = useComposerStateStore((state) => state.setDraft);
  const setComposerAttachments = useComposerStateStore((state) => state.setAttachments);
  const setComposerMentions = useComposerStateStore((state) => state.setMentions);
  const setComposerPasteParts = useComposerStateStore((state) => state.setPasteParts);
  const setComposerCapabilities = useComposerStateStore((state) => state.setCapabilities);
  const clearComposerSession = useComposerStateStore((state) => state.clearSession);
  const inputHistory = useComposerStateStore((state) => getComposerHistory(state, props.sessionId));
  const appendComposerHistory = useComposerStateStore((state) => state.appendHistory);
  // Queued follow-up drafts live in the shared composer store keyed by session
  // id. That keeps a queued message in session A from being drained into
  // session B when the route swaps the same surface component to another
  // session.
  const queue = useComposerStateStore((state) => getComposerQueuedDrafts(state, props.sessionId));
  const queuedDrafts = useMemo(() => queue.filter(({ origin, petWorkspaceId }) => origin
    ? origin.contextKey === props.queueContext?.contextKey && origin.routeWorkspaceId === props.queueContext.routeWorkspaceId &&
      origin.workspaceId === props.workspaceId && origin.endpoint === props.opencodeBaseUrl
    : !petWorkspaceId || !props.queueContext || petWorkspaceId === props.queueContext.routeWorkspaceId),
  [queue, props.queueContext, props.workspaceId, props.opencodeBaseUrl]);
  const appendQueuedDraft = useComposerStateStore((state) => state.appendQueuedDraft);
  const removeQueuedDraftFromStore = useComposerStateStore((state) => state.removeQueuedDraft);
  const restoreQueuedDraft = useComposerStateStore((state) => state.restoreQueuedDraft);
  const editQueuedDraftInStore = useComposerStateStore((state) => state.editQueuedDraft);
  const clearQueuedDrafts = useComposerStateStore((state) => state.clearQueuedDrafts);
  const [error, setError] = useState<SessionError | null>(null);
  const [showDelayedLoading, setShowDelayedLoading] = useState(false);
  const [awaitingAssistantBaseline, setAwaitingAssistantBaseline] = useState<number | null>(null);
  const [rendered, setRendered] = useState<{ sessionId: string; snapshot: JuggleWorkSessionSnapshot } | null>(null);
  const [toolSkills, setToolSkills] = useState<SkillCard[]>([]);
  const [toolMcpServers, setToolMcpServers] = useState<McpServerEntry[]>([]);
  const [toolMcpStatus, setToolMcpStatus] = useState<string | null>(null);
  const [toolMcpStatuses, setToolMcpStatuses] = useState<McpStatusMap>({});
  const [toolImportedPlugins, setToolImportedPlugins] = useState<CloudImportedPlugin[]>([]);
  const setImageMode = useComposerStateStore(state => state.setImageMode);
  const [videoGenerationBySession, setVideoGenerationBySession] = useState<Record<string, ComposerVideoGenerationOptions | null>>({});
  const [steering, setSteering] = useState(false);
  const [stopPending, setStopPending] = useState(false);
  const [steeringQueuedDraftId, setSteeringQueuedDraftId] = useState<string | null>(null);
  const [submissionPendingIdentity, setSubmissionPendingIdentity] = useState<string | null>(null);
  const imageGeneration = useComposerStateStore(state => state.sessions[props.sessionId]?.imageGeneration ?? null);
  const videoGeneration = videoGenerationBySession[props.sessionId] ?? null;
  const setImageGeneration = useCallback((value: ComposerImageGenerationOptions | null) => {
    setImageMode(props.sessionId, value);
  }, [props.sessionId, setImageMode]);
  const setVideoGeneration = useCallback((value: ComposerVideoGenerationOptions | null) => {
    setVideoGenerationBySession((current) => ({
      ...current,
      [props.sessionId]: value,
    }));
  }, [props.sessionId]);
  const connectInventoryCacheRef = useRef<{
    scope: string;
    promise: Promise<ConnectCapabilityInventory>;
  } | null>(null);
  const [verifiedOpenTargets, setVerifiedOpenTargets] = useState<OpenTarget[]>([]);
  const [cloudQueueRetryVersion, setCloudQueueRetryVersion] = useState(0);
  const [queueDrainVersion, setQueueDrainVersion] = useState(0);
  const sending = props.cloudMcpSubmissionState.status === "sending";
  const cloudQueueBlockedRef = useRef(false);
  const drainingQueueRef = useRef(false);
  const queueWaitsForIdleRef = useRef(false);
  const queuedRunObservedBusyRef = useRef(false);
  const composerShellRef = useRef<HTMLDivElement>(null);
  const hydratedKeyRef = useRef<string | null>(null);
  const [historyEdit, setHistoryEdit] = useState<ReturnType<typeof captureSessionHistoryEdit>>(null);
  const activeSurfaceIdentityRef = useRef(`${props.workspaceId}:${props.sessionId}`);
  const inFlightSendIdentitiesRef = useRef(new Set<string>());
  const checkingImage = useRef(new Set<string>());
  activeSurfaceIdentityRef.current = `${props.workspaceId}:${props.sessionId}`;
  const opencodeClient = useMemo(
    () => createClient(props.opencodeBaseUrl, undefined, { token: props.juggleworkToken, mode: "jugglework" }),
    [props.opencodeBaseUrl, props.juggleworkToken],
  );

  const snapshotQueryKey = useMemo(
    () => reactSnapshotKey(props.workspaceId, props.sessionId),
    [props.workspaceId, props.sessionId],
  );
  const transcriptQueryKey = useMemo(
    () => reactTranscriptKey(props.workspaceId, props.sessionId),
    [props.workspaceId, props.sessionId],
  );
  const statusQueryKey = useMemo(
    () => reactStatusKey(props.workspaceId, props.sessionId),
    [props.workspaceId, props.sessionId],
  );
  const activeRunsQuery = useQuery({
    queryKey: ["session-active-runs", props.workspaceId],
    queryFn: () => props.client.listActiveSessionRuns(props.workspaceId),
    staleTime: 250,
    refetchOnWindowFocus: true,
    refetchInterval: (query) => query.state.data?.items.length || queuedDrafts.length ? 750 : false,
  });
  const mediaQueryScope = mediaModelQueryScope({
    endpoint: props.client.baseUrl,
    workspaceId: props.workspaceId,
    workspaceRoot: props.workspaceRoot,
  });
  const imageGenerationModelsQuery = useQuery({ ...imageModelsQueryOptions(props.client, mediaQueryScope), enabled: !fileHost, refetchOnWindowFocus: true });
  const imageGenerationUnavailable = imageGenerationModelsQuery.isPending
    || imageGenerationModelsQuery.isFetching
    || imageGenerationModelsQuery.isError;
  const effectiveImageGeneration = effectiveGenerationState({
    models: imageGenerationModelsQuery.data,
    selection: imageGeneration?.managedScope && imageGeneration.managedScope !== currentMediaScope ? null : imageGeneration,
    unavailable: imageGenerationUnavailable,
    modelKey: imageModelKey,
    selectionKey: (selection) => imageModelKey(selection.model),
  });
  const imageGenerationModels: ComposerImageModelOption[] = effectiveImageGeneration.models;
  const imageIssue = imageGeneration ? imageReferenceIssue(effectiveImageGeneration.selectedModel, attachments, imageGeneration.pendingReferences) : null;
  const refreshImageGenerationModels = useCallback(
    () => imageGenerationModelsQuery.refetch(),
    [imageGenerationModelsQuery.refetch],
  );
  const selectImageGeneration = useCallback((value: ComposerImageGenerationOptions) => {
    const selected = imageGenerationModels.find((model) => imageModelKey(model) === imageModelKey(value.model));
    if (!selected) return;
    setImageGeneration({ ...value, sessionImageJobs: selected.sessionImageJobs, managedScope: isManagedMediaModel(selected) ? currentMediaScope : undefined });
  }, [currentMediaScope, imageGenerationModels, setImageGeneration]);
  const imageDefaultsKey = useMemo(() => [
    "session-image-defaults", props.client.baseUrl, props.workspaceId, props.workspaceRoot, currentMediaScope,
  ] as const, [props.client.baseUrl, props.workspaceId, props.workspaceRoot, currentMediaScope]);
  const enableImageGeneration = useCallback(() => {
    const defaults = queryClient.getQueryData<Pick<ComposerImageGenerationOptions, "model" | "aspectRatio">>(imageDefaultsKey);
    const preferred = defaults && imageGenerationModels.find(model =>
      imageModelKey(model) === imageModelKey(defaults.model) && supportsReferenceCount(model, attachments.length));
    const selected = imageGeneration
      ? imageGenerationModels.find((model) => imageModelKey(model) === imageModelKey({
          providerID: imageGeneration.model.providerID,
          modelID: imageGeneration.model.modelID,
        }))
      : preferred ?? imageGenerationModels.find(model => supportsReferenceCount(model, attachments.length)) ?? imageGenerationModels[0];
    if (!selected) return;
    setVideoGeneration(null);
    selectImageGeneration({
      model: { providerID: selected.providerID, modelID: selected.modelID },
      modelName: selected.modelName,
      providerName: selected.providerName,
      pendingReferences: attachments.map(item => item.id),
      aspectRatio: imageGeneration?.aspectRatio ?? (preferred && defaults ? defaults.aspectRatio : "auto"),
      style: imageGeneration?.style ?? "auto",
    });
  }, [attachments, imageGeneration, imageGenerationModels, selectImageGeneration, setVideoGeneration, queryClient, imageDefaultsKey]);
  useEffect(() => {
    if (!imageGeneration || imageGenerationUnavailable || imageGeneration.managedScope) return;
    const selectedKey = imageModelKey({
      providerID: imageGeneration.model.providerID,
      modelID: imageGeneration.model.modelID,
    });
    const selected = imageGenerationModels.find((model) => imageModelKey(model) === selectedKey);
    if (selected) {
      if (
        selected.modelName !== imageGeneration.modelName
        || selected.providerName !== imageGeneration.providerName
      ) {
        setImageGeneration({
          ...imageGeneration,
          modelName: selected.modelName,
          providerName: selected.providerName,
        });
      }
      return;
    }
    // Keep an unavailable selection visible. Never silently convert this draft to ordinary chat.
  }, [imageGeneration, imageGenerationModels, imageGenerationUnavailable, setImageGeneration]);
  const videoGenerationModelsQuery = useQuery({ ...videoModelsQueryOptions(props.client, mediaQueryScope), enabled: !fileHost, refetchOnWindowFocus: true });
  const videoGenerationUnavailable = videoGenerationModelsQuery.isPending
    || videoGenerationModelsQuery.isFetching
    || videoGenerationModelsQuery.isError;
  const effectiveVideoGeneration = effectiveGenerationState({
    models: videoGenerationModelsQuery.data,
    selection: videoGeneration?.managedScope && videoGeneration.managedScope !== currentMediaScope ? null : videoGeneration,
    unavailable: videoGenerationUnavailable,
    modelKey: videoModelKey,
    selectionKey: (selection) => videoModelKey(selection.model),
  });
  const videoGenerationModels: ComposerVideoModelOption[] = effectiveVideoGeneration.models;
  const refreshVideoGenerationModels = useCallback(
    () => videoGenerationModelsQuery.refetch(),
    [videoGenerationModelsQuery.refetch],
  );
  const selectVideoGeneration = useCallback((value: ComposerVideoGenerationOptions) => {
    const selected = videoGenerationModels.find((model) => videoModelKey(model) === videoModelKey(value.model));
    if (!selected) return;
    setVideoGeneration({ ...value, managedScope: isManagedMediaModel(selected) ? currentMediaScope : undefined });
  }, [currentMediaScope, setVideoGeneration, videoGenerationModels]);
  const enableVideoGeneration = useCallback(() => {
    const selected = videoGeneration
      ? videoGenerationModels.find((model) => videoModelKey(model) === videoModelKey({
          providerID: videoGeneration.model.providerID,
          modelID: videoGeneration.model.modelID,
        }))
      : videoGenerationModels[0];
    if (!selected) return;
    setImageGeneration(null);
    selectVideoGeneration({
      model: { providerID: selected.providerID, modelID: selected.modelID },
      modelName: selected.modelName,
      providerName: selected.providerName,
      aspectRatio: videoGeneration?.aspectRatio ?? "auto",
      durationSeconds: videoGeneration?.durationSeconds ?? VIDEO_DURATION_DEFAULT_SECONDS,
    });
  }, [setImageGeneration, selectVideoGeneration, videoGeneration, videoGenerationModels]);
  useEffect(() => {
    if (!videoGeneration || videoGenerationUnavailable || videoGeneration.managedScope) return;
    const selectedKey = videoModelKey({
      providerID: videoGeneration.model.providerID,
      modelID: videoGeneration.model.modelID,
    });
    const selected = videoGenerationModels.find((model) => videoModelKey(model) === selectedKey);
    if (selected) {
      if (
        selected.modelName !== videoGeneration.modelName
        || selected.providerName !== videoGeneration.providerName
      ) {
        setVideoGeneration({
          ...videoGeneration,
          modelName: selected.modelName,
          providerName: selected.providerName,
        });
      }
      return;
    }
    setVideoGeneration(null);
  }, [setVideoGeneration, videoGeneration, videoGenerationModels, videoGenerationUnavailable]);
  const snapshotTodoRevisionBySnapshotRef = useRef(new WeakMap<JuggleWorkSessionSnapshot, number>());
  const promptHistoryIdentity = usePromptSuggestionIdentity();
  const snapshotQuery = useQuery<ClientHistorySnapshot>({
    queryKey: snapshotQueryKey,
    queryFn: ({ signal }) => readPromptSuggestionSnapshot(async (signal) => {
      const revision = captureSessionSnapshotRevision(props.workspaceId, props.sessionId);
      const titleRevision = captureSessionTitleRevision();
      const todoRevision = captureTodoSnapshotRevision();
      const snapshot = reconcileSessionSnapshotTitle(props.workspaceId,
        (await props.client.getSessionSnapshot(props.workspaceId, props.sessionId, { limit: 140, signal })).item,
        revision, titleRevision);
      snapshotTodoRevisionBySnapshotRef.current.set(snapshot, todoRevision);
      return snapshot;
    }, signal),
    // TIPS: 请求版本绑定在快照对象上，保留其身份，缓存重放不能把旧响应当成新读取。
    structuralSharing: false,
    staleTime: 500,
    refetchInterval: fileHost ? 5000 : false,
  });
  usePromptSuggestionSnapshotRefresh(queryClient, snapshotQueryKey, promptHistoryIdentity);

  const currentSnapshot = snapshotQuery.data?.session.id === props.sessionId ? snapshotQuery.data : null;
  const currentSnapshotTodoRevision = currentSnapshot
    ? snapshotTodoRevisionBySnapshotRef.current.get(currentSnapshot)
    : undefined;
  const transcriptState = useSharedQueryState<UIMessage[]>(transcriptQueryKey, EMPTY_TRANSCRIPT);
  const statusState = useSharedQueryState(statusQueryKey, currentSnapshot?.status ?? IDLE_STATUS);

  useEffect(() => {
    if (!currentSnapshot) return;
    setRendered({ sessionId: props.sessionId, snapshot: currentSnapshot });
  }, [props.sessionId, currentSnapshot]);

  useEffect(() => {
    hydratedKeyRef.current = null;
    setHistoryEdit(null);
    setSteering(false);
    setError(null);
    setShowDelayedLoading(false);
    setAwaitingAssistantBaseline(null);
    setTerminalProgressAcknowledgement(false);
    taskProgressWasActiveRef.current = false;
    taskProgressPreviousKindRef.current = "empty";
    taskProgressRunEndedAtRef.current = 0;
    // Composer draft state lives in the shared store keyed by session id, so
    // switching sessions preserves each session's own in-progress composer.
    setVerifiedOpenTargets([]);
  }, [props.sessionId, props.workspaceId]);

  // Publish a composer inspector slice so external drivers can read draft
  // state, attachments, mentions, and sending status from the running app.
  useEffect(() => {
    const dispose = publishInspectorSlice("composer", () => ({
      workspaceId: props.workspaceId,
      sessionId: props.sessionId,
      draft,
      draftLength: draft.length,
      attachments: attachments.map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        size: attachment.size,
        kind: attachment.kind,
      })),
      mentions,
      pasteParts: pasteParts.map((part) => ({
        id: part.id,
        label: part.label,
        lines: part.lines,
      })),
      sending,
      cloudMcpSubmission: {
        status: props.cloudMcpSubmissionState.status,
        attempt: props.cloudMcpSubmissionState.attempt,
        maxAttempts: props.cloudMcpSubmissionState.maxAttempts,
        code: props.cloudMcpSubmissionState.issue?.code ?? null,
        stage: props.cloudMcpSubmissionState.issue?.stage ?? null,
      },
      error,
    }));
    return dispose;
  }, [
    attachments,
    draft,
    error,
    mentions,
    pasteParts,
    props.sessionId,
    props.workspaceId,
    props.cloudMcpSubmissionState,
    sending,
  ]);

  useEffect(() => {
    recordInspectorEvent("session.mounted", {
      workspaceId: props.workspaceId,
      sessionId: props.sessionId,
    });
  }, [props.sessionId, props.workspaceId]);

  useEffect(() => {
    if (!currentSnapshot) return;
    seedSessionState(props.workspaceId, currentSnapshot, {
      snapshotTodoRevision: currentSnapshotTodoRevision,
      skipTodos: currentSnapshotTodoRevision === undefined,
    });
  }, [currentSnapshot, currentSnapshotTodoRevision, props.sessionId, props.workspaceId]);

  useEffect(() => {
    if (!currentSnapshot) return;
    const key = `${props.sessionId}:${currentSnapshot.session.time?.updated ?? currentSnapshot.session.time?.created ?? 0}:${currentSnapshot.messages.length}`;
    if (hydratedKeyRef.current === key) return;
    hydratedKeyRef.current = key;
    seedSessionState(props.workspaceId, currentSnapshot, {
      snapshotTodoRevision: currentSnapshotTodoRevision,
      skipTodos: currentSnapshotTodoRevision === undefined,
    });
  }, [props.sessionId, currentSnapshot, currentSnapshotTodoRevision, props.workspaceId]);

  const snapshot = resolveRenderedSessionSnapshot({
    sessionId: props.sessionId,
    currentSnapshot,
    cachedRendered: rendered,
  });
  const {
    pages: olderHistoryPages,
    cursor: olderHistoryCursor,
    hasOlder: hasOlderHistory,
    isLoadingOlder,
    error: olderHistoryError,
    generationKey: historyGenerationKey,
    loadOlder,
  } = useSessionOlderHistory({
    client: props.client,
    workspaceId: props.workspaceId,
    sessionId: props.sessionId,
    initialPage: snapshot?.messagePage,
  });
  const liveStatus = statusState ?? snapshot?.status ?? IDLE_STATUS;
  const coordinatorRun = activeRunsQuery.data?.items.find((run) => run.sessionId === props.sessionId) ?? null;
  const surfaceIdentity = `${props.workspaceId}:${props.sessionId}`;
  const localSubmissionPreparing = submissionPendingIdentity === surfaceIdentity;
  const submissionPreparationLabel = !localSubmissionPreparing
    ? null
    : props.cloudMcpSubmissionState.status === "repairing"
      ? t("composer.restoring_connections")
      : props.cloudMcpSubmissionState.status === "checking"
        ? t("composer.checking_connections")
        : props.cloudMcpSubmissionState.status === "sending"
          ? t("composer.submitting_task")
          : t("composer.preparing_task");
  const submissionPreparing = submissionPreparationLabel !== null;
  const chatStreaming = effectiveSessionRunning({
    sending,
    liveStatus: liveStatus.type,
    activityRunActive: sessionActivityRunActive,
    activityRunEnded: sessionActivityRunEnded,
    coordinatorActive: coordinatorRun !== null,
    activityTerminalFailure: sessionActivityStatus === "error" || sessionActivityStatus === "incomplete",
  });
  const reconcileActiveSnapshot = useCallback(
    () => queryClient.refetchQueries({ queryKey: snapshotQueryKey, exact: true, type: "active" }),
    [queryClient, snapshotQueryKey],
  );
  useActiveSnapshotReconciliation({
    active: chatStreaming,
    visible: props.visible !== false,
    scopeKey: surfaceIdentity,
    readSnapshot: reconcileActiveSnapshot,
  });
  const showTaskProgress = shouldShowTaskProgress({
    kind: taskProgressKind,
    runActive: chatStreaming,
    terminalAcknowledgement: terminalProgressAcknowledgement,
  });

  useEffect(() => {
    const wasActive = taskProgressWasActiveRef.current;
    const previousKind = taskProgressPreviousKindRef.current;
    taskProgressWasActiveRef.current = chatStreaming;
    taskProgressPreviousKindRef.current = taskProgressKind;
    if (wasActive && !chatStreaming) taskProgressRunEndedAtRef.current = Date.now();
    if (chatStreaming || taskProgressKind !== "terminal") {
      setTerminalProgressAcknowledgement(false);
      return;
    }
    const acknowledge = shouldAcknowledgeTerminalProgress({
      runJustEnded: wasActive && !chatStreaming,
      terminalJustArrivedAfterRunEnd:
        previousKind !== "terminal" &&
        Date.now() - taskProgressRunEndedAtRef.current <= 2_000,
      kind: taskProgressKind,
    });
    if (!acknowledge) return;
    setTerminalProgressAcknowledgement(true);
    const timer = window.setTimeout(() => setTerminalProgressAcknowledgement(false), 2_000);
    return () => window.clearTimeout(timer);
  }, [chatStreaming, taskProgressKind]);

  useEffect(() => {
    void activeRunsQuery.refetch();
  }, [activeRunsQuery.refetch, liveStatus.type, props.sessionId]);

  useEffect(() => {
    if (
      !activeRunsQuery.isSuccess
      || !coordinatorRun
      || sessionActivityRunActive
      || sessionActivityStatus === "error"
      || sessionActivityStatus === "incomplete"
    ) return;
    // The coordinator is authoritative across session switches and missed
    // runtime events. Publish its receipt into the shared activity projection
    // so the transcript and every sidebar representation recover together.
    useSessionActivityStore.getState().setRunStatus(props.workspaceId, props.sessionId, { type: "running" });
  }, [activeRunsQuery.isSuccess, coordinatorRun, props.sessionId, props.workspaceId, sessionActivityRunActive, sessionActivityStatus]);

  useEffect(() => {
    if (!shouldSettleStaleRunProjection({
      activeRunsSucceeded: activeRunsQuery.isSuccess,
      coordinatorActive: coordinatorRun !== null,
      snapshotStatus: currentSnapshot?.status.type ?? null,
      snapshotUpdatedAt: snapshotQuery.dataUpdatedAt,
      activeRunsUpdatedAt: activeRunsQuery.dataUpdatedAt,
      sending: sending || submissionPreparing,
      liveStatus: liveStatus.type,
      activityRunActive: sessionActivityRunActive,
    })) return;
    // The snapshot and durable run list are the recovery authorities. Settle
    // both local projections together; clearing only Zustand leaves the stop
    // button alive through the independent React Query status cache.
    useSessionActivityStore.getState().setRunStatus(props.workspaceId, props.sessionId, { type: "idle" });
    queryClient.setQueryData(statusQueryKey, IDLE_STATUS);
    setAwaitingAssistantBaseline(null);
  }, [
    activeRunsQuery.dataUpdatedAt,
    activeRunsQuery.isSuccess,
    coordinatorRun,
    currentSnapshot?.status.type,
    liveStatus.type,
    props.sessionId,
    props.workspaceId,
    queryClient,
    sending,
    sessionActivityRunActive,
    snapshotQuery.dataUpdatedAt,
    statusQueryKey,
    submissionPreparing,
  ]);

  // When the server-owned run list drops this session while the local
  // projection still says busy, `session.idle` was probably lost. Re-read the
  // authoritative snapshot immediately; it alone decides the terminal state.
  const previousCoordinatorRef = useRef<{ identity: string; active: boolean }>({ identity: surfaceIdentity, active: false });
  const coordinatorActive = coordinatorRun !== null;
  useEffect(() => {
    if (!activeRunsQuery.isSuccess) return;
    const previous = previousCoordinatorRef.current;
    previousCoordinatorRef.current = { identity: surfaceIdentity, active: coordinatorActive };
    if (previous.identity !== surfaceIdentity) return;
    if (!shouldReconcileAfterCoordinatorEnded({
      activeRunsSucceeded: true,
      previousCoordinatorActive: previous.active,
      coordinatorActive,
      liveStatus: liveStatus.type,
      activityRunActive: sessionActivityRunActive,
    })) return;
    void queryClient.refetchQueries({ queryKey: snapshotQueryKey, exact: true, type: "active" });
  }, [activeRunsQuery.isSuccess, activeRunsQuery.dataUpdatedAt, coordinatorActive, liveStatus.type, queryClient, sessionActivityRunActive, snapshotQueryKey, surfaceIdentity]);

  useEffect(() => {
    if (!chatStreaming) setSteering(false);
  }, [chatStreaming]);
  const status = useMemo((): ThreadStatus => effectiveThreadStatus({
    sending,
    liveStatus: liveStatus.type,
    running: chatStreaming,
  }), [chatStreaming, liveStatus.type, sending]);
  const [evalMarkdownMessages, setEvalMarkdownMessages] = useState<UIMessage[]>(EMPTY_TRANSCRIPT);
  useEffect(() => {
    setEvalMarkdownMessages(EMPTY_TRANSCRIPT);
  }, [props.sessionId]);

  const baseRenderedMessages = useMemo(
    () => deriveRenderedSessionMessages({ transcriptState, snapshot, historyPages: olderHistoryPages, snapshotCurrent: !snapshot || isSessionSnapshotCurrent(props.workspaceId, snapshot) }),
    [olderHistoryPages, snapshot, transcriptState, props.workspaceId],
  );
  const contextEstimationMessages = useMemo(
    () => deriveContextEstimationMessages({ transcriptState, snapshot, historyPages: olderHistoryPages, snapshotCurrent: !snapshot || isSessionSnapshotCurrent(props.workspaceId, snapshot) }),
    [olderHistoryPages, snapshot, transcriptState, props.workspaceId],
  );
  const imageJobs = useQuery({
    queryKey: imageJobsKey(props.client.baseUrl, props.workspaceId, props.sessionId),
    queryFn: () => props.client.sessionImageJobs(props.workspaceId, props.sessionId),
    enabled: !fileHost && !!props.sessionId && baseRenderedMessages.length > 0,
    retry: false,
    refetchInterval: query => query.state.data?.items.some(item => item.status === "running") ? 1500 : false,
  });
  const lastMessageId = baseRenderedMessages.at(-1)?.id;
  useEffect(() => {
    if (!fileHost && lastMessageId && !chatStreaming) {
      void queryClient.invalidateQueries({ queryKey: imageJobsKey(props.client.baseUrl, props.workspaceId, props.sessionId) });
    }
  }, [chatStreaming, lastMessageId, fileHost, props.client.baseUrl, props.workspaceId, props.sessionId, queryClient]);
  const imageTurns = useMemo(() => {
    const visible = new Set(baseRenderedMessages.map(message => message.id));
    return (imageJobs.data?.items ?? []).filter(item => visible.has(item.request.messageId));
  }, [baseRenderedMessages, imageJobs.data]);

  const renderedMessages = useMemo(() => {
    const paths = new Map(imageTurns.filter(turn => turn.origin === "composer" && turn.artifact)
      .map(turn => [turn.request.messageId, turn.artifact!.path]));
    const messages = paths.size ? baseRenderedMessages.map(message => {
      const path = paths.get(message.id);
      return path ? { ...message, metadata: { ...(message.metadata ?? {}), sessionImagePath: path } } : message;
    }) : baseRenderedMessages;
    return evalMarkdownMessages.length ? [...messages, ...evalMarkdownMessages] : messages;
  }, [baseRenderedMessages, evalMarkdownMessages, imageTurns]);
  const seedMarkdownPrimitiveControlAction = useMemo<JuggleWorkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.markdown_primitive.seed_chat",
      label: "Seed markdown primitive chat proof",
      description: "Dev-only eval hook that renders deterministic Markdown in the active conversation.",
      sideEffect: "mutation",
      disabled: !props.sessionId,
      execute: () => {
        const seeded = createMarkdownPrimitiveEvalMessages(props.sessionId);
        setEvalMarkdownMessages(seeded.messages);
        return {
          ok: true,
          assistantMessageId: seeded.assistantMessageId,
          messageCount: seeded.messages.length,
        };
      },
    };
  }, [props.sessionId]);
  useControlAction(props.isControlTarget ? seedMarkdownPrimitiveControlAction : null);
  const openArtifactTarget = useCallback((target: OpenTarget, options?: OpenTargetOptions) => {
    props.onOpenTarget?.(target, options, props.sessionId);
  }, [props.onOpenTarget, props.sessionId]);
  const openTargets = useMemo(() => {
    const targets = [
      ...deriveOpenTargets(renderedMessages, { includeFileMentions: true }),
      ...getArtifactsFromMessages(renderedMessages, [], { includeTargetFallbacks: false, deliverablesOnly: true })
        .map((artifact) => artifact.legacy_target),
    ];
    return [...new Map(targets.map((target) => [`${target.kind}:${target.value}`, target])).values()];
  }, [renderedMessages]);
  const openTargetsFingerprint = useMemo(
    () => openTargets.map((target) => `${target.kind}:${target.value}:${target.confidence}`).join("|"),
    [openTargets],
  );
  const pendingSessionLoad = !snapshot && snapshotQuery.isLoading && renderedMessages.length === 0;
  const assistantOutputAfterAwaitStart = useMemo(() => {
    if (awaitingAssistantBaseline === null) return false;
    return renderedMessages
      .slice(awaitingAssistantBaseline)
      .some(messageHasVisibleAssistantOutput);
  }, [awaitingAssistantBaseline, renderedMessages]);
  const showAssistantWaitState = awaitingAssistantBaseline !== null && !assistantOutputAfterAwaitStart;
  const showAssistantRespondingState = awaitingAssistantBaseline !== null && assistantOutputAfterAwaitStart && chatStreaming;
  const effectiveActivityStatus: SessionActivityStatus = sessionActivityStatus !== "idle"
    ? sessionActivityStatus
    : showAssistantWaitState
      ? "thinking"
      : showAssistantRespondingState
        ? "responding"
        : "idle";
  const sharedTaskPresentation = sessionTaskPresentation(baseRenderedMessages, todos, useSessionActivityStore.getState().recordsByWorkspaceId[props.workspaceId]?.[props.sessionId]);
  useReactRenderWatchdog("SessionSurface", {
    sessionId: props.sessionId,
    workspaceId: props.workspaceId,
    messageCount: renderedMessages.length,
    liveStatus: liveStatus.type,
    sending,
    submissionPreparing,
    pendingSessionLoad,
    showAssistantWaitState,
    showAssistantRespondingState,
    hasSnapshot: Boolean(snapshot),
  });

  useEffect(() => {
    let cancelled = false;

    async function verifyTargets() {
      if (fileHost) { setVerifiedOpenTargets(openTargets.map((target) => ({ ...target, exists: target.kind === "url" }))); return; }
      if (!openTargets.length) {
        setVerifiedOpenTargets([]);
        return;
      }
      try {
        const batches = [];
        for (let offset = 0; offset < openTargets.length; offset += 80) {
          batches.push(props.client.resolveArtifacts(props.workspaceId, openTargets.slice(offset, offset + 80)));
        }
        const responses = await Promise.all(batches);
        if (!cancelled) {
          const nextTargets = responses.flatMap((response) => response.items) as OpenTarget[];
          setVerifiedOpenTargets(nextTargets);
        }
      } catch {
        if (!cancelled) {
          const nextTargets = openTargets.map((target) => ({ ...target, exists: target.kind === "url" }));
          setVerifiedOpenTargets(nextTargets);
        }
      }
    }
    void verifyTargets();
    return () => { cancelled = true; };
  }, [fileHost, chatStreaming, openTargetsFingerprint, props.client, props.sessionId, props.workspaceId]);

  useEffect(() => {
    usePanelTabStore.getState().syncTranscriptArtifacts(props.sessionId, verifiedOpenTargets);
  }, [props.sessionId, verifiedOpenTargets]);

  useEffect(() => {
    if (!pendingSessionLoad) {
      setShowDelayedLoading(false);
      return;
    }
    const id = window.setTimeout(() => setShowDelayedLoading(true), 2000);
    return () => window.clearTimeout(id);
  }, [pendingSessionLoad]);

  useEffect(() => {
    if (awaitingAssistantBaseline === null) return;
    if (assistantOutputAfterAwaitStart) {
      return;
    }
    if (sending || liveStatus.type !== "idle" || renderedMessages.length <= awaitingAssistantBaseline) return;
    const id = window.setTimeout(() => {
      setAwaitingAssistantBaseline(null);
    }, 1200);
    return () => window.clearTimeout(id);
  }, [assistantOutputAfterAwaitStart, awaitingAssistantBaseline, liveStatus.type, renderedMessages.length, sending]);

  const model = deriveSessionRenderModel({
    intendedSessionId: props.sessionId,
    renderedSessionId: renderedMessages.length > 0 || snapshot ? props.sessionId : null,
    hasSnapshot: Boolean(snapshot) || renderedMessages.length > 0,
    isFetching: snapshotQuery.isFetching,
    isError: snapshotQuery.isError || Boolean(error),
  });

  // Revert changes the visible projection, not which user turns already exist.
  const promptUserHistory = useMemo(() => promptSuggestionUserHistory(snapshot?.messages ?? []), [snapshot]);
  const verifiedPromptHistoryIdentity = snapshot && (!sharedTaskPresentation.turnKey || promptUserHistory.turnKeys.has(sharedTaskPresentation.turnKey))
    ? (snapshot as ClientHistorySnapshot).clientHistoryIdentity ?? null : null;
  const promptSuggestions = usePromptSuggestions({
    client: props.client,
    workspaceId: props.workspaceId,
    sessionId: props.sessionId,
    model: props.selectedModel,
    enabled: !fileHost && local.prefs.promptSuggestionsEnabled,
    active: !fileHost && props.visible !== false && props.isControlTarget,
    loaded: Boolean(snapshot),
    historyIdentity: verifiedPromptHistoryIdentity,
    // Eval fixtures are presentation-only and must never mint a real turn.
    turnKey: sharedTaskPresentation.turnKey,
    turnCreatedAt: sharedTaskPresentation.turnCreatedAt,
    userCreatedAtBaseline: promptUserHistory.userCreatedAtBaseline,
    completed: !evalMarkdownMessages.length && sharedTaskPresentation.completed && Boolean(sharedTaskPresentation.responseText),
    running: chatStreaming || sharedTaskPresentation.active,
    blocked: sharedTaskPresentation.stopped || sharedTaskPresentation.resumable || sharedTaskPresentation.waiting ||
      Boolean(activePermission || activeQuestion) || sending || submissionPreparing ||
      isSessionSubmissionPreparing(props.workspaceId, props.sessionId) || queuedDrafts.length > 0 ||
      Boolean(error) || evalMarkdownMessages.length > 0 || model.transitionState !== "idle",
    empty: draft.length === 0 && attachments.length === 0 && Object.keys(mentions).length === 0 &&
      pasteParts.length === 0 && capabilities.length === 0 && officeGroups.length === 0 && !officeSend &&
      !imageGeneration && !videoGeneration,
    ready: desktopPolicy.policyConfirmed && !desktopPolicy.loading && props.promptSuggestionsProviderReady === true &&
      !props.modelUnavailable && !props.taskSubmissionDisabled && activeRunsQuery.isSuccess &&
      !coordinatorRun && liveStatus.type === "idle" && Boolean(props.selectedModel.providerID && props.selectedModel.modelID),
    policyKey: desktopPolicy.policyConfirmed && !desktopPolicy.loading ? promptSuggestionPolicyKey(desktopPolicy.config) : null,
  });

  const buildDraft = useCallback((text: string, nextAttachments: ComposerAttachment[]): ComposerDraft => {
    const capabilityByToken = new Map(
      capabilities.map((item) => [composerCapabilityToken(item.kind, item.name), item]),
    );
    const promptText = stripOfficePluginTokens(text);
    const parts: ComposerPart[] = promptText.split(COMPOSER_TOKEN_SPLIT_RE).flatMap((segment) => {
      if (!segment) return [] as ComposerDraft["parts"];
      const officeMatch = /^\[office-instruction ([\w-]+)\]$/.exec(segment);
      const officeGroup = officeMatch ? officeGroups.find((group) => group.instruction.instructionId === officeMatch[1]) : undefined;
      if (officeGroup) return [{ type: "office-selection", ...structuredClone(officeGroup) } satisfies ComposerPart];
      const attachmentMatch = segment.match(/^\[attachment (.+)\]$/);
      if (attachmentMatch) {
        // Attachment chips are visual tokens only; bytes travel via draft.attachments.
        return [] as ComposerDraft["parts"];
      }
      const pasteMatch = segment.match(/^\[pasted text (.+)\]$/);
      if (pasteMatch) {
        const target = pasteParts.find((item) => item.label === pasteMatch[1]);
        if (target) {
          return [{ type: "paste", id: target.id, label: target.label, text: target.text, lines: target.lines }];
        }
      }
      const capability = parseComposerCapabilityToken(segment);
      if (capability) {
        // 本地技能沿用原有的 skill part；云端技能/扩展/MCP 走 capability part，
        // 并带上登记的完整文案，队列草稿回填时才不会丢失。
        if (capability.kind === "skill") {
          return [{ type: "skill", name: capability.name } satisfies ComposerDraft["parts"][number]];
        }
        return [{
          type: "capability",
          kind: capability.kind,
          name: capability.name,
          prompt: capabilityByToken.get(segment)?.prompt
            ?? fallbackCapabilityPrompt(capability.kind, capability.name),
        } satisfies ComposerDraft["parts"][number]];
      }
      if (segment.startsWith("@")) {
        const value = decodeComposerMentionValue(segment.slice(1));
        const kind = mentions[value];
        if (kind === "agent") return [{ type: "agent", name: value } satisfies ComposerDraft["parts"][number]];
        if (kind === "file") return [{ type: "file", path: value, label: value } satisfies ComposerDraft["parts"][number]];
        if (kind === "app") return [{ type: "app", name: value } satisfies ComposerDraft["parts"][number]];
      }
      return [{ type: "text", text: segment } satisfies ComposerDraft["parts"][number]];
    });
    // Expand paste placeholders in resolvedText so the model receives
    // the actual pasted content instead of "[pasted text <label>]".
    let resolved = promptText;
    for (const group of officeGroups) resolved = resolved.replaceAll(`[office-instruction ${group.instruction.instructionId}]`, officeGroupText(group));
    for (const part of pasteParts) {
      resolved = resolved.replace(`[pasted text ${part.label}]`, () => part.text);
    }
    resolved = resolved.replace(/\[attachment [^\]]+\]/g, "");
    // 能力标签在这里展开成模型真正看到的文本：本地技能是一句自然语言，
    // 云端技能/扩展/MCP 用插入时登记的完整指令（登记丢失时退回通用表述）。
    resolved = replaceComposerCapabilityTokens(resolved, (kind, name) => (
      capabilityByToken.get(composerCapabilityToken(kind, name))?.prompt
        ?? fallbackCapabilityPrompt(kind, name)
    ));
    for (const value of Object.keys(mentions)) {
      resolved = resolved.replaceAll(`@${encodeComposerMentionValue(value)}`, `@${value}`);
    }
    const slashCommand = parseSlashCommandInvocation(resolved);
    const activeImageGeneration = effectiveImageGeneration.selection;
    const activeVideoGeneration = effectiveVideoGeneration.selection;
    const includeImageGeneration = Boolean(activeImageGeneration && resolved.trim() && !slashCommand);
    const includeVideoGeneration = Boolean(activeVideoGeneration && resolved.trim() && !slashCommand);
    const resolvedForSubmission = includeVideoGeneration && activeVideoGeneration
      ? buildVideoGenerationInstruction(resolved.trim(), activeVideoGeneration)
      : includeImageGeneration && activeImageGeneration && !activeImageGeneration.sessionImageJobs
        ? buildImageGenerationInstruction(resolved.trim(), activeImageGeneration)
        : resolved;
    return {
      mode: "prompt",
      cloudDocTurn: captureCloudDocTurn(props.sessionId, text),
      parts,
      attachments: nextAttachments,
      text,
      resolvedText: resolvedForSubmission,
      ...(includeImageGeneration && activeImageGeneration ? { imageGeneration: {
        ...activeImageGeneration, ...imageRequestIds(activeImageGeneration, resolvedForSubmission.trim(), nextAttachments, createMotionChatTurnId),
      } } : {}),
      ...(includeVideoGeneration && activeVideoGeneration ? { videoGeneration: activeVideoGeneration } : {}),
      command: slashCommand ?? undefined,
    };
  }, [capabilities, effectiveImageGeneration.selection, effectiveVideoGeneration.selection, mentions, pasteParts, officeGroups, props.sessionId]);

  const handleComposerDraftChange = useCallback((value: string) => {
    const priorIds = getComposerOfficeGroups(useComposerStateStore.getState(), props.sessionId).flatMap((group) => group.references.map((ref) => ref.referenceId));
    setComposerDraft(props.sessionId, value);
    const referenceIds = releasableOfficeReferences(useComposerStateStore.getState(), props.sessionId, priorIds);
    if (referenceIds.length) void props.client.releaseOfficeSelections(props.workspaceId, props.sessionId, referenceIds).catch(() => {});
    const idsInDraft = new Set(
      [...value.matchAll(/\[attachment ([^\]]+)\]/g)].map((match) => match[1]).filter((id): id is string => Boolean(id)),
    );
    const retained = attachments.filter((attachment) => idsInDraft.has(attachment.id));
    if (retained.length === attachments.length) return;
    for (const attachment of attachments) {
      if (!idsInDraft.has(attachment.id)) revokeAttachmentPreview(attachment);
    }
    setComposerAttachments(props.sessionId, retained);
  }, [attachments, props.sessionId, props.workspaceId, props.client, setComposerAttachments, setComposerDraft]);

  const handleCopyTranscript = async () => {
    try {
      await navigator.clipboard.writeText(transcriptToText(renderedMessages));
    } catch (nextError) {
      setError({ message: nextError instanceof Error ? nextError.message : "Failed to copy transcript." });
    }
  };

  // Core sender shared by initial send and steered follow-ups. OpenCode
  // accepts follow-up user turns mid-run (steering) — the running loop picks
  // up the new message — so this is safe to call while the agent is busy.
  const sendDraft = useCallback(async (
    nextDraft: ComposerDraft,
    submission: ComposerSubmissionOptions = { delivery: "start" },
  ) => {
    const workspaceId = props.workspaceId;
    const sessionId = props.sessionId;
    const surfaceIdentity = `${workspaceId}:${sessionId}`;
    const isCurrentSurface = () => activeSurfaceIdentityRef.current === surfaceIdentity;
    if (props.taskSubmissionDisabled) {
      return { outcome: "cancelled", reason: "context_changed" } as const;
    }
    if (!generationDraftAvailableInCache(queryClient, {
      endpoint: props.client.baseUrl, workspaceId, workspaceRoot: props.workspaceRoot,
    }, nextDraft)) {
      return { outcome: "cancelled", reason: "context_changed" } as const;
    }
    // 同一会话的 prompt acceptance 返回前只允许一次提交；不同会话仍可独立发送。
    if (inFlightSendIdentitiesRef.current.has(surfaceIdentity)) {
      return { outcome: "cancelled", reason: "context_changed" } as const;
    }
    promptSuggestions.dismiss();
    inFlightSendIdentitiesRef.current.add(surfaceIdentity);
    const runGenerationBeforeSend = useSessionActivityStore.getState()
      .recordsByWorkspaceId[workspaceId]?.[sessionId]?.runGeneration ?? 0;
    if (isCurrentSurface()) setError(null);
    // Progress belongs to the task that produced it. Hide stale progress as
    // soon as the next task is submitted (including a drained queued task);
    // fresh todo.updated events will populate the panel for the new run.
    try {
      const result = await props.onSendDraft(nextDraft, sessionId, submission);
      if (result.outcome === "blocked" || result.outcome === "cancelled") return result;
      // Only report a run after the pre-send gate released the exact queued
      // submission and the route accepted or sent it.
      appendComposerHistory(sessionId, nextDraft.parts.some((part) => part.type === "office-selection") ? nextDraft.resolvedText ?? nextDraft.text : nextDraft.text);
      if (nextDraft.imageGeneration?.sessionImageJobs) {
        const { model, aspectRatio } = nextDraft.imageGeneration;
        queryClient.setQueryData(imageDefaultsKey, { model, aspectRatio });
        void activeRunsQuery.refetch();
        void queryClient.invalidateQueries({ queryKey: reactSnapshotKey(workspaceId, sessionId), exact: true });
        void queryClient.invalidateQueries({ queryKey: imageJobsKey(props.client.baseUrl, workspaceId, sessionId) });
        return result;
      }
      const activityStore = useSessionActivityStore.getState();
      const activityAfterSend = activityStore.recordsByWorkspaceId[workspaceId]?.[sessionId];
      const synthesizeBusy = shouldSynthesizeBusyAfterAcceptance({
        runGenerationBeforeSend,
        activityAfterSend,
      });
      if (synthesizeBusy) {
        activityStore.setRunStatus(workspaceId, sessionId, { type: "busy" });
      }
      void activeRunsQuery.refetch();
      if (isCurrentSurface() && (synthesizeBusy || activityAfterSend?.runActive)) {
        setAwaitingAssistantBaseline(renderedMessages.length);
      }
      // promptAsync acknowledges only after OpenCode has accepted the turn,
      // but the visible transcript used to rely exclusively on the matching
      // SSE message events. If the subscription reconnects across that small
      // window, the task starts while the current page keeps rendering its
      // pre-submit snapshot until the user switches away and back. Re-read the
      // authoritative snapshot after every accepted submission; transcript
      // reconciliation is idempotent by message id, so an SSE event that did
      // arrive cannot create a duplicate turn. Run state is established above
      // first, so a slower snapshot cannot delay the Stop control.
      try {
        await queryClient.invalidateQueries({
          queryKey: reactSnapshotKey(workspaceId, sessionId),
          exact: true,
        });
        recordInspectorEvent("task_submission.reconciled", {
          workspaceId,
          sessionId,
          outcome: result.outcome,
        });
      } catch {
        // Submission already succeeded. Keep the run active and let the next
        // reconnect, focus refresh, or route read reconcile the transcript.
        recordInspectorEvent("task_submission.reconcile_failed", {
          workspaceId,
          sessionId,
        });
      }
      return result;
    } catch (nextError) {
      if (isSessionBusyError(nextError)) {
        const refreshed = await activeRunsQuery.refetch();
        const active = refreshed.data?.items.some((run) => run.sessionId === sessionId) ?? false;
        if (active) {
          useSessionActivityStore.getState().setRunStatus(workspaceId, sessionId, { type: "busy" });
          if (isCurrentSurface()) {
            setError(null);
            setAwaitingAssistantBaseline(null);
            toast.info(fileHost ? t("file_window.session_busy") : "This session is already running. You can stop it or queue this message.");
          }
          return { outcome: "cancelled", reason: "context_changed" } as const;
        }
      }
      const parsed = parseSessionError(nextError);
      captureAnalyticsEvent("task_send_failed", {});
      // TIPS: SessionSurface is reused when switching tabs. A late rejection
      // belongs to the captured session and must never repaint the new tab.
      if (isCurrentSurface()) {
        setError(parsed);
        setAwaitingAssistantBaseline(null);
      }
      useSessionActivityStore.getState().setError(workspaceId, sessionId, parsed.message);
      throw nextError;
    } finally {
      inFlightSendIdentitiesRef.current.delete(surfaceIdentity);
    }
  }, [fileHost, imageDefaultsKey, activeRunsQuery.refetch, appendComposerHistory, promptSuggestions.dismiss, props.onSendDraft, props.sessionId, props.taskSubmissionDisabled, props.workspaceId, props.workspaceRoot, props.client, queryClient, renderedMessages.length]);

  const clearComposer = useCallback((release = false) => {
    const ids = getComposerOfficeGroups(useComposerStateStore.getState(), props.sessionId).flatMap((group) => group.references.map((ref) => ref.referenceId));
    clearComposerSession(props.sessionId);
    if (release) {
      const referenceIds = releasableOfficeReferences(useComposerStateStore.getState(), props.sessionId, ids);
      if (referenceIds.length) void props.client.releaseOfficeSelections(props.workspaceId, props.sessionId, referenceIds).catch(() => {});
    }
    props.onDraftChange(buildDraft("", []));
  }, [buildDraft, clearComposerSession, props.onDraftChange, props.sessionId, props.workspaceId, props.client]);

  // Initial send (agent idle) and explicit "Steer" follow-up (agent busy)
  // share the same immediate path.
  const submitComposerDraft = useCallback(async (
    submission: ComposerSubmissionOptions = { delivery: "start" },
    videoChat?: "motion" | "hyperframes",
    officePlugin?: OfficePluginKind,
    designTask?: {instruction:string;messageID:string;accepted():void},
  ) => {
    if (officePlugin && (props.taskSubmissionDisabled || !officePluginsAvailable || chatStreaming || imageGeneration || videoGeneration || props.selectedAgent?.trim().toLowerCase() === "plan")) {
      throw new Error(t("composer.office_plugin_unavailable"));
    }
    if (!videoChat && (props.taskSubmissionDisabled || (imageGeneration && !effectiveImageGeneration.selection) || (videoGeneration && !effectiveVideoGeneration.selection))) return;
    const surfaceIdentity = `${props.workspaceId}:${props.sessionId}`;
    const originalDraft = draft;
    const text = stripOfficePluginTokens(originalDraft).trim();
    if (!videoChat && !text && attachments.length === 0) return;
    let nextDraft = buildDraft(text, attachments);
    let projectDescription = "";
    let workshopEdit: WorkshopEditTurn | undefined;
    let workshopImage: { accepted(): boolean } | undefined;
    const plainText = nextDraft.parts.map(part => part.type === "text" || part.type === "paste" ? part.text : "").join("").trim();
    const musicRequest = musicEdit && !videoChat && !designTask && !officePlugin && !chatStreaming && submission.delivery === "start" &&
      !imageGeneration && !videoGeneration && !attachments.length && !nextDraft.command && nextDraft.mode !== "shell" &&
      props.selectedAgent?.trim().toLowerCase() !== "plan" && text === originalDraft.trim() && !text.includes("[cloud-doc ") &&
      nextDraft.parts.every(part => part.type === "text" || part.type === "paste") && (musicFollowUp(plainText) || musicEdit.advice?.(plainText));
    const workshop = workshopChat ?? (musicRequest ? musicEdit : null);
    if (workshop) {
      if (workshop.pending) { toast.info(t("composer.workshop_wait")); return; }
      if (!workshop.instruction) { toast.warning(t("desktop_plugins.workshop_needed")); return; }
      projectDescription = plainText;
      if (workshop.id === musicId && !workshop.editing && projectDescription.length > 5000) { toast.warning(t("composer.music_too_long")); return; }
      if (videoChat || designTask || officePlugin || chatStreaming || submission.delivery !== "start" ||
          imageGeneration || videoGeneration || (attachments.length && !workshop.prepareImage) || nextDraft.command || nextDraft.mode === "shell" ||
          props.selectedAgent?.trim().toLowerCase() === "plan" || text !== originalDraft.trim() ||
          nextDraft.parts.some(part => part.type !== "text" && part.type !== "paste") || (!projectDescription && !attachments.length) ||
          /^[!/]/.test(projectDescription) || projectDescription.includes("[cloud-doc ")) {
        toast.warning(t(workshop.prepareImage ? "composer.workshop_conflict" : "composer.workshop_text_only"));
        return;
      }
      if (attachments.length && workshop.prepareImage) {
        if (checkingImage.current.has(surfaceIdentity) || inFlightSendIdentitiesRef.current.has(surfaceIdentity)) return;
        checkingImage.current.add(surfaceIdentity);
        try {
          const turn = await workshopImageTurn(nextDraft, projectDescription);
          const state = useComposerStateStore.getState();
          if (activeSurfaceIdentityRef.current !== surfaceIdentity || getComposerDraft(state, props.sessionId) !== originalDraft ||
              !sameAttachments(getComposerAttachments(state, props.sessionId), attachments)) return;
          try { workshopImage = workshop.prepareImage(projectDescription, turn.image); }
          catch { toast.warning(t("composer.workshop_image_failed")); return; }
          nextDraft = turn.message;
          submission = { delivery: "start", syntheticText: turn.syntheticText };
        } catch { toast.warning(t("composer.workshop_image_limits")); return; }
        finally { checkingImage.current.delete(surfaceIdentity); }
      } else {
        try {
          workshopEdit = workshop.prepare?.(projectDescription);
          submission = { delivery: "start", messageID: workshopEdit?.messageID,
            syntheticText: workshopEdit?.instruction ?? workshopCreation(workshop.id, workshop.creationInstruction?.(projectDescription) ?? workshop.instruction) };
        } catch { toast.warning(t("composer.workshop_edit_failed")); return; }
      }
    }
    if (designTask) {
      if (fileHost || props.isRemoteWorkspace || props.isSandboxWorkspace || chatStreaming || imageGeneration || videoGeneration || attachments.length || nextDraft.command || nextDraft.mode === 'shell' || props.selectedAgent?.toLowerCase()==='plan') throw Error('请在可编辑的本地会话中发送纯文本设计需求。');
      submission = {delivery:'start',messageID:designTask.messageID,syntheticText:designTask.instruction};
    }
    if (imageGeneration && (imageIssue || !validImagePrompt(nextDraft) || !nextDraft.imageGeneration || submission.delivery === "steer")) {
      toast.warning(t(imageIssue ?? "image.prompt"));
      return;
    }
    const sentAttachments = attachments;
    try {
      let startDelivery: (() => void) | undefined;
      if (officePlugin) {
        if (!text || nextDraft.command || nextDraft.mode === "shell") throw new Error(t("composer.office_plugin_unavailable"));
        submission = { delivery: "start", syntheticText: officePluginInstruction(officePlugin) };
      }
      if (videoChat) {
        if (props.taskSubmissionDisabled || chatStreaming || fileHost || props.isRemoteWorkspace || props.isSandboxWorkspace) {
          throw new Error(videoChat === "motion" ? "当前会话暂不能发送 视频动效工坊 请求。" : t("composer.hyperframes_generation_unavailable"));
        }
        const originalText = nextDraft.parts.map((part) => part.type === "text" || part.type === "paste" ? part.text : "").join("");
        if (!originalText.trim() || nextDraft.command || nextDraft.mode === "shell" || attachments.length || imageGeneration || videoGeneration ||
            nextDraft.parts.some((part) => part.type !== "text" && part.type !== "paste" &&
              !(videoChat === "hyperframes" && part.type === "capability" && composerCapabilityToken(part.kind, part.name) === hyperFramesToken))) {
          if (videoChat === "hyperframes") throw new Error(t("composer.hyperframes_text_only"));
          throw new Error("视频动效工坊 仅接受分镜文字或直接输入的 MP4 路径／HTTPS 链接，请移除附件、提及或命令。");
        }
        if (originalText.includes("[cloud-doc ")) throw new Error(videoChat === "motion" ? "请移除云文档引用，再发送 视频动效工坊 请求。" : t("composer.hyperframes_text_only"));
        const turnId = createMotionChatTurnId();
        if (videoChat === "hyperframes") {
          if (!props.prepareHyperFrames) throw new Error(t("composer.hyperframes_generation_unavailable"));
          const prepared = await props.prepareHyperFrames(props.sessionId, turnId);
          submission = { delivery: "start", messageID: turnId, syntheticText: hyperFramesInstruction + prepared.context };
          startDelivery = prepared.start;
        } else {
          if (!props.prepareMotionChat) throw new Error("当前会话暂不能发送 视频动效工坊 请求。");
          const sources = motionChatSources(originalText);
          submission = { delivery: "start", messageID: turnId, syntheticText: motionChatInstruction(sources) };
          startDelivery = props.prepareMotionChat(props.sessionId, turnId, sources);
        }
      }
      officeSubmissionFromDraft(nextDraft);
      if (fileHost && (nextDraft.command || nextDraft.mode === "shell" || submission.delivery !== "start")) throw new Error(t("file_window.operation_unavailable"));
      if (nextDraft.command && nextDraft.parts.some((part) => part.type === "office-selection")) throw new Error("选区修改要求请单独发送，不与快捷指令混用");
      if (isNewSessionCommand(nextDraft.command)) {
        const sessionId = await props.onCreateNewSession();
        if (!sessionId) return;
        const currentState = useComposerStateStore.getState();
        const currentDraft = getComposerDraft(currentState, props.sessionId);
        const currentAttachments = getComposerAttachments(currentState, props.sessionId);
        if (currentDraft === originalDraft && sameAttachments(currentAttachments, sentAttachments)) {
          clearComposer();
          sentAttachments.forEach(revokeAttachmentPreview);
        }
        return;
      }

      const compactCommand = isCompactSessionCommand(nextDraft.command);
      setSubmissionPendingIdentity(surfaceIdentity);
      recordInspectorEvent("task_submission.preparation", {
        workspaceId: props.workspaceId,
        sessionId: props.sessionId,
        delivery: submission.delivery ?? "start",
        phase: "started",
      });
      const pendingSend = sendDraft(nextDraft, submission);
      // `/compact` is an action rather than conversational input. Clear it as
      // soon as the compaction run starts so the composer does not keep showing
      // a command that is already executing during the potentially long request.
      if (compactCommand) {
        const currentState = useComposerStateStore.getState();
        const currentDraft = getComposerDraft(currentState, props.sessionId);
        const currentAttachments = getComposerAttachments(currentState, props.sessionId);
        if (currentDraft === originalDraft && sameAttachments(currentAttachments, sentAttachments)) {
          clearComposer();
        }
      }
      const result = await pendingSend;
      if (result.outcome === "blocked" || result.outcome === "cancelled") {
        if (designTask) throw Error('设计任务未发送，请重试。');
        if (officePlugin) throw new Error(t("composer.office_plugin_unavailable"));
        if (videoChat) throw new Error(`${videoChat === "motion" ? "视频动效工坊" : t("hyperframes.title")} 消息未发送，请检查会话状态后重试。`);
        return;
      }
      startDelivery?.();
      const currentState = useComposerStateStore.getState();
      const currentDraft = getComposerDraft(currentState, props.sessionId);
      const currentAttachments = getComposerAttachments(currentState, props.sessionId);
      const currentInstructions = getComposerOfficeGroups(currentState, props.sessionId).map((group) => group.instruction);
      if (workshopImage) {
        if (!sameAttachments(currentAttachments, sentAttachments)) return;
        try {
          if (!workshopImage.accepted()) { toast.warning(t("composer.workshop_image_failed")); return; }
        } catch { toast.warning(t("composer.workshop_image_failed")); return; }
      }
      const sentInstructions = nextDraft.parts.filter((part) => part.type === "office-selection").map((part) => part.instruction);
      if ((currentState.sessions[props.sessionId]?.imageGeneration ?? null) === imageGeneration && currentDraft === originalDraft && sameAttachments(currentAttachments, sentAttachments) && JSON.stringify(currentInstructions) === JSON.stringify(sentInstructions)) {
        clearComposer(true);
        sentAttachments.forEach(revokeAttachmentPreview);
      } else {
        // If typing continued during admission, consume only the first-turn chip.
        if (workshopImage) {
          currentState.setDraft(props.sessionId, currentDraft.replaceAll(`[attachment ${sentAttachments[0].id}]`, ""));
          setComposerAttachments(props.sessionId, []);
          sentAttachments.forEach(revokeAttachmentPreview);
        }
        if (imageGeneration && currentState.sessions[props.sessionId]?.imageGeneration === imageGeneration) {
          currentState.setImageMode(props.sessionId, null);
        }
        if (videoChat === "hyperframes" && originalDraft.includes(hyperFramesToken) && currentDraft.includes(hyperFramesToken)) {
          currentState.setDraft(props.sessionId, currentDraft.replaceAll(hyperFramesToken, ""));
        }
        const retainedIds = new Set(currentAttachments.map((attachment) => attachment.id));
        sentAttachments
          .filter((attachment) => !retainedIds.has(attachment.id))
          .forEach(revokeAttachmentPreview);
      }
      designTask?.accepted();
      if (workshopEdit) {
        void workshopEdit.accepted(async signal => (await props.client.getSessionSnapshot(props.workspaceId, props.sessionId, { limit: 32, signal })).item);
      } else if (!workshopImage) workshopChat?.accepted(projectDescription);
    } catch (nextError) {
      if (imageGeneration && nextError instanceof ImageReceiptUnknown) rememberImageReceipt(imageGeneration, nextDraft);
      if (activeSurfaceIdentityRef.current === surfaceIdentity) {
        setError(parseSessionError(nextError));
      }
      if (videoChat) {
        toast.error(nextError instanceof Error ? nextError.message : "消息发送失败。");
        throw nextError;
      }
      if (officePlugin) throw nextError;
    } finally {
      setSubmissionPendingIdentity((current) => current === surfaceIdentity ? null : current);
      recordInspectorEvent("task_submission.preparation", {
        workspaceId: props.workspaceId,
        sessionId: props.sessionId,
        delivery: submission.delivery ?? "start",
        phase: "finished",
      });
    }
  }, [workshopChat, musicEdit, props.client, imageIssue, fileHost, attachments, buildDraft, chatStreaming, clearComposer, draft, effectiveImageGeneration.selection, effectiveVideoGeneration.selection, imageGeneration, officePluginsAvailable, props.isRemoteWorkspace, props.isSandboxWorkspace, props.onCreateNewSession, props.prepareHyperFrames, props.prepareMotionChat, props.selectedAgent, props.sessionId, props.taskSubmissionDisabled, props.workspaceId, sendDraft, setComposerAttachments, videoGeneration]);

  // Goals are a local-workspace feature in the first release.
  const goalsAvailable = !fileHost && !props.isRemoteWorkspace && !props.isSandboxWorkspace;
  type Budget = import("../../../../app/lib/jugglework-server").PersistentBudget;
  type Criteria = import("../../../../app/lib/jugglework-server").JuggleWorkGoalCriterionInput[];
  const [goalDialog, setGoalDialog] = useState<{ sessionId: string; initial: GoalDraft; editing: boolean } | null>(null);
  const [persistentDrafts, setPersistentDrafts] = useState<Record<string, { budget: Budget; criteria?: Criteria } | undefined>>({});
  const persistentDraft = goalsAvailable ? persistentDrafts[props.sessionId] : undefined;
  const persistent = persistentDraft?.budget;
  const goalMode = Boolean(persistent);
  const setPersistent = useCallback((budget?: Budget) => {
    setPersistentDrafts((current) => ({
      ...current, [props.sessionId]: budget ? { ...current[props.sessionId], budget } : undefined,
    }));
  }, [props.sessionId]);
  const [goalError, setGoalError] = useState<string | null>(null);
  const [dismissedGoalId, setDismissedGoalId] = useState<string | null>(null);
  const sessionGoal = useSessionGoal({
    client: props.client,
    workspaceId: props.workspaceId,
    sessionId: props.sessionId,
    enabled: goalsAvailable,
    onRunStarted: () => {
      // The run was admitted by the server; mirror the normal send path so the
      // transcript and running controls pick it up without waiting for SSE.
      useSessionActivityStore.getState().setRunStatus(props.workspaceId, props.sessionId, { type: "busy" });
      setAwaitingAssistantBaseline(renderedMessages.length);
      void activeRunsQuery.refetch();
      void snapshotQuery.refetch();
    },
  });
  const goalRunOptions = useCallback(() => ({
    model: props.selectedModel,
    ...(props.modelVariant ? { variant: props.modelVariant } : {}),
  }), [props.modelVariant, props.selectedModel]);
  const goalRequestFailed = useCallback(() => setGoalError(t("goal.request_failed")), []);
  const openGoal = useCallback((budget: Budget = { minutes: 60 }) => {
    setGoalError(null);
    const existing = sessionGoal.goal;
    if (isGoalUnfinished(existing)) {
      setGoalDialog({ sessionId: props.sessionId, initial: goalDraftFromGoal(existing), editing: true });
      return;
    }
    if (props.selectedAgent?.trim().toLowerCase() === "plan") props.onSelectAgent(null);
    setImageGeneration(null);
    setVideoGeneration(null);
    setPersistent(budget);
  }, [props.sessionId, props.onSelectAgent, props.selectedAgent, sessionGoal.goal, setPersistent, setImageGeneration, setVideoGeneration]);
  const submitGoalEdit = useCallback((payload: { objective: string; criteria: Criteria }) => {
    setGoalError(null);
    if (!goalDialog?.editing) {
      if (!persistent) return;
      handleComposerDraftChange(payload.objective);
      setPersistentDrafts((current) => ({ ...current, [props.sessionId]: { budget: persistent, criteria: payload.criteria } }));
      setGoalDialog(null);
      return;
    }
    sessionGoal.edit.mutate(payload, { onSuccess: () => setGoalDialog(null), onError: goalRequestFailed });
  }, [goalDialog, persistent, handleComposerDraftChange, props.sessionId, goalRequestFailed, sessionGoal.edit]);
  const submitGoalFromComposer = useCallback((text: string, budget: Budget) => {
    if (sessionGoal.create.isPending || props.taskSubmissionDisabled) return;
    const block = goalComposerBlock({ text, attachmentCount: attachments.length, officeGroupCount: officeGroups.length, sessionRunning: chatStreaming });
    if (block === "empty") return;
    if (block === "text_only") { toast.warning(t("goal.mode_text_only")); return; }
    if (block === "too_long") { toast.warning(t("goal.objective_too_long", { max: GOAL_OBJECTIVE_MAX_CHARS })); return; }
    if (block === "busy") { toast.info(t("goal.mode_session_busy")); return; }
    const objective = text.trim();
    setGoalError(null);
    sessionGoal.create.mutate({
      persistent: budget,
      objective,
      criteria: persistentDraft?.criteria ?? [{ text: t("goal.default_criterion"), required: true }],
      run: goalRunOptions(),
    }, {
      onSuccess: (result) => {
        clearComposer();
        setPersistent();
        setDismissedGoalId(null);
        if (result.startError) setGoalError(t("goal.start_failed"));
      },
      onError: goalRequestFailed,
    });
  }, [attachments.length, chatStreaming, clearComposer, goalRequestFailed, goalRunOptions, officeGroups.length, props.taskSubmissionDisabled, sessionGoal.create, setPersistent, persistentDraft]);
  const handleSend = useCallback(async () => {
    const request = goalsAvailable ? persistentCommand(draft) : null;
    if (workshopChat && (persistent || request !== null)) { toast.warning(t("composer.workshop_text_only")); return; }
    if (request !== null || persistent) {
      if (isGoalUnfinished(sessionGoal.goal) || request === "") {
        if (request === "") handleComposerDraftChange("");
        openGoal(persistent);
        return;
      }
      const budget = persistent ?? { minutes: 60 };
      if (!persistent) openGoal(budget);
      submitGoalFromComposer(request ?? draft, budget);
      return;
    }
    await submitComposerDraft();
  }, [workshopChat, goalsAvailable, draft, persistent, sessionGoal.goal, handleComposerDraftChange, openGoal, submitComposerDraft, submitGoalFromComposer]);
  const visibleGoal = goalsAvailable && sessionGoal.goal && sessionGoal.goal.id !== dismissedGoalId ? sessionGoal.goal : null;
  const goalPending = sessionGoal.lifecycle.isPending || sessionGoal.continueGoal.isPending || sessionGoal.create.isPending;
  const goalCard = visibleGoal ? (
    <GoalCard
      goal={visibleGoal}
      sessionRunning={chatStreaming}
      pending={goalPending}
      error={goalError}
      onContinue={() => { setGoalError(null); sessionGoal.continueGoal.mutate(goalRunOptions(), { onError: goalRequestFailed }); }}
      onPause={() => sessionGoal.lifecycle.mutate({ type: "pause" }, { onError: goalRequestFailed })}
      onResume={() => sessionGoal.lifecycle.mutate({ type: "resume" }, { onError: goalRequestFailed })}
      onEdit={() => openGoal()}
      onComplete={() => {
        const unmet = visibleGoal.criteria.some((criterion) => criterion.required && criterion.status === "pending");
        if (unmet && !window.confirm(t("goal.confirm_complete"))) return;
        sessionGoal.lifecycle.mutate({ type: "complete", override: unmet }, { onError: goalRequestFailed });
      }}
      onCancel={() => {
        if (!window.confirm(t("goal.confirm_cancel"))) return;
        sessionGoal.lifecycle.mutate({ type: "cancel" }, { onError: goalRequestFailed });
      }}
      onDismiss={() => setDismissedGoalId(visibleGoal.id)}
    />
  ) : null;

  const handleSendOffice = useCallback(async (kind: OfficePluginKind) => {
    try {
      if (goalMode) throw new Error(t("composer.office_plugin_unavailable"));
      await submitComposerDraft({ delivery: "start" }, undefined, kind);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("composer.office_plugin_unavailable"));
      throw error;
    }
  }, [goalMode, submitComposerDraft]);

  const handleSteer = useCallback(async () => {
    if (fileHost || workshopChat) return;
    if (goalMode) { toast.info(t("goal.mode_session_busy")); return; }
    setSteering(true);
    await submitComposerDraft({ delivery: "steer", admissionId: `local-steer-${crypto.randomUUID()}` });
  }, [fileHost, workshopChat, goalMode, submitComposerDraft]);

  const handleRetryCloudSubmission = useCallback(() => {
    if (draft.trim() || attachments.length > 0) {
      void handleSend();
      return;
    }
    cloudQueueBlockedRef.current = false;
    setCloudQueueRetryVersion((version) => version + 1);
  }, [attachments.length, draft, handleSend]);

  // Queue: hold the draft locally and clear the composer. The drain effect
  // sends it once the session reports idle.
  const handleQueue = useCallback(async () => {
    if (workshopChat) { toast.info(t("composer.workshop_text_only")); return; }
    if (fileHost) { toast.info(t("file_window.session_busy")); return; }
    // A busy session cannot start a goal; queuing the text would send it as a plain follow-up.
    if (goalMode || (goalsAvailable && persistentCommand(draft) !== null)) { toast.info(t("goal.mode_session_busy")); return; }
    if (props.taskSubmissionDisabled) return;
    if ((imageGeneration && !effectiveImageGeneration.selection) || (videoGeneration && !effectiveVideoGeneration.selection)) return;
    const text = draft.trim();
    if (!text && attachments.length === 0) return;
    const nextDraft = buildDraft(text, attachments);
    if (imageGeneration && (imageIssue || !nextDraft.imageGeneration || !validImagePrompt(nextDraft))) {
      toast.warning(t(imageIssue ?? "image.prompt"));
      return;
    }
    let finishOfficeSubmission: () => string[] = () => [];
    try {
      const selection = officeSubmissionFromDraft(nextDraft);
      finishOfficeSubmission = useComposerStateStore.getState().holdOfficeSubmission(props.sessionId, selection.officeSelectionRefs ?? []);
      if (selection.officeSelectionRefs?.length) await props.client.validateOfficeSelections(props.workspaceId, props.sessionId, selection.officeSelectionRefs);
      appendQueuedDraft(props.sessionId, nextDraft, props.queueContext ? {
        ...props.queueContext, workspaceId: props.workspaceId, endpoint: props.opencodeBaseUrl,
      } : undefined);
      queueWaitsForIdleRef.current = true;
      const current = useComposerStateStore.getState();
      const instructions = nextDraft.parts.filter((part) => part.type === "office-selection").map((part) => part.instruction);
      if ((current.sessions[props.sessionId]?.imageGeneration ?? null) === imageGeneration && getComposerDraft(current, props.sessionId) === draft && sameAttachments(getComposerAttachments(current, props.sessionId), attachments) &&
        JSON.stringify(getComposerOfficeGroups(current, props.sessionId).map((group) => group.instruction)) === JSON.stringify(instructions)) clearComposer();
    } catch (error) { setError(parseSessionError(error)); }
    finally {
      const referenceIds = finishOfficeSubmission();
      if (referenceIds.length) void props.client.releaseOfficeSelections(props.workspaceId, props.sessionId, referenceIds).catch(() => {});
    }
  }, [workshopChat, goalMode, goalsAvailable, imageIssue, fileHost, appendQueuedDraft, attachments, buildDraft, clearComposer, draft, effectiveImageGeneration.selection, effectiveVideoGeneration.selection, imageGeneration, props.sessionId, props.workspaceId, props.client, props.taskSubmissionDisabled, props.queueContext, props.opencodeBaseUrl, videoGeneration]);

  useEffect(() => {
    if (!officeSend || props.taskSubmissionDisabled || sending) return;
    useComposerStateStore.getState().consumeOfficeSend(props.sessionId, officeSend);
    if (chatStreaming) void handleQueue();
    else void handleSend();
  }, [officeSend, props.taskSubmissionDisabled, props.sessionId, sending, chatStreaming, handleQueue, handleSend]);

  const removeQueuedDraft = useCallback((id: string) => {
    const removed = removeQueuedDraftFromStore(props.sessionId, id);
    removed?.draft.attachments.forEach(revokeAttachmentPreview);
    const ids = removed?.draft.parts.flatMap((part) => part.type === "office-selection" ? part.references.map((ref) => ref.referenceId) : []) ?? [];
    const referenceIds = releasableOfficeReferences(useComposerStateStore.getState(), props.sessionId, ids);
    if (referenceIds.length) void props.client.releaseOfficeSelections(props.workspaceId, props.sessionId, referenceIds).catch(() => {});
  }, [props.sessionId, props.workspaceId, props.client, removeQueuedDraftFromStore]);

  const editQueuedDraft = useCallback((id: string) => {
    if (draft.trim() || attachments.length > 0) {
      toast.warning(t("composer.queued_edit_requires_empty"));
      return;
    }
    const edited = editQueuedDraftInStore(props.sessionId, id);
    if (!edited) return;
    window.setTimeout(() => {
      composerShellRef.current?.querySelector<HTMLElement>("[contenteditable='true']")?.focus();
    }, 0);
  }, [attachments.length, draft, editQueuedDraftInStore, props.sessionId]);

  // Promote one queued follow-up into the currently running task. The shared
  // drain lock makes the claim exclusive with the automatic FIFO drain during
  // busy-to-idle transitions, while stable IDs keep row reordering harmless.
  const steerQueuedDraft = useCallback(async (id: string) => {
    if (fileHost) return;
    if (props.taskSubmissionDisabled || drainingQueueRef.current) return;
    const currentQueue = getComposerQueuedDrafts(useComposerStateStore.getState(), props.sessionId);
    const originalIndex = currentQueue.findIndex((item) => item.id === id);
    if (originalIndex < 0) return;
    if (!canSteerQueuedDraft(currentQueue[originalIndex]!.draft)) return;
    if (!useComposerStateStore.getState().claimQueue(props.sessionId, id)) return;

    const previouslyWaitingForIdle = queueWaitsForIdleRef.current;
    drainingQueueRef.current = true;
    queueWaitsForIdleRef.current = false;
    queuedRunObservedBusyRef.current = chatStreaming;
    setSteeringQueuedDraftId(id);
    if (chatStreaming) setSteering(true);

    const claimed = removeQueuedDraftFromStore(props.sessionId, id);
    if (!claimed) {
      useComposerStateStore.getState().releaseQueue(props.sessionId, id);
      drainingQueueRef.current = false;
      queueWaitsForIdleRef.current = previouslyWaitingForIdle;
      setSteeringQueuedDraftId(null);
      return;
    }

    let accepted = false;
    const restoreSteered = () => {
      if (useComposerStateStore.getState().queueClaims[props.sessionId] !== id) return;
      restoreQueuedDraft(props.sessionId, { ...claimed, blockedReason: t("composer.queued_send_failed") }, originalIndex);
    };
    try {
      const result = await sendDraft(claimed.draft, { delivery: "steer", admissionId: claimed.id, claimId: claimed.id });
      if (result.outcome === "blocked") {
        cloudQueueBlockedRef.current = true;
        restoreSteered();
      } else if (result.outcome === "cancelled") {
        restoreSteered();
      } else {
        accepted = true;
        claimed.draft.attachments.forEach(revokeAttachmentPreview);
      }
    } catch {
      restoreSteered();
    } finally {
      useComposerStateStore.getState().releaseQueue(props.sessionId, id);
      drainingQueueRef.current = false;
      queueWaitsForIdleRef.current = accepted
        ? queuedRunObservedBusyRef.current
        : previouslyWaitingForIdle;
      if (!accepted && chatStreaming) setSteering(false);
      setSteeringQueuedDraftId(null);
      setQueueDrainVersion((version) => version + 1);
    }
  }, [fileHost, chatStreaming, props.sessionId, props.taskSubmissionDisabled, removeQueuedDraftFromStore, restoreQueuedDraft, sendDraft]);

  const runAbort = useCallback(async () => {
    if (!chatStreaming) return;
    setError(null);
    // Stop means stop: drop queued follow-ups before aborting, otherwise the
    // queue-drain effect below re-prompts the agent the moment the abort
    // lands and the session reports idle (#2014).
    clearQueuedSessionDrafts(props.client, props.workspaceId, props.sessionId);
    // The prompt was sent through a directory-scoped client (session-route
    // passes the workspace root), so the abort must target the same scope —
    // without it the server resolves the default project, finds no live run,
    // and answers `200: false` while the stream keeps going (#2014).
    const aborted = await abortSessionSafe(
      opencodeClient,
      props.sessionId,
      props.workspaceRoot.trim() || undefined,
    );
    const refreshedActiveRuns = await activeRunsQuery.refetch();
    if (!aborted) {
      const coordinatorStillActive = refreshedActiveRuns.data?.items.some(
        (run) => run.sessionId === props.sessionId,
      ) ?? false;
      if (shouldReportAbortFailure({
        abortRequested: aborted,
        activeRunsRefreshSucceeded: refreshedActiveRuns.isSuccess,
        coordinatorActive: coordinatorStillActive,
      })) {
        setError({ message: t("session.stop_failed") });
        return;
      }
      // TIPS: abort=false 也可能表示模型报错后运行已自行结束。权威运行列表确认无活动任务时，
      // 将停止操作视为幂等成功，收敛本地旧 busy/retry，而不是向用户误报停止失败。
      useSessionActivityStore.getState().setRunStatus(props.workspaceId, props.sessionId, IDLE_STATUS);
      queryClient.setQueryData(statusQueryKey, IDLE_STATUS);
      setAwaitingAssistantBaseline(null);
      await snapshotQuery.refetch();
      return;
    }
    useSessionActivityStore.getState().markFinishReason(props.workspaceId, props.sessionId, "user_cancelled");
    captureAnalyticsEvent("task_run_stopped", {});
    await snapshotQuery.refetch();
  }, [activeRunsQuery.refetch, chatStreaming, clearQueuedDrafts, opencodeClient, props.sessionId, props.workspaceId, props.workspaceRoot, queryClient, queuedDrafts, snapshotQuery.refetch, statusQueryKey]);

  const stopGuard = useMemo(() => createStopGuard({ onPendingChange: setStopPending }), []);
  const handleAbort = useCallback(async () => {
    workshopChat?.cancel();
    musicEdit?.cancel();
    // One Stop at a time; if it is unresolved after the window, re-read the
    // server's run list and the snapshot so stale-projection recovery can act.
    await stopGuard.run({
      chatStreaming,
      abort: runAbort,
      onTimeout: () => {
        void activeRunsQuery.refetch();
        void snapshotQuery.refetch();
      },
    });
  }, [workshopChat, musicEdit, activeRunsQuery.refetch, chatStreaming, runAbort, snapshotQuery.refetch, stopGuard]);

  const handleDismissError = useCallback(() => {
    setError(null);
    useSessionActivityStore.getState().clearError(props.workspaceId, props.sessionId);
  }, [props.sessionId, props.workspaceId]);

  // Queue eligibility lives with the queued draft, not a component-local
  // busy-to-idle latch. A remounted surface can resume after the coordinator
  // confirms idle. Shared claims protect multiple retained surfaces.
  useEffect(() => {
    if (fileHost) return;
    if (chatStreaming) {
      if (drainingQueueRef.current) queuedRunObservedBusyRef.current = true;
      queueWaitsForIdleRef.current = queuedDrafts.length > 0;
      return;
    }
    if (!shouldDrainQueuedTask({
      queuedCount: queuedDrafts.length,
      chatStreaming,
      liveStatus: liveStatus.type,
      waitingForIdle: activeRunsQuery.isSuccess && !activeRunsQuery.isFetching && coordinatorRun === null,
      draining: drainingQueueRef.current,
      blocked: cloudQueueBlockedRef.current,
    })) return;
    if (props.taskSubmissionDisabled) return;
    const target = queuedDrafts[0];
    if (!target || target.blockedReason || target.petWorkspaceId || target.petBlockedReason || isSessionSubmissionPreparing(props.workspaceId, props.sessionId)) return;
    const queueStore = useComposerStateStore.getState();
    if (queueStore.queuedDrafts[props.sessionId]?.[0] !== target) return;
    if (!queueStore.claimQueue(props.sessionId, target.id)) return;
    drainingQueueRef.current = true;
    queueWaitsForIdleRef.current = false;
    queuedRunObservedBusyRef.current = false;
    const claimed = removeQueuedDraftFromStore(props.sessionId, target.id);
    if (!claimed) {
      queueStore.releaseQueue(props.sessionId, target.id);
      drainingQueueRef.current = false;
      return;
    }
    const restoreClaimed = () => {
      if (useComposerStateStore.getState().queueClaims[props.sessionId] !== target.id) return;
      restoreQueuedDraft(props.sessionId, { ...claimed, blockedReason: t("composer.queued_send_failed") });
    };
    void (async () => {
      try {
        const result = await sendDraft(claimed.draft, { delivery: "start", claimId: claimed.id });
        if (result.outcome === "blocked") {
          cloudQueueBlockedRef.current = true;
          restoreClaimed();
        } else if (result.outcome === "cancelled") {
          restoreClaimed();
        } else {
          claimed.draft.attachments.forEach(revokeAttachmentPreview);
        }
      } catch {
        restoreClaimed();
      } finally {
        queueStore.releaseQueue(props.sessionId, target.id);
        drainingQueueRef.current = false;
        // If a run was observed, wait for its next idle transition. If status
        // propagation has not arrived yet, the busy branch above will arm it.
        queueWaitsForIdleRef.current = queuedRunObservedBusyRef.current;
        setQueueDrainVersion((version) => version + 1);
      }
    })();
  }, [fileHost, activeRunsQuery.isSuccess, activeRunsQuery.isFetching, coordinatorRun, chatStreaming, cloudQueueRetryVersion, liveStatus.type, props.sessionId, props.workspaceId, props.taskSubmissionDisabled, queueDrainVersion, queuedDrafts, removeQueuedDraftFromStore, restoreQueuedDraft, sendDraft]);

  useEffect(() => {
    if (props.cloudMcpSubmissionState.status !== "failed") {
      cloudQueueBlockedRef.current = false;
    }
  }, [props.cloudMcpSubmissionState.status]);

  useEffect(() => {
    props.onDraftChange(buildDraft(draft, attachments));
  }, [attachments, buildDraft, draft, props.onDraftChange]);

  const openImageDraft = async (turn: SessionImageTurn, action: ImageAction) => {
    const { sessionId, workspaceId } = props;
    const current = () => useComposerStateStore.getState().sessions[sessionId];
    const before = current();
    if (draft.trim() || attachments.length || imageGeneration || videoGeneration || goalMode || officeGroups.length) {
      toast.warning(t("composer.queued_edit_requires_empty"));
      return;
    }
    const model = imageGenerationModels.find(item => imageModelKey(item) === imageModelKey(turn.request.model));
    const source = turn.artifact;
    if (action === "edit" && !source?.digest) { toast.error(t("image.missing")); return; }
    try {
      const references = action === "edit" ? [{ path: source!.path, digest: source!.digest! }] : turn.request.references;
      const restored = await restoreImageReferences(props.client, workspaceId, references);
      if (activeSurfaceIdentityRef.current !== surfaceIdentity || before !== current()) {
        restored.forEach(revokeAttachmentPreview);
        return;
      }
      setImageGeneration({
        model: turn.request.model, modelName: model?.modelName ?? turn.request.model.modelID,
        providerName: model?.providerName ?? turn.request.model.providerID,
        sessionImageJobs: true, managedScope: model && isManagedMediaModel(model) ? currentMediaScope : undefined,
        aspectRatio: turn.request.aspectRatio, style: action === "edit" ? "auto" : turn.request.style,
      });
      setComposerAttachments(sessionId, restored);
      setComposerDraft(sessionId, (action === "edit" ? "" : turn.request.prompt) +
        restored.map(attachment => "[attachment " + attachment.id + "]").join(""));
      requestComposerFocus(sessionId, "control");
      if (action === "redo") toast.info(t("image.cost"));
    } catch {
      toast.error(t("image.missing"));
    }
  };

  const handleAttachFiles = (files: File[]) => {
    if (workshopChat && (!workshopChat.prepareImage || files.length !== 1 || attachments.length || !/^image\/(png|jpeg|webp)$/.test(files[0].type))) {
      toast.warning(t(workshopChat.prepareImage ? "composer.workshop_image_limits" : "composer.workshop_text_only"));
      return;
    }
    if (!props.attachmentsEnabled && !imageGeneration?.sessionImageJobs) {
      toast.warning(props.attachmentsDisabledReason ?? "Attachments are unavailable.");
      return;
    }
    const oversized = files.filter((file) => file.size > 25 * 1024 * 1024);
    const sized = imageGeneration ? files : files.filter((file) => file.size <= 25 * 1024 * 1024);
    if (oversized.length && !imageGeneration) {
      toast.warning(
        oversized.length === 1 ? `${oversized[0]?.name ?? "File"} is too large` : `${oversized.length} files are too large`,
        { description: "Files over 25 MB were skipped." },
      );
    }
    const unreadable = imageGeneration ? [] : sized.filter((file) => !isAttachmentFileReadable(file));
    const accepted = imageGeneration ? sized : sized.filter(isAttachmentFileReadable);
    if (unreadable.length) {
      // TIPS: 模型不可读的二进制文件（如 zip）在 Electron 环境下可通过 webUtils 获取完整路径，
      // 直接将路径作为文本插入输入框（类似终端粘贴路径），而非弹警告拒绝。
      const electronBridge = (window as Window & {
        __JUGGLEWORK_ELECTRON__?: { file?: { getPathForFile?: (file: File) => string } };
      }).__JUGGLEWORK_ELECTRON__;
      const paths = unreadable
        .map((file) => {
          // 优先使用 Electron 32+ 的 webUtils.getPathForFile（替代已废弃的 File.path）
          try {
            const p = electronBridge?.file?.getPathForFile?.(file);
            if (typeof p === "string" && p.trim()) return p.trim();
          } catch {
            // fallthrough to legacy
          }
          // 回退：旧版 Electron 的 File.path 扩展属性
          const legacy = (file as File & { path?: unknown }).path;
          return typeof legacy === "string" && legacy.trim() ? legacy.trim() : null;
        })
        .filter((p): p is string => p !== null);

      if (paths.length) {
        setComposerDraft(
          props.sessionId,
          `${draft}${draft && !draft.endsWith("\n") ? "\n" : ""}${paths.join("\n")}`,
        );
      } else {
        toast.warning(
          unreadable.length === 1
            ? `${unreadable[0]?.name ?? "File"} has a format the model can't read`
            : `${unreadable.length} files have formats the model can't read`,
          { description: t("composer.any_file_type_supported") },
        );
      }
    }
    if (!accepted.length) return;
    const next = accepted.map((file) => {
      const metadata = resolveAttachmentFileMetadata(file);
      return {
        id: `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
        name: file.name,
        mimeType: metadata.mime,
        size: file.size,
        kind: metadata.kind,
        file,
        previewUrl: metadata.kind === "image" ? URL.createObjectURL(file) : undefined,
      };
    });
    setComposerAttachments(props.sessionId, [...attachments, ...next]);
    // Inline attachment chips live in the draft as Lexical tokens (same
    // pattern as pasted-text chips), so they sit in the text flow.
    setComposerDraft(
      props.sessionId,
      `${draft}${next.map((attachment) => `[attachment ${attachment.id}]`).join("")}`,
    );
    return next.length > 0;
  };

  /** 点击输入栏文件时建立工作区副本，并在当前会话右侧打开；不发送消息。 */
  const handleOpenAttachment = async (attachment: ComposerAttachment) => {
    try {
      const path = await materializeComposerAttachment({ attachment, endpoint: { client: props.client, workspaceId: props.workspaceId }, sessionId: props.sessionId });
      const result = await props.client.resolveArtifacts(props.workspaceId, [{ kind: "file", value: path, name: attachment.name, preview: "external", confidence: 100, reason: "composer attachment" }]);
      const target = result.items.find((item) => item.kind === "file" && item.exists === true) as OpenTarget | undefined;
      if (!target) throw new Error(t("artifact.file_missing"));
      openArtifactTarget({ ...target, name: attachment.name });
    } catch (error) { toast.error(error instanceof Error ? error.message : t("office.open_failed")); }
  };

  const handleRemoveAttachment = (id: string) => {
    const target = attachments.find((item) => item.id === id);
    if (target?.previewUrl) {
      URL.revokeObjectURL(target.previewUrl);
    }
    setComposerAttachments(props.sessionId, attachments.filter((item) => item.id !== id));
    setComposerDraft(props.sessionId, draft.replaceAll(`[attachment ${id}]`, ""));
  };

  /**
   * 登记一枚能力标签的展开文案
   * TIPS: 同一能力重复插入只保留一份登记；名称+种类构成唯一键。
   */
  const handleRegisterCapability = (capability: ComposerCapabilityPart) => {
    const exists = capabilities.some(
      (item) => item.kind === capability.kind && item.name === capability.name && item.prompt === capability.prompt,
    );
    if (exists) return;
    const next = capabilities.filter(
      (item) => !(item.kind === capability.kind && item.name === capability.name),
    );
    setComposerCapabilities(props.sessionId, [...next, capability]);
  };

  const handleInsertMention = (kind: ComposerMentionKind, value: string) => {
    if (fileHost) return;
    // @agent mentions switch the session agent instead of inserting an agent
    // part. Agent parts are treated as *subagent* (task tool) calls by the
    // engine, which silently fails for primary agents and left every reply
    // coming from the default agent (#2101).
    if (kind === "agent") {
      setComposerDraft(props.sessionId, draft.replace(/@([^\s@]*)$/, ""));
      props.onSelectAgent(value);
      toast.success(t("composer.agent_selected", { agent: value }));
      return;
    }
    setComposerDraft(props.sessionId, draft.replace(/@([^\s@]*)$/, `@${encodeComposerMentionValue(value)} `));
    setComposerMentions(props.sessionId, { ...mentions, [value]: kind });
    // Pre-flight Computer Use permissions when an app is mentioned so missing
    // Accessibility / Screen Recording grants surface before send, not as a
    // mid-task failure. Only ever runs on macOS desktop (apps aren't offered
    // elsewhere); errors are silently ignored.
    if (kind === "app") {
      void (async () => {
        try {
          const status = (await desktopBridge.checkComputerUsePermissions()) as { ok?: boolean };
          if (status.ok === true) return;
          toast.warning(t("composer.computer_use_permissions_missing", { app: value }), {
            action: {
              label: t("composer.computer_use_permissions_setup"),
              onClick: () => void desktopBridge.openComputerUsePermissionSetup(),
            },
          });
        } catch {
          // Desktop bridge unavailable — nothing to pre-flight.
        }
      })();
    }
  };

  const createPastePart = (text: string) => {
    const id = `paste-${Math.random().toString(36).slice(2)}`;
    const lines = text.split(/\r?\n/).length;
    return { id, label: `${id.slice(-4)} · ${lines} lines`, text, lines };
  };

  const typeComposerText = useCallback(async (text: string) => {
    requestComposerFocus(props.sessionId, "control");
    setComposerDraft(props.sessionId, text);
    await waitForControl(40);
  }, [props.sessionId, setComposerDraft]);

  useEffect(() => {
    const handleVoiceTranscript = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const detail: unknown = event.detail;
      if (!detail || typeof detail !== "object" || Array.isArray(detail) || !("text" in detail) || typeof detail.text !== "string") return;
      const text = detail.text;
      void typeComposerText(text);
      props.onDraftChange(buildDraft(text, attachments));
      recordInspectorEvent("voice.transcript.applied", {
        workspaceId: props.workspaceId,
        sessionId: props.sessionId,
        length: text.length,
      });
    };
    window.addEventListener("jugglework:voice-transcript", handleVoiceTranscript);
    return () => window.removeEventListener("jugglework:voice-transcript", handleVoiceTranscript);
  }, [attachments, buildDraft, props.onDraftChange, props.sessionId, props.workspaceId, typeComposerText]);

  const composerSetTextControlAction = useMemo<JuggleWorkControlAction>(() => ({
    id: "composer.set_text",
    label: "Type into the composer",
    description: "Replace the current session draft and type the supplied text visibly.",
    effects: { data: "none", ui: "focus", external: false },
    sideEffect: "none",
    requiresArgs: true,
    args: [{ name: "text", type: "string", required: true, description: "Prompt text to place in the composer." }],
    previewArgs: { text: DEFAULT_COMPOSER_CONTROL_TEXT },
    targetRef: composerShellRef,
    execute: async (args, helpers) => {
      const text = controlTextArgument(args);
      helpers.setNarration(`Typing ${text.length.toLocaleString()} characters into the composer…`);
      await typeComposerText(text);
      props.onDraftChange(buildDraft(text, attachments));
      return { draftLength: text.length };
    },
  }), [attachments, buildDraft, props.onDraftChange, typeComposerText]);
  useControlAction(props.isControlTarget ? composerSetTextControlAction : null);

  const composerSendControlAction = useMemo<JuggleWorkControlAction>(() => ({
    id: "composer.send",
    label: "Send the composer prompt",
    description: "Send the currently visible composer draft to the active session.",
    sideEffect: "mutation",
    disabled: chatStreaming || props.taskSubmissionDisabled || props.modelUnavailable || (!draft.trim() && attachments.length === 0) || model.transitionState !== "idle",
    targetRef: composerShellRef,
    execute: async () => {
      await handleSend();
      return true;
    },
  }), [attachments.length, chatStreaming, draft, handleSend, model.transitionState, props.modelUnavailable, props.taskSubmissionDisabled]);
  useControlAction(props.isControlTarget ? composerSendControlAction : null);

  const composerStopControlAction = useMemo<JuggleWorkControlAction>(() => ({
    id: "composer.stop",
    label: "Stop the current run",
    description: "Stop the current streaming session run.",
    sideEffect: "mutation",
    disabled: !chatStreaming,
    targetRef: composerShellRef,
    execute: async () => {
      await handleAbort();
      return true;
    },
  }), [chatStreaming, handleAbort]);
  useControlAction(props.isControlTarget ? composerStopControlAction : null);

  const loadConnectCapabilityInventory = useCallback(async (options?: { refresh?: boolean }): Promise<ConnectCapabilityInventory> => {
    const settings = readDenSettings();
    const token = settings.authToken?.trim() ?? "";
    const organizationId = settings.activeOrgId?.trim() ?? "";
    if (!token || !organizationId) return EMPTY_CONNECT_CAPABILITY_INVENTORY;

    const scope = `${settings.baseUrl}\n${organizationId}`;
    if (!options?.refresh && connectInventoryCacheRef.current?.scope === scope) {
      try {
        return await connectInventoryCacheRef.current.promise;
      } catch {
        connectInventoryCacheRef.current = null;
        return EMPTY_CONNECT_CAPABILITY_INVENTORY;
      }
    }

    const client = createDenClient({ baseUrl: settings.baseUrl, token });
    const promise = listAssignedConnectCapabilities({ client, organizationId });
    connectInventoryCacheRef.current = { scope, promise };
    try {
      return await promise;
    } catch {
      if (connectInventoryCacheRef.current?.promise === promise) {
        connectInventoryCacheRef.current = null;
      }
      return EMPTY_CONNECT_CAPABILITY_INVENTORY;
    }
  }, []);

  const listCommands = useCallback(async (): Promise<SlashCommandOption[]> => {
    if (fileHost) return [];
    const localCommands = withBuiltinSlashCommands(
      await props.listCommands(),
      [
        {
          id: "builtin:new",
          name: "new",
          description: t("session.cmd_new_session_detail"),
          source: "command",
        },
        {
          id: "builtin:compact",
          name: "compact",
          description: t("app.compact_command_desc"),
          source: "command",
        },
      ],
    );
    try {
      const [connect, config] = await Promise.all([
        loadConnectCapabilityInventory(),
        props.client.getConfig(props.workspaceId),
      ]);
      const importedPluginIds = new Set(Object.keys(readWorkspaceCloudImports(config.jugglework).plugins));
      const localNames = new Set(localCommands.map((command) => command.name.trim().toLowerCase()));
      const cloudCommands = connect.commands.filter((command) =>
        !importedPluginIds.has(command.connectPluginId) && !localNames.has(command.name.trim().toLowerCase())
      );
      return [...localCommands, ...cloudCommands];
    } catch {
      // Cloud inventory is optional: losing access to Connect must not hide local commands.
      return localCommands;
    }
  }, [fileHost, loadConnectCapabilityInventory, props.client, props.listCommands, props.workspaceId]);

  const listSkills = async (): Promise<SkillCard[]> => {
    if (fileHost) return [];
    await props.ensureHostMarketplaceReady?.();
    const [response, connect, config] = await Promise.all([
      props.client.listSkills(props.workspaceId, { includeGlobal: true }),
      loadConnectCapabilityInventory(),
      props.client.getConfig(props.workspaceId),
    ]);
    const localSkills = (response.items ?? []).map((skill) => ({
      name: skill.name,
      path: skill.path,
      description: skill.description,
      trigger: skill.trigger,
      scope: skill.scope,
      origin: "local",
    } satisfies SkillCard));
    const importedPluginIds = new Set(Object.keys(readWorkspaceCloudImports(config.jugglework).plugins));
    const localSkillNames = new Set(localSkills.map((skill) => skill.name.trim().toLowerCase()));
    const cloudSkills = connect.skills.filter((skill) =>
      !importedPluginIds.has(skill.connectPluginId) && !localSkillNames.has(skill.name.trim().toLowerCase())
    );
    const next = [...localSkills, ...cloudSkills];
    setToolSkills(next);
    return next;
  };

  const listMcp = async (): Promise<{ servers: McpServerEntry[]; statuses: McpStatusMap; status: string | null }> => {
    if (fileHost) return { servers: [], statuses: {}, status: null };
    // fix(L3): OAuth 可能在会话保持挂载时完成，按账号范围缓存会继续返回授权前清单。
    // before: MCP 菜单复用旧 Promise；after: 每次展开菜单都刷新云端投影。
    // TIPS：命令和技能仍复用缓存，只有对授权时效敏感的 MCP 菜单强制刷新。
    const connectPromise = loadConnectCapabilityInventory({ refresh: true });
    const response = await props.client.listMcp(props.workspaceId);
    const localServers = (response.items ?? []).filter((entry) => entry.name !== "jugglework-cloud").map((entry) => ({
      name: entry.name,
      config: entry.config as McpServerEntry["config"],
      source: entry.source,
      origin: "local",
    } satisfies McpServerEntry));

    let localStatuses: McpStatusMap = {};
    try {
      if (props.workspaceRoot.trim()) {
        localStatuses = unwrap(await opencodeClient.mcp.status({ directory: props.workspaceRoot.trim() })) as McpStatusMap;
      }
    } catch {
      localStatuses = {};
    }

    const connect = await connectPromise;
    // TIPS: 插件装到工作区后，同一个 stdio MCP 在两份清单里各有一条（能力目录 + 本地配置），
    // 这里认亲去重，只留本地那条并带上插件归属；没装下来的仍单独列出并标为未安装。
    const merged = mergeConnectLocalMcpServers({
      localServers,
      connectServers: connect.mcpServers,
      localStatuses,
    });
    let disabledServerNames: string[] = [];
    let cloudPolicy: import("@/app/lib/den").DenMcpWorkspaceConnectionPolicy[] = [];
    try {
      disabledServerNames = (await props.client.getMcpToolPolicy(props.workspaceId)).disabledServerNames;
    } catch {
      // 旧服务端或远程引擎不支持普通 MCP 软策略；保持列表可用。
    }
    try {
      const settings = readDenSettings();
      const token = settings.authToken?.trim() ?? "";
      const organizationId = settings.activeOrgId?.trim() ?? "";
      const workspaceKey = token && organizationId ? await resolveWorkspaceMcpKey(props.client, props.workspaceId) : null;
      if (token && organizationId && workspaceKey) {
        cloudPolicy = (await createDenClient({ baseUrl: settings.baseUrl, token })
          .getMcpWorkspacePolicy(organizationId, workspaceKey)).items;
      }
    } catch {
      // Cloud policy 暂时不可用时保留 org-level 状态；执行链路仍由服务端 fail closed。
    }
    const combinedStatuses: McpStatusMap = { ...connect.mcpStatuses, ...merged.statuses, ...localStatuses };
    const projected = applyWorkspaceMcpInventoryPolicy({
      servers: selectComposerInstalledMcpEntries(merged.servers),
      statuses: combinedStatuses,
      disabledServerNames,
      cloudPolicy,
    });
    const servers = projected.servers;
    const statuses = projected.statuses;
    const status = servers.length ? null : "No MCP servers loaded.";
    setToolMcpServers(servers);
    setToolMcpStatuses(statuses);
    setToolMcpStatus(status);

    // Quiet self-heal: remote OAuth connectors whose access token expired
    // show "Sign in needed" even though the stored refresh token still
    // works. `mcp.connect` retries the refresh grant on a fresh transport
    // without ever opening a browser; on success the badge flips live.
    const directory = props.workspaceRoot.trim();
    if (directory && localServers.length) {
      void attemptSilentMcpReauth({
        client: opencodeClient,
        directory,
        servers: localServers,
        statuses: localStatuses,
      })
        .then(async (attempted) => {
          if (!attempted) return;
          const healed = unwrap(await opencodeClient.mcp.status({ directory })) as McpStatusMap;
          setToolMcpStatuses({ ...connect.mcpStatuses, ...merged.statuses, ...healed });
        })
        .catch(() => {
          // Best-effort; the manual Sign in path is unaffected.
        });
    }

    return { servers, statuses, status };
  };

  const listImportedPlugins = async (): Promise<CloudImportedPlugin[]> => {
    if (fileHost) return [];
    const response = await props.client.getConfig(props.workspaceId);
    const plugins = Object.values(readWorkspaceCloudImports(response.jugglework).plugins)
      .sort((left, right) => left.name.localeCompare(right.name));
    setToolImportedPlugins(plugins);
    return plugins;
  };

  const handleUploadInboxFiles = async (files: File[]) => {
    const input = files.filter(Boolean);
    if (!input.length) return;
    try {
      const results = await Promise.all(input.map((file) => props.client.uploadInbox(props.workspaceId, file)));
      return results;
    } catch (nextError) {
      toast.warning(nextError instanceof Error ? nextError.message : "Shared folder upload failed");
      throw nextError;
    }
  };

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const sessionScroll = useSessionScrollController({
    selectedSessionId: props.sessionId,
    renderedMessages,
    latestUserMessageId: renderedMessages.findLast((message) => message.role === "user")?.id,
    containerRef: scrollRef,
    contentRef,
  });
  const historyScroll = useSessionHistoryScrollController({
    scopeKey: historyGenerationKey,
    containerRef: scrollRef,
    loadedPageCount: olderHistoryPages.length,
    hasOlder: hasOlderHistory,
    isLoading: isLoadingOlder,
    loadOlder,
    onBeforeLoad: () => {
      const container = scrollRef.current;
      if (!container) return;
      useSessionScrollStore.getState().setManualScroll(props.sessionId, container.scrollTop, null);
    },
    onAfterRestore: sessionScroll.syncManualScroll,
  });
  // Refresh on a persisted user turn, not on every streamed tool call or cursor shift.
  const indexTurn = snapshot?.messages.findLast((item) => item.info.role === "user")?.info.id ?? null;
  const revertId = snapshot?.session.revert?.messageID ?? null;
  const taskIndexEnabled = !fileHost && !props.isRemoteWorkspace && !props.isSandboxWorkspace
    && snapshot?.messagePage?.hasOlder === true;
  const taskIndex = useQuery({
    queryKey: ["session-task-index", props.workspaceId, props.sessionId, revertId, indexTurn],
    queryFn: ({ signal }) => props.client.getSessionTaskIndex(props.workspaceId, props.sessionId, signal),
    enabled: taskIndexEnabled,
    placeholderData: (previous, query) => query?.queryKey[1] === props.workspaceId
      && query.queryKey[2] === props.sessionId && query.queryKey[3] === revertId ? previous : undefined,
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 60_000,
  });
  const showHistoryStart = renderedMessages.length > 0
    && !hasOlderHistory
    && (olderHistoryPages.length > 0 || snapshot?.messagePage?.hasOlder === false);

  const handleFindBeforeJump = useCallback(() => {
    sessionScroll.markScrollGesture(scrollRef.current);
  }, [sessionScroll.markScrollGesture]);

  const handleFindSurfaceInteraction = useCallback(() => {
    setFindLastFocused(props.sessionId);
  }, [props.sessionId, setFindLastFocused]);

  const handleFindShortcut = useEffectEvent((event: KeyboardEvent) => {
    const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
    const mod = isMac ? event.metaKey : event.ctrlKey;
    if (!mod || event.shiftKey || event.altKey || event.key?.toLowerCase() !== "f") return;

    event.preventDefault();
    if (resolveFindOwnerSessionId() === props.sessionId) {
      useSessionFindStore.getState().openFind({ sessionId: props.sessionId });
    }
  });

  useEffect(() => {
    const handler = (event: KeyboardEvent) => handleFindShortcut(event);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  useEffect(() => {
    const state = useSessionFindStore.getState();
    if (state.open && state.sessionId && state.sessionId !== props.sessionId && !isSessionSurfaceMounted(state.sessionId)) {
      state.closeFind();
    }
  }, [props.sessionId]);

  const sessionIdRef = useRef(props.sessionId);
  useEffect(() => {
    sessionIdRef.current = props.sessionId;
  }, [props.sessionId]);
  useEffect(() => () => {
    const state = useSessionFindStore.getState();
    if (state.sessionId === sessionIdRef.current) {
      state.closeFind();
    }
  }, []);

  const handleMessageListDispatchAction = useCallback((action: DispatchAction) => {
    if (action.target === "settings" && action.action === "open") {
      props.onOpenSettingsSection?.(action.section);
    }
  }, [props.onOpenSettingsSection]);

  const handleMessageListSetPrompt = useCallback((prompt: string) => {
    void typeComposerText(prompt);
  }, [typeComposerText]);

  useEffect(() => {
    const resetReconnectState = () => {
      useChatMcpReconnectStore.getState().reset();
      connectInventoryCacheRef.current = null;
      setToolSkills((current) => current.filter((skill) => skill.origin !== "jugglework-connect"));
      setToolMcpServers((current) => current.filter((server) => server.origin !== "jugglework-connect"));
      setToolMcpStatuses((current) => Object.fromEntries(
        Object.entries(current).filter(([key]) => !key.startsWith("jugglework-connect:")),
      ));
    };
    window.addEventListener(denSettingsChangedEvent, resetReconnectState);
    return () => window.removeEventListener(denSettingsChangedEvent, resetReconnectState);
  }, []);

  const handleMcpReconnect = useCallback(async (
    action: ChatToolReconnectAction,
    onProgress: (progress: ChatToolReconnectProgress) => void,
  ): Promise<ChatToolReconnectResult> => {
    if (fileHost) { props.onOpenConnect(); throw new Error(t("file_window.operation_unavailable")); }
    const settings = readDenSettings();
    const token = settings.authToken?.trim() ?? "";
    const organizationId = settings.activeOrgId?.trim() ?? "";
    if (!token || !organizationId) {
      props.onOpenConnect();
      throw new Error("Sign in to JuggleWork Cloud, then try reconnecting again.");
    }

    const scope: ChatMcpReconnectScope = {
      baseUrl: settings.baseUrl,
      token,
      organizationId,
    };
    const currentScope = (): ChatMcpReconnectScope => {
      const current = readDenSettings();
      return {
        baseUrl: current.baseUrl,
        token: current.authToken?.trim() ?? "",
        organizationId: current.activeOrgId?.trim() ?? "",
      };
    };
    try {
      const denClient = createDenClient({ baseUrl: settings.baseUrl, token });
      const connections = await denClient.listMcpConnections(organizationId, "usable");
      const connection = connections.find((entry) => entry.id === action.connectionId);
      if (!connection || connection.authType !== "oauth" || connection.credentialMode !== "per_member") {
        throw new Error(`${action.connectionName} is no longer available as your reconnectable account.`);
      }

      recordInspectorEvent("mcp.chat_reconnect.started", {
        workspaceId: props.workspaceId,
        sessionId: props.sessionId,
        connectionId: action.connectionId,
      });
      onProgress({ phase: "opening" });
      const result = await denClient.startMcpConnectionConnect(organizationId, action.connectionId);
      if (result.status === "connected") {
        recordInspectorEvent("mcp.chat_reconnect.completed", {
          workspaceId: props.workspaceId,
          sessionId: props.sessionId,
          connectionId: action.connectionId,
          completion: "already_connected",
        });
        return "connected";
      }
      if (!result.authorizeUrl) throw new Error(`Could not start ${action.connectionName} authorization.`);

      await openDesktopUrl(result.authorizeUrl);
      onProgress({ phase: "authorization_opened", authorizeUrl: result.authorizeUrl });
      await waitForFreshMcpAuthorization({
        connectionId: action.connectionId,
        connectionName: action.connectionName,
        previousConnectedAt: connection.connectedAt,
        listConnections: () => denClient.listMcpConnections(organizationId, "usable"),
        isScopeCurrent: () => isChatMcpReconnectScopeCurrent(scope, currentScope()),
      });
      recordInspectorEvent("mcp.chat_reconnect.completed", {
        workspaceId: props.workspaceId,
        sessionId: props.sessionId,
        connectionId: action.connectionId,
        completion: "fresh_authorization",
      });
      return "connected";
    } catch (error) {
      recordInspectorEvent("mcp.chat_reconnect.failed", {
        workspaceId: props.workspaceId,
        sessionId: props.sessionId,
        connectionId: action.connectionId,
        errorType: error instanceof Error ? error.name : "unknown",
      });
      throw error;
    }
  }, [fileHost, props.onOpenConnect, props.sessionId, props.workspaceId]);

  const handleMcpReopenAuthorization = useCallback(async (
    action: ChatToolReconnectAction,
    authorizeUrl: string,
  ) => {
    if (fileHost) { props.onOpenConnect(); return; }
    await openDesktopUrl(authorizeUrl);
    recordInspectorEvent("mcp.chat_reconnect.authorization_reopened", {
      workspaceId: props.workspaceId,
      sessionId: props.sessionId,
      connectionId: action.connectionId,
    });
  }, [fileHost, props.onOpenConnect, props.sessionId, props.workspaceId]);

  const handleMcpRetry = useCallback(async (action: ChatToolReconnectAction) => {
    const prompt = `The ${action.connectionName} connection is restored. Search for the capability again and retry the previous request. Before repeating any write action, confirm it did not already complete.`;
    await typeComposerText(prompt);
    props.onDraftChange(buildDraft(prompt, attachments));
    recordInspectorEvent("mcp.chat_reconnect.retry_drafted", {
      workspaceId: props.workspaceId,
      sessionId: props.sessionId,
      connectionId: action.connectionId,
    });
  }, [attachments, buildDraft, props.onDraftChange, props.sessionId, props.workspaceId, typeComposerText]);

  const handleRevertToUserMessage = useCallback((messageId: string) => {
    void props.onRevertToMessage?.(messageId, props.sessionId);
  }, [props.onRevertToMessage, props.sessionId]);

  const handleForkAtMessage = useCallback((messageId: string) => {
    // OpenCode's fork copies messages strictly before the given id, so pass
    // the next real message to make the branch include the clicked message.
    void props.onForkAtMessage?.(resolveForkBoundaryId(renderedMessages, messageId), props.sessionId);
  }, [props.onForkAtMessage, props.sessionId, renderedMessages]);

  const handleEditUserMessage = useCallback((messageId: string, text: string) => {
    if (fileHost || chatStreaming) return;
    setHistoryEdit(captureSessionHistoryEdit(currentSnapshot, props.workspaceId, messageId, text));
  }, [fileHost, chatStreaming, currentSnapshot, props.workspaceId]);

  const submitHistoryEdit = async (text: string) => {
    if (!historyEdit || historyEdit.sessionId !== props.sessionId || historyEdit.workspaceId !== props.workspaceId || chatStreaming) return false;
    try {
      const result = await sendDraft({ mode: "prompt", text, parts: [{ type: "text", text }], attachments: [] }, {
        delivery: "start", editHistory: { messageId: historyEdit.messageId, lastMessageId: historyEdit.lastMessageId },
      });
      return result.outcome === "sent" || result.outcome === "accepted";
    } catch (error) {
      // A transport failure may arrive after the edited bubble was removed.
      // Keep the input recoverable even when the inline editor has unmounted.
      const composer = useComposerStateStore.getState();
      composer.appendHistory(historyEdit.sessionId, text);
      if (!getComposerDraft(composer, historyEdit.sessionId) && !getComposerAttachments(composer, historyEdit.sessionId).length) {
        composer.setDraft(historyEdit.sessionId, text);
      }
      throw error;
    }
  };

  const sessionScrollTopControlAction = useMemo<JuggleWorkControlAction>(() => ({
    id: "session.scroll_top",
    label: "Go to the top of the session",
    description: "Scroll the visible session transcript to the first messages.",
    effects: { data: "none", ui: "focus", external: false },
    sideEffect: "none",
    execute: () => {
      const container = scrollRef.current;
      if (!container) return { ok: false, error: "Session transcript is not mounted" };
      container.scrollTo({ top: 0, behavior: "smooth" });
      return { ok: true, position: "top" };
    },
  }), []);
  useControlAction(props.isControlTarget ? sessionScrollTopControlAction : null);

  const jumpToLatest = useCallback((behavior: ScrollBehavior = "smooth") => {
    historyScroll.cancelPendingRestore();
    sessionScroll.jumpToLatest(behavior);
  }, [historyScroll.cancelPendingRestore, sessionScroll.jumpToLatest]);

  const sessionScrollBottomControlAction = useMemo<JuggleWorkControlAction>(() => ({
    id: "session.scroll_bottom",
    label: "Go to the bottom of the session",
    description: "Scroll the visible session transcript to the newest messages and composer area.",
    effects: { data: "none", ui: "focus", external: false },
    sideEffect: "none",
    execute: () => {
      jumpToLatest("smooth");
      return { ok: true, position: "bottom" };
    },
  }), [jumpToLatest]);
  useControlAction(props.isControlTarget ? sessionScrollBottomControlAction : null);

  const sessionLatestMessageControlAction = useMemo<JuggleWorkControlAction>(() => ({
    id: "session.latest_message",
    label: "Read the latest session message",
    description: "Return the latest visible message in the current session transcript.",
    kind: "query",
    effects: { data: "read", ui: "none", external: false },
    sideEffect: "none",
    execute: () => {
      const message = renderedMessages[renderedMessages.length - 1];
      if (!message) return { ok: false, error: "No messages are visible in this session" };
      return {
        ok: true,
        sessionId: props.sessionId,
        index: renderedMessages.length - 1,
        role: message.role,
        text: messageToReadableText(message),
      };
    },
  }), [props.sessionId, renderedMessages]);
  useControlAction(props.isControlTarget ? sessionLatestMessageControlAction : null);

  const sessionReadTranscriptControlAction = useMemo<JuggleWorkControlAction>(() => ({
    id: "session.read_transcript",
    label: "Read the current session transcript",
    description: "Return the last messages from the current session transcript as readable text, including the session ID, title, and message count.",
    kind: "query",
    effects: { data: "read", ui: "none", external: false },
    sideEffect: "none",
    args: [{ name: "count", type: "number", required: false, description: "Number of recent messages to return, from 1 to 30. Defaults to 10." }],
    execute: (args) => {
      const count = typeof args === "object" && args !== null && "count" in args && typeof (args as { count?: unknown }).count === "number"
        ? Math.min(Math.max(1, (args as { count: number }).count), 30)
        : 10;
      const total = renderedMessages.length;
      const slice = renderedMessages.slice(-count);
      if (!slice.length) return { ok: false, error: "No messages in this session" };
      return {
        ok: true,
        sessionId: props.sessionId,
        messageCount: total,
        returned: slice.length,
        messages: slice.map((message, index) => ({
          index: total - slice.length + index,
          role: message.role,
          text: messageToReadableText(message),
        })),
      };
    },
  }), [props.sessionId, renderedMessages]);
  useControlAction(props.isControlTarget ? sessionReadTranscriptControlAction : null);

  return (
    <DevProfiler id="SessionSurface">
    <SessionDesign client={props.client} workspace={props.workspaceId} session={props.sessionId}
      submit={async instruction=>{
        let accepted=false;
        const messageID=createMotionChatTurnId();
        await submitComposerDraft({delivery:'start'},undefined,undefined,{instruction,messageID,accepted:()=>{accepted=true}});
        if(!accepted)throw Error('设计任务未发送。');
        return messageID;
      }}
      turnId={indexTurn??undefined} result={designResult(renderedMessages,indexTurn??undefined)}
      streaming={chatStreaming}
      model={props.selectedModel} images={imageGenerationModels}
      enabled={!fileHost && !props.isRemoteWorkspace && !props.isSandboxWorkspace && !!props.sessionId && !!props.workspaceId}
      draft={draft.replace(/\[attachment [^\]]+\]/g, '').trim()}>
    <div
      data-session-surface-id={props.sessionId}
      onPointerDownCapture={handleFindSurfaceInteraction}
      onFocusCapture={handleFindSurfaceInteraction}
      className="flex h-full min-h-0 flex-col"
    >
      {model.transitionState === "switching" && showDelayedLoading ? (
        <div className="flex justify-center px-6 pt-4">
          <div className="rounded-full border border-dls-border bg-dls-hover/80 px-3 py-1 text-xs text-dls-secondary">
            {model.renderSource === "cache" ? "Switching session from cache..." : "Switching session..."}
          </div>
        </div>
      ) : null}

      <TranscriptRoot className="relative min-h-0 flex-1">
        <TranscriptViewport
          ref={scrollRef}
          onWheel={(event) => {
            sessionScroll.markScrollGesture(event.target, event.deltaY);
            historyScroll.handleWheel(event.deltaY);
          }}
          onTouchStart={(event) => {
            sessionScroll.markScrollGesture(event.target);
            const touch = event.touches[0];
            if (touch) historyScroll.handleTouchStart(touch.clientY);
            else historyScroll.markUserScrollIntent();
          }}
          onTouchMove={(event) => {
            sessionScroll.markScrollGesture(event.target);
            const touch = event.touches[0];
            if (touch) historyScroll.handleTouchMove(touch.clientY);
            else historyScroll.markUserScrollIntent();
          }}
          onPointerDown={(event) => {
            if (event.target !== event.currentTarget) return;
            sessionScroll.markScrollGesture(event.currentTarget);
            historyScroll.markUserScrollIntent();
          }}
          onKeyDown={(event) => {
            if (!["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) return;
            sessionScroll.markScrollGesture(event.currentTarget);
            historyScroll.handleKey(event.key);
          }}
          onScroll={(event) => {
            sessionScroll.handleScroll(event);
            historyScroll.handleScroll(event);
          }}
          // Extra top padding while the find bar is open so it never covers
          // the first message (short transcripts cannot scroll it clear).
          className={`${fileHost ? "px-2" : "subtle-scrollbar px-3 sm:px-5"} absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-y-contain pb-4 ${findOwned ? "pt-16" : "pt-[var(--session-message-top,1rem)]"}`}
        >
          {/* Assistant rows add 32px horizontal padding on each side at the
               desktop breakpoint, so an 864px column aligns their 800px text
               area with the composer while preserving the narrower cap below lg. */}
          <TranscriptContent ref={contentRef} className="mx-auto w-full max-w-[720px] lg:max-w-[864px]">
            <SessionHistoryControl
              hasOlder={hasOlderHistory}
              isLoading={isLoadingOlder}
              error={olderHistoryError}
              showHistoryStart={showHistoryStart}
              onLoadOlder={() => { void historyScroll.requestOlder(); }}
            />
            <FileDeliveriesProvider client={props.client} workspaceId={props.workspaceId} sessionId={props.sessionId} enabled={!fileHost && !props.isRemoteWorkspace} running={chatStreaming} messageKey={`${renderedMessages.length}:${renderedMessages.at(-1)?.id ?? ""}`}>
            {!fileHost && <PresentationDeliveryCoordinator
              workspaceId={props.workspaceId}
              sessionId={props.sessionId}
              onOpenTarget={props.onOpenTarget}
            />}
            {showDelayedLoading && pendingSessionLoad ? (
              <div className="px-6 py-16">
                <div className="mx-auto max-w-sm rounded-3xl border border-dls-border bg-dls-hover/60 px-8 py-10 text-center">
                  <div className="text-sm text-dls-secondary">Opening session…</div>
                </div>
              </div>
            ) : (snapshotQuery.isError || error) && !snapshot && renderedMessages.length === 0 ? (
              <div className="px-6 py-8">
                {error ? (
                  <SessionErrorCard
                    error={error}
                    onDismiss={handleDismissError}
                    onChangeModel={props.onChangeModel}
                    onOpenModelPicker={props.onModelClick}
                  />
                ) : (
                  <div className="mx-auto max-w-xl rounded-3xl border border-red-6/40 bg-red-3/20 px-6 py-5 text-sm text-red-11">
                    {snapshotQuery.error instanceof Error ? snapshotQuery.error.message : "Failed to load session."}
                  </div>
                )}
              </div>
            ) : !error && renderedMessages.length === 0 && effectiveActivityStatus !== "idle" ? (
              <div className="px-6 py-12">
                <AssistantWaitingCard label={sharedTaskPresentation.active || sharedTaskPresentation.waiting ? sharedTaskPresentation.statusText : getSessionActivityStatusLabel(effectiveActivityStatus)} />
              </div>
            ) : renderedMessages.length === 0 && snapshot && snapshot.messages.length === 0 && error ? (
              <SessionErrorCard
                error={error}
                onDismiss={handleDismissError}
                onChangeModel={props.onChangeModel}
                onOpenModelPicker={props.onModelClick}
              />
            ) : (
              <DevProfiler id="MessageList">
                <OpenTargetProvider
                  openTargets={verifiedOpenTargets}
                  onOpenTarget={openArtifactTarget}
                >
                  <ArtifactActionsProvider enabled={!fileHost} client={props.client} workspaceId={props.workspaceId} workspaceRoot={props.workspaceRoot} sessionId={props.sessionId} remote={Boolean(props.isRemoteWorkspace)} running={chatStreaming}>
                  <EnvironmentVariableProvider
                    client={fileHost || props.isRemoteWorkspace ? null : props.environmentClient ?? props.client}
                    runtimeKey={props.environmentRuntimeKey}
                    onApplyChanges={props.onApplyEnvironmentChanges}
                  >
                    <MessageListProvider
                      historyActionsEnabled={!fileHost}
                      cloudDocsBusy={chatStreaming}
                      client={fileHost ? null : props.client}
                      workspaceId={props.workspaceId}
                      sessionId={props.sessionId}
                      showThinking={showThinking}
                      highlightQuery={findHighlightQuery}
                      developerMode={props.developerMode}
                      displaySuggestions={shellConfig.starterCards}
                      providerConnectedCount={props.providerConnectedCount ?? 0}
                      dispatchAction={handleMessageListDispatchAction}
                      setPrompt={handleMessageListSetPrompt}
                      onRevertToUserMessage={handleRevertToUserMessage}
                      onForkAtMessage={handleForkAtMessage}
                      onEditUserMessage={handleEditUserMessage}
                      editDisabled={chatStreaming || props.taskSubmissionDisabled || !currentSnapshot?.messages.length}
                      historyEditor={historyEdit?.sessionId === props.sessionId && historyEdit.workspaceId === props.workspaceId ? {
                        messageId: historyEdit.messageId, initialText: historyEdit.text,
                        onClose: () => setHistoryEdit((current) => current === historyEdit ? null : current),
                        onConfirm: submitHistoryEdit,
                      } : null}
                      onMcpReconnect={handleMcpReconnect}
                      onMcpReopenAuthorization={handleMcpReopenAuthorization}
                      onMcpRetry={handleMcpRetry}
                    >
                      <ImageTurnsContext.Provider value={{ turns: imageTurns, open: openImageDraft }}>
                      <HyperFramesResultContext.Provider value={props.onHyperFramesResult}>
                        <MessageList
                          messages={renderedMessages}
                          status={status}
                          activityStatus={effectiveActivityStatus}
                          retryActivity={providerRetryActivity}
                          compactionRunning={effectiveActivityStatus === "compacting"}
                        />
                      </HyperFramesResultContext.Provider>
                      </ImageTurnsContext.Provider>
                    </MessageListProvider>
                  </EnvironmentVariableProvider>
                  </ArtifactActionsProvider>
                </OpenTargetProvider>
              </DevProfiler>
            )}
            </FileDeliveriesProvider>
          </TranscriptContent>
        </TranscriptViewport>
        <SessionScrollOverlay
          sessionId={props.sessionId}
          isStreaming={chatStreaming}
          onJumpToLatest={jumpToLatest}
          onJumpToStartOfMessage={sessionScroll.jumpToStartOfMessage}
        />
        <SessionQuickNavigation
          key={JSON.stringify([props.workspaceId, props.sessionId, revertId])}
          indexedEntries={taskIndexEnabled ? taskIndex.data?.items : undefined}
          loadOlder={hasOlderHistory ? loadOlder : undefined}
          historyCursor={olderHistoryCursor}
          historyGeneration={historyGenerationKey}
          messages={renderedMessages}
          containerRef={scrollRef}
          contentRef={contentRef}
          onNavigate={sessionScroll.jumpToMessage}
          leftOffset={props.quickNavigationLeftOffset}
        />
        <SessionFindBar
          sessionId={props.sessionId}
          scrollRef={scrollRef}
          onBeforeJump={handleFindBeforeJump}
        />
      </TranscriptRoot>

      <div ref={composerShellRef} className={`shrink-0 px-0 ${fileHost ? "pb-0" : "pb-2"}`}>
        {!fileHost && (
          <SessionComputerUse kind={props.computerUseKind ?? null} focused={props.isControlTarget} visible={props.visible}
            isRemoteWorkspace={props.isRemoteWorkspace} isSandboxWorkspace={props.isSandboxWorkspace}
            workspaceId={props.workspaceId} sessionId={props.sessionId} />
        )}
        {(props.providerConnectedCount ?? 0) === 0 ? (
          <button
            type="button"
            className="mx-3 mb-2 flex w-[calc(100%-1.5rem)] items-center gap-2 rounded-lg border border-amber-7/40 bg-amber-2/30 px-3 py-2 text-left text-xs text-amber-11 transition-colors hover:bg-amber-3/40"
            onClick={() => props.onOpenSettingsSection?.("providers")}
          >
            <span className="font-medium">No AI model connected.</span>
            <span className="text-amber-11/70">Add a provider to run tasks.</span>
          </button>
        ) : null}
        <DevProfiler id="SessionComposer">
        {props.cloudMcpSubmissionState.status === "failed" ? (
          <div
            className="mx-3 mb-2 flex items-center gap-3 rounded-xl border border-red-7/40 bg-red-2/40 px-3 py-2 text-xs text-red-11"
            data-testid="cloud-mcp-submission-failure"
          >
            <span className="min-w-0 flex-1">
              {[
                props.cloudMcpSubmissionState.issue?.message ?? "Connected service tools could not be prepared.",
                props.cloudMcpSubmissionState.issue?.recommendedAction,
              ].filter(Boolean).join(" ")}
            </span>
            <button type="button" className="font-medium hover:underline" onClick={handleRetryCloudSubmission}>
              Retry
            </button>
            <button type="button" className="font-medium hover:underline" onClick={props.onOpenConnect}>
              Open Connect
            </button>
          </div>
        ) : null}
        {submissionPreparationLabel ? (
          <div
            className="mx-auto mb-2 flex w-full max-w-[800px] items-center gap-2 px-4 text-xs text-dls-secondary"
            data-testid="task-submission-preparing"
            aria-live="polite"
          >
            <LoaderCircle size={13} className="animate-spin" />
            <span>{submissionPreparationLabel}</span>
          </div>
        ) : null}
        {error && renderedMessages.length > 0 ? (
          <SessionErrorCard
            error={error}
            onDismiss={handleDismissError}
            onChangeModel={props.onChangeModel}
            onOpenModelPicker={props.onModelClick}
          />
        ) : null}
        {goalsAvailable && goalDialog?.sessionId === props.sessionId ? (
          <GoalSetupDialog
            open
            initial={goalDialog.initial}
            submitting={sessionGoal.edit.isPending}
            error={goalError}
            onOpenChange={(open) => { if (!open) setGoalDialog(null); }}
            onSubmit={submitGoalEdit}
          />
        ) : null}
        <ReactSessionComposer
          restrictedHost={fileHost}
          officeGroups={officeGroups}
          sessionId={props.sessionId}
          createVoiceRealtimeSession={fileHost ? null : props.client.createVoiceRealtimeSession}
          getVoiceRealtimeStatus={fileHost ? null : props.client.getVoiceRealtimeStatus}
          onOpenVoiceSettings={props.onOpenSettingsSection ? () => props.onOpenSettingsSection?.("providers") : undefined}
          onOpenSettings={props.onOpenSettingsSection ? () => props.onOpenSettingsSection?.("mcps") : undefined}
           onSendOffice={officePluginsAvailable ? handleSendOffice : undefined}
          persistent={persistent}
          onPersistentChange={goalsAvailable ? (value) => {
            if (!value) setPersistent();
            else if (persistent) setPersistent(value);
            else openGoal(value);
          } : undefined}
          onEditCriteria={() => setGoalDialog({
            sessionId: props.sessionId, editing: false,
            initial: {
              objective: persistentCommand(draft) ?? draft,
              criteria: (persistentDraft?.criteria ?? [{ text: t("goal.default_criterion") }])
                .map((item, index) => ({ key: "draft-" + index, text: item.text, required: item.required !== false })),
            },
          })}
          goalActive={isGoalUnfinished(sessionGoal.goal)}
          focusEligible={props.visible !== false && props.isControlTarget && !props.modelPickerOpen}
          draft={draft}
          promptSuggestion={promptSuggestions.suggestion}
          promptSuggestionPending={promptSuggestions.pending}
          onAcceptPromptSuggestion={promptSuggestions.accept}
          onDismissPromptSuggestion={promptSuggestions.dismiss}
          mentions={mentions}
          onDraftChange={handleComposerDraftChange}
         onSend={handleSend}
         onSendMotionChat={props.prepareMotionChat && !fileHost && !props.isRemoteWorkspace && !props.isSandboxWorkspace ? () => submitComposerDraft({ delivery: "start" }, "motion") : undefined}
          hyperFramesModeAvailable={props.hyperFramesModeAvailable}
          hyperFramesEditRequest={props.hyperFramesEditRequest}
          hyperFramesWorkspace={props.workspaceId}
         onSendHyperFrames={props.prepareHyperFrames && !fileHost && !props.isRemoteWorkspace && !props.isSandboxWorkspace ? () => submitComposerDraft({ delivery: "start" }, "hyperframes") : undefined}
        onSteer={handleSteer}
        onQueue={handleQueue}
        onStop={handleAbort}
        stopPending={stopPending}
        busy={chatStreaming}
        steering={steering}
        submissionPreparing={submissionPreparing}
        submissionPreparingLabel={submissionPreparationLabel}
        submissionDisabled={Boolean(props.taskSubmissionDisabled || imageIssue || (imageGeneration && !effectiveImageGeneration.selection) || (videoGeneration && !effectiveVideoGeneration.selection))}
        queuedCount={fileHost ? 0 : queuedDrafts.length}
        disabled={model.transitionState !== "idle" || Boolean(props.modelUnavailable)}
        modelUnavailable={Boolean(props.modelUnavailable)}
        statusLabel={statusLabel(snapshot ?? undefined, chatStreaming)}
        modelPickerOpen={props.modelPickerOpen}
        modelPickerDisabledProviders={props.modelPickerDisabledProviders}
        modelPickerSyncState={props.modelPickerSyncState}
        selectedModel={props.selectedModel}
        contextUsageMessages={snapshot?.messages ?? []}
        contextUsageTranscript={contextEstimationMessages}
        contextWindowTokens={props.contextWindowTokens}
        onModelPickerOpenChange={props.onModelPickerOpenChange}
        onModelChange={props.onModelChange}
        attachments={attachments}
        onAttachFiles={handleAttachFiles}
        onRemoveAttachment={handleRemoveAttachment}
        onOpenAttachment={handleOpenAttachment}
        imageIssue={imageIssue}
        onMoveReference={(index, offset) => {
          const next = attachments.slice();
          const moved = next.splice(index, 1)[0];
          if (!moved) return;
          next.splice(index + offset, 0, moved);
          setComposerAttachments(props.sessionId, next);
        }}
        attachmentsEnabled={props.attachmentsEnabled || !!imageGeneration?.sessionImageJobs}
        attachmentsDisabledReason={props.attachmentsDisabledReason}
        imageGenerationModels={imageGenerationModels}
        imageGenerationLoading={imageGenerationUnavailable}
        imageGeneration={imageGeneration && !effectiveImageGeneration.selection ? { ...imageGeneration, modelName: t("composer.model_unavailable") } : effectiveImageGeneration.selection}
        onEnableImageGeneration={enableImageGeneration}
        onImageGenerationChange={selectImageGeneration}
        onDisableImageGeneration={() => setImageGeneration(null)}
        onRefreshImageGenerationModels={refreshImageGenerationModels}
        videoGenerationModels={videoGenerationModels}
        videoGenerationLoading={videoGenerationUnavailable}
        videoGeneration={videoGeneration?.managedScope && !effectiveVideoGeneration.selection ? { ...videoGeneration, modelName: t("composer.model_unavailable") } : effectiveVideoGeneration.selection}
        onEnableVideoGeneration={enableVideoGeneration}
        onVideoGenerationChange={selectVideoGeneration}
        onDisableVideoGeneration={() => setVideoGeneration(null)}
        onRefreshVideoGenerationModels={refreshVideoGenerationModels}
         modelVariantLabel={props.modelVariantLabel}
         modelVariant={props.modelVariant}
         modelBehaviorOptions={props.modelBehaviorOptions}
         onModelVariantChange={props.onModelVariantChange}
          permissionModeSelector={
            !fileHost && <PermissionModeSelect
             requestedMode={sessionPermissionMode.state?.requestedMode ?? null}
             effectiveMode={sessionPermissionMode.state?.effectiveMode ?? null}
             grants={sessionPermissionMode.grants}
             disabledReason={
               !sessionPermissionMode.supported
                 ? t("session.permission_mode_unsupported")
                 : null
             }
             busy={sessionPermissionMode.updating}
             running={chatStreaming}
             desktopConfig={orgRestrictions}
             onSelectRequestApproval={() => {
               void sessionPermissionMode.requestApproval();
             }}
             onSelectFullAccess={() => {
               void sessionPermissionMode.enableFullAccess();
             }}
           />
         }
        agentLabel={props.agentLabel}
        selectedAgent={props.selectedAgent}
        listAgents={props.listAgents}
        onSelectAgent={props.onSelectAgent}
        listCommands={listCommands}
        listSkills={listSkills}
        skills={toolSkills}
        listMcp={listMcp}
        mcpServers={toolMcpServers}
        mcpStatus={toolMcpStatus}
        mcpStatuses={toolMcpStatuses}
        listImportedPlugins={listImportedPlugins}
        importedPlugins={toolImportedPlugins}
        recentFiles={props.recentFiles}
        searchFiles={props.searchFiles}
        onInsertMention={handleInsertMention}
        onRegisterCapability={handleRegisterCapability}
        inputHistory={inputHistory}
        createPastePart={createPastePart}
        pastedText={pasteParts}
        onPastePartsChange={(parts) => setComposerPasteParts(props.sessionId, parts)}
        isRemoteWorkspace={props.isRemoteWorkspace}
          isSandboxWorkspace={props.isSandboxWorkspace}
          onUploadInboxFiles={props.onUploadInboxFiles ?? handleUploadInboxFiles}
          topAccessory={
            goalCard || activeQuestion || showTaskProgress || gatedActivePermission || queuedDrafts.length > 0 ? (
              <div>
                {goalCard}
                {!fileHost && queuedDrafts.length > 0 ? (
                  <QueuedMessagesPanel
                    drafts={queuedDrafts}
                    onRemove={removeQueuedDraft}
                    onEdit={editQueuedDraft}
                    onSteer={(id) => void steerQueuedDraft(id)}
                    canSteer={canSteerQueuedDraft}
                    steeringId={steeringQueuedDraftId}
                    sending={drainingQueueRef.current}
                  />
                ) : null}
                {activeQuestion ? (
                  <QuestionPanel
                    interactionIdentity={`${activeQuestion.targetSessionId}\u0000${activeQuestion.id}`}
                    questions={activeQuestion.questions}
                    busy={questionReplyBusy}
                    fromSubagent={Boolean(
                      activeQuestion.rootSessionId &&
                      activeQuestion.targetSessionId !== activeQuestion.rootSessionId
                    )}
                    onReply={(answers) => {
                      if (activeQuestion) {
                        respondQuestion(activeQuestion.id, answers);
                      }
                    }}
                  />
                ) : showTaskProgress ? (
                  <TodoPanel todos={todos} />
                ) : null}
                {gatedActivePermission ? (
                   <PermissionApprovalPanel
                      permission={gatedActivePermission}
                     busy={permissionReplyBusy}
                     respondPermission={respondPermission}
                      respondPermissionGrant={fileHost ? undefined : interactions.respondPermissionGrant}
                     safeStringify={props.safeStringify}
                   />
                 ) : null}
              </div>
            ) : null
          }
        />
        </DevProfiler>
      </div>
      {/* Error display moved inline into the session conversation area */}
      {props.developerMode ? <SessionDebugPanel model={model} snapshot={snapshot} /> : null}
    </div>
    </SessionDesign>
    </DevProfiler>
  );
}
