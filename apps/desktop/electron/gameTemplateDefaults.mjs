import { createHash, createPublicKey } from 'node:crypto'
import path from 'node:path'
import { createGameTemplateCache } from './gameTemplateCache.mjs'
import coverPins from './gameCoverPins.mjs'

export const defaultSources = [
  ['https://downloads.jugglework.cn/game-templates/v1', 'MCowBQYDK2VwAyEAdTTwvlsQOJRvKC696uCh8f6+CoNdnQ4VRja1cT+MURI='],
  ['https://downloads.jugglework.cn/game-templates/v1/batch2', 'MCowBQYDK2VwAyEARIV0mVk3CSiCLZLsM3fFOfIdcvDF1S0PUSCSgWXjEvc='],
  ['https://downloads.jugglework.cn/game-templates/v1/batch3', 'MCowBQYDK2VwAyEA9ZXUf1GqdKWqVmrrJtGhgLpUMY6wT/glo607x+nRL7c='],
  ['https://downloads.jugglework.cn/game-templates/v1/batch4', 'MCowBQYDK2VwAyEA3ezUKHy4L9/jURa6scmmPY2Ls/nCDFfBJ/vBwyPjymY='],
  ['https://downloads.jugglework.cn/game-templates/v1/batch5', 'MCowBQYDK2VwAyEAVFOznOLnN8l87n7ga3JSXz9rKd/AHAoQW/XYTWwCcKw='],
  ['https://downloads.jugglework.cn/game-templates/v1/batch6', 'MCowBQYDK2VwAyEAAunOAc5UTnADGXuGyUt4IDs8UXMEVUhrZd6NTHQ6uQ4='],
]

export function configuredTemplates(root, env = process.env) {
  const url = env.JUGGLEWORK_GAME_TEMPLATE_URL?.trim()
  const raw = env.JUGGLEWORK_GAME_TEMPLATE_PUBLIC_KEY?.trim()
  if (url === '' || raw === '' || Boolean(url) !== Boolean(raw)) return null
  const sources = url ? [[url, 'MCowBQYDK2VwAyEA' + raw]] : defaultSources
  const caches = sources.map(([baseUrl, spki]) => {
    const der = Buffer.from(spki, 'base64')
    const publicKey = createPublicKey({key: der, format:'der', type:'spki'})
    const scope = createHash('sha256').update(baseUrl).update(der.subarray(-32)).digest('hex')
    return createGameTemplateCache({baseUrl,publicKey,coverPins:url ? undefined : coverPins,cacheDir:path.join(root,'game-template-cache',scope), maxCacheBytes: Math.floor(512 * 1024 ** 2 / sources.length)})
  })
  if (caches.length === 1) return caches[0]
  let routes = new Map()
  function source(id,version) {
    const item = routes.get(id)
    if (!item || item.entry.version !== version) throw Error('未找到已验证的模板版本')
    return item.cache
  }
  return {
    async catalog() {
      const responses = await Promise.allSettled(caches.map(cache=>cache.catalog()))
      if (responses.every(r=>r.status==='rejected')) throw responses[0].reason
      const next = new Map()
      responses.forEach((r,i)=>{ if (r.status==='fulfilled') for (const entry of r.value) {
        if (!next.has(entry.id)) next.set(entry.id,{entry,cache:caches[i]})
      }})
      routes = next
      return [...routes.values()].map(item=>item.entry)
    },
    resolve:(id,v)=>source(id,v).resolve(id,v), cover:(id,v)=>source(id,v).cover(id,v),
  }
}
