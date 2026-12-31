import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { builtins, canonical, inspect, snapshot, sourceId } from './source.mjs'

export function inventory(repo, upstreamRevision) {
  const { games, downloads, resolvedPointers, resolvedBytes, uniqueObjects } = snapshot(repo, upstreamRevision)
  const templates = [], seen = new Map()
  for (const [raw, files] of games) {
    const { game, ...item } = inspect(raw, files)
    const id = canonical(raw), builtin = builtins.has(raw)
    const duplicateOf = seen.get(item.resourceDigest) ?? null
    if (item.resourceDigest && !duplicateOf) seen.set(item.resourceDigest, id)
    const hint = downloads[raw]
    const download = !hint ? 'none' : /^https:\/\//.test(hint.url) && /^[a-f0-9]{64}$/.test(hint.sha256) &&
      Number.isSafeInteger(hint.bytes) && hint.bytes > 0 ? 'indexed-unverified' : 'incomplete'
    const next = builtin ? 'retain-builtin' : !item.entry ? 'obtain-authorized-source' : duplicateOf ? 'compare-duplicates'
      : item.lfsPointers ? 'obtain-and-verify-lfs' : item.reasons.length ? 'resolve-blockers' : 'review-rights-and-test'
    templates.push({ source: 'opengame', upstreamRevision, upstreamId: sourceId(raw) ? raw : null, id,
      ...item, builtin, duplicateOf, download, rights: 'unreviewed', approved: false, playtest: 'not-run', creation: 'not-run',
      status: 'unpublished', next })
  }
  const count = predicate => templates.filter(predicate).length
  const sum = key => templates.reduce((n, t) => n + t[key], 0)
  const blockers = {}
  for (const { reasons } of templates) {
    for (const reason of reasons) blockers[reason] = (blockers[reason] ?? 0) + 1
  }
  const summary = { total: templates.length, resolvedPointers, resolvedBytes, uniqueObjects, distinctResourcesOrMissing: count(t => !t.duplicateOf),
    builtin: count(t => t.builtin), missingEntry: count(t => !t.entry), indexedMissing: count(t => !t.entry && t.download === 'indexed-unverified'),
    provenance: count(t => t.provenance), records: sum('records'), staticPass: count(t => t.staticPass),
    localCandidate: count(t => t.localCandidate), approved: 0, lfsPointers: sum('lfsPointers'), lfsBytes: sum('lfsBytes'),
    hashesChecked: Object.fromEntries(Object.keys(templates[0]?.hashesChecked ?? {}).map(key =>
      [key, templates.reduce((n, t) => n + t.hashesChecked[key], 0)])),
    hook: count(t => t.selfTestHook), logic: count(t => t.logic), worker: count(t => t.worker), fetch: count(t => t.fetch),
    localCover: count(t => t.cover === 'local'), remoteCover: count(t => t.cover === 'remote'),
    coverBytes: sum('coverBytes'), bytes: sum('bytes'), storeBytes: sum('storeBytes'), blockers, published: 0 }
  return { schemaVersion: 1, upstreamRevision, onlineComparison: 'snapshot-unavailable',
    staticBasis: 'Card, nonempty index and Git tree budget only. localCandidate additionally excludes LFS pointers. Neither verifies runtime or rights.',
    storeBasis: 'raw Git files except cover.webp, before normalization and NOTICE, including incomplete items', summary, templates }
}

if (import.meta.main) {
  try {
    const [, , repo, commit, out] = process.argv
    if (!out) throw Error()
    const result = inventory(repo, commit)
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, JSON.stringify(result, null, 2) + '\n')
    console.log(result.summary)
  } catch {
    console.error('盘点失败：node inventory.mjs <repo> <commit> <report.json>')
    process.exitCode = 1
  }
}
