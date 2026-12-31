import { BrowserRouter, HashRouter } from "react-router-dom";
import { initializeDenBootstrapConfig } from "@/app/lib/den";
import { isDesktopRuntime } from "@/app/utils";
import { createDefaultPlatform, PlatformProvider } from "../kernel/platform";
import { AppRoot } from "./app-root";
import { AppProviders } from "./providers";
import { startDeepLinkBridge } from "./startup-deep-links";

export async function createLegacyWindowShell() {
  const trialPet = window.__JUGGLEWORK_ELECTRON__?.pet;
  if (trialPet?.guideTrial) {
    const { installTrialVoice } = await import("../domains/screen-assistant/trial-voice");
    installTrialVoice(trialPet);
  }
  startDeepLinkBridge();
  await initializeDenBootstrapConfig();
  const platform = createDefaultPlatform();
  const Router = isDesktopRuntime() ? HashRouter : BrowserRouter;
  return <PlatformProvider value={platform}>
    <AppProviders><Router><AppRoot /></Router></AppProviders>
  </PlatformProvider>;
}
