// Opt-in real GPU acceptance only. Uses the local test instance, not desktop credentials.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { registerHooks } from 'node:module';
import { baseModel, designModel } from './profiles.mjs';

const hooks = registerHooks({resolve(s,c,next){return next(s === '../server-fetch.js' ? '../server-fetch.ts' : s,c);}});
const { createSoundAdapter } = await import('../../apps/server/src/media-generation/sound-adapter.ts');
hooks.deregister();
const sampleText = '天刚亮，河边的小城还没有醒。第一班渡船穿过薄雾，向对岸驶去。';
const lines = ['早上八点半，开往重庆的列车即将出发。','这段 API 文档有三处更新，请查看第 12 页。','沿着银行旁边的小路，一直走到路口。'];

async function run([step, secrets, dir]) {
  if (!secrets || !dir || !isAbsolute(secrets) || !isAbsolute(dir)) throw Error('paths');
  const options = { baseURL:'http://127.0.0.1:9876', protocol:'qwen3-voice-design',
    apiKey:readFileSync(join(secrets,'api.token'),'ascii').trim() };
  const source = createSoundAdapter({...options,modelID:designModel,synthesisModelID:baseModel});
  const target = createSoundAdapter({...options,modelID:baseModel});
  const receipt = join(dir,'test.voice');
  const write = (name,data)=>writeFileSync(join(dir,name),data,{flag:'wx',mode:0o600});
  const signal = ()=>AbortSignal.timeout(230000);
  if (step === 'design') {
    mkdirSync(dir,{mode:0o700});
    for (const [name,description] of [['A','成年女性，清亮明快，咬字清楚。'],['B','成年男性，中低音，沉稳温和，句末自然停顿。']]) {
      const bytes = await source.design({sampleText,description,language:'zh',signal:signal()});
      write(name+'.wav',bytes);
    }
    write('request.id',`jw-${randomUUID()}`);
    return;
  }
  if (step === 'save-B') {
    const voice = await source.enroll({name:readFileSync(join(dir,'request.id'),'utf8'),language:'zh',
      bytes:readFileSync(join(dir,'B.wav')),mime:'audio/wav',referenceText:sampleText,signal:signal()});
    write('test.voice',voice);
    return;
  }
  const voice = readFileSync(receipt,'utf8');
  const speak = text=>target.speech({voice,text,format:'wav',speed:1,language:'zh',signal:signal()});
  if (step === 'reuse') {
    for (const [i,line] of lines.entries()) write(`speech-${i+1}.wav`,await speak(line));
    return;
  }
  if (step !== 'delete') throw Error('step');
  await target.remove(voice,signal());
  try { await speak(lines[0]); }
  catch (e) {
    if (e.message !== 'sound_http_404') throw e;
    unlinkSync(receipt);
    return;
  }
  throw Error('delete_failed');
}

run(process.argv.slice(2)).then(()=>console.log('该步骤已通过，请按说明核听或继续。')).catch(e=>{
  console.error(/^sound_[a-z0-9_]+$/.test(e.message) ? e.message : '验收未完成，请检查步骤、路径与本机服务。');
  process.exitCode = 1;
});
