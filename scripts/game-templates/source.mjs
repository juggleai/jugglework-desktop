import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const sha = data => createHash('sha256').update(data).digest('hex')
export const builtins = new Set(['arcade-2d', 'arkanoid-blocks', 'tidebreaker', 'tilt-temple'])
export const validId = id => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,40}$/.test(id)
export const canonical = id => validId(id) ? id : `og-${sha(id).slice(0, 24)}`
export const sourceId = id => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,95}$/.test(id)
export const limit = 32 * 1024 ** 2

// Read objects, never checkout, run filters, or follow working-tree links.
export function snapshot(repo, revision, selected) {
  if (typeof revision !== 'string' || !/^[a-f0-9]{40}$/.test(revision)) throw Error('full commit required')
  const git = (args, input) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', ...args], {
    cwd: repo, input, maxBuffer: 256 * 1024 ** 2, stdio: ['pipe', 'pipe', 'pipe'],
  })
  if (git(['cat-file', '-t', revision]).toString().trim() !== 'commit') throw Error('not a commit')
  const tree = git(['ls-tree', '-rlz', revision, '--', 'templates/games', 'templates/game-downloads.json'])
  const games = new Map(), objects = [], downloads = new Map()
  for (const row of tree.toString().split('\0').filter(Boolean)) {
    const [mode, type, oid, size] = row.slice(0, row.indexOf('\t')).split(/ +/)
    const [, root, id, ...parts] = row.slice(row.indexOf('\t') + 1).split('/')
    let target = downloads, name = 'index'
    if (root === 'games') {
      if (selected && !selected.has(id)) continue
      if (!parts.length && type === 'blob' && mode !== '120000') continue
      if (!games.has(id)) games.set(id, new Map())
      target = games.get(id)
      name = parts.join('/')
    } else if (selected) continue
    if (!/^100(644|755)$/.test(mode) || !name || target.has(name) || +size > limit) throw Error('unsafe tree')
    target.set(name, null)
    objects.push({ target, name, oid, size: +size })
  }
  if (objects.length) {
    const batch = git(['cat-file', '--batch'], objects.map(o => o.oid + '\n').join(''))
    let pos = 0
    for (const { target, name, oid, size } of objects) {
      const end = batch.indexOf(10, pos)
      if (batch.toString('ascii', pos, end) !== `${oid} blob ${size}` || batch[end + size + 1] !== 10) throw Error('invalid blob')
      target.set(name, batch.subarray(end + 1, end + size + 1))
      pos = end + size + 2
    }
  }
  const root = resolve(repo, git(['rev-parse', '--git-path', 'lfs/objects']).toString().trim())
  const verified = new Map()
  let resolvedPointers = 0, resolvedBytes = 0
  for (const files of games.values()) for (const [name, pointer] of files) {
    const match = lfs(pointer)
    if (!match) continue
    const [, oid, length] = match
    const path = resolve(root, oid.slice(0, 2), oid.slice(2, 4), oid)
    let data = verified.get(oid)
    if (!data) {
      const stat = lstatSync(path, { throwIfNoEntry: false })
      if (!stat || Number(length) > limit) continue
      if (!stat.isFile() || stat.size !== Number(length)) throw Error('invalid LFS size or type')
      data = readFileSync(path)
      if (sha(data) !== oid) throw Error('invalid LFS digest')
      verified.set(oid, data)
    }
    if (data.length !== Number(length)) throw Error('inconsistent LFS size')
    files.set(name, data)
    resolvedPointers++; resolvedBytes += data.length
  }
  return { games, downloads: json(downloads.get('index'))?.games ?? {}, resolvedPointers, resolvedBytes, uniqueObjects: verified.size }
}

function json(data) {
  try { return JSON.parse(data) } catch { return null }
}

// Matching a pointer establishes the expected object identity, not possession of its bytes.
function lfs(data) {
  if (!data || data.length > 1024) return null
  return /^version https:\/\/git-lfs.github.com\/spec\/v1\noid sha256:([a-f0-9]{64})\nsize (\d+)\n?$/.exec(data.toString())
}

function sdkOnly(id, files, expected) {
  if (!files.has('src/sdk.js')) return false
  const lines = files.get('src/main.js').toString().split('\n')
  const post = `bootstrapGameSdk('${id}');`
  if (!lines.includes(post)) return false
  for (const bindings of ['bootstrapGameSdk', 'bootstrapGameSdk, sdkStorage']) {
    const pre = `import { ${bindings} } from './sdk.js';`
    if (!lines.includes(pre)) continue
    const original = lines.filter(line => line !== pre && line !== post).join('\n')
    for (const candidate of [original, original.replaceAll(/\bsdkStorage\b/g, 'localStorage')]) {
      if (sha(candidate) === expected) return Buffer.from(candidate)
    }
  }
  return false
}

