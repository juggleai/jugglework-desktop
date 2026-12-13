import test from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createGameTemplateCache } from '../../apps/desktop/electron/gameTemplateCache.mjs'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, verify } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { inventory } from './inventory.mjs'
import { publish } from './publish.mjs'
import { inspect, sha } from './source.mjs'
import { store } from './store.mjs'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const cover = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64')

// Minimal loose-object fixture, no checkout, user Git config or repository writes.
function fixture(t, change = () => {}) {
  const repo = mkdtempSync(join(tmpdir(), 'og-test-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  mkdirSync(join(repo, 'refs'))
  writeFileSync(join(repo, 'HEAD'), 'ref: refs/heads/main\n')
  function object(type, content) {
    const bytes = Buffer.concat([Buffer.from(`${type} ${content.length}\0`), Buffer.from(content)])
    const oid = createHash('sha1').update(bytes).digest('hex')
    const dir = join(repo, 'objects', oid.slice(0, 2))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, oid.slice(2)), deflateSync(bytes))
    return oid
  }
  function tree(entries) {
    return object('tree', Buffer.concat(Object.keys(entries).sort().flatMap(name => {
      const data = entries[name], blob = typeof data === 'string' || Buffer.isBuffer(data)
      return [Buffer.from(`${blob ? '100644' : '40000'} ${name}\0`), Buffer.from(blob ? object('blob', data) : tree(data), 'hex')]
    })))
  }
  const id = 'dots', files = { 'index.html': '<canvas></canvas>', 'logic.js': 'const dots = 3' }
  const records = Object.entries(files).map(([path, data]) => ({ path, origin: 'original-authored', license: 'MIT', sha256: sha(data) }))
  files['game.json'] = JSON.stringify({ id, title: 'Dots', description: 'Connect dots', orientation: 'Portrait',
    genreId: 'Role Playing', author: 'private@example.test', i18n: { 'pt-br': { title: 'Pontos' } } })
  files['cover.webp'] = cover
  change(files, records)
  files['provenance.json'] = JSON.stringify({ schemaVersion: 1, project: { id }, files: records })
  const root = tree({ templates: { games: { dots: files, other: { 'game.json': '{}' } } } })
  const upstreamRevision = object('commit', `tree ${root}\n\nfixture\n`)
  const report = inventory(repo, upstreamRevision)
  const approval = { id, digest: report.templates[0].digest, version: '1.0', license: 'MIT', copyright: 'Copyright (c) 2026 Test',
    original: true, redistributableAndEditable: true, playtested: true, creationTested: true }
  const policy = { revision: 7, upstreamRevision, allowlist: [approval] }
  return { repo, report, approval, policy, out: join(repo, 'release') }
}

test('private inventory, selected release, signature, ZIP and cover round trip', t => {
  const { repo, report, policy, out } = fixture(t)
  assert.equal(report.summary.missingEntry, 1)
  assert.equal(report.summary.staticPass, 1)
  assert.doesNotMatch(JSON.stringify(report), /private@|canvas|og-test-|Connect dots/)
  publish(repo, policy, privateKey, out)
  const envelope = JSON.parse(readFileSync(join(out, 'catalog.json')))
  assert.deepEqual(publish(repo, policy, privateKey, out + '2'), envelope)
  const bytes = Buffer.from(envelope.payload, 'base64'), sig = Buffer.from(envelope.signature, 'base64')
  assert.ok(verify(null, bytes, publicKey, sig))
  const payload = JSON.parse(bytes), [card] = payload.templates
  assert.deepEqual(payload, { schemaVersion: 1, revision: 7, templates: [card], revoked: [] })
  bytes[0] ^= 1
  assert.ok(!verify(null, bytes, publicKey, sig))
  assert.equal(card.genre, 'rpg')
  assert.equal(card.logic, true)
  assert.equal(card.orientation, 'portrait')
  assert.equal(card.coverSha256, sha(cover))
  assert.deepEqual(readFileSync(join(out, `covers/${card.coverSha256}.webp`)), cover)
  const zip = readFileSync(join(out, `packs/${card.sha256}.zip`))
  assert.equal(zip.length, card.bytes)
  assert.equal(sha(zip), card.sha256)
  const files = new Map(), end = zip.length - 22
  assert.equal(zip.readUInt32LE(end), 0x06054b50)
  let pos = zip.readUInt32LE(end + 16), offset = 0
  while (pos < end) {
    assert.equal(zip.readUInt32LE(pos), 0x02014b50)
    assert.equal(zip.readUInt32LE(pos + 42), offset)
    assert.equal(zip.readUInt32LE(offset), 0x04034b50)
    assert.equal(zip.readUInt32LE(offset + 6), 0x800)
    const n = zip.readUInt16LE(pos + 28), size = zip.readUInt32LE(pos + 24)
    const start = offset + 30 + n, data = zip.subarray(start, start + size)
    assert.equal(crc32(data), zip.readUInt32LE(pos + 16))
    files.set(zip.toString('utf8', pos + 46, pos + 46 + n), data.toString())
    offset = start + size
    pos += 46 + n
  }
  assert.equal(offset, zip.readUInt32LE(end + 16))
  assert.deepEqual([...files.keys()], ['NOTICE.txt', 'game.json', 'index.html', 'logic.js'])
  assert.match(files.get('NOTICE.txt'), /Permission is hereby granted/)
  assert.doesNotMatch(files.get('game.json'), /private@/)
  assert.equal(JSON.parse(files.get('game.json')).i18n['pt-BR'].title, 'Pontos')
  zip[30] ^= 1
  assert.notEqual(sha(zip), card.sha256)
})

