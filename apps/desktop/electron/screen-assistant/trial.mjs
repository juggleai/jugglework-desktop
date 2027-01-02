import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { reviewSpeech } from "./speech-review.mjs";
import { localDecoder } from "./local-asr.mjs";

export function createTrial({ p16 = false, p13 = false, p12 = false, p11 = false, p10 = false, p9 = false, p8 = false, integratedGuide = false, visionTrial, dialogueTrial, automaticCalculator, crossApp, profile, resources, originalEnv, shell, systemPreferences }) {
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
    if (integratedGuide) return;
    if (dialogueTrial) {
      // Bounded, in-process event history. No screenshots, audio, questions, answers or target titles.
      if (patch.started) {
        for (const key of ["result", "route", "verifiedFrame", "latencyMs"]) delete status[key];
      }
      if (patch.phase) status.recording = patch.phase === "listening" || patch.interruptListening === true;
      if (patch.voiceStop === false) {
        for (const key of ["visualKeys", "visualCheck", "passed", "verifiedKeys"]) delete status[key];
      }
      const event = {};
      for (const key of ["interruptListening","bargeIn","decision","decisionMs","contextAnswer","transfer","speechCheck","speechMs","focusCheck","drill","diagnosis","cold","unboundStart","planner","planMs","repair","repairMs","taskTurn","taskStage","modelMs","intentCount","interruptSource","sequenceLength","sequenceStep","sequenceState","recognition","phase", "continuous", "vision", "mode", "focusStatus", "final", "verifiedKeys",
        "visualKeys", "visualCheck", "verifiedFrame", "passed", "result", "route", "voiceStop", "reconnects", "batch", "batchSize", "completedBatches", "batchMs", "crossActive", "target", "binding", "switchMs", "appAction", "outcome", "appMs", "boundWindow"]) {
        if (patch[key] !== undefined && (patch[key] !== status[key] || ["decision","contextAnswer","transfer","bargeIn","speechCheck","focusCheck","drill","diagnosis","taskStage","planner","repair","cold","unboundStart","intentCount","sequenceStep","sequenceLength"].includes(key) || key === "visualCheck" || key === "appAction" || key === "binding" || key === "outcome")) event[key] = patch[key];
      }
      if (Object.keys(event).length && (crossApp || status.target === "calculator" || patch.target === "calculator")) {
        events.push({ at: Date.now(), ...event });
        if (events.length > (p13 || p12 || p11 ? 1024 : crossApp ? 512 : automaticCalculator ? 256 : 128)) events.shift();
      }
      status.events = events;
      status.build = p16 ? "P16" : p13 ? "P13" : p12 ? "P12" : p11 ? "P11" : p10 ? "P10" : p9 ? "P9" : p8 ? "P8" : crossApp ? "P7.1" : automaticCalculator ? "P6" : "P5.1.1";
    }
    Object.assign(status, patch, { microphone: systemPreferences.getMediaAccessStatus("microphone") });
    try {
      writeFileSync(join(profile, p16 ? "p16-status.json" : p13 ? "p13-status.json" : p12 ? "p12-status.json" : p11 ? "p11-status.json" : p10 ? "p10-status.json" : p9 ? "p9-status.json" : p8 ? "p8-status.json" : crossApp ? "p7-status.json" : automaticCalculator ? "p6-status.json" : dialogueTrial ? "p5-status.json" : visionTrial ? "p4-status.json" : "p3-status.json"), JSON.stringify(status), { mode: 0o600 });
    } catch { /* Diagnostics must never block a stop or release. */ }
  }
  report({ ready: false });
  return {
    report, decode,
    async review(samples) {
      if (!p13) return decode(samples);
      const started=performance.now();
      const {text,speechCheck}=await reviewSpeech(samples,decode);
      report({speechCheck,speechMs:Math.round(performance.now()-started)});
      return text;
    },
    configured: async () => {
      if (integratedGuide) return false;
      const result = await service(false);
      return result?.configured === true;
    },
    session: () => integratedGuide ? Promise.reject(new Error("local_only")) : service(true),
    screenPermission: () => shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"),
    permissions: () => shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"),
  };
}
