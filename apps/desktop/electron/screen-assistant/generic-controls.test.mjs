import assert from "node:assert/strict";
import test from "node:test";
import { appPlan } from "./app-commands.mjs";
import { controlIntent,performControl } from "./generic-controls.mjs";
import { applicationDirectory } from "./app-directory.mjs";

const app="local-12E280AA-4C42-43F5-8F09-8375B76057C2";
const directory=applicationDirectory([{key:app,bundle:"com.apple.Dictionary",labels:["Dictionary"]}]);
const plan=(text,on=true)=>appPlan(text,app,null,[app,"clock","fonts"],directory,on);
test("P10 is opt-in and validates the entire sequence before activation",()=>{
  const q="打开辞典然后定位搜索框然后点击成语词典然后搜索春天然后清空搜索";
  assert.deepEqual(plan(q)?.steps.map(s=>s.action),["open","axPoint","axClick","axSearch","axClear"]);
  for(const bad of ["打开词典然后点击发送","打开时钟然后输入验证码","打开词典然后点击确认","点击购买",
    "输入完成后发送","打开词典然后输入hello\nworld","不要点击成语词典","点一下授权","输入密码","点击删除",
    "输入苹果然后点击提交","搜索春天并且发送","打开词典然后点击成语词典然后安装应用"])
    assert.equal(plan(bad),null,bad);
  for(const [q,action] of [["有哪些控件","axList"],["搜索框在哪里","axPoint"],["向上滚动","axScroll"],["点击搜索框","axFocus"],
    ["点击成语词典","axClick"],["输入你好","axType"],["在搜索框输入春天","axSearch"],["清空搜索","axClear"]]){
    assert.equal(plan(q)?.steps[0].action,action,q);
    assert.equal(plan(q,false),null,q);
  }
});
test("P10 only marks unique labels and uses the just-read snapshot",async()=>{
  let count=0;
  const element={label:"搜索框",ref:"e2"};
  const args={token:"T",previous:null,active:()=>true,intent:controlIntent("定位搜索框",app),probe:{
    scan:async()=>({snapshot:"S",elements:[element,element]}),
    mark:async(...args)=>{count++;assert.deepEqual(args,["T","S","e2"]);return {shown:true};},
  }};
  assert.equal((await performControl(args)).ok,false);
  assert.equal(count,0);
  args.probe.scan=async()=>({snapshot:"S",elements:[element]});
  assert.equal((await performControl(args)).ok,true);
  assert.equal(count,1);
});
test("P10 refuses foreign clears and late tickets and never replays failed commits",async()=>{
  let active=true, writes=0, prepares=0;
  const args={token:"T",previous:{token:"wrong",value:"春天"},active:()=>active,intent:controlIntent("清空搜索",app),
    probe:{prepare:async(...params)=>{prepares++;assert.deepEqual(params,["T","axClear","春天"]);active=false;return {ticket:"one"};},
      commit:async()=>{writes++;return {verified:false};}}};
  assert.equal((await performControl(args)).ok,false);
  assert.equal(prepares,0);
  args.previous.token="T";
  await performControl(args);
  assert.equal(writes,0);
  args.active=()=>true;
  await assert.rejects(performControl(args),/unknown/);
  assert.equal(writes,1);
});
