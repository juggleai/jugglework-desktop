// Offline integration: real bundled language model, injected wrong visual
// nomination, simulated window and tickets. Never opens or writes a real app.
import assert from "node:assert/strict";
import {join,resolve} from "node:path";
import {createScreenGuide} from "../../electron/screen-assistant/controller.mjs";
import {createVisionSession} from "../../electron/screen-assistant/vision.mjs";
import {probeFixture} from "../../electron/screen-assistant/probe-fixture.mjs";
const model=createVisionSession(join(resolve(process.argv[2]),"Contents/Resources/vision"));
const vision=Object.assign(async()=>({kind:"point",ref:scans===1?"e2":"e1"}),{structured:model.structured,reset:model.reset,warm:model.warm});
let id,scans=0,commits=0;
const log=[];
const probe=probeFixture({
  ready:Promise.resolve({version:2,operations:true,permissions:{accessibility:true,screenRecording:true}}),
  windows:async()=>({windows:[]}),catalog:async()=>({installed:["clock"]}),
  activateApp:async app=>({operationApp:app,token:"t",number:1,identity:"demo"}),
  boundFocus:async()=>({focused:true}),startVision:async()=>{},stopVision:async()=>{},
  visionStatus:async()=>({ready:true}),visionImage:async()=>({jpeg:"fixture"}),checkVision:async()=>{},
  scan:async()=>({snapshot:String(++scans),elements:[{ref:"e1",label:"秒表",role:"AXRadioButton"},{ref:"e2",label:"闹钟",role:"AXRadioButton"}]}),
  prepare:async(token,kind,argument,receipt,revision,initial,selection)=>{
    assert.equal(kind,"tab");assert.equal(argument,"stopwatch");
    assert.deepEqual(selection,{snapshot:"2",ref:"e1"});
    return {ticket:"one"};
  },
  commit:async()=>{commits++;return {verified:true,receipt:"ok"};},
});
const guide=createScreenGuide({crossApp:true,extended:true,dialogue:true,automaticCalculator:true,
  genericControls:true,visualTasks:true,modelTasks:true,robustTasks:true,vision,
  trial:{configured:async()=>false,report:e=>log.push(e)},binary:()=>"",publish(){},
  launch:()=>probe,voice:m=>{if(m.kind==="start")id=m.id;}});
try {
  guide.configure({operations:true,voiceEnabled:true});
  await guide.command({type:"open"});
  await guide.command({type:"crossStart",controls:true,tasks:true});
  for(const kind of ["recording","endpoint","final"]) await guide.voiceResult({kind,id,text:"打开秒表"});
  console.log(log.filter(e=>e.taskStage||e.repair||e.planner||e.outcome));
  assert.ok(log.some(e=>e.planner==="model"));
  const repair=log.find(e=>e.repair)?.repair;
  assert.ok(["observe","accessibility"].includes(repair));
  assert.ok(log.some(e=>e.taskStage==="completed"));
  assert.equal(scans,2);
  assert.equal(commits,1);
  console.log(JSON.stringify({realModel:true,simulatedWindow:true,wrongRefInjected:true,scans,repair,commits}));
} finally {guide.close();model.reset();}
