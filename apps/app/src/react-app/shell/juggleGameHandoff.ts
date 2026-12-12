export type JuggleGamePlaytestChecks = {
  ok: boolean;
  verified?: boolean;
  stale: boolean;
  failures: number;
  ms?: number;
};

/** Handoff text for the workshop conversation; kept free of session runtime imports. */
export type JuggleGameChatProject = {
  id: string;
  title: string;
  revision: string;
  template?: string;
  remixOf?: string;
  status: string;
  brief?: string;
  logic?: boolean;
  checks?: {
    validate?: { ok: boolean; errors: number; warnings: number; stale: boolean };
    playtest?: JuggleGamePlaytestChecks;
  };
};

export type JuggleGameReferences = { tools?: string[]; skills?: string[] };

/**
 * The tools the workshop bridge registers. A tool that is not in this list does not exist,
 * so the handoff never advertises publishing, uploading or community capabilities.
 * Kept in step with apps/server/src/opencode-plugins/jugglework-jugglegame.ts.
 */
export const juggleGameToolNames = [
  "jugglegame_list_games",
  "jugglegame_get_game",
  "jugglegame_read_file",
  "jugglegame_write_files",
  "jugglegame_update_meta",
  "jugglegame_validate",
  "jugglegame_set_status",
];

/**
 * The authoring skill that ships with the app. It is named here, never inlined: the skill body
 * stays in one file so the workshop and the agent read the same rules.
 */
export const juggleGameAuthoringSkill = "jugglegame-authoring";

const handoffBriefLimit = 800;

/**
 * How the card may describe the last automatic playtest. "unverified" exists so a run that observed
 * nothing can never be rendered as a pass: the environment failed, not the game.
 */
export function juggleGamePlaytestBadge(
  playtest: JuggleGamePlaytestChecks | undefined,
): "stale" | "unverified" | "passed" | "failed" | undefined {
  if (!playtest) return undefined;
  if (playtest.stale) return "stale";
  if (playtest.verified === false) return "unverified";
  return playtest.ok ? "passed" : "failed";
}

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
    ? `last automatic playtest: ${playtest.verified === false ? "unverified (the renderer produced no readable frame; this is not a verdict on the game)" : playtest.ok ? "passed" : "failed"}${playtest.stale ? " (stale, re-run playtest)" : ""}`
    : "last automatic playtest: not run for this revision");
  // The registered tool set is the default: the handoff never advertises a tool that cannot run.
  const tools = references.tools ?? juggleGameToolNames;
  if (tools.length) {
    lines.push("game tools available in this session: " + tools.join(", "));
    lines.push("Write through jugglegame_write_files with the revision from jugglegame_get_game; a stale revision is rejected rather than overwriting. Validate after every change and only then set the status to ready.");
  }
  if (references.skills?.length) lines.push("authoring skills to follow: " + references.skills.join(", "));
  else if (references.skills === undefined) lines.push("authoring skills to follow: " + juggleGameAuthoringSkill);
  // Route hint only: the rules differ by game shape, and the agent must not assume one.
  lines.push(project.logic
    ? "game shape: this project ships logic.js, so keep its exported entry and treat it as the single source of truth for outcomes."
    : "game shape: no logic.js, so the page itself is the game; rely on playtesting rather than a rules simulation.");
  lines.push("Files live under this workspace's JuggleGame/games/<projectId>/ directory; index.html is the entry and game.json is metadata that only the workshop edits. Quote the revision when reporting changes.");
  return lines.join("\n");
}
