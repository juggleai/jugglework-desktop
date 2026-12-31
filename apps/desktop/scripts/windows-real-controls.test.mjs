import test from 'node:test';
import assert from 'node:assert/strict';
import {compilePlan, executePlan} from '../electron/windows-plan.mjs';

const note = compilePlan({task:'草稿',app:'notepad',steps:['type:春天，来了。']});
const calc = compilePlan({task:'按键',app:'calculator',steps:['press:+:0']});
async function run(plan, change = () => {}, override = {}) {
  const typing = plan.app === 'notepad';
  const item = Object.freeze({hwnd:'13',pid:22,start:'34',app:typing?'Notepad':'CalculatorApp',
    title:typing?'无标题':'计算器',...override});
  const writes = [], reads = [];
  const result = await executePlan({plan,item,image:true,check:async()=>{},progress:()=>{},call:async(cmd,input)=>{
    if(cmd === 'control') { writes.push(input); return {ok:true}; }
    const sent = writes.length > 0;
    reads.push(input);
    const c = {id:sent?'e8':'e2',identity:'42:7',focused:typing,...(typing ?
      {role:'Document',name:'',automationId:'Text Area',actions:sent?['keypress']:['type','keypress'],
        documentStamp:sent?'filled':'blank',empty:!sent} :
      {role:'Button',name:'加',automationId:'plusButton',actions:['invoke']})};
    const view = {stamp:sent?'after':'before',foreground:typing,elements:[c]};
    if(!typing) Object.assign(view,{calculatorDisplay:'0',calculatorExpression:sent?'0+':''});
    if(input.typedIdentity==='42:7' && input.typedText==='春天，来了。' && input.image===false) view.verifiedTitle='*无标题';
    if(input.image) view.png='test';
    change(input.image?'final':sent?'after':'before',view,c);
    return view;
  }});
  return {item,result,writes,reads};
}

test('原生 plan 只派发一次；编号可变，精确文本仅用于即时回读，标题只更新本次执行',async()=>{
  for(const plan of [note,calc]){
    const {item,result,writes,reads}=await run(plan);
    assert.equal(result.ok,true);
    assert.deepEqual(writes,[{target:item,stamp:'before',elementId:'e2',op:plan.steps[0].op,
      ...(plan===note?{text:'春天，来了。'}:{})}]);
    assert.deepEqual(reads.map(r=>[r.control,r.plan,r.image]),[[true,true,false],[true,true,false],[true,true,true]]);
    assert.equal(reads[2].title,plan===note?'*无标题':item.title);
    assert.ok(!('typedText' in reads[2]) && !('typedIdentity' in reads[2]));
    assert.doesNotMatch(JSON.stringify(result),/春天|无标题|42:7/);
  }
});

test('拒绝跨应用、篡改按键和越界草稿，编译与执行均校验内容',async()=>{
  for(const plan of [note,calc])assert.equal((await run(plan,undefined,{app:'Other'})).writes.length,0);
  const replace=(plan,fields)=>({...plan,steps:[{...plan.steps[0],...fields}]});
  assert.equal((await run(replace(calc,{button:'num1Button'}))).writes.length,0);
  for(const text of ['密 码','验，证码','转账','提 交','输入\n','中文a','文'.repeat(508)]){
    assert.throws(()=>compilePlan({app:'notepad',task:'草稿',steps:['type:'+text]}));
    assert.equal((await run(replace(note,{text}))).writes.length,0);
  }
});

for(const plan of [note,calc])for(const phase of ['before','after','final']){
  test(`${plan.app} ${phase} 敏感、歧义或回读证据不符即停止，不重放`,async()=>{
    const changes=[
      (v,c)=>v.elements.push({...c,id:'e9',identity:'other'}),
      (v,c)=>v.elements.push({role:'Text',id:'e9',name:'',identity:c.identity}),
      (v,c)=>v.elements.push({role:'Text',id:c.id,name:''}),
      v=>v.elements.push({role:'Text',id:'e9',name:'ＰＡＳＳ ＷＯＲＤ'}),
      v=>v.elements.push({role:'Text',id:'e9',name:'[REDACTED]'}),
      (v,c)=>{c.sensitive=true;},(v,c)=>{c.name='提交';},(v,c)=>{c.enabled=false;},
      (v,c)=>{delete c.identity;},(v,c)=>{delete c.automationId;},
    ];
    if(phase!=='before') changes.push((v,c)=>{c.identity='new';},v=>{v.stamp='before';});
    if(plan===note){
      changes.push(v=>{v.foreground=false;},(v,c)=>{c.focused=false;},(v,c)=>{c.readOnly=true;},
        (v,c)=>{c.empty=!c.empty;},(v,c)=>{c.value='不匹配';},(v,c)=>{delete c.documentStamp;});
      if(phase==='before') changes.push((v,c)=>{c.actions=['keypress'];});
      else changes.push((v,c)=>{c.documentStamp='blank';});
      if(phase==='after') changes.push(v=>{delete v.verifiedTitle;},v=>{v.verifiedTitle='';});
    }else{
      changes.push((v,c)=>{c.actions=[];},v=>{delete v.calculatorExpression;},v=>{v.calculatorDisplay='1';});
      if(phase!=='before')changes.push(v=>{v.calculatorExpression='';});
    }
    for(const change of changes){
      const {result,writes}=await run(plan,(at,v,c)=>{if(at===phase)change(v,c);});
      assert.equal(result.ok,false,String(change));assert.equal(result.retry,false);
      assert.equal(writes.length,phase==='before'?0:1);
      assert.equal(result.phase,phase==='after'?'verify':phase);
      assert.equal(result.mayHaveExecuted,phase==='after');
    }
  });
}
