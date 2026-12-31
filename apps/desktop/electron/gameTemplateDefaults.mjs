import { createHash, createPublicKey } from 'node:crypto'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { createGameTemplateCache, downloadTemplateData } from './gameTemplateCache.mjs'
import coverPins from './gameCoverPins.mjs'

export const defaultSources = [
  ['https://downloads.jugglework.cn/game-templates/v1', 'MCowBQYDK2VwAyEAdTTwvlsQOJRvKC696uCh8f6+CoNdnQ4VRja1cT+MURI='],
  ['https://downloads.jugglework.cn/game-templates/v1/batch2', 'MCowBQYDK2VwAyEARIV0mVk3CSiCLZLsM3fFOfIdcvDF1S0PUSCSgWXjEvc='],
  ['https://downloads.jugglework.cn/game-templates/v1/batch3', 'MCowBQYDK2VwAyEA9ZXUf1GqdKWqVmrrJtGhgLpUMY6wT/glo607x+nRL7c='],
  ['https://downloads.jugglework.cn/game-templates/v1/batch4', 'MCowBQYDK2VwAyEA3ezUKHy4L9/jURa6scmmPY2Ls/nCDFfBJ/vBwyPjymY='],
  ['https://downloads.jugglework.cn/game-templates/v1/batch5', 'MCowBQYDK2VwAyEAVFOznOLnN8l87n7ga3JSXz9rKd/AHAoQW/XYTWwCcKw='],
  ['https://downloads.jugglework.cn/game-templates/v1/batch6', 'MCowBQYDK2VwAyEAAunOAc5UTnADGXuGyUt4IDs8UXMEVUhrZd6NTHQ6uQ4='],
  ['https://downloads.jugglework.cn/game-templates/v1/batch7', 'MCowBQYDK2VwAyEAWmm4w+qNhoHZ3nlxgq86IhaicaGNr3uyyNc0Na933Ts='],
  ['https://downloads.jugglework.cn/game-templates/v1/batch8', 'MCowBQYDK2VwAyEA4SVV7khDnYUSBoLFGWyqMd8+3fyZTFl5LTrbtRW3mMs='],
]

export const defaultLibraryUrl = 'https://work.jugglework.cn/jwork/api/v1/game-templates/library'

