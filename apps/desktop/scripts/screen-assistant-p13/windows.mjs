// Real-window integration test. Only changes the position of named, signed
// applications. No document access, input, screenshots or microphone.
import {app} from "electron";
import {resolve,join} from "node:path";
import assert from "node:assert/strict";
import {applicationDirectory} from "../../electron/screen-assistant/app-directory.mjs";
import {launchProbe} from "../../electron/screen-assistant/probe.mjs";
app.dock.hide();
async function run(){
  await app.whenReady();
  const pkg=process.argv.find(a=>a.endsWith(".app"));
  const root=pkg?resolve(pkg,"Contents/Resources"):resolve(import.meta.dirname,"../../resources");
  const p=launchProbe(join(root,"helpers/JuggleWork Computer Use.app/Contents/MacOS/ComputerUse"),()=>{},()=>{},false,true,true,true,true,true);
  try {
    assert.ok((await p.ready).operations);
    const dir=applicationDirectory((await p.catalog()).additional);
    let failed=0;
    for (const name of ["词典","访达","文本编辑","国际象棋","活动监视器","日历"]) {
      try {
        const {token,cold}=await p.activateApp(({"访达":"finder","文本编辑":"editor"})[name] ?? dir.resolve("打开"+name).app);
        for(const side of ["left","right","center"]) {
          const {ticket}=await p.prepare(token,"axPlace",side);
          const result=await p.commit(token,ticket);
          assert.ok(result.verified && (await p.boundFocus(token)).focused);
          console.log(JSON.stringify({name,cold,side,verified:true}));
        }
      } catch(e) {failed++;console.error(name,e.message);}
    }
    assert.equal(failed,0);
  } finally {p.close();}
}
run().then(()=>app.exit(0),e=>{console.error(e);app.exit(1)});
