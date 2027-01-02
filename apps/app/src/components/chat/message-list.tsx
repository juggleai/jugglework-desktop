import { ImageActions, ImageTurnCard, ImageTurnsContext } from "./session-image-turn";
import { Box, Cloud, Info } from "lucide-react";
import { submittedTaskModelNotices, type ModelSwitch } from "./model-switch-notices";
import { UserMessageText } from "./user-message-text";
import { Badge } from "@/components/ui/badge";
import { CloudDocsTurnCard } from "@/react-app/domains/cloud-docs/cloud-docs-turn-card";
import { NativeActionTurnCards } from "@/react-app/domains/native-actions/native-action-card";
import { LyricResultCard } from "@/react-app/domains/workshops/lyric-result";
import { parseCloudDocToken, type CloudDocReference } from "@/app/lib/cloud-doc-reference";
import { openCloudDocTab } from "@/app/lib/cloud-doc-tabs";
import { toast } from "@/components/ui/sonner"
import type { OpenTarget } from "@/react-app/domains/session/artifacts/open-target"
import { materializeComposerAttachment } from "@/react-app/domains/session/sync/attachment-file-part"
import type { ComposerAttachment } from "@/app/types"
import { getArtifactFileReferences } from "@/lib/artifacts"
import { resolveFileReference } from "@/lib/file-references"
"use memo";

import * as React from "react"
import {
  Check,
  ChevronRight,
  Copy,
  Download,
  FileIcon,
  LoaderCircle,
  Music,
  NotebookTabs,
  Pencil,
  Split,
  Undo2,
} from "lucide-react"
import {
  DynamicToolUIPart,
  isFileUIPart,
  ToolUIPart,
  type FileUIPart,
  type UIMessage,
} from "ai"
import { openDesktopUrl } from "@/app/lib/desktop"
import { SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX } from "@/app/types"
import { ApplyPatchTool } from "@/components/tools/apply-patch"
import { BashTool } from "@/components/tools/bash"
import { toolIcon } from "@/components/tools/tool-icon"
import { EditTool } from "@/components/tools/edit"
import { EnvVarRequestTool } from "@/components/tools/env-var-request"
import { ReadFileTool, WriteFileTool } from "@/components/tools/file"
import { GlobTool } from "@/components/tools/glob"
import { GrepTool } from "@/components/tools/grep"
import { LspTool } from "@/components/tools/lsp"
import { JuggleWorkSessionCreateTool } from "@/components/tools/jugglework-session-create"
import { QuestionTool } from "@/components/tools/question"
import { SkillTool } from "@/components/tools/skill"
import { TodoWriteTool } from "@/components/tools/todowrite"
import { WebfetchTool } from "@/components/tools/webfetch"
import { WebsearchTool } from "@/components/tools/websearch"
import { useMessageList, useSessionErrorMessage } from "@/components/chat/message-list-provider"
import { SessionErrorMessage } from "@/components/chat/session-error-message"
import { ArtifactCards, ArtifactDeliveryStatus } from "@/components/chat/artifact"
import { useDesignChat } from '@/react-app/domains/design/session-design'
import { designResult } from '@/react-app/domains/design/turn-result'
import { artifactsFromDelivery, artifactsWithTurnDiffs, canDisplayArtifact, useArtifacts } from "@/lib/artifacts"
import { useArtifactActions } from "@/react-app/domains/session/artifacts/artifact-actions-provider"
import { useFileDeliveries } from "@/react-app/domains/session/artifacts/file-deliveries-provider"
import { FileReferenceProvider, useOpenTargets } from "@/lib/target-provider"
import { TaskSuggestions } from "@/components/chat/task-suggestions"
import {
  DescriptiveButtonContent,
  DescriptiveButtonDescription,
  DescriptiveButtonIcon,
  DescriptiveButtonTitle,
} from "@/components/descriptive-button"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { ImageAttachmentBadge } from "@/components/chat/image-attachment-badge"
import { GeneratedImageResultCard } from "@/components/chat/generated-image-result-card"
import { generatedImageResultsFromMessages } from "@/components/chat/generated-image-result"
import { GeneratedVideoResultCard } from "@/components/chat/generated-video-result-card"
import { generatedVideoJobsForMessageScope } from "@/components/chat/generated-video-result"
import { Image } from "@/components/ui/image"
import {
  Message,
  MessageAction,
  MessageActions,
  MessageContent,
} from "@/components/ui/message"
import { Tool } from "@/components/ui/tool"
import { redactSensitiveCommand } from "@/components/chat/reasoning-redaction"
import {
  isApplyPatchToolPart,
  isBashToolPart,
  isEditToolPart,
  isEnvVarRequestToolPart,
  isGlobToolPart,
  isGrepToolPart,
  isLspToolPart,
  isQuestionToolPart,
  isReadToolPart,
  isSkillToolPart,
  isTaskToolPart,
  isTodoWriteToolPart,
  isWebFetchToolPart,
  isWebSearchToolPart,
  isWriteToolPart,
} from "@/lib/build-in-tools"
import {
  getSessionActivityStatusLabel,
  useSessionActivityStore,
  type ProviderRetryActivity,
  type SessionActivityStatus,
} from "@/react-app/domains/session/status/session-activity-store"
import { useQueryCacheState } from "@/react-app/infra/query-cache-state"
import {
  taskHasPendingInteraction,
  type WorkspaceInteractionState,
  workspaceInteractionsKey,
} from "@/react-app/domains/session/sync/workspace-interactions"
import type { ThreadStatus } from "@/lib/messages"
import { formatToolProgressSummary, getToolActivityLabel, getToolActivitySummary, isToolPartInFlight, type ToolActivitySummary } from "@/lib/tool-activity"
import { cn } from "@/lib/utils"
import { getLiveActivityKind, liveActivityLabel } from "@/lib/live-activity"
import {
  composerCapabilityTagClassName,
  composerCapabilityTagTitlePrefix,
  type ComposerCapabilityKind,
  localizedCapabilityLabel,
} from "@/react-app/domains/session/surface/composer/capability-tags"
import { pluginTagIcon, pluginTagIconClass } from "@/react-app/domains/session/surface/composer/plugin-tag-icon"
import { officePluginTokenName } from "@/react-app/domains/session/surface/composer/office-plugin"
import { useLocale } from "@/i18n/use-locale"
import { desktopPluginLogo } from "@/react-app/design-system/desktop-plugin-logo"
import { officePluginDisplayKind, splitMessagePluginText } from "@/react-app/domains/session/sync/office-plugin-display"
import { currentLocale, t } from "@/i18n"
import { HistoryMessageEditor } from "@/react-app/domains/session/surface/history-message-editor"
import { groupMessages, isMessageGroup, getLastTextPart, getAssistantRenderGroups, getFileTitle, getMediaBadge, getMessageCreated, formatMessageTimestamp, formatTaskDuration, getTaskTiming, splitAssistantTaskMessages, mergeAssistantProcessItems, type UIMessageWithIndex, getMessagesText, getSafeFileDownloadUrl, isTaskStoppedMessage, wasTaskStopped, loadingTaskUserMessageIndex, taskPromptIndex } from "./utils"
import {
  getSessionCompactionFromMessage,
  type SessionCompactionPresentation,
} from "@/app/lib/session-compaction"

const SEARCH_HIGHLIGHT_MARK_CLASS = "rounded px-0.5 bg-amber-4/70 text-current"
const EMPTY_WORKSPACE_INTERACTIONS: WorkspaceInteractionState = {
  permissions: [],
  questions: [],
  sessions: {},
  revision: 0,
  appliedSnapshotFences: {},
  invalidSnapshotBeforeRevision: 0,
  tombstones: {},
}

/**
 * 消息操作条（时间 + 复制/分支/回退图标）的显隐样式。
 *
 * TIPS: 操作条常驻会让每条消息多出一段视觉噪音，这里默认完全透明且不接收指针事件，
 * 仅在悬停所在消息（group/message-actions）或键盘聚焦到条内按钮时浮现；
 * 元素始终占位，避免悬停时产生布局抖动。
 */
