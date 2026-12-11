// Node 22+ / Darwin arm64. The two protocol records come from the bundled server.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdir, mkdtemp, writeFile, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { acceptanceEnv, sandboxProfile, redact } from './production-main-acceptance.mjs';
import { reapProcessGroup } from './real-engine-acceptance-helpers.mjs';

const probe = fileURLToPath(new URL('./accept-packaged-v2-process.py', import.meta.url));
const prompt = 'Synthetic isolated input', answer = 'Synthetic isolated answer';
const pinned = '52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815';
function os(program, args) {
  return execFileSync(program, args, { encoding: 'utf8', timeout: 15000, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } }).trim();
}
function evidence(pid, expected, mode = 'self') {
  return JSON.parse(os('/usr/bin/python3', ['-I', probe, mode, String(pid), expected]));
}
function ownsPort(pid, port) {
  const lines = os('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), `-iTCP:${port}`, '-sTCP:LISTEN', '-Fn']).split('\n');
  assert.deepEqual(lines.filter(s => s.startsWith('n')), [`n127.0.0.1:${port}`], 'Unexpected listener owner/address');
}
async function until(label, sample, timeout = 20000) {
  const deadline = Date.now() + timeout;
  do { const result = await sample(); if (result) return result; await delay(80); } while (Date.now() < deadline);
  throw Error(`Timed out: ${label}`);
}
async function chrome(url) {
  const socket = new WebSocket(url), pending = new Map();
  let seq = 0;
  socket.onmessage = ({ data }) => { const msg = JSON.parse(data); pending.get(msg.id)?.(msg); };
  try { await once(socket, 'open', { signal: AbortSignal.timeout(5000) }); } catch (error) { socket.close(); throw error; }
  const send = async (method, params = {}) => {
    const id = ++seq;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, msg => msg.error ? reject(Error(`${method}: ${msg.error.message}`)) : resolve(msg.result));
        timer = setTimeout(() => reject(Error(`${method} timed out`)), 5000);
        socket.send(JSON.stringify({ id, method, params }));
      });
    } finally { clearTimeout(timer); pending.delete(id); }
  };
  return { send, close: () => socket.close(), async evaluate(expression) {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert.ok(!r.exceptionDetails, 'Renderer observation failed'); return r.result.value;
  } };
}

