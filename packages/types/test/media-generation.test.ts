import assert from "node:assert/strict"
import test from "node:test"

import {
  isChatSelectableProviderModel,
  officialAudioAllowed,
  parseAudioGenerationCapabilities,
  supportsAudioMode,
  parseImageGenerationCapabilities,
  parseMediaGenerationCapabilities,
  parseNormalizedModelCapabilities,
  parseThreeDGenerationCapabilities,
  supportsVideoGenerationMode,
} from "../src/media-generation.ts"

const speech = { version: 1, protocol: "openai-speech", modes: ["text-to-speech"], formats: ["wav"] }

test("audio capabilities require a supported explicit protocol, mode and format", () => {
  for (const patch of [
    { version: 2 }, { protocol: "unknown" }, { protocol: "constructor" }, { modes: [] }, { modes: ["voice-clone"] },
    { protocol: "voicebox-native", modes: ["text-to-speech", "voice-design"] },
    { protocol: "voxcpm2-design", modes: ["voice-clone"] }, { formats: [] }, { formats: ["wav", "ogg"] },
    { voices: [1] }, { voices: ["  "] }, { voices: ["hello\nworld"] }, { localNoAuth: "true" },
    { synthesisModelID: "base" }, { url: "https://example.org" },
  ]) {
    const audioGeneration = { ...speech, ...patch }
    assert.equal(parseAudioGenerationCapabilities(audioGeneration), undefined)
    assert.equal(isChatSelectableProviderModel({ audioGeneration, modalities: { output: ["text"] } }), false)
  }
  assert.deepEqual(parseAudioGenerationCapabilities({ ...speech, modes: [...speech.modes, ...speech.modes],
    formats: ["wav", "mp3", "wav"], voices: [" A ", "B", "A"] }), { ...speech, formats: ["wav", "mp3"], voices: ["A", "B"] })
  assert.equal(parseNormalizedModelCapabilities({ modalities: { output: ["audio"] } })?.audioGeneration, undefined)
})

test("audio protocols support speech alone and explicitly opted-in native modes", () => {
  for (const protocol of ["voicebox-native", "qwen3-voice-design", "voxcpm2-design"]) {
    assert.deepEqual(parseAudioGenerationCapabilities({ ...speech, protocol }), { ...speech, protocol })
    const mode = protocol === "voicebox-native" ? "voice-clone" : "voice-design"
    const audioGeneration = { ...speech, protocol, modes: ["text-to-speech", mode], localNoAuth: true }
    assert.deepEqual(parseNormalizedModelCapabilities({ audioGeneration }), { audioGeneration })
    assert.equal(supportsAudioMode(parseAudioGenerationCapabilities(audioGeneration), mode), true)
    if (mode === "voice-design") {
      const reusable = { ...audioGeneration, synthesisModelID: "synthesis/base" }
      assert.deepEqual(parseAudioGenerationCapabilities(reusable), reusable)
      assert.equal(parseAudioGenerationCapabilities({ ...reusable, synthesisModelID: " " }), undefined)
    }
  }
})

test("official audio uses one authenticated model and always includes speech", () => {
  for (const protocol of ["bailian-cosyvoice", "minimax-speech"]) {
    const row = { ...speech, protocol, formats: ["wav", "mp3"], modes: ["text-to-speech", "voice-design", "voice-clone"] }
    for (const valid of [{ ...speech, protocol }, row, { ...row, modes: ["voice-clone", "text-to-speech"], localNoAuth: false }]) {
      assert.deepEqual(parseAudioGenerationCapabilities(valid), valid)
    }
    for (const patch of [{ modes: ["voice-design"] }, { modes: ["voice-clone"] }, { modes: ["voice-design", "voice-clone"] },
      { synthesisModelID: "another" }, { synthesisModelID: "" }, { localNoAuth: true }, { formats: ["ogg"] }]) {
      assert.equal(parseAudioGenerationCapabilities({ ...row, ...patch }), undefined)
    }
  }
})

