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
    const {recoveryPlan}=await import(join(dir,"model-planner.mjs"));
    const {locateAccessible}=await import(join(dir,"task-vision.mjs"));
    const signal=AbortSignal.timeout(40000);
    const context={probe,token,vision,goal:{labels:["交换项目"],roles:["AXButton"]},signal};
    const original=await locateControl(context);
    await probe.clear(token);
    await assert.rejects(probe.checkVision(token,original.snapshot),e=>e.message==="stale_snapshot");
    const repair=await recoveryPlan({failure:"stale_snapshot",action:"axClick",remaining:[],generate:vision.structured,signal});
    assert.ok(["observe","accessibility"].includes(repair));
    const found=await (repair==="observe"?locateControl:locateAccessible)(context);
    assert.notEqual(original.snapshot,found.snapshot);
    const {shown}=await probe.mark(token,found.snapshot,found.ref);
    const scan=await probe.scan(token,true);
    const control=scan.elements.find(e=>e.ref===found.ref);
    assert.equal(shown,true);
    assert.equal(control?.label,"交换项目");
    console.log(JSON.stringify({localModel:true,helperDemo:true,expired:true,repair,freshSnapshot:true,marked:shown,role:control.role,ms:Math.round(performance.now()-start)}));
  } finally {
    vision.reset();
    probe.close();
  }
}
run().then(()=>app.exit(0),e=>{console.error(e);app.exit(1);});
