import { readFileSync, existsSync, writeFileSync } from 'node:fs'
import { generateKeyPairSync, createPublicKey, verify } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { publish } from './publish.mjs'
import { canonical, sha } from './source.mjs'
import { selection } from './batches.mjs'

const [, ,repo,report,dir,mode] = process.argv
const {selected:batch,prefix}=selection(process.argv)
const genres=['casual','arcade','casual','sports','simulation','puzzle','platformer','puzzle','puzzle','puzzle','platformer','puzzle']
const ids='animal-tower-stack ball-laser-bounce balloon-pop-frenzy beach-soccer-pro blossom-garden-sim bottle-fill-puzzle bug-sprint-2d bus-queue-sort cargo-train-puzzle classic-sudoku-pro color-jump-arcade draw-maze-puzzle'.split(' ')
if(batch){ids.splice(0,ids.length,...batch.keys());genres.splice(0,genres.length,...batch.values())}
const {revision,results}=JSON.parse(readFileSync(report))
if(revision!=='020b931b7f74a6dec20cd546a1f70a322748a5ca'||results.length!==ids.length) throw Error('pilot mismatch')
const allowlist=results.map(({id,digest,preview,created,reopened},i)=>{
  if(id!==ids[i] || !preview || !created || !reopened) throw Error('missing pilot evidence')
  return {id,digest,version:'1.0.0',genre:genres[i],license:'MIT',copyright:'Copyright (c) OpenGame contributors',original:true,redistributableAndEditable:true,playtested:preview,creationTested:created&&reopened}
})
const pubFile=join(dir,'pilot-public.pem')
if(!existsSync(dir)) {
  // Single immutable pilot release. No production signing key is created or stored.
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  publish(repo,{revision:1,upstreamRevision:revision,allowlist},privateKey,dir)
  writeFileSync(pubFile,publicKey.export({type:'spki',format:'pem'}),{flag:'wx'})
}
const pub=createPublicKey(readFileSync(pubFile))
const catalog=readFileSync(join(dir,'catalog.json'))
const envelope=JSON.parse(catalog), payload=Buffer.from(envelope.payload,'base64')
if(!verify(null,payload,pub,Buffer.from(envelope.signature,'base64'))) throw Error('signature')
const items=JSON.parse(payload).templates, objects=new Map()
if(items.length!==ids.length) throw Error('invalid catalog')
for(const [i,item] of items.entries()) {
  if(item.id!==canonical(ids[i])||!(/^[a-f0-9]{64}$/.test(item.sha256))||(item.coverSha256!==undefined&&!/^[a-f0-9]{64}$/.test(item.coverSha256))) throw Error(`invalid object ${item.id}`)
  objects.set(`packs/${item.sha256}.zip`,item.sha256)
  if(item.coverSha256) objects.set(`covers/${item.coverSha256}.webp`,item.coverSha256)
}
const tag=sha(catalog).slice(0,16)
objects.set('catalog',sha(catalog))
console.log('Pilot',tag,objects.size,'objects')
for(const [name,hash] of objects) {
  const file=join(dir,name==='catalog'?'catalog.json':name)
  const data=readFileSync(file)
  if(sha(data)!==hash) throw Error('local digest mismatch')
  if(mode!=='--upload') continue
  const key=prefix+name
  const mime=name.endsWith('.zip')?'application/zip':name.endsWith('.webp')?'image/webp':'application/json'
  const put=()=>execFileSync('qshell',['fput','jugglework',key,file,'--mimetype',mime],{stdio:'ignore',timeout:30000})
  try {put()} catch { console.warn('Checking existing object',name) }
  const response=await fetch('https://downloads.jugglework.cn/'+key,{redirect:'error',signal:AbortSignal.timeout(20000)})
  if(!response.ok||sha(Buffer.from(await response.arrayBuffer()))!==hash) throw Error(`verification failed: ${name} HTTP ${response.status}`)
  console.log('verified',name,data.length)
}
