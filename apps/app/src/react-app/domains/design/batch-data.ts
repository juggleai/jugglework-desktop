import type { Design } from './render'

export const fields = { title: '主标题', subtitle: '副标题', detail: '详情', image: '图片文件名' }
export type Mapping = Record<keyof typeof fields, number>
export type Table = { headers: string[]; rows: { line: number; cells: string[] }[] }

export function match(headers: string[]): Mapping {
  const names = headers.map(h => h.toLowerCase().replace(/[\s_-]/g, ''))
  const column = (...aliases: string[]) => names.findIndex(n => aliases.includes(n))
  return {
    title: column('标题', '主标题', 'title', '名称', 'name'),
    subtitle: column('副标题', 'subtitle'),
    detail: column('详情', '描述', '正文', 'detail', 'details', 'description'),
    image: column('图片文件名', '图片', '背景图片', '背景图', '文件名', 'image', 'filename', 'imagefilename'),
  }
}

// Check the ZIP directory before SheetJS expands the workbook (including unused sheets).
function checkWorkbook(buffer: ArrayBuffer) {
  const view = new DataView(buffer)
  const u32 = (p: number) => view.getUint32(p, true)
  const u16 = (p: number) => view.getUint16(p, true)
  let end = buffer.byteLength - 22
  while (end >= 0 && u32(end) !== 0x06054b50) end--
  if (end < 0 || u32(0) !== 0x04034b50 || u16(end + 10) > 512) throw Error('工作簿无效或文件过多')
  let p = u32(end + 16), total = 0
  for (let i = 0; i < u16(end + 10); i++) {
    if (p + 46 > end || u32(p) !== 0x02014b50) throw Error('工作簿目录无效')
    const local = u32(p + 42)
    if (local + 30 > p || u32(local) !== 0x04034b50) throw Error('工作簿条目无效')
    total += Math.max(u32(p + 24), u32(local + 22))
    if (total > 16 * 1024 * 1024) throw Error('工作簿解压后超过 16 MB')
    p += 46 + u16(p + 28) + u16(p + 30) + u16(p + 32)
  }
  if (p !== end) throw Error('工作簿目录不完整')
}

export async function readTable(file: File): Promise<Table> {
  if (!/\.(csv|xlsx)$/i.test(file.name) || !file.size || file.size > 2 * 1024 * 1024) throw Error('请选择 2 MB 以内的 XLSX 或 CSV')
  const csv = /\.csv$/i.test(file.name)
  const data = await file.arrayBuffer()
  if (!csv) checkWorkbook(data)
  const input = csv ? new TextDecoder('utf-8', { fatal: true }).decode(data) : data
  if (typeof input === 'string' && /\0|^\s*</.test(input)) throw Error('请选择 UTF-8 CSV')
  const { read, utils } = await import('xlsx')
  const book = read(input, { type: csv ? 'string' : 'array', raw: true, sheets: 0, sheetRows: 102, cellHTML: false, cellFormula: false })
  const sheet = book.Sheets[book.SheetNames[0]]
  if (!sheet?.['!ref']) throw Error('首张工作表为空')
  const range = utils.decode_range(sheet['!fullref'] || sheet['!ref'])
  if (range.e.r > 100 || range.e.c >= 64) throw Error('首表最多 100 行数据、64 列')
  const [headers, ...body] = utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, defval: '', blankrows: true })
  const rows = body.map((cells, i) => ({ line: range.s.r + i + 2, cells })).filter(r => r.cells.some(c => c.trim()))
  if (!headers?.some(h => h.trim()) || !rows.length) throw Error('需要表头和至少一行数据')
  return { headers, rows }
}

const normalize = (name: string) => name.trim().normalize('NFC').toLowerCase()

export function copies(doc: Design, table: Table, map: Mapping, images: Map<string, string>) {
  const pages: Design[] = [], errors: string[] = [], lines: number[] = []
  if (Object.values(map).every(i => i < 0)) return { pages, lines, errors: ['请至少映射一列'] }
  let size = 0
  for (const { cells, line } of table.rows) {
    const value = (key: keyof Mapping) => cells[map[key]]?.trim() || ''
    const text = (key: Exclude<keyof Mapping, 'image'>) => map[key] < 0 ? doc[key] : value(key)
    const title = text('title'), subtitle = text('subtitle'), detail = text('detail')
    const name = value('image')
    const image = name ? images.get(normalize(name)) : doc.image
    const issues = []
    if (!title.trim()) issues.push('主标题为空')
    if (title.length > 4096 || subtitle.length > 4096 || detail.length > 32768) issues.push('文字过长')
    if (/[\\/:\x00-\x1f]/.test(name)) issues.push('图片只允许本地文件名')
    else if (image === undefined) issues.push(`未选择图片 ${name.slice(0, 100)}`)
    if (issues.length || image === undefined) {
      errors.push(`第 ${line} 行：${issues.join('、')}`)
      continue
    }
    size += image.length + doc.logo.length
    if (size > 48 * 1024 * 1024) return { pages: [], lines: [], errors: ['副本图片合计超过 48 MB，请分批生成'] }
    pages.push({ ...doc, title, subtitle, detail, image, positions: structuredClone(doc.positions) })
    lines.push(line)
  }
  return { pages, lines, errors }
}

export async function readImages(files: File[]) {
  if (files.length > 100 || files.reduce((n, f) => n + f.size, 0) > 32 * 1024 * 1024) throw Error('最多选择 100 张图片，合计不超过 32 MB')
  const images = new Map<string, string>()
  for (const file of files) {
    const name = normalize(file.name)
    if (images.has(name)) throw Error(`图片重名：${file.name}`)
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 8 * 1024 * 1024) throw Error(`${name}：仅支持 8 MB 以内的 PNG、JPEG、WebP`)
    const src = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(Error(`无法读取 ${name}`))
      reader.readAsDataURL(file)
    })
    images.set(name, src)
  }
  return images
}
