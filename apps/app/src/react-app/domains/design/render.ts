type Layer = 'title' | 'subtitle' | 'detail' | 'logo'
type Point = { x: number; y: number }
type Box = Point & { width: number; height: number }
type Boxes = Partial<Record<Layer, Box>>

export type Design = {
  title: string
  subtitle: string
  detail: string
  highlights?: { field: 'title' | 'subtitle' | 'detail'; text: string; color?: string; bold?: boolean }[]
  layout: 'left' | 'center'
  width: number
  height: number
  accent: string
  background: string
  image: string
  logo: string
  positions: Partial<Record<Layer, Point>>
  titleSize: number
}

const labels = { title: '标题', subtitle: '副标题', detail: '详情', logo: 'Logo' }
const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' })

export function validHighlights(value: unknown): value is NonNullable<Design['highlights']> {
  return Array.isArray(value) && value.length <= 32 && value.every(h => h &&
    Object.keys(h).every(k => ['field','text','color','bold'].includes(k)) && ['title', 'subtitle', 'detail'].includes(h.field) &&
    typeof h.text === 'string' && h.text.length <= 128 && /\S/.test(h.text) &&
    (h.color !== undefined || h.bold !== undefined) &&
    (h.bold === undefined || typeof h.bold === 'boolean') &&
    (h.color === undefined || (typeof h.color === 'string' && /^#[\da-f]{6}$/i.test(h.color))))
}

function linePainter(ctx: CanvasRenderingContext2D, design: Design, key: Exclude<Layer, 'logo'>, px: number) {
  const rules = validHighlights(design.highlights) && design.highlights.filter(h => h.field === key)
  if (!rules || !rules.length) return (line: string, x: number, y: number) => ctx.fillText(line, x, y)

  // Match before wrapping. Keep skipped whitespace in the source offsets; later rules win overlaps.
  const source = design[key].replace(/[\r\n]/g, '')
  const colors = new Array<string>(source.length).fill('#fff')
  const bold = new Array<boolean>(source.length).fill(false)
  for (const rule of rules) {
    const word = rule.text.replace(/[\r\n]/g, '')
    for (let at = source.indexOf(word); at >= 0; at = source.indexOf(word, at + word.length)) {
      if (rule.color !== undefined) colors.fill(rule.color, at, at + word.length)
      if (rule.bold !== undefined) bold.fill(rule.bold, at, at + word.length)
    }
  }
  let cursor = 0
  return (line: string, x: number, y: number) => {
    const offset = source.indexOf(line, cursor)
    cursor = offset + line.length
    const align = ctx.textAlign
    const left = align === 'center' ? x - ctx.measureText(line).width / 2 : x
    ctx.textAlign = 'left'
    let start = 0
    function paint(end: number) {
      ctx.fillStyle = colors[offset + start] ?? '#fff'
      const run = line.slice(start, end)
      const at = left + ctx.measureText(line.slice(0, start)).width
      // Thicken the original glyph outlines without changing advances or line breaks.
      if (bold[offset + start]) {
        ctx.save()
        ctx.strokeStyle = ctx.fillStyle
        ctx.lineJoin = 'round'
        ctx.lineWidth = px * (key === 'title' ? 0.025 : 0.045)
        ctx.strokeText(run, at, y)
        ctx.restore()
      }
      ctx.fillText(run, at, y)
      start = end
    }
    for (const { index } of graphemes.segment(line)) {
      if (colors[offset + index] !== colors[offset + start] || bold[offset + index] !== bold[offset + start]) paint(index)
    }
    paint(line.length)
    ctx.textAlign = align
  }
}

function wrap(ctx: CanvasRenderingContext2D, text: string, limit: number) {
  const lines: string[] = []
  for (const paragraph of text.split(/\r\n?|\n/)) {
    const chars = Array.from(graphemes.segment(paragraph.trim()), part => part.segment)
    if (!chars.length) lines.push('')
    for (let start = 0; start < chars.length;) {
      let end = start + 1
      let line = chars[start]
      while (end < chars.length && ctx.measureText(line + chars[end]).width <= limit) {
        line += chars[end++]
      }
      // Prefer a legal punctuation/word boundary, but always fit at least one grapheme.
      if (end < chars.length) {
        let cut = end
        while (cut > start && (/[，。！？、；：）》】”’…,.!?]/.test(chars[cut]) ||
          /[（《【“‘]/.test(chars[cut - 1]) || /[a-z0-9]{2}/i.test(chars[cut - 1] + chars[cut]))) cut--
        if (cut > start) end = cut
      }
      lines.push(chars.slice(start, end).join('').trimEnd())
      start = end
      while (start < chars.length && !chars[start].trim()) start++
    }
  }
  return lines
}

function background(ctx: CanvasRenderingContext2D, design: Design, image?: HTMLImageElement) {
  const { width: w, height: h, accent } = design
  ctx.fillStyle = design.background || '#101930'
  ctx.fillRect(0, 0, w, h)
  if (image) {
    const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight)
    const dw = image.naturalWidth * scale
    const dh = image.naturalHeight * scale
    ctx.drawImage(image, (w - dw) / 2, (h - dh) / 2, dw, dh)
  } else {
    const r = Math.min(w, h) * 0.42
    const glow = ctx.createLinearGradient(w - r, 0, w, r)
    glow.addColorStop(0, accent)
    glow.addColorStop(1, 'transparent')
    ctx.fillStyle = glow
    ctx.beginPath()
    ctx.arc(w * 0.84, h * 0.15, r, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = accent
    ctx.lineWidth = 2
    for (let i = 0; i < 16; i++) {
      ctx.globalAlpha = 0.65 - i * 0.035
      ctx.beginPath()
      ctx.arc(w * 0.82 + i * 12, h * 0.86, r + i * 22, 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  }
  const shade = ctx.createLinearGradient(w, 0, design.layout === 'left' ? 0 : w, h)
  shade.addColorStop(0, 'rgba(4,9,24,0.28)')
  shade.addColorStop(0.5, 'rgba(4,9,24,0.64)')
  shade.addColorStop(1, 'rgba(4,9,24,0.87)')
  ctx.fillStyle = shade
  ctx.fillRect(0, 0, w, h)
}

export function render(canvas: HTMLCanvasElement, design: Design, assets: {
  image?: HTMLImageElement
  logo?: HTMLImageElement
}): { boxes: Boxes; warnings: string[] } {
  const { width, height, positions = {}, titleSize, accent } = design
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法使用 Canvas 2D')
  const boxes: Boxes = {}
  const warnings: string[] = []
  const centered = design.layout === 'center'
  const margin = Math.round(Math.min(width, height) * 0.08)
  const align = (w: number) => centered ? (width - w) / 2 : margin

  function place(key: Layer, w: number, h: number, defaultY: number) {
    const { x, y } = positions[key] ?? { x: align(w), y: defaultY }
    if (x < 0 || y < 0 || x + w > width || y + h > height) {
      warnings.push(`${labels[key]}超出画布，部分内容可能被裁切`)
    }
    return boxes[key] = { x, y, width: w, height: h }
  }

  function loaded(key: 'image' | 'logo') {
    const asset = assets[key]
    if (asset && asset.naturalWidth > 0 && asset.naturalHeight > 0) return asset
    if (asset || design[key]) warnings.push(`${key === 'image' ? '背景图' : 'Logo'}未加载`)
  }

  background(ctx, design, loaded('image'))
  const logo = loaded('logo')
  if (logo) {
    const scale = Math.min(240 / logo.naturalWidth, 96 / logo.naturalHeight)
    const box = place('logo', logo.naturalWidth * scale, logo.naturalHeight * scale, margin)
    ctx.drawImage(logo, box.x, box.y, box.width, box.height)
  }

  const size = Number.isFinite(titleSize) && titleSize > 0 ? titleSize : 90
  const styles = [
    ['title', size, 800, 1.2, 0],
    ['subtitle', 44, 600, 1.35, 26],
    ['detail', 30, 400, 1.55, 48],
  ] as const
  const blocks = styles.filter(([key]) => design[key].trim()).map(([key, px, weight, leading, gap], index) => {
    const font = `${weight} ${px}px "PingFang SC", "Microsoft YaHei", sans-serif`
    ctx.font = font
    const lines = wrap(ctx, design[key], width - 2 * margin)
    const w = lines.reduce((max, line) => Math.max(max, ctx.measureText(line).width), 0)
    const step = Math.ceil(px * leading)
    return { key, font, px, lines, step, w, h: step * lines.length, gap: index ? gap : 0 }
  })

  // Keep automatic layout independent of drag offsets so moving one layer never reflows another.
  const total = blocks.reduce((sum, b) => sum + b.gap + b.h, 0)
  const top = margin + (boxes.logo?.height ?? 0) + 64
  let y = Math.max(top, Math.min(height * (centered ? 0.52 : 0.62) - total / 2, height - margin - total))
  ctx.textAlign = centered ? 'center' : 'left'
  ctx.textBaseline = 'middle'
  for (const block of blocks) {
    const { key, font, lines, step, w, h, gap } = block
    const box = place(key, w, h, y + gap)
    y += gap + h
    const x = box.x + (centered ? w / 2 : 0)
    if (key === 'title') {
      ctx.fillStyle = accent
      ctx.fillRect(x - (centered ? 42 : 0), box.y - 32, 84, 8)
    }
    ctx.font = font
    ctx.fillStyle = '#fff'
    const paint = linePainter(ctx, design, key, block.px)
    lines.forEach((line, i) => paint(line, x, box.y + (i + 0.5) * step))
  }
  return { boxes, warnings }
}
