/** @jsxImportSource react */
import type { JuggleGameChecks, JuggleGameProject, JuggleGameTemplate } from "@jugglework/types/desktop-ipc";
import { Plus, X } from "lucide-react";

import { t } from "@/i18n";

import { TemplateCover } from "./jugglegameTemplateCover";
import type { remoteCovers } from "./jugglegameRemote";
import { canRemixDraft, canStartDraft } from "./jugglegameDraft";
import { juggleGamePlaytestBadge } from "./juggleGameHandoff";

const button = "inline-flex items-center justify-center gap-2 rounded-lg border border-dls-border px-3 py-2 text-sm hover:bg-dls-active disabled:opacity-50";
const primary = "inline-flex items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50";

const orientation = (value: "landscape" | "portrait" | undefined) => t(value === "landscape" ? "jugglegame.landscape" : "jugglegame.portrait");

const timestamp = (at: string | undefined) => {
  if (!at) return "";
  const when = new Date(at);
  return Number.isNaN(when.getTime()) ? "" : when.toLocaleString();
};

/**
 * Starting a game is one decision plus one sentence, so the panel asks for exactly that. The
 * template stays visible while the brief is typed, because "what will it look like" is the only
 * context that makes a sentence worth writing.
 */
export function JuggleGameCreatePanel(props: {
  templates: JuggleGameTemplate[];
  observeCover: ReturnType<typeof remoteCovers>;
  templateId: string;
  brief: string;
  title: string;
  busy: boolean;
  onBrief: (value: string) => void;
  onTitle: (value: string) => void;
  onSelectTemplate: (templateId: string) => void;
  onStart: () => void;
  onRemix: () => void;
  onCancel: () => void;
}) {
  const chosen = props.templates.find(candidate => candidate.id === props.templateId);
  const draft = { open: true, templateId: props.templateId, title: props.title, brief: props.brief };
  return (
    <form
      className="flex min-h-0 flex-col overflow-auto"
      data-testid="jugglegame-create"
      onSubmit={event => {
        event.preventDefault();
        props.onStart();
      }}
    >
      <div className="flex items-start gap-3 border-b border-dls-border px-4 py-3">
        {chosen && <TemplateCover key={chosen.id} template={chosen} observe={props.observeCover} thumbnail />}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-dls-text" data-testid="jugglegame-create-template">{chosen?.title ?? ""}</p>
          <p className="text-xs text-dls-secondary">
            {t(chosen?.kind === "kit" ? "jugglegame.kind_kit" : "jugglegame.kind_template")}
            {chosen ? ` · ${orientation(chosen.orientation)}` : ""}
            {chosen?.logic ? ` · ${t("jugglegame.has_logic")}` : ""}
          </p>
        </div>
        <button type="button" className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-dls-secondary hover:bg-dls-hover hover:text-dls-text" aria-label={t("jugglegame.close")} title={t("jugglegame.close")} onClick={props.onCancel}>
          <X className="size-4" aria-hidden />
        </button>
      </div>
      {props.templates.length > 1 && (
        <fieldset className="border-b border-dls-border px-4 py-3">
          <legend className="mb-2 text-xs font-medium uppercase tracking-wide text-dls-secondary">{t("jugglegame.pick_skeleton")}</legend>
          <div className="flex flex-wrap gap-2" data-testid="jugglegame-skeleton-choice">
            {props.templates.map(candidate => (
              <button
                key={candidate.id}
                type="button"
                aria-pressed={candidate.id === props.templateId}
                className={candidate.id === props.templateId
                  ? "rounded-lg border border-primary bg-dls-active px-2.5 py-1 text-xs text-dls-text"
                  : "rounded-lg border border-dls-border px-2.5 py-1 text-xs text-dls-secondary hover:bg-dls-hover hover:text-dls-text"}
                onClick={() => props.onSelectTemplate(candidate.id)}
              >
                {candidate.title}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      <div className="space-y-3 px-4 py-3">
        <label className="flex flex-col gap-1 text-sm text-dls-text">{t("jugglegame.brief")}
          <textarea
            className="min-h-24 rounded-lg border border-dls-border bg-background px-3 py-2"
            maxLength={4000}
            placeholder={t("jugglegame.brief_hint")}
            value={props.brief}
            aria-label={t("jugglegame.brief_label")}
            onChange={event => props.onBrief(event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-dls-text">{t("jugglegame.name")}
          <input
            className="rounded-lg border border-dls-border bg-background px-3 py-2"
            maxLength={100}
            value={props.title}
            onChange={event => props.onTitle(event.target.value)}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <button className={primary} disabled={props.busy || !canStartDraft(draft)}><Plus size={15} />{t("jugglegame.start")}</button>
          <button type="button" className={button} disabled={props.busy || !canRemixDraft(draft)} onClick={props.onRemix}>{t("jugglegame.remix")}</button>
          <button type="button" className={button} disabled={props.busy} onClick={props.onCancel}>{t("jugglegame.create_cancel")}</button>
        </div>
        <p className="text-xs text-dls-secondary">{t("jugglegame.intro")}</p>
      </div>
    </form>
  );
}

function Row(props: { label: string; value: string; tone?: "error" }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <dt className="shrink-0 text-dls-secondary">{props.label}</dt>
      <dd className={props.tone === "error" ? "min-w-0 text-right text-destructive" : "min-w-0 text-right text-dls-text"} data-testid={`jugglegame-check-${props.label}`}>{props.value}</dd>
    </div>
  );
}

/**
 * The four kinds of evidence say different things: validation is static, playtest ran the page
 * (by a person or the runner), simulation answered the rules, and the cover is a deliverable.
 * Collapsed by default so the chat keeps the height.
 */
export function JuggleGameCheckPanel(props: { project: JuggleGameProject; checks: JuggleGameChecks | undefined }) {
  const checks = props.checks ?? {};
  const validate = checks.validate;
  const playtest = checks.playtest;
  const simulate = checks.simulate;
  const cover = checks.cover;
  const badge = juggleGamePlaytestBadge(playtest);
  const playtestText = playtest
    ? [
      playtest.stale
        ? t("jugglegame.playtest_stale")
        : badge === "unverified"
          ? t("jugglegame.playtest_unverified")
          : badge === "passed"
            ? t("jugglegame.playtest_ok")
            : `${t("jugglegame.playtest_failed")} ${playtest.failures}`,
      playtest.via === "human" ? t("jugglegame.check_human") : playtest.via === "auto" ? t("jugglegame.check_auto") : "",
      playtest.ms ? `${Math.round(playtest.ms)} ms` : "",
    ].filter(Boolean).join(" · ")
    : "";
  return (
    <details className="shrink-0 border-b border-dls-border" open data-testid="jugglegame-checks-panel">
      <summary className="cursor-pointer select-none px-4 py-2 text-sm font-medium text-dls-text">{t("jugglegame.checks_title")}</summary>
      <dl className="space-y-1 px-4 pb-3">
        <Row label={t("jugglegame.check_validate")} tone={validate && !validate.stale && !validate.ok ? "error" : undefined}
          value={validate
            ? validate.stale
              ? t("jugglegame.stale")
              : validate.ok
                ? t("jugglegame.check_validate_ok", { warnings: validate.warnings })
                : t("jugglegame.check_validate_errors", { errors: validate.errors })
            : t("jugglegame.check_none")} />
        <Row label={t("jugglegame.check_playtest")} tone={badge === "failed" ? "error" : undefined} value={playtestText || t("jugglegame.check_none")} />
        <Row label={t("jugglegame.check_simulate")} value={simulate
          ? simulate.stale
            ? t("jugglegame.stale")
            : simulate.ok
              ? t("jugglegame.check_simulate_ok", { winners: simulate.winners.join(", ") || "-", tick: simulate.tick ?? 0 })
              : t("jugglegame.check_simulate_open", { tick: simulate.tick ?? 0 })
          : t("jugglegame.check_none")} />
        <Row label={t("jugglegame.check_cover")} value={cover
          ? [
            t("jugglegame.check_cover_meta", { orientation: orientation(cover.orientation), width: cover.width, height: cover.height }),
            cover.stale ? t("jugglegame.stale") : "",
            timestamp(cover.at),
          ].filter(Boolean).join(" · ")
          : t("jugglegame.check_none")} />
        {cover && (
          // The cover sits beside the projects rather than inside them, so the panel previews the
          // frame it was rendered for and names the file the workshop wrote.
          <div className="flex items-start gap-3 pt-1" data-testid="jugglegame-cover-preview">
            <span
              aria-hidden
              className={cover.orientation === "landscape"
                ? "aspect-video w-24 shrink-0 rounded-md border border-dls-border bg-dls-surface-muted"
                : "aspect-[9/16] w-12 shrink-0 rounded-md border border-dls-border bg-dls-surface-muted"}
            />
            <p className="break-all text-xs text-dls-secondary" data-testid="jugglegame-cover-file">{cover.file}</p>
          </div>
        )}
      </dl>
    </details>
  );
}
