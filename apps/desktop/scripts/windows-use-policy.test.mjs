import test from 'node:test';
import assert from 'node:assert/strict';
import {desktopScope,windowsAccess,targetAllowed} from '../electron/windows-use-policy.mjs';
import {createWindowsBroker} from '../electron/windows-computer-use.mjs';

const online={signedIn:true,userId:'user',organizationId:'org',baseUrl:'https://example.invalid',config:{}};
const env={JW_CUA_CHAT:'1',JW_CUA_LEGACY:'1'};
const base={...desktopScope(online),ownerValid:true,env};
test('普通桌面策略默认允许，明确禁用、身份未定和来源异常时均拒绝',()=>{
  assert.ok(base.principal);
  assert.ok(windowsAccess(base).available);
  assert.ok(base.persistent);
  for(const change of [{signedIn:false},{userId:' '},{config:{allowBuiltInExtensions:false}}])assert.equal(desktopScope({...online,...change}).blocked,true);
  for(const change of [{ownerValid:false},{principal:null},{blocked:true},{env:{...env,JW_CUA_DISABLED:'1'}},{env:{...env,JW_CUA_DISABLED_ACTIONS:'typo'}}]){
    const p=windowsAccess({...base,...change});assert.equal(p.available,false);assert.equal(p.legacy,false);
  }
  assert.equal(windowsAccess({...base,env:{JW_CUA_CHAT:'1'}}).legacy,false);
});
test('本地及无组织会话仅支持逐次批准，不能继承组织的持久批准',()=>{
  for(const scope of [desktopScope({signedIn:false,localSession:true}),desktopScope({...online,organizationId:null})]){
    assert.notEqual(scope.principal,base.principal);assert.equal(scope.persistent,false);
    assert.ok(windowsAccess({...base,...scope}).available);
  }
  assert.notEqual(desktopScope({...online,organizationId:'another'}).principal,base.principal);
});
test('旧授权按实际应用和截图范围检查，不信任任务标签',()=>{
  for(const [app,disabled] of [['CalculatorApp','calc'],['Notepad','format'],['Notepad','input'],['mspaint','zoom'],['mspaint','select'],['JWControlFixture','format']]){
    const p=windowsAccess({...base,env:{...env,JW_CUA_DISABLED_ACTIONS:disabled}});
    assert.equal(targetAllowed(p,{app}),false);
  }
  const p=windowsAccess({...base,env:{...env,JW_CUA_DISABLED_ACTIONS:'screenshot'}});
  assert.equal(targetAllowed(p,{app:'Notepad'},false),true);assert.equal(targetAllowed(p,{app:'Notepad'},true),false);
});
test('窗口发现期间策略失效，迟到结果不泄露窗口标题',async()=>{
  const policy=windowsAccess(base);
  const broker=createWindowsBroker('.',async()=>'w','node',Date.now,null,async()=>{
    policy.enabled=false;return [{app:'Notepad',title:'private'}];
  },{access:()=>policy});
  await assert.rejects(broker.settings({action:'list'}),/POLICY_DISABLED/);
});
test('桌面代理即使开启旧配对也拒绝预览专属诊断',async()=>{
  const broker=createWindowsBroker('.',async()=>'w','node',Date.now,null,async()=>assert.fail(),{access:()=>windowsAccess(base)});
  await assert.rejects(broker.settings({action:'notepad-test',code:'fixture'}),/DIAGNOSTIC_DISABLED/);
});