async function drive(cdp, writing, target, previous) {
  const inspect = () => cdp.evaluate(`({ idle: document.querySelector('section[aria-label="Read-only session"] [role="status"]')?.textContent === 'idle',
    visible: document.visibilityState === 'visible', alert: !!document.querySelector('[role="alert"]'),
    controls: document.querySelectorAll('input,textarea,[contenteditable]').length,
    input: typeof window.__JUGGLEWORK_ISOLATED_SESSION_INPUT__, rows: Array.from(document.querySelectorAll('ol > li'),
      li => ({ id: li.dataset.messageId, parts: Array.from(li.children, p => p.innerText) })) })`);
  async function ready(count) {
    return until('visible idle UI', async () => { const s = await inspect();
      if (!writing) { assert.equal(s.controls, 0); assert.equal(s.input, 'undefined'); }
      assert.ok(!s.alert, 'Renderer reported a session error');
      return s.idle && s.visible && s.controls === Number(writing) && s.rows.length === count && s;
    });
  }
  const click = async selector => {
    const point = await cdp.evaluate(`(() => {const el=document.querySelector(${JSON.stringify(selector)}); if (!el || el.disabled) return null;
      const r=el.getBoundingClientRect(), x=r.x+r.width/2,y=r.y+r.height/2; return document.elementFromPoint(x,y)===el ? {x,y}:null;})()`);
    assert.ok(point, `Control not clickable: ${selector}`);
    for (const type of ['mousePressed','mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
  };
  if (writing) {
    await ready(0); await click('textarea'); await cdp.send('Input.insertText', { text: prompt });
    await click('form button');
  }
  const { rows } = await ready(2);
  assert.deepEqual(await cdp.evaluate('window.__JUGGLEWORK_ISOLATED_SESSION_READ__.target()'), target);
  assert.deepEqual(rows.map(r => r.parts), [['User', prompt], ['Assistant', answer]]);
  for (const row of rows) assert.match(row.id, /^msg_[\w-]+$/);
  assert.notEqual(rows[0].id, rows[1].id);
  if (!writing) assert.deepEqual(rows, previous);
  await delay(3200); assert.deepEqual((await ready(2)).rows, rows);
  return rows;
}

async function windowPhase({ root, profile, env, executable, page, handoff, writing, target, previous, attest }) {
  const app = spawn('/usr/bin/sandbox-exec', ['-p', profile, executable, '--no-sandbox', '--no-proxy-server', '--disable-gpu',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${path.join(root, writing ? 'input-profile' : 'read-profile')}`],
    { cwd: root, detached: true, env: { ...env, [writing ? 'JUGGLEWORK_ISOLATED_SESSION_INPUT_HANDOFF' : 'JUGGLEWORK_ISOLATED_SESSION_READ_HANDOFF']: handoff },
      stdio: ['ignore','ignore','pipe'] });
  const closed = once(app, 'close'); void closed.catch(() => {});
  let stderr = '', cdp;
  app.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8192); });
  try {
    const port = await until('candidate CDP listener', () => {
      assert.ok(app.pid && app.exitCode === null && !app.signalCode, 'Candidate exited before CDP');
      return Number(stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\//)?.[1]);
    });
    const appProof = evidence(app.pid, executable);
    ownsPort(app.pid, port);
    const origin = `http://127.0.0.1:${port}`;
    const ws = await until('sole packaged renderer', async () => {
      const response = await fetch(`${origin}/json/list`, { redirect: 'error', signal: AbortSignal.timeout(2000) });
      const pages = (await response.json()).filter(p => p.type === 'page');
      if (pages.length !== 1 || pages[0].url !== page) return;
      const url = new URL(pages[0].webSocketDebuggerUrl);
      assert.equal(url.origin, `ws://127.0.0.1:${port}`); assert.match(url.pathname, /^\/devtools\/page\/[\w-]+$/);
      ownsPort(app.pid, port); return url.href;
    });
    cdp = await chrome(ws);
    const rows = await drive(cdp, writing, target, previous);
    const processes = { app: appProof, ...attest() };
    console.info(JSON.stringify({ phase: writing ? 'provision' : 'reopen', processes, target, rows }));
    await cdp.send('Page.close');
    await until('clean app exit', () => app.exitCode !== null || app.signalCode);
    assert.deepEqual(await closed, [0, null]);
    assert.equal(reapProcessGroup(app.pid), false, 'App left subprocesses after clean exit');
    return { rows, processes };
  } catch (error) { throw new Error(`Candidate UI: ${redact(stderr)}`, {cause:error}); }
  finally { cdp?.close(); if (app.pid) reapProcessGroup(app.pid); }
}

async function withServer({ action, run, env, server }, accept) {
  const host = spawn(server, [action], { cwd: run, env, detached: true, stdio: ['pipe','pipe','pipe'] });
  const records = [];
  createInterface({input:host.stdout}).on('line', line => { try { records.push(JSON.parse(line)); } catch { /* non-protocol log */ } });
  host.stderr.resume();
  const closed = once(host, 'close'); void closed.catch(() => {});
  try {
    const info = await until('packaged server ready', () => {
      assert.ok(host.pid && host.exitCode === null && !host.signalCode, 'Server exited before ready');
      return records.find(r => Number.isInteger(r?.port));
    });
    ownsPort(host.pid, info.port);
    const result = await accept(info, host.pid);
    host.stdin.end(); await until('server shutdown', () => host.exitCode !== null || host.signalCode);
    assert.deepEqual(await closed, [0,null]);
    const counts = records.filter(r => Number.isInteger(r?.modelCalls)).map(r => r.modelCalls);
    assert.deepEqual(counts, [Number(action === 'provision')]);
    assert.equal(reapProcessGroup(host.pid), false);
    console.info(JSON.stringify({action,modelCalls:counts[0]})); return result;
  } finally {
    host.stdin.end();
    try { await until('server cleanup', () => host.exitCode !== null || host.signalCode, 5000); }
    finally { if (host.pid) reapProcessGroup(host.pid); }
  }
}

export async function acceptPackagedV2(appPath) {
  assert.equal(process.platform, 'darwin'); assert.equal(process.arch, 'arm64');
  const app = await realpath(appPath); assert.ok(app.endsWith('.app') && !app.includes('/node_modules/'));
  const contents = path.join(app, 'Contents');
  const name = os('/usr/libexec/PlistBuddy', ['-c','Print :CFBundleExecutable', path.join(contents, 'Info.plist')]);
  assert.ok(name && name === path.basename(name) && name.toLowerCase() !== 'electron', 'Expected a packaged executable');
  const executable = path.join(contents,'MacOS',name), sidecars = path.join(contents,'Resources/sidecars');
  const server = path.join(sidecars,'verified-workspace-server'), engine = path.join(sidecars,'opencode');
  for (const file of [executable, server, engine]) assert.equal(await realpath(file), file);
  const page = pathToFileURL(path.join(contents,'Resources/app-dist/isolated-session-read.html')).href;
  const root = await realpath(await mkdtemp(path.join(tmpdir(),'jw-packaged-v2-')));
  try {
    for (const dir of ['home','tmp','config','data','cache','state']) await mkdir(path.join(root,dir), { mode: 0o700 });
    const env = { ...acceptanceEnv(root, 0), NODE_EXTRA_CA_CERTS: '', JUGGLEWORK_LOCAL_AUTOMATION_ENABLED: '0' };
    delete env.JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT;
    const profile = sandboxProfile(root, await realpath(homedir()), app);
    os('/usr/bin/sandbox-exec', ['-p', profile, '/usr/bin/perl', '-MSocket','-MErrno=EPERM,EACCES','-e',
      `alarm 3; socket(my $s,PF_INET,SOCK_STREAM,IPPROTO_TCP) or die; connect($s,sockaddr_in(443,inet_aton('203.0.113.1'))) and die; die unless $! == EPERM || $! == EACCES;`]);
    const run = await mkdtemp(path.join(root,'jw-v2-run-'));
    let previous, target;
    for (const action of ['provision','reopen']) {
      const writing = action === 'provision';
      const result = await withServer({action, run, env, server}, async (info, pid) => {
        const { workspaceId, port } = info;
        assert.equal(workspaceId, 'verified-input');
        const credential = writing ? 'collaboratorToken' : 'viewerToken';
        assert.equal(typeof info[credential], 'string');
        if (writing) {
          const created = await fetch(`http://127.0.0.1:${port}/workspace/${workspaceId}/sessions`, {method:'POST', redirect:'error',
            signal:AbortSignal.timeout(15000), headers:{authorization:`Bearer ${info[credential]}`, 'content-type':'application/json'},body:JSON.stringify({title:'Single input'})});
          assert.equal(created.status,201); const sessionId = (await created.json()).item.id;
          assert.match(sessionId,/^ses_[\w-]+$/); target = {workspaceId,sessionId};
        }
        const handoff = path.join(run,'host-state',writing ? 'verified-input-handoff.json' : 'verified-handoff.json');
        await writeFile(handoff,JSON.stringify({...target,port,[credential]:info[credential]}),{mode:0o600,flag:'wx'});
        const attest = () => {
          ownsPort(pid, port);
          const serverProof = evidence(pid, server), engineProof = evidence(pid, engine, 'descendant');
          assert.equal(engineProof.sha256, pinned); return { server: serverProof, engine: engineProof };
        };
        const slot = path.join(path.dirname(handoff), 'opencode-v2-managed');
        return windowPhase({ root, env, executable, page, writing, target, previous, handoff, attest,
          profile: profile + `\n(deny file-read* (subpath ${JSON.stringify(slot+'/host')}) (subpath ${JSON.stringify(slot+'/runtime/db')}))` });
      });
      for (const { pid } of Object.values(result.processes)) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      previous = result.rows;
    }
    console.info('PASS packaged input, full shutdown, read-only restart and live executable provenance');
  } finally { await rm(root, { force: true, recursive: true }); }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [app, ...extra] = process.argv.slice(2);
  assert.ok(app && !extra.length, 'Usage: node accept-packaged-v2.mjs /path/to/Candidate.app');
  await acceptPackagedV2(app);
}
