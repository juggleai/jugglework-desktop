import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { bridge } from './http.mjs';
import { baseModel, designModel, profiles } from './profiles.mjs';

// Resolve the TS source behind the desktop adapter's compiled .js specifier.
const hooks = registerHooks({ resolve(specifier, context, next) {
  return next(specifier === '../server-fetch.js' ? '../server-fetch.ts' : specifier, context);
} });
const { createSoundAdapter } = await import('../../apps/server/src/media-generation/sound-adapter.ts');
hooks.deregister();

function pcm(marker) {
  const b = Buffer.alloc(48044,marker);
  b.write('RIFF'); b.writeUInt32LE(b.length-8,4); b.write('WAVEfmt ',8); b.writeUInt32LE(16,16);
  b.writeUInt16LE(1,20); b.writeUInt16LE(1,22); b.writeUInt32LE(24000,24); b.writeUInt32LE(48000,28);
  b.writeUInt16LE(2,32); b.writeUInt16LE(16,34); b.write('data',36); b.writeUInt32LE(b.length-44,40);
  return b;
}
const phrase = '清晨的海面上，\n驶来一艘小船。';
const design = { description:'沉稳的成年旁白', sampleText:phrase, language:'zh-CN' };
const save = { name:'jw-test', referenceText:phrase, language:'zh-CN', mime:'audio/wav' };

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'sound-bridge-'));
  const file = join(dir,'profiles.sqlite');
  const key = randomBytes(32), apiKey = randomBytes(32).toString('hex');
  const calls = [];
  const f = { calls, file, clock:100, check:true };
  let server, vault;
  async function stop() {
    if (!server) return;
    await new Promise(resolve => server.close(resolve));
    server = undefined;
    vault.close();
  }
  t.after(async()=>{ await stop(); rmSync(dir,{recursive:true,force:true}); });
  f.start = async () => {
    await stop();
    vault = profiles(file,key,()=>f.clock);
    server = bridge(vault,apiKey,async data=>{
      calls.push(data);
      if (data.op === 'check') return { checked:f.check };
      if (data.op === 'design') return { audio:pcm(calls.length).toString('base64') };
      return { audio:pcm(42).toString('base64') };
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    f.baseURL = `http://127.0.0.1:${server.address().port}`;
    const options = { baseURL:f.baseURL, apiKey, protocol:'qwen3-voice-design' };
    f.source = createSoundAdapter({ ...options, modelID:designModel, synthesisModelID:baseModel });
    f.target = createSoundAdapter({ ...options, modelID:baseModel });
  };
  await f.start();
  return f;
}

test('desktop adapter: save B, restart, speak three new texts from B, delete', async t=>{
  const f = await fixture(t), signal = AbortSignal.timeout(8000);
  const a = await f.source.design({...design,signal});
  const b = await f.source.design({...design,signal});
  assert.notDeepEqual(a,b);
  assert.deepEqual(f.calls[0],{op:'design',instruct:design.description,text:phrase,language:'Chinese'});
  const input = {...save,bytes:b,signal};
  const voice = await f.source.enroll(input);
  assert.equal(await f.source.enroll(input),voice);
  await assert.rejects(f.source.enroll({...input,bytes:a}),/sound_http_409/);
  assert.equal(f.calls.length,3);
  assert.equal(f.calls[2].op,'check');
  const db = readFileSync(f.file);
  for (const item of [phrase,save.name,design.description,Buffer.from(b).toString('base64')]) assert.equal(db.includes(item),false);
  await f.start();
  assert.equal(await f.source.enroll(input),voice);
  await assert.rejects(f.source.enroll({...input,name:'other',bytes:a}),/sound_http_410/);
  for (const text of ['第一句，新年好。','第二句，列车即将到站。','第三句，明天见。']) {
    const result = await f.target.speech({voice,text,format:'wav',speed:0.9,signal});
    assert.equal(result[44],42);
    assert.deepEqual(f.calls.at(-1),{op:'speech',language:'Chinese',input:text,speed:0.9,
      text:phrase,audio:Buffer.from(b).toString('base64')});
  }
  assert.deepEqual(f.calls.map(c=>c.op),['design','design','check','speech','speech','speech']);
  await f.target.remove(voice,signal);
  await f.target.remove(voice,signal);
  await f.start();
  await assert.rejects(f.target.speech({voice,text:'已删除',format:'wav',signal}),/sound_http_404/);
});

test('forged, mismatched and expired references never reach Base; prompt failure is not persisted',async t=>{
  const f = await fixture(t), signal = AbortSignal.timeout(8000);
  const bytes = await f.source.design({...design,signal});
  const input = {...save,bytes,signal};
  for (const patch of [{bytes:pcm(5)},{referenceText:'替换原文'},{language:'en'}]) {
    await assert.rejects(f.source.enroll({...input,...patch}),/sound_http_410/);
  }
  assert.equal(f.calls.length,1);
  f.check = false;
  await assert.rejects(f.source.enroll(input),/sound_http_422/);
  f.check = true;
  f.clock += 900000;
  await assert.rejects(f.source.enroll(input),/sound_http_410/);
  assert.throws(()=>profiles(f.file,randomBytes(32)),/wrong_vault_key/);
});

test('health, authentication, model, language and output restrictions',async t=>{
  const f = await fixture(t), signal = AbortSignal.timeout(8000);
  const health = await fetch(f.baseURL+'/healthz',{signal});
  assert.deepEqual(await health.json(),{ready:true,busy:false});
  const other = createSoundAdapter({baseURL:f.baseURL,protocol:'qwen3-voice-design',modelID:designModel});
  await assert.rejects(other.design({...design,signal}),/sound_http_401/);
  await assert.rejects(f.target.design({...design,signal}),/sound_http_400/);
  await assert.rejects(f.source.design({...design,language:'xx',signal}),/sound_http_400/);
  await assert.rejects(f.target.speech({voice:'unknown',text:'拒绝',format:'mp3',signal}),/sound_http_400/);
  assert.equal(f.calls.length,0);
});
