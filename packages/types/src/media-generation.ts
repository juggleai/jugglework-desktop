export const VIDEO_GENERATION_MODES = ["text-to-video", "image-to-video"] as const

export type VideoGenerationMode = (typeof VIDEO_GENERATION_MODES)[number]
export const IMAGE_GENERATION_MODES = ["text-to-image", "image-to-image", "multi-image-to-image"] as const
export type ImageGenerationMode = (typeof IMAGE_GENERATION_MODES)[number]
export const VIDEO_API_PROTOCOLS = ["openai", "volcengine-ark-v3"] as const
export type VideoApiProtocol = (typeof VIDEO_API_PROTOCOLS)[number]
export const VIDEO_RESOLUTION_PRESETS = ["480p", "720p", "1080p", "4k"] as const
export type VideoResolutionPreset = (typeof VIDEO_RESOLUTION_PRESETS)[number]

export type MediaImageInputCapabilities = {
  mimeTypes: string[]
  maxBytes?: number
  maxCount?: number
}

export type MediaVideoOutputCapabilities = {
  mimeTypes: string[]
  maxDurationSeconds?: number
  resolutions?: VideoResolutionPreset[]
}

export type MediaGenerationCapabilities = {
  protocol?: VideoApiProtocol
  textToVideo?: boolean
  imageToVideo?: boolean
  asyncJob?: boolean
  inputImage?: MediaImageInputCapabilities
  outputVideo?: MediaVideoOutputCapabilities
}

export type ImageGenerationCapabilities = {
  protocol?: "openai"
  textToImage?: boolean
  imageToImage?: boolean
  multiImageToImage?: boolean
  inputImage?: MediaImageInputCapabilities
  outputImage?: { mimeTypes: string[] }
}

export type ThreeDGenerationCapabilities = {
  protocol: "tencent-tokenhub-3d"
  textTo3D?: boolean
  imageTo3D?: boolean
}

export const AUDIO_API_PROTOCOLS = [
  "openai-speech", "voicebox-native", "qwen3-voice-design", "voxcpm2-design", "bailian-cosyvoice", "minimax-speech",
] as const
export type AudioApiProtocol = (typeof AUDIO_API_PROTOCOLS)[number]
export const AUDIO_GENERATION_MODES = ["text-to-speech", "voice-clone", "voice-design"] as const
export type AudioGenerationMode = (typeof AUDIO_GENERATION_MODES)[number]
export const AUDIO_FORMATS = ["mp3", "wav"] as const
export type AudioGenerationCapabilities = {
  version: 1
  protocol: AudioApiProtocol
  modes: AudioGenerationMode[]
  formats: (typeof AUDIO_FORMATS)[number][]
  voices?: string[]
  synthesisModelID?: string
  localNoAuth?: boolean
}

export const AUDIO_PROTOCOL_MODES: Record<AudioApiProtocol, readonly AudioGenerationMode[]> = {
  "openai-speech": ["text-to-speech"],
  "voicebox-native": ["text-to-speech", "voice-clone"],
  "qwen3-voice-design": ["text-to-speech", "voice-design"],
  "voxcpm2-design": ["text-to-speech", "voice-design"],
  "bailian-cosyvoice": AUDIO_GENERATION_MODES,
  "minimax-speech": AUDIO_GENERATION_MODES,
}

export const OFFICIAL_AUDIO_MODELS = {
  "bailian-cosyvoice": ["cosyvoice-v3-flash", "cosyvoice-v3-plus", "cosyvoice-v3.5-flash", "cosyvoice-v3.5-plus"],
  "minimax-speech": ["speech-2.8-hd", "speech-2.8-turbo", "speech-2.6-hd", "speech-2.6-turbo"],
} as const

export function isOfficialAudioProtocol(protocol: string): protocol is keyof typeof OFFICIAL_AUDIO_MODELS {
  return protocol === "bailian-cosyvoice" || protocol === "minimax-speech"
}

export function officialAudioAllowed(protocol: string, baseURL: string, modelID: string): boolean {
  if (!isOfficialAudioProtocol(protocol)) return true
  if (!OFFICIAL_AUDIO_MODELS[protocol].some(id => id === modelID)) return false
  // Check the literal root before URL normalization can hide :443, empty credentials or dot segments.
  const host = /^https:\/\/([a-z0-9.-]+)\/?$/i.exec(baseURL)?.[1].toLowerCase()
  if (!host) return false
  if (protocol === "minimax-speech") return ["api.minimax.cn", "api.minimaxi.com", "api.minimax.io"].includes(host)
  return host === "dashscope.aliyuncs.com" ||
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cn-beijing\.maas\.aliyuncs\.com$/.test(host)
}

export type NormalizedModelCapabilities = {
  attachment?: boolean
  modalities?: { input: string[]; output: string[] }
  mediaGeneration?: MediaGenerationCapabilities
  imageGeneration?: ImageGenerationCapabilities
  threeDGeneration?: ThreeDGenerationCapabilities
  audioGeneration?: AudioGenerationCapabilities
}

