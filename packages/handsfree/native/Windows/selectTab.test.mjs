import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {once} from 'node:events';
import assert from 'node:assert/strict';

const dir=mkdtempSync(join(import.meta.dirname,'.tabs-'));
const host=join(dir,'Host.exe'),fixture=join(dir,'VisualFixture.exe');
const opts={cwd:import.meta.dirname,timeout:20000,encoding:'utf8'};
function call(cmd,payload,error) {
  const r=spawnSync(host,[cmd],{...opts,input:JSON.stringify(payload)});
  if(error){assert.equal(r.status,1);assert.equal(r.stdout,'');assert.match(r.stderr,error);return;}
  assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
async function check(mode) {
  const draft=mode==='draft';
  const p=spawn(draft?join(dir,'JWRequest.exe'):fixture,[mode]);
  try {
    const target=JSON.parse(execFileSync(fixture,['item',String(p.pid)],opts));
    assert.equal(target.pid,p.pid);
    const read=error=>call('visualMap',{target,image:false},error);
    if(mode==='terminal') return read(/APP_DENIED/);
    const change=async op=>{p.stdin.write(op+'\n');await once(p.stdout,'data',{signal:AbortSignal.timeout(5000)});};
    let map=read();
    const tabs=()=>map.controls.filter(c=>c.capabilities.includes('selectTab'));
    const select=(item,error,stamp=map.stamp)=>call('selectTab',{target,stamp,identity:item.identity},error);
    assert.deepEqual(tabs().map(c=>[c.name,c.selected]),draft? [['编辑',true],['摘要',false]]:[['General',true],['Details',false]],JSON.stringify(map.controls));
    assert(map.controls.every(c=>c.capabilities.includes('inspect')));
    if(!draft){
      assert(!JSON.stringify(map).includes('SampleBody'));
      for(const name of ['查看','权限设置','https://example.invalid','摘要']) select(map.controls.find(c=>c.name===name),/TAB_DENIED/);
      for(const op of ['move','focus','status','chrome','toggle']) {
        const old=map;await change(op);map=read();
        assert.notEqual(old.stamp,map.stamp,op);
        assert.equal(old.stableStamp===map.stableStamp,op!=='toggle',op);
        select(tabs()[1],/CHANGED/,old.stamp);
      }
    }
    select(tabs()[0],/TAB_DENIED/);
    select(tabs()[1],/CHANGED/,map.stableStamp);
    for(const i of [1,0]) {
      const old=map,tab=tabs()[i];
      assert.deepEqual(select(tab),{ok:true});map=read();
      assert.notEqual(map.stableStamp,old.stableStamp);
      assert.equal(tabs()[i].selected,true);assert.equal(tabs()[i].identity,tab.identity);
      console.log(mode,tab.name,'OK');
    }
    if(!draft){
      const tab=tabs()[1];await change('disable');const old=map;map=read();
      assert.notEqual(old.stableStamp,map.stableStamp);assert.equal(tabs().length,0);select(tab,/TAB_DENIED/);
      await change('secret');read(/SENSITIVE/);
    }
  } finally {if(p.exitCode===null){const done=once(p,'exit');p.kill();await done;}}
}
try {
  execFileSync(process.execPath,['build.mjs',host],{...opts,stdio:'inherit'});
  execFileSync(join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),['/nologo','/codepage:65001','/r:System.Web.Extensions.dll','/out:'+fixture,'VisualFixture.cs'],{...opts,stdio:'inherit'});
  for(const mode of ['draft','tabs','terminal']) await check(mode);
} finally {rmSync(dir,{recursive:true,force:true,maxRetries:5});}
