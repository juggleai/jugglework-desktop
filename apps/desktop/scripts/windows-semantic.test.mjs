import test from 'node:test';
import assert from 'node:assert/strict';
import {semanticPlan,visualFailure} from '../electron/windows-semantic.mjs';
const item={app:'JWRequest',title:'test'};
const controls=[['ComboBox',''],['RadioButton','紧急'],['TabItem','摘要']].map(([role,name],i)=>({id:String(i+1),role,name,identity:String(i+1),enabled:true}));
const args={task:'测试',goal:'draft:软件:紧急',ids:['1','2','3']};
test('semantic binding requires exact roles, identities and references',()=>{
  const plan=semanticPlan({item,controls},args);assert.ok(plan.semantic&&Object.isFrozen(plan.steps));
  for(const ids of [['1','3','2'],['1','2'],['1','2','-1'],['1','2','3','4']])assert.throws(()=>semanticPlan({item,controls},{...args,ids}));
  assert.throws(()=>semanticPlan({item,controls:[...controls,controls[0]]},args),/AMBIGUOUS/);
  assert.throws(()=>semanticPlan({item,controls:controls.map(c=>({...c,enabled:false}))},args));
});
test('unknown apps, injection and unsafe goals cannot dispatch',()=>{
  assert.throws(()=>semanticPlan({item:{app:'Browser'},controls},args));
  for(const goal of ['submit','draft:软件:紧急\n','click:42:42','delete','pay'])assert.throws(()=>semanticPlan({item,controls},{...args,goal}));
  assert.equal(visualFailure('VISUAL_MAP_SENSITIVE'),'SENSITIVE_TARGET');
  assert.equal(visualFailure('VISUAL_MAP_MAPPING'),'MAPPING_UNCERTAIN');
  for(const code of ['VISUAL_MAP_LABEL_CHANGED','VISUAL_MAP_CAPTURE_CHANGED','NATIVE_TIMEOUT','VISUAL_MAP_TREE_FAILED','MAP_CHANGED'])assert.equal(visualFailure(code),code);
  assert.equal(visualFailure('private data'),'OBSERVE_FAILED');
  assert.equal(visualFailure('VISUAL_MAP_TREE_SIBLING_COM'),'VISUAL_MAP_TREE_SIBLING_COM');
  assert.equal(visualFailure('VISUAL_MAP_TREE_LABEL_PRIVATE'),'OBSERVE_FAILED');
  for(const field of ['PROCESS','CLASS','TITLE','HOST'])assert.equal(visualFailure('VISUAL_MAP_APP_DENIED_'+field),'VISUAL_MAP_APP_DENIED_'+field);
});
