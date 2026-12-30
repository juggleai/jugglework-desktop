import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {once} from 'node:events';
import assert from 'node:assert/strict';

const dir=mkdtempSync(join(import.meta.dirname,'.act-'));
const host=join(dir,'Host.exe'),fixture=join(dir,'VisualFixture.exe');
const opts={cwd:import.meta.dirname,timeout:20000,encoding:'utf8'};
const body='隔离清单';
function call(cmd,payload,error) {
  const r=spawnSync(host,[cmd],{...opts,input:JSON.stringify(payload)});
  assert(!r.stdout.includes(body) && !r.stderr.includes(body));
  if(error){assert.equal(r.status,1);assert.equal(r.stdout,'');assert.match(r.stderr,error);return;}
  assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
async function check(app) {
  const p=spawn(join(dir,app+'.exe'),['tabs']);
  try {
    const target=JSON.parse(execFileSync(fixture,['item',String(p.pid)],opts));
    assert.equal(target.pid,p.pid);
    const read=()=>call('visualMap',{target,image:false});
    let map=read();
    const get=(role,name)=>{
      const c=map.controls.find(c=>c.role===role && (!name || c.name===name));
      assert(c,JSON.stringify(map.controls));return c;
    };
    const act=(c,action,value,error,patch={})=>{
      const req={target,identity:c.identity,stamp:map.stamp,action,value,...patch};
      const result=call('actControl',req,error);
      if(error) return;
      assert.equal(result.ok,true);assert.equal(result.verified,true);
      assert(c.capabilities.includes(action));
      map=read();assert.notEqual(map.stamp,req.stamp);assert.equal(map.stableStamp,result.stableStamp);
      const next=map.controls.find(i=>i.identity===c.identity);
      if(action!=='invoke') assert.equal(next.state,action==='fill'?'filled':value);
      else assert.deepEqual(next.capabilities,['inspect']);
    };
    if(app==='JWChecklist') {
      const edit=get('Edit'),box=get('CheckBox'),button=get('Button','生成预览');
      assert.equal(edit.state,'empty',JSON.stringify(edit));assert.equal(box.state,'off');
      act(button,'invoke','',/CONTROL_DENIED/);
      for(const v of [null,1,'','a','甲'.repeat(33),'一\n']) act(edit,'fill',v,/INVALID_REQUEST/);
      act(edit,'fill','密码',/SENSITIVE/);
      map=read();
      act(edit,'fill',body,/CHANGED/,{stamp:map.stableStamp});
      act(edit,'fill',body,/CONTROL_DENIED/,{identity:'unknown'});
      act(edit,'fill',body,/ACT_CONTROL/,{target:{...target,start:'0'}});
      act(box,'invoke','',/CONTROL_DENIED/);
      const stamp=map.stamp;
      act(edit,'fill',body);
      act(box,'toggle','on',/CHANGED/,{stamp});
      act(edit,'fill',body,/CONTROL_DENIED/);
      act(box,'toggle','on');act(box,'toggle','on',/CONTROL_DENIED/);act(get('CheckBox'),'toggle','off');
      act(get('ListItem','重要'),'select','on');
      const ready=get('Button','生成预览');assert.equal(ready.state,'ready');act(ready,'invoke','');
      act(ready,'invoke','',/CONTROL_DENIED/);
    } else if(app==='JWRequest') {
      const combo=get('ComboBox');assert.deepEqual(combo.options,['设备','软件'],JSON.stringify(combo));
      assert.equal(combo.state,'设备');act(combo,'choose','其他',/INVALID_REQUEST/);
      act(combo,'choose','软件');act(get('RadioButton','紧急'),'select','on');
      act(get('RadioButton','紧急'),'select','on',/CONTROL_DENIED/);
    } else {
      assert(map.controls.every(c=>c.capabilities.every(a=>['inspect','selectTab'].includes(a))));
      act(map.controls[0],'invoke','',/APP_DENIED/);
    }
    console.log(app,'OK');
  } finally {if(p.exitCode===null){const done=once(p,'exit');p.kill();await done;}}
}
try {
  execFileSync(process.execPath,['build.mjs',host],{...opts,stdio:'inherit'});
  execFileSync(join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),['/nologo','/codepage:65001','/r:System.Web.Extensions.dll','/out:'+fixture,'VisualFixture.cs'],{...opts,stdio:'inherit'});
  for(const app of ['JWChecklist','JWRequest','VisualFixture']) await check(app);
} finally {rmSync(dir,{recursive:true,force:true,maxRetries:5});}
