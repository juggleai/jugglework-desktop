import { ordered, type Attempt, type RunDetail, type Step } from "@jugglework/types/workflows";

type Phase = "finished" | "running" | "waiting" | "failed" | "later" | "skipped" | "stopped";
export type RunStep = { node: Step; attempts: Attempt[]; last?: Attempt; phase: Phase };

/** 按执行器的拓扑顺序还原进度。只统计步骤，重试、排队和并行读取不会增加分母。 */
export function runProgress(r: RunDetail) {
  const nodes = ordered(r.snapshot.definition).filter((n) => r.mode !== "step" || n.id === r.nodeId);
  const steps = nodes.map((node): RunStep => {
    const attempts = r.attempts.filter((a) => a.id === node.id);
    const last = attempts.at(-1);
    const phase = (): Phase => {
      if (r.state === "verifying_delivery" && node.kind === "end") return "waiting";
      if (r.state === "succeeded" || (last?.end != null && !last.error && (last.output || r.cleanup === "reclaimed")))
        return "finished";
      if (r.state === "skipped") return "skipped";
      if (r.state === "stopped" || r.state === "expired") return last ? "stopped" : "skipped";
      if (
        (r.state === "waiting_permission" && r.permission?.node === node.id) ||
        (r.state === "waiting_review" && node.kind === "review")
      )
        return "waiting";
      if (r.state === "needs_retry" || r.state === "dismissed")
        return last ? "failed" : r.state === "dismissed" ? "skipped" : "later";
      // 手动重试启动后，前次因进程退出而未结束的尝试不再代表当前执行。
      if (!last || r.state === "queued" || (r.retried && last.start < r.retried)) return "later";
      if (last.error) return r.state === "waiting_review" ? "later" : "failed";
      return last.end == null ? "running" : "later";
    };
    return { node, attempts, last, phase: phase() };
  });
  const completed = steps.filter((s) => s.phase === "finished").length;
  const current =
    steps.find((s) => s.phase === "waiting") ??
    steps.find((s) => s.phase === "running") ??
    steps.find((s) => s.phase === "failed" || s.phase === "stopped") ??
    (r.state === "succeeded" ? steps.at(-1) : undefined);
  return { steps, completed, current };
}

/** 显示实际经过的时间，运行超过一小时后保留小时。 */
export function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const fields = [Math.floor(seconds / 60) % 60, seconds % 60];
  if (seconds >= 3600) fields.unshift(Math.floor(seconds / 3600));
  return fields.map((n) => String(n).padStart(2, "0")).join(":");
}
