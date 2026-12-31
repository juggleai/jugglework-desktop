import {test} from 'node:test';
import {testHost} from './cua-test-host.mjs';
import assert from 'node:assert/strict';
import {createWindowsBroker} from '../electron/windows-computer-use.mjs';
import {resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';

test('window discovery preserves unchanged choices but invalidates stale identities',async()=>{
  let workspace='a',item={app:'Notepad',title:'empty',hwnd:'42',pid:9,start:'1'},others=[];
  const broker=createWindowsBroker('.',async()=>workspace,'node',Date.now,null,async()=>item?[{...item},...others]:[]);
  const list=async()=> (await broker.settings({action:'list'})).windows;
  const first=(await list())[0].id;
  others=[{app:'JWChecklist',title:'list'}];
  const refreshed=await list();assert.equal(refreshed.length,2);assert.equal(refreshed[0].id,first);
  item.title='edited';const renamed=(await list())[0].id;assert.notEqual(renamed,first);
  item.start='2';const restarted=(await list())[0].id;assert.notEqual(restarted,renamed);
  workspace='b';const moved=(await list())[0].id;assert.notEqual(moved,restarted);
  const same=item;item=null;await list();item=same;assert.notEqual((await list())[0].id,moved);
});
test('Control lease: stale state, hotkey, 12 action cap, no replay', {skip:process.platform!=='win32',timeout:30000},async t=>{
  const root=testHost(t);
  let stop,actions=0;
  const shortcuts={register(_,callback){stop=callback;return true;},unregister(){stop=null;}};
  let note=false,typed=false,foreground=true,caret=0,blockHome=false,manual=false;
  const keys=[];
  let offset=0,mapStamp='first',paint=false,zoom=3;
  let formatting=false;
  const target={app:'Notepad',title:'NotePad',hwnd:'42',pid:9,start:'1'};
  const formats=['加粗(Ctrl+B)','斜体(Ctrl+I)','删除线(Ctrl+Shift+X)'];
  const states=['off','off','off'],writes=[];
  const stamps=()=>({stamp:`s:${states.join(':')}`,stableStamp:`v:${states.join(':')}`});
  const mock=async (command,input)=>{
    if(formatting){
      if(command==='windows')return [{...target}];
      assert.deepEqual(input.target,target);
      if(command==='visualMap')return {...stamps(),taskStamp:'T',inputEpoch:'123',controls:formats.map((name,i)=>({
        id:String(i+1),identity:`format${i}`,role:'Button',name,enabled:true,state:states[i],
        capabilities:['inspect','view'],options:[states[i]==='off'?'on':'off']
      }))};
      assert.equal(command,'viewControl');
      writes.push(input.identity);
      assert.equal(input.stamp,stamps().stamp);
      assert.equal(input.value,'on');
      const i=writes.length-1;
      assert.ok(i<2);assert.equal(input.identity,`format${i}`);assert.equal(states[i],'off');
      states[i]=input.value;
      return {ok:true,verified:true,stableStamp:stamps().stableStamp,state:states[i]};
    }
    if(paint){
      if(command==='windows')return [{app:'mspaint',title:'Paint'}];
      if(command==='visualMap')return {stamp:`s${zoom}`,stableStamp:`v${zoom}`,controls:[{id:'1',identity:'z',role:'Slider',name:'缩放',enabled:true,state:String(zoom),options:['up'],capabilities:['inspect','view']}]};
      assert.equal(command,'viewControl');assert.equal(input.stamp,`s${zoom}`);zoom++;
      return {ok:true,verified:true,stableStamp:`v${zoom}`,state:String(zoom)};
    }
    if(note){
      if(command==='visualMap')return {stamp:mapStamp,controls:[{id:'1',identity:'editor',role:'Document',enabled:true}]};
      if(command==='windows')return [{app:'Notepad',title:'note'}];
      if(command==='snapshot')return {stamp:`column:${caret+1}`,verifiedTitle:input.typedText?'note':undefined,foreground,elements:[{id:'1',name:'',automationId:'',identity:'editor',documentStamp:typed?'doc':'blank',role:'Document',actions:['type','keypress'],empty:!typed,focused:foreground,caret}]};
      if(input.key==='Home' && blockHome){blockHome=false;return {ok:false,dispatch:'not_sent',reason:'USER_INPUT'};}
      keys.push(input.key??input.op);
      if(input.op==='type'){typed=true;caret=2;}
      if(input.key==='Home'){foreground=manual;caret=0;}
      if(input.op==='focus')foreground=true;
      if(input.key==='Right')caret=1;
      return {ok:true};
    }
    if(command==='windows')return [{app:'CalculatorApp',title:'fixture'}];
    if(input?.op==='calculate'){assert.equal(input.expression,'123+456=');return {steps:['1','12','123','123','4','45','456','579'],display:'579'};}
    if(command==='snapshot')return {stamp:'unit',elements:[]};
    assert.equal(command,'control'); actions++;return {ok:true};
  };
  const broker=createWindowsBroker(root,async()=> 'test','node',()=>Date.now()+offset,shortcuts,mock);
  const pipe=`\\\\.\\pipe\\jugglework-cua-policy${process.pid}`;
  await broker.start(pipe,()=>{});
  const child=spawn(resolve(root,'native/Windows/JuggleWork.ComputerUse.Windows.exe'),['connect',`policy${process.pid}`]);
  child.stdin.write(process.pid+'\n');
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  async function send(v){
    child.stdin.write((typeof v==='string'?v:'control:'+Buffer.from(JSON.stringify(v)).toString('base64'))+'\n');
    return JSON.parse((await lines.next()).value);
  }
  async function grant(){
    const task='check';
    const {code}=await send({op:'prepare',task});
    const {windows}=await broker.settings({action:'list'});
    await broker.settings({action:'approve-control',task,code,id:windows[0].id,seconds:180});
    return windows[0].id;
  }
  try{
    await grant();stop();assert.equal((await send('cua_status')).reason,'EMERGENCY_STOP');
    await grant();
    for(let i=0;i<12;i++){
      const {windowId,stateId}=await send({op:'observe'});
      const packet={op:'focus',windowId,stateId};
      assert.equal((await send(packet)).remainingActions,11-i);
      assert.ok((await send(packet)).denied);
    }
    assert.equal(actions,12);assert.equal((await send('cua_status')).reason,'LIMIT_REACHED');assert.equal(stop,null);
    const batch={op:'calculate',windowId:await grant(),expression:'123+456='};
    assert.ok((await send({...batch,expression:'123+456=7'})).denied);
    assert.ok((await send({...batch,windowId:'wrong'})).denied);
    assert.equal((await send(batch)).display,'579');
    assert.equal((await send('cua_status')).reason,'BATCH_STOPPED');
    assert.ok((await send(batch)).denied);
    paint=true;
    for(let i=1;i<=5;i++){
      const pair=await send('cua_pair');
      const id=(await broker.settings({action:'list'})).windows[0].id;
      await broker.settings({action:'grant',id,code:pair.code,image:false});
      const {mapId}=await send('cua_visual_map');
      const request={op:'semantic',task:'缩放',goal:'view:up',ids:['1'],mapId};
      const p=await send(request);
      if(i===5){assert.equal(p.code,'CAPABILITY_DENIED');break;}
      assert.equal(p.segment,i);
      const packet={op:'run_plan',planId:p.planId};
      assert.ok((await send(packet)).denied);
      await broker.settings({action:'approve-plan',id,planId:p.planId,code:p.code});
      const result=await send(packet);assert.equal(result.ok,true);assert.equal(result.segment,i);
      assert.equal((await send('cua_status')).reason,'PLAN_STOPPED');
      assert.ok((await send(packet)).denied);assert.ok((await send(request)).denied);
    }
    assert.equal(zoom,7);paint=false;note=true;
    const original=await send({op:'plan',app:'notepad',task:'导航',steps:['type:测试','key:Home','key:Right']});
    const approve=async ({planId,code})=>broker.settings({action:'approve-plan',id:(await broker.settings({action:'list'})).windows[0].id,planId,code});
    await approve(original);
    const run=planId=>send({op:'run_plan',planId});
    assert.equal((await run(original.planId)).paused,true);
    assert.equal((await send('cua_status')).mode,'none');
    const resumed=await send({op:'resume',planId:original.planId});
    assert.ok(resumed.planId && resumed.planId!==original.planId);
    assert.ok((await run(resumed.planId)).denied);
    await approve(resumed);assert.ok((await run(original.planId)).denied);
    assert.ok((await run(resumed.planId)).ok);
    assert.deepEqual(keys,['type','Home','focus','Right']);
    assert.ok((await send({op:'resume',planId:original.planId})).denied);
    typed=false;caret=0;keys.length=0;blockHome=manual=true;
    const fresh=await send({op:'plan',app:'notepad',task:'派发前暂停',steps:['type:测试','key:Home','key:Right']});
    await approve(fresh);
    const stopped=await run(fresh.planId);
    assert.equal(stopped.paused,true);assert.equal(stopped.mayHaveExecuted,false);
    assert.equal(stopped.dispatch,'not_sent');assert.equal((await send('cua_status')).mode,'none');
    const next=await send({op:'resume',planId:fresh.planId});
    assert.equal(next.steps.length,4);assert.ok((await run(next.planId)).denied);
    await approve(next);assert.ok((await run(next.planId)).ok);
    assert.deepEqual(keys,['type','focus','Home','Right']);
    keys.length=0;
    async function observe(){
      const {code}=await send('cua_pair');
      await broker.settings({action:'grant',id:(await broker.settings({action:'list'})).windows[0].id,code,image:false});
      const view=await send('cua_visual_map');assert.ok(view.mapId);assert.equal(view.stamp,undefined);
      return {op:'semantic',mapId:view.mapId,goal:'note:测试',ids:['1'],task:'定位'};
    }
    const expired=await observe();offset+=121000;
    assert.equal((await send(expired)).code,'MAP_EXPIRED');
    const pending=await send(await observe());await approve(pending);mapStamp='changed';
    const stoppedMap=await run(pending.planId);
    assert.equal(stoppedMap.reason,'MAP_CHANGED');assert.equal(stoppedMap.mayHaveExecuted,false);
    assert.equal((await send('cua_status')).mode,'none');assert.deepEqual(keys,[]);
    formatting=true;
    const pair=await send('cua_pair');
    const [{id}]=(await broker.settings({action:'list'})).windows;
    await broker.settings({action:'grant',id,code:pair.code,image:false});
    assert.equal((await send('cua_status')).mode,'read-only');
    const {mapId,controls}=await send('cua_visual_map');
    assert.ok(mapId);assert.deepEqual(controls.map(c=>c.name),formats);
    assert.equal((await send('cua_status')).mode,'none');
    assert.ok((await send('cua_visual_map')).denied);
    const request={op:'prepare_task',mapId,task:'同时开启加粗与斜体',ids:['1','2'],values:['on','on']};
    const frozen=await send(request);
    assert.ok(frozen.planId && frozen.code && frozen.code!==pair.code);
    assert.equal(frozen.steps.length,2);
    assert.match(frozen.steps[0],/加粗/);assert.match(frozen.steps[1],/斜体/);
    assert.equal((await send('cua_status')).mode,'pending');
    assert.ok((await run(frozen.planId)).denied);
    await broker.settings({action:'approve-plan',id,planId:frozen.planId,code:frozen.code});
    assert.equal((await send('cua_status')).mode,'plan');
    assert.deepEqual(writes,[]);
    assert.equal((await run(frozen.planId)).ok,true);
    const released=await send('cua_status');
    assert.equal(released.mode,'none');assert.equal(released.reason,'PLAN_STOPPED');assert.equal(stop,null);
    assert.ok((await run(frozen.planId)).denied);assert.ok((await send(request)).denied);
    assert.deepEqual(writes,['format0','format1']);assert.deepEqual(states,['on','on','off']);
  }finally{child.kill();broker.server.close();}
});
