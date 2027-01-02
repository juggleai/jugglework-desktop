import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isOfficialAudioProtocol, officialAudioAllowed, parseAudioGenerationCapabilities, type AudioGenerationCapabilities } from "@jugglework/types/media-generation";
import { officialAudio } from "./official-audio.js";
import { isManagedProvider } from "@jugglework/types/provider-credentials";
import type { WorkspaceProviderCredentialResolver } from "../provider-credential-resolver.js";
import type { ThreeDHost } from "./three-d-runtime.js";
import { ApiError } from "../errors.js";
import { createSoundAdapter } from "./sound-adapter.js";

export type AudioWorkspace = { id: string; path: string };
export type AudioModel = { providerID: string; modelID: string };
type RecordValue = Record<string, unknown>;
export type AudioOptions = {
  config: (workspace: AudioWorkspace) => Promise<RecordValue>;
  credentials: Pick<WorkspaceProviderCredentialResolver, "resolve" | "organizationProviderProvenance">;
  confirmAudio?: ThreeDHost["confirmAudio"];
  storedCredential?: (name: string) => Promise<string | undefined>;
  adapter?: typeof createSoundAdapter;
  official?: typeof officialAudio;
  now?: () => number;
};
export type AudioEndpoint = {
  ref: AudioModel; cap: AudioGenerationCapabilities; binding: string;
  adapter: () => ReturnType<typeof createSoundAdapter>;
  official?: () => ReturnType<typeof officialAudio>;
};
export const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const record = (value: unknown): RecordValue => value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
const enabled = (id: string, allow: unknown, deny: unknown) =>
  (allow === undefined || Array.isArray(allow) && allow.includes(id)) &&
  (deny === undefined || Array.isArray(deny) && !deny.includes(id));

// The effective config also contains runtime provider overlays (e.g. managed imports).
// A different overlay under a personal ID must not retarget that connection's credential.
export function personalAudioConfig(effective: RecordValue, global: RecordValue) {
  const personal = record(global.provider);
  const provider = Object.fromEntries(Object.entries(record(effective.provider)).filter(([id, value]) =>
    Object.hasOwn(personal, id) && isDeepStrictEqual(personal[id], value) &&
    enabled(id, global.enabled_providers, global.disabled_providers)));
  return { ...effective, provider };
}

