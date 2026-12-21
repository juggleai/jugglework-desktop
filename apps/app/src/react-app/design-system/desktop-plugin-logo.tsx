/** @jsxImportSource react */
import { CodeReviewRailIcon, JuggleGameRailIcon } from "./navigation-rail-icons";

const toonFactoryLogo = new URL("../../../../../modules/toonflowV2/apps/web/src/assets/toon.png", import.meta.url).href;

/** The same local artwork is used in the catalog and in desktop navigation. */
export function desktopPluginLogo(id: string, className: string, active = false) {
  const artwork = id === "code-review" ? <CodeReviewRailIcon />
    : id === "toon-factory" ? <img src={toonFactoryLogo} alt="" className="size-full object-contain" />
    : id === "jugglegame" ? <JuggleGameRailIcon active={active} />
    : null;
  if (!artwork) return undefined;
  return (
    <span aria-hidden="true" data-desktop-plugin-logo={id} className={`inline-flex shrink-0 [&>svg]:size-full ${className}`}>
      {artwork}
    </span>
  );
}
