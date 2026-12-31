import {spawn,spawnSync,execFileSync} from 'node:child_process';
import {copyFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {once} from 'node:events';
import assert from 'node:assert/strict';

const dir=mkdtempSync(join(import.meta.dirname,'.checklist-'));
const host=join(dir,'Host.exe');
function run(cmd,input,deny=false,exe=host){
  const r=spawnSync(exe,[cmd],{input:JSON.stringify(input),encoding:'utf8',timeout:10000,maxBuffer:8*1024*1024});
  if(r.error) throw r.error;
  assert.equal(r.status,deny?1:0,`${cmd} ${input?.op}: ${r.stderr}`);
  if(deny) {
    assert.equal(r.stdout,'');
    return r.stderr.trim();
  }
  return JSON.parse(r.stdout);
}
let app;
try {
  execFileSync(process.execPath,[join(import.meta.dirname,'build.mjs'),host],{stdio:'inherit'});
  app=spawn(join(dir,'JWChecklist.exe'));
  let target;
  for(let i=0;i<20 && !target;i++) {
    await delay(150);
    target=run('windows').find(w=>w.pid===app.pid && w.app==='JWChecklist');
  }
  assert(target);
  const other=join(mkdtempSync(join(dir,'other-')),'Host.exe');
  copyFileSync(host,other);
  assert.equal(run('checklist',{target,op:'observe'},true,other),'P2:CHECKLIST_PATH_DENIED');
  const observe=(image=false)=>run('checklist',{target,op:'observe',image});
  let s=observe();
  assert.deepEqual([s.title,s.star,s.priority,s.preview],['',false,'普通','']);
  assert.deepEqual(s.fields.map(f=>f.role),['Edit','CheckBox','ListItem','ListItem','Button']);
  const initial=s.stamp;
  const deny=(op,args={})=>run('checklist',{target,op,stamp:s.stamp,...args},true);
  const act=(op,args={})=>{
    assert.deepEqual(run('checklist',{target,op,stamp:s.stamp,...args}),{ok:true});
    s=observe();
  };
  run('snapshot',{...target,image:false},true);
  run('snapshot',{...target,image:false,control:true},true);
  run('control',{target,op:'focus',stamp:initial},true);
  run('checklist',{target:{...target,start:'0'},op:'observe'},true);
  deny('preview');
  for(const text of ['','文A','文\n','文'.repeat(33)]) deny('fill',{text});
  act('fill',{text:'原生验收'});
  assert.equal(s.title,'原生验收');
  deny('fill',{text:'覆盖'});
  assert.equal(deny('toggle',{stamp:initial}),'P2:CHECKLIST_STALE_STAMP');
  const beforeToggle=s.stamp;
  act('toggle');
  assert.equal(s.star,true);
  assert.equal(deny('preview',{stamp:beforeToggle}),'P2:CHECKLIST_STALE_STAMP');
  deny('toggle');
  deny('select',{priority:'紧急'});
  const beforeSelect=s.stamp;
  act('select',{priority:'重要'});
  assert.equal(s.priority,'重要');
  assert.equal(deny('preview',{stamp:beforeSelect}),'P2:CHECKLIST_STALE_STAMP');
  act('select',{priority:'普通'});
  assert.equal(s.priority,'普通');
  act('select',{priority:'重要'});
  act('preview');
  assert.equal(s.preview,'原生验收 · 重要 · 已标记');
  assert(s.fields.every(f=>!f.enabled));
  deny('select',{priority:'普通'});
  const frame=observe(true);
  assert(frame.png.startsWith('iVBOR') && frame.width>0 && frame.height>0);
  console.log('Checklist OK:',s.preview,frame.width,frame.height);
} finally {
  if(app && app.exitCode===null && app.pid) {
    const done=once(app,'exit');
    app.kill();
    await done;
  }
  rmSync(dir,{recursive:true,force:true,maxRetries:5});
}