export type VideoModelRef = { providerID: string; modelID: string }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const positiveNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined

const stringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean))]
    : []

export function parseMediaGenerationCapabilities(value: unknown): MediaGenerationCapabilities | undefined {
  if (!isRecord(value)) return undefined
  const textToVideo = value.textToVideo === true
  const imageToVideo = value.imageToVideo === true
  if (!textToVideo && !imageToVideo) return undefined

  const input = isRecord(value.inputImage) ? value.inputImage : null
  const inputMimeTypes = stringList(input?.mimeTypes)
  const output = isRecord(value.outputVideo) ? value.outputVideo : null
  const outputMimeTypes = stringList(output?.mimeTypes)
  const maxBytes = positiveNumber(input?.maxBytes)
  const maxCount = positiveNumber(input?.maxCount)
  const maxDurationSeconds = positiveNumber(output?.maxDurationSeconds)
  const resolutions = stringList(output?.resolutions).filter((value): value is VideoResolutionPreset =>
    VIDEO_RESOLUTION_PRESETS.includes(value as VideoResolutionPreset),
  )

  return {
    ...(VIDEO_API_PROTOCOLS.includes(value.protocol as VideoApiProtocol)
      ? { protocol: value.protocol as VideoApiProtocol }
      : {}),
    ...(textToVideo ? { textToVideo: true } : {}),
    ...(imageToVideo ? { imageToVideo: true } : {}),
    ...(value.asyncJob === true ? { asyncJob: true } : {}),
    ...(input && inputMimeTypes.length > 0 ? {
      inputImage: {
        mimeTypes: inputMimeTypes,
        ...(maxBytes ? { maxBytes } : {}),
        ...(maxCount ? { maxCount } : {}),
      },
    } : {}),
    ...(output && outputMimeTypes.length > 0 ? {
      outputVideo: {
        mimeTypes: outputMimeTypes,
        ...(maxDurationSeconds ? { maxDurationSeconds } : {}),
        ...(resolutions.length > 0 ? { resolutions } : {}),
      },
    } : {}),
  }
}

export function parseImageGenerationCapabilities(value: unknown): ImageGenerationCapabilities | undefined {
  if (!isRecord(value)) return undefined
  const textToImage = value.textToImage === true
  const imageToImage = value.imageToImage === true
  const multiImageToImage = value.multiImageToImage === true
  if (!textToImage && !imageToImage && !multiImageToImage) return undefined
  const input = isRecord(value.inputImage) ? value.inputImage : null
  const output = isRecord(value.outputImage) ? value.outputImage : null
  const inputMimeTypes = stringList(input?.mimeTypes)
  const outputMimeTypes = stringList(output?.mimeTypes)
  const maxBytes = positiveNumber(input?.maxBytes)
  const maxCount = positiveNumber(input?.maxCount)
  return {
    ...(value.protocol === "openai" ? { protocol: "openai" as const } : {}),
    ...(textToImage ? { textToImage: true } : {}),
    ...(imageToImage ? { imageToImage: true } : {}),
    ...(multiImageToImage ? { multiImageToImage: true } : {}),
    ...(inputMimeTypes.length ? { inputImage: { mimeTypes: inputMimeTypes, ...(maxBytes ? { maxBytes } : {}), ...(maxCount ? { maxCount } : {}) } } : {}),
    ...(outputMimeTypes.length ? { outputImage: { mimeTypes: outputMimeTypes } } : {}),
  }
}

export function parseThreeDGenerationCapabilities(value: unknown): ThreeDGenerationCapabilities | undefined {
  if (!isRecord(value) || value.protocol !== "tencent-tokenhub-3d") return undefined
  if (value.textTo3D !== true && value.imageTo3D !== true) return undefined
  return {
    protocol: value.protocol,
    ...(value.textTo3D === true ? { textTo3D: true } : {}),
    ...(value.imageTo3D === true ? { imageTo3D: true } : {}),
  }
}