export function configuredTemplates(root, env = process.env) {
  const url = env.JUGGLEWORK_GAME_TEMPLATE_URL?.trim()
  const raw = env.JUGGLEWORK_GAME_TEMPLATE_PUBLIC_KEY?.trim()
  if (url === '' || raw === '' || Boolean(url) !== Boolean(raw)) return null
  const sources = url ? [[url, 'MCowBQYDK2VwAyEA' + raw]] : defaultSources
  const libraryUrl = url ? null : new URL(env.JUGGLEWORK_GAME_TEMPLATE_LIBRARY_URL || defaultLibraryUrl)
  // Filter only the built-in library after signature verification; keep signed bytes intact.
  const excludedTemplateId = !url && libraryUrl.href === defaultLibraryUrl ? 'arkanoid-blocks' : undefined
  const loopback = ['localhost','127.0.0.1','[::1]'].includes(libraryUrl?.hostname)
  if (!url && (libraryUrl.username || libraryUrl.password || libraryUrl.hash ||
    !(libraryUrl.protocol === 'https:' || (loopback && libraryUrl.protocol === 'http:')))) throw Error('Invalid game library URL')
  const scopes = sources.map(([baseUrl, spki]) => createHash('sha256').update(baseUrl).update(Buffer.from(spki, 'base64').subarray(-32)).digest('hex'))
  const budgets = sources.map(() => Math.floor(512 * 1024 ** 2 / sources.length))
  // Share the 512 MiB budget by each batch's packed bytes instead of equally, so a large batch is not squeezed out as sources grow.
  function weigh(envelopes) {
    const sizes = envelopes.map(envelope => {
      if (!envelope) return 0
      try {
        const payload = JSON.parse(Buffer.from(JSON.parse(envelope.toString('utf8')).payload, 'base64').toString('utf8'))
        return Array.isArray(payload.templates) ? payload.templates.reduce((n, t) => n + (Number.isFinite(t?.bytes) ? t.bytes : 0), 0) : 0
      } catch { return 0 }
    })
    const share = Math.floor(512 * 1024 ** 2 / sources.length)
    const unknown = sizes.filter(size => size === 0).length
    const total = sizes.reduce((a, b) => a + b, 0)
    // A source without a catalog yet (server rollout before deployment) keeps its equal share.
    if (total > 0 && unknown < sizes.length) sizes.forEach((size, i) => {
      budgets[i] = size > 0
        ? Math.max(Math.floor((512 * 1024 ** 2 - share * unknown) * size / total), Math.min(1024 ** 2, 512 * 1024 ** 2))
        : share
    })
  }
  weigh(scopes.map(scope => { try { return readFileSync(path.join(root, 'game-template-cache', scope, 'catalog.json')) } catch { return null } }))
  let library, refreshing
  async function loadLibrary() {
    const raw = await downloadTemplateData(libraryUrl, 8 * 1024 ** 2)
    const response = JSON.parse(raw.toString('utf8'))
    if (response.schemaVersion !== 1 || !Array.isArray(response.sources)) throw Error('Invalid game library schema')
    const batches = new Map()
    for (const item of response.sources) {
      if (!item || typeof item.id !== 'string' || !item.catalog || batches.has(item.id)) throw Error('Invalid game library source')
      batches.set(item.id, Buffer.from(JSON.stringify(item.catalog)))
    }
    if (!sources.every((_, i)=>batches.has(`batch${i+1}`) || (i === sources.length - 1 && libraryUrl.href === defaultLibraryUrl))) throw Error('Incomplete game library')
    weigh(sources.map((_, i) => batches.get(`batch${i+1}`)))
    return batches
  }
  const caches = sources.map(([baseUrl, spki], i) => {
    const der = Buffer.from(spki, 'base64')
    const publicKey = createPublicKey({key: der, format:'der', type:'spki'})
    const scope = scopes[i]
    const loadCatalog = url ? undefined : async()=> {
      const envelope = (await library).get(`batch${i+1}`)
      // During server rollout, verify the same signed batch directly from its pinned CDN.
      if (!envelope && i === sources.length - 1 && libraryUrl.href === defaultLibraryUrl) return downloadTemplateData(new URL(`${baseUrl}/catalog`), 8 * 1024 ** 2)
      return envelope
    }
    return createGameTemplateCache({baseUrl,publicKey,loadCatalog,excludedTemplateId,coverPins:url ? undefined : coverPins,cacheDir:path.join(root,'game-template-cache',scope), maxCacheBytes: () => budgets[i]})
  })
  if (caches.length === 1) return caches[0]
  let routes = new Map()
  function source(id,version) {
    const item = routes.get(id)
    if (!item || item.entry.version !== version) throw Error('未找到已验证的模板版本')
    return item.cache
  }
  async function update(cacheOnly = false) {
    if (!cacheOnly) {
      library = loadLibrary()
      // Cache reads may precede attaching their handlers to the shared request.
      void library.catch(()=>{})
    }
    const responses = await Promise.allSettled(caches.map(cache=>cache.catalog(cacheOnly)))
    if (cacheOnly && refreshing) return [...routes.values()].map(item=>item.entry)
    const failed = responses.find(r=>r.status==='rejected')
    if (failed) throw failed.reason
    const next = new Map()
    responses.forEach((r,i)=>{ if (r.status==='fulfilled') for (const entry of r.value) {
      if (!next.has(entry.id)) next.set(entry.id,{entry,cache:caches[i]})
    }})
    routes = next
    return [...routes.values()].map(item=>item.entry)
  }
  return {
    catalog:(cacheOnly = false)=> {
      if (cacheOnly) return update(true)
      return refreshing ??= update().finally(()=>{ refreshing=undefined })
    },
    resolve:(id,v)=>source(id,v).resolve(id,v), cover:(id,v)=>source(id,v).cover(id,v),
  }
}
