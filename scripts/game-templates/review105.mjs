import {execFileSync} from 'node:child_process'
import {snapshot,originalFiles,inspect,sha} from './source.mjs'

const license='4c40a1ef62450b857c3b2aaf294936304cd552d965fbcd9d32d4c5bcf4ba4454'
const modules=new Set(['08fd7545d13d2c7fb65ab691530a802dafefd638596501854f267d0fb13c39e7','4175558310e18e9ff4afbcb1fa52fe638c630f1a1e6eaa4719ee236ed8d60cf5','96253ee7e0a95b448eab2a94754641831741313f5270f93dcfce09b8fe450e10'])
export function review(repo,input){
  const {revision,skipped}=input
  if(revision!=='020b931b7f74a6dec20cd546a1f70a322748a5ca')throw Error('revision')
  const ids=new Set(skipped.filter(({reasons:r})=>!r.includes('missing-entry')&&!r.includes('rights-review')&&r.some(x=>!['sandbox-review','not-local'].includes(x))).map(x=>x.id))
  const {games}=snapshot(repo,revision,ids), candidates=new Map(), rows=[]
  if(ids.size!==105||games.size!==105)throw Error('review selection')
  const git=(...args)=>execFileSync('git',['-C',repo,...args],{maxBuffer:16777216})
  for(const [id,raw] of games){
    let files=originalFiles(id,raw)
    const records=JSON.parse(files.get('provenance.json')??'{}').files??[]
    const row={id,before:inspect(id,files).reasons,mismatches:[],vendor:[],eligible:false}
    rows.push(row)
    if(!records.length){row.unrecorded=[...files.keys()];continue}
    const restored=new Map(files)
    for(const r of records){
      if(sha(files.get(r.path))===r.sha256)continue
      const m={path:r.path,expected:r.sha256,actual:sha(files.get(r.path))}
      row.mismatches.push(m)
      const p=`templates/games/${id}/${r.path}`
      for(const commit of git('log','--format=%H','--diff-filter=AM',revision,'--',p).toString().trim().split('\n').filter(Boolean)){
        const b=git('show',`${commit}:${p}`)
        if(sha(b)===r.sha256){m.commit=commit;restored.set(r.path,b);break}
      }
    }
    if(row.mismatches.some(m=>!m.commit))continue
    if(restored.has('src/sdk.js')&&row.mismatches.some(m=>m.path==='src/main.js')&&!records.some(r=>r.path==='src/sdk.js'))restored.delete('src/sdk.js')
    files=restored
    const info=inspect(id,files)
    row.digest=info.digest
    const own=new Map(files),vendor=new Map()
    for(const r of records)if(r.origin==='open-source-licensed'&&r.license==='MIT'&&r.path.startsWith('vendor/')){
      vendor.set(r.path,r.sha256);own.delete(r.path);row.vendor.push([r.path,r.sha256])
    }
    const module=vendor.get('vendor/three.module.min.js')
    const three=vendor.get('vendor/LICENSE-three.txt')===license&&((vendor.size===2&&modules.has(module))||(vendor.size===3&&module==='cd40667e0fbf561cb8f1659f11ba267bb44e77a3774c88e25b20f74673fd8ee2'&&vendor.get('vendor/three.core.min.js')==='e5095029b707a44996205b1b4f56a247a56a2d4353f83a21348579f69fe39e7b'))
    row.after=info.reasons
    const clean=records.every(r=>vendor.has(r.path)||['original-authored','original-generated-ai'].includes(r.origin))
    if(!clean||!info.localCandidate||info.licenses.join()!=='MIT'||info.hashesChecked.exact!==records.length||inspect(id,own).reasons.includes('sandbox-review'))continue
    if(info.reasons.length&&(!three||info.reasons.some(r=>!['non-original-or-unknown','sandbox-review'].includes(r))))continue
    row.eligible=true;candidates.set(id,files)
  }
  return {rows,candidates}
}
