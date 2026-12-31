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

const field=(id,role,name,op,state,extra={})=>({id,role,name,identity:'native:'+id,enabled:true,capabilities:['inspect',op],state,...extra});
const title=field('1','Edit','清单标题','fill','empty');
const preview=field('2','Button','生成预览','invoke','needsFill');
const category=field('1','ComboBox','类别','choose','设备',{options:['设备','软件']});
const priority=field('1','ListItem','重要','select','off');
function execute(app,controls,goal,call){
  const item={app,title:'本地夹具'},ids=controls.map(c=>c.id);
  const source={...map,item,controls};
  const plan=capabilityPlan(source,{task:'核对',goal:'act:'+goal,ids});
  return runCapability({item,plan,map:{item,stamp:'a',stableStamp:'A',refs:bindControls(source,ids)},
    initial:{controls,stamp:'focus',stableStamp:'A'},call,check(){},progress(){},begin(){}});
}
test('fixture fill then preview requires native verification and a fresh ready button',async()=>{
  for(const mode of ['ok','wrongText','pending','unverified','unlocked']){
    const writes=[];
    const result=await execute('JWChecklist',[title,preview],'fill=验收清单,invoke',async(cmd,input)=>{
      if(cmd==='actControl'){
        writes.push([input.action,input.identity,input.stamp,input.value]);
        return {ok:true,verified:mode!=='unverified',stableStamp:writes.length===1?'B':'C'};
      }
      const done=writes.length===2;
      return {stamp:'next',stableStamp:done?'C':'B',controls:[
        {...title,state:'filled',capabilities:['inspect'],value:mode==='wrongText'?'其他':undefined},
        done?{...preview,enabled:mode==='unlocked',capabilities:['inspect'],state:undefined}:
          {...preview,id:'7',state:mode==='pending'?'needsFill':'ready'}]};
    });
    assert.equal(result.ok,mode==='ok');
    const expected=[['fill','native:1','focus','验收清单']];
    if(['ok','unlocked'].includes(mode))expected.push(['invoke','native:2','next','']);
    assert.deepEqual(writes,expected);
  }
});
test('fixture choice/list readback rejects changed options, ambiguous identity and stale effects',async()=>{
  for(const [app,c,goal,state] of [['JWRequest',category,'choose=软件','软件'],['JWChecklist',priority,'select','on']]){
    for(const mode of ['ok','stale','duplicate','inconsistent']){
      let writes=0;
      const stableStamp=mode==='stale'?'A':'B';
      const result=await execute(app,[c],goal,async cmd=>{
        if(cmd==='actControl'){writes++;return {ok:true,verified:true,stableStamp}}
        const controls=[{...c,state}];
        if(mode==='duplicate')controls.push({...c,role:'Text'});
        if(mode==='inconsistent')Object.assign(controls[0],c===category?{options:['软件','设备']}:{selected:false});
        return {stamp:'b',stableStamp,controls};
      });
      assert.equal(result.ok,mode==='ok');assert.equal(writes,1);
      if(!result.ok)assert.equal(result.retry,false);
    }
  }
});
test('fixture policy rejects unsafe drafts, read-only input and non-fixture targets',()=>{
  assert.throws(()=>execute('JWChecklist',[title],'fill=支付'));
  assert.throws(()=>execute('JWChecklist',[{...title,readOnly:true}],'fill=清单'));
  assert.throws(()=>execute('Other',[priority],'select'));
  assert.throws(()=>execute('JWRequest',[{...category,options:['设备','软件','其他']}],'choose=软件'));
});
