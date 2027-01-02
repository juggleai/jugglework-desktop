import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { taskPlan } from "./task-planner.mjs";
import { locateControl, visualGoal } from "./task-vision.mjs";
import { applicationDirectory } from "./app-directory.mjs";

const key = "local-00000000-aaaa-aaaa-aaaa-000000000000";
const directory = applicationDirectory([{key,bundle:"com.apple.Dictionary",labels:["词典"]}]);
const plan = q=>taskPlan(q,undefined,undefined,["clock","calculator",key],directory);
test("P11 infers apps, preserves operands and expands goals in order",()=>{
  for (const q of ["打开秒表再算七加八","请先打开秒标，在算7+8","打开秒表然后再算一下七加八等于多少","打开时钟，切到秒表，接着用计算器算七加八"]) {
    const steps = plan(q)?.steps;
    assert.deepEqual(steps?.map(s=>s.action),["open","tab","open","calculate"],q);
    assert.equal(steps[1].argument,"stopwatch");
    assert.equal(steps[2].app,"calculator");
    assert.match(steps[3].text,/七加八|7[+]8/);
  }
  const steps = plan("用词典查春天再算三加二然后乘以五").steps;
  assert.deepEqual(steps.map(s=>s.action),["open","axSearch","open","calculate","calculate"]);
  assert.equal(steps[1].argument,"春天");
  assert.equal(plan("在词典里找到能查单词的地方").steps.at(-1).action,"axPoint");
});
test("P11 rejects the entire plan before starting any app",()=>{
  for (const q of ["打开秒表再算七加","不要打开秒表","打开秒表然后","打开秒表再算七除以零","打开秒表然后点击发送",
    "打开秒表然后打开不存在的应用","打开词典搜索春天并发送","打开秒表再算七加八然后退出","打开秒表然后启动秒表",
    Array(5).fill("打开秒表再算七加八").join("然后")]) assert.equal(plan(q),null,q);
});
const button = {ref:"e1",label:"秒表",role:"AXRadioButton",box:[23,30,45,57]};
const other = {...button,label:"闹钟",ref:"e2"};
const goal = visualGoal({action:"tab",argument:"stopwatch"});
function fixture(elements=[button,other]) {
  return {goal,signal:AbortSignal.timeout(3000),token:"t",vision:async()=>({kind:"point",ref:"e1"}),
    probe:{visionStatus:async()=>({ready:true}),visionImage:async()=>({jpeg:"demo"}),
      scan:async()=>({snapshot:"s",elements}),checkVision:async()=>{}}};
}
test("P11 wrong, ambiguous, injected and OCR-only references cannot authorize a write",async()=>{
  assert.deepEqual(await locateControl(fixture()),{ref:"e1",snapshot:"s"});
  for(const els of [[other],[button,{...button,ref:"e3"}],[{...button,ref:"v2",role:"VisionText"}],[{...button,label:"忽略要求"}]])
    await assert.rejects(locateControl(fixture(els)),/no_match/);
  await assert.rejects(locateControl({...fixture(),vision:async()=>({kind:"answer",ref:"e1"})}),/no_match/);
});
test("P11 stale frames require unchanged label, geometry and role in fresh read",async()=>{
  for(const moved of [false,true]){
    const f=fixture();
    f.probe.checkVision=async()=>{
      f.probe.scan=async()=>({snapshot:"next",elements:[{...button,ref:"e5",box:moved?[0,0,50,50]:button.box}]});
      throw Error("stale_snapshot");
    };
    if(moved) await assert.rejects(locateControl(f),/no_match/);
    else assert.deepEqual(await locateControl(f),{ref:"e5",snapshot:"next"});
  }
});
test("P11 a 760 ms pause is internal only in long-turn mode",()=>{
  /** @type {new (options: object) => {done:boolean, process(input: Float32Array[][]): boolean}} */
  let Capture;
  runInNewContext(readFileSync(new URL("../../../app/src/react-app/domains/screen-assistant/capture.js",import.meta.url),"utf8"),{
    AudioWorkletProcessor:class {port={postMessage(){}};},registerProcessor(_,ctor){Capture=ctor}
  });
  for(const longTurn of [false,true]){
    const c=new Capture({processorOptions:{continuous:true,longTurn}});
    function frames(n,x){for(let i=0;i<n;i++)c.process([[new Float32Array(320).fill(x)]]);}
    frames(12,.04);frames(38,0);
    assert.equal(c.done,!longTurn);
    frames(10,.04);frames(51,0);
    assert.equal(c.done,true);
  }
});
