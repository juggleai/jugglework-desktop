/** Handoff text for the workshop conversation; kept free of session runtime imports. */
export type JuggleGameChatProject = {
  id: string;
  title: string;
  revision: string;
  template?: string;
  remixOf?: string;
  status: string;
  brief?: string;
  checks?: {
    validate?: { ok: boolean; errors: number; warnings: number; stale: boolean };
    playtest?: { ok: boolean; stale: boolean };
  };
};

export type JuggleGameReferences = { tools?: string[]; skills?: string[] };

const handoffBriefLimit = 800;

/**
 * Handoff context for the workshop conversation: identity, brief, revision and the latest
 * conclusions. Never tokens, absolute paths or other workspaces.
 */
export function juggleGameChatContext(
  project: JuggleGameChatProject | undefined,
  references: JuggleGameReferences = {},
): string | undefined {
  if (!project) return undefined;
  const lines = [
    "Game workshop handoff. This project is the only one in scope; never read or write another workspace.",
    "identity: " + JSON.stringify({
      projectId: project.id, title: project.title, revision: project.revision,
      template: project.template ?? project.remixOf ?? null, entry: "index.html", status: project.status,
    }),
  ];
  const brief = project.brief?.trim();
  if (brief) {
    const clipped = brief.length > handoffBriefLimit ? brief.slice(0, handoffBriefLimit) + "…" : brief;
    lines.push("brief: " + clipped.replace(/\r?\n/g, " / "));
  }
  const validate = project.checks?.validate;
  lines.push(validate
    ? `last validation: ${validate.ok ? "passed" : `${validate.errors} blocking and ${validate.warnings} advisory issue(s)`}${validate.stale ? " (stale, re-run validate)" : ""}`
    : "last validation: not run for this revision");
  const playtest = project.checks?.playtest;
  lines.push(playtest
    ? `last automatic playtest: ${playtest.ok ? "passed" : "failed"}${playtest.stale ? " (stale, re-run playtest)" : ""}`
    : "last automatic playtest: not run for this revision");
  if (references.tools?.length) lines.push("game tools available in this session: " + references.tools.join(", "));
  if (references.skills?.length) lines.push("authoring skills to follow: " + references.skills.join(", "));
  lines.push("Files live under this workspace's JuggleGame/games/<projectId>/ directory; index.html is the entry and game.json is metadata that only the workshop edits. Quote the revision when reporting changes.");
  return lines.join("\n");
}
