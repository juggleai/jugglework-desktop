import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { appCommand, appPlan } from "./app-commands.mjs";
import { applicationDirectory } from "./app-directory.mjs";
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

async function setup(t, crossApp=true, extended=false, additional=[], restricted=false, tasks=false, structured=undefined, robust=false, drill=false, adaptive=false) {
  const f={opens:[],events:[],writes:[],voice:[],display:"0",revision:1,identity:"A",running:false};
  const scene=()=>({ready:true,revision:f.revision,strip:"strip"+f.revision,display:f.display,controls:23});
  let token, receipt;
  const probe={
    catalog:async()=>({installed:["calculator","clock","fonts",...(adaptive?["finder","editor"]:[])],additional}),
    inspect:async(_,action)=>({state:f.inspect?.(action)??"ready"}),
    ready:Promise.resolve({version:2,operations:true,permissions:{accessibility:true,screenRecording:true}}),
    windows:async()=>({windows:[]}), close(){}, clear:async()=>{f.cleared=true;}, cancelSwitch:async()=>{}, release:async t=>{assert.equal(t, token);f.released=true;},
    activateApp:async app=>{
      f.opens.push(app); f.key("activation",app);
      if(f.onOpen) await f.onOpen(app);
      token=app+f.opens.length;
      return {token,cold:true,identity:app+f.identity,operationApp:f.wrong||app,number:f.opens.length};
    },
    startVision:async()=>{f.running=true;},stopVision:async()=>{f.running=false;},
    visionStatus:async()=>f.frame ? f.frame(scene()) : scene(), calculatorFocus:async()=>({focused:true}),
    calculatorReading:async()=>({display:f.display,result:f.display!=="0"}),
    boundFocus:async()=>f.focusReport??({focused:!f.lost}),
    scan:async()=>({snapshot:"clock-frame",elements:[
      {role:"AXRadioButton",ref:"e1",label:"秒表"},{role:"AXRadioButton",ref:"e2",label:"闹钟"}]}),
    checkVision:async()=>{if(f.cleared){f.cleared=false;throw Error("stale_snapshot");}},visionImage:async()=>({jpeg:"demo"}),
    prepare:async(tk,kind,arg,prior,revision,initial,selection)=>{
      if (selection) {
        assert.deepEqual(selection,{ref:"e1",snapshot:"clock-frame"});
        assert.equal(kind,"tab");
        if (f.selectionError) throw Error(f.selectionError);
        f.running=false;
      }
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
      if (f.commitError) throw Error(f.commitError);
      receipt="r"+f.writes.length;
      return {receipt,verified:true,display:f.display,...(f.transition?.(f.writes.length) ?? {})};
    },
  };
  const guide=createScreenGuide({crossApp,extended,discoverApps:additional.length>0,dialogue:true,automaticCalculator:true,genericControls:tasks,visualTasks:tasks,
    modelTasks:Boolean(structured),robustTasks:robust,adaptiveTasks:adaptive,
    vision:tasks ? Object.assign(async()=>{f.duringModel?.();return {kind:"point",ref:f.wrongRef?"e2":"e1"};},{structured})
      : async()=>assert.fail("no model invocation"),
    trial:{configured:async()=>false,report:p=>f.events.push(p)},binary:()=>"",publish(){},
    launch:(_,key)=>{f.key=key;return probeFixture(probe);},voice:m=>f.voice.push(m)});
  t.after(()=>guide.close());
  f.state=guide.state;
  f.reply=guide.voiceResult;
  f.send=type=>guide.command({type});
  f.say=async text=>{
    for(let i=0;i<60&&f.state().phase!=="starting";i++)await wait(10);
    assert.equal(f.state().phase,"starting");
    const id=f.voice.at(-1).id;
    for(const kind of ["recording","endpoint","final"])await guide.voiceResult({kind,id,text});
  };
  guide.configure({operations:true,voiceEnabled:true});
  await f.send("open");
  await guide.command({type:"crossStart",restricted,controls:tasks,tasks,drill});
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

const supported = ["calculator","clock","fonts","editor","finder","chrome","safari"];
test("P8 accepts normalized Mandarin in context only and rejects whole unsafe plans", () => {
  for (const [q,expected] of [
    ["麻烦你打开石钟，切到妙表","tab"],["打开字体测搜索送体","fill"],
    ["清除一下搜索框里的内容","clearSearch"],["打开计算器再乘以五","calculate"],
    ["打开文本编辑器向下滚动","scroll"],["打开访达","open"],["打开Safari","open"],
    ["切到谷歌浏览器","open"],["打开计算器指一下七按钮","point"],
  ]) assert.equal(appPlan(q,"fonts",null,supported)?.steps[0].action,expected,q);
  for(const q of ["不用打开时钟","打开计算器然后不要打开时钟","打开字体册然后打开终端",
    "打开计算器然后三加二然后改成四","打开字体册搜索密码","打开浏览器提交","打开字体册然后清空搜索然后支付",
    "打开时钟然后打开计算器然后打开时钟然后打开时钟然后打开计算器然后打开字体册",
    "打开计算器\n七加八","打开访达删除","打开文本编辑输入密码","打开Chrome然后搜索验证码"]) {
    assert.equal(appPlan(q,"calculator",null,supported),null,q);
  }
  assert.equal(appPlan("打开访达",null,null,["calculator"]),null);
});
test("P8 validates each application and chains only verified actions in one utterance",async t=>{
  const f=await setup(t,true,true);
  await f.say("打开计算器三加二等于然后打开时钟切到秒表然后打开字体册搜索宋体然后清空搜索然后切回计算器再乘以四");
  assert.equal(f.display,"20");
  assert.equal(f.state().sequence,"已完成 5 步");
  assert.equal(f.events.filter(e=>e.visualCheck).length,7);
  assert.ok(!f.events.some(e=>e.phase==="confirming"));
  await f.say("打开时钟然后打开终端");
  assert.equal(f.opens.length,4);
  await f.say("结束对话");
  assert.ok(!f.state().continuous&&!f.running);
});
test("P8 a blocked first action cancels the rest, even if the next command is safe",async t=>{
  const f=await setup(t,true,true);
  await f.say("打开字体册清空搜索然后打开时钟");
  assert.deepEqual(f.opens,["fonts"]);
  assert.deepEqual(f.writes,[]);
  assert.match(f.state().sequence,/未执行/);
});
for (const change of ["none","window","result"]) {
  test("P8 parked calculator context requires an explicit return, matching identity and value: "+change,async t=>{
    const f=await setup(t,true,true);
    await f.say("打开计算器三加二等于");
    await f.say("打开字体册");
    f.key("interrupt",undefined,"scroll");
    await f.say("再乘以四");
    assert.equal(f.writes.length,4);
    if(change==="window") f.identity="B";
    if(change==="result") f.display="6";
    await f.say("切回计算器再乘以四");
    assert.equal(f.writes.length,change==="none"?7:4);
    if(change==="none") assert.equal(f.display,"20");
    else assert.match(f.state().message,/无法核对/);
  });
}
test("P8 partial words can only stop listening, never launch or write", async t=>{
  const f=await setup(t,true,true);
  const id=f.voice.at(-1).id;
  await f.reply({id,kind:"recording"});
  await f.reply({id,kind:"partial",text:"打开时钟"});
  assert.deepEqual(f.opens,[]);
  await f.reply({id,kind:"partial",text:"结束对话"});
  await f.reply({id,kind:"final",text:"打开时钟"});
  assert.deepEqual(f.opens,[]);
  assert.ok(f.events.some(e=>e.voiceStop));
  assert.ok(!f.state().continuous && !f.running);
  assert.equal(f.writes.length,0);
});

test("P8 same first digit requires result-to-entry transition and a new expression row",async t=>{
  const f=await setup(t,true,true);
  f.display="3";
  f.transition=count=>count===1?{previousResult:true,result:false}:{};
  f.frame=state=>state.revision<=2?{...state,strip:"unchanged",expressionStrip:"row"+state.revision}:state;
  await f.say("打开计算器三加二等于");
  assert.equal(f.display,"5");
  assert.equal(f.events.filter(e=>e.visualCheck==="expression+ax").length,1);
  assert.equal(f.writes.length,4);
});
test("P8 context expires at stop and does not carry into a new session",async t=>{
  const f=await setup(t,true,true);
  await f.say("打开计算器三加二等于");
  await f.say("停止");
  await f.send("crossStart");
  await f.say("切回计算器再乘以四");
  assert.equal(f.writes.length,4);
  assert.match(f.state().message,/无法核对/);
});

const localApps = [
  {key:"local-12E280AA-4C42-43F5-8F09-8375B76057C2",bundle:"com.tencent.xinWeChat",labels:["WeChat"]},
  {key:"local-C0FDD0B4-DA25-41D5-920C-8DCC0070EA91",bundle:"com.apple.iCal",labels:["Calendar"]},
  {key:"local-D04ADE46-E6AA-4487-856E-494C48CA625D",bundle:"example.study",labels:["Study Board"]},
];
test("P9 binds exact named applications, tracks previous and respects Calculator context",async t=>{
  const f=await setup(t,true,true,localApps);
  assert.ok(f.state().installed.includes("微信"));
  await f.say("打开计算器三加二等于");
  await f.say("打开微信然后切换到日历然后切回上一个应用");
  assert.equal(f.state().target.name,"微信");
  assert.equal(f.running,false);
  await f.say("现在是哪个应用");
  assert.equal(f.state().message,"当前是微信");
  await f.say("打开Study Board");
  await f.say("切回计算器再乘以四");
  const [chat,calendar,study]=localApps;
  assert.deepEqual(f.opens,["calculator",chat.key,calendar.key,chat.key,study.key,"calculator"]);
  assert.equal(f.display,"20");
  assert.equal(f.writes.length,7);
  assert.ok(!JSON.stringify(f.events).includes("微信"));
  await f.say("结束对话");
  assert.equal(f.state().continuous,false);
});
test("P9 additional apps never inherit writes and invalid suffixes veto the whole plan", async t=>{
  const f=await setup(t,true,true,localApps);
  for (const q of ["打开微信发送消息","打开微信然后点击发送","打开时钟然后打开微信然后输入内容",
    "打开日历然后七加八等于","打开日历然后清空搜索","微信","打开微信啊","打开WeChat.app",
    "打开/Applications/WeChat.app","打开微信然后切到秒表","打开微信然后向下滚动","不要打开日历"])
    await f.say(q);
  assert.deepEqual(f.opens,[]);
  await f.say("打开We Chat");
  await f.say("搜索宋体");
  await f.say("再乘以二");
  assert.deepEqual(f.opens,[localApps[0].key]);
  assert.deepEqual(f.writes,[]);
});
test("P9 restricted mode refuses all new names, even in a compound command",async t=>{
  const f=await setup(t,true,true,localApps,true);
  await f.say("打开时钟然后打开微信");
  await f.say("打开日历");
  assert.deepEqual(f.opens,[]);
  await f.say("打开时钟");
  assert.deepEqual(f.opens,["clock"]);
});
test("P9 duplicate names, reserved names, non-native IDs and shell tools cannot be routed",()=>{
  const dir=applicationDirectory([
    ...localApps,{...localApps[2],labels:["WE CHAT","微信","计算器","终端","a/b","打开文件"]},
    {key:"calculator",bundle:"test",labels:["Other"]},
    {key:localApps[1].key,bundle:"com.apple.Terminal",labels:["Shell"]},
  ]);
  for(const q of ["打开微信","打开WeChat","打开计算器","打开终端","打开Shell","打开Other","打开a/b","打开打开文件"])
    assert.equal(dir.resolve(q),null,q);
  assert.equal(dir.resolve("打开日历")?.app,localApps[1].key);
});

test("P9 the directory never offers apps excluded by the native window list",()=>{
  for (const bundle of ["com.apple.systempreferences","com.example.1password","com.apple.Terminal","com.bitwarden.desktop"]) {
    const directory=applicationDirectory([{...localApps[2],bundle}]);
    assert.equal(directory.names.size,0);
    assert.equal(directory.resolve("打开Study Board"),null);
  }
});

test("P11 one final transcript, visual tab, two bindings and four verified keys",async t=>{
  const f=await setup(t,true,true,[],false,true);
  assert.equal(f.voice.at(-1).longTurn,true);
  await f.say("打开秒表再算三加二");
  assert.deepEqual(f.opens,["clock","calculator"]);
  assert.deepEqual(f.writes,[["tab","stopwatch"],...["3","+","2","="].map(x=>["press",x])]);
  assert.equal(f.display,"5");
  assert.deepEqual(f.events.map(e=>e.taskStage).filter(Boolean),["planned","locating","matched","completed"]);
  assert.equal(f.events.filter(e=>e.final===true).length,1);
});
test("P11 wrong model selection or takeover cancels remaining actions",async t=>{
  for (const takeover of [false,true]) {
    const f=await setup(t,true,true,[],false,true);
    f.wrongRef=!takeover;
    if(takeover) f.duringModel=()=>f.key("interrupt",null,"pointer");
    await f.say("打开秒表再算三加二");
    assert.deepEqual(f.opens,["clock"]);
    assert.deepEqual(f.writes,[]);
    assert.equal(f.state().crossActive,!takeover);
  }
});
test("P11 coalesces scrolls, rechecks original window and never replays speech",async t=>{
  const f=await setup(t,true,true,[],false,true);
  await f.say("打开时钟");
  for(let i=0;i<100;i++) f.key("interrupt",null,"scroll");
  await wait(650);
  assert.equal(f.events.filter(e=>e.focusStatus==="checking").length,1);
  assert.ok(f.events.some(e=>e.focusStatus==="restored"));
  assert.equal(f.state().operationApp,"clock");
  f.lost=true;
  f.key("activation","fonts");
  await wait(1050);
  assert.ok(f.released);
  assert.equal(f.state().operationApp,"");
  assert.deepEqual(f.opens,["clock"]);
  assert.deepEqual(f.writes,[]);
});

function p12(t,generate){
  return setup(t,true,true,[],false,true,generate);
}
test("P12 cold plan repairs a failed nomination before the first write, then continues",async t=>{
  const requests=[];
  const f=await p12(t,async(_,input)=>{
    requests.push(input);
    return input.原因?{method:"改用控件树"}:{steps:["秒表","算式1"]};
  });
  f.wrongRef=true;
  await f.say("打开秒表顺便算三加二");
  assert.deepEqual(f.opens,["clock","calculator"]);
  assert.deepEqual(requests[1].remaining,["open","calculate"]);
  assert.deepEqual(f.writes,[["tab","stopwatch"],...["3","+","2","="].map(x=>["press",x])]);
  assert.equal(f.events.filter(e=>e.cold).length,2);
  assert.equal(f.events.filter(e=>e.repair==="accessibility").length,1);
  assert.ok(f.events.some(e=>e.taskStage==="completed"));
  assert.ok(!JSON.stringify(f.events).includes("三加二"));
});
test("P12 focus loss during replanning cannot write or launch the next app",async t=>{
  const f=await p12(t,async(_,input)=>input.原因?{method:"改用控件树"}:{steps:["秒表","算式1"]});
  f.lost=f.wrongRef=true;
  await f.say("帮我看看秒表顺便算三加二");
  assert.deepEqual(f.opens,["clock"]);
  assert.deepEqual(f.writes,[]);
  assert.ok(f.events.some(e=>e.taskStage==="blocked"));
});
test("P12 uncertain commit never enters recovery and is not repeated",async t=>{
  let calls=0;
  const f=await p12(t,async()=>{calls++;return {steps:["秒表","算式1"]};});
  f.commitError="unknown";
  await f.say("帮我打开秒表顺便算三加二");
  assert.equal(calls,1);
  assert.deepEqual(f.opens,["clock"]);
  assert.deepEqual(f.writes,[["tab","stopwatch"]]);
  assert.equal(f.state().crossActive,false);
});
test("P12 a stop during inference invalidates the model response",async t=>{
  const f=await p12(t,async()=>{await f.send("stop");return {steps:["秒表","算式1"]};});
  await f.say("打开秒表再算三加二");
  assert.deepEqual(f.opens,[]);
  assert.deepEqual(f.writes,[]);
  assert.equal(f.state().crossActive,false);
});
test("P12 repairs once per task even when the second observation fails",async t=>{
  const f=await p12(t,async(_,input)=>input.原因?{method:"重新观察"}:{steps:["秒表","算式1"]});
  f.wrongRef=true;
  await f.say("打开秒表顺便算三加二");
  assert.equal(f.events.filter(e=>e.repair).length,1);
  assert.deepEqual(f.opens,["clock"]);
  assert.deepEqual(f.writes,[]);
});

const monitorKey="local-eeeeeeee-aaaa-aaaa-aaaa-000000000001";
const monitorRow={key:monitorKey,bundle:"com.apple.ActivityMonitor",labels:[]};
test("P13 one final, three applications; invalidation repairs in place without repeating the panel", async t=>{
  const requests=[];
  const f=await setup(t,true,true,[monitorRow],false,true,async(_,input)=>{
    requests.push(input);
    return input.原因 ? {method:"重新观察"} : {steps:["内存","秒表","算式1"]};
  },true,true);
  assert.equal(f.voice.at(-1).stableSpeech,true);
  let observations=0;
  f.duringModel=()=>{observations++;f.key("activation","clock");};
  await f.say("先看内存再打开秒表最后算三加二");
  assert.deepEqual(f.opens,[monitorKey,"clock","calculator"]);
  assert.equal(observations,2);
  assert.deepEqual(requests[1].remaining,["open","calculate"]);
  assert.deepEqual(f.writes,[["axPanel","内存"],["tab","stopwatch"],...["3","+","2","="].map(x=>["press",x])]);
  assert.deepEqual(f.events.filter(e=>e.drill).map(e=>e.drill),["armed","revoked"]);
  assert.equal(f.events.filter(e=>e.final).length,1);
  assert.equal(f.events.filter(e=>e.focusCheck==="lateActivation").length,2);
  assert.equal(f.events.filter(e=>e.repair).length,1);
  assert.ok(f.events.some(e=>e.sequenceState==="completed"));
  assert.equal(f.state().drill,false);
});
test("P13 delayed activation cannot authorize a write on a displaced window",async t=>{
  for(const key of ["clock","fonts"]){
    const f=await setup(t,true,true,[],false,true,async()=>({steps:["秒表"]}),true);
    f.duringModel=()=>{f.lost=true;f.key("activation",key);};
    await f.say("打开秒表");
    assert.deepEqual(f.writes,[]);
    assert.equal(f.state().crossActive,false);
  }
});
test("P13 ordinary session never discards a snapshot",async t=>{
  const f=await setup(t,true,true,[],false,true,async()=>({steps:["秒表"]}),true);
  await f.say("打开秒表");
  assert.deepEqual(f.writes,[["tab","stopwatch"]]);
  assert.ok(!f.events.some(e=>e.drill||e.repair));
});

test("P13.1 only a live capture overlap can continue reading and it cannot bypass a failed prepare",async t=>{
  for (const blocked of [false,true]) {
    const f=await setup(t,true,true,[],false,true,async(_,input)=>input.原因?{method:"重新观察"}:{steps:["秒表"]},true,true);
    let observations=0;
    f.duringModel=()=>{observations++;f.focusReport={focused:false,reason:"obscured",observing:true};};
    if (blocked) f.selectionError="obscured";
    await f.say("打开秒表");
    assert.equal(observations,2);
    assert.equal(f.events.filter(e=>e.repair==="observe").length,1);
    assert.ok(f.events.some(e=>e.diagnosis==="captureOverlap"));
    assert.deepEqual(f.writes,blocked?[]:[["tab","stopwatch"]]);
  }
});
test("P13.1 a sheet, background app or obscured window outside the live observation cannot repair",async t=>{
  for (const [reason,observing] of [["sheet",true],["background",true],["obscured",false]]) {
    const f=await setup(t,true,true,[],false,true,async(_,input)=>input.原因?{method:"重新观察"}:{steps:["秒表"]},true,true);
    let observations=0;
    f.duringModel=()=>{observations++;f.focusReport={focused:false,reason,observing};};
    await f.say("打开秒表");
    assert.deepEqual(f.writes,[]);
    assert.equal(observations,1);
    assert.ok(f.events.some(e=>e.diagnosis===reason));
  }
});

const intelligent=(t,planner)=>setup(t,true,true,[monitorRow],false,true,planner,true,false,true);
test("P16 transfers verified digits, skips satisfied tabs, recalls and live-checks follow-up arithmetic",async t=>{
  const f=await intelligent(t,async(_,q)=>q.可选?{method:q.可选[0]}:{steps:["算式1","写入结果1","秒表"]});
  assert.equal(f.voice.at(-1).fastSpeech,true);
  f.inspect=k=>k==="tab"?"satisfied":"ready";
  await f.say("先算三加二，再把结果写到文本编辑，最后打开秒表");
  assert.deepEqual(f.opens,["calculator","editor","clock"]);
  assert.deepEqual(f.writes.slice(4),[["axDraft","5"]]);
  assert.ok(f.events.some(e=>e.outcome==="satisfied"));
  await f.say("刚才的结果是多少");
  assert.match(f.state().message,/5/);
  await f.say("再乘以四");
  assert.equal(f.display,"20");
  assert.equal(f.opens.at(-1),"calculator");
  assert.ok(f.events.some(e=>e.outcome==="contextVerified"));
  await f.say("结束对话");
  assert.equal(f.state().crossActive,false);
});
test("P16 occupied draft or changed skip condition never authorizes a write or later step",async t=>{
  for (const occupied of [true,false]) {
    const f=await intelligent(t,async(_,q)=>q.可选?{method:"跳过"}:{steps:occupied?["算式1","写入结果1","秒表"]:["访达视图1","秒表"]});
    let reads=0;
    f.inspect=()=>occupied?"occupied":(++reads===1?"satisfied":"ready");
    await f.say(occupied?"先算三加二，再把结果写到文本编辑，最后打开秒表":"把访达切到列表视图再打开秒表");
    assert.deepEqual(f.opens,occupied?["calculator","editor"]:["finder"]);
    assert.ok(f.writes.every(([k])=>k==="press"));
    assert.ok(f.events.some(e=>e.sequenceState==="blocked"));
  }
});
test("P16 stop-only channel ignores unrelated speech, stale IDs and cancels outstanding planning",async t=>{
  /** @type {(value: unknown) => void} */ let finish=(_)=>{assert.fail("planner did not start");};
  const f=await intelligent(t,async()=>new Promise(resolve=>{finish=resolve;}));
  const turn=f.say("先打开秒表再算三加二");
  await wait(10);
  const first=f.voice.at(-1);
  assert.ok(first.interruptOnly);
  await f.reply({id:first.id,kind:"final",text:"打开计算器"});
  const next=f.voice.at(-1);
  assert.notEqual(next.id,first.id);
  await f.reply({id:first.id,kind:"partial",text:"停止操作"});
  assert.ok(f.state().crossActive);
  await f.reply({id:next.id,kind:"recording"});
  assert.ok(f.state().interruptListening);
  await f.reply({id:next.id,kind:"partial",text:"停一下"});
  finish({steps:["秒表","算式1"]});
  await turn;
  assert.equal(f.state().crossActive,false);
  assert.equal(f.state().interruptListening,false);
  assert.ok(f.events.some(e=>e.bargeIn));
  assert.deepEqual(f.opens,[]);
  assert.deepEqual(f.writes,[]);
});
test("P16 model routing cannot survive a stop at prepare",async t=>{
  const f=await intelligent(t,async(_,q)=>q.可选?{method:"控件"}:{steps:["访达视图1","秒表"]});
  f.onTicket=()=>f.reply({id:f.voice.at(-1).id,kind:"final",text:"停止操作"});
  await f.say("把访达切到列表视图再打开秒表");
  assert.deepEqual(f.opens,["finder"]);
  assert.deepEqual(f.writes,[]);
  assert.equal(f.state().crossActive,false);
});
test("P16 explicitly conditional transfer skips an occupied draft and continues only after rechecking",async t=>{
  const f=await intelligent(t,async(_,q)=>q.可选?{method:q.可选[0]}:{steps:["算式1","写入结果1","秒表"]});
  let reads=0;
  f.inspect=k=>k==="axDraft"?(reads++,"occupied"):"ready";
  await f.say("先算三加二，再把结果写到文本编辑，如果已有内容就跳过，最后打开秒表");
  assert.equal(reads,2);
  assert.deepEqual(f.writes.slice(4),[["tab","stopwatch"]]);
  assert.match(f.state().sequence,/跳过写入/);
});
test("P16 rejects stale dependencies, invented payloads, arbitrary shortcuts and unsupported conditions",async()=>{
  const {modelPlan}=await import("./model-planner.mjs");
  const {decideNext}=await import("./adaptive-task.mjs");
  const args={current:undefined,last:undefined,directory:undefined,installed:["calculator","finder","editor","clock"],robust:true,adaptive:true,signal:new AbortController().signal,
    generate:async()=>assert.fail("must reject before planning")};
  for(const text of ["把结果写到文本编辑","先把结果写入文本编辑，再算七加八","访达commandQ","把访达切到列表视图然后删除","算七加八再把结果写到文本编辑如果有内容就覆盖","算七加八再把结果发给朋友"])
    assert.equal(await modelPlan({...args,text}),null,text);
  assert.equal(await modelPlan({...args,text:"算七加八再把结果写到文本编辑",generate:async()=>({steps:["算式1","写入结果1"],value:"100"})}),null);
  const run=async(state,method)=>decideNext({...args,state,visual:false,remaining:[],action:"axDraft",generate:async()=>({method})});
  assert.equal(await run("occupied","控件"),"stop");
  assert.equal(await run("optionalOccupied","控件"),"stop");
  assert.equal(await run("ready","跳过"),"stop");
  assert.equal(await run("ready","视觉"),"stop");
});
test("P16 semantic shortcut and scoped focus keep application and search literal bound",async()=>{
  const {modelPlan}=await import("./model-planner.mjs");
  const args={current:undefined,last:undefined,directory:undefined,installed:["finder","editor"],robust:true,adaptive:true,signal:new AbortController().signal};
  const view=await modelPlan({...args,text:"访达command二",generate:async()=>({steps:["访达视图1"]})});
  assert.equal(view.steps[1].argument,"列表");
  const focus=await modelPlan({...args,text:"在访达里聚焦搜索框然后搜索春天",generate:async()=>({steps:["聚焦1","搜索1"]})});
  assert.deepEqual(focus.steps.map(x=>x.action),["open","axFocus","axSearch"]);
  assert.equal(focus.steps[2].argument,"春天");
});