const MESSAGE_ACTIONS_REVEAL_CLASS =
  "pointer-events-none opacity-0 transition-opacity duration-150 group-hover/message-actions:pointer-events-auto group-hover/message-actions:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100"

function TaskDuration({ messages, userMessageIndex, isStreaming }: {
  messages: UIMessage[]
  userMessageIndex: number
  isStreaming: boolean
}) {
  const timing = React.useMemo(
    () => getTaskTiming(messages, userMessageIndex, isStreaming),
    [messages, userMessageIndex, isStreaming],
  )
  const [now, setNow] = React.useState(() => Date.now())

  React.useEffect(() => {
    if (!timing?.running) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [timing?.running, timing?.startedAt])

  if (!timing) return null

  const endedAt = timing.running ? Math.max(timing.startedAt, now) : timing.endedAt
  const locale = currentLocale() === "zh" ? "zh" : "en"
  const stopped = !timing.running && wasTaskStopped(messages, userMessageIndex)
  const label = stopped
    ? (locale === "zh" ? "你已停止，耗时" : "You stopped after")
    : (locale === "zh" ? "耗时" : "Elapsed")
  const duration = formatTaskDuration(endedAt - timing.startedAt, locale)

  return (
    <span
      className="inline-flex items-center text-sm font-medium tracking-[-0.01em] tabular-nums text-muted-foreground"
      data-testid="task-duration"
      title={`${label}: ${duration}`}
    >
      {label} {duration}
    </span>
  )
}

function CompactionStatusRow({ state }: { state: SessionCompactionPresentation }) {
  const zh = currentLocale() === "zh"
  const label = state.running
    ? state.mode === "auto"
      ? (zh ? "上下文压缩中" : "Context compaction in progress")
      : (zh ? "正在压缩上下文" : "Compacting context")
    : state.mode === "auto"
      ? (zh ? "上下文已自动压缩" : "Context automatically compacted")
      : (zh ? "上下文已压缩" : "Context compacted")

  return (
    <div
      className="flex items-center gap-2 text-sm text-muted-foreground"
      role="status"
      aria-live="polite"
      data-testid="session-compaction-status"
    >
      <NotebookTabs className="size-4 shrink-0" strokeWidth={1.8} />
      <span className={cn("font-medium tracking-[-0.01em]", state.running && "live-activity-text")}>
        {label}
      </span>
    </div>
  )
}

export function StandaloneManualCompactionTask({ state }: { state: SessionCompactionPresentation }) {
  const fallbackStartedAt = React.useRef(Date.now())
  const [now, setNow] = React.useState(() => Date.now())
  const [open, setOpen] = React.useState(true)

  React.useEffect(() => {
    if (!state.running) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [state.running, state.startedAt])

  const startedAt = state.startedAt ?? fallbackStartedAt.current
  const locale = currentLocale() === "zh" ? "zh" : "en"
  const duration = formatTaskDuration(Math.max(0, now - startedAt), locale)
  const elapsed = locale === "zh" ? `耗时 ${duration}` : `Elapsed ${duration}`

  return (
    <div className="group/message-group mt-5 mx-auto w-full max-w-5xl px-3 md:px-8" data-testid="manual-compaction-task">
      {state.running ? (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger
            className="group/compaction flex w-full cursor-pointer items-center gap-1.5 border-b border-border/65 pb-3 text-left text-muted-foreground transition-colors duration-200 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45 focus-visible:ring-offset-4"
            data-testid="manual-compaction-toggle"
          >
            <span
              className="text-sm font-medium tracking-[-0.01em] tabular-nums"
              data-testid="manual-compaction-duration"
            >
              {elapsed}
            </span>
            <ChevronRight className="size-4 shrink-0 transition-transform duration-200 group-data-panel-open/compaction:rotate-90" />
          </CollapsibleTrigger>
          <CollapsibleContent className="h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] duration-200 ease-out data-starting-style:h-0 data-starting-style:opacity-0 data-ending-style:h-0 data-ending-style:opacity-0 [&[hidden]:not([hidden='until-found'])]:hidden">
            <div className="pt-4 pb-1">
              <CompactionStatusRow state={state} />
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : (
        <CompactionStatusRow state={state} />
      )}
    </div>
  )
}

function MessageTimestamp({ message, className }: { message: UIMessage; className?: string }) {
  const created = getMessageCreated(message)
  if (created === null) return null

  return (
    <span
      className={cn(
        "select-none whitespace-nowrap text-[11px] tabular-nums text-muted-foreground/70",
        className
      )}
      title={new Date(created).toLocaleString()}
    >
      {formatMessageTimestamp(created)}
    </span>
  )
}

interface ToolMessageProps {
  part: ToolUIPart | DynamicToolUIPart
}

export function toolRunPreviewLabel(part: ToolUIPart | DynamicToolUIPart): string {
  if (isBashToolPart(part)) {
    const command = redactSensitiveCommand(part.input?.command).trim()
    const description = redactSensitiveCommand(part.input?.description).trim()
    return description || command || getToolActivityLabel(part)
  }

  return getToolActivityLabel(part)
}

function ToolRunGroup({
  parts,
  isStreaming,
}: {
  parts: Array<ToolUIPart | DynamicToolUIPart>
  isStreaming: boolean
}) {
  const [open, setOpen] = React.useState(false)
  const firstRunningPart = parts.find(isToolPartInFlight)
  const previewPart = firstRunningPart ?? parts[0]
  if (!previewPart) return null

  const running = parts.some(isToolPartInFlight)
  const label = toolRunPreviewLabel(previewPart)
  const PreviewIcon = toolIcon(previewPart)

  React.useEffect(() => {
    if (!isStreaming) setOpen(false)
  }, [isStreaming])

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="w-full" data-testid="task-tool-run">
      <CollapsibleTrigger
        className="group/tool-run flex w-full min-w-0 cursor-pointer items-center gap-2 py-0.5 text-left text-sm text-muted-foreground transition-colors duration-200 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45 focus-visible:ring-offset-2"
        aria-label={`${open ? "Collapse" : "Expand"} ${parts.length} tool ${parts.length === 1 ? "call" : "calls"}`}
        data-testid="task-tool-run-toggle"
      >
        {running
          ? <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
          : <PreviewIcon className="size-3.5 shrink-0" aria-hidden="true" />}
        <span className="min-w-0 truncate">{label}</span>
        <ChevronRight className="size-4 shrink-0 opacity-0 transition-all duration-200 group-hover/tool-run:opacity-100 group-data-panel-open/tool-run:rotate-90 group-data-panel-open/tool-run:opacity-100" />
      </CollapsibleTrigger>
      <CollapsibleContent className="h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] duration-200 ease-out data-starting-style:h-0 data-starting-style:opacity-0 data-ending-style:h-0 data-ending-style:opacity-0 [&[hidden]:not([hidden='until-found'])]:hidden">
        <div className="space-y-2 pb-1 pl-6 pt-2">
          {parts.map((part, index) => (
            <ToolMessage
              key={part.type === "dynamic-tool" ? part.toolCallId : `tool-${index}`}
              part={part}
            />
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

/**
 * Error boundary around tool-part rendering. Tool inputs from streamed or
 * interrupted runs can violate their type contracts (partial/undefined
 * input); without this boundary a single bad part unmounts the entire app
 * (white screen). Seen in production on v0.15.3 via a todowrite part with
 * missing input.todos.
 */
class ToolMessage extends React.Component<ToolMessageProps, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: unknown) {
    console.error("[tool-part] render failed", error)
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="text-xs text-muted-foreground">Tool step unavailable</div>
      )
    }
    return <ToolMessageInner part={this.props.part} />
  }
}

const ToolMessageInner = ({ part }: ToolMessageProps) => {
  const { onMcpReconnect, onMcpReopenAuthorization, onMcpRetry } = useMessageList()

  if (isBashToolPart(part)) {
    return <BashTool part={part} />
  }

  if (isEditToolPart(part)) {
    return <EditTool part={part} />
  }

  if (isWriteToolPart(part)) {
    return <WriteFileTool part={part} />
  }

  if (isReadToolPart(part)) {
    return <ReadFileTool part={part} />
  }

  if (isGrepToolPart(part)) {
    return <GrepTool part={part} />
  }

  if (isGlobToolPart(part)) {
    return <GlobTool part={part} />
  }

  if (isLspToolPart(part)) {
    return <LspTool part={part} />
  }

  if (isApplyPatchToolPart(part)) {
    return <ApplyPatchTool part={part} />
  }

  if (isSkillToolPart(part)) {
    return <SkillTool part={part} />
  }

  if (isTodoWriteToolPart(part)) {
    return <TodoWriteTool part={part} />
  }

  if (isTaskToolPart(part)) {
    return <TaskStatusTool part={part} />
  }

  if (isWebFetchToolPart(part)) {
    return <WebfetchTool part={part} />
  }

  if (isWebSearchToolPart(part)) {
    return <WebsearchTool part={part} />
  }

  if (isQuestionToolPart(part)) {
    return <QuestionTool part={part} />
  }

  if (isEnvVarRequestToolPart(part)) {
    return <EnvVarRequestTool part={part} />
  }

  if (part.type === "dynamic-tool" && part.toolName === "jugglework_session_create") {
    return <JuggleWorkSessionCreateTool part={part} />
  }

  return (
    <Tool
      toolPart={part}
      onReconnect={onMcpReconnect}
      onReopenAuthorization={onMcpReopenAuthorization}
      onRetry={onMcpRetry}
    />
  )
}

export function taskStatusTitle(
  description: string,
  status: string,
  waitingForApproval: boolean,
  inFlight: boolean,
  retryAttempt?: number,
): string | undefined {
  if (waitingForApproval && inFlight) return `Agent: ${description} · Waiting for approval`
  if (status === "retrying" && retryAttempt) return `Agent: ${description} · Retrying provider · attempt ${retryAttempt}`
  return undefined
}

function taskSessionMetadata(part: ToolUIPart | DynamicToolUIPart) {
  const metadata = part.type === "dynamic-tool"
    ? (part.callProviderMetadata?.opencode as {
        toolMetadata?: { parentSessionId?: unknown; sessionId?: unknown }
      } | undefined)?.toolMetadata
    : undefined
  return {
    childSessionId: typeof metadata?.sessionId === "string" ? metadata.sessionId : "",
    parentSessionId: typeof metadata?.parentSessionId === "string" ? metadata.parentSessionId : "",
  }
}

function taskToolWaitsForApproval(
  part: ToolUIPart | DynamicToolUIPart,
  interactions: WorkspaceInteractionState,
  rootSessionId: string,
): boolean {
  if (!isTaskToolPart(part)) return false
  const { childSessionId, parentSessionId } = taskSessionMetadata(part)
  return Boolean(childSessionId) && (!parentSessionId || parentSessionId === rootSessionId)
    ? taskHasPendingInteraction(interactions, rootSessionId, childSessionId)
    : false
}

function TaskStatusTool({ part }: { part: ToolUIPart | DynamicToolUIPart }) {
  const { workspaceId, sessionId } = useMessageList()
  const { childSessionId } = taskSessionMetadata(part)
  const interactions = useQueryCacheState<WorkspaceInteractionState>(
    workspaceInteractionsKey(workspaceId),
    EMPTY_WORKSPACE_INTERACTIONS,
  )
  const waitingForApproval = taskToolWaitsForApproval(part, interactions, sessionId)
  const inFlight = isToolPartInFlight(part)
  const status = useSessionActivityStore((state) => (
    childSessionId ? state.getStatus(workspaceId, childSessionId) : "idle"
  ))
  const providerRetry = useSessionActivityStore((state) => (
    childSessionId ? state.getProviderRetry(workspaceId, childSessionId) : null
  ))
  const input = part.input && typeof part.input === "object"
    ? part.input as { description?: unknown }
    : null
  const description = typeof input?.description === "string" && input.description.trim()
    ? input.description.trim()
    : "Subagent task"
  const title = taskStatusTitle(description, status, waitingForApproval, inFlight, providerRetry?.attempt)

  return (
    <div data-task-waiting-for-approval={waitingForApproval && inFlight ? "true" : undefined}>
      <Tool title={title} toolPart={part} />
    </div>
  )
}

const isEmptyMessage = (message: UIMessage): boolean => message.parts.length === 0

function isSessionErrorMessage(message: UIMessage) {
  return message.id.startsWith(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX)
}

function retryDelaySeconds(status: ProviderRetryActivity) {
  return status.next === null ? 0 : Math.max(0, Math.round((status.next - Date.now()) / 1000))
}

interface FileMessageProps {
  part: FileUIPart
  tone: "user" | "assistant"
}

function FileMessage({ part, tone }: FileMessageProps) {
  const title = getFileTitle(part)
  const badge = getMediaBadge(part)
  const isImage = part.mediaType.startsWith("image/") && Boolean(part.url)
  const downloadUrl = getSafeFileDownloadUrl(part)
  const { openTargets, onOpenTarget } = useOpenTargets()
  const target = resolveFileReference(part.url, openTargets)
  const { client, workspaceId, sessionId } = useMessageList()
  const materialized = React.useRef<{ url: string; attachment: ComposerAttachment } | null>(null)
  const [opening, setOpening] = React.useState(false)
  const handleOpen = async () => {
    if (!onOpenTarget) return
    if (target) { onOpenTarget({ ...target, name: title }); return }
    if (!downloadUrl || !client) return
    setOpening(true)
    try {
      // TIPS: 兼容历史消息中的内嵌附件；先建立同一工作区文件，再复用右侧编辑入口。
      if (materialized.current?.url !== part.url) {
        const blob = await fetch(downloadUrl).then((response) => response.blob())
        const file = new File([blob], title, { type: part.mediaType })
        materialized.current = { url: part.url, attachment: { id: part.url, file, name: title, size: file.size, mimeType: part.mediaType, kind: "file" } }
      }
      const path = await materializeComposerAttachment({ attachment: materialized.current.attachment, endpoint: { client, workspaceId }, sessionId })
      const result = await client.resolveArtifacts(workspaceId, [{ kind: "file", value: path }])
      const resolved = result.items.find((item) => item.kind === "file" && item.exists === true) as OpenTarget | undefined
      if (!resolved) throw new Error(t("artifact.file_missing"))
      onOpenTarget({ ...resolved, name: title })
    } catch (error) { toast.error(error instanceof Error ? error.message : t("artifact.operation_failed")) }
    finally { setOpening(false) }
  }

  const handleDownload = React.useCallback(() => {
    if (!downloadUrl) return
    const anchor = document.createElement("a")
    anchor.href = downloadUrl
    anchor.download = title
    anchor.rel = "noopener noreferrer"
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
  }, [downloadUrl, title])

  if (isImage && tone === "user") {
    return <ImageAttachmentBadge src={part.url} alt={title} />
  }

  if (isImage) {
    return (
      <Image
        src={part.url}
        alt={title}
        loading="lazy"
        decoding="async"
        previewMaxWidth={280}
        previewMaxHeight={160}
        className="rounded-xl border border-border/70"
      />
    )
  }

  return (
    <div className="flex h-auto w-fit min-w-0 max-w-full shrink items-center justify-start gap-2 rounded-xl border border-border/70 bg-background/40 ps-2 pe-2 py-1 text-left text-sm font-medium whitespace-normal">
      <button type="button" className="flex min-w-0 items-center gap-2 pe-2 text-left hover:text-primary disabled:cursor-default" disabled={opening || !onOpenTarget || (!target && (!downloadUrl || !client))} onClick={() => void handleOpen()} aria-label={`${t("file_window.open")} ${title}`}>
        <DescriptiveButtonIcon>
          <FileIcon className="size-5 shrink-0" />
        </DescriptiveButtonIcon>
        <DescriptiveButtonContent className="gap-0">
          <DescriptiveButtonTitle className="truncate text-xs">{title}</DescriptiveButtonTitle>
          {badge ? (
            <DescriptiveButtonDescription className="text-[10px]">
              {badge}
            </DescriptiveButtonDescription>
          ) : null}
        </DescriptiveButtonContent>
      </button>
      {downloadUrl ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={handleDownload}
          aria-label={`Download ${title}`}
        >
          <Download className="size-3" />
          Download
        </Button>
      ) : null}
    </div>
  )
}

interface CopyMessageButtonProps {
  messages: UIMessage[]
}

function CopyMessageButton({ messages }: CopyMessageButtonProps) {
  const [copied, setCopied] = React.useState(false)
  const text = React.useMemo(() => getMessagesText(messages), [messages])

  const onCopy = React.useCallback(async () => {
    if (!text) {
      return
    }

    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      // ignore clipboard failures
    }
  }, [text])

  if (!text) {
    return null
  }

  return (
    <MessageAction tooltip={copied ? t("session.message_copied") : t("session.message_copy")}>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={t("session.message_copy")}
        onClick={() => void onCopy()}
      >
        {copied ? <Check /> : <Copy />}
      </Button>
    </MessageAction>
  )
}

type AssistantMessageProps = {
  message: UIMessage
  isLastMessage: boolean
  isStreaming: boolean
  isLastStep: boolean
  presentation?: "default" | "process" | "summary"
}

const AssistantMessage = React.memo(
  ({ message, isStreaming, presentation = "default" }: AssistantMessageProps) => {
    const { showThinking, highlightQuery } = useMessageList()
    const isProcess = presentation === "process"
    const assistantRenderGroups = React.useMemo(
      () => getAssistantRenderGroups(message.parts, showThinking),
      [message.parts, showThinking]
    )

    if (assistantRenderGroups.length === 0) return null

    return (
      <Message
        className={cn(
          "flex w-full flex-col items-start gap-2",
          isProcess ? "px-0" : "mx-auto max-w-5xl px-3 md:px-8",
        )}
        data-message-id={message.id}
        data-message-role={message.role}
      >
        <div className="group flex w-full flex-col gap-0 space-y-2">
          {assistantRenderGroups.map((group, index) => {
            if (group.kind === "text") {
              return (
                <MessageContent
                  key={`text-${index}`}
                  className={cn(
                    "prose w-full min-w-0 flex-1 rounded-lg bg-transparent p-0 text-foreground",
                    isProcess
                      ? "text-[15px] leading-6 tracking-normal text-foreground/90 [&_li]:my-0.5 [&_p]:my-2 [&_p]:leading-6"
                      : "text-[15px] leading-6 tracking-normal [&_li]:my-0.5 [&_p]:my-3 [&_p]:leading-6",
                  )}
                  markdown
                  highlightQuery={highlightQuery}
                >
                  {group.text}
                </MessageContent>
              )
            }

            if (group.kind === "reasoning") {
              return (
                <MessageContent
                  key={`reasoning-${index}`}
                  className={cn(
                    "prose w-full min-w-0 flex-1 rounded-lg bg-transparent p-0 text-muted-foreground",
                    isProcess
                      ? "text-[15px] leading-6 tracking-normal [&_li]:my-0.5 [&_p]:my-2 [&_p]:leading-6"
                      : "text-[15px] leading-6 tracking-normal [&_p]:my-3 [&_p]:leading-6",
                  )}
                  markdown
                >
                  {group.text}
                </MessageContent>
              )
            }

            if (group.kind === "compaction") {
              return <CompactionStatusRow key={`compaction-${index}`} state={group.state} />
            }

            if (group.kind === "file") {
              return (
                <div key={`file-${index}`} className="w-fit max-w-full">
                  <FileMessage part={group.part} tone="assistant" />
                </div>
              )
            }

            return (
              <div key={`tools-${index}`} className={cn("w-full", isProcess && "py-0.5")}>
                <ToolRunGroup parts={group.parts} isStreaming={isStreaming} />
              </div>
            )
          })}
        </div>
      </Message>
    )
  }
)

AssistantMessage.displayName = "AssistantMessage"

type UserMessageProps = {
  message: UIMessage
  isStreaming: boolean
}

type UserPluginChip = { kind: ComposerCapabilityKind; name: string; designPlugin?: boolean; musicPlugin?: boolean }

function UserSkillChip(props: UserPluginChip & { pluginStyle?: boolean }) {
  useLocale()
  const icon = props.musicPlugin ? desktopPluginLogo("workshop-music", "size-4") ?? <Music size={16} aria-hidden />
    : props.designPlugin ? desktopPluginLogo("juggledesign", "size-4") : pluginTagIcon(props.kind, props.name)
  const label = props.musicPlugin ? t("navigation.jugglemusic")
    : props.designPlugin ? t("navigation.juggledesign") : localizedCapabilityLabel(props.kind, props.name)
    ?? (props.kind === "skill" && props.name === "workflow-creator" ? "生成工作流" : props.name)
  return (
    <span
      className={`mx-0.5 align-middle ${composerCapabilityTagClassName(props.pluginStyle ? "extension" : props.kind)}`}
      title={`${composerCapabilityTagTitlePrefix(props.kind)}: ${label}`}
    >
      {icon && <span aria-hidden="true" className={pluginTagIconClass}>{icon}</span>}
      {label}
    </span>
  )
}

function renderPlainTextWithSearchHighlights(text: string, highlightQuery: string | undefined, keyPrefix: string) {
  const needle = highlightQuery?.trim().toLowerCase() ?? ""
  if (needle.length < 2) return text

  const lower = text.toLowerCase()
  if (!lower.includes(needle)) return text

  const nodes: React.ReactNode[] = []
  let cursor = 0
  let matchIndex = lower.indexOf(needle)
  while (matchIndex >= 0) {
    if (matchIndex > cursor) {
      nodes.push(text.slice(cursor, matchIndex))
    }
    const end = matchIndex + needle.length
    nodes.push(
      <mark
        key={`${keyPrefix}:match:${matchIndex}`}
        data-search-highlight="true"
        className={SEARCH_HIGHLIGHT_MARK_CLASS}
      >
        {text.slice(matchIndex, end)}
      </mark>
    )
    cursor = end
    matchIndex = lower.indexOf(needle, cursor)
  }

  if (cursor < text.length) {
    nodes.push(text.slice(cursor))
  }

  return nodes
}

/** 用户历史消息保留可点击的云文档引用标签。 */
function UserCloudDocChip({ reference }: { reference: CloudDocReference }) {
  const { sessionId } = useMessageList();
  return <Badge variant="secondary" render={<button type="button" />} title={reference.title} onClick={() => openCloudDocTab(sessionId, reference)}><Cloud aria-hidden />{t("cloud_docs.reference_label")} · {reference.title}{reference.blockIds?.length ? ` · ${t("cloud_docs.reference_blocks", { count: String(reference.blockIds.length) })}` : ""}</Badge>;
}

function renderUserText(text: string, highlightQuery: string | undefined) {
  const cloudParts = text.split(/(\[cloud-doc [^\]\s]+\])/);
  if (cloudParts.length > 1) return cloudParts.map((part, index) => {
    const ref = parseCloudDocToken(part);
    return ref ? <UserCloudDocChip key={index} reference={ref} /> : <React.Fragment key={index}>{renderPlainTextWithSearchHighlights(part, highlightQuery, String(index))}</React.Fragment>;
  });
  return renderPlainTextWithSearchHighlights(text, highlightQuery, "text")
}