test('fail closed on selection, rights, revision, digest and key', t => {
  const { repo, approval, policy, out } = fixture(t)
  for (const patch of [{ revision: 0 }, { upstreamRevision: 'HEAD' }, { allowlist: [] }, { allowlist: [approval, approval] },
    ...[{ digest: 'stale' }, { original: false }, { redistributableAndEditable: false }, { playtested: false },
      { id: '../dots' }, { id: 'tidebreaker' }].map(change => ({ allowlist: [{ ...approval, ...change }] }))]) {
    assert.throws(() => publish(repo, { ...policy, ...patch }, privateKey, out))
  }
  assert.throws(() => publish(repo, policy, publicKey, out))
  assert.ok(!existsSync(out))
})

test('reject unreviewed resources, tampering and third-party claims', t => {
  for (const change of [(f, r) => r[0].license = 'unknown', (f, r) => r[0].origin = 'open-source-licensed',
    f => f['index.html'] += 'changed', f => f['extra.js'] = '0', f => delete f['index.html']]) {
    const { repo, policy, out } = fixture(t, change)
    assert.throws(() => publish(repo, policy, privateKey, out), /review failed/)
    assert.ok(!existsSync(out))
  }
})

test('ZIP paths must be portable and unambiguous', () => {
  for (const name of ['../x', '/x', 'NUL.js', 'a\\b', 'A.js', 'a.js/b']) {
    assert.throws(() => store(new Map(['a.js', name].map(n => [n, Buffer.from('x')]))))
  }
})

test('LFS identity and pre-SDK hashes explain provenance but never authorize release', t => {
  const { repo, out, policy, report } = fixture(t, (files, records) => {
    const oid = sha('abc')
    files['image.jpg'] = `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize 3\n`
    records.push({ ...records[0], path: 'image.jpg', sha256: oid })
  })
  const item = report.templates[0]
  assert.equal(item.hashesChecked.pointerOnly, 1)
  assert.ok(item.staticPass && !item.localCandidate && !item.approved)
  assert.throws(() => publish(repo, policy, privateKey, out), /review failed/)
  const original = 'const dots = 1;\n'
  const files = new Map([
    ['src/main.js', Buffer.from(`import { bootstrapGameSdk } from './sdk.js';\n${original}bootstrapGameSdk('dots');\n`)],
    ['src/sdk.js', Buffer.from('export function bootstrapGameSdk() {}')],
    ['provenance.json', Buffer.from(JSON.stringify({ schemaVersion: 1, project: { id: 'dots' }, files: [
      { path: 'src/main.js', sha256: sha(original), license: 'MIT', origin: 'original-authored' },
    ] }))],
  ])
  const result = inspect('dots', files)
  assert.equal(result.hashesChecked.beforeSdk, 1)
  assert.ok(result.reasons.includes('sdk-changed-source') && result.reasons.includes('sdk-license-required'))
  files.set('src/main.js', Buffer.from(original + 'changed'))
  assert.equal(inspect('dots', files).hashesChecked.mismatch, 1)
})

test('signed release over loopback → real desktop cache: cold, warm, tampering and offline reopen', async t => {
  const { repo, policy, out } = fixture(t)
  publish(repo, policy, privateKey, out)
  const requests = []
  let corrupt = false
  const server = createServer(({ url }, res) => {
    requests.push(url)
    if (!/^\/(catalog|packs\/[a-f0-9]{64}\.zip|covers\/[a-f0-9]{64}\.webp)$/.test(url)) return res.writeHead(404).end()
    const data = readFileSync(join(out, url === '/catalog' ? 'catalog.json' : url.slice(1)))
    if (corrupt && url.endsWith('.zip')) data[0] ^= 1
    res.end(data)
  })
  server.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const options = { baseUrl: `http://127.0.0.1:${server.address().port}/`, publicKey, cacheDir: join(repo, 'cache') }
  const cache = createGameTemplateCache(options)
  const [card] = await cache.catalog()
  assert.deepEqual(requests, ['/catalog'])
  const resolve = cache => cache.resolve('dots', '1.0')
  const { entry, files } = await resolve(cache)
  assert.deepEqual(entry, card)
  assert.equal(files.get('index.html').toString(), '<canvas></canvas>')
  assert.ok(files.has('NOTICE.txt') && files.has('logic.js'))
  assert.equal(await cache.cover('dots', '1.0'), `data:image/webp;base64,${cover.toString('base64')}`)
  assert.deepEqual((await resolve(cache)).files, files)
  assert.equal(requests.length, 3)
  const bad = createGameTemplateCache({ ...options, cacheDir: join(repo, 'bad') })
  corrupt = true
  await assert.rejects(resolve(bad), /SHA256/)
  await assert.rejects(createGameTemplateCache({ ...options, cacheDir: join(repo, 'wrong-key'),
    publicKey: generateKeyPairSync('ed25519').publicKey }).catalog(), /signature/)
  await new Promise(done => server.close(done))
  assert.deepEqual((await resolve(createGameTemplateCache(options))).files, files)
})
