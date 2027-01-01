import { isReasoningUIPart, isToolUIPart, type DynamicToolUIPart, type FileUIPart, type ToolUIPart, type UIMessage } from "ai"
import type { ThreadStatus } from "@/lib/messages"
import { redactSensitiveReasoning } from "./reasoning-redaction"
import { getSessionErrorParentId, isSyntheticMessageId } from "@/react-app/domains/session/sync/transcript-reconcile"
import {
  getSessionCompactionFromMessage,
  getSessionCompactionFromPart,
  isSessionCompactionUIPart,
  toCompactionPresentationMessage,
  type SessionCompactionPresentation,
} from "@/app/lib/session-compaction"

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
const SAFE_DOWNLOAD_PROTOCOLS = new Set(["blob:", "data:"])

interface MessageGroup {
  messages: UIMessageWithIndex[]
}

export type UIMessageWithIndex = { index: number, message: UIMessage }
type MessageListItem = MessageGroup | UIMessageWithIndex

function getMessageText(message: UIMessage): string {
  return message.parts
    .filter(isMeaningfulTextPart)
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("")
    .trim()
}

export function getMessagesText(messages: UIMessage[]): string {
  return messages
    .map(getMessageText)
    .filter(Boolean)
    .join("\n\n")
}

export function getLastTextPart(message: UIMessage): UIMessage | null {
  const lastTextPart = message.parts.findLast(isMeaningfulTextPart)

  return lastTextPart ? { ...message, parts: [lastTextPart] } : null
}

// Some models emit a text part that only contains a placeholder such as "..."
// before a tool call. It carries no information, so it must neither render nor
// be picked as the final summary of a task.
const PLACEHOLDER_TEXT = /^(?:\.{2,}|\u2026+)$/

export function isPlaceholderText(text: string) {
  const trimmed = text.trim()
  return trimmed.length === 0 || PLACEHOLDER_TEXT.test(trimmed)
}

function isMeaningfulTextPart(part: UIMessage["parts"][number]) {
  return part.type === "text" && !isPlaceholderText(part.text)
}

export function splitAssistantTaskMessages(items: UIMessageWithIndex[], isLive = false) {
  const errorItems = items.filter(({ message }) => isSyntheticMessageId(message.id))
  const outputItems = errorItems.length === 0 ? items : items.filter(({ message }) => !isSyntheticMessageId(message.id))
  // While streaming, don't extract a summary from the last item — the last
  // text part is likely an interim step description whose tool calls are
  // still running, not the final summary. Putting everything in process
  // preserves the correct text→tools ordering.
  if (isLive) {
    return { processItems: outputItems, summaryItems: [] as UIMessageWithIndex[], errorItems }
  }

  const finalItemIndex = outputItems.findLastIndex((item) =>
    item.message.parts.some(isMeaningfulTextPart),
  )
  if (finalItemIndex === -1) {
    return { processItems: outputItems, summaryItems: [] as UIMessageWithIndex[], errorItems }
  }

  const processItems: UIMessageWithIndex[] = []
  let summaryItem: UIMessageWithIndex | null = null

  outputItems.forEach((item, itemIndex) => {
    if (itemIndex !== finalItemIndex) {
      processItems.push(item)
      return
    }

    const lastTextPartIndex = item.message.parts.findLastIndex(isMeaningfulTextPart)
    const lastProcessPartIndex = item.message.parts.findLastIndex(
      (part) => isSessionCompactionUIPart(part) || (part.type !== "text" && part.type !== "file"),
    )
    const summaryTextIndexes = new Set(
      item.message.parts.flatMap((part, partIndex) =>
        isMeaningfulTextPart(part) && partIndex > lastProcessPartIndex
          ? [partIndex]
          : [],
      ),
    )
    if (summaryTextIndexes.size === 0) summaryTextIndexes.add(lastTextPartIndex)
    const summaryParts = item.message.parts.filter(
      (part, partIndex) => part.type === "file" || summaryTextIndexes.has(partIndex),
    )
    const processParts = item.message.parts.filter(
      (part, partIndex) => part.type !== "file" && !summaryTextIndexes.has(partIndex),
    )

    if (processParts.length > 0) {
      processItems.push({ ...item, message: { ...item.message, parts: processParts } })
    }
    summaryItem = { ...item, message: { ...item.message, parts: summaryParts } }
  })

  return {
    processItems,
    summaryItems: summaryItem ? [summaryItem] : [],
    errorItems,
  }
}

export function getFileTitle(part: Pick<FileUIPart, "filename" | "url">) {
  if (part.filename) {
    return part.filename
  }

  if (part.url.startsWith("data:")) {
    return "Attached file"
  }

  return part.url || "File"
}

