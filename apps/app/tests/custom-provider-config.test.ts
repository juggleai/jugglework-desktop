import { describe, expect, test } from "bun:test";
import type { AudioGenerationCapabilities } from "@jugglework/types/media-generation";

import en from "../src/i18n/locales/en";
import zh from "../src/i18n/locales/zh";
import {
  configuredLocalProvidersFromConfigContent,
  buildCustomProviderConfig,
  hasTokenHubConflict,
  TOKENHUB_BASE_URL,
  CUSTOM_PROVIDER_NPM,
  CUSTOM_PROVIDER_RESPONSES_NPM,
  customProviderCredentialEnv,
  customProviderCredentialEnvEntry,
  customProviderModelType,
  customProviderInputFromConfigContent,
  customProviderInputFromProvider,
  formatConfigWithCustomProvider,
  formatConfigWithoutCustomProvider,
  normalizeCustomProviderId,
  normalizeCustomProviderInput,
  parseCustomProviderModels,
  validateCustomProviderInput,
  validateAudioProviderWrite,
  type CustomProviderInput,
} from "../src/react-app/domains/connections/provider-auth/custom-provider-config";

const baseInput = (overrides: Partial<CustomProviderInput> = {}): CustomProviderInput =>
  normalizeCustomProviderInput({
    providerId: "my-relay",
    name: "My Relay",
    baseUrl: "https://api.example.com/v1",
    models: [{ id: "gpt-4o", name: "GPT-4o" }],
    ...overrides,
  });

describe("configured local provider inventory", () => {
  test("keeps saved local groups visible before the engine projection refreshes", () => {
    expect(configuredLocalProvidersFromConfigContent(`{
      // JSONC comments are supported in the user's global config.
      "provider": {
        "z-local": { "name": "Z Local", "options": { "apiKey": "must-not-leak" } },
        "a-local": { "models": { "chat": { "name": "Chat" } } },
        "lpr_managed": { "name": "Organization managed" },
        "jugglework": { "name": "Reserved" }
      }
    }`)).toEqual([
      { id: "a-local", name: "a-local" },
      { id: "z-local", name: "Z Local" },
    ]);
  });
});

describe("custom provider raw config edit source", () => {
  test("keeps video metadata when the runtime provider projection drops it", () => {
    const draft = customProviderInputFromConfigContent(`{
      "provider": {
        "huoshan": {
          "npm": "@ai-sdk/openai-compatible",
          "name": "huoshan",
          "env": ["CUSTOM_HUOSHAN_API_KEY"],
          "options": { "baseURL": "https://ark.cn-beijing.volces.com/api/v3" },
          "models": {
            "doubao-seedance-2-0-260128": {
              "name": "seedance2.0",
              "modalities": { "input": ["text", "image"], "output": ["video"] },
              "mediaGeneration": {
                "protocol": "volcengine-ark-v3",
                "textToVideo": true,
                "imageToVideo": true,
                "outputVideo": { "mimeTypes": ["video/mp4"], "resolutions": ["480p", "720p", "1080p", "4k"] }
              }
            }
          }
        }
      }
    }`, "huoshan", {
      id: "huoshan",
      name: "huoshan",
      models: {
        "doubao-seedance-2-0-260128": {
          id: "doubao-seedance-2-0-260128",
          name: "seedance2.0",
          api: { npm: CUSTOM_PROVIDER_NPM },
        },
      },
    });
    expect(draft?.models[0]).toEqual({
      id: "doubao-seedance-2-0-260128",
      name: "seedance2.0",
      chat: false,
      mediaGeneration: {
        protocol: "volcengine-ark-v3",
        textToVideo: true,
        imageToVideo: true,
        outputVideo: { mimeTypes: ["video/mp4"], resolutions: ["480p", "720p", "1080p", "4k"] },
      },
    });
  });
});

