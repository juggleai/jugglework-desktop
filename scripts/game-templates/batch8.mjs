// Batch 8: publish already-uploaded packs under game-templates/v1/batch8 with a new signed catalog.
//
//   node scripts/game-templates/batch8.mjs <packsDir> <coversDir> <outDir> build   # sign + screenshot missing covers
//   node scripts/game-templates/batch8.mjs <packsDir> <coversDir> <outDir> verify  # offline check of outDir
//   node scripts/game-templates/batch8.mjs <packsDir> <coversDir> <outDir> upload  # verify, then upload missing objects
//
// <packsDir> holds <sha256>.zip files, <coversDir> holds <sha256>.webp files that the packs' own cover.webp
// resolve to. Packs are reused byte for byte. Templates whose pack has no cover.webp get a gameplay screenshot.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { spawn, execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign, createPublicKey } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, copyFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createGameTemplateCache } from '../../apps/desktop/electron/gameTemplateCache.mjs'

const [packsDir, coversDir, outArg, mode = 'verify'] = process.argv.slice(2)
assert(packsDir && coversDir && outArg, 'usage: batch8.mjs <packsDir> <coversDir> <outDir> [build|verify|upload]')
const out = resolve(outArg), shots = join(out, 'shots')
const prefix = 'game-templates/v1/batch8'
const cdn = `https://downloads.jugglework.cn/${prefix}`
const sha = data => createHash('sha256').update(data).digest('hex')
const catalogFile = join(out, 'catalog.json'), pem = join(out, 'public.pem')

// Minimal reader for the STORE-only ZIPs this pipeline produces.
function readZip(zip) {
  let end = zip.length - 22
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--
  assert(end >= 0, 'zip footer')
  const count = zip.readUInt16LE(end + 10)
  let pos = zip.readUInt32LE(end + 16)
  const files = new Map()
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(pos), 0x02014b50)
    assert.equal(zip.readUInt16LE(pos + 10), 0, 'only STORE is supported')
    const size = zip.readUInt32LE(pos + 24), nameLength = zip.readUInt16LE(pos + 28)
    const extra = zip.readUInt16LE(pos + 30), comment = zip.readUInt16LE(pos + 32), local = zip.readUInt32LE(pos + 42)
    const name = zip.toString('utf8', pos + 46, pos + 46 + nameLength)
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
    if (!name.endsWith('/')) files.set(name, zip.subarray(start, start + size))
    pos += 46 + nameLength + extra + comment
  }
  return files
}

function collect() {
  const covers = new Map(readdirSync(coversDir).filter(n => /^[a-f0-9]{64}\.webp$/.test(n)).map(n => [n.slice(0, -5), join(coversDir, n)]))
  const templates = [], objects = new Map()
  for (const name of readdirSync(packsDir).filter(n => /^[a-f0-9]{64}\.zip$/.test(n)).sort()) {
    const zip = readFileSync(join(packsDir, name))
    assert.equal(sha(zip), name.slice(0, -4), `${name}: file name is not its SHA-256`)
    const files = readZip(zip)
    assert(files.has('LICENSE') && files.has('NOTICE.txt'), `${name}: missing LICENSE or NOTICE.txt`)
    const game = JSON.parse(files.get('game.json'))
    assert.equal(game.entry ?? 'index.html', 'index.html')
    const genre = String(game.genreId ?? game.genre).toLowerCase()
    const item = {
      id: game.id, title: game.title, description: game.description, genre,
      orientation: game.orientation, kind: 'template', license: 'Apache-2.0',
      logic: files.has('logic.js'), version: '1.0.0', bytes: zip.length, sha256: sha(zip),
    }
    const cover = files.get('cover.webp')
    if (cover) {
      assert(covers.has(sha(cover)), `${game.id}: cover.webp is not in the covers directory`)
      item.coverSha256 = sha(cover)
      objects.set(`covers/${item.coverSha256}.webp`, covers.get(item.coverSha256))
    }
    templates.push(item)
    objects.set(`packs/${item.sha256}.zip`, join(packsDir, name))
  }
  return { templates, objects }
}

const envelope = (templates, key) => {
  const payload = Buffer.from(JSON.stringify({ schemaVersion: 1, revision: 1, templates, revoked: [] }))
  return JSON.stringify({ payload: payload.toString('base64'), signature: sign(null, payload, key).toString('base64') })
}

