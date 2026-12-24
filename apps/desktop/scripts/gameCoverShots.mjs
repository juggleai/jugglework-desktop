import {app,BrowserWindow,webContents} from 'electron'
import {mkdtemp,rm,mkdir,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID,createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {createJuggleGameRuntime} from '../electron/juggleGameRuntime.mjs'
import {configuredTemplates} from '../electron/gameTemplateDefaults.mjs'

const root=await mkdtemp(join(tmpdir(),'jw-shots-')),out=process.argv[2]
app.setPath('userData',root)
app.commandLine.appendSwitch('force-device-scale-factor','1')
app.on('window-all-closed',()=>{})
async function run(){
  await app.whenReady()
  await mkdir(out,{recursive:true})
  const local=process.argv[3] && `http://127.0.0.1:${Number(process.argv[3])}`
  const cache=configuredTemplates(root,local?{JUGGLEWORK_GAME_TEMPLATE_URL:local,JUGGLEWORK_GAME_TEMPLATE_PUBLIC_KEY:process.argv[4]}:{})
  const all=await cache.catalog()
  if(local?![4,21,79].includes(all.length):all.length!==334) throw Error('Incomplete catalog')
  const win=new BrowserWindow({show:false,useContentSize:true,width:800,height:800})
  await win.loadURL('about:blank')
  const lease=randomUUID(), records=[]
  const runtime=createJuggleGameRuntime({getWindow:()=>win,resolveWorkspace:async()=>root,moduleRoot:fileURLToPath(new URL('../resources/juggleGame/',import.meta.url))})
  try {
    await runtime.open('shots',lease)
    for(const t of all.filter(t=>!t.coverSha256)) {
      try {
        const {entry,files}=await cache.resolve(t.id,t.version)
        const verifiedTemplate={entry,files:Array.from(files,([name,data])=>({name,data}))}
        const [width,height]=t.orientation==='portrait'?[450,800]:[800,450]
        runtime.layout(lease,{x:0,y:0,width,height})
        await runtime.act(lease,{kind:'try-template',templateId:t.id,version:t.version,verifiedTemplate})
        runtime.layout(lease,{x:0,y:0,width,height})
        const wc=webContents.getAllWebContents().find(w=>w.getURL().includes('.jugglegame.invalid/'))
        wc.setBackgroundThrottling(false)
        await delay(850)
        // Templates without the self-test hook (batch8) are accepted once a canvas or visible content has rendered.
        const ready=process.env.JW_SHOT_LENIENT==='1'?'Boolean(document.querySelector("canvas") || document.body?.innerText.trim().length > 20)':'Boolean(window.__omGame?.getState() && document.querySelector("canvas"))'
        if(!await wc.executeJavaScript(ready)) throw Error('not ready')
        const shot=await wc.capturePage(undefined,{stayHidden:true})
        const pixels=shot.toBitmap(),colors=new Set()
        for(let i=0;i<pixels.length;i+=68) colors.add(pixels.readUInt32LE(i))
        if(colors.size<12||shot.getSize().width%width||shot.getSize().height%height||shot.getSize().width/width!==shot.getSize().height/height)throw Error('empty or incorrect frame '+colors.size+' '+shot.getSize().width+'x'+shot.getSize().height+' want '+width+'x'+height)
        // Transcode the compositor screenshot in the isolated, blank host, not in game code.
        const url=await win.webContents.executeJavaScript(`(async()=>{const img=new Image();img.src=${JSON.stringify(shot.toDataURL())};await img.decode();const c=document.createElement('canvas');c.width=${width};c.height=${height};c.getContext('2d').drawImage(img,0,0,${width},${height});return c.toDataURL('image/webp',0.87)})()`)
        if(!url.startsWith('data:image/webp;base64,'))throw Error('encoding')
        const bytes=Buffer.from(url.split(',')[1],'base64'),hash=createHash('sha256').update(bytes).digest('hex')
        await writeFile(join(out,hash+'.webp'),bytes)
        records.push({id:t.id,pack:t.sha256,hash,width,height,colors:colors.size,bytes:bytes.length})
      } catch(e){console.error(t.id,e.message)}
    }
    await writeFile(join(out,'shots.json'),JSON.stringify(records,null,2))
    console.log(records.length,'captured',new Set(records.map(r=>r.hash)).size,'unique')
  }finally{runtime.close(lease);win.destroy()}
}
run().then(()=>0,e=>{console.error(e);return 1}).then(async code=>{await rm(root,{recursive:true,force:true,maxRetries:3}).catch(()=>{});app.exit(code)})