const UserMessage = React.memo(
  ({ message, isStreaming }: UserMessageProps) => {
    const { historyActionsEnabled, onRevertToUserMessage, onForkAtMessage, onEditUserMessage, editDisabled, historyEditor, highlightQuery } = useMessageList()
    const deliveries = useFileDeliveries()
    const officeHistory = deliveries?.data?.turns.find((turn) => turn.turnId === message.id)?.officeSelection
    const officePlugin = officePluginDisplayKind(message.parts)
    const messageText = React.useMemo(() => getMessagesText([message]), [message])
    const inlineParts = React.useMemo(
      () => message.parts.filter((part) => (part.type === "text" && Boolean(part.text)) || isFileUIPart(part)),
      [message.parts],
    )
    const motionPlugin = message.parts.some(part => part.type === "text" && part.providerMetadata?.opencode?.motionPlugin === true)
    const displayParts = inlineParts.map(part => {
      if (part.type !== "text") return { part, plugins: [], selection: undefined, body: undefined };
      const metadata = part.providerMetadata?.opencode;
      const selection = metadata?.officeSelection as { text: string; selections: Array<{ label: string; name: string; range: string; text: string }> } | undefined;
      const validSelection = selection && typeof selection.text === "string" && Array.isArray(selection.selections) ? selection : undefined;
      const text = validSelection?.text ?? (typeof metadata?.cloudDocSourceText === "string" ? metadata.cloudDocSourceText : part.text);
      return { part, ...splitMessagePluginText(text), selection: validSelection };
    });
    const pluginChips = new Map<string, UserPluginChip>();
    for (const item of displayParts) {
      for (const plugin of item.plugins ?? []) pluginChips.set(JSON.stringify([plugin.kind, plugin.name]), plugin);
    }
    for (const name of [officePlugin && officePluginTokenName(officePlugin), motionPlugin && "JuggleMotion"]) {
      if (name) pluginChips.set(JSON.stringify(["extension", name]), { kind: "extension", name });
    }
    if (message.role === "user" && message.parts.some(part => part.type === "text" && part.providerMetadata?.opencode?.designPlugin === true)) {
      pluginChips.set(JSON.stringify(["extension", "JuggleDesign"]), { kind: "extension", name: "JuggleDesign", designPlugin: true });
    }
    if (message.role === "user" && message.parts.some(part => part.type === "text" && part.providerMetadata?.opencode?.musicPlugin === true)) {
      pluginChips.set(JSON.stringify(["extension", "JuggleMusic"]), { kind: "extension", name: "JuggleMusic", musicPlugin: true });
    }
    const hasContent = inlineParts.length > 0

    if (!hasContent) return null

    return (
      <Message
        className="mx-auto flex w-full max-w-5xl flex-col items-end gap-2 px-3 md:px-8"
        data-message-id={message.id}
        data-message-role={message.role}
      >
        {historyEditor?.messageId === message.id ? (
          <div className="flex w-full max-w-[46rem] flex-col items-center gap-3">
            <MessageTimestamp message={message} className="text-[13px]" />
            <HistoryMessageEditor key={message.id} {...historyEditor} disabled={editDisabled} />
          </div>
        ) : (
        <ContextMenu>
          <ContextMenuTrigger
            // Override Trigger's select-none so user bubbles stay copyable.
            className="!select-text"
            render={
              <div
                className="group/message-actions group flex w-full flex-col items-end gap-1 !select-text"
                style={{ userSelect: "text" }}
              >
                {hasContent ? (
                  /* 发送消息气泡背景统一 token --app-msg-sent-bg（定义于 app/index.css，消息页同源） */
                  <MessageContent
                    data-testid="sent-message-bubble"
                    className="bg-[var(--app-msg-sent-bg)] text-foreground max-w-[85%] rounded-3xl px-4 py-2.5 text-[15px] leading-6 tracking-normal sm:max-w-[75%] !select-text not-prose"
                    style={{ userSelect: "text" }}
                  >
                    {pluginChips.size > 0 ? <span className="inline" data-testid="sent-message-plugin-labels">
                      {[...pluginChips].map(([key, plugin]) => <React.Fragment key={key}><UserSkillChip {...plugin} pluginStyle />{" "}</React.Fragment>)}
                    </span> : null}
                    {officeHistory && !inlineParts.some((part) => part.type === "text" && part.providerMetadata?.opencode?.officeSelection) ? <span className="mb-1 flex flex-wrap gap-1">
                      {officeHistory.references.map((ref) => <span key={ref.referenceId} tabIndex={0} className="inline-flex items-center gap-1 rounded-lg bg-foreground/5 px-2 py-0.5 text-sm" title={`${ref.preview.name}\n${ref.preview.range}\n${ref.preview.text}`}>
                        <FileIcon size={14} aria-hidden />{ref.kind.startsWith("sheet-") ? "表格选区" : ref.kind.startsWith("slide-") ? "幻灯片选区" : "文档选区"}
                      </span>)}
                    </span> : null}
                    {displayParts.map(({ part, selection, body }, index) => {
                      if (part.type === "text") {
                        if (selection) return (
                          <div key={`office-${index}`} className="my-0.5 inline-flex w-full flex-wrap items-start gap-1.5">
                            {selection.selections.map((item, position) => <span key={position} tabIndex={0} className="group/selection relative inline-flex items-center gap-1 rounded-lg bg-foreground/5 px-2 py-0.5 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
                              <FileIcon size={14} aria-hidden />{item.label}
                              <span role="tooltip" className="pointer-events-none absolute bottom-full left-0 z-30 mb-2 hidden w-max max-w-80 rounded-xl border bg-popover p-3 text-sm font-normal text-popover-foreground shadow-lg group-hover/selection:block group-focus/selection:block">
                                <span className="mb-1 block font-medium">{item.name}</span><span className="block">{item.range}</span>{item.text ? <span className="mt-1 line-clamp-3 block whitespace-pre-wrap text-muted-foreground">{item.text}</span> : null}
                              </span>
                            </span>)}
                            <UserMessageText text={body ?? ""} highlightQuery={highlightQuery} renderText={renderUserText} />
                          </div>
                        );
                        return body?.trim() ? (
                          <UserMessageText key={`text-${index}`}
                            text={body}
                            inlineStart={pluginChips.size > 0}
                            highlightQuery={highlightQuery} renderText={renderUserText} />
                        ) : null
                      }
                      if (isFileUIPart(part)) {
                        return (
                          <span
                            key={`file-${part.url}-${index}`}
                            className="mx-1 inline-flex align-middle not-prose"
                          >
                            <FileMessage part={part} tone="user" />
                          </span>
                        )
                      }
                      return null
                    })}
                  </MessageContent>
                ) : null}
                {!isStreaming && (
                  <MessageActions className={cn("flex items-center gap-0", MESSAGE_ACTIONS_REVEAL_CLASS)}>
                    <MessageTimestamp message={message} className="mr-1.5" />
                    <CopyMessageButton messages={[message]} />
                    {messageText ? (
                      <MessageAction tooltip={t("session.edit_message_label")}>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={t("session.edit_message_label")}
                          disabled={!historyActionsEnabled || editDisabled}
                          onClick={() => onEditUserMessage(message.id, messageText)}
                        >
                          <Pencil />
                        </Button>
                      </MessageAction>
                    ) : null}
                    <MessageAction tooltip={t("session.branch_new_chat")}>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t("session.branch_new_chat")}
                        disabled={!historyActionsEnabled}
                        onClick={() => onForkAtMessage(message.id)}
                      >
                        <Split className="rotate-90" />
                      </Button>
                    </MessageAction>
                    <MessageAction tooltip={t("session.revert_label")}>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t("session.revert_label")}
                        disabled={!historyActionsEnabled}
                        onClick={() => onRevertToUserMessage(message.id)}
                      >
                        <Undo2 />
                      </Button>
                    </MessageAction>
                  </MessageActions>
                )}
              </div>
            }
          />
          <ContextMenuContent className="w-56">
            {messageText ? (
              <ContextMenuItem disabled={!historyActionsEnabled || editDisabled} onClick={() => onEditUserMessage(message.id, messageText)}>
                <Pencil className="size-4" />
                {t("session.edit_message_label")}
              </ContextMenuItem>
            ) : null}
            {messageText ? (
              <ContextMenuItem onClick={() => void navigator.clipboard.writeText(messageText)}>
                <Copy className="size-4" />
                {t("session.message_copy")}
              </ContextMenuItem>
            ) : null}
            <ContextMenuItem disabled={!historyActionsEnabled} onClick={() => onForkAtMessage(message.id)}>
              <Split className="size-4 rotate-90" />
              {t("session.branch_new_chat")}
            </ContextMenuItem>
            <ContextMenuItem disabled={!historyActionsEnabled} onClick={() => onRevertToUserMessage(message.id)}>
              <Undo2 className="size-4" />
              {t("session.revert_label")}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        )}
      </Message>
    )
  }
)

