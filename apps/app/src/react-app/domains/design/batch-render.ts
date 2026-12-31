import { render, type Design } from './render'

async function decode(src: string) {
  if (!src) return undefined
  if (src.length > 12 * 1024 * 1024 || !/^data:image\/(png|jpeg|webp);base64,/.test(src)) throw Error('仅支持本地 PNG、JPEG、WebP 图片')
  const image = new Image()
  image.src = src
  await image.decode().catch(() => { throw Error('图片解码失败') })
  if (image.naturalWidth * image.naturalHeight > 25_000_000) throw Error('图片超过 2500 万像素')
  return image
}

export async function drawPage(canvas: HTMLCanvasElement, page: Design) {
  if (![page.width, page.height].every(n => Number.isInteger(n) && n > 0 && n <= 8192) || page.width * page.height > 16_000_000) {
    throw Error('画布尺寸无效或超过 1600 万像素')
  }
  const image = await decode(page.image)
  const logo = await decode(page.logo)
  return render(canvas, page, { image, logo }).warnings
}

export async function exportPages(pages: Design[]): Promise<void> {
  if (!pages.length || pages.length > 100) throw Error('一次可导出 1 至 100 页')
  const { CFB } = await import('xlsx')
  const archive = CFB.utils.cfb_new()
  const canvas = document.createElement('canvas')
  const warnings: string[] = []
  let bytes = 0
  try {
    for (const [i, page] of pages.entries()) {
      const issues = await drawPage(canvas, page)
      if (issues.length) warnings.push(`第 ${i + 1} 页：${issues.join('、')}`)
      const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
      if (!png?.size) throw Error(`第 ${i + 1} 页 PNG 导出失败`)
      bytes += png.size
      if (bytes > 64 * 1024 * 1024) throw Error('PNG 合计超过 64 MB，请分批导出')
      CFB.utils.cfb_add(archive, `${String(i + 1).padStart(3, '0')}.png`, new Uint8Array(await png.arrayBuffer()))
    }
  } finally {
    canvas.width = canvas.height = 0
  }
  if (warnings.length && !window.confirm(`${warnings.join('\n')}\n仍要导出吗？`)) return
  const zip = CFB.write(archive, { fileType: 'zip', type: 'array' })
  const url = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }))
  try {
    const link = document.createElement('a')
    link.download = `JuggleDesign-${Date.now()}.zip`
    link.href = url
    link.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}