describe("personal audio model configuration", () => {
  const speech: AudioGenerationCapabilities = {
    version: 1, protocol: "openai-speech", modes: ["text-to-speech"], formats: ["wav"], voices: ["preset-1"],
  };
  const audio = (audioGeneration = speech) => ({ id: "tts", name: "Speech", audioGeneration });
  const local = baseInput({ baseUrl: "http://localhost:8000", models: [audio({ ...speech, localNoAuth: true })] });
  const remote = baseInput({ models: [audio(), ...baseInput().models], credentialEnv: "CUSTOM_EXISTING_KEY" });
  const raw = (input: CustomProviderInput) => formatConfigWithCustomProvider("{}", input.providerId, buildCustomProviderConfig(input));
  const create = { globalRaw: "{}", projectRaw: "{}", editing: false, personal: true, knownId: false, hasKey: false };

  test("official speech, design and clone round-trip as one authenticated model", () => {
    for (const [protocol, id, baseUrl] of [
      ["bailian-cosyvoice", "cosyvoice-v3-flash", "https://ws-1.cn-beijing.maas.aliyuncs.com"],
      ["minimax-speech", "speech-2.6-hd", "https://api.minimaxi.com"],
    ] as const) {
      const audioGeneration: AudioGenerationCapabilities = { ...speech, protocol,
        modes: ["text-to-speech", "voice-design", "voice-clone"], formats: ["wav", "mp3"] };
      const row = { ...audio(audioGeneration), id };
      const input = baseInput({ baseUrl: `${baseUrl}/`, models: [row] });
      expect(input.baseUrl).toBe(baseUrl);
      expect(validateAudioProviderWrite(input, create)).toBe("providers.custom_audio_key_required");
      expect(validateAudioProviderWrite(input, { ...create, hasKey: true })).toBeNull();
      expect(buildCustomProviderConfig(input).models).toEqual({
        [id]: { name: row.name, modalities: { input: ["text", "audio"], output: ["audio"] }, audioGeneration },
      });
      expect(customProviderInputFromConfigContent(raw(input), input.providerId)).toEqual(input);
      for (const invalid of [
        ...["https://example.org", `${baseUrl}//`, `${baseUrl}:443`, `${baseUrl}/v1`].map(url => baseInput({ ...input, baseUrl: url })),
        baseInput({ ...input, models: [row, { ...row, id: "wrong" }] }),
        baseInput({ ...input, models: [{ ...row, audioGeneration: { ...audioGeneration, synthesisModelID: id } }] }),
      ]) {
        expect(validateAudioProviderWrite(invalid, { ...create, hasKey: true })).not.toBeNull();
        expect(() => buildCustomProviderConfig(invalid)).toThrow();
      }
    }
  });

  test("Bailian 3.5 rejects preset voices without dropping them during editing", () => {
    for (const id of ["cosyvoice-v3.5-flash", "cosyvoice-v3.5-plus"]) {
      const row = { ...audio({ ...speech, protocol: "bailian-cosyvoice" }), id };
      const invalid = baseInput({ baseUrl: "https://dashscope.aliyuncs.com", models: [row] });
      expect(validateCustomProviderInput(invalid)).toBe("providers.custom_audio_no_presets");
      expect(() => buildCustomProviderConfig(invalid)).toThrow();
      const valid = baseInput({ ...invalid, models: [{ ...row, audioGeneration: { ...row.audioGeneration, voices: undefined } }] });
      const content = raw(valid);
      expect(customProviderInputFromConfigContent(content, valid.providerId)).toEqual(valid);
      expect(customProviderInputFromConfigContent(content.replace(id, "cosyvoice-v3.5-other"), valid.providerId)).toBeNull();
    }
  });

  test("round-trips dedicated and mixed groups from JSONC, ignoring stale runtime capabilities", () => {
    const clone = baseInput({ baseUrl: "https://example.org", models: [audio({ ...speech, protocol: "voicebox-native", modes: ["text-to-speech", "voice-clone"] })] });
    expect(buildCustomProviderConfig(clone).models?.tts?.modalities).toEqual({ input: ["text", "audio"], output: ["audio"] });
    expect(buildCustomProviderConfig(remote).models?.tts?.modalities).toEqual({ input: ["text"], output: ["audio"] });
    expect(buildCustomProviderConfig(remote).env).toEqual(["CUSTOM_EXISTING_KEY"]);
    expect(buildCustomProviderConfig(remote).models?.["gpt-4o"]).toEqual({ name: "GPT-4o" });
    for (const input of [local, remote, clone]) {
      expect(customProviderModelType(input.models[0])).toBe("audio");
      expect(customProviderInputFromConfigContent(raw(input), input.providerId, {
        id: input.providerId, name: "Stale", models: { tts: { id: "tts", name: "Other", modalities: { output: ["text"] },
          mediaGeneration: { textToVideo: true }, limit: { context: 17 } } },
      })).toEqual(input);
    }
    const text = baseInput({ models: [{ id: "tts", name: "Chat" }] });
    expect(customProviderInputFromConfigContent(raw(text), text.providerId, {
      id: text.providerId, name: text.name, models: { tts: { ...audio(), modalities: { output: ["audio"] } } },
    })?.models).toEqual(text.models);
  });

  test("locks unknown or mixed audio declarations instead of reinterpreting them as chat", () => {
    for (const model of [
      { audioGeneration: { ...speech, version: 2 } }, { audioGeneration: { ...speech, extension: true } },
      { audioGeneration: speech, imageGeneration: { textToImage: true } }, { audioGeneration: speech, extra: true },
      { audioGeneration: speech, modalities: { output: ["audio", "text"] } }, { modalities: { output: ["audio"] } },
    ]) {
      const globalRaw = JSON.stringify({ provider: { [remote.providerId]: { options: { baseURL: remote.baseUrl }, models: { tts: model } } } });
      expect(customProviderInputFromConfigContent(globalRaw, remote.providerId)).toBeNull();
      expect(validateAudioProviderWrite(remote, { ...create, editing: true, hasKey: true, globalRaw })).toBe("providers.custom_audio_conflict");
    }
    for (const row of [audio({ ...speech, modes: ["voice-clone"] }), { ...audio(), chat: true }, { ...audio(), imageGeneration: { textToImage: true } }]) {
      const invalid = baseInput({ models: [row] });
      expect(validateCustomProviderInput(invalid)).toBe("providers.custom_audio_invalid");
      expect(() => buildCustomProviderConfig(invalid)).toThrow();
    }
    const config = buildCustomProviderConfig(remote);
    const advanced = JSON.stringify({ provider: { [remote.providerId]: { ...config, models: {
      ...config.models, chat: { provider: { npm: CUSTOM_PROVIDER_RESPONSES_NPM, api: "https://other.example/v1" } },
    } } } });
    expect(customProviderInputFromConfigContent(advanced, remote.providerId)).toBeNull();
  });

  test("keeps the other four model types and their credentials intact when audio is added", () => {
    const previous = baseInput({ baseUrl: TOKENHUB_BASE_URL, models: [
      { id: "chat", name: "Chat", textProtocol: "responses", reasoningDepths: ["medium"] },
      { id: "image", name: "Image", chat: false, imageGeneration: { textToImage: true } },
      { id: "video", name: "Video", chat: false, mediaGeneration: { textToVideo: true } },
      { id: "mesh", name: "Mesh", threeDGeneration: { protocol: "tencent-tokenhub-3d", textTo3D: true } },
    ] });
    const next = baseInput({ ...previous, models: [...previous.models, audio()] });
    expect(validateAudioProviderWrite(next, { ...create, editing: true, globalRaw: raw(previous) })).toBeNull();
    expect(customProviderInputFromConfigContent(raw(next), next.providerId)).toEqual(next);
    expect(buildCustomProviderConfig(next)).toMatchObject(buildCustomProviderConfig(previous));
  });

  test("no-auth is explicit, loopback only, and cannot share a provider with authenticated rows", () => {
    expect(local.credentialEnv).toBeNull();
    expect(buildCustomProviderConfig(local).env).toBeUndefined();
    expect(customProviderCredentialEnvEntry(local, "synthetic")).toBeNull();
    for (const baseUrl of ["http://127.0.0.1:8000/v1", "https://[::1]", "http://localhost"]) {
      expect(validateCustomProviderInput({ ...local, baseUrl })).toBeNull();
    }
    for (const baseUrl of ["http://127.1", "https://example.org", "http://localhost.example.org", "http://localhost@other.org",
      "http://example.org@localhost", "http://localhost?key=test", "http://localhost/#test", "http://0.0.0.0"]) {
      expect(validateCustomProviderInput({ ...local, baseUrl })).not.toBeNull();
    }
    expect(validateCustomProviderInput({ ...remote, baseUrl: "http://example.org" })).toBe("providers.custom_audio_url_invalid");
    expect(validateCustomProviderInput({ ...local, credentialEnv: "OTHER" })).toBe("providers.custom_audio_no_auth_invalid");
    for (const sibling of [{ ...audio(), id: "auth" }, baseInput().models[0]]) {
      expect(validateCustomProviderInput(baseInput({ ...local, models: [...local.models, sibling] }))).toBe("providers.custom_audio_no_auth_invalid");
    }
  });

  test("save checks both scopes, edit intent, endpoint identity and credentials before writing", () => {
    expect(validateAudioProviderWrite(local, create)).toBeNull();
    expect(validateAudioProviderWrite(remote, create)).toBe("providers.custom_audio_conflict");
    const keyed = baseInput({ models: [audio()] });
    expect(validateAudioProviderWrite(keyed, create)).toBe("providers.custom_audio_key_required");
    expect(validateAudioProviderWrite(keyed, { ...create, hasKey: true })).toBeNull();
    const edit = { ...create, editing: true, knownId: true, globalRaw: raw(remote) };
    expect(validateAudioProviderWrite(remote, edit)).toBeNull();
    expect(validateAudioProviderWrite({ ...remote, baseUrl: "https://other.example" }, edit)).toBe("providers.custom_audio_conflict");
    expect(validateAudioProviderWrite(remote, { ...edit, projectRaw: raw({ ...remote, providerId: "other" }) })).toBe("providers.custom_audio_conflict");
    for (const context of [{ hasKey: true }, { knownId: true }, { personal: false }, { projectRaw: raw(local) }, { globalRaw: raw(local) },
      { editing: true, globalRaw: raw({ ...remote, baseUrl: local.baseUrl }) }]) {
      expect(validateAudioProviderWrite(local, { ...create, ...context })).not.toBeNull();
    }
    expect(validateAudioProviderWrite(local, { ...edit, globalRaw: raw(local) })).toBeNull();
  });
});

