import { createHash, generateKeyPairSync, sign, createPublicKey } from 'node:crypto'
import { readFileSync as read, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import assert from 'node:assert/strict'
import { store } from './store.mjs'
import { createGameTemplateCache } from '../../apps/desktop/electron/gameTemplateCache.mjs'

const root = path.resolve(import.meta.dirname, '../../modules/juggleGame')
const out = path.resolve(root, '../../../reports/game-templates-batch7-release')
const prefix = 'game-templates/v1/batch7'
const baseUrl = `https://downloads.jugglework.cn/${prefix}`
const hash = data => createHash('sha256').update(data).digest('hex')
const genres = { 'arcade-2d':'arcade', 'arkanoid-blocks':'brick-breaker', tidebreaker:'racing', 'tilt-temple':'puzzle' }
const save = (name,data) => writeFileSync(path.join(out,name),data,{flag:'wx'})
if (process.argv[2] === 'build') {
  const templates = [], assets = new Map()
  for (const {id,title,description,orientation,license,logic,files} of JSON.parse(read(path.join(root,'templates/manifest.json'))).templates) {
    assert(Object.hasOwn(genres,id))
    const pack = new Map()
    for (const [name,digest] of Object.entries(files)) {
      let data = read(path.join(root,'templates',id,name))
      assert.equal(hash(data),digest,`${id}/${name}`)
      if (name.endsWith('sdk.js')) continue
      if (name === 'src/main.js') data = Buffer.from(data.toString().replace("import { bootstrapGameSdk } from './sdk.js';",'').replace("bootstrapGameSdk('arkanoid-blocks');",''))
      if (id === 'tilt-temple' && name === 'index.html') data = Buffer.from(data.toString().replace('<script src="./sdk.js"></script>',''))
      pack.set(name,data)
    }
    pack.set('LICENSE',read(path.join(root,'LICENSE')))
    pack.set('NOTICE.txt',Buffer.concat([read(path.join(root,'NOTICE.txt')),Buffer.from('\nJuggleWork remote release: channel SDK removed where present.\n')]))
    const zip = store(pack), cover = pack.get('cover.webp')
    assets.set(`packs/${hash(zip)}.zip`,zip)
    if (cover) assets.set(`covers/${hash(cover)}.webp`,cover)
    templates.push({id,title,description,orientation,license,logic,genre:genres[id],kind:'template',version:'1',bytes:zip.length,sha256:hash(zip),coverSha256:cover && hash(cover)})
  }
  assert.equal(templates.length,4)
  const {privateKey,publicKey} = generateKeyPairSync('ed25519')
  const payload = Buffer.from(JSON.stringify({schemaVersion:1,revision:1,templates,revoked:[]}))
  mkdirSync(out); mkdirSync(path.join(out,'packs')); mkdirSync(path.join(out,'covers'))
  for (const [name,data] of assets) save(name,data)
  save('public.pem',publicKey.export({type:'spki',format:'pem'}))
  save('catalog.json',JSON.stringify({payload:payload.toString('base64'),signature:sign(null,payload,privateKey).toString('base64')}))
}
const publicKey = createPublicKey(read(path.join(out,'public.pem')))
const cacheDir = mkdtempSync(path.join(tmpdir(),'batch7-'))
try {
  const raw = read(path.join(out,'catalog.json'))
  const cache = createGameTemplateCache({baseUrl,publicKey,cacheDir,loadCatalog:async()=>raw})
  const objects = []
  for (const item of await cache.catalog()) {
    for (const name of [`packs/${item.sha256}.zip`,...(item.coverSha256 ? [`covers/${item.coverSha256}.webp`] : [])]) {
      const data = read(path.join(out,name))
      assert.equal(hash(data),path.parse(name).name)
      writeFileSync(path.join(cacheDir,path.basename(name)),data)
      objects.push(name)
    }
    const {files} = await cache.resolve(item.id,item.version)
    assert(files.has('NOTICE.txt') && files.has('LICENSE'))
    console.log(item.id,item.bytes)
  }
  console.log(publicKey.export({type:'spki',format:'der'}).toString('base64'))
  if (process.argv[2] === 'upload') for (const name of [...objects,'catalog']) {
    const file = path.join(out,name === 'catalog' ? 'catalog.json' : name)
    const mime = name === 'catalog' ? 'application/json' : name.endsWith('zip') ? 'application/zip' : 'image/webp'
    try { execFileSync('qshell',['fput','jugglework',`${prefix}/${name}`,file,'--mimetype',mime],{stdio:'ignore',timeout:45000}) } catch { console.warn('Checking existing object',name) }
    const response = await fetch(`${baseUrl}/${name}`,{signal:AbortSignal.timeout(30000)})
    assert(response.ok,`${name}: ${response.status}`)
    assert.equal(hash(Buffer.from(await response.arrayBuffer())),hash(read(file)))
    console.log('verified',name)
  }
} finally { rmSync(cacheDir,{recursive:true,force:true}) }
