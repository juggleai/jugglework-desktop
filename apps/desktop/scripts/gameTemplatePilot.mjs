// Local compatibility probe only. No release credentials or publishing capability.
import { app, BrowserWindow, webContents } from 'electron'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { createJuggleGameRuntime } from '../electron/juggleGameRuntime.mjs'
import { snapshot, inspect, originalFiles, sha } from '../../../scripts/game-templates/source.mjs'
import { store } from '../../../scripts/game-templates/store.mjs'
import { selection } from '../../../scripts/game-templates/batches.mjs'
import { review } from '../../../scripts/game-templates/review105.mjs'
import { review25 } from '../../../scripts/game-templates/review25.mjs'
import { readFileSync } from 'node:fs'

const ids = ['animal-tower-stack','ball-laser-bounce','balloon-pop-frenzy','beach-soccer-pro','blossom-garden-sim','bottle-fill-puzzle','bug-sprint-2d','bus-queue-sort','cargo-train-puzzle','classic-sudoku-pro','color-jump-arcade','draw-maze-puzzle']
const revision = '020b931b7f74a6dec20cd546a1f70a322748a5ca'
const [, , repo, report] = process.argv
const {selected,skipped}=selection(process.argv)
if(selected) ids.splice(0,ids.length,...selected.keys())
const temp = await mkdtemp(join(tmpdir(),'jw-pilot-'))
app.setPath('userData',temp)
app.on('window-all-closed',()=>{})
async function verifyView() {
  const wc = webContents.getAllWebContents().find(w=>w.getURL().includes('.jugglegame.invalid/'))
  if (!wc) throw Error('Missing view')
  const ok = await wc.executeJavaScript(`(async()=>{
    const api=window.__omGame;
    if(!api || !document.querySelector('canvas') || !api.getState()) return false;
    const tests=await api.runSelfTests();
    const checks=Object.values(tests??{});
    return checks.length>0 && checks.every(t=>t.pass===true || t.ok===true);
  })()`)
  if (!ok) throw Error('Self-tests or rendering failed')
}
async function run() {
  await app.whenReady()
  const reviewer=new Map([['--review105',review],['--review25',review25]]).get(process.argv[4])
  const audit=reviewer?reviewer(repo,JSON.parse(readFileSync(process.argv[5]))):null
  const games=audit?.candidates??snapshot(repo,revision,new Set(ids)).games
  if(audit) ids.splice(0,ids.length,...games.keys())
  const win = new BrowserWindow({show:false})
  const runtime = createJuggleGameRuntime({getWindow:()=>win,resolveWorkspace:async()=>temp,moduleRoot:fileURLToPath(new URL('../resources/juggleGame/',import.meta.url))})
  const lease=randomUUID(), results=[]
  try {
    await runtime.open('pilot',lease)
    for(const id of ids) {
      const result={id,preview:false,created:false,reopened:false}
      results.push(result)
      try {
        const files=originalFiles(id,games.get(id))
        const info=inspect(id,files)
        if(!info.localCandidate || (audit?!audit.rows.some(r=>r.id===id&&r.eligible&&r.digest===info.digest):info.reasons.length)) throw Error('Source not eligible for pilot')
        result.digest=info.digest
        files.delete('cover.webp')
        files.set('NOTICE.txt',Buffer.from('Local compatibility test only; not approved for redistribution.'))
        const zip=store(files)
        const entry={id,title:info.game.title,description:info.game.description,genre:info.game.genre,orientation:info.game.orientation,kind:'template',license:'Local evaluation only',logic:info.logic,version:revision,sha256:sha(zip),bytes:zip.length}
        const verifiedTemplate={entry,files:Array.from(files,([name,data])=>({name,data}))}
        await runtime.act(lease,{kind:'try-template',templateId:id,version:revision,verifiedTemplate})
        await verifyView();result.preview=true
        const {project}=await runtime.act(lease,{kind:'remix',title:entry.title,templateId:id,verifiedTemplate})
        result.created=project.remixOf===id
        await runtime.act(lease,{kind:'open',id:project.id})
        await verifyView();result.reopened=true
      } catch(e) { result.error=String(e.message).split('\n')[0].replaceAll(temp,'[temp]').slice(0,140) }
      console.log(id,result.error || 'PASS')
    }
    await writeFile(report,JSON.stringify({revision,published:false,results,skipped,review:audit?.rows},null,2)+'\n')
    return results.every(r=>r.preview&&r.created&&r.reopened)?0:1
  } finally {runtime.close(lease);win.destroy()}
}
run().catch(e=>{console.error(e.message);return 1}).then(async code=>{await rm(temp,{recursive:true,force:true,maxRetries:3}).catch(()=>{});app.exit(code)})