// Distribute only the original, hash-matched MIT sources, not the channel SDK.
export function originalFiles(id, files) {
  const records = json(files.get('provenance.json'))?.files
  if (!Array.isArray(records) || !files.has('src/main.js') || !files.has('src/sdk.js')) return files
  const expected = records.find(r => r.path === 'src/main.js')?.sha256
  if (!expected || records.some(r => r.path === 'src/sdk.js')) return files
  const source = sdkOnly(id, files, expected)
  if (!source) return files
  const clean = new Map(files)
  clean.set('src/main.js', source)
  clean.delete('src/sdk.js')
  return clean
}

export function inspect(id, files) {
  const game = json(files.get('game.json')) ?? {}
  const prov = json(files.get('provenance.json'))
  const records = Array.isArray(prov?.files) ? prov.files : []
  const reasons = new Set(), licenses = new Set(), checked = new Set()
  const hashesChecked = { exact: 0, pointerOnly: 0, beforeSdk: 0, mismatch: 0, invalid: 0 }
  if (game.id !== id || (game.entry ?? 'index.html') !== 'index.html') reasons.add('invalid-card')
  if (!files.get('index.html')?.toString().trim()) reasons.add('missing-entry')
  if (!records.length || prov.schemaVersion !== 1 || prov.project?.id !== id) reasons.add('invalid-provenance')
  for (const r of records) {
    const data = files.get(r?.path)
    if (!data || checked.has(r.path) || typeof r.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(r.sha256)) hashesChecked.invalid++
    else if (lfs(data)?.[1] === r.sha256) hashesChecked.pointerOnly++
    else if (sha(data) === r.sha256) hashesChecked.exact++
    else if (r.path === 'src/main.js' && sdkOnly(id, files, r.sha256)) hashesChecked.beforeSdk++
    else hashesChecked.mismatch++
    checked.add(r?.path)
    if (!['original-authored', 'original-generated-ai'].includes(r?.origin)) reasons.add('non-original-or-unknown')
    if (!['MIT', 'Apache-2.0'].includes(r?.license)) reasons.add('unknown-license')
    else licenses.add(r.license)
  }
  if (hashesChecked.invalid || hashesChecked.mismatch) reasons.add('record-mismatch')
  if (hashesChecked.beforeSdk) reasons.add('sdk-changed-source')
  if (licenses.size > 1) reasons.add('mixed-license')
  let bytes = 0, storeBytes = 22, source = '', authored = '', uncovered = 0, sdkUncovered = 0
  let lfsPointers = 0, lfsBytes = 0
  const hashes = [], resources = []
  for (const [name, data] of files) {
    bytes += data.length
    if (data.subarray(0, 42).toString().startsWith('version https://git-lfs.github.com/spec/')) {
      lfsPointers++
      lfsBytes += Number(lfs(data)?.[2] ?? 0)
    }
    const pair = [name, sha(data)]
    hashes.push(pair)
    if (name !== 'cover.webp') storeBytes += data.length + 76 + 2 * Buffer.byteLength(name)
    if (!['game.json', 'provenance.json', 'cover.webp'].includes(name)) {
      resources.push(pair)
      if (!checked.has(name)) {
        if (['sdk.js', 'src/sdk.js'].includes(name)) sdkUncovered++
        else uncovered++
      }
    }
    if (/\.(?:html|m?js|css)$/i.test(name)) {
      source += '\n' + data.toString()
      if (!/^(?:vendor\/|(?:src\/)?sdk\.js$)/.test(name)) authored += '\n' + data.toString()
    }
  }
  if (lfsPointers) reasons.add('lfs-content-required')
  if (sdkUncovered) reasons.add('sdk-license-required')
  if (uncovered) reasons.add('unrecorded-resources')
  if (bytes > limit || files.size > 512) reasons.add('resource-limit')
  const staticPass = !['invalid-card', 'missing-entry', 'resource-limit'].some(code => reasons.has(code))
  const worker = /\b(?:Shared)?Worker\s*\(/.test(source)
  const fetch = /\bfetch\s*\(/.test(source)
  if (worker || fetch || /\b(?:XMLHttpRequest|WebSocket|EventSource)\b|(?:src|href)\s*=\s*['"](?:https?:)?\/\//i.test(source)) reasons.add('sandbox-review')
  const coverBytes = files.get('cover.webp')?.length ?? 0
  return {
    game, reasons: [...reasons], bytes, storeBytes, fileCount: files.size, hashesChecked,
    staticPass, localCandidate: staticPass && !lfsPointers, lfsPointers, lfsBytes, sdkUncovered,
    digest: sha(JSON.stringify(hashes)), resourceDigest: resources.length ? sha(JSON.stringify(resources)) : null,
    entry: !reasons.has('missing-entry'), provenance: files.has('provenance.json'), records: records.length,
    licenses: [...licenses], uncovered, coverBytes, cover: coverBytes ? 'local' : /^https?:/.test(game.cover) ? 'remote' : 'missing',
    logic: files.has('logic.js'), selfTestHook: /window\.__omGame\b/.test(authored), worker,
    fetch: /\bfetch\s*\(/.test(authored), fetchIncludingDependencies: fetch,
    module: /type\s*=\s*['"]module['"]/.test(files.get('index.html')?.toString()),
  }
}