test("official audio only accepts matching model IDs and literal HTTPS roots", () => {
  const bailian = "bailian-cosyvoice"
  const minimax = "minimax-speech"
  for (const [protocol, hosts, models] of [
    [bailian, ["dashscope.aliyuncs.com", "ws-123.cn-beijing.maas.aliyuncs.com"],
      ["cosyvoice-v3-flash", "cosyvoice-v3-plus", "cosyvoice-v3.5-flash", "cosyvoice-v3.5-plus"]],
    [minimax, ["api.minimax.cn", "api.minimaxi.com", "api.minimax.io"],
      ["speech-2.8-hd", "speech-2.8-turbo", "speech-2.6-hd", "speech-2.6-turbo"]],
  ] as const) {
    const other = protocol === minimax ? bailian : minimax
    for (const host of hosts) {
      const root = `https://${host}`
      for (const id of models) {
        assert.ok(officialAudioAllowed(protocol, root, id))
        assert.ok(officialAudioAllowed(protocol, `${root}/`, id))
        assert.ok(!officialAudioAllowed(other, root, id))
      }
      const id = models[0]
      for (const url of [`http://${host}`, `https://user:pass@${host}`, `https://@${host}`, `https://sub.${host}`,
        `https://%61${host.slice(1)}`, `${root}.invalid`, `${root}.`, `${root}:443`, `${root}:8443`, `${root}:`,
        `${root}/v1`, `${root}//`, `${root}/..`, `${root}/%2e`, `${root}\\`, `${root}?`, `${root}?q=1`, `${root}#`, `${root}\n`]) {
        assert.equal(officialAudioAllowed(protocol, url, id), false, url)
      }
      for (const invalid of [id.toUpperCase(), `${id}-extra`, "cosyvoice-v3x5-plus", "speech-2x8-hd", ""]) {
        assert.ok(!officialAudioAllowed(protocol, root, invalid))
      }
    }
  }
  for (const label of ["", "-ws", "ws-", "a_b", "a.b", "a".repeat(64)]) {
    assert.ok(!officialAudioAllowed(bailian, `https://${label}.cn-beijing.maas.aliyuncs.com`, "cosyvoice-v3-plus"))
  }
  assert.ok(!officialAudioAllowed(bailian, "https://api.minimax.cn", "cosyvoice-v3-plus"))
  assert.ok(!officialAudioAllowed(minimax, "https://dashscope.aliyuncs.com", "speech-2.8-hd"))
  assert.ok(officialAudioAllowed("openai-speech", "http://localhost:8000/v1", "custom"))
  assert.ok(officialAudioAllowed("unknown", "", ""))
})

test("requires the TokenHub protocol and at least one explicit 3D capability", () => {
  const protocol = "tencent-tokenhub-3d"
  for (const invalid of [null, [], {}, { textTo3D: true }, { protocol: "openai", imageTo3D: true },
    { protocol, textTo3D: false, imageTo3D: false }, { protocol, imageTo3D: "true", textTo3D: 1 }]) {
    assert.equal(parseThreeDGenerationCapabilities(invalid), undefined)
  }
  for (const modes of [{ textTo3D: true }, { imageTo3D: true }, { textTo3D: true, imageTo3D: true }]) {
    const threeDGeneration = { protocol, ...modes }
    assert.deepEqual(parseThreeDGenerationCapabilities({ ...threeDGeneration, extra: "ignored" }), threeDGeneration)
    assert.deepEqual(parseNormalizedModelCapabilities({ threeDGeneration }), { threeDGeneration })
    assert.equal(isChatSelectableProviderModel({ threeDGeneration, modalities: { output: ["text"] } }), false)
  }
  assert.equal(isChatSelectableProviderModel({ id: "hy-3d-3.6-flash" }), true)
})

test("chat selection excludes output-only media in both provider model shapes", () => {
  for (const model of [
    { capabilities: { output: { image: true, text: false } } },
    { capabilities: { output: { video: true } } },
    { modalities: { output: ["video"] } },
    { modalities: { output: ["image"] } },
    { modalities: { output: ["audio"] } },
    { capabilities: { output: { audio: true } } },
    { audioGeneration: speech }, { audioGeneration: null },
  ]) assert.equal(isChatSelectableProviderModel(model), false)
  for (const model of [
    { capabilities: { output: { video: true, text: true } } },
    { modalities: { output: ["video", "text"] } },
    { name: "ordinary chat" },
    { modalities: { input: ["audio"], output: ["text"] } },
    { capabilities: { output: { audio: true, text: true } } },
  ]) assert.equal(isChatSelectableProviderModel(model), true)
})

