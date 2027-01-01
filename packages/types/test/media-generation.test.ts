import assert from "node:assert/strict"
import test from "node:test"

import {
  isChatSelectableProviderModel,
  parseImageGenerationCapabilities,
  parseMediaGenerationCapabilities,
  parseNormalizedModelCapabilities,
  parseThreeDGenerationCapabilities,
  supportsVideoGenerationMode,
} from "../src/media-generation.ts"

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
  ]) assert.equal(isChatSelectableProviderModel(model), false)
  for (const model of [
    { capabilities: { output: { video: true, text: true } } },
    { modalities: { output: ["video", "text"] } },
    { name: "ordinary chat" },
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
