import { useSyncExternalStore } from "react";
import { JUGGLEWORK_EXTENSION_CATALOG } from "@/app/constants";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { useDesktopRestriction } from "../domains/cloud/desktop-config-provider";
import { isJuggleWorkExtensionEnabled, JUGGLEWORK_EXTENSION_STATE_CHANGED } from "../domains/settings/extension-state";
import { useDesktopPluginAvailability } from "./desktop-plugin-catalog";

const entry = JUGGLEWORK_EXTENSION_CATALOG.find(item => item.id === "jugglegame");
function subscribe(update: () => void) {
  window.addEventListener(JUGGLEWORK_EXTENSION_STATE_CHANGED, update);
  window.addEventListener("storage", update);
  return () => {
    window.removeEventListener(JUGGLEWORK_EXTENSION_STATE_CHANGED, update);
    window.removeEventListener("storage", update);
  };
}
const enabled = () => Boolean(entry && isDesktopRuntime() && isJuggleWorkExtensionEnabled(entry));

export function useJuggleGameEnabled() {
  const restricted = useDesktopRestriction("allowBuiltInExtensions");
  const active = useSyncExternalStore(subscribe, enabled, () => false);
  const plugins = useDesktopPluginAvailability();
  return !restricted && (plugins.development ? plugins.allows("jugglegame") : active);
}
