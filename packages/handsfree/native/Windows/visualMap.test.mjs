import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,mkdirSync,copyFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import assert from 'node:assert/strict';

const dir=mkdtempSync(join(tmpdir(),'jw-map-'));
const host=join(dir,'Host.exe'), fixture=join(dir,'VisualFixture.exe');
const options={cwd:import.meta.dirname,timeout:20000,encoding:'utf8',maxBuffer:8<<20};
function read(target,image,error,command='visualMap') {
  const result=spawnSync(host,[command],{...options,input:JSON.stringify(command==='visualMap'?{target,image}:{...target,image})});
  if(error) {
    assert.equal(result.status,1); assert.equal(result.stdout,''); assert.match(result.stderr,error);
    console.log('拒绝',result.stderr.trim()); return;
  }
  assert.equal(result.status,0,result.stderr); return JSON.parse(result.stdout);
}
async function check(app,mode,error) {
  const p=spawn(app,[mode],{stdio:'ignore'});
  try {
    const target=JSON.parse(execFileSync(fixture,['item',String(p.pid)],options));
    assert.equal(target.pid,p.pid);
    if(error) return read(target,true,error);
    const map=read(target,false);
    assert(!('png' in map)); assert(map.controls.length>0 && map.controls.length<=80);
    const {png,...same}=read(target,true);
    assert.deepEqual(same,map);
    const buffer=Buffer.from(png,'base64');
    assert.equal(buffer.readUInt32BE(16),map.width); assert.equal(buffer.readUInt32BE(20),map.height);
    for(const {rect:[x,y,w,h],center:[cx,cy]} of map.controls) {
      assert(x>=0 && y>=0 && x+w<=map.width && y+h<=map.height);
      assert.equal(cx,x+Math.floor(w/2)); assert.equal(cy,y+Math.floor(h/2));
    }
    const labels=map.controls.filter(c=>c.badge);
    assert.ok(labels.length);
    for(const [i,{badge:[x,y,w,h]}] of labels.entries()){
      assert.ok(x>=0&&y>=0&&x+w<=map.width&&y+h<=map.height);
      for(const {badge:[a,b,c,d]} of labels.slice(0,i))assert.ok(a+c<=x||x+w<=a||b+d<=y||y+h<=b);
    }
    const sample=labels.find(c=>['摘要','重要'].includes(c.name))??labels[0];
    if(mode==='draft'){
      const items=map.controls.filter(c=>['ListItem','TabItem'].includes(c.role));assert.equal(items.length,2);
      for(const c of items)assert.ok(['corrected','verified'].includes(c.confidence),JSON.stringify(c));
    }
    console.log(target.app,mode,map.width,map.height,map.dpi,map.controls.length,JSON.stringify(sample));
    const probe=['png',String(sample.badge[0]+1),String(sample.badge[1]+1)];
    if(mode==='many') probe.push(...map.controls.find(c=>c.name==='Marker').center.map(String));
    execFileSync(fixture,probe,{...options,input:buffer});
    if(mode==='many') {
      assert.equal(map.controls.length,80);
      assert(!JSON.stringify(map).includes('SampleBody'));
      assert(map.controls.some(c=>c.role==='Edit' && c.name===''));
      assert(map.controls.some(c=>c.name.length===64));
      read({...target,start:'0'},false,/STALE_TARGET/);
    } else read(target,false,/SNAPSHOT_APP_DENIED/,'snapshot');
  } finally {
    if(p.exitCode===null && p.signalCode===null) { const done=once(p,'exit'); p.kill(); await done; }
  }
}
try {
  const framework=join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319');
  for(const [source,test] of [['MapGeometry','MapGeometryTests'],['MapLabels','MapLabelsTest']]){
    const exe=join(dir,test+'.exe');
    execFileSync(join(framework,'csc.exe'),['/nologo','/codepage:65001','/lib:'+join(framework,'WPF'),'/r:WindowsBase.dll,UIAutomationClient.dll,UIAutomationTypes.dll','/out:'+exe,source+'.cs',test+'.cs'],{...options,stdio:'inherit'});
    execFileSync(exe,[],{...options,stdio:'inherit'});
  }
  execFileSync(process.execPath,['build.mjs',host],{...options,stdio:'inherit'});
  execFileSync(join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),['/nologo','/codepage:65001','/r:System.Web.Extensions.dll','/out:'+fixture,'VisualFixture.cs'],{...options,stdio:'inherit'});
  mkdirSync(join(dir,'other'));
  for(const app of ['JWRequest.exe','JWChecklist.exe']) {
    await check(join(dir,app),'draft');
    const other=join(dir,'other',app); copyFileSync(join(dir,app),other);
    await check(other,'copy',/PATH_DENIED/);
  }
  await check(fixture,'many');
  await check(fixture,'secret',/UNSAFE_TREE/);
  await check(fixture,'sensitive',/SENSITIVE/);
  await check(fixture,'login',/SENSITIVE/);
  await check(fixture,'large',/UNSAFE_TREE/);
  await check(fixture,'changing',/CHANGED/);
} finally { rmSync(dir,{recursive:true,force:true,maxRetries:5}); }
