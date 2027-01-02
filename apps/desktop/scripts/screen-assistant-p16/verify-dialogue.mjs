// One packaged controller session without TCC or a live microphone. Unless --transcript is specified, the first
// turn uses recorded speech. Other turns are transcripts. All windows and
// calculator frames belong to this fixture. Never launch the production probe.
import {readFileSync} from "node:fs";
const app=process.versions.electron?(await import("electron")).app:null;
import assert from "node:assert/strict";
import {resolve,join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";



app?.dock.hide();
async function test(){
  await app?.whenReady();
  const res=resolve(process.argv[2],"Contents/Resources");
  const dir=!app?resolve(import.meta.dirname,"../../electron/screen-assistant"):join(res,"app.asar/electron/screen-assistant");
  const {createScreenGuide}=await import(join(dir,"controller.mjs"));
  const {createVisionSession}=await import(join(dir,"vision.mjs"));
  const {localDecoder}=await import(join(dir,"local-asr.mjs"));
  const {reviewSpeech}=await import(join(dir,"speech-review.mjs"));
  async function recordedTurn(){
    const samples=Float32Array.from(["七","加","八","等于"].flatMap(word=>{
      const wav=readFileSync(resolve(import.meta.dirname,"../../../../tmp/screen-assistant-p2",word+".wav"));
      assert.equal(wav.readUInt32LE(24),16000);
      const start=wav.indexOf("data",36);
      const a=Float32Array.from({length:wav.readUInt32LE(start+4)/2},(_,i)=>wav.readInt16LE(start+8+i*2)/32768);
      return Array.from(a.slice(Math.max(0,a.findIndex(x=>Math.abs(x)>.014)-650),a.findLastIndex(x=>Math.abs(x)>.014)+720));
    }));
    const padded=new Float32Array(samples.length+16000);
    padded.set(samples,6400);
    return await reviewSpeech(padded,localDecoder(join(res,"speech-zh")));
  }
  const transcript=process.argv.includes('--transcript');
  const heard=transcript?{text:'七加八等于',speechCheck:'transcript'}:await recordedTurn();
  assert.ok(heard.text);
  const vision=createVisionSession(join(res,"vision"));
  const log=[],voice=[],writes=[],opens=[];
  const frames=["0","7","7+","7+8","15","15*","15*5","75"];
  let frame=0, owner, draft="";
  const probe={
    close(){},
    ready:Promise.resolve({version:2,operations:true,permissions:{accessibility:true,screenRecording:true}}),
    catalog:async()=>({installed:["calculator","clock","editor"],additional:[]}),
    windows:async()=>({windows:[]}),cancelSwitch:async()=>{},release:async()=>{},clear:async()=>{},
    activateApp:async app=>{
      opens.push(app);
      owner=app+opens.length;
      return {token:owner,identity:app,operationApp:app,number:opens.length};
    },
    calculatorReading:async()=>({display:frames[frame],result:frame===4||frame===7}),
    boundFocus:async()=>({focused:true}),calculatorFocus:async()=>({focused:true}),
    startVision:async()=>{},stopVision:async()=>{},
    visionStatus:async()=>({ready:true,revision:frame+1,strip:"fixture"+frame,display:frames[frame],controls:23}),
    inspect:async(_,action)=>({state:action==="tab"?"satisfied":"ready"}),
    prepare:async(token,kind,arg)=>{assert.equal(token,owner);return {ticket:{kind,arg}};},
    commit:async(token,{kind,arg})=>{
      assert.equal(token,owner);
      if(kind==="press") frame++;
      else {assert.equal(kind,"axDraft");assert.equal(draft,"");draft=arg;}
      writes.push(arg);
      return {verified:true,receipt:"r"+writes.length,display:frames[frame]};
    }
  };
  const guide=createScreenGuide({crossApp:true,extended:true,dialogue:true,automaticCalculator:true,
    genericControls:true,visualTasks:true,modelTasks:true,robustTasks:true,adaptiveTasks:true,vision,
    binary:()=>"",launch:()=>probe,publish(){},voice:m=>voice.push(m),
    trial:{configured:async()=>false,report:e=>log.push(e)}});
  async function turn(text){
    for(let i=0;i<100&&guide.state().phase!=="starting";i++)await sleep(12);
    assert.equal(guide.state().phase,"starting");
    const {id,interruptOnly}=voice.at(-1);
    assert.ok(!interruptOnly);
    for(const kind of ["recording","endpoint","final"]) await guide.voiceResult({kind,id,text});
  }
  try {
    guide.configure({operations:true,voiceEnabled:true});
    await guide.command({type:"open"});
    await guide.command({type:"crossStart",controls:true,tasks:true,visual:true});
    await turn(heard.text);
    assert.deepEqual(writes,["7","+","8","="]);
    await turn("把结果写到文本编辑，最后打开秒表");
    assert.equal(draft,"15");
    await turn("刚才的结果是多少");
    assert.match(guide.state().message,/15/);
    await turn("再乘以五");
    assert.deepEqual(writes.slice(5),["*","5","="]);
    assert.ok(log.some(e=>e.outcome==="contextVerified"));
    assert.equal(frames[frame],"75");
    const last=turn("打开秒表再算三加二");
    for(let i=0;i<100&&!voice.at(-1).interruptOnly;i++)await sleep(4);
    const stop=voice.at(-1);
    assert.ok(stop.interruptOnly);
    await guide.voiceResult({id:stop.id,kind:"partial",text:"停止操作"});
    await last;
    assert.deepEqual(opens,["calculator","editor","clock","calculator"]);
    assert.ok(log.some(e=>e.bargeIn));
    assert.ok(!guide.state().crossActive);
    console.log(JSON.stringify({fixture:true,live:false,runtime:app?"packaged":"source-with-packaged-models",recordedTurns:transcript?0:1,transcriptTurns:transcript?5:4,
      speechCheck:heard.speechCheck,opens,draft,display:frames[frame],contextVerified:true,stoppedDuringPlan:true}));
  } finally {guide.close();vision.reset();}
}
if(app) test().then(()=>app.exit(0),e=>{console.error(e);app.exit(1)});
else await test();
