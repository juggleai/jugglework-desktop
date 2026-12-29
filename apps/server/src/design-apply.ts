import type { Message, Part } from "@opencode-ai/sdk/v2";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { designApplyArgs, designId, designInput, getDesign, maxDesignHighlights, saveDesign, sessionId } from "./designs.js";
import { ApiError } from "./errors.js";
import type { WorkspaceInfo } from "./types.js";

export const applyInput = designApplyArgs.extend({ sessionId, messageId: sessionId, callId: z.string().min(1).max(512).optional() });
type Input = z.infer<typeof applyInput>;
export type DesignHistory = Array<{ info: Message; parts: Part[] }>;
const marker = "[jugglework:design:v1]";
const target = z.strictObject({ id: designId, newId:designId.optional(), revision: designInput.shape.expectedRevision,
  index: z.int().min(0).max(99), mode: z.enum(["create", "revise"]) })
  .refine(t => t.mode === "create" ? t.revision === 0 && t.index === 0 && !t.newId : t.revision > 0 && t.newId!==t.id);
const denied = (reason:string) => new ApiError(403, 'design_turn_denied', `${reason}。未写入设计稿。请勿要求用户输入内部标记。`);

function verifyTurn(messages: DesignHistory, { sessionId, messageId, callId, changes,action }: Input) {
  const user = messages.slice().reverse().find(m => m.info.role === "user");
  const assistant = messages.at(-1);
  if (!user || user.info.sessionID !== sessionId || !user.info.id || assistant?.info.role !== "assistant" ||
      assistant.info.sessionID !== sessionId || assistant.info.id !== messageId || assistant.info.parentID !== user.info.id ||
      assistant.info.time?.completed != null || assistant.info.error) throw denied('当前任务与会话中的最新请求不匹配');
  if (!assistant.parts.some(p =>
        p.type === "tool" && p.sessionID === sessionId && p.messageID === messageId && p.tool === "jugglework_design_apply" &&
        (!callId || p.callID === callId) && p.state?.status === "running" && isDeepStrictEqual(p.state.input, action ? {action,changes} : {changes}))) throw denied('当前工具调用状态或修改内容不一致');
  const headers = user.parts.flatMap(p => p.type === "text" && p.synthetic === true && !p.ignored &&
    p.sessionID === sessionId && p.messageID === user.info.id && p.text.split(/\r?\n/, 1)[0] === marker
    ? [p.text.split(/\r?\n/, 2)[1]] : []);
  if (headers.length !== 1 || !headers[0]) throw denied('未关联唯一的设计稿，请点击会话中的设计稿后继续');
  try {
    const bound=target.parse(JSON.parse(headers[0]));
    if(action==='create' && bound.mode==='revise' && bound.newId)
      return {id:bound.newId,revision:0,index:0,mode:'create' as const,turnId:user.info.id};
    if(action && action!==bound.mode)throw denied('操作与当前设计上下文不符');
    return { ...bound, turnId: user.info.id };
  } catch { throw denied('设计稿版本或页面信息无效，请重新打开设计稿'); }
}

// 1×1 grayscale JPEG; the desktop replaces it after rendering the project.
const placeholder = "data:image/jpeg;base64,/9j/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAJgABAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAPwA//9k=";

export async function applyDesign(workspace: WorkspaceInfo, input: Input, messages: DesignHistory, signal: AbortSignal) {
  const { id, revision, index, mode, turnId } = verifyTurn(messages, input);
  const { sessionId, changes } = input;
  const existing = mode === "revise" ? await getDesign(workspace, sessionId, id) : undefined;
  if (existing && existing.summary.revision !== revision) throw new ApiError(409, "design_revision_conflict", "Design revision conflict");
  const project: z.infer<typeof designInput>["project"] = existing?.project ?? {
    title: "", subtitle: "", detail: "", width: 1024, height: 1536, layout: "left", titleSize: 96,
    accent: "#ffaf63", background: "#132343", positions: {}, image: "", logo: "",
  };
  const page = index === 0 ? project : project.extraPages?.[index - 1];
  if (!page) throw new ApiError(400, "invalid_design_page", "Page not found");
  const { visualPrompt, positions, highlights, ...fields } = changes;
  for (const point of Object.values(positions ?? {})) {
    if (!point || point.x < 0 || point.x > page.width || point.y < 0 || point.y > page.height)
      throw new ApiError(400, "invalid_design_position", "Position outside canvas");
  }
  Object.assign(page, fields);
  for (const { field, text } of highlights ?? []) {
    if (!page[field].replace(/[\r\n]/g, "").includes(text.replace(/[\r\n]/g, "")))
      throw new ApiError(400, "invalid_design_highlight", "Highlight must match text in the specified field");
  }
  if (highlights) {
    const merged = new Map<string, typeof highlights[number]>();
    for (const item of highlights.length ? [...page.highlights ?? [], ...highlights] : []) {
      const key = `${item.field}:${item.text}`;
      merged.set(key, { ...merged.get(key), ...item });
    }
    if (merged.size > maxDesignHighlights)
      throw new ApiError(400, "invalid_design_highlight", `At most ${maxDesignHighlights} highlights per page`);
    page.highlights = [...merged.values()];
  }
  Object.assign(page.positions, positions);
  if (visualPrompt !== undefined) project.visualPrompt = visualPrompt;
  signal.throwIfAborted();
  const { summary } = await saveDesign(workspace, id, designInput.parse({ sessionId, expectedRevision: revision,
    project, thumbnail: index===0 ? placeholder : existing?.summary.thumbnail ?? placeholder }));
  return { sessionId, turnId, index, mode, summary: { id, revision: summary.revision, title: summary.title, updatedAt: summary.updatedAt } };
}
