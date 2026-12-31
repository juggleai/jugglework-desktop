/** @jsxImportSource react */
import { Download, LayoutGrid, MessageSquare, Plus, ScanLine, SlidersHorizontal, Smartphone } from "lucide-react";
import { desktopPluginLogo } from "@/react-app/design-system/desktop-plugin-logo";
import type { JuggleGameProject } from "@jugglework/types/desktop-ipc";
import { t } from "@/i18n";

const features = [
  [LayoutGrid, "templates"], [MessageSquare, "chat"], [SlidersHorizontal, "tune"],
  [Smartphone, "preview"], [ScanLine, "check"], [Download, "export"],
] as const;

export function JuggleGameIntro(props: {
  projects: JuggleGameProject[];
  lastId: string;
  busy: boolean;
  onNew: () => void;
  onOpen: (id: string) => void;
}) {
  const last = props.projects.find(item => item.id === props.lastId) ?? props.projects[0];
  return (
    <div className="min-h-0 flex-1 overflow-auto px-5 pb-[76px] pt-[66px] text-dls-text mac:titlebar-no-drag" data-testid="jugglegame-intro">
      <section className="mx-auto max-w-[760px] text-center" aria-labelledby="game-intro-title">
        {desktopPluginLogo("jugglegame", "size-14 text-primary")}
        <h2 id="game-intro-title" className="mb-2 mt-4 text-[22px] font-semibold">{t("navigation.jugglegame")}</h2>
        <p className="whitespace-pre-line text-[13px] leading-relaxed text-dls-secondary">{t("jugglegame.intro.summary")}</p>
        <div className="mt-8 grid grid-cols-[repeat(auto-fit,minmax(min(100%,290px),1fr))] gap-3.5 text-left">
          {features.map(([Icon, key]) => (
            <article key={key} className="flex gap-3.5 rounded-xl border border-dls-border px-[18px] py-[22px]">
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-dls-surface-muted"><Icon size={18} strokeWidth={1.6} aria-hidden /></span>
              <div>
                <h3 className="text-[13px] font-semibold">{t(`jugglegame.intro.${key}`)}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-dls-secondary">{t(`jugglegame.intro.${key}_body`)}</p>
              </div>
            </article>
          ))}
        </div>
        <div className="mt-7 flex flex-wrap items-center justify-center gap-3 text-xs text-dls-secondary">
          <button type="button" disabled={props.busy} onClick={props.onNew} className="inline-flex items-center gap-1 font-semibold text-dls-text hover:underline">
            <Plus size={14} aria-hidden />{t("jugglegame.new")}
          </button>
          {last ? (
            <details className="max-w-full">
              <summary className="cursor-pointer hover:text-dls-text">{t("jugglegame.intro.resume")}</summary>
              {[last, ...props.projects.filter(item => item.id !== last.id)].map(item => (
                <button type="button" key={item.id} disabled={props.busy} onClick={() => props.onOpen(item.id)} className="block w-full truncate rounded-lg px-3 py-2 hover:bg-dls-hover">{item.title}</button>
              ))}
            </details>
          ) : <span>{t("jugglegame.intro.hint")}</span>}
        </div>
      </section>
    </div>
  );
}
