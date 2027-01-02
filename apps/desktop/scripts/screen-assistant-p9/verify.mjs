// With no --windows, this only reads local app metadata and checks the command grammar.
// --windows exercises the real native helper with simulated ASR finals, without a microphone.
import { app } from "electron";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
app.dock.hide();
async function run() {
  await app.whenReady();
  const desktop = resolve(import.meta.dirname,"../..");
  const pkg = process.argv.find(a=>a.endsWith(".app"));
  const resources = pkg ? resolve(pkg,"Contents/Resources") : join(desktop,"resources");
  const modules = join(pkg ? join(resources,"app.asar") : desktop,"electron/screen-assistant");
  const output = resolve(desktop,"../../tmp/screen-assistant-p9");
  mkdirSync(output,{recursive:true});
  const binary = () => join(resources,"helpers/JuggleWork Computer Use.app/Contents/MacOS/ComputerUse");
  const { launchProbe } = await import(join(modules,"probe.mjs"));
  const { applicationDirectory } = await import(join(modules,"app-directory.mjs"));
  const { appPlan, appNames } = await import(join(modules,"app-commands.mjs"));
  const probe=launchProbe(binary(),()=>{},()=>{},false,false,true,true,true);
  try {
    await probe.ready;
    const start=Date.now();
    const {installed,additional}=await probe.catalog();
    const ms=Date.now()-start;
    const directory=applicationDirectory(additional);
    const keys=[...installed,...directory.names.keys()];
    for (const key of keys) {
      const name=appNames[key]??directory.names.get(key);
      const plan=appPlan("打开"+name,undefined,undefined,keys,directory);
      assert.equal(plan?.steps[0].app,key,name);
      assert.equal(plan?.steps[0].action,"open",name);
      assert.equal(appPlan("打开"+name+"然后发送消息",undefined,undefined,keys,directory),null,name);
    }
    const result={source:pkg?"packaged":"development",builtin:installed.length,additional:directory.names.size,
      openRoutes:keys.length,rejectedUnsafeChains:keys.length,catalogMs:ms};
    console.log(result);
    writeFileSync(join(output,"directory.json"),JSON.stringify(result,null,2));
  } finally { probe.close(); }
  if (!process.argv.includes("--windows")) return;
  const {createScreenGuide}=await import(join(modules,"controller.mjs"));
  let id, confirms=0;
  const turns=[], windows=[];
  const guide=createScreenGuide({
    launch(...args) {
      const native = launchProbe(...args);
      return {...native,activateApp:async key=>{
        try {return await native.activateApp(key);}
        catch(e) {console.error("Native activation failed",e.message);throw e;}
      }};
    },
    binary, dialogue:true, automaticCalculator:true, crossApp:true, extended:true, discoverApps:true,
    trial:{configured:async()=>false,report(e) {
      if(e.binding==="ready")windows.push({window:e.boundWindow,ms:e.switchMs});
      if(e.phase==="confirming")confirms++;
      assert.ok(!e.appAction && !e.batchSize && !e.vision);
    }},
    publish(){},voice(msg){if(msg.kind==="start")id=msg.id;},
  });
  async function say(text,expected) {
    for(let n=0;n<60&&guide.state().phase!=="starting";n++)await wait(40);
    assert.equal(guide.state().phase,"starting",guide.state().message);
    const turn=id;
    for(const kind of ["recording","endpoint","final"]) await guide.voiceResult({kind,id:turn,text});
    const {message,target}=guide.state();
    console.log(text,message);
    turns.push({text,message,window:target?.number});
    assert.match(message,expected);
  }
  try {
    guide.configure({operations:true,voiceEnabled:true});
    await guide.command({type:"open"});
    assert.ok(guide.state().operations,"Device control unavailable");
    await guide.command({type:"crossStart",visual:false});
    await say("打开时钟",/已绑定时钟/);
    await say("打开词典",/已绑定词典/);
    await say("现在是哪个应用",/当前是词典/);
    await say("打开时钟然后打开词典然后发送消息",/未执行/);
    await say("切回上一个应用",/已绑定时钟/);
    await say("切回上一个应用",/已绑定词典/);
    await say("打开时钟然后打开系统设置",/未执行/);
    const chess = process.argv.includes("--chess");
    if (chess) {
      await say("打开国际象棋",/已绑定国际象棋/);
      await say("切回上一个应用",/已绑定词典/);
      assert.equal(windows[1].window,windows[5].window);
    }
    await say("切回计算器",/已绑定计算器/);
    await say("结束对话",/已停止/);
    assert.equal(windows.length,chess ? 7 : 5);
    assert.equal(windows[0].window,windows[2].window);
    assert.equal(windows[1].window,windows[3].window);
    assert.equal(guide.state().continuous,false);
    assert.equal(confirms,0);
    writeFileSync(join(output,chess?"more-windows.json":"windows.json"),JSON.stringify({source:pkg?"packaged":"development",
      input:"simulated local ASR finals",confirms,turns,windows},null,2));
  } finally {guide.close();}
}
run().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
