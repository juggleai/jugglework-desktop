import { applyEdits, modify, parse } from "jsonc-parser";
import type { ProviderConfig } from "@opencode-ai/sdk/v2/client";
import {
  isOfficialAudioProtocol,
  officialAudioAllowed,
  parseAudioGenerationCapabilities,
  parseImageGenerationCapabilities,
  parseMediaGenerationCapabilities,
  parseThreeDGenerationCapabilities,
  type AudioGenerationCapabilities,
  type ImageGenerationCapabilities,
  type MediaGenerationCapabilities,
  type ThreeDGenerationCapabilities,
} from "@jugglework/types/media-generation";

import { isCloudManagedProviderKey } from "./cloud-provider-config";

/**
 * Pure helpers for user-declared OpenAI-compatible providers — the "bring your
 * own gateway" case: an OpenAI-shaped relay (中转平台), a self-hosted proxy, or
 * any endpoint that speaks `/v1/chat/completions`.
 *
 * These are the same blocks the docs tell users to hand-write into
 * `opencode.jsonc` (see `packages/docs/start-here/connect-your-stack/add-a-custom-llm.mdx`),
 * so the shape stays deliberately boring: `npm` + `options.baseURL` + `models`.
 * The credential never lands here — it goes into the engine's auth store keyed
 * by the provider id, the same way cloud-managed providers do it, so a
 * global config remains free of secrets.
 */

export const CUSTOM_PROVIDER_NPM = "@ai-sdk/openai-compatible";
export const CUSTOM_PROVIDER_RESPONSES_NPM = "@ai-sdk/openai";
export type CustomProviderTextProtocol = "chat-completions" | "responses";
export type CustomProviderModelType = "text" | "image" | "video" | "3d" | "audio";
export const TOKENHUB_BASE_URL = "https://tokenhub.tencentmaas.com/v1";
export const TOKENHUB_3D_MODELS = ["hy-3d-3.6-flash", "hy-3d-3.6"] as const;
export const CUSTOM_REASONING_DEPTHS = ["none", "low", "medium", "high", "xhigh", "max", "ultra"] as const;
export type CustomReasoningDepth = (typeof CUSTOM_REASONING_DEPTHS)[number];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export type CustomProviderModel = {
  id: string;
  name: string;
  contextLimit?: number | null;
  outputLimit?: number | null;
  /** Defaults to true; false marks a generation-only model. */
  chat?: boolean;
  textProtocol?: CustomProviderTextProtocol;
  reasoningDepths?: CustomReasoningDepth[];
  mediaGeneration?: MediaGenerationCapabilities;
  imageGeneration?: ImageGenerationCapabilities;
  threeDGeneration?: ThreeDGenerationCapabilities;
  audioGeneration?: AudioGenerationCapabilities;
};

/**
 * The structured editor presents one mutually exclusive model type. Older raw
 * configs may contain mixed capability metadata, so editing resolves those
 * deterministically instead of guessing from the model id.
 */
export const customProviderModelType = (model: Pick<CustomProviderModel, "mediaGeneration" | "imageGeneration" | "threeDGeneration" | "audioGeneration">): CustomProviderModelType =>
  model.audioGeneration !== undefined ? "audio" : model.threeDGeneration ? "3d" : model.mediaGeneration ? "video" : model.imageGeneration ? "image" : "text";

export type CustomProviderInput = {
  providerId: string;
  name: string;
  baseUrl: string;
  /** Credential key consumed by server-side provider adapters. */
  credentialEnv?: string | null;
  models: CustomProviderModel[];
  /** Legacy group-level defaults accepted for migration and programmatic callers. */
  contextLimit?: number | null;
  outputLimit?: number | null;
};

export type ConfiguredLocalProviderSummary = {
  id: string;
  name: string;
};

/**
 * Minimal, secret-free inventory used while the long-lived engine is still
 * applying a freshly written global provider config. The settings list must
 * not make a successfully saved model group disappear just because the
 * runtime projection is one reload behind.
 */
export function configuredLocalProvidersFromConfigContent(
  content: string,
): ConfiguredLocalProviderSummary[] {
  const parsed = parse(content) as Record<string, unknown> | undefined;
  const providers = isRecord(parsed?.provider) ? parsed.provider : {};
  return Object.entries(providers)
    .flatMap(([rawId, value]) => {
      const id = rawId.trim();
      if (!id || !isRecord(value) || isCloudManagedProviderKey(id) || id.toLowerCase() === "jugglework") {
        return [];
      }
      const name = typeof value.name === "string" && value.name.trim()
        ? value.name.trim()
        : id;
      return [{ id, name }];
    })
    .toSorted((left, right) => left.id.localeCompare(right.id));
}