describe("TokenHub 3D model configuration", () => {
  const threeDGeneration = { protocol: "tencent-tokenhub-3d", imageTo3D: true } as const;
  const model = { id: "mesh", name: "Mesh", threeDGeneration };
  const input = baseInput({ baseUrl: `${TOKENHUB_BASE_URL}/`, models: [...baseInput().models, model] });

  test("round-trips the top-level field and reuses the adapter credential in a mixed provider", () => {
    expect(validateCustomProviderInput(input)).toBeNull();
    expect(input.models[1].chat).toBe(false);
    expect(customProviderModelType(input.models[1])).toBe("3d");
    const config = buildCustomProviderConfig(input);
    expect(config.env).toEqual(["CUSTOM_MY_RELAY_API_KEY"]);
    expect(config.models?.mesh).toEqual({ name: "Mesh", modalities: { input: ["image"], output: [] }, threeDGeneration });
    expect(config.models?.["gpt-4o"]).toEqual({ name: "GPT-4o" });
    const raw = formatConfigWithCustomProvider("{}", input.providerId, config);
    const draft = customProviderInputFromConfigContent(raw, input.providerId, {
      id: input.providerId, name: input.name, models: { mesh: { id: "mesh", name: "Mesh" } },
    });
    expect(draft).toEqual(input);
    expect(customProviderCredentialEnvEntry(draft!, "")).toBeNull();
    const noModalities = customProviderInputFromProvider({
      id: input.providerId, name: input.name, options: { baseURL: TOKENHUB_BASE_URL },
      models: { mesh: { ...model, api: { npm: CUSTOM_PROVIDER_NPM } } },
    });
    expect(noModalities?.models[0]).toEqual({ ...model, chat: false });
  });

  test("rejects disabled modes and non-TokenHub hosts instead of silently enabling chat", () => {
    const invalid = baseInput({ baseUrl: TOKENHUB_BASE_URL, models: [
      { ...model, threeDGeneration: { ...threeDGeneration, imageTo3D: false } },
    ] });
    expect(validateCustomProviderInput(invalid)).toBe("providers.custom_model_capability_required");
    expect(validateCustomProviderInput({ ...input, baseUrl: `${TOKENHUB_BASE_URL}/other` })).toBe("providers.custom_3d_tokenhub_required");
  });

  test("blocks collisions before either scope or a shared credential can be overwritten", () => {
    const existing = formatConfigWithCustomProvider("{}", input.providerId, buildCustomProviderConfig(baseInput()));
    const tokenHub = formatConfigWithCustomProvider("{}", input.providerId, buildCustomProviderConfig(input));
    const otherId = formatConfigWithCustomProvider("{}", "my_relay", buildCustomProviderConfig(baseInput({ credentialEnv: input.credentialEnv })));
    expect(hasTokenHubConflict(input, [existing, "{}"], false)).toBe(true);
    expect(hasTokenHubConflict(input, [tokenHub, existing], true)).toBe(true);
    expect(hasTokenHubConflict(input, [otherId], false)).toBe(true);
    expect(hasTokenHubConflict(input, ["{}"], true)).toBe(true);
    expect(hasTokenHubConflict(input, [tokenHub], true)).toBe(false);
    expect(hasTokenHubConflict(input, ["{}"], false)).toBe(false);
  });
});

