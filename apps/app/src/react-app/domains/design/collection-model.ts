import type { Design } from './render'
import { loadDesign, saveDesign } from './storage'

export const pageLimit = 100
export type Action = 'add' | 'copy' | 'delete' | 'previous' | 'next'

export function editPages(pages: Design[], index: number, action: Action) {
  const page = pages[index]
  if (!page) return
  const next = pages.slice()
  if (action === 'delete') {
    if (pages.length === 1) return
    next.splice(index, 1)
    return { pages: next, index: Math.min(index, next.length - 1) }
  }
  if (action === 'add' || action === 'copy') {
    if (pages.length >= pageLimit) return
    const inserted = action === 'copy' ? structuredClone(page) : {
      ...page, title: '', subtitle: '', detail: '', image: '', logo: '', positions: {},
    }
    next.splice(index + 1, 0, inserted)
    return { pages: next, index: index + 1 }
  }
  const target = index + (action === 'previous' ? -1 : 1)
  if (!pages[target]) return
  next.splice(index, 1)
  next.splice(target, 0, page)
  return { pages: next, index: target }
}

export function brand({ background, accent, logo }: Design) {
  return { background, accent, logo }
}

export function template({ width, height, layout, titleSize, positions, background, accent }: Design) {
  return { width, height, layout, titleSize, positions: structuredClone(positions), background, accent }
}

export function applyPages(pages: Design[], selected: Set<number>, patch: Partial<Design>) {
  return pages.map((page, i) => selected.has(i) ? { ...page, ...structuredClone(patch) } : page)
}

export type Preset =
  | { kind: 'brand'; name: string; value: ReturnType<typeof brand> }
  | { kind: 'template'; name: string; value: ReturnType<typeof template> }

export type Library = { revision: number; items: Preset[] }
const scope = (workspace: string) => JSON.stringify(['design-collection-v1', workspace])

export async function loadLibrary(workspace: string): Promise<Library> {
  const saved = await loadDesign(scope(workspace))
  if (!saved) return { revision: 0, items: [] }
  if (!Array.isArray(saved.project)) throw Error('本机素材库格式错误')
  return { revision: saved.revision, items: saved.project }
}

export async function changeLibrary(workspace: string, library: Library, item: Preset, remove = false) {
  const name = item.name.trim()
  if (!name) throw Error('请填写名称')
  const items = library.items.filter(entry => entry.kind !== item.kind || entry.name !== name)
  if (!remove) {
    if (items.length !== library.items.length) throw Error('名称已存在，请换一个名称')
    items.unshift({ ...item, name })
  }
  const revision = await saveDesign(scope(workspace), library.revision, items)
  return { revision, items }
}