export async function discoverAudio(options: AudioOptions, workspace: AudioWorkspace, only?: string) {
  const config = await options.config(workspace).catch(() => { throw new ApiError(503, "audio_config_unavailable", "无法读取个人模型配置。"); });
  const result: AudioEndpoint[] = [];
  const providers = Object.entries(record(config.provider));
  for (const [providerID, raw] of providers) {
    if (only && only !== providerID) continue;
    const provider = record(raw), env = provider.env ?? [], opts = record(provider.options);
    if (!/^[a-z0-9][a-z0-9._-]{0,127}$/.test(providerID) || ["jugglework", "opencode"].includes(providerID) ||
      !enabled(providerID, config.enabled_providers, config.disabled_providers) ||
      provider.npm !== "@ai-sdk/openai-compatible" || isManagedProvider(providerID, provider) || !Array.isArray(env) ||
      opts.apiKey !== undefined || opts.headers !== undefined || typeof opts.baseURL !== "string" ||
      opts.baseURL.length > 2048 || !/^https?:\/\/[^/]/i.test(opts.baseURL) || /[@?#{}\\\s\p{Cc}]/u.test(opts.baseURL) || !URL.canParse(opts.baseURL)) continue;
    const url = new URL(opts.baseURL);
    const loopback = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(opts.baseURL);
    if (url.username || url.password || !(url.protocol === "https:" || loopback && url.protocol === "http:")) continue;
    const baseURL = url.href.replace(/\/+$/, "");
    const models = Object.entries(record(provider.models));
    const noAuth = !env.length && loopback && models.every(([, model]) =>
      parseAudioGenerationCapabilities(record(model).audioGeneration)?.localNoAuth === true);
    // Desktop may preserve a legacy CUSTOM_* key on edit. Such aliases must
    // already exist in the personal store; never resolve arbitrary process variables.
    const keyName = `CUSTOM_${providerID.replace(/[^a-z0-9]+/g, "_").replace(/_$/, "").toUpperCase()}_API_KEY`;
    const legacy = !noAuth && env[0] !== keyName;
    if (!noAuth && (env.length !== 1 || typeof env[0] !== "string" || !/^CUSTOM_[A-Z0-9_]+_KEY$/.test(env[0]) || providers.some(([id, value]) => {
      const other = record(value).env;
      return id !== providerID && Array.isArray(other) && other.includes(env[0]);
    }))) continue;
    for (const [modelID, rawModel] of models) {
      const model = record(rawModel), cap = parseAudioGenerationCapabilities(model.audioGeneration);
      const output = record(model.modalities).output;
      if (!cap || !officialAudioAllowed(cap.protocol,opts.baseURL,modelID) ||
        cap.protocol === 'bailian-cosyvoice' && modelID.startsWith('cosyvoice-v3.5-') && cap.voices?.length ||
        Boolean(cap.localNoAuth) !== noAuth || model.managedMediaBilling !== undefined ||
        output !== undefined && (!Array.isArray(output) || output.some(type => type !== "audio")) ||
        record(record(model.capabilities).output).text === true ||
        model.imageGeneration !== undefined || model.mediaGeneration !== undefined || model.threeDGeneration !== undefined ||
        model.provider !== undefined || model.chat === true || !modelID.trim() || modelID.length > 256 ||
        /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|\{(?:env|file):|\$\{|:\/\//u.test(modelID) ||
        !enabled(modelID, provider.whitelist, provider.blacklist) || cap.protocol !== "openai-speech" && /\/v1$/i.test(baseURL)) continue;
      // The bridge uses synthesisModelID for enrollment. Never let speech on a
      // design row implicitly route to a different (possibly disabled) model.
      if (cap.synthesisModelID && (cap.protocol === "qwen3-voice-design" || cap.synthesisModelID !== modelID)) {
        cap.modes = cap.modes.filter(m => m !== "text-to-speech");
      }
      const ref = { providerID, modelID };
      const lookup = { ...ref, workspaceId: workspace.id, providerConfig: provider, declaredEnvKeys: env };
      let apiKey: string | undefined;
      try {
        if (await options.credentials.organizationProviderProvenance(lookup)) continue;
        if (!noAuth) {
          const stored = legacy ? (await options.storedCredential?.(env[0]))?.trim() : undefined;
          if (legacy && !stored) continue;
          apiKey = (await options.credentials.resolve(lookup))?.trim();
          if (!apiKey || legacy && stored !== apiKey || apiKey.length > 4096 || /[^\x21-\x7e]/.test(apiKey)) continue;
        }
      } catch { continue; }
      const binding = hash([workspace.id, workspace.path, ref, baseURL, env, apiKey, cap]);
      const official = isOfficialAudioProtocol(cap.protocol) ? () => (options.official ?? officialAudio)({
        baseURL, apiKey, protocol: cap.protocol, modelID,
      }) : undefined;
      result.push({ ref, cap, binding, official, adapter: () => (options.adapter ?? createSoundAdapter)({
        baseURL, apiKey, protocol: cap.protocol, modelID, synthesisModelID: cap.synthesisModelID,
      }) });
    }
  }
  return result;
}

export function synthesisFor(source: AudioEndpoint, models: AudioEndpoint[]) {
  const { cap, ref } = source;
  if (source.official) return source;
  if (cap.modes.includes("voice-design") && !cap.synthesisModelID) return;
  if (cap.protocol === "qwen3-voice-design" && (!cap.synthesisModelID || cap.synthesisModelID === ref.modelID)) return;
  if (cap.protocol === "voxcpm2-design" && cap.synthesisModelID && cap.synthesisModelID !== ref.modelID) return;
  return models.find(m => m.ref.providerID === ref.providerID && m.ref.modelID === (cap.synthesisModelID ?? ref.modelID) &&
    (!m.cap.synthesisModelID || m.cap.synthesisModelID === m.ref.modelID && m.cap.protocol === "voxcpm2-design") &&
    m.cap.protocol === cap.protocol && m.cap.modes.includes("text-to-speech"));
}

export function presets(model: AudioEndpoint) {
  return (model.cap.voices ?? []).filter(name => /^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,255}$/.test(name)).map(name => ({ name, source: "preset" as const,
    voiceRef: `preset-${hash([model.ref, name])}` }));
}