describe("normalizeCustomProviderId", () => {
  test("folds a display name into a config-safe key", () => {
    expect(normalizeCustomProviderId("  My Relay 中转 ")).toBe("my-relay");
    expect(normalizeCustomProviderId("Foo//Bar")).toBe("foo-bar");
    expect(normalizeCustomProviderId("--edge--")).toBe("edge");
  });
});

describe("customProviderModelType", () => {
  test("defaults models without generation metadata to text", () => {
    expect(customProviderModelType({})).toBe("text");
  });

  test("recognizes image and video generation models", () => {
    expect(customProviderModelType({ imageGeneration: { textToImage: true } })).toBe("image");
    expect(customProviderModelType({ mediaGeneration: { textToVideo: true } })).toBe("video");
  });

  test("prefers video when a legacy model contains mixed generation metadata", () => {
    expect(customProviderModelType({
      imageGeneration: { textToImage: true },
      mediaGeneration: { textToVideo: true },
    })).toBe("video");
  });
});

describe("parseCustomProviderModels", () => {
  test("reads one model per line and keeps ids with colons", () => {
    expect(parseCustomProviderModels("gpt-4o\n qwen3:8b \n")).toEqual([
      { id: "gpt-4o", name: "gpt-4o" },
      { id: "qwen3:8b", name: "qwen3:8b" },
    ]);
  });

  test("supports `id = Display name` and drops duplicates", () => {
    expect(parseCustomProviderModels("a = Model A, a = again, b")).toEqual([
      { id: "a", name: "Model A" },
      { id: "b", name: "b" },
    ]);
  });
});

describe("normalizeCustomProviderInput", () => {
  test("trims the base URL and falls back to the id for a blank name", () => {
    const input = normalizeCustomProviderInput({
      providerId: " My Relay ",
      name: "   ",
      baseUrl: "https://api.example.com/v1//  ".trim(),
      models: [{ id: " gpt-4o ", name: "  " }],
    });

    expect(input.providerId).toBe("my-relay");
    expect(input.name).toBe("my-relay");
    expect(input.baseUrl).toBe("https://api.example.com/v1");
    expect(input.models).toEqual([{ id: "gpt-4o", name: "gpt-4o" }]);
  });
});

