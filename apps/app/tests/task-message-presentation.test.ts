import { describe, expect, test } from "bun:test"
import type { DynamicToolUIPart, UIMessage } from "ai"

import { formatToolProgressSummary, taskStatusTitle, toolRunPreviewLabel } from "../src/components/chat/message-list"
import { getToolActivitySummary } from "../src/lib/tool-activity"
import {
  formatTaskDuration,
  getAssistantRenderGroups,
  getMessagesText,
  getTaskTiming,
  loadingTaskUserMessageIndex,
  groupMessages,
  isTaskStoppedMessage,
  isMessageGroup,
  mergeAssistantProcessItems,
  splitAssistantTaskMessages,
  wasTaskStopped,
} from "../src/components/chat/utils"
import { reconcileRunCompletionDiagnostic } from "../src/react-app/domains/session/sync/run-completion-diagnostics"
import {
  createSessionCompactionUIPart,
  getSessionCompactionFromMessage,
} from "../src/app/lib/session-compaction"

const message = (
  id: string,
  role: UIMessage["role"],
  created: number,
  parts: UIMessage["parts"],
  completed?: number,
): UIMessage => ({
  id,
  role,
  metadata: {
    opencode: {
      created,
      ...(completed === undefined ? {} : { completed }),
    },
  },
  parts,
})

