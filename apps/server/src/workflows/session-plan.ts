import { z } from "zod";

const label = z.string().trim().min(1).max(80);
const reference = z.string().trim().min(1).max(1024);

/** 工作区技能只能描述方案，账号、项目、模型和授权由本机宿主确定。 */
export const sessionPlan = z.strictObject({
  name: label,
  description: z.string().trim().min(1).max(250),
  previous: z.string().uuid().optional().describe("被调整的候选 ID，新建时省略"),
  change: z.string().max(240).optional(),
  template: z.enum(["weekly", "minutes", "summary", "requirements", "feedback", "email"]).optional(),
  source: z.enum(["text", "markdown", "release"]).optional(),
  agents: z
    .array(z.strictObject({ name: label, prompt: z.string().trim().min(1).max(16000), outputName: label }))
    .min(1)
    .max(62)
    .optional()
    .describe("按顺序列出所有 AI 节点，省略则沿用模板"),
  disableTools: z
    .boolean()
    .optional()
    .describe("用户禁止使用工具、只处理输入或指定材料时传 true。不能用此字段授予权限。"),
  review: z.boolean().optional(),
  check: z.boolean().optional(),
  ask: z.boolean().optional().describe("每次手动输入新文本"),
  text: z.string().max(16000).optional(),
  file: reference.optional().describe("Markdown 输入的附件标识或项目相对路径"),
  materials: z
    .array(
      z.strictObject({
        step: z.number().int().min(1).max(62).describe("从 1 开始的 AI 步骤序号"),
        ref: reference.describe("附件标识或用户提供的项目相对路径"),
        period: z.enum(["all", "today", "week"]).optional(),
        filter: z.enum(["all", "image", "markdown"]).optional(),
        recursive: z.boolean().optional(),
      }),
    )
    .max(60)
    .optional(),
  folder: reference.nullable().optional().describe("用户指定的项目内成果目录，未指定省略，恢复默认传 null"),
  filename: z.string().max(180).optional(),
  android: label.optional(),
  ios: label.optional(),
  days: z.number().int().optional(),
  schedule: z
    .record(z.string(), z.unknown())
    .nullable()
    .optional()
    .describe("用户明确要求的本机计划。手动传 null，默认手动"),
});