describe("customProviderInputFromProvider", () => {
  test("builds an editable draft from an OpenAI-compatible local model group", () => {
    expect(customProviderInputFromProvider({
      id: "my-relay",
      name: "My Relay",
      options: { baseURL: "https://api.example.com/v1" },
      models: {
        "gpt-4o": {
          id: "gpt-4o",
          name: "GPT-4o",
          api: { npm: "@ai-sdk/openai-compatible" },
          limit: { context: 200000, output: 32000 },
        },
      },
    })).toEqual({
      providerId: "my-relay",
      name: "My Relay",
      baseUrl: "https://api.example.com/v1",
      models: [{ id: "gpt-4o", name: "GPT-4o", contextLimit: 200000, outputLimit: 32000 }],
    });
  });

  test("preserves different per-model limits in the structured editor", () => {
    expect(customProviderInputFromProvider({
      id: "mixed-limits",
      name: "Mixed limits",
      options: { baseURL: "https://api.example.com/v1" },
      models: {
        first: {
          id: "first",
          name: "First",
          api: { npm: "@ai-sdk/openai-compatible" },
          limit: { context: 1000, output: 100 },
        },
        second: {
          id: "second",
          name: "Second",
          api: { npm: "@ai-sdk/openai-compatible" },
          limit: { context: 2000, output: 100 },
        },
      },
    })?.models).toEqual([
      { id: "first", name: "First", contextLimit: 1000, outputLimit: 100 },
      { id: "second", name: "Second", contextLimit: 2000, outputLimit: 100 },
    ]);
  });
});

describe("validateCustomProviderInput", () => {
  test("accepts a complete input", () => {
    expect(validateCustomProviderInput(baseInput())).toBe(null);
  });

  test("rejects ids reserved for cloud-managed providers", () => {
    expect(validateCustomProviderInput(baseInput({ providerId: "lpr_openrouter" }))).toBe(
      "providers.custom_id_reserved",
    );
    expect(validateCustomProviderInput(baseInput({ providerId: "jugglework" }))).toBe(
      "providers.custom_id_reserved",
    );
  });

  test("requires an http(s) base URL and at least one model", () => {
    expect(validateCustomProviderInput(baseInput({ baseUrl: "" }))).toBe(
      "providers.custom_base_url_required",
    );
    expect(validateCustomProviderInput(baseInput({ baseUrl: "api.example.com" }))).toBe(
      "providers.custom_base_url_invalid",
    );
    expect(validateCustomProviderInput(baseInput({ models: [] }))).toBe(
      "providers.custom_models_required",
    );
  });

  test("takes both limits or neither", () => {
    expect(validateCustomProviderInput(baseInput({ contextLimit: 200000 }))).toBe(
      "providers.custom_limits_incomplete",
    );
    expect(
      validateCustomProviderInput(baseInput({ contextLimit: 200000, outputLimit: 32000 })),
    ).toBe(null);
    expect(
      validateCustomProviderInput(baseInput({ contextLimit: Number.NaN, outputLimit: 32000 })),
    ).toBe("providers.custom_limits_invalid");
  });

  test("every validation key resolves to a message in en and zh", () => {
    const keys = [
      "providers.provider_id_required",
      "providers.custom_id_invalid",
      "providers.custom_id_reserved",
      "providers.custom_base_url_required",
      "providers.custom_base_url_invalid",
      "providers.custom_models_required",
      "providers.custom_limits_incomplete",
      "providers.custom_limits_invalid",
    ] as const;

    for (const key of keys) {
      expect((en as Record<string, string>)[key]).toBeString();
      expect((zh as Record<string, string>)[key]).toBeString();
    }
  });

  test("the custom-provider UI strings are translated in both en and zh", () => {
    const customKeys = (locale: Record<string, string>) =>
      Object.keys(locale)
        .filter((key) => key.startsWith("providers.custom_"))
        .sort();

    const enKeys = customKeys(en as Record<string, string>);
    expect(enKeys.length).toBeGreaterThan(0);
    expect(customKeys(zh as Record<string, string>)).toEqual(enKeys);
  });
});

