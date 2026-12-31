import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createWindowsBroker} from '../electron/windows-computer-use.mjs';
import {dispatchOnce} from '../../../packages/handsfree/src/windows-mcp.mjs';
test('probe failure and lost approval never dispatch',async()=>{
  for(const disconnected of [false,true]){
    const calls=[];
    const result=await dispatchOnce(async action=>{calls.push(action);if(disconnected)throw Error();return {mode:'none'};},'write','cua_run_plan',{planId:'x'});
    assert.ok(result.denied);assert.deepEqual(calls,['cua_status']);
  }
});
test('no replay after delivery even on lost acknowledgement',async()=>{
  const calls=[];
  await assert.rejects(dispatchOnce(async (a,retry)=>{calls.push([a,retry]);if(a==='write')throw Error();return {mode:'plan',planId:'x'};},'write','cua_run_plan',{planId:'x'}));
  assert.deepEqual(calls,[['cua_status',undefined],['write',false]]);
});
import {testHost} from './cua-test-host.mjs';
test('Windows: relay killed before ACK retries only status, at most once', {skip:process.platform!=='win32',timeout:30000},async t=>{
  let server,client;
  t.after(()=>{client?.kill();server?.kill();});
  const root=testHost(t),suffix=`ack${process.pid}`;
  const frames=[];
  let drops=0,target='cua_status';
  // Only exercise the pipe. Record delivery before killing the server without replying.
  function listen(){
    const relay=server=spawn(resolve(root,'native/Windows/JuggleWork.ComputerUse.Windows.exe'),['serve',suffix],{windowsHide:true});
    relay.stdin.write(process.pid+'\n');
    const ready=Promise.withResolvers();
    createInterface({input:relay.stdout}).on('line',action=>{
      if(action==='ready')return ready.resolve();
      if(action==='disconnected')return;
      frames.push(action);
      if(action==='mcp_alive')return relay.stdin.write('{"alive":true}\n');
      if(action===target && drops>0){
        drops--;
        relay.once('exit',()=>listen());
        relay.kill('SIGKILL');
        return;
      }
      relay.stdin.write('{"mode":"notepad-text"}\n');
    });
    return ready.promise;
  }
  await listen();
  client=spawn(process.execPath,[resolve(root,'bin/jugglework-handsfree-computer-use.mjs'),'mcp',`\\\\.\\pipe\\jugglework-cua-${suffix}`],{windowsHide:true,stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:client.stdout})[Symbol.asyncIterator]();
  let id=0;
  async function rpc(method,params){
    client.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n');
    return JSON.parse((await lines.next()).value).result;
  }
  await rpc('initialize');
  client.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const call=name=>rpc('tools/call',{name});
  const status='cua_status',alive='mcp_alive';
  drops=1;
  assert.equal(JSON.parse((await call(status)).content[0].text).mode,'notepad-text');
  assert.deepEqual(frames.splice(0),[alive,status,alive,status]);
  for(const name of ['cua_pair','cua_apply_text',status]){
    target=name;
    drops=name===status?2:1;
    const result=await call(name);
    assert.equal(result.isError,true);
    assert.match(result.content[0].text,/PIPE_UNAVAILABLE/);
    assert.deepEqual(frames.splice(0),name===status?[status,alive,status]:name==='cua_pair'?[name]:[status,name]);
    assert.ok(!(await call(status)).isError);
    assert.deepEqual(frames.splice(0),[alive,status]);
  }
});
test('Windows: release failed start and retry after pipe conflict', {skip:process.platform!=='win32',timeout:15000},async t=>{
  const root=testHost(t);
  const create=()=>createWindowsBroker(root,async()=> 'fixture');
  const name=`jugglework-cua-retry${process.pid}`;
  const other=create();
  let pending,active;
  function connect(){
    if(!pending){
      active=create();
      pending=active.start(name,()=>{active.server.close();pending=undefined;});
    }
    return pending;
  }
  try {
    await other.start(name,()=>{});
    await assert.rejects(connect(),/授权代理启动失败/);
    assert.equal(pending,undefined);
    other.server.close();
    const broker=await connect();
    assert.equal((await broker.settings({action:'status'})).paired,false);
  }finally{other.server.close();active?.server.close();}
});
