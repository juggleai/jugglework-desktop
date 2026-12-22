import { CalendarDays, ListChecks, FileText, ListTree, MessagesSquare, Mail, type LucideIcon } from "lucide-react";
import { workflowTemplates } from "@jugglework/types/workflows";

const appearance: Record<string, { Icon: LucideIcon; tone: string }> = {
  weekly: { Icon: CalendarDays, tone: "" },
  minutes: { Icon: ListChecks, tone: "purple" },
  summary: { Icon: FileText, tone: "green" },
  requirements: { Icon: ListTree, tone: "amber" },
  feedback: { Icon: MessagesSquare, tone: "rose" },
  email: { Icon: Mail, tone: "slate" },
};
/** 首页和新建面板复用技能的节点定义，仅在这里补充视觉样式。 */
export const templates = workflowTemplates.map((t) => ({ ...t, ...appearance[t.key] }));
