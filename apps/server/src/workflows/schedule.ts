import type { AutomationSchedule } from "@jugglework/types/automation";
import { nextAutomationOccurrence, latestAutomationOccurrenceAtOrBefore } from "../automation/schedule.js";
import { validateAutomationSchedule } from "../automation/validation.js";

/** 复用自动化调度，工作流日历独立跳过夏令时不存在的分钟。 */
export function occurrence(plan: AutomationSchedule, at: number, previous = false) {
  const s = validateAutomationSchedule(plan);
  if (s.kind === "interval" && s.every > 999) throw Error("间隔范围为 1 至 999");
  const find = previous ? latestAutomationOccurrenceAtOrBefore : nextAutomationOccurrence;
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone: s.timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  let t = find(s, undefined, at);
  while (t !== null && s.kind !== "interval" && format.format(t) !== s.localTime) {
    if (s.kind === "once") return null;
    t = find(s, undefined, previous ? t - 1 : t);
  }
  return t;
}
