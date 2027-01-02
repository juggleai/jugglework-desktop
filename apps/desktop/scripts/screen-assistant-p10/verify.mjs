// Real macOS controls, simulated local final transcripts, with no microphone.
import {app} from "electron";
import assert from "node:assert/strict";
import {resolve,join} from "node:path";
import {writeFileSync,mkdirSync} from "node:fs";
import {setTimeout as wait} from "node:timers/promises";
app.dock.hide();
async function run(){
  await app.whenReady();
  const desktop=resolve(import.meta.dirname,"../..");
  const pkg=process.argv.find(a=>a.endsWith(".app"));
  const resources=pkg?resolve(pkg,"Contents/Resources"):join(desktop,"resources");
  const dir=join(pkg?join(resources,"app.asar"):desktop,"electron/screen-assistant");
  const output=resolve(desktop,"../../tmp/screen-assistant-p10");
  mkdirSync(output,{recursive:true});
  const {createScreenGuide}=await import(join(dir,"controller.mjs"));
  const {launchProbe}=await import(join(dir,"probe.mjs"));
  const turns=[],events=[];
  let id,confirmations=0;
  const guide=createScreenGuide({
    binary:()=>join(resources,"helpers/JuggleWork Computer Use.app/Contents/MacOS/ComputerUse"),
    dialogue:true,automaticCalculator:true,crossApp:true,extended:true,discoverApps:true,genericControls:true,
    launch(...args){
      const probe=launchProbe(...args);
      for (const method of ["prepare","commit","activateApp","scan","mark"]) {
        const orig=probe[method];
        probe[method]=async(...params)=>{
          try {return await orig(...params);}
          catch(e) {console.error(method,e.message);throw e;}
        };
      }
      return probe;
    },
    trial:{configured:async()=>false,report(e){
      if(e.phase==="confirming") confirmations++;
      if(e.binding||e.appAction||e.batch||e.voiceStop||e.outcome==="contextVerified") events.push(e);
    }},
    publish(){},voice(msg){if(msg.kind==="start") id=msg.id;}
  });
  async function say(text,expected){
    for(let i=0;i<60&&guide.state().phase!=="starting";i++)await wait(40);
    assert.equal(guide.state().phase,"starting",guide.state().message);
    const turn=id;
    for (const kind of ["recording","endpoint","final"]) await guide.voiceResult({kind,id:turn,text});
    const {message,target}=guide.state();
    console.log(text,message);
    turns.push({text,message,window:target?.number});
    assert.match(message,expected);
  }
  try {
    guide.configure({operations:true,voiceEnabled:true});
    await guide.command({type:"open"});
    assert.ok(guide.state().operations,"Device control unavailable");
    const count=guide.state().installed.length;
    console.log("catalog",count);
    await guide.command({type:"crossStart",visual:false,controls:true});
    if(process.argv.includes("--full")) await say("打开计算器七加八等于",/7\+8= 15/);
    await say("打开词典",/已绑定词典/);
    await say("有哪些控件",/搜索框/);
    await say("定位搜索框",/已标记/);
    await say("点击成语词典",/已选中/);
    await say("点击汉语词典",/已选中/);
    await say("点击搜索框",/已聚焦/);
    await say("输入春天",/已输入文字/);
    await say("清空搜索",/已清空/);
    await say("搜索春天",/已填写/);
    await wait(650);
    await say("搜索秋天",/未覆盖/);
    await say("清空搜索",/已清空/);
    await say("打开词典然后点击发送",/未执行/);
    await say("打开时钟",/已绑定时钟/);
    await say("点击世界时钟",/已选中/);
    await say("点击秒表",/已选中/);
    await say("打开字体册",/已绑定字体册/);
    await say("向下滚动",/已向下滚动/);
    await say("向上滚动",/已向上滚动/);
    if(process.argv.includes("--full")){
      await say("切回计算器再乘以五",/15×5= 75/);
      await say("现在显示多少",/75/);
      assert.ok(events.some(e=>e.outcome==="contextVerified"));
    }
    await say("结束对话",/已停止/);
    assert.equal(guide.state().continuous,false);
    assert.equal(confirmations,0);
    writeFileSync(join(output,pkg?"packaged.json":"dev.json"),JSON.stringify({input:"simulated local ASR finals",count,confirmations,turns,events},null,2));
  } finally {guide.close();}
}
run().then(()=>app.exit(0),e=>{console.error(e);app.exit(1);});
