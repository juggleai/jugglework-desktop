import { expect, test } from 'bun:test'
import { render, type Design } from '../src/react-app/domains/design/render'

const design: Design = {
  title: '城市之光', subtitle: '摄影作品展', detail: '周六 10:00', layout: 'left',
  width: 1024, height: 1024, accent: '#ff6050', background: '#102030',
  image: '', logo: '', positions: {}, titleSize: 90,
}

function draw(overrides: Partial<Design>, assets: Parameters<typeof render>[2] = {}) {
  const texts: { line: string; x: number; y: number; font: string }[] = []
  const images: number[][] = []
  const operations: string[] = []
  const ctx = {
    font: '',
    measureText(line: string) {
      return { width: Array.from(line).length * Number(this.font.match(/(\d+)px/)![1]) }
    },
    fillText(line: string, x: number, y: number) { texts.push({ line, x, y, font: this.font }) },
    drawImage(_: HTMLImageElement, ...rect: number[]) { images.push(rect); operations.push('image') },
    createLinearGradient() { return { addColorStop() {} } },
    fillRect() { operations.push('rect') },
    arc() { operations.push('arc') },
    beginPath() {}, fill() {}, stroke() {},
  }
  const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement
  const result = render(canvas, { ...design, ...overrides }, assets)
  return { ...result, canvas, texts, images, operations }
}

for (const [width, height] of [[1024, 1536], [1024, 1024], [1536, 1024]]) {
  test(`${width}×${height} 无图默认排版`, () => {
    const { canvas, boxes, warnings, operations, texts } = draw({ width, height, titleSize: 0 })
    expect([canvas.width, canvas.height]).toEqual([width, height])
    expect(warnings).toEqual([])
    expect(operations).toContain('arc')
    expect(texts[0].font).toContain('90px')
    expect(boxes.title!.x).toBe(boxes.subtitle!.x)
    expect(boxes.title!.y + boxes.title!.height).toBeLessThan(boxes.subtitle!.y)
    expect(boxes.subtitle!.y + boxes.subtitle!.height).toBeLessThan(boxes.detail!.y)
  })
}

test('中文标点不落行首，保留显式换行，居中以矩形左上角定位', () => {
  const { texts, boxes } = draw({ layout: 'center', title: '一二三四五六七八九，十\n结束',
    positions: { title: { x: 10, y: 100 } } })
  expect(texts.slice(0, 3).map(t => t.line)).toEqual(['一二三四五六七八', '九，十', '结束'])
  expect(boxes.title).toMatchObject({ x: 10, y: 100, width: 720 })
  expect(texts.slice(0, 3).every(t => t.x === 370)).toBe(true)
  expect(texts[3].x).toBe(512)
})

test('背景居中 cover 后叠加遮罩，Logo 按原比例绘制', () => {
  const image = { naturalWidth: 800, naturalHeight: 400 } as HTMLImageElement
  const { images, boxes, operations } = draw({ title: '', positions: { logo: { x: 0, y: 20 } } }, { image, logo: image })
  expect(images[0]).toEqual([-512, 0, 2048, 1024])
  expect(operations.slice(-3)).toEqual(['image', 'rect', 'image'])
  const logo = boxes.logo!
  expect(logo.width / logo.height).toBe(2)
  expect(images[1]).toEqual([0, 20, logo.width, logo.height])
  expect(boxes.title).toBeUndefined()
})

test('超长内容和手动越界分别提醒，保留原位置', () => {
  const { warnings, boxes } = draw({ titleSize: 120, title: '展览'.repeat(60), positions: { detail: { x: -1, y: 0 } } })
  expect(warnings.some(w => w.startsWith('标题'))).toBe(true)
  expect(warnings.some(w => w.startsWith('详情'))).toBe(true)
  expect(boxes.detail!.x).toBe(-1)
})
