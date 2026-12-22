/** @jsxImportSource react */
import { LayoutGrid } from "lucide-react";
import { t } from "@/i18n";
import { ListPanelHeader } from "./list-panel-header";

export type JuggleGameSidebarProps = {
  catalogActive: boolean;
  templateCount: number | undefined;
  busy: boolean;
  connected: boolean;
  onOpenCatalog: () => void;
  onNavigate?: () => void;
};

export function JuggleGameSidebar(props: JuggleGameSidebarProps & { preview?: boolean }) {
  return (
    <aside aria-label={t("jugglegame.library")} data-testid="jugglegame-library"
      className={`flex h-full min-h-0 flex-col overflow-hidden bg-[var(--app-secondary-sidebar-bg)] mac:titlebar-no-drag ${props.preview ? "rounded-[18px] border border-dls-border" : "border-r border-dls-border"}`}>
      <div data-session-list-surface className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ListPanelHeader title={t("navigation.jugglegame")} titleOnly />
        <div data-slot="sidebar-content" data-sidebar="content" className="min-h-0 flex-1 [--radius:var(--radius-xl)]">
          <div className="shrink-0 px-2">
            <button type="button" disabled={props.busy && props.connected} data-testid="jugglegame-catalog"
              aria-current={props.catalogActive ? "page" : undefined}
              className="flex h-8 w-full items-center gap-1.5 rounded-xl px-2.5 text-[14px] text-sidebar-foreground hover:bg-dls-hover aria-[current=page]:bg-dls-active"
              onClick={() => { props.onOpenCatalog(); props.onNavigate?.(); }}>
              <LayoutGrid className="size-4.5 shrink-0" aria-hidden />
              <span className="truncate">{t("jugglegame.catalog")}</span>
              {props.templateCount !== undefined && (
                <span className="ml-auto text-xs tabular-nums text-dls-secondary">{props.templateCount}</span>
              )}
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
