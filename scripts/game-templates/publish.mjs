import { createPrivateKey, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { builtins, canonical, inspect, originalFiles, sha, snapshot, sourceId } from './source.mjs'
import { store } from './store.mjs'
import { review } from './review105.mjs'

const mit = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`

function text(s) {
  if (typeof s !== 'string' || !s.trim() || s.length > 1024 || /[\x00-\x1f]|:\/\/|[a-z]:\\/i.test(s)) throw Error('invalid metadata')
  return s.trim()
}

function metadata(game, approval, logic) {
  const raw = text(approval.genre ?? game.genreId ?? game.genre).toLowerCase().replace(/[ _]+/g, '-')
  const genre = new Map([['role-playing', 'rpg'], ['sports-game', 'sports']]).get(raw) ?? raw
  const orientation = text(game.orientation).toLowerCase()
  if (!/^[a-z]+(?:-[a-z0-9]+)*$/.test(genre) || !['portrait', 'landscape'].includes(orientation)) throw Error('classification required')
  return { id: canonical(game.id), title: text(game.title), description: text(game.description), genre,
    orientation, kind: 'template', license: 'MIT', logic, version: text(approval.version) }
}

function build(files, approval, upstreamRevision, reviewed) {
  const { id, copyright } = approval
  const { game, logic, reasons, digest, licenses } = inspect(id, files)
  // Approval covers the exact full tree including rewritten metadata and detached cover source.
  const audited=reviewed?.eligible && reviewed.digest===digest && reviewed.id===id
  const three=audited && reviewed.vendor.length>0
  if (approval.digest !== digest || (!audited && approval.original !== true) || approval.redistributableAndEditable !== true ||
      approval.playtested !== true || approval.creationTested !== true || approval.license !== 'MIT' ||
      licenses[0] !== 'MIT' || !/^Copyright \(c\) .+/.test(text(copyright)) || (reasons.length && !three)) throw Error('review failed')
  const card = metadata(game, approval, logic)
  const i18n = {}
  for (const locale of ['zh-CN', 'es', 'fr', 'ja', 'pt-BR', 'ru']) {
    const data = game.i18n?.[locale] ?? game.i18n?.[locale.toLowerCase()]
    if (data) i18n[locale] = { title: text(data.title), description: text(data.description ?? card.description) }
  }
  const pack = new Map()
  for (const [name, data] of files) {
    if(three && name==='vendor/LICENSE-three.txt') continue
    if (['game.json', 'provenance.json', 'cover.webp'].includes(name)) continue
    if (!/\.(html|css|m?js|webp|png|jpe?g|gif|mp3|ogg|wav|mp4|woff2?|glb|gltf|bin)$/i.test(name) &&
        !/^assets\/.+\.json$/i.test(name)) throw Error('unsupported resource')
    if (/(^|\/)(node_modules|scripts|(?:vite|webpack|rollup)\.config\.js|package(?:-lock)?\.json)(\/|$)/i.test(name)) throw Error('workspace file')
    pack.set(name, data)
  }
  const cover = files.get('cover.webp')
  if (cover) {
    if (cover.length < 24 || cover.length > 2 * 1024 ** 2 || cover.toString('latin1', 0, 4) !== 'RIFF' || cover.readUInt32LE(4) !== cover.length - 8 ||
        !/^WEBPVP8[ LX]$/.test(cover.toString('latin1', 8, 16))) throw Error('invalid WebP')
    card.coverSha256 = sha(cover)
  }
  pack.set('game.json', Buffer.from(JSON.stringify({ ...card, upstreamId: id, upstreamRevision, entry: 'index.html', i18n,
    controls: game.controls ? text(game.controls) : undefined }, null, 2)))
  pack.set('NOTICE.txt', Buffer.from(`OpenGame ${id} @ ${upstreamRevision}\nMetadata normalized; all included resources${cover ? ' and detached cover' : ''}: MIT\n${copyright}\n\n${mit}\n`))
  if(audited){
    const restored=reviewed.mismatches.map(m=>`Restored ${m.path} from ${m.commit}\n`).join('')
    const parts=[pack.get('NOTICE.txt'),Buffer.from(restored)]
    if(three) parts.push(Buffer.from('\nThree.js (vendor/three*.js) — vendor/LICENSE-three.txt\n'),files.get('vendor/LICENSE-three.txt'))
    pack.set('NOTICE.txt',Buffer.concat(parts))
  }
  const zip = store(pack)
  return { zip, cover, template: { ...card, sha256: sha(zip), bytes: zip.length } }
}

// Policy: {revision, upstreamRevision: full commit, allowlist: [see publish.test.mjs]}.
export function publish(repo, { revision, upstreamRevision, allowlist, reviewInput }, key, out) {
  if (!Number.isSafeInteger(revision) || revision < 1 || !Array.isArray(allowlist) || !allowlist.length) throw Error('invalid policy')
  if (key?.type !== 'private' || key.asymmetricKeyType !== 'ed25519') throw Error('Ed25519 required')
  const ids = new Set()
  for (const { id } of allowlist) {
    if (!sourceId(id) || builtins.has(id) || ids.has(id)) throw Error('invalid selection')
    ids.add(id)
  }
  if(reviewInput && reviewInput.revision!==upstreamRevision) throw Error('revision mismatch')
  const audit=reviewInput && review(repo,reviewInput)
  const games=audit?.candidates??snapshot(repo, upstreamRevision, ids).games
  const templates = [], objects = new Map(), used = new Set()
  for (const approval of allowlist) {
    const files = games.get(approval.id)
    if (!files) throw Error('missing template')
    const { zip, cover, template } = build(originalFiles(approval.id, files), approval, upstreamRevision,audit?.rows.find(r=>r.id===approval.id))
    if (used.has(template.id)) throw Error('duplicate id')
    used.add(template.id)
    templates.push(template)
    objects.set(`packs/${template.sha256}.zip`, zip)
    if (cover) objects.set(`covers/${template.coverSha256}.webp`, cover)
  }
  const payload = Buffer.from(JSON.stringify({ schemaVersion: 1, revision, templates, revoked: [] }))
  const envelope = { payload: payload.toString('base64'), signature: sign(null, payload, key).toString('base64') }
  if (Buffer.byteLength(JSON.stringify(envelope)) > 4 * 1024 ** 2) throw Error('catalog size limit')
  const dest = resolve(out), parent = dirname(dest)
  mkdirSync(parent, { recursive: true })
  const stage = mkdtempSync(join(parent, '.catalog-'))
  try {
    for (const dir of ['packs', 'covers']) mkdirSync(join(stage, dir))
    for (const [name, data] of objects) writeFileSync(join(stage, name), data)
    writeFileSync(join(stage, 'catalog.json'), JSON.stringify(envelope))
    renameSync(stage, dest)
  } finally { rmSync(stage, { recursive: true, force: true }) }
  return envelope
}

if (import.meta.main) {
  try {
    const [, , repo, policy, keyFile, out] = process.argv
    if (!out) throw Error()
    publish(repo, JSON.parse(readFileSync(policy)), createPrivateKey(readFileSync(keyFile)), out)
  } catch {
    console.error('本地构建失败，请检查审核记录、固定提交、签名密钥及新输出目录：node publish.mjs <repo> <policy.json> <key.pem> <out>')
    process.exitCode = 1
  }
}
