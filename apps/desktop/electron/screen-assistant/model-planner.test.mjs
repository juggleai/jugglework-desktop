import test from "node:test";
import assert from "node:assert/strict";
import {modelPlan,recoveryPlan} from "./model-planner.mjs";
import {applicationDirectory} from "./app-directory.mjs";

const directory=applicationDirectory(["com.apple.ActivityMonitor","com.apple.iCal","com.apple.Dictionary"].map((bundle,i)=>({key:"local-00000000-aaaa-aaaa-aaaa-00000000000"+i,bundle,labels:[]})));
const installed=["clock","calculator","fonts",...directory.names.keys()];
const plan=(text,reply)=>modelPlan({text,current:undefined,last:undefined,directory,installed,signal:AbortSignal.timeout(1000),generate:async()=>reply});
test("P12 accepts only a grounded complete plan, never invented text or actions",async()=>{
  for(const reply of [{steps:["秒表"]},{steps:["算式1","秒表"]},{steps:["秒表","算式1"],url:"x"},
    {steps:["秒表","算式2"]},{steps:["秒表","秒表"]},{steps:["秒表","算式1","查词"]},null]) {
    assert.equal(await plan("我想看看秒表顺便算七加八",reply),null);
  }
  const out=await plan("我想看看秒表顺便算七加八",{steps:["秒表","算式1"]});
  assert.deepEqual(out.steps.map(x=>x.action),["open","tab","open","calculate"]);
  assert.equal(out.steps.at(-1).text,"七加八");
});
test("P12 natural dependencies and app-specific targets",async()=>{
  const out=await plan("算三加二之前先看看活动监视器的内存",{steps:["内存","算式1"]});
  assert.equal(out.steps[1].action,"axPanel");
  assert.equal(out.steps[1].argument,"内存");
  assert.equal(out.steps.at(-1).text,"三加二");
  assert.equal((await plan("把日历切换到周视图",{steps:["周视图"]})).steps.at(-1).argument,"周");
  assert.equal((await plan("先算出七加八，再把结果乘以五",{steps:["算式1","续算"]})).steps.at(-1).text,"再乘以五");
  assert.equal((await plan("给我看记录跑步用时的工具",{steps:["秒表"]})).steps.at(-1).argument,"stopwatch");
  assert.equal((await plan("用词典查春天然后算三加二",{steps:["查词","算式1"]})).steps[1].argument,"春天");
});
test("P12 an unrequested operation, a negation or invalid arithmetic vetoes every step",async()=>{
  for(const text of ["打开秒表再算七除以零","不要打开秒表再算七加八","打开秒表再算七加八然后提交","打开秒表顺便算七加八支付",
    "先算三加二再打开终端执行命令","打开秒表顺便算七加八再打开不存在的应用","开始秒表再算七加八","打开秒表再算七加八再乘以零点三"])
    assert.equal(await plan(text,{steps:["秒表","算式1"]}),null,text);
});
test("P12 no recovery after an uncertain write, a mismatch or an interruption",async()=>{
  for (const failure of ["unknown","interrupted","changed","window_focus","visual_mismatch","initial"])
    assert.equal(await recoveryPlan({failure,signal:AbortSignal.timeout(1000),action:"tab",remaining:[],generate:()=>assert.fail()}),null);
});
