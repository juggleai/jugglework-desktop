import test from 'node:test';
import assert from 'node:assert/strict';
import {bindControls,capabilityPlan,runCapability} from '../electron/windows-capabilities.mjs';
const box={identity:'original',id:'1',role:'CheckBox',name:'标记',enabled:true,capabilities:['inspect','toggle'],state:'off'};
const map={item:{app:'JWChecklist',title:'清单'},controls:[box],stamp:'a',stableStamp:'A'};
const plan=(goal,m=map)=>capabilityPlan(m,{task:'核验',goal:'act:'+goal,ids:['1']});
const run=(goal,call)=>runCapability({map:{...map,refs:bindControls(map,['1'])},plan:plan(goal),initial:map,item:map.item,call,check(){},progress(){},begin(){}});
test('reject malformed, mismatched and untrusted targets',()=>{
  for(const s of ['toggle','toggle=other','invoke','toggle=on,select','click','fill=密码'])assert.throws(()=>plan(s));
  assert.throws(()=>plan('toggle=on',{...map,item:{app:'Other',title:'清单'}}));
  assert.throws(()=>plan('toggle=on',{...map,controls:[{...box,name:'提交'}]}));
  assert.throws(()=>plan('invoke',{...map,controls:[{...box,role:'Button',name:'生成预览',capabilities:['invoke'],state:'needsFill'}]}));
});
test('satisfied state is observed but never dispatched',async()=>{
  const calls=[];const r=await run('toggle=off',async cmd=>{calls.push(cmd);return map});
  assert.deepEqual(calls,['visualMap']);assert.equal(r.report[0].skipped,true);
});
test('lost acknowledgement never replays',async()=>{
  let n=0;const r=await run('toggle=on',async()=>{n++;throw Error()});
  assert.equal(n,1);assert.equal(r.retry,false);assert.equal(r.mayHaveExecuted,true);
});
test('unexpected change after verified action stops plan',async()=>{
  const r=await run('toggle=on',async cmd=>cmd==='actControl'?{ok:true,verified:true,stableStamp:'B'}:map);
  assert.equal(r.reason,'MAP_CHANGED');assert.equal(r.phase,'verify');assert.equal(r.report.length,0);
});