test("normalizes explicit image generation modes", () => {
  assert.deepEqual(parseImageGenerationCapabilities({
    protocol: "openai",
    textToImage: true,
    imageToImage: true,
    multiImageToImage: true,
    inputImage: { mimeTypes: ["image/png"], maxBytes: 1000, maxCount: 16 },
    outputImage: { mimeTypes: ["image/png"] },
  }), {
    protocol: "openai",
    textToImage: true,
    imageToImage: true,
    multiImageToImage: true,
    inputImage: { mimeTypes: ["image/png"], maxBytes: 1000, maxCount: 16 },
    outputImage: { mimeTypes: ["image/png"] },
  })
})

test("normalizes explicit text and image video capabilities", () => {
  const capabilities = parseMediaGenerationCapabilities({
    protocol: "volcengine-ark-v3",
    textToVideo: true,
    imageToVideo: true,
    asyncJob: true,
    inputImage: { mimeTypes: ["image/png", "image/png", ""], maxBytes: 8_000_000, maxCount: 1 },
    outputVideo: { mimeTypes: ["video/mp4"], maxDurationSeconds: 10, resolutions: ["720p", "720p", "invalid"] },
  })

  assert.deepEqual(capabilities, {
    protocol: "volcengine-ark-v3",
    textToVideo: true,
    imageToVideo: true,
    asyncJob: true,
    inputImage: { mimeTypes: ["image/png"], maxBytes: 8_000_000, maxCount: 1 },
    outputVideo: { mimeTypes: ["video/mp4"], maxDurationSeconds: 10, resolutions: ["720p"] },
  })
  assert.equal(supportsVideoGenerationMode(capabilities, "text-to-video"), true)
  assert.equal(supportsVideoGenerationMode(capabilities, "image-to-video"), true)
})

test("does not infer generation capability from video output modality", () => {
  const capabilities = parseNormalizedModelCapabilities({ modalities: { input: ["text"], output: ["video"] } })
  assert.deepEqual(capabilities, { modalities: { input: ["text"], output: ["video"] } })
  assert.equal(capabilities?.mediaGeneration, undefined)
})

test("rejects malformed or false-only media capability records", () => {
  assert.equal(parseMediaGenerationCapabilities(null), undefined)
  assert.equal(parseMediaGenerationCapabilities({ textToVideo: false, imageToVideo: false }), undefined)
})

test("drops an unknown video protocol while preserving explicit capability", () => {
  assert.deepEqual(parseMediaGenerationCapabilities({ protocol: "unknown", textToVideo: true }), {
    textToVideo: true,
  })
})

test("built media generation runtime is importable without TypeScript source loading", async () => {
  const runtime = await import("@jugglework/types/media-generation")
  assert.deepEqual(runtime.parseAudioGenerationCapabilities(speech), speech)
  assert.deepEqual(runtime.VIDEO_RESOLUTION_PRESETS, ["480p", "720p", "1080p", "4k"])
  assert.equal(runtime.parseImageGenerationCapabilities({ textToImage: true })?.textToImage, true)
  assert.equal(runtime.parseThreeDGenerationCapabilities({ protocol: "tencent-tokenhub-3d", imageTo3D: true })?.imageTo3D, true)
})

test("built provider credential runtime is importable without TypeScript source loading", async () => {
  const runtime = await import("@jugglework/types/provider-credentials")
  const owner = { organizationId: "org", cloudProviderId: "lpr-a.b" }
  assert.match(runtime.cloudGatewayMirrorEnvName(owner), /^MCP_GATEWAY_KEY_V2_ORG_/)
  assert.notEqual(runtime.cloudGatewayMirrorEnvName(owner), runtime.cloudGatewayMirrorEnvName({ ...owner, cloudProviderId: "lpr_a_b" }))
  // A shared record can never collide with a legacy workspace-scoped one.
  assert.notEqual(runtime.cloudGatewayMirrorEnvName(owner), runtime.cloudGatewayMirrorEnvName({ ...owner, workspaceId: "ws" }))
})