function serve(dir) {
  const server = createServer((req, res) => {
    const name = req.url.slice(1)
    if (name === 'catalog' || /^(packs\/[a-f0-9]{64}\.zip|covers\/[a-f0-9]{64}\.webp)$/.test(name)) {
      const file = name === 'catalog' ? catalogFile : join(dir, name)
      if (existsSync(file)) return res.end(readFileSync(file))
    }
    res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  return server
}

mkdirSync(out, { recursive: true })
for (const dir of ['packs', 'covers']) mkdirSync(join(out, dir), { recursive: true })

if (mode === 'build') {
  assert(!existsSync(catalogFile), `${catalogFile} exists; batch signing keys are one-shot, use a new outDir`)
  const { templates, objects } = collect()
  assert.equal(templates.length, 21)
  assert.equal(new Set(templates.map(t => t.id)).size, 21)
  for (const [name, file] of objects) copyFileSync(file, join(out, name))
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  writeFileSync(pem, publicKey.export({ format: 'pem', type: 'spki' }), { flag: 'wx' })
  writeFileSync(catalogFile, envelope(templates, privateKey))
  const missing = templates.filter(t => !t.coverSha256)
  if (missing.length) {
    const server = serve(out); await once(server, 'listening')
    try {
      const desktop = resolve(import.meta.dirname, '../../apps/desktop')
      const electron = createRequire(join(desktop, 'package.json'))('electron')
      const child = spawn(electron, ['scripts/gameCoverShots.mjs', shots, String(server.address().port),
        publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')],
      { cwd: desktop, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, JW_SHOT_LENIENT: '1' }, stdio: 'inherit', timeout: 300000 })
      assert.equal((await once(child, 'exit'))[0], 0, 'cover screenshot run failed')
    } finally { server.close() }
    const frames = JSON.parse(readFileSync(join(shots, 'shots.json')))
    for (const t of missing) {
      const frame = frames.find(f => f.id === t.id && f.pack === t.sha256)
      assert(frame && /^[a-f0-9]{64}$/.test(frame.hash), `${t.id}: no screenshot`)
      const bytes = readFileSync(join(shots, frame.hash + '.webp'))
      assert.equal(sha(bytes), frame.hash)
      assert(bytes.length < 2 * 1024 ** 2 && bytes.toString('ascii', 8, 12) === 'WEBP', `${t.id}: bad cover`)
      writeFileSync(join(out, 'covers', frame.hash + '.webp'), bytes, { flag: 'w' })
      t.coverSha256 = frame.hash
    }
    assert.equal(new Set(templates.map(t => t.coverSha256)).size, 21, 'every template needs its own cover')
    writeFileSync(catalogFile, envelope(templates, privateKey))
  }
}

// Verify with the same cache the desktop uses: signature, ZIP layout, CRC, pack and cover digests.
const server = serve(out); await once(server, 'listening')
const temp = mkdtempSync(join(tmpdir(), 'batch8-'))
try {
  const publicKey = createPublicKey(readFileSync(pem))
  const cache = createGameTemplateCache({ baseUrl: `http://127.0.0.1:${server.address().port}`, publicKey, cacheDir: temp })
  const items = await cache.catalog(), objects = new Map()
  assert.equal(items.length, 21)
  for (const t of items) {
    const { files } = await cache.resolve(t.id, t.version)
    assert(files.has('LICENSE') && files.has('NOTICE.txt') && files.has('index.html'), t.id)
    assert(t.coverSha256, `${t.id}: no cover`)
    await cache.cover(t.id, t.version)
    objects.set(`packs/${t.sha256}.zip`, t.sha256)
    objects.set(`covers/${t.coverSha256}.webp`, t.coverSha256)
    console.log(t.id.padEnd(18), t.genre.padEnd(11), t.orientation.padEnd(10), t.bytes)
  }
  console.log('verified', items.length, 'templates,', objects.size, 'objects')
  console.log('public key', publicKey.export({ type: 'spki', format: 'der' }).toString('base64'))
  if (mode === 'upload') {
    objects.set('catalog', sha(readFileSync(catalogFile)))
    const order = [...objects].sort(([a], [b]) => (a === 'catalog') - (b === 'catalog')) // catalog last
    for (const [name, hash] of order) {
      const file = name === 'catalog' ? catalogFile : join(out, name)
      assert.equal(sha(readFileSync(file)), hash)
      const remote = async (tries = 1) => {
        for (let i = 0; i < tries; i++) {
          if (i) await new Promise(r => setTimeout(r, 2000))
          const r = await fetch(`${cdn}/${name}`, { redirect: 'error', signal: AbortSignal.timeout(30000) }).catch(() => null)
          if (r?.ok && sha(Buffer.from(await r.arrayBuffer())) === hash) return true
        }
        return false
      }
      if (name !== 'catalog' && await remote(3)) { console.log('exists  ', name); continue }
      const mime = name === 'catalog' ? 'application/json' : name.endsWith('.zip') ? 'application/zip' : 'image/webp'
      execFileSync('qshell', ['fput', 'jugglework', `${prefix}/${name}`, file, '--mimetype', mime], { stdio: 'ignore', timeout: 60000 })
      console.log('uploaded', name)
    }
    // CDN propagation can lag behind a successful upload; verify every object anonymously.
    const deadline = Date.now() + 10 * 60 * 1000
    for (const [name, hash] of objects) {
      for (;;) {
        const r = await fetch(`${cdn}/${name}`, { redirect: 'error', signal: AbortSignal.timeout(30000) }).catch(() => null)
        if (r?.ok && sha(Buffer.from(await r.arrayBuffer())) === hash) break
        assert(Date.now() < deadline, `${name}: remote digest mismatch`)
        await new Promise(r => setTimeout(r, 5000))
      }
    }
    console.log('published and verified', objects.size)
  }
} finally { server.close(); rmSync(temp, { recursive: true, force: true }) }