describe("buildCustomProviderConfig", () => {
  test("writes an openai-compatible block with the base URL and no credential", () => {
    const config = buildCustomProviderConfig(baseInput());

    expect(config).toEqual({
      npm: "@ai-sdk/openai-compatible",
      name: "My Relay",
      options: { baseURL: "https://api.example.com/v1" },
      models: { "gpt-4o": { name: "GPT-4o" } },
    });
    expect(JSON.stringify(config)).not.toContain("apiKey");
  });

  test("applies the optional limits to every model", () => {
    const config = buildCustomProviderConfig(
      baseInput({
        models: [
          { id: "a", name: "A" },
          { id: "b", name: "B" },
        ],
        contextLimit: 200000,
        outputLimit: 32000,
      }),
    );

    expect(config.models).toEqual({
      a: { name: "A", limit: { context: 200000, output: 32000 } },
      b: { name: "B", limit: { context: 200000, output: 32000 } },
    });
  });

  test("writes only explicitly selected reasoning effort variants", () => {
    const config = buildCustomProviderConfig(
      baseInput({
        models: [{
          id: "gpt-5.6-sol",
          name: "GPT-5.6 Sol",
          reasoningDepths: ["none", "low", "medium", "high", "xhigh", "max", "ultra"],
        }],
        contextLimit: 1_000_000,
        outputLimit: 120_000,
      }),
    );

    expect(config.models?.["gpt-5.6-sol"]).toEqual({
      name: "GPT-5.6 Sol",
      reasoning: true,
      variants: {
        none: {},
        low: { reasoningEffort: "low" },
        medium: { reasoningEffort: "medium" },
        high: { reasoningEffort: "high" },
        xhigh: { reasoningEffort: "xhigh" },
        max: { reasoningEffort: "max" },
        ultra: { reasoningEffort: "ultra" },
      },
      limit: { context: 1_000_000, output: 120_000 },
    });
  });

  test("writes none as an empty variant rather than reasoningEffort none", () => {
    const config = buildCustomProviderConfig(baseInput({
      models: [{ id: "optional-reasoning", name: "Optional reasoning", reasoningDepths: ["none", "high"] }],
    }));
    expect(config.models?.["optional-reasoning"]?.variants).toEqual({
      none: {},
      high: { reasoningEffort: "high" },
    });
  });

  test("does not infer reasoning support from a GPT model id when none is configured", () => {
    const config = buildCustomProviderConfig(baseInput({
      models: [{ id: "gpt-5.6-sol", name: "GPT-5.6 Sol" }],
    }));
    expect(config.models?.["gpt-5.6-sol"]).toEqual({ name: "GPT-5.6 Sol" });
  });

  test("round-trips supported reasoning depths in canonical order", () => {
    const draft = customProviderInputFromProvider({
      id: "reasoning",
      name: "Reasoning",
      options: { baseURL: "https://api.example.com/v1" },
      models: {
        model: {
          id: "model",
          name: "Model",
          api: { npm: CUSTOM_PROVIDER_NPM },
          variants: {
            ultra: { reasoningEffort: "ultra" },
            none: {},
            low: { reasoningEffort: "low" },
            max: { reasoningEffort: "max" },
          },
        },
      },
    });
    expect(draft?.models[0]?.reasoningDepths).toEqual(["none", "low", "max", "ultra"]);
  });

  test("does not invent reasoning variants for unknown custom models", () => {
    const config = buildCustomProviderConfig(
      baseInput({ models: [{ id: "acme-chat-v2", name: "Acme Chat V2" }] }),
    );

    expect(config.models?.["acme-chat-v2"]).toEqual({ name: "Acme Chat V2" });
  });

  test("preserves explicitly declared video capabilities without model-name inference", () => {
    const config = buildCustomProviderConfig(baseInput({
      models: [{
        id: "acme-motion",
        name: "Acme Motion",
        mediaGeneration: {
          textToVideo: true,
          outputVideo: { mimeTypes: ["video/mp4"], maxDurationSeconds: 8 },
        },
      }],
    }));

    expect(config.models?.["acme-motion"]).toEqual({
      name: "Acme Motion",
      mediaGeneration: {
        textToVideo: true,
        outputVideo: { mimeTypes: ["video/mp4"], maxDurationSeconds: 8 },
      },
    });
    expect(config.env).toEqual(["CUSTOM_MY_RELAY_API_KEY"]);
  });

  test("derives a non-reserved credential environment key for video adapters", () => {
    expect(customProviderCredentialEnv("Acme.video-gateway")).toBe("CUSTOM_ACME_VIDEO_GATEWAY_API_KEY");
  });

  test("builds a trimmed credential mirror only when both key and value exist", () => {
    expect(customProviderCredentialEnvEntry({ credentialEnv: " ACME_VIDEO_KEY " }, " secret ")).toEqual({
      key: "ACME_VIDEO_KEY",
      value: "secret",
    });
    expect(customProviderCredentialEnvEntry({ credentialEnv: "ACME_VIDEO_KEY" }, "  ")).toBeNull();
    expect(customProviderCredentialEnvEntry({ credentialEnv: null }, "secret")).toBeNull();
  });

  test("marks generation-only models as video output instead of chat models", () => {
    const config = buildCustomProviderConfig(baseInput({
      models: [{
        id: "motion-only",
        name: "Motion only",
        chat: false,
        mediaGeneration: { textToVideo: true, outputVideo: { mimeTypes: ["video/mp4"] } },
      }],
    }));
    expect(config.models?.["motion-only"]).toEqual({
      name: "Motion only",
      modalities: { input: ["text"], output: ["video"] },
      mediaGeneration: { textToVideo: true, outputVideo: { mimeTypes: ["video/mp4"] } },
    });
  });

  test("preserves the per-model Volcengine Ark V3 video protocol", () => {
    const config = buildCustomProviderConfig(baseInput({
      models: [{
        id: "seedance",
        name: "Seedance",
        chat: false,
        mediaGeneration: {
          protocol: "volcengine-ark-v3",
          textToVideo: true,
          outputVideo: { mimeTypes: ["video/mp4"] },
        },
      }],
    }));
    expect(config.models?.seedance?.mediaGeneration).toEqual({
      protocol: "volcengine-ark-v3",
      textToVideo: true,
      outputVideo: { mimeTypes: ["video/mp4"] },
    });
    const draft = customProviderInputFromProvider({
      id: "ark", name: "Ark", env: ["ARK_API_KEY"], options: { baseURL: "https://ark.cn-beijing.volces.com/api/v3" },
      models: { seedance: { id: "seedance", name: "Seedance", api: { npm: CUSTOM_PROVIDER_NPM }, modalities: { input: ["text"], output: ["video"] }, mediaGeneration: config.models?.seedance?.mediaGeneration } },
    });
    expect(draft?.models[0]?.mediaGeneration?.protocol).toBe("volcengine-ark-v3");
  });

  test("preserves the declared credential key and video metadata when editing", () => {
    const draft = customProviderInputFromProvider({
      id: "acme-video",
      name: "Acme Video",
      env: ["ACME_VIDEO_KEY"],
      options: { baseURL: "https://video.example.com/v1" },
      models: {
        motion: {
          id: "motion",
          name: "Motion",
          api: { npm: CUSTOM_PROVIDER_NPM },
          mediaGeneration: {
            textToVideo: true,
            imageToVideo: true,
            inputImage: { mimeTypes: ["image/png"], maxBytes: 5_000_000, maxCount: 1 },
            outputVideo: { mimeTypes: ["video/mp4"], maxDurationSeconds: 10, resolutions: ["720p"] },
          },
        },
      },
    });

    expect(draft?.credentialEnv).toBe("ACME_VIDEO_KEY");
    expect(draft?.models[0]?.mediaGeneration).toEqual({
      textToVideo: true,
      imageToVideo: true,
      inputImage: { mimeTypes: ["image/png"], maxBytes: 5_000_000, maxCount: 1 },
      outputVideo: { mimeTypes: ["video/mp4"], maxDurationSeconds: 10, resolutions: ["720p"] },
    });
  });

  test("preserves different capabilities for each model in one provider", () => {
    const draft = customProviderInputFromProvider({
      id: "mixed-video",
      name: "Mixed Video",
      env: ["MIXED_VIDEO_KEY"],
      options: { baseURL: "https://video.example.com/v1" },
      models: {
        t2v: {
          id: "t2v", name: "T2V", api: { npm: CUSTOM_PROVIDER_NPM },
          mediaGeneration: { textToVideo: true },
        },
        i2v: {
          id: "i2v", name: "I2V", api: { npm: CUSTOM_PROVIDER_NPM },
          mediaGeneration: { imageToVideo: true },
        },
      },
    });
    expect(draft?.models).toEqual([
      { id: "t2v", name: "T2V", mediaGeneration: { textToVideo: true } },
      { id: "i2v", name: "I2V", mediaGeneration: { imageToVideo: true } },
    ]);
  });

  test("keeps text and video models independent in one provider config", () => {
    const config = buildCustomProviderConfig(baseInput({
      models: [
        { id: "chat", name: "Chat" },
        {
          id: "motion",
          name: "Motion",
          chat: false,
          mediaGeneration: { textToVideo: true, outputVideo: { mimeTypes: ["video/mp4"] } },
        },
      ],
    }));
    expect(config.models?.chat).toEqual({ name: "Chat" });
    expect(config.models?.motion).toEqual({
      name: "Motion",
      modalities: { input: ["text"], output: ["video"] },
      mediaGeneration: { textToVideo: true, outputVideo: { mimeTypes: ["video/mp4"] } },
    });
  });

  test("stores text-to-image, image-to-image, and multi-image capabilities per model", () => {
    const config = buildCustomProviderConfig(baseInput({
      models: [{
        id: "image-model",
        name: "Image model",
        chat: false,
        imageGeneration: {
          protocol: "openai",
          textToImage: true,
          imageToImage: true,
          multiImageToImage: true,
          inputImage: { mimeTypes: ["image/png", "image/jpeg", "image/webp"], maxBytes: 25_000_000, maxCount: 16 },
          outputImage: { mimeTypes: ["image/png", "image/jpeg", "image/webp"] },
        },
      }],
    }));
    expect(config.models?.["image-model"]).toEqual({
      name: "Image model",
      modalities: { input: ["text", "image"], output: ["image"] },
      imageGeneration: {
        protocol: "openai",
        textToImage: true,
        imageToImage: true,
        multiImageToImage: true,
        inputImage: { mimeTypes: ["image/png", "image/jpeg", "image/webp"], maxBytes: 25_000_000, maxCount: 16 },
        outputImage: { mimeTypes: ["image/png", "image/jpeg", "image/webp"] },
      },
    });
    const draft = customProviderInputFromProvider({
      id: "images", name: "Images", env: ["IMAGES_KEY"], options: { baseURL: "https://api.example.com/v1" },
      models: { "image-model": { id: "image-model", name: "Image model", api: { npm: CUSTOM_PROVIDER_NPM }, ...(config.models?.["image-model"] ?? {}) } },
    });
    expect(draft?.models[0]?.imageGeneration?.multiImageToImage).toBe(true);
  });

  test("writes independent Chat and Responses adapters for text models", () => {
    const config = buildCustomProviderConfig(baseInput({
      models: [
        { id: "chat-model", name: "Chat model", textProtocol: "chat-completions" },
        { id: "response-model", name: "Response model", textProtocol: "responses" },
      ],
    }));
    expect(config.npm).toBe(CUSTOM_PROVIDER_NPM);
    expect(config.models?.["chat-model"]).toEqual({ name: "Chat model" });
    expect(config.models?.["response-model"]).toEqual({
      name: "Response model",
      provider: { npm: CUSTOM_PROVIDER_RESPONSES_NPM },
    });
  });

  test("round-trips model-level Responses adapter without changing Chat siblings", () => {
    const draft = customProviderInputFromProvider({
      id: "mixed-text",
      name: "Mixed text",
      options: { baseURL: "https://api.example.com/v1" },
      models: {
        chat: { id: "chat", name: "Chat", api: { npm: CUSTOM_PROVIDER_NPM } },
        responses: { id: "responses", name: "Responses", api: { npm: CUSTOM_PROVIDER_RESPONSES_NPM } },
      },
    });
    expect(draft?.models).toEqual([
      { id: "chat", name: "Chat" },
      { id: "responses", name: "Responses", textProtocol: "responses" },
    ]);
  });
});

