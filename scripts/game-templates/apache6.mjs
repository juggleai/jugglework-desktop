import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {sign} from 'node:crypto'
import {review25} from './review25.mjs'
import {sha} from './source.mjs'
import {store} from './store.mjs'

export function apache6(repo,input,evidence,out,key){
  const {rows,candidates}=review25(repo,input)
  assert.deepEqual([...candidates.keys()],['castle-crush','drift-dash','merge-bakery','sort-stack'])
  const templates=[]
  mkdirSync(out); for(const dir of ['packs','covers']) mkdirSync(join(out,dir))
  for(const [id,files] of candidates){
    const row=rows.find(r=>r.id===id)
    assert(evidence.results.some(r=>r.id===id&&r.digest===row.digest&&r.preview&&r.created&&r.reopened))
    const license=execFileSync('git',['-C',repo,'show',`${row.pre}:LICENSE`])
    assert.equal(sha(license),row.repositoryLicenseSha256)
    const {title,description,genre,orientation}=JSON.parse(files.get('game.json'))
    const card={id,title,description,genre,orientation,kind:'template',license:'Apache-2.0',logic:true,version:'1.0.0'}
    files.set('LICENSE',license)
    files.set('NOTICE.txt',Buffer.from(`OpenGame contributors — ${id}\nhttps://github.com/nexu-io/opengame/tree/${row.pre}/templates/games/${id}\nApache-2.0; see LICENSE. JuggleWork normalized game.json, omitted the original cover and used a gameplay screenshot. Source files index.html and logic.js unchanged from the pre-SDK revision.\n`))
    files.set('game.json',Buffer.from(JSON.stringify({...card,entry:'index.html',upstreamRevision:row.pre,modifiedBy:'JuggleWork: metadata normalized'},null,2)))
    const zip=store(files),hash=sha(zip)
    writeFileSync(join(out,'packs',hash+'.zip'),zip)
    templates.push({...card,bytes:zip.length,sha256:hash})
  }
  const payload=Buffer.from(JSON.stringify({schemaVersion:1,revision:1,templates,revoked:[]}))
  const envelope={payload:payload.toString('base64'),signature:sign(null,payload,key).toString('base64')}
  writeFileSync(join(out,'catalog.json'),JSON.stringify(envelope))
  return envelope
}
