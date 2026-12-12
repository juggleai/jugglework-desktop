/** @jsxImportSource react */
import type { JuggleGameProject, JuggleGameTemplate } from "@jugglework/types/desktop-ipc";
import { Plus } from "lucide-react";

import { t } from "@/i18n";
import { cn } from "@/lib/utils";

const covers = import.meta.glob("../../../../../modules/juggleGame/templates/*/cover.webp", { eager: true, query: "?url", import: "default" }) as Record<string, string>;

/** Template covers ship with the module, not with the project, so the path is fixed. */
export const juggleGameCover = (id: string) => covers[`../../../../../modules/juggleGame/templates/${id}/cover.webp`];

export type JuggleGameSidebarProps = {
  projects: JuggleGameProject[];
  selectedId?: string;
  templates: JuggleGameTemplate[];
  templateId: string;
  busy: boolean;
  creating: boolean;
  onOpenProject: (id: string) => void;
  onSelectTemplate: (template: JuggleGameTemplate) => void;
  onNew: () => void;
  /** Compact layouts own their own close affordance; docked ones use the shell toggle. */
  onNavigate?: () => void;
};

/**
 * The workshop's left column: my projects first, then the template shelf. It stays a plain list so
 * a person can scan it, and so the same component can be docked or shown in a drawer.
 */
export function JuggleGameSidebar(props: JuggleGameSidebarProps) {
  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--app-secondary-sidebar-bg)]" data-testid="jugglegame-library">
      <div className="flex h-[54px] shrink-0 items-center gap-2 px-4">
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold text-dls-text">{t("jugglegame.my_games")}</h2>
        <button
          type="button"
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-dls-secondary hover:bg-dls-hover hover:text-dls-text disabled:opacity-50"
          aria-label={t("jugglegame.new")}
          title={t("jugglegame.new")}
          disabled={props.busy}
          onClick={props.onNew}
        >
          <Plus className="size-4" aria-hidden />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-auto px-2 pb-4">
        {props.projects.length ? (
          <ul className="space-y-0.5" aria-label={t("jugglegame.projects")}>
            {props.projects.map(project => {
              const active = !props.creating && project.id === props.selectedId;
              return (
                <li key={project.id}>
                  <button
                    type="button"
                    aria-current={active ? "true" : undefined}
                    data-testid={`jugglegame-project-${project.id}`}
                    className={cn(
                      "flex w-full min-w-0 flex-col items-start gap-0.5 rounded-lg px-3 py-2 text-left text-sm",
                      active ? "bg-dls-active text-dls-text" : "text-dls-text hover:bg-dls-hover",
                    )}
                    disabled={props.busy}
                    onClick={() => {
                      props.onOpenProject(project.id);
                      props.onNavigate?.();
                    }}
                  >
                    <span className="w-full truncate font-medium">{project.title}</span>
                    <span className="w-full truncate text-xs text-dls-secondary">
                      {t(`jugglegame.status.${project.status}`)}
                      {project.externalEdit ? ` · ${t("jugglegame.external_edit")}` : ""}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="px-3 py-2 text-sm text-dls-secondary">{t("jugglegame.projects_empty")}</p>
        )}
        <div className="space-y-1">
          <h3 className="px-3 text-xs font-medium uppercase tracking-wide text-dls-secondary">{t("jugglegame.templates")}</h3>
          <ul aria-label={t("jugglegame.templates")}>
            {props.templates.map(candidate => {
              const active = candidate.id === props.templateId && props.creating;
              const cover = juggleGameCover(candidate.id);
              return (
                <li key={candidate.id}>
                  <button
                    type="button"
                    aria-pressed={active}
                    data-testid={`jugglegame-template-${candidate.id}`}
                    className={cn(
                      "flex w-full min-w-0 items-center gap-3 rounded-lg px-3 py-2 text-left",
                      active ? "bg-dls-active" : "hover:bg-dls-hover",
                    )}
                    disabled={props.busy}
                    onClick={() => {
                      props.onSelectTemplate(candidate);
                      props.onNavigate?.();
                    }}
                  >
                    {cover
                      ? <img src={cover} alt="" className="h-9 w-16 shrink-0 rounded-md border border-dls-border object-cover" />
                      : <span className="h-9 w-16 shrink-0 rounded-md border border-dls-border bg-dls-surface-muted" aria-hidden />}
                    <span className="min-w-0 flex-1">
                      <span className="block w-full truncate text-sm font-medium text-dls-text">{candidate.title}</span>
                      <span className="block w-full truncate text-xs text-dls-secondary">
                        {t(candidate.orientation === "landscape" ? "jugglegame.landscape" : "jugglegame.portrait")}
                        {candidate.logic ? ` · ${t("jugglegame.has_logic")}` : ""}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