const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const customProviderCredentialEnv = (providerId: string) => {
  const suffix = normalizeCustomProviderId(providerId)
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();
  return suffix ? `CUSTOM_${suffix}_API_KEY` : "CUSTOM_PROVIDER_API_KEY";
};

/** Config-safe id: lowercase, with anything else folded into `-`. */
export const normalizeCustomProviderId = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "");

export const normalizeCustomProviderBaseUrl = (value: string) =>
  value.trim().replace(/\/+$/, "");

function audioEndpoint(value: string) {
  if (!/^https?:\/\/[^/]/i.test(value) || /[\\?#\s{}]|[\p{Cc}]/u.test(value) || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.username || url.password || value.split("/")[2].includes("@")) return null;
  const loopback = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(value);
  return loopback || url.protocol === "https:" ? { loopback, url } : null;
}

export const isLoopbackAudioUrl = (value: string) => audioEndpoint(value.trim())?.loopback === true;
export const usesLocalAudioNoAuth = (models: CustomProviderModel[]) =>
  models.length > 0 && models.every(model => model.audioGeneration?.localNoAuth === true);

export const supportsAudioPresets = (protocol: string, modelID: string) =>
  protocol !== "bailian-cosyvoice" || !modelID.startsWith("cosyvoice-v3.5-");

const needsAdapterCredential = (model: CustomProviderModel) => Boolean(model.mediaGeneration || model.imageGeneration ||
  model.threeDGeneration || (model.audioGeneration && !model.audioGeneration.localNoAuth));

// A provider has one URL and one credential, shared by all of its models.
export function canUseTokenHub(baseUrl: string, originalBaseUrl?: string) {
  return (!originalBaseUrl || normalizeCustomProviderBaseUrl(originalBaseUrl) === TOKENHUB_BASE_URL) &&
    (!baseUrl.trim() || normalizeCustomProviderBaseUrl(baseUrl) === TOKENHUB_BASE_URL);
}

/** Check both scopes before replacing the global block or removing a legacy project block. */
export function hasTokenHubConflict(input: CustomProviderInput, contents: string[], connected: boolean) {
  let existing = false;
  for (const content of contents) {
    const config: unknown = parse(content);
    if (!isRecord(config) || !isRecord(config.provider)) continue;
    for (const [id, provider] of Object.entries(config.provider)) {
      const sameId = id === input.providerId;
      // Distinct ids like foo-bar and foo_bar can share the generated env key.
      const sharesKey = input.credentialEnv && isRecord(provider) && Array.isArray(provider.env) && provider.env.includes(input.credentialEnv);
      if (!sameId && !sharesKey) continue;
      const options = isRecord(provider) ? provider.options : undefined;
      if (!isRecord(options) || typeof options.baseURL !== "string" || normalizeCustomProviderBaseUrl(options.baseURL) !== TOKENHUB_BASE_URL) return true;
      if (sameId) existing = true;
    }
  }
  return connected && !existing;
}

/**
 * One model per line (or comma separated). `id` alone uses the id as the
 * display name; `id = Display Name` sets one. Ids keep their original case and
 * may contain `:` (`qwen3:8b`), so only `=` separates the two halves.
 */
export const parseCustomProviderModels = (raw: string): CustomProviderModel[] => {
  const seen = new Set<string>();
  return raw
    .split(/[\n,]/)
    .flatMap((line) => {
      const entry = line.trim();
      if (!entry) return [];
      const separator = entry.indexOf("=");
      const id = (separator === -1 ? entry : entry.slice(0, separator)).trim();
      const name = separator === -1 ? "" : entry.slice(separator + 1).trim();
      if (!id || seen.has(id)) return [];
      seen.add(id);
      return [{ id, name: name || id } satisfies CustomProviderModel];
    });
};

export const normalizeCustomProviderInput = (
  input: CustomProviderInput,
): CustomProviderInput => {
  const providerId = normalizeCustomProviderId(input.providerId);
  const models = input.models.flatMap<CustomProviderModel>((model) => {
    const id = model.id.trim();
    const mediaGeneration = parseMediaGenerationCapabilities(model.mediaGeneration);
    const imageGeneration = parseImageGenerationCapabilities(model.imageGeneration);
    const threeDGeneration = parseThreeDGenerationCapabilities(model.threeDGeneration);
    if (model.audioGeneration !== undefined) {
      // Keep malformed declarations marked as audio through both normalization passes.
      const audioGeneration = parseAudioGenerationCapabilities(model.audioGeneration);
      return [{ ...model, id, name: model.name.trim() || id, chat: model.chat === true,
        audioGeneration: audioGeneration ?? model.audioGeneration,
      }];
    }
    // Invalid generation metadata must fail validation rather than become chat.
    const chat = model.chat !== false && model.threeDGeneration === undefined;
    return id ? [{
      id,
      name: model.name.trim() || id,
      ...((model.contextLimit ?? input.contextLimit) != null
        ? { contextLimit: model.contextLimit ?? input.contextLimit }
        : {}),
      ...((model.outputLimit ?? input.outputLimit) != null
        ? { outputLimit: model.outputLimit ?? input.outputLimit }
        : {}),
      ...(!chat ? { chat: false } : {}),
      ...(model.textProtocol === "responses" && !threeDGeneration ? { textProtocol: "responses" as const } : {}),
      ...(chat && model.reasoningDepths?.length
        ? { reasoningDepths: CUSTOM_REASONING_DEPTHS.filter((depth) => model.reasoningDepths?.includes(depth)) }
        : {}),
      ...(mediaGeneration ? { mediaGeneration } : {}),
      ...(imageGeneration ? { imageGeneration } : {}),
      ...(threeDGeneration ? { threeDGeneration } : {}),
    }] : [];
  });
  // Don't turn a non-root path (e.g. //) into an allowed official root before validation.
  const official = models.some(model => model.audioGeneration && isOfficialAudioProtocol(model.audioGeneration.protocol));
  return {
    providerId,
    name: input.name.trim() || providerId,
    baseUrl: official && input.baseUrl.trim().endsWith("//") ? input.baseUrl.trim() : normalizeCustomProviderBaseUrl(input.baseUrl),
    credentialEnv:
      input.credentialEnv?.trim() || (models.some(needsAdapterCredential) ? customProviderCredentialEnv(providerId) : null),
    models,
  };
};

/**
 * Validation failures are returned as i18n keys, not sentences: this module is
 * pure and locale-agnostic, so the caller (`t(...)` at the store or the modal)
 * decides the language.
 */
export type CustomProviderValidationKey =
  | "providers.provider_id_required"
  | "providers.custom_id_invalid"
  | "providers.custom_id_reserved"
  | "providers.custom_base_url_required"
  | "providers.custom_base_url_invalid"
  | "providers.custom_3d_tokenhub_required"
  | "providers.custom_audio_invalid"
  | "providers.custom_audio_url_invalid"
  | "providers.custom_audio_official_invalid"
  | "providers.custom_audio_no_presets"
  | "providers.custom_audio_no_auth_invalid"
  | "providers.custom_audio_conflict"
  | "providers.custom_audio_key_required"
  | "providers.custom_credential_env_invalid"
  | "providers.custom_models_required"
  | "providers.custom_model_capability_required"
  | "providers.custom_limits_incomplete"
  | "providers.custom_limits_invalid";

/** Returns the first problem with a normalized input, or null when it is good. */
export const validateCustomProviderInput = (
  input: CustomProviderInput,
): CustomProviderValidationKey | null => {
  if (!input.providerId) {
    return "providers.provider_id_required";
  }
  if (!PROVIDER_ID_PATTERN.test(input.providerId)) {
    return "providers.custom_id_invalid";
  }
  if (isCloudManagedProviderKey(input.providerId)) {
    return "providers.custom_id_reserved";
  }
  if (!input.baseUrl) {
    return "providers.custom_base_url_required";
  }
  if (!/^https?:\/\/\S+$/i.test(input.baseUrl)) {
    return "providers.custom_base_url_invalid";
  }
  if (input.credentialEnv && !ENV_KEY_PATTERN.test(input.credentialEnv)) {
    return "providers.custom_credential_env_invalid";
  }
  if (input.models.length === 0) {
    return "providers.custom_models_required";
  }
  if (input.models.some(model => model.audioGeneration !== undefined)) {
    if (["jugglework", "opencode"].includes(input.providerId)) return "providers.custom_id_reserved";
    if (input.models.some(model => model.audioGeneration &&
        !officialAudioAllowed(model.audioGeneration.protocol, input.baseUrl, model.id))) {
      return "providers.custom_audio_official_invalid";
    }
    const endpoint = audioEndpoint(input.baseUrl);
    if (!endpoint) return "providers.custom_audio_url_invalid";
    if (input.models.some(model => model.audioGeneration?.localNoAuth === true) &&
        (!endpoint.loopback || input.credentialEnv || !usesLocalAudioNoAuth(input.models))) {
      return "providers.custom_audio_no_auth_invalid";
    }
    if (new Set(input.models.map(model => model.id)).size !== input.models.length) return "providers.custom_audio_invalid";
    if (input.models.some(model => model.audioGeneration?.protocol === "voicebox-native") && /\/v1\/*$/i.test(endpoint.url.pathname)) {
      return "providers.custom_audio_url_invalid";
    }
  }
  for (const model of input.models) {
    if (model.audioGeneration !== undefined) {
      if (!model.id.trim() || /[\p{Cc}]|\{(?:env|file):|\$\{|:\/\//u.test(model.id) || model.chat === true ||
          model.mediaGeneration !== undefined || model.imageGeneration !== undefined || model.threeDGeneration !== undefined ||
          model.textProtocol !== undefined || model.reasoningDepths?.length || !parseAudioGenerationCapabilities(model.audioGeneration)) {
        return "providers.custom_audio_invalid";
      }
      if (model.audioGeneration.voices?.length && !supportsAudioPresets(model.audioGeneration.protocol, model.id)) {
        return "providers.custom_audio_no_presets";
      }
    } else if (model.threeDGeneration !== undefined) {
      if (!parseThreeDGenerationCapabilities(model.threeDGeneration)) return "providers.custom_model_capability_required";
      if (input.baseUrl !== TOKENHUB_BASE_URL) return "providers.custom_3d_tokenhub_required";
    } else if (model.chat === false && !model.mediaGeneration && !model.imageGeneration) {
      return "providers.custom_model_capability_required";
    }
    const hasContext = typeof model.contextLimit === "number";
    const hasOutput = typeof model.outputLimit === "number";
    if (hasContext !== hasOutput) return "providers.custom_limits_incomplete";
    if (hasContext && !(model.contextLimit! > 0 && model.outputLimit! > 0)) {
      return "providers.custom_limits_invalid";
    }
  }

  return null;
};

export const buildCustomProviderConfig = (
  input: CustomProviderInput,
): ProviderConfig => {
  if (input.models.some(model => model.audioGeneration !== undefined)) {
    const error = validateCustomProviderInput(input);
    if (error) throw new Error(error);
  }
  const credentialEnv = input.credentialEnv?.trim() ||
    (input.models.some(needsAdapterCredential)
      ? customProviderCredentialEnv(input.providerId)
      : null);
  return {
    npm: CUSTOM_PROVIDER_NPM,
    name: input.name,
    ...(credentialEnv ? { env: [credentialEnv] } : {}),
    options: { baseURL: input.baseUrl },
    models: Object.fromEntries(
      input.models.map((model) => [
        model.id,
        (() => {
          const audioGeneration = parseAudioGenerationCapabilities(model.audioGeneration);
          if (audioGeneration) {
            return {
              name: model.name,
              audioGeneration,
              modalities: {
                input: audioGeneration.modes.includes("voice-clone") ? ["text" as const, "audio" as const] : ["text" as const],
                output: ["audio" as const],
              },
            };
          }
          const threeDGeneration = parseThreeDGenerationCapabilities(model.threeDGeneration);
          if (threeDGeneration) {
            // OpenCode has no native 3D output modality. Keep the adapter data at model level.
            return {
              name: model.name,
              threeDGeneration,
              modalities: {
                input: [
                  ...(threeDGeneration.textTo3D ? ["text" as const] : []),
                  ...(threeDGeneration.imageTo3D ? ["image" as const] : []),
                ],
                output: [],
              },
            };
          }
          const limit = typeof model.contextLimit === "number" && typeof model.outputLimit === "number"
            ? { context: model.contextLimit, output: model.outputLimit }
            : null;
          return {
          name: model.name,
          ...(model.reasoningDepths?.length ? {
            reasoning: true,
            variants: Object.fromEntries(
              model.reasoningDepths.map((depth) => [
                depth,
                depth === "none" ? {} : { reasoningEffort: depth },
              ]),
            ),
          } : {}),
          ...(model.chat !== false && model.textProtocol === "responses"
            ? { provider: { npm: CUSTOM_PROVIDER_RESPONSES_NPM } }
            : {}),
          ...(model.chat === false ? {
            modalities: {
              input: (model.mediaGeneration?.imageToVideo || model.imageGeneration?.imageToImage || model.imageGeneration?.multiImageToImage ? ["text", "image"] : ["text"]) as ("text" | "image")[],
              output: [
                ...(model.mediaGeneration ? ["video"] : []),
                ...(model.imageGeneration ? ["image"] : []),
              ] as ("video" | "image")[],
            },
          } : {}),
          ...(model.mediaGeneration ? { mediaGeneration: model.mediaGeneration } : {}),
          ...(model.imageGeneration ? { imageGeneration: model.imageGeneration } : {}),
          ...(limit ? { limit } : {}),
          };
        })(),
      ]),
    ),
  };
};

/**
 * 将引擎返回的本地模型组转换为编辑表单数据。
 *
 * @param provider 引擎返回的模型组
 * @returns 可安全编辑的数据；非 OpenAI 兼容或模型限制不一致时返回 null
 */
export const customProviderInputFromProvider = (
  provider: {
    id: string;
    name: string;
    env?: string[];
    options: Record<string, unknown>;
    models: Record<string, {
      id: string;
      name: string;
      api?: { npm?: string };
      limit?: { context?: number; output?: number };
      mediaGeneration?: unknown;
      imageGeneration?: unknown;
      threeDGeneration?: unknown;
      audioGeneration?: unknown;
      capabilities?: { output?: { audio?: boolean; text?: boolean } };
      modalities?: { input?: string[]; output?: string[] };
      variants?: Record<string, unknown>;
    }>;
  },
): CustomProviderInput | null => {
  const baseUrl = typeof provider.options?.baseURL === "string"
    ? provider.options.baseURL.trim()
    : "";
  const models = Object.values(provider.models ?? {});
  const capabilities = models.map((model) => parseMediaGenerationCapabilities(model.mediaGeneration));
  const imageCapabilities = models.map((model) => parseImageGenerationCapabilities(model.imageGeneration));
  const threeDCapabilities = models.map((model) => parseThreeDGenerationCapabilities(model.threeDGeneration));
  const audioCapabilities = models.map(model => parseAudioGenerationCapabilities(model.audioGeneration));
  if (models.some((model, index) => {
    const output = model.modalities?.output;
    const projected = model.capabilities?.output;
    if (model.audioGeneration === undefined) {
      return (Array.isArray(output) && output.includes("audio") && !output.includes("text")) ||
        (projected?.audio === true && projected.text !== true);
    }
    return !audioCapabilities[index] || projected?.text === true || model.threeDGeneration !== undefined || model.mediaGeneration !== undefined ||
      model.imageGeneration !== undefined || (output !== undefined && (!Array.isArray(output) || output.some(type => type !== "audio")));
  })) return null;
  const chatModes = models.map((model) => model.audioGeneration === undefined && model.threeDGeneration === undefined &&
    (!Array.isArray(model.modalities?.output) || model.modalities.output.includes("text")));
  if (
    !baseUrl ||
    models.length === 0 ||
    models.some((model) => ![CUSTOM_PROVIDER_NPM, CUSTOM_PROVIDER_RESPONSES_NPM].includes(model.api?.npm ?? ""))
  ) {
    return null;
  }

  if (models.some((model, i) => !audioCapabilities[i] && ((model.limit?.context ?? 0) > 0) !== ((model.limit?.output ?? 0) > 0))) {
    return null;
  }

  const credentialEnv = provider.env?.find((entry) => typeof entry === "string" && entry.trim())?.trim() ||
    (capabilities[0] || threeDCapabilities.some(Boolean) || audioCapabilities.some(audio => audio && !audio.localNoAuth)
      ? customProviderCredentialEnv(provider.id) : undefined);
  const draft: CustomProviderInput = {
    providerId: provider.id,
    name: provider.name,
    baseUrl,
    ...(credentialEnv ? { credentialEnv } : audioCapabilities.some(Boolean) ? { credentialEnv: null } : {}),
    models: models.map((model, index) => audioCapabilities[index] ? {
      id: model.id, name: model.name || model.id, chat: false, audioGeneration: audioCapabilities[index],
    } : ({
      id: model.id,
      name: model.name || model.id,
      ...((model.limit?.context ?? 0) > 0 ? { contextLimit: model.limit!.context! } : {}),
      ...((model.limit?.output ?? 0) > 0 ? { outputLimit: model.limit!.output! } : {}),
      ...(chatModes[index] === false ? { chat: false } : {}),
      ...(chatModes[index] !== false && model.api?.npm === CUSTOM_PROVIDER_RESPONSES_NPM
        ? { textProtocol: "responses" as const }
        : {}),
      ...(chatModes[index] !== false && CUSTOM_REASONING_DEPTHS.some((depth) =>
        Object.prototype.hasOwnProperty.call(model.variants ?? {}, depth),
      )
        ? {
            reasoningDepths: CUSTOM_REASONING_DEPTHS.filter((depth) =>
              Object.prototype.hasOwnProperty.call(model.variants ?? {}, depth),
            ),
          }
        : {}),
      ...(capabilities[index] ? { mediaGeneration: capabilities[index] } : {}),
      ...(imageCapabilities[index] ? { imageGeneration: imageCapabilities[index] } : {}),
      ...(threeDCapabilities[index] ? { threeDGeneration: threeDCapabilities[index] } : {}),
    })),
  };
  return audioCapabilities.some(Boolean) && validateCustomProviderInput(draft) ? null : draft;
};

/**
 * Build an editable provider from raw JSONC. Runtime ProviderList output is a
 * lossy projection and omits custom mediaGeneration metadata.
 */
export function customProviderInputFromConfigContent(
  content: string,
  providerId: string,
  runtimeProvider?: {
    id: string;
    name: string;
    models: Record<string, {
      id: string;
      name: string;
      api?: { npm?: string };
      limit?: { context?: number; output?: number };
      modalities?: { input?: string[]; output?: string[] };
      mediaGeneration?: unknown;
      imageGeneration?: unknown;
      threeDGeneration?: unknown;
      audioGeneration?: unknown;
    }>;
  } | null,
): CustomProviderInput | null {
  const resolved = providerId.trim();
  if (!resolved) return null;
  const parsed = parse(content || "{}") as unknown;
  const root = isRecord(parsed) ? parsed : {};
  const providers = isRecord(root.provider) ? root.provider : {};
  const rawProvider = providers[resolved];
  if (!isRecord(rawProvider)) return null;
  const rawModels = isRecord(rawProvider.models) ? rawProvider.models : {};
  // The editor replaces the entire block. Lock unsupported audio rows rather than
  // deleting future fields, routing overrides or a mixed chat/generation model.
  const hasAudio = hasAudioDeclaration(rawProvider);
  if (hasAudio && !editableAudioProvider(rawProvider)) return null;
  const models = Object.fromEntries(Object.entries(rawModels).flatMap(([modelID, modelRaw]) => {
    if (!isRecord(modelRaw)) return [];
    const runtimeModel = runtimeProvider?.models?.[modelID];
    return [[modelID, {
      ...(hasAudio || runtimeModel?.audioGeneration !== undefined ? {} : runtimeModel),
      ...modelRaw,
      // A stale runtime projection must not resurrect a removed 3D capability.
      threeDGeneration: modelRaw.threeDGeneration,
      audioGeneration: modelRaw.audioGeneration,
      modalities: modelRaw.modalities ?? (hasAudio || runtimeModel?.threeDGeneration || runtimeModel?.audioGeneration ? undefined : runtimeModel?.modalities),
      id: typeof modelRaw.id === "string" && modelRaw.id.trim() ? modelRaw.id : modelID,
      name: typeof modelRaw.name === "string" && modelRaw.name.trim() ? modelRaw.name : modelID,
      api: isRecord(modelRaw.provider)
        ? { npm: typeof modelRaw.provider.npm === "string" ? modelRaw.provider.npm : CUSTOM_PROVIDER_NPM }
        : { npm: CUSTOM_PROVIDER_NPM },
    }]];
  }));
  const draft = customProviderInputFromProvider({
    ...runtimeProvider,
    ...rawProvider,
    id: resolved,
    name: typeof rawProvider.name === "string" && rawProvider.name.trim()
      ? rawProvider.name
      : runtimeProvider?.name ?? resolved,
    options: isRecord(rawProvider.options) ? rawProvider.options : {},
    env: Array.isArray(rawProvider.env) ? rawProvider.env.filter((item): item is string => typeof item === "string") : [],
    models,
  });
  if (hasAudio && draft && !preservesSiblingModels(rawModels, draft)) return null;
  return draft;
}

function hasAudioDeclaration(provider: unknown): boolean {
  return isRecord(provider) && isRecord(provider.models) && Object.values(provider.models).some(model =>
    isRecord(model) && (model.audioGeneration !== undefined || (isRecord(model.modalities) &&
      Array.isArray(model.modalities.output) && model.modalities.output.includes("audio") && !model.modalities.output.includes("text"))));
}

// A sibling can contain nested options the structured editor does not understand.
// Reject lossy edits even when all of its top-level keys look familiar.
function preservesSiblingModels(raw: Record<string, unknown>, draft: CustomProviderInput): boolean {
  const rebuilt = buildCustomProviderConfig(draft).models;
  function retained(before: unknown, after: unknown): boolean {
    if (isRecord(before)) return isRecord(after) && Object.entries(before).every(([key, value]) => retained(value, after[key]));
    return JSON.stringify(before) === JSON.stringify(after);
  }
  return Object.entries(raw).every(([id, model]) => isRecord(model) &&
    (model.audioGeneration !== undefined || retained(model, rebuilt?.[id])));
}

function editableAudioProvider(provider: Record<string, unknown>): boolean {
  if (!isRecord(provider.models) || !isRecord(provider.options) ||
      Object.keys(provider.options).some(key => key !== "baseURL") ||
      Object.keys(provider).some(key => !["name", "env", "options", "models", "npm"].includes(key)) ||
      (provider.npm !== undefined && provider.npm !== CUSTOM_PROVIDER_NPM) ||
      (provider.env !== undefined && (!Array.isArray(provider.env) || provider.env.length > 1 ||
        provider.env.some(key => typeof key !== "string" || !ENV_KEY_PATTERN.test(key))))) return false;
  return Object.entries(provider.models).every(([id, model]) => {
    if (!isRecord(model) || id.trim() !== id || !id) return false;
    if (model.audioGeneration === undefined) return true;
    return Object.keys(model).every(key => ["name", "modalities", "audioGeneration"].includes(key)) &&
      (model.modalities === undefined || (isRecord(model.modalities) &&
        Object.keys(model.modalities).every(key => key === "input" || key === "output") &&
        (model.modalities.input === undefined || (Array.isArray(model.modalities.input) &&
          model.modalities.input.every(type => type === "text" || type === "audio")))));
  });
}

export function validateAudioCredential(
  input: CustomProviderInput, hasKey: boolean, previous?: CustomProviderInput | null,
): CustomProviderValidationKey | null {
  if (!input.models.some(model => model.audioGeneration !== undefined)) return null;
  if (usesLocalAudioNoAuth(input.models)) {
    return hasKey || (previous && !usesLocalAudioNoAuth(previous.models)) ? "providers.custom_audio_no_auth_invalid" : null;
  }
  const canKeep = previous && previous.providerId === input.providerId && !usesLocalAudioNoAuth(previous.models) &&
    normalizeCustomProviderBaseUrl(previous.baseUrl) === input.baseUrl && previous.credentialEnv === input.credentialEnv;
  return hasKey || canKeep ? null : "providers.custom_audio_key_required";
}

/** Check fresh JSONC before replacing a provider or writing either credential store. */
export function validateAudioProviderWrite(input: CustomProviderInput, context: {
  globalRaw: string; projectRaw: string; personal: boolean; knownId: boolean; editing: boolean; hasKey: boolean;
}): CustomProviderValidationKey | null {
  const providers = [context.globalRaw, context.projectRaw].map(raw => {
    const config: unknown = parse(raw);
    return isRecord(config) && isRecord(config.provider) ? config.provider : {};
  });
  const [global, project] = providers;
  const id = input.providerId;
  const existing = global[id];
  const wasAudio = providers.some(scope => hasAudioDeclaration(scope[id]));
  if (!wasAudio && !input.models.some(model => model.audioGeneration !== undefined)) return null;
  const invalid = validateCustomProviderInput(input);
  if (invalid) return invalid;
  const conflict = "providers.custom_audio_conflict";
  if (!context.personal || project[id] !== undefined || (existing === undefined ? context.knownId || context.editing : !context.editing)) return conflict;
  const previous = customProviderInputFromConfigContent(context.globalRaw, id);
  if (existing !== undefined && (!isRecord(existing) || !editableAudioProvider(existing) || !previous ||
      (!wasAudio && isRecord(existing.models) && !preservesSiblingModels(existing.models, previous)) ||
      normalizeCustomProviderBaseUrl(previous.baseUrl) !== input.baseUrl)) return conflict;
  if (input.credentialEnv && (input.credentialEnv !== (previous?.credentialEnv || customProviderCredentialEnv(id)) ||
      providers.some(scope => Object.entries(scope).some(([other, provider]) => other !== id && isRecord(provider) &&
        Array.isArray(provider.env) && provider.env.includes(input.credentialEnv))))) return conflict;
  return validateAudioCredential(input, context.hasKey, previous);
}

export function customProviderCredentialEnvEntry(
  input: Pick<CustomProviderInput, "credentialEnv">,
  apiKey: string,
): { key: string; value: string } | null {
  const key = input.credentialEnv?.trim() ?? "";
  const value = apiKey.trim();
  return key && value ? { key, value } : null;
}

/**
 * Upsert the provider block in an `opencode.jsonc`. The whole block is
 * replaced on purpose: reconnecting with a new base URL or model list is an
 * edit of the same provider, not a merge with whatever it used to be.
 */
export const formatConfigWithCustomProvider = (
  raw: string,
  providerId: string,
  config: ProviderConfig,
) => {
  const base = raw.trim()
    ? raw
    : '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';
  const edits = modify(base, ["provider", providerId], config, {
    formattingOptions: { insertSpaces: true, tabSize: 2 },
  });
  const updated = applyEdits(base, edits);
  return updated.endsWith("\n") ? updated : `${updated}\n`;
};

/**
 * Permanently remove a user-declared provider from an OpenCode config. This
 * also clears a matching disabled_providers entry left by Disconnect while
 * preserving unrelated JSONC comments and settings.
 */
export const formatConfigWithoutCustomProvider = (raw: string, providerId: string) => {
  const resolvedProviderId = providerId.trim();
  if (!resolvedProviderId) return raw.endsWith("\n") ? raw : `${raw}\n`;

  let updated = raw.trim()
    ? raw
    : '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';

  const initial = parse(updated) as Record<string, unknown> | undefined;
  const initialProviders = initial?.provider;
  // TIPS: jsonc-parser 删除缺失路径时会抛出 “Can not delete in empty document”。
  // 删除动作必须先确认目标字段存在，目标不存在应当是幂等 no-op。
  if (
    initialProviders &&
    typeof initialProviders === "object" &&
    !Array.isArray(initialProviders) &&
    Object.prototype.hasOwnProperty.call(initialProviders, resolvedProviderId)
  ) {
    updated = applyEdits(
      updated,
      modify(updated, ["provider", resolvedProviderId], undefined, {
        formattingOptions: { insertSpaces: true, tabSize: 2 },
      }),
    );
  }

  const parsedAfterProvider = parse(updated) as Record<string, unknown> | undefined;
  const providers = parsedAfterProvider?.provider;
  if (
    providers &&
    typeof providers === "object" &&
    !Array.isArray(providers) &&
    Object.keys(providers).length === 0
  ) {
    updated = applyEdits(
      updated,
      modify(updated, ["provider"], undefined, {
        formattingOptions: { insertSpaces: true, tabSize: 2 },
      }),
    );
  }

  const parsed = parse(updated) as Record<string, unknown> | undefined;
  const existingDisabledProviders = Array.isArray(parsed?.disabled_providers)
    ? parsed.disabled_providers
    : [];
  const disabledProviders = existingDisabledProviders.length
    ? existingDisabledProviders.filter(
        (entry): entry is string =>
          typeof entry === "string" && entry.trim() !== resolvedProviderId,
      )
    : [];
  if (existingDisabledProviders.some((entry) => typeof entry === "string" && entry.trim() === resolvedProviderId)) {
    updated = applyEdits(
      updated,
      modify(
        updated,
        ["disabled_providers"],
        disabledProviders.length ? disabledProviders : undefined,
        { formattingOptions: { insertSpaces: true, tabSize: 2 } },
      ),
    );
  }

  return updated.endsWith("\n") ? updated : `${updated}\n`;
};
