import test from 'node:test';
import assert from 'node:assert/strict';
import {bindControls,capabilityPlan,runCapability} from '../electron/windows-capabilities.mjs';
const item={app:'mspaint',title:'无标题 - 画图'};
const slider={id:'75',identity:'zoom',name:'缩放',role:'Slider',state:'3',enabled:true,capabilities:['inspect','view'],options:['up','down']};
const map={item,controls:[slider],stamp:'a',stableStamp:'A'};
const args={goal:'view:up',ids:['75'],task:'放大一格'};
test('dispatch and verification failures remain distinct and never replay',async()=>{
  for(const [phase,reason] of [['dispatch','DISPATCH_UNCERTAIN'],['verify','READ_TIMEOUT'],['verify','READ_MISMATCH'],['verify','TAKEOVER']]){
    let writes=0;
    const result=await runCapability({plan:capabilityPlan(map,args),map:{...map,refs:bindControls(map,args.ids)},item,initial:map,check(){},begin(){},progress(){},call:async()=>{writes++;return {ok:false,phase,reason}}});
    assert.equal(writes,1);assert.equal(result.reason,reason);assert.equal(result.phase,phase);
    assert.equal(result.retry,false);assert.equal(result.mayHaveExecuted,true);
  }
});
test('deny unadvertised, risky and out-of-scope targets',()=>{
  for(const segment of [0,5,1.5])assert.throws(()=>capabilityPlan(map,args,segment));
  for(const diff of [{name:'保存'},{enabled:false},{capabilities:['inspect']},{options:['down']},{state:'invalid'}])
    assert.throws(()=>capabilityPlan({...map,controls:[{...slider,...diff}]},args));
  assert.throws(()=>capabilityPlan({...map,item:{...item,app:'explorer'}},args));
  assert.throws(()=>capabilityPlan(map,{...args,goal:'view:125'}));
});
test('format change limited to advertised switch',()=>{
  const note={...map,item:{app:'Notepad',title:'无标题 - 记事本'},controls:[{...slider,role:'Button',name:'粗体',state:'off',options:['on']}]};
  const plan=capabilityPlan(note,{...args,goal:'view:on'},4);
  const named=name=>capabilityPlan({...note,controls:[{...note.controls[0],name}]},{...args,goal:'view:on'});
  for(const name of ['加粗(Ctrl+B)','斜体(Ctrl+I)','删除线(Ctrl+Shift+X)'])assert.equal(named(name).steps[0].op,'view');
  for(const name of ['加粗(Ctrl+S)','斜体(Ctrl+B)','删除(Ctrl+Shift+X)'])assert.throws(()=>named(name));
  assert.equal(plan.segment,4);assert.equal(plan.steps.length,1);assert.ok(Object.isFrozen(plan.steps[0]));
});
test('fresh strict stamp, delta and stop; no replay',async()=>{
  for(const mode of ['ok','lost','wrong','changed','takeover','stale']){
    let writes=0;
    const state=mode==='wrong'?'2':'4';
    const result=await runCapability({plan:capabilityPlan(map,args),map:{...map,refs:bindControls(map,args.ids)},item,
      initial:{...map,stamp:'fresh',controls:[{...slider,state:mode==='stale'?'1':'3'}]},check(){},begin(){},progress(){},call:async(cmd,input)=>{
        if(cmd==='viewControl'){
          writes++;assert.equal(input.stamp,'fresh');
          if(mode==='lost'||mode==='takeover')throw Error(mode==='lost'?'IO':'VIEW_CONTROL_TAKEOVER');
          return {ok:true,verified:true,stableStamp:'B',state};
        }
        return {...map,stableStamp:mode==='changed'?'C':'B',controls:[{...slider,state,id:'6'}]};
      }});
    assert.equal(writes,mode==='stale'?0:1);assert.equal(result.ok,mode==='ok');
    if(result.ok){assert.equal(result.requiresNewApproval,true);assert.equal(result.report[0].after,'4');}
    else assert.equal(result.retry,false);
  }
});