const audioFields = new Set(["version", "protocol", "modes", "formats", "voices", "synthesisModelID", "localNoAuth"])
const audioId = (id: unknown): id is string => typeof id === "string" && !!id.trim() &&
  !/[\p{Cc}]|\{(?:env|file):|\$\{|:\/\//u.test(id)

/** Explicit declarations only. URL/credential eligibility belongs to the provider, not this block. */
export function parseAudioGenerationCapabilities(value: unknown): AudioGenerationCapabilities | undefined {
  if (!isRecord(value) || value.version !== 1 || Object.keys(value).some(key => !audioFields.has(key))) return undefined
  const { protocol, modes, formats, voices, synthesisModelID, localNoAuth } = value
  if (typeof protocol !== "string" || !AUDIO_API_PROTOCOLS.includes(protocol as AudioApiProtocol)) return undefined
  const allowed = AUDIO_PROTOCOL_MODES[protocol as AudioApiProtocol]
  if (!Array.isArray(modes) || !modes.length || !modes.every(mode => allowed.includes(mode)) ||
      !Array.isArray(formats) || !formats.length || !formats.every(format => AUDIO_FORMATS.includes(format))) return undefined
  if (voices !== undefined && (!Array.isArray(voices) || !voices.every(id => audioId(id) && !/[,，]/.test(id)))) return undefined
  if (isOfficialAudioProtocol(protocol) &&
      (!modes.includes("text-to-speech") || synthesisModelID !== undefined || localNoAuth === true)) return undefined
  if (synthesisModelID !== undefined && (!modes.includes("voice-design") || !audioId(synthesisModelID))) return undefined
  if (localNoAuth !== undefined && typeof localNoAuth !== "boolean") return undefined
  return {
    version: 1, protocol: protocol as AudioApiProtocol,
    modes: [...new Set(modes)], formats: [...new Set(formats)],
    ...(voices !== undefined ? { voices: stringList(voices) } : {}),
    ...(synthesisModelID !== undefined ? { synthesisModelID: synthesisModelID.trim() } : {}),
    ...(localNoAuth !== undefined ? { localNoAuth } : {}),
  }
}

export function supportsAudioMode(capabilities: AudioGenerationCapabilities | undefined, mode: AudioGenerationMode): boolean {
  return capabilities?.modes.includes(mode) === true
}

export function parseNormalizedModelCapabilities(value: unknown): NormalizedModelCapabilities | undefined {
  if (!isRecord(value)) return undefined
  const modalities = isRecord(value.modalities) ? value.modalities : null
  const input = stringList(modalities?.input)
  const output = stringList(modalities?.output)
  const mediaGeneration = parseMediaGenerationCapabilities(value.mediaGeneration)
  const imageGeneration = parseImageGenerationCapabilities(value.imageGeneration)
  const threeDGeneration = parseThreeDGenerationCapabilities(value.threeDGeneration)
  const audioGeneration = parseAudioGenerationCapabilities(value.audioGeneration)
  if (value.attachment !== true && input.length === 0 && output.length === 0 && !mediaGeneration && !imageGeneration && !threeDGeneration && !audioGeneration) return undefined
  return {
    ...(value.attachment === true ? { attachment: true } : {}),
    ...(input.length > 0 || output.length > 0 ? { modalities: { input, output } } : {}),
    ...(mediaGeneration ? { mediaGeneration } : {}),
    ...(imageGeneration ? { imageGeneration } : {}),
    ...(threeDGeneration ? { threeDGeneration } : {}),
    ...(audioGeneration ? { audioGeneration } : {}),
  }
}

export function isChatSelectableProviderModel(model: unknown): boolean {
  if (!isRecord(model)) return true;
  // Even an unknown version or malformed audio block must not fall back to chat.
  if (model.audioGeneration !== undefined || (isRecord(model.capabilities) && model.capabilities.audioGeneration !== undefined)) return false;
  if (parseThreeDGenerationCapabilities(model.threeDGeneration)) return false;
  // OpenCode may project a generation-only model without the custom metadata.
  if (isRecord(model.modalities) && Array.isArray(model.modalities.output) && model.modalities.output.length === 0) return false;
  if (isRecord(model.capabilities) && isRecord(model.capabilities.output)) {
    const output = model.capabilities.output;
    if (output.text === false && !Object.values(output).includes(true)) return false;
    if ((output.video === true || output.image === true || output.audio === true) && output.text !== true) return false;
  }
  const output = parseNormalizedModelCapabilities(model)?.modalities?.output ?? [];
  return !((output.includes("video") || output.includes("image") || output.includes("audio")) && !output.includes("text"));
}

export function supportsVideoGenerationMode(capabilities: MediaGenerationCapabilities | undefined, mode: VideoGenerationMode): boolean {
  return mode === "image-to-video" ? capabilities?.imageToVideo === true : capabilities?.textToVideo === true
}

export function supportsImageGenerationMode(capabilities: ImageGenerationCapabilities | undefined, mode: ImageGenerationMode): boolean {
  if (mode === "text-to-image") return capabilities?.textToImage === true
  if (mode === "image-to-image") return capabilities?.imageToImage === true
  return capabilities?.multiImageToImage === true
}

/** Public turn data only. References are ordered workspace paths with pinned content. */
export type SessionImageRequest = {
  clientRequestId: string
  messageId: string
  prompt: string
  model: VideoModelRef
  aspectRatio: "auto" | "1:1" | "3:2" | "2:3"
  style: "auto" | "photographic" | "illustration" | "anime" | "3d"
  references: { path: string; digest: string }[]
}
export type SessionImageTurn = {
  id: string
  origin: "composer" | "agent"
  request: SessionImageRequest
  mode: ImageGenerationMode
  status: "running" | "completed" | "failed" | "submission_unknown"
  phase: string
  size?: string
  artifact?: { path: string; mimeType: string; bytes: number; digest?: string }
  error?: { code: string; message: string }
}
