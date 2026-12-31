import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compilePlan,executePlan,checked} from '../electron/windows-plan.mjs';

test('focus timeout or lost foreground never dispatches click or keyboard',async()=>{
  for(const timeout of [true,false]){
    const sent=[];
    const result=await executePlan({plan:compilePlan({app:'notepad',task:'前台验证',steps:['focus','click','type:测试']}),item:{},check:async()=>{},progress:()=>{},call:async(command,input)=>{
      if(command==='snapshot')return {stamp:'s',foreground:false,elements:[]};
      sent.push(input.op);assert.equal(input.awaitForeground,true);
      checked(!timeout,'FOCUS_TIMEOUT');return {ok:true};
    }});
    assert.deepEqual(sent,['focus']);assert.equal(result.reason,timeout?'FOCUS_TIMEOUT':'FOCUS_FAILED');assert.equal(result.retry,false);
  }
});

const plan=compilePlan({task:'核对加法',app:'calculator',steps:['press:1:1','press:+:1','press:2:2','press:=:3']});
const calc=(...steps)=>compilePlan({task:'核对计算',app:'calculator',steps});
test('calc expands to frozen legacy presses with integer displays',()=>{
  assert.deepEqual(calc('calc:1+2').steps,plan.steps);
  const division=calc('calc:72/8');
  assert.deepEqual(division.steps,calc('press:7:7','press:2:72','press:/:72','press:8:8','press:=:9').steps);
  assert.ok(Object.isFrozen(division.steps) && division.steps.every(Object.isFrozen));
  assert.deepEqual(calc('calc:0-12').steps.map(s=>s.expected),['0','0','1','12','-12']);
  assert.equal(calc('calc:0/5').steps.at(-1).expected,'0');
  const max=calc('calc:99999*99999');
  assert.equal(max.steps.length,12);
  assert.equal(max.steps.at(-1).expected,'9999800001');
});
test('calc rejects invalid arithmetic, extra commands and other apps',()=>{
  for(const expr of ['1/0','0/0','7/2','01+2','1+00','100000+1','1*100000','-1+2','1+-2','1.5*2','1 +2','1%2','1+2+3','1+2=','1+2\n','1+2;focus','１+2','1+'])
    assert.throws(()=>calc('calc:'+expr),/INVALID_PLAN/);
  for(const extra of ['focus','press:1:1','calc:2+3'])assert.throws(()=>calc('calc:1+2',extra),/INVALID_PLAN/);
  assert.throws(()=>compilePlan({task:'测试',app:'notepad',steps:['calc:1+2']}),/INVALID_PLAN/);
});
test('calc verifies each division key and stops on a wrong intermediate display',async()=>{
  const division=calc('calc:72/8');
  const buttons=['num7Button','num2Button','divideButton','num8Button','equalButton'];
  const elements=buttons.map(id=>({id,name:id,identity:id,automationId:id,role:'Button',actions:['invoke']}));
  for(const wrong of [false,true]){
    const sent=[];
    const result=await executePlan({plan:division,item:{app:'CalculatorApp',title:'计算器'},check:async()=>{},progress:()=>{},call:async(command,input)=>{
      if(command==='control'){sent.push(input.elementId);return {ok:true};}
      const i=sent.length;
      return {stamp:'s'+i,elements,calculatorDisplay:['0','7','72','72',wrong?'7':'8','9'][i],calculatorExpression:['','','','72/','72/','72/8='][i]};
    }});
    assert.deepEqual(sent,wrong?buttons.slice(0,4):buttons);
    assert.equal(result.ok,!wrong);
    if(wrong){assert.equal(result.reason,'DISPLAY_MISMATCH');assert.equal(result.retry,false);}
    else assert.equal(result.display,'9');
  }
});
test('reject invalid instructions and cross-app commands',()=>{
  for(const steps of [[],['key:Enter'],['click:1,2'],['type:中文','type:再写'],['type:x\n'],['press:1:1'],Array(13).fill('focus')])
    assert.throws(()=>compilePlan({task:'测试',app:'notepad',steps}));
  assert.throws(()=>compilePlan({task:'测试',app:'calculator',steps:['type:测试']}));
  assert.throws(()=>{plan.steps[0].key='9';});
});
async function simulate({wrong=false,duplicate=false,interrupt=false}={}){
  let count=0,images=0;
  const result=await executePlan({plan,item:{app:'Calculator',title:'计算器'},image:true,check:async()=>{},progress:()=>{},call:async(command,input)=>{
    if(command==='control'){
      assert.equal(input.stamp,'s'+count);count++;
      if(interrupt)throw Error('do not leak exception');
      return {ok:true};
    }
    if(input.image)images++;
    const elements=plan.steps.map((step,i)=>({role:'Button',name:step.key,id:'e'+i,identity:'u'+i,automationId:step.button,actions:['invoke']}));
    if(duplicate)elements.push(elements[0]);
    return {stamp:'s'+count,elements,calculatorDisplay:wrong&&count===2?'9':['0','1','1','2','3'][count],calculatorExpression:['','','1+','1+','1+2='][count],png:input.image?'fixture':undefined};
  }});
  return {result,count,images};
}
test('fresh state per step and final-only screenshot',async()=>{
  const {result,count,images}=await simulate();assert.equal(count,4);assert.equal(images,1);assert.equal(result.display,'3');assert.ok(result.ok);
});
test('abort on mismatch, ambiguity or uncertain action without replay',async()=>{
  const mismatch=await simulate({wrong:true});assert.equal(mismatch.count,2);assert.equal(mismatch.result.failedStep,2);assert.equal(mismatch.images,0);
  assert.equal((await simulate({duplicate:true})).count,0);
  const interrupted=await simulate({interrupt:true});assert.equal(interrupted.count,1);assert.equal(interrupted.result.retry,false);assert.equal(interrupted.result.mayHaveExecuted,true);
});
