import {execFileSync} from 'node:child_process'
import {snapshot,inspect,sha} from './source.mjs'

export function review25(repo,input){
  const revision='020b931b7f74a6dec20cd546a1f70a322748a5ca'
  const pre='4a5b8ff98356923aa3fc1a6b4cfa9856448b014a'
  const ids=new Set(input.review.filter(r=>r.unrecorded).map(r=>r.id))
  if(input.revision!==revision||ids.size!==25)throw Error('Unexpected review set')
  const git=(...args)=>execFileSync('git',['-C',repo,...args])
  git('merge-base','--is-ancestor',pre,revision)
  const license=git('show',`${pre}:LICENSE`)
  if(!license.equals(git('show',`${revision}:LICENSE`))||!/Apache License\s+Version 2\.0/.test(license))throw Error('Check license')
  const old=snapshot(repo,pre,ids).games, now=snapshot(repo,revision,ids).games
  const rows=[],candidates=new Map()
  for(const id of ids){
    const files=new Map(old.get(id)),latest=now.get(id)
    if(!files.has('index.html')||files.has('sdk.js')||!latest.has('sdk.js'))throw Error(id)
    const paths=new Set([...files.keys(),...latest.keys()])
    const inventory=[...paths].map(path=>({path,beforeSdk:files.has(path)?sha(files.get(path)):null,current:latest.has(path)?sha(latest.get(path)):null}))
    const history=git('log','--format=%H %s',revision,'--',`templates/games/${id}/`).toString().trim().split('\n')
    files.delete('cover.webp')
    const code=[...files].filter(([n])=>/\.(js|html|css)$/.test(n)).map(([,b])=>b.toString()).join('\n')
    const info=inspect(id,files), blockers=[]
    const media=[...files.keys()].filter(n=>!/[.](?:html|css|js|md|json)$/.test(n))
    if(media.length)blockers.push('media-rights')
    if(/@license|copyright|base64,|https?:\/\//i.test(code))blockers.push('embedded-dependency')
    if(/cover\.webp/i.test(code))blockers.push('runtime-cover')
    if(!info.selfTestHook||!code.includes('runSelfTests')||!code.includes('getState'))blockers.push('legacy-api')
    blockers.push(...info.reasons.filter(r=>!['invalid-provenance','unrecorded-resources'].includes(r)))
    const eligible=!blockers.length&&['castle-crush','drift-dash','merge-bakery','sort-stack'].includes(id)&&[...files.keys()].sort().join()==='game.json,index.html,logic.js'
    rows.push({id,pre,repositoryLicenseSha256:sha(license),inventory,history,media,blockers,eligible,digest:info.digest,scope:'local-test-only'})
    if(eligible)candidates.set(id,files)
  }
  return {rows,candidates}
}
