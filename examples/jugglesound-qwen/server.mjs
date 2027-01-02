import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { bridge } from './http.mjs';
import { profiles, Problem } from './profiles.mjs';

function worker(python, models) {
  const child = spawn(python, ['-I', '-B', '-u', fileURLToPath(new URL('./worker.py', import.meta.url)), models], {
    stdio:['pipe','pipe','ignore'], windowsHide:true,
    env:{ ...process.env, HF_HUB_OFFLINE:'1', TRANSFORMERS_OFFLINE:'1', HF_HUB_DISABLE_TELEMETRY:'1' },
  });
  const lines = createInterface({ input:child.stdout });
  let pending, closed = false;
  const stopped = Promise.withResolvers();
  function close() {
    if (closed) return;
    closed = true;
    child.kill();
    lines.close();
    pending?.reject(new Problem(503,'worker_unavailable'));
    stopped.resolve();
  }
  child.once('error',close).once('exit',close);
  child.stdin.on('error',close);
  lines.on('line', line => {
    if (!pending) return close();
    try {
      const result = JSON.parse(line);
      if (result.error) pending.reject(new Problem(422,'inference_failed'));
      else pending.resolve(result);
    } catch { close(); }
  });
  async function infer(data) {
    if (closed || pending) throw new Problem(503,'worker_unavailable');
    pending = Promise.withResolvers();
    const timer = setTimeout(close, data ? 210000 : 600000);
    try {
      if (data) child.stdin.write(JSON.stringify(data)+'\n');
      return await pending.promise;
    } finally { clearTimeout(timer); pending = undefined; }
  }
  return { infer, close, stopped:stopped.promise };
}

async function main([command, secrets, state, models, python]) {
  if (!secrets || !isAbsolute(secrets)) throw Error('paths');
  if (command === 'init') {
    mkdirSync(secrets, { mode:0o700 });
    for (const name of ['vault.key','api.token']) writeFileSync(join(secrets,name),randomBytes(32).toString('hex'),{flag:'wx',mode:0o600});
    console.log('已初始化独立密钥目录，请妥善备份。');
    return;
  }
  if (command !== 'serve' || ![state,models,python].every(p=>p && isAbsolute(p))) throw Error('paths');
  const get = name => {
    const file = join(secrets,name);
    if (process.platform !== 'win32' && (statSync(file).mode & 0o077)) throw Error('permissions');
    const value = readFileSync(file,'ascii').trim();
    if (!/^[0-9a-f]{64}$/.test(value)) throw Error('secret');
    return value;
  };
  const token = get('api.token'), key = get('vault.key');
  if (token === key) throw Error('separate_keys_required');
  mkdirSync(state,{recursive:true,mode:0o700});
  const vault = profiles(join(state,'profiles.sqlite'),Buffer.from(key,'hex'));
  const engine = worker(python,models);
  const server = bridge(vault,token,engine.infer);
  let stopping = false;
  const stop = () => { stopping = true; engine.close(); };
  process.once('SIGINT',stop).once('SIGTERM',stop);
  try {
    if (!(await engine.infer()).ready) throw Error('not_ready');
    await new Promise((resolve,reject)=>server.once('error',reject).listen(9876,'127.0.0.1',resolve));
    console.log('声音服务已就绪：http://127.0.0.1:9876');
    await engine.stopped;
    if (!stopping) throw Error('worker_stopped');
  } finally {
    engine.close();
    server.closeAllConnections();
    server.close();
    vault.close();
  }
}

main(process.argv.slice(2)).catch(()=>{
  console.error('启动或运行失败。请核对命令、权限、音色库密钥、端口、模型目录、CUDA 和 SoX。');
  process.exitCode = 1;
});
