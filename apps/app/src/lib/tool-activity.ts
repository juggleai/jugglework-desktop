import { currentLocale } from "@/i18n"
import type { DynamicToolUIPart, ToolUIPart, UIMessage } from "ai"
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
import { parseFilename, truncateText } from "@/components/tools/path"
import { redactSensitiveCommand } from "@/components/chat/reasoning-redaction"

type AnyToolPart = ToolUIPart | DynamicToolUIPart

function trimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

export function isToolPartInFlight(part: AnyToolPart): boolean {
  return part.state === "input-streaming" || part.state === "input-available"
}

export function collectToolParts(messages: UIMessage[]): DynamicToolUIPart[] {
  return messages.flatMap((message) =>
    message.parts.filter(
      (part): part is DynamicToolUIPart => part.type === "dynamic-tool"
    )
  )
}

/** Latest snapshot wins, ordered by its latest appearance in the transcript. */
function dedupeToolParts(parts: DynamicToolUIPart[]): DynamicToolUIPart[] {
  const byCallId = new Map<string, DynamicToolUIPart>()
  for (const part of parts) {
    byCallId.delete(part.toolCallId)
    byCallId.set(part.toolCallId, part)
  }
  return [...byCallId.values()]
}

export function getActiveToolPart(parts: DynamicToolUIPart[]): DynamicToolUIPart | null {
  return dedupeToolParts(parts).findLast(isToolPartInFlight) ?? null
}

export type ToolActivitySummary = {
  total: number
  completed: number
  running: number
}

/**
 * Count observable tool steps without turning the derived summary into
 * transcript content. Repeated live snapshots of the same call are collapsed
 * by toolCallId and the latest state wins.
 */
export function getToolActivitySummary(messages: UIMessage[]): ToolActivitySummary | null {
  const parts = dedupeToolParts(collectToolParts(messages))
  if (parts.length === 0) return null
  const running = parts.filter(isToolPartInFlight).length
  return {
    total: parts.length,
    completed: parts.length - running,
    running,
  }
}

function hostnameOf(url: string | undefined): string | undefined {
  if (!url) {
    return undefined
  }
  try {
    return new URL(url).hostname
  } catch {
    return undefined
  }
}

/**
 * Human-readable "what is this tool doing" label. Safe against partial
 * streamed input (fields may be missing despite the type contract).
 */
export function getToolActivityLabel(part: AnyToolPart): string {
  if (isBashToolPart(part)) {
    const command = redactSensitiveCommand(part.input?.command).trim()
    if (command) return truncateText(command, 64)
    const description = trimmedString(part.input?.description)
    return description ? truncateText(description, 64) : "Running a command"
  }
  if (isReadToolPart(part)) {
    return `Reading ${parseFilename(trimmedString(part.input?.filePath) || undefined)}`
  }
  if (isEditToolPart(part)) {
    return `Editing ${parseFilename(trimmedString(part.input?.filePath) || undefined)}`
  }
  if (isWriteToolPart(part)) {
    return `Writing ${parseFilename(trimmedString(part.input?.filePath) || undefined)}`
  }
  if (isApplyPatchToolPart(part)) {
    return "Applying changes"
  }
  if (isGrepToolPart(part) || isGlobToolPart(part)) {
    const pattern = trimmedString(part.input?.pattern)
    return pattern
      ? `Searching for ${truncateText(pattern, 44)}`
      : "Searching files"
  }
  if (isLspToolPart(part)) {
    return `Inspecting ${parseFilename(trimmedString(part.input?.filePath) || undefined)}`
  }
  if (isSkillToolPart(part)) {
    const name = trimmedString(part.input?.name)
    if (name === "workflow-creator") return "生成工作流"
    return name ? `Loading ${name} skill` : "Loading a skill"
  }
  if (isTodoWriteToolPart(part)) {
    return "Updating the plan"
  }
  if (isWebFetchToolPart(part)) {
    const host = hostnameOf(trimmedString(part.input?.url) || undefined)
    return host ? `Reading ${host}` : "Fetching a page"
  }
  if (isWebSearchToolPart(part)) {
    const query = trimmedString(part.input?.query)
    return query
      ? `Searching the web for ${truncateText(query, 44)}`
      : "Searching the web"
  }
  if (isQuestionToolPart(part)) {
    return "Asking a question"
  }
  if (isEnvVarRequestToolPart(part)) {
    const key = trimmedString(part.input?.key)
    return key ? `Requesting ${key}` : "Requesting an environment variable"
  }
  if (isTaskToolPart(part)) {
    const description = trimmedString(part.input?.description) || trimmedString(part.input?.subagent_type)
    return description
      ? `Agent: ${truncateText(description, 56)}`
      : "Running an agent"
  }
  if (part.type === "dynamic-tool") {
    if (part.toolName === "jugglework_workflow_context") return "匹配工作流模板与会话材料"
    if (part.toolName === "jugglework_workflow_propose") return "生成工作流方案"
    return `Running ${part.toolName.replace(/[_-]+/g, " ")}`
  }
  return "Working"
}

/** Label for the most recent tool still in flight, if any. */
export function getActiveToolLabel(parts: DynamicToolUIPart[]): string | null {
  const part = getActiveToolPart(parts)
  return part ? getToolActivityLabel(part) : null
}

/** 会话和桌面宠物共用的可观察工具步骤文案，不推算任务完成百分比。 */
export function formatToolProgressSummary(action: string, summary: ToolActivitySummary, locale: ReturnType<typeof currentLocale> = currentLocale()) {
  return locale === "zh"
    ? `${action} · 已完成 ${summary.completed}/${summary.total} 个工具步骤`
    : `${action} · ${summary.completed}/${summary.total} tool steps completed`
}
