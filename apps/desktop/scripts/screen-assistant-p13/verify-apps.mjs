// Explicit local integration test. Fixed final text, real native app actions.
// Run only on a test desktop. Alters Activity Monitor tab, Clock tab, Calculator.
import {app} from "electron";
import {join,resolve} from "node:path";
import assert from "node:assert/strict";
app.dock.hide();
async function run() {
  const res=resolve(process.argv[2],"Contents/Resources");
  const dir=join(res,"app.asar/electron/screen-assistant");
  const {createScreenGuide}=await import(join(dir,"controller.mjs"));
  const {createVisionSession}=await import(join(dir,"vision.mjs"));
  const {launchProbe}=await import(join(dir,"probe.mjs"));
  const vision=createVisionSession(join(res,"vision"));
  const log=[];
  let id;
  const guide=createScreenGuide({
    crossApp:true,extended:true,dialogue:true,automaticCalculator:true,discoverApps:true,
    genericControls:true,visualTasks:true,modelTasks:true,robustTasks:true,vision,
    launch:(exe,key,failure,hotkey,...flags)=>launchProbe(exe,key,failure,false,...flags),
    binary:()=>join(res,"helpers/JuggleWork Computer Use.app/Contents/MacOS/ComputerUse"),
    trial:{configured:async()=>false,report:e=>{
      log.push(e);
      if(e.taskStage||e.repair||e.planner||e.outcome||e.drill||e.focusCheck||e.interruptSource||e.batch||e.visualCheck)console.log(JSON.stringify(e));
    }},
    publish(){},voice:m=>{if(m.kind==="start")id=m.id;}
  });
  try {
    guide.configure({operations:true,voiceEnabled:true});
    await guide.command({type:"open"});
    const {canVision,screenAllowed,operations,engine}=guide.state();
    console.log({canVision,screenAllowed,operations,engine});
    assert.ok(canVision&&screenAllowed&&operations,"Requires Screen Recording and Accessibility on test host");
    await guide.command({type:"crossStart",controls:true,tasks:true,drill:true});
    assert.ok(id);
    for(const kind of ["recording","endpoint","final"])
      await guide.voiceResult({kind,id,text:"先看内存再打开秒表最后算七加八"});
    assert.ok(log.some(e=>e.planner==="model"));
    assert.ok(log.some(e=>e.taskStage==="replanning"&&e.outcome==="stale_snapshot"));
    assert.deepEqual(log.filter(e=>e.outcome==="preparing").map(e=>e.appAction),["axPanel","tab"]);
    assert.equal(log.filter(e=>e.outcome==="verified").length,2);
    assert.equal(log.filter(e=>e.visualCheck).length,4);
    assert.ok(log.some(e=>e.verifiedKeys===4&&e.passed));
    assert.ok(log.some(e=>e.taskStage==="completed"));
    console.log(JSON.stringify({input:"fixed-text",microphone:false,realWindows:true,verified:true}));
  } finally {guide.close();vision.reset();}
}
app.whenReady().then(run).then(()=>app.exit(0),e=>{console.error(e);app.exit(1)});
