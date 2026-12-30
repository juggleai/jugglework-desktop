import {spawn,spawnSync,execFileSync} from 'node:child_process';
import {copyFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {once} from 'node:events';
import assert from 'node:assert/strict';

const dir=mkdtempSync(join(import.meta.dirname,'.request-'));
const host=join(dir,'Host.exe');
function run(input,deny=false,cmd='requestForm',exe=host) {
  const r=spawnSync(exe,[cmd],{input:JSON.stringify(input),encoding:'utf8',timeout:10000,maxBuffer:8*1024*1024});
  if(r.error) throw r.error;
  assert.equal(r.status,deny?1:0,`${cmd} ${input?.op}: ${r.stderr}`);
  if(!deny) return JSON.parse(r.stdout);
  assert.equal(r.stdout,'');
  return r.stderr.trim();
}
let app;
try {
  execFileSync(process.execPath,[join(import.meta.dirname,'build.mjs'),host],{stdio:'inherit'});
  app=spawn(join(dir,'JWRequest.exe'));
  let target;
  for(let i=0;i<20 && !target;i++) {
    await delay(150);
    target=run(undefined,false,'windows').find(w=>w.pid===app.pid && w.app==='JWRequest');
  }
  assert(target);
  const other=join(mkdtempSync(join(dir,'other-')),'Host.exe');
  copyFileSync(host,other);
  assert.equal(run({target,op:'observe'},true,'requestForm',other),'P2:REQUEST_PATH_DENIED');
  run({target:{...target,start:'0'},op:'observe'},true);
  const observe=(image=false)=>run({target,op:'observe',image});
  let s=observe();
  const deny=(op,value,extra={})=>run({target,op,value,stamp:s.stamp,...extra},true);
  const act=(op,value)=>{
    const stamp=s.stamp;
    assert.deepEqual(run({target,op,value,stamp}),{ok:true});
    s=observe();
    assert.equal(s[op],value);
    assert.equal(deny('tab','编辑',{stamp}),'P2:REQUEST_STALE_STAMP');
  };
  const tabs=[['编辑','TabItem'],['摘要','TabItem']];
  assert.deepEqual([s.category,s.urgency,s.tab,s.summary],['设备','普通','编辑','']);
  assert.deepEqual(s.fields.map(f=>[f.key,f.role]),[['category','ComboBox'],['普通','RadioButton'],['紧急','RadioButton'],...tabs]);
  assert(s.fields.every(f=>f.enabled && f.identity));
  assert.equal(new Set(s.fields.map(f=>f.identity)).size,5);
  run({...target,image:false},true,'snapshot');
  run({...target,image:false,control:true},true,'snapshot');
  run({target,op:'focus',stamp:s.stamp},true,'control');
  deny('category','软件',{image:false});
  deny('urgency','设备');
  deny('tab','提交');
  deny('category','软件',{stamp:undefined});
  act('category','软件');
  act('urgency','紧急');
  act('tab','摘要');
  assert.deepEqual(s.fields.map(f=>[f.key,f.role]),tabs);
  assert.equal(s.summary,'软件 · 紧急');
  assert.equal(deny('category','设备'),'P2:REQUEST_NOT_EDITING');
  assert.equal(deny('urgency','普通'),'P2:REQUEST_NOT_EDITING');
  const frame=observe(true);
  assert.equal(frame.stamp,s.stamp);
  assert(frame.png.startsWith('iVBOR') && frame.width>0 && frame.height>0);
  act('tab','编辑');
  assert.deepEqual([s.category,s.urgency,s.summary],['软件','紧急','']);
  act('urgency','普通');
  act('category','设备');
  act('tab','摘要');
  assert.equal(s.summary,'设备 · 普通');
  console.log('JWRequest OK:',frame.summary,frame.width,frame.height,s.summary);
} finally {
  if(app && app.exitCode===null && app.pid) {
    const done=once(app,'exit');
    app.kill();
    await done;
  }
  rmSync(dir,{recursive:true,force:true,maxRetries:5});
}