UserMessage.displayName = "UserMessage"

type MessageComponentProps = {
  message: UIMessage
  isLastMessage: boolean
  isStreaming: boolean
  isLastStep: boolean
  presentation?: "default" | "process" | "summary"
}

const MessageComponent = React.memo(
  ({ message, isLastMessage, isStreaming, isLastStep, presentation }: MessageComponentProps) => {
    if (isSessionErrorMessage(message)) {
      return <SessionErrorMessage error={getMessagesText([message]) || "Session failed"} />
    }

    if (isEmptyMessage(message)) {
      return null
    }

    if (message.role === "assistant") {
      return (
        <AssistantMessage
          message={message}
          isLastMessage={isLastMessage}
          isStreaming={isStreaming}
          isLastStep={isLastStep}
          presentation={presentation}
        />
      )
    }

    return (
      <>
        <UserMessage message={message} isStreaming={isStreaming} />
        <ImageTurnCard messageId={message.id} />
      </>
    )
  }
)

MessageComponent.displayName = "MessageComponent"

// TIPS: 容器与消息正文/「耗时」行保持同一套 max-w-5xl + px-3/md:px-8，
// 左边缘才能和上下文对齐；此前用的是 max-w-3xl + px-2/md:px-10，会偏右十几像素。
const LoadingMessage = React.memo(({ label, messages }: { label?: string; messages: UIMessage[] }) => {
  const userMessageIndex = loadingTaskUserMessageIndex(messages)
  return (
  <Message className="mx-auto -mt-1 flex w-full max-w-5xl flex-col items-start gap-0 px-3 md:px-8">
    <div className="group flex w-full flex-col gap-0">
      {userMessageIndex >= 0 ? (
        <div className="mb-2 border-b border-border/65 pb-3">
          <TaskDuration messages={messages} userMessageIndex={userMessageIndex} isStreaming />
        </div>
      ) : null}
      <div className="flex items-center py-0 text-sm" role="status" aria-live="polite">
        <span className="live-activity-text font-medium tracking-[-0.01em]">
          {`${label ?? liveActivityLabel("responding")}...`}
        </span>
      </div>
    </div>
  </Message>
  )
})

