import type { JuggleGameAction, JuggleGameTemplate } from "@jugglework/types/desktop-ipc";

/**
 * The draft is the whole "start a game" decision: which template, what to call it, and the one
 * sentence that says what it should be. Keeping it a plain value means the empty state, the cancel
 * path and the resulting action can be checked without rendering the page.
 */
export type JuggleGameDraft = {
  open: boolean;
  templateId: string;
  title: string;
  brief: string;
};

export const emptyDraft: JuggleGameDraft = { open: false, templateId: "", title: "", brief: "" };

/**
 * Picking a template starts a draft and takes its title as the suggested name, because a copy that
 * inherits the template's name is the one thing people rename immediately. A template with no
 * description is still selectable: the id is the stable part.
 */
export function startDraft(templates: JuggleGameTemplate[], templateId?: string): JuggleGameDraft {
  const chosen = templates.find(candidate => candidate.id === templateId) ?? templates[0];
  if (!chosen) return { open: true, templateId: "", title: "", brief: "" };
  return { open: true, templateId: chosen.id, title: chosen.title, brief: "" };
}

/** Cancelling leaves nothing behind: no project, no title, no brief, no half-written directory. */
export function cancelDraft(): JuggleGameDraft {
  return emptyDraft;
}

export const canStartDraft = (draft: JuggleGameDraft) => Boolean(draft.templateId) && Boolean(draft.brief.trim());
export const canRemixDraft = (draft: JuggleGameDraft) => Boolean(draft.templateId) && Boolean(draft.title.trim());

/**
 * A brief makes a new game from the starter kit; no brief means "copy this template as it is".
 * Both end with a project, so the beginner path never dead-ends on an empty sentence.
 */
export function draftAction(draft: JuggleGameDraft): JuggleGameAction | null {
  if (!draft.templateId) return null;
  const brief = draft.brief.trim();
  if (brief) return { kind: "create", brief, templateId: draft.templateId };
  const title = draft.title.trim();
  return title ? { kind: "remix", title, templateId: draft.templateId } : null;
}