describe("task message presentation", () => {
  test("formats short and long task durations", () => {
    expect(formatTaskDuration(900)).toBe("0s")
    expect(formatTaskDuration(61_000)).toBe("1m 1s")
    expect(formatTaskDuration(3_661_000)).toBe("1h 1m 1s")
    expect(formatTaskDuration(265_000, "zh")).toBe("4分钟 25秒")
  })

  test("normalizes compaction event timestamps expressed in epoch seconds", () => {
    const compacting = message("assistant-compact", "assistant", 1_700_000_000_000, [
      createSessionCompactionUIPart({
        partId: "part-compact-seconds",
        mode: "manual",
        running: true,
        startedAt: 1_700_000_000,
      }),
    ])

    expect(getSessionCompactionFromMessage(compacting)?.startedAt).toBe(1_700_000_000_000)
  })

  test("updates a running task from the user message start", () => {
    const startedAt = 1_700_000_000_000
    const messages = [message("user-1", "user", startedAt, [{ type: "text", text: "Do it" }])]

    expect(getTaskTiming(messages, 0, true, startedAt + 12_000)).toEqual({
      startedAt,
      endedAt: startedAt + 12_000,
      running: true,
    })
  })

  test("uses assistant completion time for a completed task", () => {
    const startedAt = 1_700_000_000_000
    const completedAt = startedAt + 42_000
    const messages = [
      message("user-1", "user", startedAt, [{ type: "text", text: "Do it" }]),
      message("assistant-1", "assistant", startedAt + 1_000, [{ type: "text", text: "Done" }], completedAt),
    ]

    expect(getTaskTiming(messages, 0, false)).toEqual({
      startedAt,
      endedAt: completedAt,
      running: false,
    })
  })

  test("keeps the original clock across repeated auto-continue markers without a second timer", () => {
    const start = 1_700_000_000_000
    const messages = [
      message("prompt", "user", start, [{ type: "text", text: "Run" }]),
      message("work", "assistant", start + 10_000, [{ type: "text", text: "Working" }]),
      message("continue", "user", start + 11_000, []),
    ]
    expect(getTaskTiming(messages, 0, true, start + 40_000)).toEqual({ startedAt: start, endedAt: start + 40_000, running: true })
    expect(loadingTaskUserMessageIndex(messages)).toBe(-1)
    messages.push(message("continue-again", "user", start + 42_000, []),
      message("more", "assistant", start + 44_000, [{ type: "text", text: "More" }]))
    expect(getTaskTiming(messages, 0, true, start + 50_000)).toEqual({ startedAt: start, endedAt: start + 50_000, running: true })
    expect(loadingTaskUserMessageIndex([messages[0]!, messages[2]!])).toBe(0)
  })

  test("counts completion and stop after auto-continue but not the next real user turn", () => {
    const start = 1_700_000_000_000
    const final = message("final", "assistant", start + 20_000, [], start + 30_000)
    const messages = [
      message("prompt", "user", start, [{ type: "text", text: "Run" }]),
      message("continue", "user", start + 10_000, []),
      final,
      message("next", "user", start + 40_000, [{ type: "text", text: "Next" }]),
    ]
    expect(getTaskTiming(messages, 0, true, start + 50_000)).toEqual({ startedAt: start, endedAt: start + 30_000, running: false })
    expect(getTaskTiming(messages, 3, true, start + 50_000)).toEqual({ startedAt: start + 40_000, endedAt: start + 50_000, running: true })
    final.metadata = { opencode: { created: start + 20_000, completed: start + 30_000, stopped: true } }
    expect(wasTaskStopped(messages, 0)).toBe(true)
    expect(wasTaskStopped(messages, 3)).toBe(false)
  })

  test("identifies a manually stopped task from assistant timing metadata", () => {
    const startedAt = 1_700_000_000_000
    const stopped = message("assistant-stopped", "assistant", startedAt + 1_000, [], startedAt + 2_000)
    stopped.metadata = { opencode: { created: startedAt + 1_000, completed: startedAt + 2_000, stopped: true } }
    const messages = [
      message("user-1", "user", startedAt, [{ type: "text", text: "Do it" }]),
      stopped,
    ]

    expect(isTaskStoppedMessage(stopped)).toBe(true)
    expect(wasTaskStopped(messages, 0)).toBe(true)
    expect(getTaskTiming(messages, 0, false)).toEqual({
      startedAt,
      endedAt: startedAt + 2_000,
      running: false,
    })
  })

  test("keeps only the final assistant text outside the process disclosure", () => {
    const runningTool: DynamicToolUIPart = {
      type: "dynamic-tool",
      toolName: "read",
      toolCallId: "call-1",
      state: "input-streaming",
      input: { filePath: "/tmp/report.md" },
    }
    const items = [
      {
        index: 1,
        message: message("assistant-1", "assistant", 1_700_000_001_000, [
          { type: "reasoning", text: "Inspecting files", state: "done" },
          runningTool,
          { type: "text", text: "Intermediate update" },
        ]),
      },
      {
        index: 2,
        message: message("assistant-2", "assistant", 1_700_000_002_000, [
          { type: "reasoning", text: "Preparing summary", state: "done" },
          { type: "text", text: "Final summary" },
        ]),
      },
    ]

    const split = splitAssistantTaskMessages(items)

    expect(split.processItems).toHaveLength(2)
    expect(split.processItems.flatMap((item) => item.message.parts).some((part) => part.type === "dynamic-tool")).toBe(true)
    expect(split.summaryItems).toHaveLength(1)
    expect(split.summaryItems[0]?.message.parts).toEqual([{ type: "text", text: "Final summary" }])
  })

  test("folds a role-misclassified process message into the surrounding assistant run", () => {
    const tool: DynamicToolUIPart = {
      type: "dynamic-tool",
      toolName: "read",
      toolCallId: "call-1",
      state: "output-available",
      input: { filePath: "/tmp/report.md" },
      output: "contents",
    }
    const grouped = groupMessages([
      message("user-1", "user", 1_700_000_000_000, [{ type: "text", text: "Do it" }]),
      message("assistant-1", "assistant", 1_700_000_001_000, [{ type: "reasoning", text: "Inspecting", state: "done" }]),
      message("misclassified-process", "user", 1_700_000_002_000, [tool]),
      message("assistant-final", "assistant", 1_700_000_003_000, [{ type: "text", text: "Done" }]),
    ], "ready")

    expect(grouped).toHaveLength(2)
    expect(isMessageGroup(grouped[1]!)).toBe(true)
    if (!isMessageGroup(grouped[1]!)) throw new Error("expected assistant message group")
    expect(grouped[1].messages.map((item) => item.message.role)).toEqual([
      "assistant",
      "assistant",
      "assistant",
    ])
  })

  test("an empty synthetic continue prompt does not split the running task", () => {
    // Live-path shape: the autocontinue prompt reaches the transcript as an
    // empty user message (its synthetic text part was dropped at the sync
    // layer). Grouping must skip it so the run stays one task.
    const grouped = groupMessages([
      message("user-1", "user", 1_700_000_000_000, [{ type: "text", text: "Do it" }]),
      message("assistant-before", "assistant", 1_700_000_001_000, [{ type: "text", text: "Working" }]),
      {
        ...message("compaction-summary", "assistant", 1_700_000_002_000, [
          createSessionCompactionUIPart({
            partId: "part-compaction",
            mode: "auto",
            running: false,
            startedAt: 1_700_000_002_000,
            finishedAt: 1_700_000_003_000,
          }),
        ], 1_700_000_003_000),
        metadata: {
          opencode: {
            created: 1_700_000_002_000,
            completed: 1_700_000_003_000,
            summary: true,
          },
        },
      },
      message("compaction-continue", "user", 1_700_000_003_200, []),
      message("assistant-final", "assistant", 1_700_000_004_000, [{ type: "text", text: "Done" }]),
    ], "ready")

    expect(grouped).toHaveLength(2)
    expect(isMessageGroup(grouped[1]!)).toBe(true)
    if (!isMessageGroup(grouped[1]!)) throw new Error("expected one assistant task group")
    expect(grouped[1].messages.map((item) => item.message.id)).toEqual([
      "assistant-before",
      "compaction-summary",
      "assistant-final",
    ])
  })

  test("keeps automatic compaction inside the current task and hides its summary details", () => {
    const grouped = groupMessages([
      message("user-1", "user", 1_700_000_000_000, [{ type: "text", text: "Do it" }]),
      message("assistant-process", "assistant", 1_700_000_001_000, [{ type: "text", text: "Working" }]),
      {
        ...message("assistant-compaction", "assistant", 1_700_000_002_000, [
          { type: "text", text: "Internal compressed summary that must stay hidden" },
          createSessionCompactionUIPart({
            partId: "part-compaction",
            mode: "auto",
            running: false,
            startedAt: 1_700_000_002_000,
            finishedAt: 1_700_000_003_000,
          }),
        ], 1_700_000_003_000),
        metadata: {
          opencode: {
            created: 1_700_000_002_000,
            completed: 1_700_000_003_000,
            summary: true,
          },
        },
      },
      message("assistant-final", "assistant", 1_700_000_004_000, [{ type: "text", text: "Done" }]),
    ], "ready")

    expect(grouped).toHaveLength(2)
    expect(isMessageGroup(grouped[1]!)).toBe(true)
    if (!isMessageGroup(grouped[1]!)) throw new Error("expected assistant message group")
    expect(grouped[1].messages).toHaveLength(3)
    expect(grouped[1].messages[1]?.message.parts).toHaveLength(1)
    expect(getSessionCompactionFromMessage(grouped[1].messages[1]!.message)).toMatchObject({
      mode: "auto",
      running: false,
    })
    expect(getMessagesText(grouped[1].messages.map((item) => item.message))).not.toContain("Internal compressed summary")

    const split = splitAssistantTaskMessages(grouped[1].messages)
    expect(split.processItems.flatMap((item) => item.message.parts).some((part) => (
      getAssistantRenderGroups([part], false).some((renderGroup) => renderGroup.kind === "compaction")
    ))).toBe(true)
    expect(split.summaryItems[0]?.message.parts).toEqual([{ type: "text", text: "Done" }])
  })

  test("keeps an unknown compaction inside the task when assistant output continues", () => {
    const grouped = groupMessages([
      message("user-1", "user", 1_700_000_000_000, [{ type: "text", text: "Do it" }]),
      message("assistant-before", "assistant", 1_700_000_001_000, [{ type: "text", text: "Still working" }]),
      message("assistant-compaction", "assistant", 1_700_000_002_000, [
        createSessionCompactionUIPart({
          partId: "part-unknown-auto-compaction",
          mode: "unknown",
          running: false,
          startedAt: 1_700_000_002_000,
          finishedAt: 1_700_000_003_000,
        }),
      ], 1_700_000_003_000),
      message("synthetic-continue", "user", 1_700_000_003_500, []),
      message("assistant-after", "assistant", 1_700_000_004_000, [{ type: "text", text: "Done" }]),
    ], "ready")

    expect(grouped).toHaveLength(2)
    expect(isMessageGroup(grouped[1]!)).toBe(true)
    if (!isMessageGroup(grouped[1]!)) throw new Error("expected one assistant task group")
    expect(grouped[1].messages.map((item) => item.message.id)).toEqual([
      "assistant-before",
      "assistant-compaction",
      "assistant-after",
    ])
  })

  test("makes manual compact a standalone assistant task boundary", () => {
    const grouped = groupMessages([
      message("user-1", "user", 1_700_000_000_000, [{ type: "text", text: "Do it" }]),
      message("assistant-final", "assistant", 1_700_000_001_000, [{ type: "text", text: "Done" }]),
      message("assistant-compact", "assistant", 1_700_000_002_000, [
        createSessionCompactionUIPart({
          partId: "part-manual-compaction",
          mode: "manual",
          running: true,
          startedAt: 1_700_000_002_000,
        }),
      ]),
    ], "streaming")

    expect(grouped).toHaveLength(3)
    expect(isMessageGroup(grouped[1]!)).toBe(true)
    expect(isMessageGroup(grouped[2]!)).toBe(true)
    if (!isMessageGroup(grouped[2]!)) throw new Error("expected manual compaction group")
    expect(grouped[2].messages).toHaveLength(1)
    expect(getSessionCompactionFromMessage(grouped[2].messages[0]!.message)).toMatchObject({
      mode: "manual",
      running: true,
    })
  })

  test("keeps a manual compact event standalone when an older engine omits its reason", () => {
    const grouped = groupMessages([
      message("user-1", "user", 1_700_000_000_000, [{ type: "text", text: "Do it" }]),
      message("assistant-final", "assistant", 1_700_000_001_000, [{ type: "text", text: "Done" }]),
      message("assistant-compact", "assistant", 1_700_000_002_000, [
        createSessionCompactionUIPart({
          partId: "part-unknown-compaction",
          mode: "unknown",
          running: true,
          startedAt: 1_700_000_002_000,
        }),
      ]),
    ], "streaming")

    expect(grouped).toHaveLength(3)
    expect(isMessageGroup(grouped[2]!)).toBe(true)
    if (!isMessageGroup(grouped[2]!)) throw new Error("expected standalone compaction group")
    expect(grouped[2].messages).toHaveLength(1)
  })

  test("keeps the real summary outside process when completion is incomplete", () => {
    const source = [
      message("user-1", "user", 1_700_000_000_000, [{ type: "text", text: "Do it" }]),
      message("assistant-process", "assistant", 1_700_000_001_000, [{ type: "reasoning", text: "Working", state: "done" }]),
      message("assistant-final", "assistant", 1_700_000_002_000, [{ type: "text", text: "Real final summary" }]),
    ]
    const reconciled = reconcileRunCompletionDiagnostic(source, [], { finishReason: "provider_disconnected" })
    const items = reconciled.messages
      .map((entry, index) => ({ index, message: entry }))
      .filter((item) => item.message.role === "assistant")
    const split = splitAssistantTaskMessages(items)

    expect(reconciled.diagnostic?.incomplete).toBe(true)
    expect(reconciled.messages.some((entry) => entry.id.startsWith("session-run-diagnostic:"))).toBe(false)
    expect(split.summaryItems).toHaveLength(1)
    expect(split.summaryItems[0]?.message.parts).toEqual([{ type: "text", text: "Real final summary" }])
    expect(split.processItems.flatMap((item) => item.message.parts)).not.toContainEqual({ type: "text", text: "Real final summary" })
  })

  test("collapses consecutive tool calls into one render group without hiding text updates", () => {
    const firstTool: DynamicToolUIPart = {
      type: "dynamic-tool",
      toolName: "bash",
      toolCallId: "call-1",
      state: "output-available",
      input: { command: "git status", description: "" },
      output: "clean",
    }
    const secondTool: DynamicToolUIPart = {
      type: "dynamic-tool",
      toolName: "bash",
      toolCallId: "call-2",
      state: "input-available",
      input: { command: "pnpm test", description: "" },
    }

    const groups = getAssistantRenderGroups([
      { type: "text", text: "Checking the workspace" },
      firstTool,
      secondTool,
      { type: "text", text: "Checks passed" },
    ], false)

    expect(groups.map((group) => group.kind)).toEqual(["text", "tools", "text"])
    expect(groups[1]?.kind === "tools" ? groups[1].parts : []).toEqual([firstTool, secondTool])
  })

  test("drops placeholder text and empty reasoning from render groups", () => {
    const tool: DynamicToolUIPart = {
      type: "dynamic-tool",
      toolName: "bash",
      toolCallId: "call-1",
      state: "output-available",
      input: { command: "git status", description: "" },
      output: "clean",
    }

    const groups = getAssistantRenderGroups([
      { type: "reasoning", text: "\n", state: "done" },
      { type: "text", text: "...", state: "done" },
      { type: "text", text: "\u2026", state: "done" },
      tool,
      { type: "text", text: "Done", state: "done" },
    ], true)

    expect(groups.map((group) => group.kind)).toEqual(["tools", "text"])
    expect(groups[1]?.kind === "text" ? groups[1].text : "").toBe("Done")
  })

  test("hides streaming placeholder text so it does not flash before a tool call", () => {
    for (const text of ["", " ", "..", "...", "....", "\u2026", "\u2026\u2026", " ... "]) {
      const groups = getAssistantRenderGroups([{ type: "text", text, state: "streaming" }], false)
      expect({ text, kinds: groups.map((group) => group.kind) }).toEqual({ text, kinds: [] })
    }

    const beforeTool = getAssistantRenderGroups([
      { type: "text", text: "...", state: "streaming" },
      {
        type: "dynamic-tool",
        toolName: "bash",
        toolCallId: "call-1",
        state: "input-streaming",
        input: { command: "ls" },
      } as DynamicToolUIPart,
    ], true)
    expect(beforeTool.map((group) => group.kind)).toEqual(["tools"])
  })

  test("shows streaming text as soon as it has real content", () => {
    for (const text of [".", "...然后", "...and then", "Wait... it", "\u2026好"]) {
      const groups = getAssistantRenderGroups([{ type: "text", text, state: "streaming" }], false)
      expect({ text, kinds: groups.map((group) => group.kind) }).toEqual({ text, kinds: ["text"] })
    }

    const grown = [
      getAssistantRenderGroups([{ type: "text", text: "...", state: "streaming" }], false),
      getAssistantRenderGroups([{ type: "text", text: "...done", state: "streaming" }], false),
    ]
    expect(grown.map((groups) => groups.length)).toEqual([0, 1])
  })

  test("keeps legitimate ellipsis prose visible once finished", () => {
    const prose = getAssistantRenderGroups([
      { type: "text", text: "Wait... it finished", state: "done" },
    ], false)
    expect(prose.map((group) => group.kind)).toEqual(["text"])
  })

  test("a placeholder neither renders while streaming nor after it finishes", () => {
    for (const state of ["streaming", "done"] as const) {
      expect(getAssistantRenderGroups([{ type: "text", text: "...", state }], false)).toEqual([])
    }
  })

  test("never picks a placeholder as the task summary", () => {
    const split = splitAssistantTaskMessages([
      {
        index: 1,
        message: message("assistant-1", "assistant", 1_700_000_001_000, [
          { type: "text", text: "Final summary", state: "done" },
        ]),
      },
      {
        index: 2,
        message: message("assistant-2", "assistant", 1_700_000_002_000, [
          { type: "text", text: "...", state: "done" },
        ]),
      },
    ])

    expect(split.summaryItems).toHaveLength(1)
    expect(split.summaryItems[0]?.message.id).toBe("assistant-1")
    expect(getMessagesText(split.summaryItems.map((item) => item.message))).toBe("Final summary")
    expect(getMessagesText([message("a", "assistant", 1, [{ type: "text", text: "..." }])])).toBe("")
  })

  test("merges streamed process messages so tool runs can collapse across message boundaries", () => {
    const tool: DynamicToolUIPart = {
      type: "dynamic-tool",
      toolName: "bash",
      toolCallId: "call-1",
      state: "input-available",
      input: { command: "pnpm test", description: "" },
    }
    const items = [
      { index: 1, message: message("assistant-1", "assistant", 1_700_000_001_000, [{ type: "text", text: "Starting" }, tool]) },
      { index: 2, message: message("assistant-2", "assistant", 1_700_000_002_000, [tool, { type: "text", text: "Still working" }]) },
    ]

    const merged = mergeAssistantProcessItems(items)

    expect(merged?.index).toBe(2)
    expect(merged?.message.id).toBe("assistant-1")
    expect(merged?.message.parts).toEqual(items.flatMap((item) => item.message.parts))
  })

  test("renders a safe preview for a partially streamed bash call", () => {
    const partialTool = {
      type: "dynamic-tool",
      toolName: "bash",
      toolCallId: "call-partial",
      state: "input-streaming",
      input: {},
    } as DynamicToolUIPart

    expect(toolRunPreviewLabel(partialTool)).toBe("Running a command")
  })

  test("presents a blocked subagent Task as waiting for approval", () => {
    expect(taskStatusTitle("Inspect workspace", "thinking", true, true)).toBe(
      "Agent: Inspect workspace · Waiting for approval",
    )
    expect(taskStatusTitle("Inspect workspace", "thinking", false, true)).toBeUndefined()
  })

  test("presents retrying subagent activity without decorating stalled work", () => {
    expect(taskStatusTitle("Inspect workspace", "retrying", false, true, 3)).toBe(
      "Agent: Inspect workspace · Retrying provider · attempt 3",
    )
    expect(taskStatusTitle("Inspect workspace", "stalled", false, true, 3)).toBeUndefined()
  })

  test("summarizes deduplicated tool-only progress without creating message parts", () => {
    const completed: DynamicToolUIPart = {
      type: "dynamic-tool",
      toolName: "read",
      toolCallId: "call-read",
      state: "output-available",
      input: { filePath: "src/index.ts" },
      output: "ok",
    }
    const running: DynamicToolUIPart = {
      type: "dynamic-tool",
      toolName: "bash",
      toolCallId: "call-test",
      state: "input-available",
      input: { command: "pnpm test", description: "Run tests" },
    }
    const messages = [
      message("assistant-tools-1", "assistant", 1, [completed, running]),
      message("assistant-tools-2", "assistant", 2, [{ ...running, state: "input-streaming" }]),
    ]

    const summary = getToolActivitySummary(messages)
    expect(summary).toEqual({ total: 2, completed: 1, running: 1 })
    expect(formatToolProgressSummary("Running a command", summary!, "en")).toBe(
      "Running a command · 1/2 tool steps completed",
    )
    expect(formatToolProgressSummary("正在执行命令", summary!, "zh")).toBe(
      "正在执行命令 · 已完成 1/2 个工具步骤",
    )
    expect(messages.flatMap((entry) => entry.parts)).toHaveLength(3)
  })

  test("does not decorate a terminal Task as waiting for approval", () => {
    expect(taskStatusTitle("Inspect workspace", "idle", true, false)).toBeUndefined()
    expect(taskStatusTitle("Inspect workspace", "error", true, false)).toBeUndefined()
  })
})
