// Local acceptance host only. Parent owns a private pipe and a disposable run directory.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, lstat, realpath, readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { ServerConfig } from '../../server/src/types.js';

process.umask(0o077);
const [action, ...extra] = process.argv.slice(2);
assert.ok(!extra.length && (action === 'provision' || action === 'reopen'));
const root = process.cwd();
const temp = await realpath(execFileSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], {env:{}, encoding:'utf8'}).trim());
const parent = dirname(root);
assert.ok((parent === temp || (dirname(parent) === temp && /^jw-packaged-v2-[A-Za-z0-9]+$/.test(basename(parent)))) &&
  /^jw-v2-run-[A-Za-z0-9]+$/.test(basename(root)) && await realpath(root) === root);
const privateDir = async (p: string) => {
  const st = await lstat(p);
  assert.ok(st.isDirectory() && st.uid === process.getuid!() && (st.mode & 0o777) === 0o700);
};
await privateDir(root);
const writing = action === 'provision';
if (writing) assert.equal((await readdir(root)).length, 0);
const hostStateDir = join(root, 'host-state');
for (const p of ['home','tmp','host-state']) {
  if (writing) await mkdir(join(root,p), {mode:0o700});
  await privateDir(join(root,p));
}
for (const key of Object.keys(process.env)) delete process.env[key];
Object.assign(process.env, {HOME:join(root,'home'), TMPDIR:join(root,'tmp'), PATH:'/usr/bin:/bin', LANG:'en_US.UTF-8'});
const bin = join(dirname(await realpath(process.execPath)), 'opencode');
const { startServer } = await import('../../server/src/server.js');
const { TokenService } = await import('../../server/src/tokens.js');
const workspaceId = 'verified-input';
const directory = join(hostStateDir,'opencode-v2-managed/runtime/workspace');
const config: ServerConfig = {host:'127.0.0.1', port:0, token:crypto.randomUUID(), hostToken:crypto.randomUUID(),
  configPath:join(hostStateDir,'server.json'), readOnly:!writing, authorizedRoots:[directory],
  workspaces:[{id:workspaceId,name:'Synthetic',preset:'starter',workspaceType:'local',path:directory}],
  approval:{mode:'manual',timeoutMs:1000},corsOrigins:[],startedAt:Date.now(),tokenSource:'cli',hostTokenSource:'cli',logRequests:false,logFormat:'pretty'};
const done = new Promise<void>(resolve => {
  process.once('SIGTERM',resolve); process.once('SIGINT',resolve);
  process.stdin.once('end',resolve); process.stdin.resume();
});
let modelCalls = 0;
const model = writing ? Bun.serve({hostname:'127.0.0.1',port:0,maxRequestBodySize:1024*1024,async fetch(req){
  if (req.method !== 'POST' || new URL(req.url).pathname !== '/v1/chat/completions' || ++modelCalls !== 1) return new Response(null,{status:400});
  const messages = (await req.json()).messages;
  const users = Array.isArray(messages) && messages.filter(m => m.role === 'user');
  const content = users && users.length === 1 && users[0].content;
  const text = Array.isArray(content) && content.length === 1 && content[0]?.type === 'text' ? content[0].text : content;
  if (text !== 'Synthetic isolated input') return new Response(null,{status:400});
  const frame = (delta:object,finish_reason:string|null) => `data: ${JSON.stringify({id:'chatcmpl-fixture',created:1,object:'chat.completion.chunk',model:'synthetic',choices:[{index:0,delta,finish_reason}]})}\n\n`;
  return new Response(frame({role:'assistant',content:'Synthetic isolated answer'},null)+frame({},'stop')+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
}}) : null;
try {
  const server = await startServer(config,{verifiedWorkspace:{action,workspaceId,hostStateDir,bin,...(model ? {localModelPort:model.port} : {})}});
  try {
    const {token} = await new TokenService(config).create(writing?'collaborator':'viewer');
    process.stdout.write(JSON.stringify({port:server.port,workspaceId,[writing?'collaboratorToken':'viewerToken']:token})+'\n');
    await done;
  } finally {await server.stop(); process.stdin.pause();}
} finally {model?.stop(true);}
process.stdout.write(JSON.stringify({modelCalls})+'\n');
