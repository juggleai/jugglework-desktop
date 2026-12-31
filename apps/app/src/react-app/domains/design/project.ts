import type { Design } from './render'

type Metadata = {templateName?:string; brandName?:string; visualPrompt?:string}
export type DesignProject = Design & Metadata & {extraPages?:Design[]}
export type Book = Metadata & {pages:Design[]; index:number}

export function unpack({extraPages=[],templateName,brandName,visualPrompt,...first}:DesignProject):Book {
  const pages = [first]
  for (const raw of extraPages) {
    const page = {...raw}
    for (const key of ['image','logo'] as const) {
      if (page[key].startsWith('@')) {
        const asset = pages[Number(page[key].slice(1))]?.[key]
        if (!asset) throw Error('设计文件缺少引用的素材')
        page[key] = asset
      }
    }
    pages.push(page)
  }
  return {pages,index:0,templateName,brandName,visualPrompt}
}

export function pack({pages,templateName,brandName,visualPrompt}:Book):DesignProject {
  if (!pages.length || pages.length > 100) throw Error('每个项目需包含 1–100 页')
  const seen = {image:new Map<string,number>(),logo:new Map<string,number>()}
  const [first,...extraPages] = pages.map((page,i) => {
    const copy = {...page}
    for (const key of ['image','logo'] as const) {
      if (!page[key]) continue
      const source = seen[key].get(page[key])
      if (source === undefined) seen[key].set(page[key],i)
      else copy[key] = `@${source}`
    }
    return copy
  })
  return {...first!,extraPages,templateName,brandName,visualPrompt}
}