LoadingMessage.displayName = "LoadingMessage"

interface RetryMessageProps {
  status: ProviderRetryActivity
}

function RetryActionButton(props: { link: string; label: string }) {
  return (
    <Button
      variant="outline"
      size="sm"
      className="h-7 border-amber-500/70 bg-amber-50 text-xs text-amber-950 hover:bg-amber-100"
      onClick={() => void openDesktopUrl(props.link)}
    >
      {props.label}
    </Button>
  )
}

const RetryMessage = React.memo(({ status }: RetryMessageProps) => {
  const [seconds, setSeconds] = React.useState(() => retryDelaySeconds(status))

  React.useEffect(() => {
    const update = () => setSeconds(retryDelaySeconds(status))
    update()
    const timer = window.setInterval(update, 1000)
    return () => window.clearInterval(timer)
  }, [status])

  const info = currentLocale() === "zh"
    ? (seconds > 0
        ? `${seconds}秒后重试 · 第 ${status.attempt} 次尝试`
        : `正在重试 · 第 ${status.attempt} 次尝试`)
    : (seconds > 0
        ? `Retrying in ${seconds}s · attempt ${status.attempt}`
        : `Retrying · attempt ${status.attempt}`)
  const action = status.action

  return (
    <Message className="not-prose mx-auto flex w-full max-w-3xl flex-col items-start gap-2 px-0 md:px-10">
      <div className="group flex w-full flex-col items-start gap-0">
        <div className="text-foreground flex min-w-0 flex-1 flex-col gap-2 rounded-lg border-2 border-amber-300 bg-amber-300/20 px-3 py-2">
          <div className="flex items-start gap-2">
            <LoaderCircle size={16} className="mt-0.5 shrink-0 animate-spin text-amber-700" />
            <div className="min-w-0 space-y-1">
              <p className="whitespace-pre-wrap text-sm font-medium text-amber-900">{status.message}</p>
              <p className="text-xs text-amber-800">{info}</p>
            </div>
          </div>
          {action ? (
            <div className="ml-6 space-y-1 border-t border-amber-400/60 pt-2">
              <p className="text-xs font-medium text-amber-950">{action.title}</p>
              <p className="text-xs text-amber-900">{action.message}</p>
              {action.link ? (
                <RetryActionButton link={action.link} label={action.label} />
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </Message>
  )
})

RetryMessage.displayName = "RetryMessage"

const isMessageEmptyGroup = (messages: UIMessageWithIndex[]) =>
  messages.every(message => isEmptyMessage(message.message) && !isTaskStoppedMessage(message.message));

const getRenderableMessages = (messages: UIMessageWithIndex[]) =>
  messages.flatMap((item) => {
    const renderableMessage = getRenderableMessage(item.message);

    return renderableMessage ? [{ ...item, message: renderableMessage }] : []
  })

function getRenderableMessage(message: UIMessage) {
  const parts = message.parts.filter((part) => part.type === "text" || part.type === "file");

  return parts.length > 0 ? { ...message, parts } : null;
}

const SessionProposal = React.lazy(() => import("@/react-app/domains/workflows/session-result"))

function WorkflowResults({ turns, messages }: { turns: UIMessage[]; messages: UIMessage[] }) {
  const { workspaceId, sessionId } = useMessageList()
  const ids = new Set<string>()
  for (const message of turns) for (const part of message.parts) {
    if (part.type !== "dynamic-tool" || part.toolName !== "jugglework_workflow_propose" || part.state !== "output-available") continue
    try {
      const output = typeof part.output === "string" ? JSON.parse(part.output) : part.output
      if (typeof output?.proposalId === "string" && /^[a-f0-9-]{36}$/.test(output.proposalId)) ids.add(output.proposalId)
    } catch { /* 不完整的工具响应没有可用的候选标识。 */ }
  }
  if (!ids.size || !workspaceId || !sessionId) return null
  return <div className="mx-auto w-full max-w-5xl px-3 md:px-8">
    <React.Suspense fallback={null}>
      {Array.from(ids, id => (
        <SessionProposal key={id} id={id} workspaceId={workspaceId} sessionId={sessionId}
          newer={messages.some(m => m.parts.some(p => p.type === "dynamic-tool" && p.toolName === "jugglework_workflow_propose" && p.state === "output-available" && (p.input as { previous?: string } | undefined)?.previous === id))} />
      ))}
    </React.Suspense>
  </div>
}

function GeneratedImageResultList({ messages }: { messages: UIMessage[] }) {
  const context = React.useContext(ImageTurnsContext)
  const results = React.useMemo(() => generatedImageResultsFromMessages(messages), [messages])
  const jobs = context?.turns.filter(turn => turn.origin === "agent"
    && messages.some(message => message.id === turn.request.messageId)
    && !results.some(result => result.path === turn.artifact?.path)) ?? []
  if (!results.length && !jobs.length) return null

  return (
    <div className="mx-auto mt-4 grid w-full max-w-5xl gap-3 px-3 md:px-8">
      {jobs.map(turn => <ImageTurnCard key={turn.id} messageId={turn.request.messageId} />)}
      {results.map(result => {
        const turn = context?.turns.find(item => item.artifact?.path === result.path)
        return <div key={result.path}>
          <GeneratedImageResultCard result={result} />
          {turn && <ImageActions turn={turn} />}
        </div>
      })}
    </div>
  )
}

function GeneratedVideoResultList({
  messages,
  allMessages,
}: {
  messages: UIMessage[]
  allMessages: UIMessage[]
}) {
  const jobs = React.useMemo(
    () => generatedVideoJobsForMessageScope(messages, allMessages),
    [allMessages, messages],
  )
  if (jobs.length === 0) return null

  return (
    <div className="mx-auto mt-4 grid w-full max-w-5xl gap-3 px-3 md:px-8">
      {jobs.map((job) => <GeneratedVideoResultCard key={job.id} job={job} />)}
    </div>
  )
}

interface AssistantMessageGroupProps {
  isLastGroup: boolean
  items: UIMessageWithIndex[]
  messages: UIMessage[]
  isStreaming: boolean
}

export { formatToolProgressSummary } from "@/lib/tool-activity"

function MessageGroup({
  items,
  messages,
  isStreaming,
  isLastGroup,
}: AssistantMessageGroupProps) {
  const { historyActionsEnabled, onRevertToUserMessage, onForkAtMessage, client, workspaceId, sessionId, cloudDocsBusy } = useMessageList()
  const artifactActions = useArtifactActions()
  const lastItem = items[items.length - 1]
  // Branch/revert must target a real server-side message id. Synthetic
  // client-side messages (e.g. session errors) don't exist on the server and
  // silently corrupt fork/revert boundaries.
  const lastRealItem = items.findLast((item) => !isSessionErrorMessage(item.message))
  // The raw transcript can end in a hidden auto-continue marker.
  const isLiveGroup = isStreaming && isLastGroup
  const [processOpen, setProcessOpen] = React.useState(() => isLiveGroup)
  const turnMessages = React.useMemo(() => items.map((item) => item.message), [items])
  const userMessageIndex = taskPromptIndex(messages, items[0]?.index ?? 0)
  const turnId = messages[userMessageIndex]?.id
  const design = useDesignChat()
  const result = React.useMemo(() => designResult(turnMessages,turnId),[turnMessages,turnId])
  const designRow = result && design?.artifact(result)
  const deliveries = useFileDeliveries()
  const delivery = deliveries?.data?.turns.find((turn) => turn.turnId === turnId)
  const candidates = useArtifacts(turnMessages, { includeTargetFallbacks: false, deliverablesOnly: true, stableOrder: true })
  const artifacts = React.useMemo(() => delivery && deliveries?.data && turnId
    ? artifactsFromDelivery(deliveries.data, turnId)
    : candidates.filter(canDisplayArtifact).map((artifact) => deliveries?.data ? { ...artifact, sizeBytes: undefined } : artifact), [delivery, deliveries?.data, turnId, candidates])
  const { openTargets: verifiedTargets } = useOpenTargets()
  const fileReferences = React.useMemo(() => getArtifactFileReferences(turnMessages, verifiedTargets, artifacts), [turnMessages, verifiedTargets, artifacts])
  const cardArtifacts = React.useMemo(() => {
    const mediaPaths = [
      ...generatedImageResultsFromMessages(turnMessages).map((result) => result.path),
      ...generatedVideoJobsForMessageScope(turnMessages, messages).flatMap((job) => job.artifact ? [job.artifact.path] : []),
    ].map((path) => path.replace(/\\/g, "/"))
    return artifactsWithTurnDiffs(artifacts, messages[userMessageIndex], turnMessages, artifactActions?.workspaceRoot).filter((artifact) => !mediaPaths.some((path) => path === artifact.path || path.endsWith(`/${artifact.path}`)))
  }, [artifacts, turnMessages, messages, userMessageIndex, artifactActions?.workspaceRoot])

  React.useEffect(() => {
    setProcessOpen(isLiveGroup)
  }, [isLiveGroup])

  if (!lastItem || isMessageEmptyGroup(items)) {
    return null;
  }

  const manualCompaction = items.length === 1
    ? getSessionCompactionFromMessage(items[0]!.message)
    : null
  if (manualCompaction && manualCompaction.mode !== "auto") {
    return <StandaloneManualCompactionTask state={manualCompaction} />
  }

  const { processItems, summaryItems, errorItems } = splitAssistantTaskMessages(items, isLiveGroup)
  const processDisplayItem = mergeAssistantProcessItems(processItems)
  const processMessages = processItems.map((item) => item.message)
  const hasAuthoredProcessText = processMessages.some((message) =>
    message.parts.some((part) => part.type === "text" && part.text.trim().length > 0),
  )
  const toolActivitySummary = !hasAuthoredProcessText ? getToolActivitySummary(processMessages) : null
  const toolProgressLabel = toolActivitySummary
    ? formatToolProgressSummary(
        liveActivityLabel(getLiveActivityKind(processMessages)),
        toolActivitySummary,
      )
    : null
  const renderableItems = getRenderableMessages(summaryItems.length > 0 ? summaryItems : errorItems)
  const summaryItem = renderableItems.at(-1)
  const lastTextMessage = summaryItem ? getLastTextPart(summaryItem.message) : null
  // 只要有过程内容就保留折叠器：运行中默认展开，结束后收起但仍可展开。
  // TIPS: 此前的条件是 `processItems.length > 0 && (isLiveGroup || summaryItems.length === 0)`，
  // 任务一结束并产出结论，整个折叠器（连同「耗时」后面的箭头）就消失，
  // 于是流式期间折起来的过程再也展不开。
  const showProcessDisclosure = processItems.length > 0
  const showTaskTiming = userMessageIndex >= 0 && getMessageCreated(messages[userMessageIndex]) !== null

  const renderItem = (
    item: UIMessageWithIndex,
    groupIndex: number,
    presentation: "process" | "summary",
  ) => {
    const isLastMessage = item.index === messages.length - 1

    return (
      <React.Fragment key={item.message.id}>
        <MessageComponent
          message={item.message}
          isLastMessage={isLastMessage}
          isStreaming={isLastMessage && isStreaming}
          isLastStep={groupIndex === items.length - 1}
          presentation={presentation}
        />
      </React.Fragment>
    )
  }

  return (
    <FileReferenceProvider targets={fileReferences}>
    <div className="group/message-actions group/message-group mt-5 flex flex-col gap-0">
      {showProcessDisclosure ? (
        <Collapsible open={processOpen} onOpenChange={setProcessOpen} className="mx-auto w-full max-w-5xl px-3 md:px-8">
          <CollapsibleTrigger
            className="group/process flex w-full cursor-pointer items-center gap-1.5 border-b border-border/65 pb-3 text-left text-muted-foreground transition-colors duration-200 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45 focus-visible:ring-offset-4"
            data-testid="task-process-toggle"
          >
            {showTaskTiming ? (
              <TaskDuration
                messages={messages}
                userMessageIndex={userMessageIndex}
                isStreaming={isLiveGroup}
              />
            ) : (
              <span className="text-sm font-medium">
                {currentLocale() === "zh" ? "执行过程" : "Process"}
              </span>
            )}
            <ChevronRight className="size-4 shrink-0 transition-transform duration-200 group-data-panel-open/process:rotate-90" />
          </CollapsibleTrigger>
          <CollapsibleContent className="h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] duration-200 ease-out data-starting-style:h-0 data-starting-style:opacity-0 data-ending-style:h-0 data-ending-style:opacity-0 [&[hidden]:not([hidden='until-found'])]:hidden">
            <div className={cn("pt-4", isLiveGroup ? "pb-1" : "pb-5")}>
              {isLiveGroup && toolProgressLabel ? (
                <div className="mb-2 text-sm font-medium text-muted-foreground" role="status" aria-live="polite">
                  {toolProgressLabel}
                </div>
              ) : null}
              {processDisplayItem ? (
                <MessageComponent
                  message={processDisplayItem.message}
                  isLastMessage={processDisplayItem.index === messages.length - 1}
                  isStreaming={isLiveGroup}
                  isLastStep={processItems.length === items.length}
                  presentation="process"
                />
              ) : null}
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : showTaskTiming ? (
        <div className="mx-auto w-full max-w-5xl px-3 md:px-8">
          <div className="border-b border-border/65 pb-3">
            <TaskDuration
              messages={messages}
              userMessageIndex={userMessageIndex}
              isStreaming={isLiveGroup}
            />
          </div>
        </div>
      ) : null}
      <div className={cn(
        (showProcessDisclosure || showTaskTiming) && (isLiveGroup && processOpen ? "pt-2" : "pt-5"),
      )}>
        {summaryItems.map((item, groupIndex) => renderItem(item, processItems.length + groupIndex, "summary"))}
        {errorItems.map((item, groupIndex) => renderItem(item, processItems.length + summaryItems.length + groupIndex, "summary"))}
      </div>
      {turnId && !isLiveGroup && <LyricResultCard turnId={turnId} />}
      {turnId && <CloudDocsTurnCard client={client} workspaceId={workspaceId} sessionId={sessionId} messageId={turnId} busy={cloudDocsBusy || isStreaming} />}
      {turnId && <NativeActionTurnCards client={client} workspaceId={workspaceId} sessionId={sessionId} turnId={turnId} />}
      {!isLiveGroup ? <ArtifactCards artifacts={cardArtifacts} designRow={designRow} turnId={turnId} onUndo={historyActionsEnabled && !isStreaming && turnId ? () => onRevertToUserMessage(turnId) : undefined} /> : null}
      {!isLiveGroup && delivery ? <ArtifactDeliveryStatus delivery={delivery} onRetry={() => deliveries!.retry(delivery.turnId)} /> : null}
      <WorkflowResults turns={turnMessages} messages={messages} />
      <GeneratedImageResultList messages={items.map((item) => item.message)} />
      <GeneratedVideoResultList
        messages={items.map((item) => item.message)}
        allMessages={messages}
      />
      {/* 用分组级 isLiveGroup 而非列表级 isStreaming：流式期间历史任务块
          仍要能 hover 出复制/分支/撤销/时间，只有正在输出的块隐藏操作栏。 */}
      {lastTextMessage && !isLiveGroup && (
        <div
          className={cn(
            "mx-auto flex w-full max-w-5xl flex-wrap items-center gap-1.5 px-3 text-muted-foreground md:px-8",
            MESSAGE_ACTIONS_REVEAL_CLASS,
          )}
        >
          <MessageActions className="flex gap-0">
            <CopyMessageButton messages={renderableItems.map((item) => item.message)} />
            {lastRealItem ? (
              <>
                <MessageAction tooltip={t("session.branch_new_chat")}>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("session.branch_new_chat")}
                    onClick={() => onForkAtMessage(lastRealItem.message.id)}
                  >
                    <Split className="rotate-90" />
                  </Button>
                </MessageAction>
                <MessageAction tooltip={t("session.revert_label")}>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("session.revert_label")}
                    onClick={() => onRevertToUserMessage(lastRealItem.message.id)}
                  >
                    <Undo2 />
                  </Button>
                </MessageAction>
              </>
            ) : null}
          </MessageActions>
          <MessageTimestamp message={lastItem.message} />
          {/* <MessageSources messages={items.map((item) => item.message)} /> */}
        </div>
      )}
      </div>
    </FileReferenceProvider>
  )
}

interface MessageListProps {
  messages: UIMessage[]
  status: ThreadStatus
  activityStatus?: SessionActivityStatus
  retryActivity?: ProviderRetryActivity | null
  compactionRunning?: boolean
}

function ModelSwitchNotice({ change }: { change: ModelSwitch }) {
  return (
    <div className="mx-3 my-4 flex items-center gap-3 text-sm text-dls-secondary md:mx-8">
      <span className="h-px flex-1 bg-dls-border" />
      <span className="flex min-w-0 items-center justify-center gap-2 text-center">
        <Box size={15} className="shrink-0" aria-hidden />
        <span className="min-w-0 break-words">{t("session.model_changed", { from: change.from, to: change.to })}</span>
        <span title={t("session.model_change_hint")} tabIndex={0} aria-label={t("session.model_change_hint")}>
          <Info size={13} aria-hidden />
        </span>
      </span>
      <span className="h-px flex-1 bg-dls-border" />
    </div>
  )
}

export function MessageList({ messages, status, activityStatus = "idle", retryActivity, compactionRunning = false }: MessageListProps) {
  const { workspaceId, sessionId } = useMessageList()
  const interactions = useQueryCacheState<WorkspaceInteractionState>(
    workspaceInteractionsKey(workspaceId),
    EMPTY_WORKSPACE_INTERACTIONS,
  )
  const isStreaming = status === "streaming" || status === "retrying"
  const items = React.useMemo(() => groupMessages(messages, status), [messages, status]);
  const notices = React.useMemo(() => submittedTaskModelNotices(messages), [messages])
  const error = useSessionErrorMessage();
  const hasSessionErrorMessage = React.useMemo(() => {
    if (!error) return false
    const latestUser = messages.findLastIndex((message) => message.role === "user")
    return messages.slice(latestUser + 1).some((message) =>
      isSessionErrorMessage(message) && getMessagesText([message]) === error.trim(),
    )
  }, [error, messages])
  // TIPS: 底部提示展示的是当前真实动作（执行命令 / 写文件 / 工具调用…），
  // 而不是一个恒定的「Thinking…」；推不出具体动作时落到「生成回复中」。
  const liveActionLabel = isStreaming
    ? liveActivityLabel(getLiveActivityKind(messages, {
        isTaskWaitingForApproval: (part) =>
          taskToolWaitsForApproval(part, interactions, sessionId),
      }))
    : null
  const activityLabel = activityStatus === "retrying" || (activityStatus === "stalled" && !liveActionLabel)
    ? getSessionActivityStatusLabel(activityStatus)
    : liveActionLabel

  return (
    <div className={cn("flex flex-col gap-2 @container/message-list")}>
      {messages.length === 0 && <TaskSuggestions className="mx-auto w-full max-w-3xl shrink-0 px-3 pb-3 md:px-5 md:pb-5 grow" />}

      {items.map((item) => {
        if (isMessageGroup(item)) {
          return (
            <MessageGroup
              key={item.messages[0]?.message.id ?? "empty-assistant-group"}
              isLastGroup={item === items.at(-1)}
              items={item.messages}
              messages={messages}
              isStreaming={isStreaming}
            />
          )
        }

        const notice = notices.get(item.message.id)
        const isLastMessage = item.index === messages.length - 1
        const isLastStep =
          !messages[item.index + 1] || messages[item.index + 1].role !== item.message.role

        return (
          <div key={item.message.id}>
            {notice && <ModelSwitchNotice change={notice} />}
            <MessageComponent
              message={item.message}
              isLastMessage={isLastMessage}
              isStreaming={isLastMessage && isStreaming}
              isLastStep={isLastStep}
            />
            <WorkflowResults turns={[item.message]} messages={messages} />
            <GeneratedImageResultList messages={[item.message]} />
            <GeneratedVideoResultList messages={[item.message]} allMessages={messages} />
          </div>
        )
      })}

      {status === "streaming" && !compactionRunning && (!retryActivity || activityStatus === "stalled") ? (
        <LoadingMessage label={activityLabel ?? undefined} messages={messages} />
      ) : null}
      {retryActivity ? <RetryMessage status={retryActivity} /> : null}
      {error && !hasSessionErrorMessage ? <SessionErrorMessage error={error} /> : null}
    </div>
  )
}
