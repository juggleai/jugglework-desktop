/** @jsxImportSource react */
import { AppWindow, Box, Globe, Mic, MonitorCog, Music } from "lucide-react";
import { HyperFramesIcon } from "@/components/icons/hyperframes-icon";
import { CodeReviewRailIcon, JuggleGameRailIcon, JuggleMotionRailIcon } from "./navigation-rail-icons";

const toonFactoryLogo = new URL("../../../../../modules/toonflowV2/apps/web/src/assets/toon.png", import.meta.url).href;

function JuggleDesignIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="none" aria-hidden="true">
      <rect x="2" y="1" width="20" height="22" rx="4.5" fill="#7552E8" />
      <circle cx="8" cy="6.5" r="2.25" fill="#FFD366" />
      <path d="M5 13l3.3-3.2a1 1 0 0 1 1.4 0l1.1 1.1 4.1-5a1 1 0 0 1 1.6.1L19 10v3Z" fill="white" />
      <path d="M6 16h12M6 19.5h7" stroke="white" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

/** The same local artwork is used in the catalog and in desktop navigation. */
export function desktopPluginLogo(id: string, className: string, active = false) {
  const artwork = id === "code-review" ? <CodeReviewRailIcon />
    : id === "hyperframes" ? <HyperFramesIcon className="size-full" />
    : id === "toon-factory" ? <img src={toonFactoryLogo} alt="" className="size-full object-contain" />
    : id === "jugglegame" ? <JuggleGameRailIcon active={active} />
    : id === "jugglemotion" ? <JuggleMotionRailIcon active={active} />
    : id === "juggledesign" ? <JuggleDesignIcon />
    : id === "juggle3d" ? <Box strokeWidth={1.8} />
    : id === "workshop-music" ? <Music strokeWidth={1.8} />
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
