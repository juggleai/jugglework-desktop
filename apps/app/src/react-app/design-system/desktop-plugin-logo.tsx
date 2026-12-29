/** @jsxImportSource react */
import { AppWindow, Globe, Mic, MonitorCog, PenTool } from "lucide-react";
import { HyperFramesIcon } from "@/components/icons/hyperframes-icon";
import { CodeReviewRailIcon, JuggleGameRailIcon, JuggleMotionRailIcon } from "./navigation-rail-icons";

const toonFactoryLogo = new URL("../../../../../modules/toonflowV2/apps/web/src/assets/toon.png", import.meta.url).href;

/** The same local artwork is used in the catalog and in desktop navigation. */
export function desktopPluginLogo(id: string, className: string, active = false) {
  const artwork = id === "code-review" ? <CodeReviewRailIcon />
    : id === "hyperframes" ? <HyperFramesIcon className="size-full" />
    : id === "toon-factory" ? <img src={toonFactoryLogo} alt="" className="size-full object-contain" />
    : id === "jugglegame" ? <JuggleGameRailIcon active={active} />
    : id === "jugglemotion" ? <JuggleMotionRailIcon active={active} />
    : id === "juggledesign" ? <PenTool strokeWidth={1.8} />
    : id === "jugglework-browser" ? <AppWindow strokeWidth={1.8} />
    : id === "web-clone" ? <Globe />
    : id === "computer-use" ? <MonitorCog strokeWidth={1.8} />
    : id === "jugglework-voice" ? <Mic strokeWidth={1.8} />
    : null;
  if (!artwork) return undefined;
  return (
    <span aria-hidden="true" data-desktop-plugin-logo={id} className={`inline-flex shrink-0 [&>svg]:size-full ${className}`}>
      {artwork}
    </span>
  );
}
