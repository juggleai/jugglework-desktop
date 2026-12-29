import { expect, test } from 'bun:test'
import { CFB, utils, write } from 'xlsx'
import { copies, match, readTable } from '../src/react-app/domains/design/batch-data'
import { drawPage, exportPages } from '../src/react-app/domains/design/batch-render'
import type { Design } from '../src/react-app/domains/design/render'

const doc: Design = {
  title: '模板', subtitle: '保留', detail: '', layout: 'left', width: 1024, height: 1024,
  accent: '#fff', background: '#000', image: '', logo: '', titleSize: 90, positions: { title: { x: 50, y: 100 } },
}
const csv = (text: string) => readTable(new File([text], '表.csv'))

test('CSV 自动匹配、本地图片、手动调整映射、独立副本', async () => {
  const table = await csv('\ufeff主标题,内容,图片文件名\r\n001,"甲,乙",A.PNG\r\n002,丙,')
  const mapping = { ...match(table.headers), detail: 1 }
  const { pages, errors } = copies(doc, table, mapping, new Map([['a.png', 'data:image/png;base64,AA==']]))
  expect(errors).toEqual([])
  expect(pages[0]).toMatchObject({ title: '001', subtitle: '保留', detail: '甲,乙', image: 'data:image/png;base64,AA==' })
  pages[0].positions.title!.x = 42
  expect(pages[1].positions.title!.x).toBe(50)
  expect(doc.positions.title!.x).toBe(50)
  expect(doc.title).toBe('模板')
})

test('压缩 XLSX 读取首表，并保留错误行号', async () => {
  const book = utils.book_new()
  utils.book_append_sheet(book, utils.aoa_to_sheet([['title', 'image'], [], ['', 'a.jpg'], ['B', 'https://example.org/x.png'], ['C', '../x.png']]))
  utils.book_append_sheet(book, utils.aoa_to_sheet([['title'], ['忽略']]))
  const table = await readTable(new File([write(book, { type: 'array', bookType: 'xlsx', compression: true })], '表.xlsx'))
  const { pages, errors } = copies(doc, table, match(table.headers), new Map())
  expect(pages).toHaveLength(0)
  expect(errors).toEqual(['第 3 行：主标题为空、未选择图片 a.jpg', '第 4 行：图片只允许本地文件名', '第 5 行：图片只允许本地文件名'])
})

test('拒绝超限、损坏文件与远程素材', async () => {
  await expect(csv('title\n' + 'a\n'.repeat(101))).rejects.toThrow('100')
  await expect(readTable(new File(['bad'], '表.xlsx'))).rejects.toThrow('工作簿')
  await expect(drawPage({} as HTMLCanvasElement, { ...doc, logo: 'https://example.org/logo.png' })).rejects.toThrow('本地')
  await expect(exportPages([])).rejects.toThrow('100')
})

test('共享渲染逐页绘制、溢出确认、ZIP 条目顺序及内容', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const win = Object.getOwnPropertyDescriptor(globalThis, 'window')
  let text = '', warning = '', url = ''
  const ctx = {
    createLinearGradient: () => ({ addColorStop() {} }), fillRect() {}, beginPath() {}, arc() {}, fill() {}, stroke() {},
    measureText: () => ({ width: 100 }), fillText(s: string) { text = s },
  }
  const canvas = { getContext: () => ctx, toBlob: (done: (b: Blob) => void) => done(new Blob([text])) }
  const link = { href: '', click() { url = this.href } }
  try {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: (tag: string) => tag === 'a' ? link : canvas } })
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { confirm(s: string) { warning = s; return true } } })
    await exportPages([{ ...doc, subtitle: '' }, { ...doc, subtitle: '', title: '../B', height: 100 }])
    expect(warning).toContain('第 2 页：标题超出画布')
    const bytes = await (await fetch(url)).arrayBuffer()
    const archive = CFB.read(new Uint8Array(bytes), { type: 'array' })
    expect(new TextDecoder().decode(CFB.find(archive, '001.png').content)).toBe('模板')
    expect(new TextDecoder().decode(CFB.find(archive, '002.png').content)).toBe('../B')
  } finally {
    URL.revokeObjectURL(url)
    for (const [key, descriptor] of [['document', original], ['window', win]] as const) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
