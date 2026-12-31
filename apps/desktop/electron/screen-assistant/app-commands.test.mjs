import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { appCommand } from "./app-commands.mjs";
import { createScreenGuide } from "./controller.mjs";
import { probeFixture } from "./probe-fixture.mjs";

test("P7 parses whole app commands and never dispatches fragments", () => {
  for (const [q, app, action] of [
    ["打开计算器，七加八等于", "calculator", "calculate"], ["切回计算器再乘以二", "calculator", "calculate"],
    ["打开字体册搜索宋体","fonts","fill"], ["切到时钟并打开秒表","clock","tab"],
    ["切回上一个应用","fonts","open"], ["切换到字体册", "fonts","open"], ["世界时钟","clock","tab"],
  ]) {
    const cmd = appCommand(q,"clock","fonts");
    assert.equal(cmd?.app,app,q);
    assert.equal(cmd.action,action);
  }
  for (const q of ["打开终端","不要打开时钟","时钟启动闹钟","打开计算器三加二再打开时钟","打开字体册搜索密码",
    "搜索宋体并发送","切换到时钟\\n打开秒表","打开字体册然后关闭","切回计算器七除以零","切回上一个应用","三加二等于"])
    assert.equal(appCommand(q),null,q);
  assert.equal(appCommand("搜索宋体","clock"),null);
  assert.equal(appCommand("清空搜索","calculator"),null);
});

async function setup(t, crossApp=true) {
  const f={opens:[],events:[],writes:[],voice:[],display:"0",revision:1,identity:"A",running:false};
  const scene=()=>({ready:true,revision:f.revision,strip:"strip"+f.revision,display:f.display,controls:23});
  let token, receipt;
  const probe={
    ready:Promise.resolve({version:2,operations:true,permissions:{accessibility:true,screenRecording:true}}),
    windows:async()=>({windows:[]}), close(){}, clear:async()=>{}, cancelSwitch:async()=>{}, release:async t=>{assert.equal(t, token);f.released=true;},
    activateApp:async app=>{
      f.opens.push(app); f.key("activation",app);
      if(f.onOpen) await f.onOpen(app);
      token=app+f.opens.length;
      return {token,identity:app+f.identity,operationApp:f.wrong||app,number:f.opens.length};
    },
    startVision:async()=>{f.running=true;},stopVision:async()=>{f.running=false;},
    visionStatus:async()=>scene(), calculatorFocus:async()=>({focused:true}),
    calculatorReading:async()=>({display:f.display,result:f.display!=="0"}),
    prepare:async(tk,kind,arg,prior,revision,initial)=>{
      assert.equal(tk,token);
      if(kind==="press"){
        assert.ok(f.running);
        assert.equal(f.revision,revision);
        if(!initial) assert.equal(receipt,prior);
      } else assert.ok(!f.running);
      if(f.onTicket) f.onTicket();
      return {ticket:{kind,arg}};
    },
    commit:async(tk,{kind,arg})=>{
      assert.equal(tk,token);
      if(kind==="press"){
        f.display=["3","3+","3+2","5","5*","5*4","20"][f.revision-1];
        f.revision++;
      }
      f.writes.push([kind,arg]);
      receipt="r"+f.writes.length;
      return {receipt,verified:true,display:f.display};
    },
  };
  const guide=createScreenGuide({crossApp,dialogue:true,automaticCalculator:true,vision:async()=>assert.fail("no model invocation"),
    trial:{configured:async()=>false,report:p=>f.events.push(p)},binary:()=>"",publish(){},
    launch:(_,key)=>{f.key=key;return probeFixture(probe);},voice:m=>f.voice.push(m)});
  t.after(()=>guide.close());
  f.state=guide.state;
  f.send=type=>guide.command({type});
  f.say=async text=>{
    for(let i=0;i<60&&f.state().phase!=="starting";i++)await wait(10);
    assert.equal(f.state().phase,"starting");
    const id=f.voice.at(-1).id;
    for(const kind of ["recording","endpoint","final"])await guide.voiceResult({kind,id,text});
  };
  guide.configure({operations:true,voiceEnabled:true});
  await f.send("open");
  await f.send("crossStart");
  return f;
}
test("P7 preserves only the verified calculator context, rebinds windows and stops by voice",async t=>{
  const f=await setup(t);
  await f.say("打开计算器三加二等于");
  assert.equal(f.display,"5");
  await f.say("打开时钟切到秒表");
  assert.ok(!f.running);
  await f.say("打开字体册搜索宋体");
  await f.say("清空搜索");
  await f.say("切回上一个应用");
  await f.say("切回计算器再乘以四");
  assert.equal(f.display,"20");
  assert.deepEqual(f.opens,["calculator","clock","fonts","clock","calculator"]);
  assert.equal(f.events.filter(x=>x.visualCheck).length,7);
  assert.deepEqual(f.writes.filter(x=>x[0]!=="press"),[["tab","stopwatch"],["searchFonts","宋体"],["clearSearch","宋体"]]);
  await f.say("停止");
  assert.ok(!f.state().crossActive&&!f.state().continuous&&!f.running);
  assert.ok(!f.events.some(x=>x.phase==="confirming"));
  assert.ok(!JSON.stringify(f.events).includes("宋体"));
});
test("P7 cannot be enabled on P6 or via a synthetic ask command",async t=>{
  const old=await setup(t,false);
  assert.equal(old.voice.length,0);
  const f=await setup(t);
  await f.send("confirm");
  await f.say("打开字体册");
  await f.say("清空搜索");
  assert.equal(f.writes.length,0);
  await f.say("打开计算器三加二等于");
  await f.say("切换到时钟");
  f.identity="replacement";
  await f.say("切回计算器再乘以四");
  assert.equal(f.writes.length,4);
  assert.match(f.state().message,/无法核对/);
});
for(const fault of ["stop","wrong","unrelated","manual"]) {
  test("P7 blocks a late app switch or write after "+fault,async t=>{
    const f=await setup(t);
    if(fault==="stop")f.onOpen=()=>f.send("stop");
    if(fault==="wrong")f.wrong="calculator";
    if(fault==="unrelated")f.onOpen=()=>f.key("activation","fonts");
    if(fault==="manual")f.onTicket=()=>f.key("interrupt");
    await f.say("打开时钟切到秒表");
    assert.deepEqual(f.writes,[]);
    assert.ok(!f.state().crossActive);
  });
}
test("P7.1 corrects observed Mandarin font aliases in search only",()=>{
  const argument = intent => intent && "argument" in intent ? intent.argument : undefined;
  for (const q of ["送体","宋品","宋体"]) assert.equal(argument(appCommand("搜索"+q,"fonts")),"宋体");
  assert.equal(appCommand("搜索送体","clock"),null);
  assert.equal(argument(appCommand("搜索宋体繁体","fonts")),"宋体繁体");
});
test("P7.1 releases a displaced target between turns and keeps listening for explicit commands",async t=>{
  const f=await setup(t);
  await f.say("打开计算器三加二等于");
  assert.equal(f.running,true);
  f.key("activation","fonts");
  assert.ok(f.released && f.state().continuous && !f.state().target && !f.running);
  await f.say("再乘以四");
  assert.equal(f.writes.length,4);
  await f.say("切换到时钟显示世界时钟");
  assert.deepEqual(f.writes.at(-1),["tab","world"]);
  await f.say("停止");
  assert.ok(!f.state().continuous);
});
