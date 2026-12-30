import test from 'node:test';
import assert from 'node:assert/strict';
import {capabilityPlan,bindControls,revalidateMap,runCapability} from '../electron/windows-capabilities.mjs';
const item={app:'Example',title:'示例窗口'};
const tab={id:'1',role:'TabItem',name:'摘要',identity:'tab-A',enabled:true,selected:false,capabilities:['inspect','selectTab']};
const view={item,controls:[tab],stamp:'old',stableStamp:'stable'};
const map={...view,refs:bindControls(view,['1'])};
const args={task:'核对摘要',goal:'selectTab',ids:['1']};
const plan=capabilityPlan(view,args);
test('Explorer cannot authorize tab selection even if incorrectly advertised',()=>{
  const folder={...view,item:{app:'explorer',title:'文件资源管理器'}};
  assert.throws(()=>capabilityPlan(folder,args),/CAPABILITY_DENIED/);
  assert.equal(capabilityPlan(folder,{...args,goal:'inspect'}).steps[0].op,'inspect');
});
const fresh={...view,stamp:'new',controls:[{...tab,id:'7'}]};
test('focus and numbering drift accepted, new identity or critical state denied',()=>{
  assert.equal(revalidateMap(map,fresh),true);
  for(const change of [{identity:'other'},{enabled:false},{selected:true},{name:'删除'},{capabilities:['inspect']}])
    assert.throws(()=>revalidateMap(map,{...fresh,controls:[{...tab,...change}]}));
  assert.throws(()=>revalidateMap(map,{...fresh,stableStamp:'changed'}));
});
test('no arbitrary action, ambiguous tabs or unadvertised ability',()=>{
  for(const change of [{role:'Button'},{name:'付款'},{selected:true},{capabilities:[]}])
    assert.throws(()=>capabilityPlan({...view,controls:[{...tab,...change}]},args));
  assert.throws(()=>capabilityPlan({...view,controls:[tab,{...tab,id:'2'}]},args));
  for(const goal of ['click','write','selectTab:2'])assert.throws(()=>capabilityPlan(view,{...args,goal}));
});
test('latest strict stamp only; no replay after uncertain effect',async()=>{
  for(const mode of ['success','lost','wrong']){
    let writes=0;
    const result=await runCapability({initial:fresh,plan,item,map,begin(){},progress(){},check:async()=>{},call:async(cmd,input)=>{
      if(cmd==='selectTab'){
        writes++;assert.equal(input.stamp,'new');assert.equal(input.identity,'tab-A');
        if(mode==='lost')throw Error('sensitive');return {ok:true};
      }
      return {...fresh,controls:[{...tab,selected:mode==='success'}]};
    }});
    assert.equal(writes,1);assert.equal(result.ok,mode==='success');
    if(!result.ok){assert.equal(result.retry,false);assert.equal(result.mayHaveExecuted,true);}
  }
});
