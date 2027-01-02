// Exercise the packaged model against a fixed, helper-owned demo only.
// No real-app write, microphone input or mock transcript.
import {app} from "electron";
import {join, resolve} from "node:path";
import assert from "node:assert/strict";
app.dock.hide();
async function run() {
  await app.whenReady();
  const res=resolve(process.argv[2],"Contents/Resources");
  const dir=join(res,"app.asar/electron/screen-assistant");
  const {launchProbe}=await import(join(dir,"probe.mjs"));
  const {createVisionSession}=await import(join(dir,"vision.mjs"));
  const {locateControl}=await import(join(dir,"task-vision.mjs"));
  const vision=createVisionSession(join(res,"vision"));
  const probe=launchProbe(join(res,"helpers/JuggleWork Computer Use.app/Contents/MacOS/ComputerUse"),()=>{},()=>{},false,false,true,true);
  try {
    await probe.ready; console.log("ready");
    const {token}=await probe.demo(); console.log("demo");
    await probe.startVision(token); console.log("vision");
    await new Promise(resolve=>setTimeout(resolve,1400));
    const start=performance.now();
    const found=await locateControl({probe,token,vision,goal:{labels:["交换项目"],read:true},signal:AbortSignal.timeout(40000)});
    console.log("found",found.ref);
    const {shown}=await probe.mark(token,found.snapshot,found.ref);
    const scan=await probe.scan(token,true);
    const control=scan.elements.find(e=>e.ref===found.ref);
    assert.equal(shown,true);
    assert.equal(control?.label,"交换项目");
    console.log(JSON.stringify({localModel:true,helperDemo:true,marked:shown,role:control.role,ms:Math.round(performance.now()-start)}));
  } finally {
    vision.reset();
    probe.close();
  }
}
run().then(()=>app.exit(0),e=>{console.error(e);app.exit(1);});
