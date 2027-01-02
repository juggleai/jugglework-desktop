import test from "node:test";
import assert from "node:assert/strict";
import {chooseSpeech,commandSpeech,reviewSpeech,speechWindow} from "./speech-review.mjs";
import {modelPlan} from "./model-planner.mjs";
import {applicationDirectory} from "./app-directory.mjs";

test("P13 rejects silence, steady noise and short impulses before ASR",async()=>{
  for (const signal of [new Float32Array(50000),new Float32Array(50000).fill(.15),Float32Array.from({length:50000},(_,i)=>i%2?.04:-.04)]){
    assert.equal(speechWindow(signal),null);
  }
  const click=new Float32Array(32000);
  click[400]=.45;
  assert.equal((await reviewSpeech(click,()=>assert.fail())).speechCheck,"noise");
});
test("P13 padding, gain and two-pass decision preserve original input",async()=>{
  const pcm=new Float32Array(50000);
  for(let i=10500;i<27000;i++) pcm[i]=Math.sin(i*.2)*.021;
  const original=pcm.slice();
  const decoded=[];
  const result=await reviewSpeech(pcm,async audio=>{
    decoded.push(audio);
    return decoded.length===1?"先看内存，再打开妙表，最后算七加八":"先看内存再打开秒表最后算7加8";
  });
  assert.equal(result.speechCheck,"normalized");
  assert.ok(decoded[1].length<pcm.length);
  assert.ok(decoded[1].every(x=>x===0));
  assert.deepEqual(original,pcm);
});
test("P13 never substitutes a number, application, query or vetoed intent",()=>{
  for(const [a,b] of [["七加八","七加九"],["打开秒表","打开闹钟"],["搜索七","搜索7"],
    ["打开秒表","不要打开秒表"],["打开词典","打开词典然后发送"],["打开日历",""]])
    assert.equal(chooseSpeech(a,b).text,"");
  assert.equal(chooseSpeech("打开秒表","结束对话").text,"结束对话");
  assert.equal(commandSpeech("搜索妙表"),"搜索妙表");
  assert.equal(commandSpeech("打开妙表再算三加二"),"打开秒表再算三加二");
});
const dir=applicationDirectory([{key:"local-aaaaaaaa-bbbb-aaaa-aaaa-000000000002",bundle:"com.apple.Dictionary",labels:[]}]);
const plan=(text,generate)=>modelPlan({text,current:undefined,last:undefined,directory:dir,installed:["finder","editor","clock","calculator",...dir.names.keys()],generate,signal:AbortSignal.timeout(2000),robust:true});
test("P13 scoped operations attach to the requested application and preserve order",async()=>{
  const move=await plan("把访达窗口移到左边再把文本编辑放到右边",async()=>({steps:["摆放1","摆放2"]}));
  assert.deepEqual(move.steps.map(s=>[s.app,s.action]),[["finder","open"],["finder","axPlace"],["editor","open"],["editor","axPlace"]]);
  const scroll=await plan("把词典移到左边然后滚动到底部",async()=>({steps:["摆放1","滚动1"]}));
  assert.equal(scroll.steps.at(-1).argument,"bottom");
  for(const phrase of ["把密码放到左边","把不存在的应用放到左边","把访达移到左边然后关闭","把访达移到左边然后发送","把词典移动到任意坐标"])
    assert.equal(await plan(phrase,async()=>({steps:["摆放1"]})),null,phrase);
});
test("P13 one bounded correction for a duplicate plan, never apply a partial result",async()=>{
  for(const valid of [false,true]){
    let n=0;
    const parsed=await plan("先看秒表再算七加八",async()=>({steps:++n===2&&valid?["秒表","算式1"]:["秒表","秒表"]}));
    assert.equal(n,2);
    assert.equal(!!parsed,valid);
    if(parsed) assert.equal(parsed.corrected,true);
  }
});
