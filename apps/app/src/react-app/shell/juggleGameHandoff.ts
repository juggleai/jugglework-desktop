/** A size a person can compare at a glance: 830 B, 12.4 KB, 3.1 MB. */
export function juggleGameBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

export type JuggleGamePlaytestChecks = {
  ok: boolean;
  verified?: boolean;
  /** Who drove the run: a person at the canvas, or a script. Different evidence, same sandbox. */
  via?: "human" | "auto";
  stale: boolean;
  failures: number;
  ms?: number;
};

export type JuggleGameSimulationChecks = {
  ok: boolean;
  over: boolean;
  winners: string[];
  tick: number | null;
  scripts?: string | string[] | null;
  stale: boolean;
  ms?: number;
  at?: string;
};

export type JuggleGameCoverChecks = {
  orientation: "landscape" | "portrait";
  width: number;
  height: number;
  file: string;
  stale: boolean;
  at?: string;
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
    simulate?: JuggleGameSimulationChecks;
    cover?: JuggleGameCoverChecks;
  };
};

export type JuggleGameReferences = { tools?: string[]; skills?: string[] };

/**
 * The tools the workshop bridge registers. A tool that is not in this list does not exist,
 * so the handoff never advertises publishing, uploading or community capabilities.
 * Kept in step with apps/server/src/opencode-plugins/jugglework-jugglegame.ts.
 */
export const juggleGameToolNames = [
  "jugglegame_search_templates",
  "jugglegame_initialize",
  "jugglegame_list_games",
  "jugglegame_get_game",
  "jugglegame_read_file",
  "jugglegame_write_files",
  "jugglegame_update_meta",
  "jugglegame_validate",
  "jugglegame_playtest",
  "jugglegame_simulate",
  "jugglegame_capture_cover",
  "jugglegame_export",
  "jugglegame_set_status",
];

export const gameTemplateGuidance = "Only use game tools when the user explicitly asks to create or edit a game; never for questions, advice, plugin selection alone or ordinary chat. "
  + "For a new game, if you need to choose a template, call jugglegame_search_templates for candidates before initialization. "
  + "Match core gameplay, not just theme or title. Pass the matching templateId to jugglegame_initialize with the brief, or templateId:'blank' if none fits. "
  + "Alternatively call jugglegame_initialize({brief}) directly to let the host choose automatically. Do not reinitialize an existing game";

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
 * The three kinds of evidence stay three kinds. A rule simulation proves the rules terminate and
 * agree with the reference route; it says nothing about rendering or input. Merging them into one
 * "passed" badge is exactly the lie this shape exists to prevent, so there is deliberately no
 * aggregate field here.
 */
export type JuggleGameEvidenceState = "missing" | "stale" | "unverified" | "passed" | "failed" | "inconclusive" | "ready";

export type JuggleGameEvidenceItem = {
  kind: "human" | "auto" | "rules" | "cover";
  state: JuggleGameEvidenceState;
  at?: string;
  /** Short, non-localised facts the UI can format: winners, tick, size. */
  detail?: string;
};

export function juggleGameEvidence(checks: JuggleGameChatProject["checks"]): {
  human: JuggleGameEvidenceItem;
  auto: JuggleGameEvidenceItem;
  rules: JuggleGameEvidenceItem;
  cover: JuggleGameEvidenceItem;
} {
  const playtest = checks?.playtest;
  const human = playtest?.via === "human";
  const playtestItem = (kind: "human" | "auto"): JuggleGameEvidenceItem => {
    if (!playtest) return { kind, state: "missing" };
    const byPerson = playtest.via === "human";
    // One stored run belongs to exactly one of the two badges, never to both.
    if (kind === "human" ? !byPerson : byPerson) return { kind, state: "missing" };
    if (playtest.stale) return { kind, state: "stale" };
    if (playtest.verified === false) return { kind, state: "unverified" };
    return { kind, state: playtest.ok ? "passed" : "failed", ...(playtest.failures ? { detail: String(playtest.failures) } : {}) };
  };
  const simulate = checks?.simulate;
  let rules: JuggleGameEvidenceItem = { kind: "rules", state: "missing" };
  if (simulate) {
    // "No winner" is not a failure: an idle run is supposed to end without one.
    const state: JuggleGameEvidenceState = simulate.stale
      ? "stale"
      : !simulate.ok ? "failed" : simulate.over ? "passed" : "inconclusive";
    const facts = [
      simulate.winners?.length ? simulate.winners.join(", ") : null,
      Number.isFinite(simulate.tick) ? "tick " + simulate.tick : null,
    ].filter(Boolean).join(" · ");
    rules = { kind: "rules", state, ...(facts ? { detail: facts } : {}) };
  }
  const cover = checks?.cover;
  return {
    human: playtestItem("human"),
    auto: playtestItem("auto"),
    rules,
    cover: cover
      ? { kind: "cover", state: cover.stale ? "stale" : "ready", detail: cover.width + "×" + cover.height, ...(cover.at ? { at: cover.at } : {}) }
      : { kind: "cover", state: "missing" },
  };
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
  const whoseRun = playtest?.via === "human" ? "human playtest" : "automatic playtest";
  lines.push(playtest
    ? `last ${whoseRun}: ${playtest.verified === false ? "unverified (the renderer produced no readable frame; this is not a verdict on the game)" : playtest.ok ? "passed" : "failed"}${playtest.stale ? " (stale, re-run playtest)" : ""}`
    : "last playtest: not run for this revision");
  // Rules evidence is described as its own kind, never as a pass for the game as a whole.
  const simulate = project.checks?.simulate;
  if (simulate) {
    const verdict = simulate.stale ? "stale" : !simulate.ok ? "failed" : simulate.over ? "ended with " + (simulate.winners.length ? simulate.winners.join(", ") + " winning" : "no winner") : "did not reach an ending";
    lines.push(`last rule simulation: ${verdict} at tick ${simulate.tick ?? "?"} (rules only; it does not prove rendering or input)`);
  } else {
    lines.push("last rule simulation: not run for this revision" + (project.logic ? "" : " (no logic.js, use a playtest instead)"));
  }
  if (project.checks?.cover) {
    const cover = project.checks.cover;
    lines.push(`cover: ${cover.width}×${cover.height} ${cover.orientation}${cover.stale ? " (stale, re-shoot after the next edit)" : ""}`);
  }
  // The registered tool set is the default: the handoff never advertises a tool that cannot run.
  const tools = references.tools ?? juggleGameToolNames;
  if (tools.length) {
    lines.push("game tools available in this session: " + tools.join(", "));
    if (tools.includes("jugglegame_search_templates") && tools.includes("jugglegame_initialize")) lines.push(gameTemplateGuidance + ".");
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
