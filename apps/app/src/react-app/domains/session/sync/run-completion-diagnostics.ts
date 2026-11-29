import type { UIMessage } from "ai";

import { SYNTHETIC_RUN_DIAGNOSTIC_MESSAGE_PREFIX } from "@/app/types";

type CompletionTodo = {
  content: string;
  status: string;
  priority: string;
};

export type RunCompletionDiagnostic = {
  message: UIMessage;
  finishReason: string;
  incomplete: boolean;
  unverified: boolean;
  anomalousEmptyTurn: boolean;
  interruptedTool: boolean;
};

const FILE_MUTATION_TOOLS = new Set(["apply_patch", "edit", "write"]);
const VERIFICATION_COMMAND_RE = /(?:^|[\s;&|])(?:bun|deno|go|npm|pnpm|yarn|npx|cargo|dotnet|gradle|mvn|python|python3|pytest|ruby|rspec|swift)\b[^\n]*(?:\btest\b|\bbuild\b|\bcheck\b|\btypecheck\b|\blint\b|\bcompile\b)|(?:^|[\s;&|])(?:pytest|vitest|jest|mocha|tsc|eslint|ruff|mypy|make|cmake|xcodebuild)\b/i;

function opencodeMetadata(message: UIMessage): Record<string, unknown> {
  const metadata = message.metadata;
  if (!metadata || typeof metadata !== "object") return {};
  const opencode = (metadata as { opencode?: unknown }).opencode;
  return opencode && typeof opencode === "object" ? opencode as Record<string, unknown> : {};
}

function isSyntheticDiagnostic(message: UIMessage) {
  return message.id.startsWith(SYNTHETIC_RUN_DIAGNOSTIC_MESSAGE_PREFIX);
}

function hasVisibleOutput(message: UIMessage) {
  return message.parts.some((part) => {
    if ((part.type === "text" || part.type === "reasoning") && part.text.trim()) return true;
    return part.type === "dynamic-tool" || part.type === "file" || part.type === "source-url" || part.type === "source-document";
  });
}

function successfulTool(part: UIMessage["parts"][number]) {
  return part.type === "dynamic-tool" && part.state === "output-available";
}

function normalizedToolName(part: Extract<UIMessage["parts"][number], { type: "dynamic-tool" }>) {
  return part.toolName.trim().toLowerCase().replace(/^functions\./, "");
}

function isFileMutation(part: UIMessage["parts"][number]) {
  return successfulTool(part) && FILE_MUTATION_TOOLS.has(normalizedToolName(part));
}

function isVerification(part: UIMessage["parts"][number]) {
  if (!successfulTool(part)) return false;
  const toolName = normalizedToolName(part);
  if (/^(?:test|build|compile|typecheck|lint)$/.test(toolName)) return true;
  if (toolName !== "bash") return false;
  const input = part.input && typeof part.input === "object" ? part.input as Record<string, unknown> : {};
  const command = typeof input.command === "string" ? input.command : "";
  return VERIFICATION_COMMAND_RE.test(command);
}

function isInterruptedTool(part: UIMessage["parts"][number]) {
  return part.type === "dynamic-tool" &&
    part.state === "output-error" &&
    part.errorText === "Execution ended before this tool returned a result.";
}

// 这些结束原因只说明模型这一轮以什么方式交棒，本身不代表文字被截断或被拦截。
// length（被截断）、content-filter（被拦截）、error 等仍按异常处理。
const BENIGN_FINISH_REASONS = new Set(["tool-calls", "unknown", "other"]);

function isPendingTool(part: UIMessage["parts"][number]) {
  return part.type === "dynamic-tool" && part.state !== "output-available" && part.state !== "output-error";
}

/**
 * 最后一条助手消息是否已经以一段写完的文字收尾：
 * 有非空文字、该文字不在流式输出中、其后没有别的有效片段、且没有悬空的工具调用。
 * 这是用户能直接读到的总结，此时 finish 不是 stop 也不应提示「未完成」。
 */
function endsWithCompletedSummary(message: UIMessage) {
  if (message.parts.some(isPendingTool)) return false;
  const meaningful = message.parts.filter((part) => part.type !== "step-start" && part.type !== "reasoning");
  const last = meaningful[meaningful.length - 1];
  if (!last || last.type !== "text" || !last.text.trim()) return false;
  return last.state !== "streaming";
}

function currentTurn(messages: UIMessage[]) {
  let latestUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      latestUserIndex = index;
      break;
    }
  }
  if (latestUserIndex < 0) return null;
  const user = messages[latestUserIndex]!;
  const messagesAfterUser = messages
    .slice(latestUserIndex + 1)
    .filter((message) => !isSyntheticDiagnostic(message));
  const assistants = messagesAfterUser.filter((message) => message.role === "assistant");
  const terminalAssistant = assistants[assistants.length - 1];
  if (!terminalAssistant) return null;
  return { user, messagesAfterUser, terminalAssistant };
}

export function runDiagnosticMessageId(userMessageId: string) {
  return `${SYNTHETIC_RUN_DIAGNOSTIC_MESSAGE_PREFIX}${userMessageId}`;
}