describe("formatConfigWithCustomProvider", () => {
  test("seeds an empty config with the schema and the provider block", () => {
    const raw = formatConfigWithCustomProvider("", "my-relay", buildCustomProviderConfig(baseInput()));
    const parsed = JSON.parse(raw) as Record<string, unknown>;

    expect(parsed.$schema).toBe("https://opencode.ai/config.json");
    expect(parsed.provider).toEqual({
      "my-relay": {
        npm: "@ai-sdk/openai-compatible",
        name: "My Relay",
        options: { baseURL: "https://api.example.com/v1" },
        models: { "gpt-4o": { name: "GPT-4o" } },
      },
    });
    expect(raw.endsWith("\n")).toBe(true);
  });

  test("replaces the same provider on re-add and leaves other providers alone", () => {
    const existing = JSON.stringify(
      {
        provider: {
          other: { npm: "@ai-sdk/openai-compatible", name: "Other" },
          "my-relay": {
            npm: "@ai-sdk/openai-compatible",
            name: "Old",
            options: { baseURL: "https://old.example.com/v1" },
            models: { legacy: { name: "Legacy" } },
          },
        },
      },
      null,
      2,
    );

    const parsed = JSON.parse(
      formatConfigWithCustomProvider("\n" + existing, "my-relay", buildCustomProviderConfig(baseInput())),
    ) as { provider: Record<string, unknown> };

    expect(parsed.provider.other).toEqual({ npm: "@ai-sdk/openai-compatible", name: "Other" });
    expect(parsed.provider["my-relay"]).toEqual({
      npm: "@ai-sdk/openai-compatible",
      name: "My Relay",
      options: { baseURL: "https://api.example.com/v1" },
      models: { "gpt-4o": { name: "GPT-4o" } },
    });
  });
});

