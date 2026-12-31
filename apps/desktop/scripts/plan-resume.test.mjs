import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compilePlan,executePlan,resumePlan} from '../electron/windows-plan.mjs';

test('interrupted navigation verifies prior effect; no repeated input',async()=>{
  let point,caret=0,stamp='blank',foreground=true;
  const sent=[];
  const opts={item:{app:'Notepad',title:'note'},check:async()=>{},progress:()=>{},pause:p=>{point=p;},call:async(command,input)=>{
    if(command==='snapshot')return {stamp:`window:${caret}:${foreground}`,foreground,verifiedTitle:input.typedText?'note':undefined,elements:[{role:'Document',name:'',automationId:'',identity:'same',documentStamp:stamp,empty:stamp==='blank',focused:foreground,actions:['keypress','type'],caret,id:'e'}]};
    assert.equal(input.stamp,`window:${caret}:${foreground}`);
    sent.push(input.key||input.op);
    if(input.op==='type'){stamp='typed';caret=2;}
    if(input.op==='focus')foreground=true;
    if(input.key==='Home'){foreground=false;caret=0;}
    if(input.key==='Right')caret++;
    return {ok:true};
  }};
  const first=await executePlan({...opts,plan:compilePlan({app:'notepad',task:'中断',steps:['type:测试','key:Home','key:Right']})});
  assert.equal(first.reason,'FOCUS_LOST');assert.equal(point.position,0);
  const run=()=>executePlan({...opts,checkpoint:point,plan:resumePlan(point)});
  stamp='changed';assert.equal((await run()).reason,'DOCUMENT_CHANGED');
  stamp='typed';caret=1;assert.equal((await run()).reason,'POSITION_CHANGED');
  caret=0;assert.ok((await run()).ok);assert.deepEqual(sent,['type','Home','focus','focus','Right']);
});
test('only explicit pre-send refusals retain the unissued navigation key',async()=>{
  for(const [reason,dispatch] of [['USER_INPUT','not_sent'],['LOST_FOCUS','not_sent'],['FOCUS_MISMATCH','not_sent'],['USER_INPUT',undefined],['INPUT_INCOMPLETE_DO_NOT_RETRY',undefined]]){
    let point,typed=false;
    const plan=compilePlan({app:'notepad',task:'中断',steps:['type:测试','key:Home','key:Right']});
    const result=await executePlan({plan,item:{app:'Notepad',title:'note'},check:async()=>{},progress:()=>{},pause:p=>{point=p;},call:async(command,input)=>{
      if(command==='snapshot')return {stamp:typed?'doc':'blank',foreground:true,verifiedTitle:input.typedText?'note':undefined,elements:[{role:'Document',name:'',automationId:'',id:'1',identity:'same',documentStamp:typed?'document':'blank',empty:!typed,focused:true,actions:['type','keypress'],caret:typed?2:0}]};
      if(input.op==='type'){typed=true;return {ok:true};}
      return {ok:false,reason,dispatch};
    }});
    assert.equal(result.retry,false);
    if(!dispatch){assert.equal(point,undefined);assert.equal(result.mayHaveExecuted,true);continue;}
    assert.equal(result.reason,reason);assert.equal(result.mayHaveExecuted,false);assert.equal(point.position,2);
    assert.deepEqual(resumePlan(point).steps.map(s=>s.key??s.op),['focus','assert_position','Home','Right']);
  }
});
test('request grammar is closed and frozen',()=>{
  const make=steps=>compilePlan({app:'request',task:'测试',steps});
  for(const steps of [['submit'],['draft:软件:紧急','tab'],['draft:未知:普通']])assert.throws(()=>make(steps));
  const plan=make(['draft:软件:普通']);assert.equal(plan.steps.length,4);assert.throws(()=>{plan.steps[0].value='设备';});
});
