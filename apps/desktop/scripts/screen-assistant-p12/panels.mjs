// macOS integration test of signed native toolbar actions. No microphone,
// screen recording, process list, calendar event or other contents requested.
import {app} from "electron";
import {join,resolve} from "node:path";
import assert from "node:assert/strict";
import {applicationDirectory} from "../../electron/screen-assistant/app-directory.mjs";
import {launchProbe} from "../../electron/screen-assistant/probe.mjs";
app.dock.hide();
async function run(){
  await app.whenReady();
  const root=process.argv[2]?.endsWith(".app")?resolve(process.argv[2],"Contents/Resources"):resolve(import.meta.dirname,"../../resources");
  const p=launchProbe(join(root,"helpers/JuggleWork Computer Use.app/Contents/MacOS/ComputerUse"),()=>{},()=>{},false,true,true,true,true,true);
  try {
    const info=await p.ready;
    assert.ok(info.operations);
    const dir=applicationDirectory((await p.catalog()).additional);
    const calendar=process.argv.includes("--calendar");
    const target=calendar?"日历":"活动监视器";
    const app=dir.resolve("打开"+target);
    assert.ok(app,target);
    const {token,cold}=await p.activateApp(app.app);
    console.log(JSON.stringify({target,cold}));
    for (const label of (calendar?["周","月"]:["内存","CPU"])) {
      const {ticket}=await p.prepare(token,"axPanel",label);
      const {verified}=await p.commit(token,ticket);
      assert.ok(verified);
      console.log(JSON.stringify({label,verified}));
    }
  } finally {p.close();}
}
run().then(()=>app.exit(0),e=>{console.error(e);app.exit(1)});
