import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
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
test('Windows: release failed start and retry after pipe conflict', {skip:process.platform!=='win32',timeout:15000},async()=>{
  const root=resolve(import.meta.dirname,'../dist-electron/p211-fix11/win-arm64-unpacked/resources/handsfree');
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
