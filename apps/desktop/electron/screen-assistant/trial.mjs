import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { localDecoder } from "./local-asr.mjs";

export function createTrial({ visionTrial, dialogueTrial, automaticCalculator, crossApp, profile, resources, originalEnv, shell, systemPreferences }) {
  const decode = localDecoder(join(resources, "speech-zh"));
  const status = {};
  const events = [];
  async function service(start) {
    // This trial runs in the packaged app; the sidecar is staged inside the app.
    const serverUrl = new URL("../../server/dist/server.js", import.meta.url);
    const { screenDictation } = await import(serverUrl.href);
    if (typeof screenDictation !== "function") throw new Error("Screen dictation sidecar unavailable");
    return screenDictation(originalEnv, start);
  }
  function report(patch) {
    if (dialogueTrial) {
      // Bounded, in-process event history. No screenshots, audio, questions, answers or target titles.
      if (patch.started) {
        for (const key of ["result", "route", "verifiedFrame", "latencyMs"]) delete status[key];
      }
      if (patch.phase) status.recording = patch.phase === "listening";
      if (patch.voiceStop === false) {
        for (const key of ["visualKeys", "visualCheck", "passed", "verifiedKeys"]) delete status[key];
      }
      const event = {};
      for (const key of ["phase", "continuous", "vision", "mode", "focusStatus", "final", "verifiedKeys",
        "visualKeys", "visualCheck", "verifiedFrame", "passed", "result", "route", "voiceStop", "reconnects", "batch", "batchSize", "completedBatches", "batchMs", "crossActive", "target", "binding", "switchMs", "appAction", "outcome", "appMs", "boundWindow"]) {
        if (patch[key] !== undefined && (patch[key] !== status[key] || key === "visualCheck" || key === "appAction" || key === "binding" || key === "outcome")) event[key] = patch[key];
      }
      if (Object.keys(event).length && (crossApp || status.target === "calculator" || patch.target === "calculator")) {
        events.push({ at: Date.now(), ...event });
        if (events.length > (crossApp ? 512 : automaticCalculator ? 256 : 128)) events.shift();
      }
      status.events = events;
      status.build = crossApp ? "P7.1" : automaticCalculator ? "P6" : "P5.1.1";
    }
    Object.assign(status, patch, { microphone: systemPreferences.getMediaAccessStatus("microphone") });
    try {
      writeFileSync(join(profile, crossApp ? "p7-status.json" : automaticCalculator ? "p6-status.json" : dialogueTrial ? "p5-status.json" : visionTrial ? "p4-status.json" : "p3-status.json"), JSON.stringify(status), { mode: 0o600 });
    } catch { /* Diagnostics must never block a stop or release. */ }
  }
  report({ ready: false });
  return {
    report, decode,
    configured: async () => {
      const result = await service(false);
      return result?.configured === true;
    },
    session: () => service(true),
    screenPermission: () => shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"),
    permissions: () => shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"),
  };
}
