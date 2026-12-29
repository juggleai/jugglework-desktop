import { beforeEach, afterEach, test, expect } from 'bun:test'
import { IDBFactory } from 'fake-indexeddb'
import { applyPages, brand, changeLibrary, editPages, loadLibrary, template } from '../src/react-app/domains/design/collection-model'
import type { Design } from '../src/react-app/domains/design/render'

const page: Design = {
  title: '旧标题', subtitle: '旧副标题', detail: '旧详情', layout: 'center', width: 1024, height: 1536,
  titleSize: 72, positions: { title: { x: 100, y: 200 } }, image: '底图', logo: '标识', accent: '#abcdef', background: '#ffffff',
}
const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
beforeEach(() => { Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() }) })
afterEach(() => {
  if (previous) Object.defineProperty(globalThis, 'indexedDB', previous)
  else Reflect.deleteProperty(globalThis, 'indexedDB')
})

test('页面数量限制、独立副本和移动后焦点', () => {
  expect(editPages([page], 0, 'delete')).toBeUndefined()
  expect(editPages([page], 0, 'previous')).toBeUndefined()
  const added = editPages([page], 0, 'add')!
  expect(added.pages[1]).toMatchObject({ title: '', image: '', positions: {} })
  const moved = editPages(added.pages, 1, 'previous')!
  expect(moved.index).toBe(0)
  expect(moved.pages[1]).toBe(page)
  expect(editPages(moved.pages, 1, 'delete')).toEqual({ pages: [added.pages[1]], index: 0 })
  const full = editPages(Array(99).fill(page), 0, 'copy')!
  expect(full.pages[1]?.positions.title).not.toBe(page.positions.title)
  expect(full.pages).toHaveLength(100)
  for (const action of ['add', 'copy'] as const) expect(editPages(full.pages, 0, action)).toBeUndefined()
})

test('模板不带旧内容，批量替换只改选中页和指定字段', () => {
  const target = { ...page, title: '新', subtitle: '副', detail: '详情', logo: '', image: '', positions: {} }
  const pages = applyPages([target, page, target], new Set([0, 2]), { ...template(page), subtitle: '' })
  expect(pages[0]).toEqual({ ...target, subtitle: '', positions: page.positions })
  expect(pages[0]?.positions.title).not.toBe(pages[2]?.positions.title)
  expect(pages[1]).toBe(page)
  expect(applyPages(pages, new Set([2]), brand(page))[2]).toEqual({ ...pages[2]!, logo: page.logo })
})

test('本机库隔离工作区和类别，拒绝重名和过期写入，删除可持久化', async () => {
  const item = { kind: 'brand' as const, name: '主品牌', value: brand(page) }
  const initial = await loadLibrary('a')
  const saved = await changeLibrary('a', initial, item)
  expect(await loadLibrary('b')).toEqual(initial)
  await expect(changeLibrary('a', initial, item)).rejects.toThrow('版本冲突')
  await expect(changeLibrary('a', saved, { ...item, name: ' 主品牌 ' })).rejects.toThrow('名称已存在')
  const layout = { kind: 'template' as const, name: item.name, value: template(page) }
  await changeLibrary('a', saved, layout)
  const loaded = await loadLibrary('a')
  expect(loaded.items).toEqual([layout, item])
  await changeLibrary('a', loaded, item, true)
  expect((await loadLibrary('a')).items).toEqual([layout])
})