export function analyzeRunCompletion(
  messages: UIMessage[],
  todos: CompletionTodo[],
  options: { finishReason?: string | null } = {},
): RunCompletionDiagnostic | null {
  const turn = currentTurn(messages);
  if (!turn) return null;

  const tools = turn.messagesAfterUser.flatMap((message) => message.parts.filter((part) => part.type === "dynamic-tool"));
  const lastMutationIndex = tools.findLastIndex(isFileMutation);
  const changedFiles = lastMutationIndex >= 0;
  const verified = changedFiles && tools.slice(lastMutationIndex + 1).some(isVerification);
  const unverified = changedFiles && !verified;
  const terminalIsEmpty = turn.terminalAssistant.parts.length === 0 || !hasVisibleOutput(turn.terminalAssistant);
  const priorAssistantHadMutation = turn.messagesAfterUser.some(
    (message) => message !== turn.terminalAssistant && message.parts.some(isFileMutation),
  );
  const anomalousEmptyTurn = terminalIsEmpty && priorAssistantHadMutation;
  const interruptedTool = tools.some(isInterruptedTool);
  const openTodos = todos.filter((todo) => todo.status === "pending" || todo.status === "in_progress");
  const explicitFinishReason = options.finishReason?.trim() || null;
  const metadata = opencodeMetadata(turn.terminalAssistant);
  const providerFinish = typeof metadata.finish === "string" && metadata.finish.trim()
    ? metadata.finish.trim()
    : "stop";
  // TIPS: 用户停止可能没有todo，刷新后仍须从当前轮的持久化stopped标记恢复中断状态。
  const effectiveFinishReason = explicitFinishReason ?? (metadata.stopped === true ? "user_cancelled" : providerFinish);
  // TIPS: 部分 Provider/网关在工具调用后的下一轮推理失败时不会返回结构化 error，
  // 只会留下 finish=unknown 的零 token 空消息。该状态必须作为异常终态，而不能静默当成 stop。
  // TIPS: 只放宽「良性」结束原因，且仅在用户没有主动停止、也没有断线等显式原因时：
  // 最后一条助手消息已有完整文字总结，就按正常完成处理，避免成功的会话一直挂着橙点。
  const finishIsBenign = explicitFinishReason === null && metadata.stopped !== true &&
    BENIGN_FINISH_REASONS.has(effectiveFinishReason) && endsWithCompletedSummary(turn.terminalAssistant);
  const abnormalFinish = effectiveFinishReason !== "stop" && !finishIsBenign;
  // A missing verification command is useful context when a run already ended
  // abnormally, but it is not by itself proof that a completed task needs user
  // attention. Deployment/documentation flows often finish with a final write
  // followed by commit/push or remote verification that this heuristic cannot
  // recognize. Treating `unverified` alone as incomplete leaves a misleading
  // orange dot beside otherwise successful sessions.
  // TIPS: todo 清单由模型自己维护，常见情况是任务已做完、总结已写完，清单却停在计划阶段。
  // 只有这几个条件同时成立才忽略残留 todo：正常 stop 结束、最后一条助手消息以写完的文字收尾、
  // 没有悬空工具、没有空回合异常、用户没有主动停止。其他情况仍按未完成处理。
  const staleTodosIgnored = openTodos.length > 0 && effectiveFinishReason === "stop" && metadata.stopped !== true &&
    explicitFinishReason === null && !anomalousEmptyTurn && !interruptedTool && endsWithCompletedSummary(turn.terminalAssistant);
  const incomplete = (openTodos.length > 0 && !staleTodosIgnored) || anomalousEmptyTurn || abnormalFinish || interruptedTool;
  if (!incomplete) return null;

  const finishReason = interruptedTool
    ? "child_session_orphaned"
    : anomalousEmptyTurn
      ? "tool_loop_terminated"
      : effectiveFinishReason;
  const lines = ["Task incomplete.", `finish_reason: ${finishReason}`];
  if (openTodos.length > 0 && !staleTodosIgnored) {
    lines.push(`${openTodos.length} todo item${openTodos.length === 1 ? " remains" : "s remain"} pending or in progress.`);
  }
  if (anomalousEmptyTurn) {
    lines.push("A successful file modification was followed by an empty assistant turn; this was treated as an abnormal end.");
  }
  if (unverified && incomplete) {
    lines.push("Changes applied but not verified");
  }
  if (interruptedTool) {
    lines.push("A tool or delegated task stopped without returning a terminal result.");
  }

  const id = runDiagnosticMessageId(turn.user.id);
  return {
    finishReason,
    incomplete,
    unverified,
    anomalousEmptyTurn,
    interruptedTool,
    message: {
      id,
      role: "assistant",
      metadata: {
        opencode: {
          created: Date.now(),
          finish: finishReason,
          syntheticRunDiagnostic: true,
        },
      },
      parts: [{
        type: "text",
        text: lines.join("\n"),
        state: "done",
        providerMetadata: { opencode: { partId: `${id}:text` } },
      }],
    },
  };
}

export function reconcileRunCompletionDiagnostic(
  messages: UIMessage[],
  todos: CompletionTodo[],
  options: { finishReason?: string | null } = {},
) {
  // Completion diagnostics are structured session state, not assistant output.
  // Strip any diagnostics produced by older builds before grouping assistant
  // messages so a synthetic warning cannot displace the real final summary.
  const withoutDiagnostics = messages.filter((message) => !isSyntheticDiagnostic(message));
  const diagnostic = analyzeRunCompletion(withoutDiagnostics, todos, options);
  return {
    messages: withoutDiagnostics,
    diagnostic,
  };
}
