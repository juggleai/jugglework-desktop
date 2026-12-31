import test from 'node:test';
import assert from 'node:assert/strict';
import {compileTask,runTask} from '../electron/windows-task.mjs';
import {bindControls} from '../electron/windows-capabilities.mjs';
const task='开启加粗和斜体',packet={task,ids:['1','2'],values:['on','on']};
function fixture(states=['off','off','off'],paint=false,request=packet){
  const item={app:paint?'mspaint':'Notepad',title:'无标题'};
  const names=paint?['铅笔','缩放','橡皮擦']:['加粗','斜体','删除线'];
  const snapshot=()=>({item,stamp:'s'+states,stableStamp:'v'+states,taskStamp:'T',inputEpoch:'1',controls:names.map((name,i)=>{
    const options=name==='缩放'?['up','down']:states[i]==='on'?(paint?[]:['off']):['on'];
    return {name,role:name==='缩放'?'Slider':'Button',id:String(i+1),identity:'n'+i,enabled:true,
      capabilities:options.length?['inspect','view']:['inspect'],options,state:states[i]};
  })});
  const req=paint?{...packet,values:['on','up']}:request;
  const map=snapshot(),plan=compileTask(map,req),writes=[];
  async function run(change=()=>{},prepare=()=>{}){
    let reads=0,expectedStamp='T';
    const initial=snapshot();delete initial.item;prepare(initial);
    return runTask({map:{item,stamp:map.stamp,stableStamp:map.stableStamp,refs:bindControls(map,req.ids)},plan,item,initial,check(){},begin(){},progress(){},call:async(cmd,input)=>{
      if(cmd==='visualMap'){const view=snapshot();change(view,++reads);return view;}
      assert.equal(input.stamp,snapshot().stamp);assert.equal(input.inputEpoch,'1');assert.equal(input.taskStamp,expectedStamp);
      const index=Number(input.identity.slice(1));writes.push(index);
      if(paint&&index===0)states[2]='off';
      states[index]=input.value==='up'?'101':input.value;
      const ack={ok:true,verified:true,state:states[index],stableStamp:snapshot().stableStamp};change(ack,0);expectedStamp=ack.noteStamp??ack.pencilStamp??expectedStamp;return ack;
    }});
  }
  return {map,plan,run,writes};
}
test('删除线按原生身份关闭，重排和编号变化不改变目标',async()=>{
  const f=fixture(['off','off','on'],false,{task:'关闭删除线',ids:['3'],values:['off']});
  const r=await f.run(undefined,v=>{v.controls.reverse();for(const c of v.controls)delete c.id});
  assert.equal(r.finalVerified,true);assert.deepEqual(f.writes,[2]);
});
test('记事本拒绝缺失证据、敏感树和具有不同编号的同格式别名',async()=>{
  for(const change of [v=>v.controls[0].identity=' ',v=>v.stableStamp=1,v=>v.controls[2].isPassword=true,
    v=>v.controls.push({name:'Bold',role:'CheckBox',identity:'other',id:'4'})]){
    const f=fixture();change(f.map);assert.throws(()=>compileTask(f.map,packet));
    const g=fixture();assert.equal((await g.run(undefined,change)).ok,false);assert.deepEqual(g.writes,[]);
  }
});
test('无状态的重复身份也阻止写后确认、跳过确认和终验',async()=>{
  for(const [first,at] of [['off',1],['on',1],['off',3]]){
    const f=fixture([first,'off','off']);
    const r=await f.run((v,n)=>{if(n===at)v.controls.push({identity:'n0',role:'Text',name:'其他'})});
    assert.equal(r.ok,false);assert.equal(r.retry,false);
    assert.deepEqual(f.writes,at===3?[0,1]:first==='on'?[]:[0]);
  }
});
for(const a of ['off','on'])for(const b of ['off','on'])test(`双格式 ${a}/${b}`,async()=>{
  const f=fixture([a,b,'off']);const result=await f.run();
  assert.equal(result.finalVerified,true);assert.equal(result.report.length,2);
  assert.deepEqual(f.writes,[0,1].filter(i=>[a,b][i]==='off'));assert.equal(f.plan.maxWrites,f.writes.length);
});
test('首次加粗后仅接纳已核验的新指纹，后续每次读取必须一致',async()=>{
  const stamp='A'.repeat(43)+'=';
  for(const fail of [0,1,2,3]){
    const f=fixture();const r=await f.run((v,n)=>{if(n)v.taskStamp=n===fail?'wrong':stamp;else if(f.writes.length===1)v.noteStamp=stamp});
    assert.equal(r.finalVerified,fail===0);assert.deepEqual(f.writes,fail===1?[0]:[0,1]);
  }
  for(const first of ['off','on']){
    const f=fixture([first,'off','off']);const r=await f.run((v,n)=>{if(!n)v.noteStamp=first==='off'?'bad':stamp});
    assert.equal(r.reason,'MAP_CHANGED');assert.equal(f.writes.length,1);
  }
});
test('画图工具和缩放共用编排器',async()=>{
  const f=fixture(['off','100','on'],true);assert.equal((await f.run()).ok,true);assert.deepEqual(f.writes,[0,1]);
});
test('画图已选工具仅检查；跳过、回读及终验均拒绝无状态重复身份',async()=>{
  const ready=fixture(['on','100','off'],true);
  assert.equal((await ready.run()).ok,true);assert.deepEqual(ready.writes,[1]);
  for(const [first,at,index,writes] of [['on',1,0,[]],['off',1,0,[0]],['off',1,1,[0]],['off',2,1,[0,1]],['off',3,0,[0,1]]]){
    const f=fixture([first,'100',first==='on'?'off':'on'],true);
    const r=await f.run((v,n)=>{if(n===at)v.controls.push({identity:'n'+index,role:'Text',name:'其他'})});
    assert.equal(r.ok,false);assert.equal(r.retry,false);assert.deepEqual(f.writes,writes);
  }
});
test('画图拒绝敏感树、工具回读矛盾和缩放能力漂移',async()=>{
  for(const [at,change] of [[1,v=>v.controls[2].isPassword=true],[1,v=>v.controls[0].selected=false],
    [1,v=>v.controls[1].options=['down']],[2,v=>v.controls[1].state='102'],[3,v=>v.controls[1].capabilities=['inspect']]]){
    const f=fixture(['off','100','on'],true);
    const r=await f.run((v,n)=>{if(n===at)change(v)});
    assert.equal(r.ok,false);assert.equal(r.retry,false);assert.deepEqual(f.writes,at===1?[0]:[0,1]);
  }
});
test('禁止重复目标、未知动作和额外参数',()=>{
  const {map}=fixture();for(const diff of [{ids:['1','1']},{values:['up','on']},{script:'x'},{values:['on']}])assert.throws(()=>compileTask(map,{...packet,...diff}));
});
test('停止不重放，末次目标漂移不得成功',async()=>{
  for(const [at,change] of [[0,()=>{throw Error('lost')}],[1,v=>v.inputEpoch='2'],[1,v=>v.controls[2].state='on'],[1,v=>v.taskStamp='changed'],[1,v=>v.controls[1].identity='swap'],[3,v=>v.controls[0].state='off']]){
    const f=fixture(),r=await f.run((v,n)=>{if(n===at)change(v)});
    assert.equal(r.ok,false);assert.equal(r.retry,false);assert.equal(f.writes.length,at===3?2:1);
    if(at===3)assert.equal(r.outcome,'final_unverified');
  }
});
test('画图回读拒绝保留原因且不再派发缩放',async()=>{
  for(const reason of ['READ_CONTEXT','READ_IDENTITY','READ_UNSTABLE','READ_TIMEOUT','CONTROL_DENIED','private']){
    const f=fixture(['off','100','on'],true);
    const r=await f.run((ack,n)=>{if(!n)Object.assign(ack,{ok:false,phase:'verify',reason});});
    assert.deepEqual(f.writes,[0]);assert.equal(r.retry,false);assert.equal(r.finalVerified,false);
    assert.equal(r.reason,reason==='private'?'UNKNOWN_EFFECT':reason);
  }
});
test('仅铅笔允许原生确认的新指纹，后续读取须严格匹配',async()=>{
  for(const match of [true,false]){
    const f=fixture(['off','100','on'],true);const stamp='p'.repeat(44);
    const result=await f.run((v,n)=>{if(n===0&&v.state==='on')v.pencilStamp=stamp;if(n&&match)v.taskStamp=stamp});
    assert.equal(result.ok,match);assert.equal(f.writes.length,match?2:1);
  }
});
test('铅笔回读只传递有限字段和有效采样时间',async()=>{
  for(const [field,sample,ms] of [['ACCESS',2,1320],['private',2,125],['COUNT',9,125],['NAME',1,-1]]){
    const f=fixture(['off','100','on'],true);
    const r=await f.run((a,n)=>{if(!n)Object.assign(a,{ok:false,phase:'verify',reason:'READ_CONTEXT',readback:{field,sample,ms,raw:'private'}})});
    assert.deepEqual(r.readback,field==='ACCESS'?{field,sample,ms}:undefined);assert.deepEqual(f.writes,[0]);assert.equal(r.retry,false);
  }
});
test('节点分类计数只保留白名单且总数一致，不回传原始字段',async()=>{
  for(const roles of [{Text:1,Button:1},{private:2},{Text:1}]){
    const f=fixture(['off','100','on'],true);
    const nodes={added:{count:2,roles,raw:'private'},removed:{count:0,roles:{}}};
    const r=await f.run((a,n)=>{if(!n)Object.assign(a,{ok:false,phase:'verify',reason:'READ_CONTEXT',readback:{field:'COUNT',sample:1,ms:1500,nodes}})});
    assert.deepEqual(r.readback.nodes,roles.Button?{added:{count:2,roles},removed:nodes.removed}:undefined);assert.deepEqual(f.writes,[0]);
  }
});
test('新增子树仅透传局部结构和铅笔状态，拒绝循环和未知标签',async()=>{
  for(const parent of [-1,0]){
    const f=fixture(['off','100','on'],true);
    const nodes={added:{count:1,roles:{Other:1}},removed:{count:0,roles:{}},pencil:parent===-1?'on':'private',shape:[{role:'ToolTip',parent,inert:true,name:'private'}]};
    const r=await f.run((a,n)=>{if(!n)Object.assign(a,{ok:false,phase:'verify',reason:'READ_CONTEXT',readback:{field:'COUNT',sample:1,ms:1500,nodes}})});
    assert.deepEqual(r.readback.nodes.shape,parent===-1?[{role:'ToolTip',parent,inert:true}]:undefined);
    assert.equal(r.readback.nodes.pencil,parent===-1?'on':undefined);assert.deepEqual(f.writes,[0]);
  }
});
test('画图缩放后仅接受已验证的 101 及一致的末次指纹',async()=>{
  for(const bad of ['none','state','stamp','final']){
    const f=fixture(['off','100','on'],true),stamp='Z'.repeat(43)+'=';
    const r=await f.run((v,n)=>{
      if(!n&&v.state==='101'){v.zoomStamp=bad==='stamp'?'bad':stamp;if(bad==='state')v.state='102'}
      if(n>=2&&!(n===3&&bad==='final'))v.taskStamp=stamp;
    });
    assert.equal(r.finalVerified,bad==='none');assert.deepEqual(f.writes,[0,1]);
  }
});
test('缩放采样失败保留安全分类，不重复派发',async()=>{
  for(const reason of ['READ_STALE','READ_NODE','UNSAFE_TREE','TAKEOVER']){
    const f=fixture(['off','100','on'],true);
    const r=await f.run((v,n)=>{if(!n&&v.state==='101')Object.assign(v,{ok:false,verified:false,reason,phase:'verify'})});
    assert.equal(r.reason,reason);assert.equal(r.finalVerified,false);assert.equal(r.retry,false);assert.deepEqual(f.writes,[0,1]);
  }
});
test('缩放 COUNT 只返回有限脱敏结构，不回传文本或重复缩放',async()=>{
  for(const parent of [-1,0]){
    const f=fixture(['off','100','on'],true);
    const nodes={zoom:'101',pencil:'on',barChanges:1,added:{count:2,roles:{Pane:1,Text:1}},removed:{count:0,roles:{}},minus:[],plus:[{role:'Pane',parent,owner:'Custom',name:'private'},{role:'Text',parent:0,owner:'Pane',patterns:[10017],focused:false,id:'private'}]};
    const r=await f.run((v,n)=>{if(!n&&v.state==='101')Object.assign(v,{ok:false,phase:'verify',reason:'READ_CONTEXT',readback:{field:'COUNT',sample:1,ms:2182,nodes}})});
    assert.equal(r.readback.nodes.zoom,'101');assert.equal(r.readback.nodes.plus?.length,parent===-1?2:undefined);
    assert.equal(JSON.stringify(r).includes('private'),false);assert.deepEqual(f.writes,[0,1]);assert.equal(r.retry,false);
  }
});
test('记事本回读仅暴露白名单字段，拒绝后不补做',async()=>{
  for(const field of ['STATUS_MATCH','STATUS_DIRECTION','STATUS_ID','PARENT','ADDED','IDENTITY','private']){
    const f=fixture();const r=await f.run((v,n)=>{if(!n)Object.assign(v,{ok:false,phase:'verify',reason:'READ_CONTEXT',readback:{field,sample:1,ms:250,name:'private',nodes:{}}})});
    assert.deepEqual(r.readback,field==='private'?undefined:{field,sample:1,ms:250});
    assert.equal(r.finalVerified,false);assert.equal(r.retry,false);assert.deepEqual(f.writes,[0]);
  }
});