function extensionBadge(filename: string | undefined) {
  const extension = filename?.split(".").pop()?.trim().toUpperCase() ?? ""
  return /^[A-Z0-9]{1,8}$/.test(extension) ? extension : null
}

export function getMediaBadge(part: Pick<FileUIPart, "filename" | "mediaType">) {
  const mime = part.mediaType?.trim().toLowerCase().split(";")[0] ?? ""

  if (mime === DOCX_MIME) return "DOCX"
  if (mime === PPTX_MIME) return "PPTX"
  if (mime === XLSX_MIME) return "XLSX"

  const fromExtension = extensionBadge(part.filename)
  if (mime === "application/x-jugglework-file-reference") return fromExtension
  if (fromExtension === "DOCX" || fromExtension === "PPTX" || fromExtension === "XLSX") return fromExtension

  if (mime && mime !== "application/octet-stream") {
    return mime.replace(/^application\//, "").replace(/^text\//, "").toUpperCase()
  }

  return fromExtension
}

export function getSafeFileDownloadUrl(part: Pick<FileUIPart, "url">) {
  try {
    const url = new URL(part.url)
    return SAFE_DOWNLOAD_PROTOCOLS.has(url.protocol) ? part.url : null
  } catch {
    return null
  }
}

export function getMessageCreated(message: UIMessage): number | null {
  const metadata: unknown = message.metadata
  if (!metadata || typeof metadata !== "object" || !("opencode" in metadata)) return null

  const opencode: unknown = metadata.opencode
  if (!opencode || typeof opencode !== "object" || !("created" in opencode)) return null

  const created: unknown = opencode.created
  return typeof created === "number" ? created : null
}

export function getMessageCompleted(message: UIMessage): number | null {
  const metadata: unknown = message.metadata
  if (!metadata || typeof metadata !== "object" || !("opencode" in metadata)) return null

  const opencode: unknown = metadata.opencode
  if (!opencode || typeof opencode !== "object" || !("completed" in opencode)) return null

  const completed: unknown = opencode.completed
  return typeof completed === "number" ? completed : null
}

export function isTaskStoppedMessage(message: UIMessage): boolean {
  const metadata: unknown = message.metadata
  if (!metadata || typeof metadata !== "object" || !("opencode" in metadata)) return false
  const opencode: unknown = metadata.opencode
  return Boolean(opencode && typeof opencode === "object" && "stopped" in opencode && opencode.stopped === true)
}

// Match groupMessages: neither auto-continue markers nor assistant process
// events temporarily labelled as user messages start a new task.
function isTaskPrompt(message: UIMessage): boolean {
  return message.role === "user" && !isTransparentUserMessage(message) && !asAssistantPresentationMessage(message)
}

export function taskPromptIndex(messages: UIMessage[], before = messages.length): number {
  for (let i = before - 1; i >= 0; i--) {
    if (isTaskPrompt(messages[i]!)) return i
  }
  return -1
}

function nextTaskIndex(messages: UIMessage[], userMessageIndex: number): number {
  for (let i = userMessageIndex + 1; i < messages.length; i++) {
    if (isTaskPrompt(messages[i]!)) return i
  }
  return messages.length
}

export function wasTaskStopped(messages: UIMessage[], userMessageIndex: number): boolean {
  return messages.slice(userMessageIndex + 1, nextTaskIndex(messages, userMessageIndex)).some(isTaskStoppedMessage)
}

function normalizeTimestamp(timestamp: number): number {
  return timestamp < 1e12 ? timestamp * 1000 : timestamp
}

function getToolEndedAt(message: UIMessage): number[] {
  return message.parts.flatMap((part) => {
    if (!isToolUIPart(part)) return []
    const metadata = part.callProviderMetadata?.opencode
    if (!metadata || typeof metadata !== "object" || !("toolEndedAt" in metadata)) return []
    const endedAt = metadata.toolEndedAt
    return typeof endedAt === "number" ? [normalizeTimestamp(endedAt)] : []
  })
}

export interface TaskTiming {
  startedAt: number
  endedAt: number
  running: boolean
}

export function loadingTaskUserMessageIndex(messages: UIMessage[]): number {
  const userMessageIndex = taskPromptIndex(messages)
  if (userMessageIndex < 0 || getMessageCreated(messages[userMessageIndex]!) === null) return -1
  const hasVisibleAssistantTask = messages.slice(userMessageIndex + 1).some((message) =>
    asAssistantPresentationMessage(message) !== null && (message.parts.length > 0 || isTaskStoppedMessage(message)),
  )
  return hasVisibleAssistantTask ? -1 : userMessageIndex
}

export function getTaskTiming(
  messages: UIMessage[],
  userMessageIndex: number,
  isStreaming: boolean,
  now = Date.now(),
): TaskTiming | null {
  const userMessage = messages[userMessageIndex]
  const created = userMessage ? getMessageCreated(userMessage) : null
  if (!userMessage || !isTaskPrompt(userMessage) || created === null) return null

  const startedAt = normalizeTimestamp(created)
  const nextUserIndex = nextTaskIndex(messages, userMessageIndex)

  const running = isStreaming && nextUserIndex === messages.length
  if (running) {
    return { startedAt, endedAt: Math.max(startedAt, now), running: true }
  }

  const taskMessages = messages.slice(userMessageIndex + 1, nextUserIndex)
  const observedTimes = taskMessages.flatMap((message) => {
    if (isTransparentUserMessage(message)) return []
    const errorParent = getSessionErrorParentId(message)
    if (errorParent && errorParent !== userMessage.id) return []
    const completed = getMessageCompleted(message)
    const messageCreated = getMessageCreated(message)
    return [
      ...(completed === null ? [] : [normalizeTimestamp(completed)]),
      ...getToolEndedAt(message),
      ...(messageCreated === null ? [] : [normalizeTimestamp(messageCreated)]),
    ]
  })
  const nextUserCreated = messages[nextUserIndex] ? getMessageCreated(messages[nextUserIndex]) : null
  if (observedTimes.length === 0 && nextUserCreated !== null) {
    observedTimes.push(normalizeTimestamp(nextUserCreated))
  }

  return {
    startedAt,
    endedAt: Math.max(startedAt, ...observedTimes),
    running: false,
  }
}

export function formatTaskDuration(durationMs: number, locale: "en" | "zh" = "en"): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000))
  const seconds = totalSeconds % 60
  const totalMinutes = Math.floor(totalSeconds / 60)
  const minutes = totalMinutes % 60
  const hours = Math.floor(totalMinutes / 60)

  if (locale === "zh") {
    if (hours > 0) return `${hours}小时 ${minutes}分钟 ${seconds}秒`
    if (totalMinutes > 0) return `${totalMinutes}分钟 ${seconds}秒`
    return `${totalSeconds}秒`
  }

  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`
  if (totalMinutes > 0) return `${totalMinutes}m ${seconds}s`
  return `${totalSeconds}s`
}

export function formatMessageTimestamp(timestampMs: number): string {
  const date = new Date(timestampMs)
  const now = new Date()
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })

  if (date.toDateString() === now.toDateString()) {
    return time
  }

  const sameYear = date.getFullYear() === now.getFullYear()
  const day = date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  })

  return `${day}, ${time}`
}

export function isMessageGroup(item: MessageListItem): item is MessageGroup {
  return "messages" in item
}

function asAssistantPresentationMessage(message: UIMessage): UIMessage | null {
  const presentationMessage = toCompactionPresentationMessage(message)
  if (presentationMessage.role === "assistant") return presentationMessage

  const hasUserContent = presentationMessage.parts.some(
    (part) => (part.type === "text" && part.text.trim().length > 0) || part.type === "file",
  )
  if (hasUserContent) return null

  const hasAssistantProcess = presentationMessage.parts.some(
    (part) => isReasoningUIPart(part) || isToolUIPart(part) || part.type === "step-start" || isSessionCompactionUIPart(part),
  )
  return hasAssistantProcess ? { ...presentationMessage, role: "assistant" } : null
}

/**
 * Empty user messages render nothing (MessageComponent drops them), but they
 * arrive for engine-internal markers — e.g. the synthetic continue prompt
 * OpenCode injects after auto compaction. Letting one act as a task boundary
 * would split a still-running task into two assistant groups, so grouping
 * skips them entirely; timing then anchors to the original user prompt.
 */
const isTransparentUserMessage = (message: UIMessage): boolean =>
  message.role === "user" && message.parts.length === 0;

/**
 * Older or partially populated compaction events can omit their mode. An
 * unknown receipt at the end of a run is still the standalone result of a
 * manual `/compact`, but one followed by more assistant output is necessarily
 * an internal automatic boundary in the same task.
 */
function hasAssistantContinuation(messages: UIMessage[], startIndex: number): boolean {
  for (let index = startIndex + 1; index < messages.length; index++) {
    const message = messages[index]!
    if (isTransparentUserMessage(message)) continue
    return asAssistantPresentationMessage(message) !== null
  }
  return false
}

function isStandaloneCompaction(
  compaction: SessionCompactionPresentation | null,
  messages: UIMessage[],
  index: number,
): boolean {
  if (!compaction) return false
  if (compaction.mode === "manual") return true
  if (compaction.mode === "auto") return false
  return !hasAssistantContinuation(messages, index)
}

export function groupMessages(messages: UIMessage[], status: ThreadStatus): MessageListItem[] {
  const items: MessageListItem[] = []
  let index = 0
  let currentUserId: string | undefined

  while (index < messages.length) {
    const message = messages[index]
    const errorParent = getSessionErrorParentId(message)
    const assistantMessage = errorParent && errorParent !== currentUserId ? null : asAssistantPresentationMessage(message)

    if (!assistantMessage) {
      if (isTransparentUserMessage(message)) {
        index++
        continue
      }
      if (message.role === "user") currentUserId = message.id
      items.push({ index, message })
      index++
      continue
    }

    const assistantMessages: UIMessageWithIndex[] = []

    while (index < messages.length) {
      const errorParent = getSessionErrorParentId(messages[index])
      if (errorParent && errorParent !== currentUserId) break
      const nextAssistantMessage = asAssistantPresentationMessage(messages[index])
      if (!nextAssistantMessage) {
        // Transparent engine markers (autocontinue prompt) must not end the
        // current assistant run either — skip and keep collecting.
        if (isTransparentUserMessage(messages[index])) {
          index++
          continue
        }
        break
      }
      const compaction = getSessionCompactionFromMessage(nextAssistantMessage)
      const standaloneCompaction = isStandaloneCompaction(compaction, messages, index)
      // `/compact` does not create a visible user message, so without an
      // explicit boundary its output would be absorbed into the preceding
      // assistant run. A manual compaction is intentionally its own task;
      // unknown receipts followed by more assistant output are automatic.
      if (standaloneCompaction && assistantMessages.length > 0) break
      assistantMessages.push({ message: nextAssistantMessage, index });
      index++
      if (standaloneCompaction) break
    }

    items.push({ messages: assistantMessages });
  }

  return items
}

type AssistantRenderGroup =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string; isStreaming: boolean }
  | { kind: "file"; part: FileUIPart }
  | { kind: "tools"; parts: Array<ToolUIPart | DynamicToolUIPart> }
  | { kind: "compaction"; state: SessionCompactionPresentation }

export function getAssistantRenderGroups(
  parts: UIMessage["parts"],
  showThinking: boolean
): AssistantRenderGroup[] {
  const filteredParts = parts.filter((part) => {
    if (isReasoningUIPart(part)) return showThinking && part.text.trim().length > 0
    // Compaction rows are empty text parts identified by metadata; keep them.
    // A streaming part that is still blank, or only dots/ellipsis, is hidden too:
    // models such as Claude stream "..." before a tool call and mark it done a
    // second later, so showing it while streaming makes it flash and vanish.
    // A lone "." stays visible because it can be the start of real text, and
    // text that grows past the placeholder renders as soon as it has content.
    if (part.type === "text" && !getSessionCompactionFromPart(part)) {
      return !isPlaceholderText(part.text)
    }
    return true
  })
  const groups: AssistantRenderGroup[] = []

  const appendText = (text: string) => {
    if (!text) {
      return
    }

    const previous = groups.at(-1)
    if (previous?.kind === "text") {
      previous.text += text
      return
    }

    groups.push({ kind: "text", text })
  }

  const appendReasoning = (part: UIMessage["parts"][number]) => {
    if (!isReasoningUIPart(part)) {
      return
    }

    const previous = groups.at(-1)
    if (previous?.kind === "reasoning") {
      previous.text += part.text
      previous.isStreaming = previous.isStreaming || part.state === "streaming"
      return
    }

    if (!part.text.trim()) {
      return
    }

    groups.push({ kind: "reasoning", text: part.text, isStreaming: part.state === "streaming" })
  }

  for (const part of filteredParts) {
    const compaction = getSessionCompactionFromPart(part)
    if (compaction) {
      groups.push({ kind: "compaction", state: compaction })
      continue
    }
    if (part.type === "text") {
      appendText(part.text)
      continue
    }

    if (isReasoningUIPart(part)) {
      if (showThinking) {
        appendReasoning(part)
      }
      continue
    }

    if (part.type === "file") {
      groups.push({ kind: "file", part })
      continue
    }

    if (isToolUIPart(part)) {
      const previous = groups.at(-1)
      if (previous?.kind === "tools") {
        previous.parts.push(part)
      } else {
        groups.push({ kind: "tools", parts: [part] })
      }
    }
  }

  for (const group of groups) {
    if (group.kind === "reasoning") {
      group.text = redactSensitiveReasoning(group.text)
    }
  }

  return groups
}

export function mergeAssistantProcessItems(items: UIMessageWithIndex[]): UIMessageWithIndex | null {
  const first = items[0]
  const last = items.at(-1)
  if (!first || !last) return null

  return {
    index: last.index,
    message: {
      ...last.message,
      // Keep a stable, real message id while streamed process messages are appended.
      id: first.message.id,
      parts: items.flatMap((item) => item.message.parts),
    },
  }
}