describe("formatConfigWithoutCustomProvider", () => {
  test("removes the provider and its disabled entry while preserving unrelated config", () => {
    const existing = `{
  // Keep this workspace setting.
  "theme": "dark",
  "provider": {
    "other": { "name": "Other" },
    "my-relay": { "name": "My Relay" }
  },
  "disabled_providers": ["my-relay", "other-disabled"]
}\n`;

    const updated = formatConfigWithoutCustomProvider(existing, "my-relay");
    const parsed = JSON.parse(updated.replace(/\/\/.*$/gm, "")) as {
      theme: string;
      provider: Record<string, unknown>;
      disabled_providers: string[];
    };

    expect(updated).toContain("// Keep this workspace setting.");
    expect(parsed.theme).toBe("dark");
    expect(parsed.provider).toEqual({ other: { name: "Other" } });
    expect(parsed.disabled_providers).toEqual(["other-disabled"]);
  });

  test("removes empty provider and disabled_providers containers", () => {
    const updated = formatConfigWithoutCustomProvider(
      JSON.stringify({ provider: { relay: { name: "Relay" } }, disabled_providers: ["relay"] }),
      "relay",
    );

    expect(JSON.parse(updated)).toEqual({});
  });

  test("treats a missing provider path as an idempotent no-op", () => {
    expect(JSON.parse(formatConfigWithoutCustomProvider("{}\n", "huoshan1"))).toEqual({});
    expect(JSON.parse(formatConfigWithoutCustomProvider('{"theme":"dark"}\n', "huoshan1"))).toEqual({ theme: "dark" });
    expect(JSON.parse(formatConfigWithoutCustomProvider('{"provider":{"other":{"name":"Other"}}}\n', "huoshan1"))).toEqual({
      provider: { other: { name: "Other" } },
    });
  });

  test("removes a disabled entry even when the provider block is absent", () => {
    const updated = formatConfigWithoutCustomProvider(
      JSON.stringify({ disabled_providers: ["huoshan1", "other"] }),
      "huoshan1",
    );
    expect(JSON.parse(updated)).toEqual({ disabled_providers: ["other"] });
  });
});
