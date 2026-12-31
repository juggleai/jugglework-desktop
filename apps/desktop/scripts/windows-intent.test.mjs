import test from 'node:test';
import assert from 'node:assert/strict';
import {parseIntent,compileIntent} from '../electron/windows-intent.mjs';

function snapshot(paint=false){
  const names=paint?['缩放']:['Italic (Ctrl+I)','删除线','加粗'];
  return {item:{app:paint?'mspaint':'Notepad',title:'无标题'},stamp:'s',stableStamp:'v',
    controls:names.map((name,i)=>({id:String(i+1),identity:`node${i}`,name,enabled:true,
      role:paint?'Slider':'Button',capabilities:['inspect','view'],
      state:paint?'100':i===2?'on':'off',options:paint?['up','down']:[i===2?'off':'on']}))};
}

function compile(label,app,capability,total,map){
  const intent=parseIntent(label);
  assert.deepEqual([intent.app,intent.capability,intent.label,intent.total],[app,capability,label,total]);
  const plan=compileIntent(intent,map);
  assert.equal(plan.steps.length,total);
  assert.ok(Object.isFrozen(plan)&&Object.isFrozen(plan.steps)&&plan.steps.every(Object.isFrozen));
  return plan;
}

test('双格式按指令顺序绑定，已开启的加粗仍计入核验步骤',()=>{
  const map=snapshot();
  const plan=compile('记事本开启加粗和斜体','Notepad','format',2,map);
  assert.equal(plan.composite,true);
  assert.equal(plan.maxWrites,1);
  assert.deepEqual(plan.steps.map(s=>[s.kind,s.op,s.value]),[['bold','inspect','on'],['italic','view','on']]);
  assert.deepEqual(plan.map.refs.map(r=>r.identity),['node2','node0']);
  map.controls[0].options.length=0;
  assert.deepEqual(plan.map.refs[1].options,['on']);
  assert.ok(Object.isFrozen(plan.map.refs[1].options));
});

test('关闭加粗与画图单刻度缩放',()=>{
  const plan=compile('记事本关闭加粗','Notepad','format',1,snapshot());
  assert.equal(plan.steps[0].value,'off');
  for(const [label,value] of [['画图放大','up'],['画图缩小','down']]){
    const [step]=compile(label,'Paint','zoom',1,snapshot(true)).steps;
    assert.deepEqual([step.kind,step.value],['zoom',value]);
  }
});

test('计算器无需控件图，按实际按键计数并核对最终显示',()=>{
  for(const [expr,result] of [['72/8','9'],['0-12','-12'],['3*4','12'],['99999+99999','199998']]){
    const plan=compile(`计算器 ${expr}`,'Calculator','calc',expr.length+1,null);
    assert.equal(plan.app,'calculator');
    assert.equal(plan.steps.map(s=>s.key).join(''),expr+'=');
    assert.equal(plan.steps.at(-1).expected,result);
  }
});

test('拒绝前后夹带、隐藏字符、重复格式和无效算式',()=>{
  for(const text of [null,42,{},'','请画图放大','画图缩小\n','画图放大后保存','画图\u200b放大',
    '记事本开启加粗和加粗','记事本关闭加粗；画图放大','记事本开启加粗和斜体。',
    '计算器 72/8=','计算器 72/8\n退出','计算器 1/0','计算器 1/2','计算器 02+1',
    '计算器 100000+1','计算器 1+2*3','计算器 1+2 ','计算器 1+2\u2028'])assert.equal(parseIntent(text),null);
});

test('拒绝错误应用、歧义控件、未授权方向和伪造预览',()=>{
  const zoom=parseIntent('画图放大');
  assert.throws(()=>compileIntent(zoom,snapshot()),/INVALID_MAP/);
  const map=snapshot(true);
  map.controls.push({...map.controls[0],id:'2',identity:'other',name:'Zoom'});
  assert.throws(()=>compileIntent(zoom,map),/AMBIGUOUS_TARGET/);
  map.controls.pop();
  map.controls[0].options=['down'];
  assert.throws(()=>compileIntent(zoom,map));
  assert.throws(()=>compileIntent({...zoom,total:2},map),/INVALID_INTENT/);
  assert.throws(()=>compileIntent({...zoom,label:'画图缩小并保存'},map),/INVALID_INTENT/);
});
