import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {testHost} from './cua-test-host.mjs';
import {createWindowsBroker} from '../electron/windows-computer-use.mjs';


// Real stdio and owner-watched pipe only. Every desktop operation is a stub.
test('同引擎快速更换 MCP：旧卡、执行中任务和旧配对均失效', {skip:process.platform!=='win32',timeout:30000},async t=>{
  const children=[];
  t.after(()=>{hold.resolve();for(const child of children)child.kill();broker.server.close();});
  const pipe=`\\\\.\\pipe\\jugglework-cua-lifecycle${process.pid}`;
  const showing=Promise.withResolvers(),hold=Promise.withResolvers();
  const calls=[];
  const access={enabled:true,legacy:true,disabled:[]};
  const root=testHost(t);
  const broker=createWindowsBroker(root,async()=>'local',process.execPath,Date.now,
    {register:()=>true,unregister(){}},async (cmd,input)=>{
      calls.push(cmd);
      if(cmd==='windows')return [{app:'Notepad',title:'fixture'}];
      if(cmd==='desktopIdentity')return {ok:true,app:'Notepad',identity:'a'.repeat(64),documentKey:'e'.repeat(64),inputEpoch:'1'};
      if(cmd==='snapshot')return {elements:[]};
      if(cmd==='visualMap'&&input.choiceEvidence){
        assert.equal(input.image,false);
        return {choiceStamp:'internal',groups:[{role:'List',selected:[true,false],name:'private'},{role:'ComboBox',selected:[false,true]}]};
      }
      throw Error(cmd);
    },{access:()=>access,context:()=>({available:true}),connection:async()=>'unchanged-engine',
      bar:()=>({show(){showing.resolve();return hold.promise;},close(){}})});
  await broker.start(pipe,()=>{});
  async function connect(){
    const [exe,...args]=broker.command(pipe);
    const child=spawn(exe,args,{windowsHide:true,stdio:['pipe','pipe','inherit']});
    children.push(child);
    const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    let id=0;
    async function rpc(method,params,notify=false){
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:notify?undefined:++id,method,params})+'\n');
      if(!notify)return JSON.parse((await lines.next()).value).result;
    }
    assert.ok(await rpc('initialize'));
    await rpc('notifications/initialized',{},true);
    return {child,async call(name){
      const result=await rpc('tools/call',{name});
      assert.ok(!result.isError,result.content[0].text);
      return JSON.parse(result.content[0].text);
    }};
  }
  const chat=(action,args)=>broker.settings({action:'chat-'+action,sessionId:'s',workspaceId:'local',...args});
  const open=()=>chat('open',{text:'记事本开启加粗'});
  const approve=card=>chat('approve',{requestId:card.requestId,windowId:card.windows[0].id});
  assert.equal((await open()).phase,'failed');
  const a=await connect();
  assert.equal((await broker.settings({action:'status'})).code,undefined);
  const old=await open();
  assert.equal(old.phase,'pending');
  a.child.stdin.end();
  const b=await connect();
  assert.equal((await chat('status',{requestId:old.requestId})).phase,'stopped');
  await assert.rejects(approve(old));
  const running=await open();
  await approve(running);await showing.promise;
  b.child.kill();
  const c=await connect();
  hold.resolve();
  assert.equal((await chat('status',{requestId:running.requestId})).phase,'stopped');
  assert.ok(!calls.includes('desktopActivate'));
  const {code}=await c.call('cua_pair');
  assert.ok(code);
  c.child.stdin.end();
  const d=await connect();
  assert.equal((await d.call('cua_status')).mode,'none');
  const fresh=await d.call('cua_pair');
  assert.notEqual(fresh.code,code);
  const {windows}=await broker.settings({action:'list'});
  await broker.settings({action:'grant',code:fresh.code,id:windows[0].id});
  assert.ok((await d.call('cua_get_window_state')).stateId);
  const pair=await d.call('cua_pair');
  const choice=await broker.settings({action:'list'});
  await broker.settings({action:'grant',code:pair.code,id:choice.windows[0].id});
  assert.deepEqual(await d.call('cua_choice_state'),{groups:[{role:'List',selected:[true,false]},{role:'ComboBox',selected:[false,true]}]});
  await assert.rejects(d.call('cua_choice_state'));
  const before=calls.length;
  access.enabled=false;access.legacy=false;
  await assert.rejects(d.call('cua_pair'),/POLICY_DISABLED/);
  await assert.rejects(d.call('display_info'),/POLICY_DISABLED/);
  await assert.rejects(broker.settings({action:'list'}),/POLICY_DISABLED/);
  assert.equal(calls.length,before);
  access.enabled=true;access.legacy=true;
  assert.equal((await open()).phase,'pending');
});
