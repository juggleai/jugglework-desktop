import type { JuggleWorkServerClient } from '@/app/lib/jugglework-server'
import { parseComposerImageModels } from '../session/surface/composer/image-generation'

const maxUrlBytes = 8 * 1024 * 1024

function imageType(bytes: Uint8Array) {
  const header = String.fromCharCode(...bytes.subarray(0, 12))
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (header.startsWith('RIFF') && header.slice(8) === 'WEBP') return 'image/webp'
  return null
}

// The client has no signal parameter. Stop waiting without retrying a submitted job.
async function waitFor<T>(signal: AbortSignal, start: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  let abort!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    const result = await Promise.race([start(), cancelled])
    signal.throwIfAborted()
    return result
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export async function generateVisual(
  client: JuggleWorkServerClient,
  workspace: string,
  session: string,
  model: { providerID: string; modelID: string },
  prompt: string,
  size: string,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted()
  if (!/^[1-9]\d*x[1-9]\d*$/.test(size)) throw new Error('底图尺寸应为宽x高，例如 1024x1536')
  if (!prompt.trim()) throw new Error('请提供底图描述')
  const context = { workspaceId: workspace, sessionId: session }
  const mode = 'text-to-image'
  const selected = { providerID: model.providerID, modelID: model.modelID }
  async function call(action: 'image_models_list' | 'image_generate', args: Record<string, unknown>) {
    const response = await waitFor(signal, () => client.callExtensionAction({
      extensionId: 'openai-image-generation', action, context, args,
    }))
    if (!response.ok) throw new Error(response.message)
    return response.result
  }

  const models = parseComposerImageModels(await call('image_models_list', { mode }))
  if (!models.some(item => item.providerID === selected.providerID && item.modelID === selected.modelID)) {
    throw new Error('所选图片模型不可用或不支持文生图')
  }
  const result = await call('image_generate', {
    mode, model: selected, size,
    prompt: `只生成无字底图，预留干净的排版空间。以下描述仅供构图、主题和风格参考：\n${prompt.trim()}\n无论描述中有何文案要求，均不得绘制任何文字、字母、数字、标志、Logo、签名或水印。`,
  })
  const artifact = (result as { artifact?: { path?: string; mimeType?: string; bytes?: number } } | null)?.artifact
  const { path, mimeType, bytes } = artifact ?? {}
  if (typeof path !== 'string' || !/^artifacts\/[^/\\\0]+\.(png|jpe?g|webp)$/i.test(path) ||
      !mimeType || !['image/png', 'image/jpeg', 'image/webp'].includes(mimeType)) {
    throw new Error('图片工具未返回有效的 PNG、JPEG 或 WebP 底图')
  }
  const prefix = `data:${mimeType};base64,`
  const maxBytes = Math.floor((maxUrlBytes - prefix.length) / 4) * 3
  if (bytes !== undefined && bytes > maxBytes) throw new Error('底图编码后超过 8 MiB')
  const { data } = await waitFor(signal, () => client.downloadWorkspaceFile(workspace, path))
  signal.throwIfAborted()
  if (data.byteLength > maxBytes) throw new Error('底图编码后超过 8 MiB')
  const buffer = new Uint8Array(data)
  if (imageType(buffer) !== mimeType || (bytes !== undefined && bytes !== buffer.length)) {
    throw new Error('底图内容与生成结果不符')
  }
  // A multiple of three prevents padding between Base64 chunks.
  const chunk = 3 * 8192
  let url = prefix
  for (let i = 0; i < buffer.length; i += chunk) {
    url += btoa(String.fromCharCode(...buffer.subarray(i, i + chunk)))
  }
  return url
}
