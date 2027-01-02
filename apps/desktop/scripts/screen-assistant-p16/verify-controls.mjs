// macOS integration test of signed native Finder view changes and read-only draft preflight. No microphone,
// screen recording, process list, calendar event or other contents requested.
import {app} from "electron";
import {join,resolve} from "node:path";
import assert from "node:assert/strict";
import {launchProbe} from "../../electron/screen-assistant/probe.mjs";
app.dock.hide();
async function run(){
  await app.whenReady();
  const root=process.argv[2]?.endsWith(".app")?resolve(process.argv[2],"Contents/Resources"):resolve(import.meta.dirname,"../../resources");
  const p=launchProbe(join(root,"helpers/JuggleWork Computer Use.app/Contents/MacOS/ComputerUse"),()=>{},()=>{},false,true,true,true,true,true);
  try {
    const info=await p.ready;
    assert.ok(info.operations);
    const draft=process.argv.includes("--draft");
    const {token}=await p.activateApp(draft?"editor":"finder");
    if (draft) {
      const {state}=await p.inspect(token,"axDraft","15");
      console.log({state});
      assert.ok(["occupied","ready"].includes(state));
      return;
    }
    const current=async()=>{
      const selected=[];
      for(const view of ["图标","列表","分栏","画廊"]) {
        if ((await p.inspect(token,"axView",view)).state==="satisfied") selected.push(view);
      }
      assert.equal(selected.length,1);
      return selected[0];
    };
    const change=async view=>{
      const {ticket}=await p.prepare(token,"axView",view);
      assert.ok((await p.commit(token,ticket)).verified);
      assert.equal(await current(),view);
      console.log({verified:view});
    };
    const original=await current();
    try { await change(original==="列表"?"图标":"列表"); }
    finally { if (await current()!==original) await change(original); }
  } finally {p.close();}
}
run().then(()=>app.exit(0),e=>{console.error(e);app.exit(1)});
