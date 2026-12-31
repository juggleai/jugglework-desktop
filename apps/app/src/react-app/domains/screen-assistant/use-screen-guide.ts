import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { DesktopPetBridge, GuideConfig, GuideReply } from "@/app/lib/desktop-pet-types";
import type { ResolvedWorkspaceEndpoint } from "@/app/lib/workspace-endpoint";
import { isDesktopModelBlocked } from "@/app/cloud/desktop-app-restrictions";
import { useCheckDesktopRestriction, useDesktopAllowedModels, useDesktopRestriction } from "../cloud/desktop-config-provider";
import { JUGGLEWORK_EXTENSION_STATE_CHANGED, isJuggleWorkExtensionHidden } from "../settings/extension-state";
import { VoiceDictationController } from "../session/surface/composer/voice-dictation";

const key = "jugglework.screen-guide.v1";
const subscribe = (listener: () => void) => {
  const events = [key, "storage", JUGGLEWORK_EXTENSION_STATE_CHANGED];
  events.forEach(name => window.addEventListener(name, listener));
  return () => events.forEach(name => window.removeEventListener(name, listener));
};
function read() {
  try {
    if (isJuggleWorkExtensionHidden("computer-use")) return "off";
    return window.localStorage.getItem(key) ?? "off";
  } catch { return "off"; }
}
export function useGuidePreference() {
  const mode = useSyncExternalStore(subscribe, read, () => "off");
  const operations = useSyncExternalStore(subscribe, () => {
    try { return window.localStorage.getItem(key + ".operations") === "yes"; } catch { return false; }
  }, () => false);
  const blocked = useDesktopRestriction("allowBuiltInExtensions");
  const available = !blocked && typeof window !== "undefined" && Boolean(window.__JUGGLEWORK_ELECTRON__?.pet?.guideResult) && /Mac/.test(navigator.platform);
  return {
    available, operations,
    setOperations(value: boolean) {
      window.localStorage.setItem(key + ".operations", value ? "yes" : "no");
      window.dispatchEvent(new Event(key));
    },
    enabled: available && ["text", "voice"].includes(mode), voice: mode === "voice",
    set(value: "off" | "text" | "voice") {
      if (value === "off") window.localStorage.removeItem(key + ".operations");
      window.localStorage.setItem(key, value);
      window.dispatchEvent(new Event(key));
      if (value !== "off") void window.__JUGGLEWORK_ELECTRON__?.pet?.setVisible(true);
    },
  };
}

export function useScreenGuide(bridge: DesktopPetBridge | undefined, context: string, workspaceId: string,
  endpoint: ResolvedWorkspaceEndpoint | null, selected: GuideConfig["model"] | null) {
  const { enabled, voice, operations } = useGuidePreference();
  const checkRestriction = useCheckDesktopRestriction();
  const allowedModels = useDesktopAllowedModels();
  const model = selected && !isDesktopModelBlocked({ model: selected, checkRestriction, allowedModels }) ? selected : undefined;
  const providerID = model?.providerID, modelID = model?.modelID;
  const local = enabled && endpoint && !endpoint.isRemote ? endpoint.client : null;
  const client = useRef(local);
  client.current = local;
  const ready = Boolean(local);
  const config = useMemo<GuideConfig | undefined>(() => ready ? {
    workspaceId, voiceEnabled: voice, operations, handoff: true, model: providerID && modelID ? { providerID, modelID } : undefined,
  } : undefined, [ready, workspaceId, voice, operations, providerID, modelID]);

  useEffect(() => {
    if (!bridge?.onGuideVoice || bridge.guideTrial || !config?.voiceEnabled) return;
    let recording: VoiceDictationController | undefined;
    let current: string | undefined;
    const release = bridge.onGuideVoice(({ id, kind }) => {
      if (kind !== "start" && id !== current) return;
      if (kind === "release") { void recording?.stop(); return; }
      current = undefined;
      recording?.dispose();
      recording = undefined;
      const source = client.current;
      if (kind !== "start" || !source) return;
      current = id;
      const reply = (result: Omit<GuideReply, "id">) => {
        if (current === id) bridge.guideResult?.({ id, ...result });
      };
      recording = new VoiceDictationController({
        sessionId: "screen-guide:" + id, language: "zh",
        createSession: () => source.createVoiceRealtimeSession({ purpose: "dictation" }),
        onSnapshot: state => {
          if (state.phase === "recording") reply({ kind: "recording" });
          if (state.phase === "error") reply({ kind: "error", busy: state.errorCode === "microphone_busy" });
        },
        onTranscript: text => reply({ kind: "final", text }),
        onEmpty: () => reply({ kind: "final", text: "" }),
      });
      void recording.start().catch(() => reply({ kind: "error" }));
    });
    return () => { release(); current = undefined; recording?.dispose(); };
  }, [bridge, context, config]);
  return config;
}
