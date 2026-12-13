import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {createRequire} from 'node:module'
import {spawn,execFileSync} from 'node:child_process'
import {generateKeyPairSync,sign,createPublicKey} from 'node:crypto'
import {readFileSync,writeFileSync,existsSync,mkdtempSync,rmSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {publish} from './publish.mjs'
import {apache6} from './apache6.mjs'
import {sha} from './source.mjs'
import {createGameTemplateCache} from '../../apps/desktop/electron/gameTemplateCache.mjs'

const [repo,root,mode]=process.argv.slice(2)
const sixth=process.argv.includes('--batch6'), batch=sixth?'batch6':'batch5'
const out=resolve(root,`game-templates-${batch}-release`),shots=resolve(root,`${batch}-shots`)
const read=p=>JSON.parse(readFileSync(p))
const audit=read(join(root,sixth?'opengame-review25.json':'opengame-review105.json'))
const allowlist=audit.results.map(r=>{
  assert(r.preview&&r.created&&r.reopened&&audit.review.some(x=>x.eligible&&x.id===r.id&&x.digest===r.digest))
  if(sixth)return {id:r.id}
  return {id:r.id,digest:r.digest,version:'1.0.0',license:'MIT',copyright:'Copyright (c) OpenGame contributors',playtested:true,creationTested:true,redistributableAndEditable:true}
})
assert.equal(allowlist.length,sixth?4:79)
const catalog=join(out,'catalog.json'),pem=join(out,'public.pem')
const temp=mkdtempSync(join(tmpdir(),'batch5-'))
const server=createServer((req,res)=>{
  const name=req.url.slice(1)
  if(name==='catalog'||/^(packs\/[a-f0-9]{64}\.zip|covers\/[a-f0-9]{64}\.webp)$/.test(name)){
    const file=name==='catalog'?catalog:join(out,name)
    if(existsSync(file))return res.end(readFileSync(file))
  }
  res.writeHead(404).end()
})
server.listen(0,'127.0.0.1');await once(server,'listening')
const baseUrl=`http://127.0.0.1:${server.address().port}`
try{
  if(mode==='build'){
    const {privateKey,publicKey}=generateKeyPairSync('ed25519')
    const env=sixth?apache6(repo,read(join(root,'opengame-review105.json')),audit,out,privateKey):publish(repo,{revision:1,upstreamRevision:audit.revision,allowlist,reviewInput:read(join(root,'opengame-batch4.json'))},privateKey,out)
    const data=JSON.parse(Buffer.from(env.payload,'base64'))
    const desktop=resolve('apps/desktop')
    const electron=createRequire(join(desktop,'package.json'))('electron')
    const child=spawn(electron,['scripts/gameCoverShots.mjs',shots,String(server.address().port),publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64')],{cwd:desktop,env:{...process.env,ELECTRON_RUN_AS_NODE:undefined},stdio:'inherit',timeout:160000})
    assert.equal((await once(child,'exit'))[0],0)
    const frames=read(join(shots,'shots.json'))
    assert.equal(new Set(frames.map(f=>f.hash)).size,sixth?4:8)
    for(const t of data.templates.filter(x=>!x.coverSha256)){
      const frame=frames.find(x=>x.id===t.id&&x.pack===t.sha256)
      assert(frame&&/^[a-f0-9]{64}$/.test(frame.hash),t.id)
      const bytes=readFileSync(join(shots,frame.hash+'.webp'))
      assert.equal(sha(bytes),frame.hash)
      writeFileSync(join(out,'covers',frame.hash+'.webp'),bytes,{flag:'wx'})
      t.coverSha256=frame.hash
    }
    const payload=Buffer.from(JSON.stringify(data))
    writeFileSync(catalog,JSON.stringify({payload:payload.toString('base64'),signature:sign(null,payload,privateKey).toString('base64')}))
    writeFileSync(pem,publicKey.export({format:'pem',type:'spki'}),{flag:'wx'})
  }
  const publicKey=createPublicKey(readFileSync(pem))
  const cache=createGameTemplateCache({baseUrl,publicKey,cacheDir:temp})
  const items=await cache.catalog(),objects=new Map()
  assert.deepEqual(items.map(t=>t.id),allowlist.map(t=>t.id))
  let three=0
  for(const t of items){
    const {files}=await cache.resolve(t.id,t.version)
    const notice=files.get('NOTICE.txt')
    const row=audit.review.find(x=>x.id===t.id)
    if(sixth){
      assert.equal(t.license,'Apache-2.0')
      assert.equal(sha(files.get('LICENSE')),row.repositoryLicenseSha256)
      assert(notice.includes(row.pre))
      for(const p of ['index.html','logic.js'])assert.equal(sha(files.get(p)),row.inventory.find(x=>x.path===p).beforeSdk)
    }
    const vendor=sixth?[]:row.vendor
    if(vendor.length){
      three++
      for(const [name,digest] of vendor){
        const data=name.endsWith('.txt')?notice.subarray(notice.indexOf('The MIT License\n\nCopyright © 2010-2024 three.js authors')):files.get(name)
        assert.equal(sha(data),digest,t.id)
      }
    }
    await cache.cover(t.id,t.version)
    objects.set('packs/'+t.sha256+'.zip',t.sha256)
    objects.set('covers/'+t.coverSha256+'.webp',t.coverSha256)
  }
  assert.equal(three,sixth?0:70)
  console.log('verified',items.length,three,objects.size,publicKey.export({type:'spki',format:'der'}).toString('base64'))
  if(mode==='upload'){
    objects.set('catalog',sha(readFileSync(catalog)))
    for(const [name,hash] of objects){
      const file=name==='catalog'?catalog:join(out,name),key=`game-templates/v1/${batch}/`+name
      assert.equal(sha(readFileSync(file)),hash)
      const mime=name==='catalog'?'application/json':name.endsWith('.zip')?'application/zip':'image/webp'
      try{execFileSync('qshell',['fput','jugglework',key,file,'--mimetype',mime],{stdio:'ignore',timeout:30000})}catch{console.warn('Checking existing',name)}
      const response=await fetch('https://downloads.jugglework.cn/'+key,{redirect:'error',signal:AbortSignal.timeout(30000)})
      assert(response.ok&&sha(Buffer.from(await response.arrayBuffer()))===hash,name)
    }
    console.log('published',objects.size)
  }
}finally{server.close();rmSync(temp,{recursive:true,force:true})}
