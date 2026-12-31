import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import childProcess from 'node:child_process';
import fs from 'node:fs/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { once } from 'node:events';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHyperFramesRuntimeRenderer, createSharedElectronRenderer, createDevSharedElectronRenderer, hyperFramesDevAllowed } from './hyperframesRuntimeRenderer.mjs';

const signal = new AbortController().signal;
const executable = '/mock/private/renderer';
const hash = input => createHash('sha256').update(input).digest('hex');
/** @param {string | Buffer} [html] */
function snapshot(html = '<p>你好</p>') {
  const bytes = Buffer.from(html), path = 'index.html';
  const manifest = { version: 1, files: [{ path, size: bytes.length, sha256: hash(bytes) }] };
  manifest.id = hash(JSON.stringify(manifest));
  return { manifest, files: [{ path, bytes }], privatePath: '/private/workspace' };
}

// Parser double only: one-byte parameter sets and slice markers, no encoded picture.
function structure() {
  function words(...values) {
    const b = Buffer.alloc(values.length * 4);
    values.forEach((v, i) => b.writeUInt32BE(v, i * 4));
    return b;
  }
  function box(name, ...fields) {
    const body = Buffer.concat(fields);
    return Buffer.concat([words(body.length + 8), Buffer.from(name), body]);
  }
  const brand = box('ftyp', Buffer.from('isom'), words(0));
  const placeholder = box('mdat', words(1), Buffer.of(0x65));
  const avc = box('avc1', words(0, 1), Buffer.alloc(16), words(64 * 65536 + 64), Buffer.alloc(50),
    box('avcC', Buffer.of(1, 66, 0, 30, 255, 225, 0, 1, 103, 1, 0, 1, 104)));
  const table = box('stbl', box('stsd', words(0, 1), avc), box('stts', words(0, 1, 1, 1)),
    box('stsz', words(0, 5, 1)), box('stco', words(0, 1, brand.length + 8)), box('stsc', words(0, 1, 1, 1, 1)));
  const refs = box('dinf', box('dref', words(0, 1), box('url ', words(1))));
  const clock = words(0, 0, 0, 24, 1);
  const media = box('mdia', box('mdhd', clock, words(0)), box('hdlr', words(0, 0), Buffer.from('vide'), Buffer.alloc(12)),
    box('minf', box('vmhd', words(1, 0, 0)), refs, table));
  const tkhd = box('tkhd', words(3, 0, 0, 1, 0, 1), Buffer.alloc(52), words(64 << 16, 64 << 16));
  return Buffer.concat([brand, placeholder, box('moov', box('mvhd', clock, Buffer.alloc(80)), box('trak', tkhd, media))]);
}

function harness(t, liveControls = false) {
  const h = {
    calls: [], removed: [], kills: [], version: '1.2.3', platform: 'darwin', arch: 'arm64',
    grants: '<key>com.apple.security.app-sandbox</key><true/><key>com.apple.security.virtualization</key><true/>',
    trust: 'source=Notarized Developer ID\n', ready: '{"protocol":1,"isolated":true,"engine":"chromium","network":"none","sandbox":true}\n',
    output: structure(),
  };
  t.mock.method(os, 'platform', () => h.platform);
  t.mock.method(os, 'arch', () => h.arch);
  const stat = { isFile: () => true, mode: 0o755n, ino: 1n };
  t.mock.method(fs, 'open', async () => ({
    stat: async () => stat, close: async () => {},
    async read(header) {
      header.writeUInt32LE(0xfeedfacf);
      header.writeUInt32LE(0x0100000c, 4);
      header.writeUInt32LE(2, 12);
      return { bytesRead: 16 };
    },
  }));
  t.mock.method(fs, 'lstat', async path => h.swap || (h.swapEncoder && path.endsWith('/ffmpeg')) ? { ...stat, ino: 2n } : stat);
  if (!liveControls) {
    t.mock.method(fs, 'mkdtemp', async prefix => `${prefix}mock`);
    t.mock.method(fs, 'rm', async path => h.removed.push(path));
  }
  t.mock.method(process, 'kill', (...args) => h.kills.push(args));
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr, pid: 200 + h.calls.length });
    const call = { file, args, options, input: '', pid: child.pid };
    if (options.env.HF_FILE) call.token = readFileSync(options.env.HF_FILE);
    h.calls.push(call);
    stdin.on('data', chunk => { call.input += chunk; });
    stdin.once('finish', () => {
      const mode = args[0];
      if (h.hang === mode) return h.onHang();
      if (h.fail === mode) stderr.write('private failure');
      if (mode === '--assess') stderr.write(h.trust);
      if (mode === '--display') {
        stderr.write(`Executable=${args.at(-1)}\n${h.details ?? ''}`);
        stdout.write(`<plist version="1.0"><dict>${args.at(-1).endsWith('/ffmpeg') ? h.encoderGrants : h.grants}</dict></plist>`);
      }
      if (mode === '--preflight') {
        if (h.swapOnProbe) h.swap = true;
        if (h.swapEncoderOnProbe) h.swapEncoder = true;
        stdout.write(h.ready);
      }
      if (mode === '--render' || mode === '--preview') stdout.write(h.output);
      stdout.end(); stderr.end();
      setImmediate(() => child.emit('close', h.fail === mode || args.at(-1) === h.rejectTarget ? 1 : 0, null));
    });
    return child;
  });
  h.ensure = t.mock.fn(async () => ({ executable, version: h.version }));
  h.renderer = createHyperFramesRuntimeRenderer({ ensure: h.ensure });
  h.render = (revision = snapshot()) => h.renderer.renderVerified(revision, signal);
  return h;
}

const contents = '/Applications/JuggleWork.app/Contents';
const nested = `${contents}/Frameworks/HyperFrames.app/Contents/MacOS/HyperFrames`;
function shared(t) {
  const h = harness(t, true);
  h.encoderGrants = '<key>com.apple.security.app-sandbox</key><true/><key>com.apple.security.inherit</key><true/>';
  h.vm = { ready: h.ready, grants: h.grants };
  h.ready = '{"protocol":1,"engine":"shared-electron","appSandbox":true,"rendererSandbox":true,"externalFile":"denied","loopback":"denied","network":"none","frameCapture":true}\n';
  h.grants = '<key>com.apple.security.app-sandbox</key><true/>\n<key>com.apple.security.temporary-exception.sbpl</key>\n<array>\n<string>(allow mach-register mach-lookup (global-name-regex #"^com[.]juggleai[.]jugglework[.]hyperframes[.]MachPortRendezvousServer[.][0-9]+$"))</string>\n</array>';
  h.details = 'CodeDirectory v=20500 flags=0x10000(runtime)\nTimestamp=Dec 1, 2026\n';
  t.mock.method(fs, 'realpath', async path => {
    if (h.missing) throw new Error('ENOENT');
    return h.redirect || path === h.redirectTarget ? '/tmp/probe' : path;
  });
  h.allowed = true;
  h.renderer = createSharedElectronRenderer({ resourcesPath: `${contents}/Resources`, version: h.version,
    authorize: async () => h.allowed });
  return h;
}

test('guarded preview only returns bounded, exact JPEG sequences', async t => {
  const h = shared(t);
  // Marker double, no quantization tables or encoded picture.
  const frame = Buffer.from('ffd8ffc0000b080040004001011100ffda0008010100003f0000ffd9', 'hex').toString('base64');
  const valid = { width: 64, height: 64, duration: 0.1, fps: 12, frames: [frame, frame] };
  const preview = () => h.renderer.previewVerified(snapshot(), signal);
  h.output = Buffer.from(JSON.stringify(valid));
  assert.deepEqual(await preview(), valid);
  assert.deepEqual(h.calls.filter(c => c.file === nested).map(c => c.args[0]), ['--preflight', '--preview']);
  for (const patch of [{ frames: [frame] }, { frames: [frame,frame,frame] }, { width: 63 }, { width: 641 },
    { fps: 24 }, { duration: 0 }, { frames: [frame, 'data:image/jpeg;base64,' + frame] },
    { frames: [frame, frame + '!'] }, { frames: [frame, '/9j/2Q=='] }, { extra: 1 }]) {
    h.output = Buffer.from(JSON.stringify({ ...valid, ...patch }));
    await assert.rejects(preview(), /runtime_unavailable/);
  }
  h.output = Buffer.alloc(16 * 1024 * 1024 + 1);
  await assert.rejects(preview(), /runtime_unavailable/);
  h.output = Buffer.from(JSON.stringify(valid));
  h.swapOnProbe = true;
  await assert.rejects(preview(), /runtime_unavailable/);
});

test('development gate requires local launcher, loopback Vite, arm64 and inactive debugging', t => {
  const h = harness(t);
  const env = { JUGGLEWORK_DEV_MODE: '1', JUGGLEWORK_HYPERFRAMES_DEV_GENERATION: '1',
    JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT: '0', JUGGLEWORK_ELECTRON_START_URL: 'http://127.0.0.1:5173' };
  let flag = '';
  const app = { isPackaged: false, commandLine: { hasSwitch: key => flag === key } };
  const allowed = (changes = {}, options = {}) => hyperFramesDevAllowed({ app, env: { ...env, ...changes }, connected: true, inspecting: false, ...options });
  assert.ok(allowed());
  assert.ok(allowed({ PORT: '5200', JUGGLEWORK_ELECTRON_START_URL: 'http://[::1]:5200/' }));
  assert.ok(allowed({ JUGGLEWORK_ELECTRON_START_URL: 'http://localhost:5173' }));
  for (const url of ['http://localhost:5174', 'http://localhost@evil.com:5173', 'http://127.0.0.1:5173/x', 'http://0.0.0.0:5173']) {
    assert.equal(allowed({ JUGGLEWORK_ELECTRON_START_URL: url }), false);
  }
  for (const change of [{ NODE_ENV: 'production' }, { JUGGLEWORK_DEV_MODE: '0' }, { JUGGLEWORK_HYPERFRAMES_DEV_GENERATION: '0' },
    { JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT: '9222' }, { JUGGLEWORK_HYPERFRAMES_DEV_CANARY: '1' }]) assert.equal(allowed(change), false);
  for (const options of [{ connected: false }, { inspecting: true }, { app: { ...app, isPackaged: true } }]) assert.equal(allowed({}, options), false);
  for (flag of ['inspect-brk', 'remote-debugging-port', 'remote-debugging-pipe', 'no-sandbox']) assert.equal(allowed(), false);
  flag = ''; h.arch = 'x64'; assert.equal(allowed(), false);
  h.arch = 'arm64'; h.platform = 'linux'; assert.equal(allowed(), false);
});

const devHost = fileURLToPath(new URL('../.hyperframes-dev/ProbeHost.app', import.meta.url));
const devBundle = `${devHost}/Contents/Frameworks/HyperFrames.app`;
const ffmpeg = `${devBundle}/Contents/Resources/bin/ffmpeg`;
const launch = () => ({ app: { isPackaged: false, commandLine: { hasSwitch: () => false } },
  env: { JUGGLEWORK_DEV_MODE: '1', JUGGLEWORK_HYPERFRAMES_DEV_GENERATION: '1',
    JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT: '0', JUGGLEWORK_ELECTRON_START_URL: 'http://127.0.0.1:5173' },
  connected: true, inspecting: false });
test('packaged app cannot select the local policy, even with dev flags or after construction', async t => {
  const h = shared(t), context = launch();
  const create = () => createDevSharedElectronRenderer({version: h.version, authorize: async () => true, launch: () => context});
  h.renderer = create();
  context.app.isPackaged = true;
  assert.throws(create, /runtime_unavailable/);
  await assert.rejects(h.render());
  assert.equal(h.calls.length,0);
});
test('dev pins independent host, helper and encoder before both launches', async t => {
  const h = shared(t);
  h.renderer = createDevSharedElectronRenderer({ version: h.version, authorize: async () => true, launch });
  await h.render();
  const checks = target => h.calls.filter(c => c.args[0] === '--verify' && c.args.at(-1) === target && c.args.some(a => a.startsWith('-R=')));
  for (const target of [devHost, devBundle, ffmpeg]) {
    assert.equal(checks(target).length, 2);
    assert.match(checks(target)[0].args.join(' '), /anchor apple generic.*100\.6\.1\.13.*H7PDHSK3C7/);
    assert.doesNotMatch(checks(target)[0].args.join(' '), /notarized/);
  }
  assert.ok(!h.calls.some(c => c.file === '/usr/sbin/spctl'));
  assert.ok(checks(devHost)[0].args.join(' ').includes('identifier "com.juggleai.jugglework.dev.hyperframeshost"'));
  assert.ok(checks(devBundle)[0].args.join(' ').includes('identifier "com.juggleai.jugglework.hyperframes"'));
  assert.deepEqual(h.calls.filter(c => c.file === `${devBundle}/Contents/MacOS/HyperFrames`).map(c => c.args[0]), ['--preflight', '--render']);
});

test('dev refuses untrusted host, replaced encoder, symlinks and non-inheriting or excess encoder permissions', async t => {
  const h = shared(t), exact = h.encoderGrants;
  h.renderer = createDevSharedElectronRenderer({ version: h.version, authorize: async () => true, launch });
  for (h.rejectTarget of [devHost, devBundle, ffmpeg]) await assert.rejects(h.render());
  h.rejectTarget = null;
  h.redirectTarget = ffmpeg;
  await assert.rejects(h.render());
  h.redirectTarget = null;
  for (h.encoderGrants of ['', h.grants, exact.replace('inherit', 'network.client'), exact.replace('true', 'false'), exact + exact,
    exact + '<key>com.apple.security.network.client</key><true/>']) await assert.rejects(h.render());
  assert.ok(h.calls.every(c => c.file.startsWith('/usr/')));
  h.encoderGrants = exact;
  h.swapEncoderOnProbe = true;
  await assert.rejects(h.render());
  assert.ok(h.calls.some(c => c.args[0] === '--preflight'));
  assert.ok(h.calls.every(c => !c.input));
});

async function assertCleaned(call) {
  const { HF_FILE, HF_PORT } = call.options.env;
  await assert.rejects(fs.access(HF_FILE), { code: 'ENOENT' });
  const socket = net.connect(Number(HF_PORT), '127.0.0.1');
  try { await assert.rejects(once(socket, 'connect'), { code: 'ECONNREFUSED' }); }
  finally { socket.destroy(); }
}

test('each helper gets live private controls; no other child receives targets', async t => {
  const h = shared(t);
  await h.render();
  const launches = h.calls.filter(c => c.file === nested);
  assert.equal(launches.length, 2);
  assert.notEqual(launches[0].options.env.HF_FILE, launches[1].options.env.HF_FILE);
  assert.notDeepEqual(launches[0].token, launches[1].token);
  for (const call of h.calls) {
    const { HF_FILE, HF_PORT, ...rest } = call.options.env;
    assert.deepEqual(JSON.parse(JSON.stringify(rest)), { LANG: 'C' });
    if (call.file !== nested) {
      assert.equal(HF_FILE, undefined);
      assert.equal(HF_PORT, undefined);
      continue;
    }
    assert.equal(call.token.length, 32);
    assert.ok(Number(HF_PORT) > 0 && Number(HF_PORT) <= 65535);
    await assertCleaned(call);
  }
});

for (const mode of ['--preflight', '--render']) {
  test(`unexpected TCP connection kills ${mode} and cleans both targets`, { timeout: 5000 }, async t => {
    const h = shared(t);
    /** @type {import('node:net').Socket | undefined} */
    let client;
    h.hang = mode;
    h.onHang = () => {
      client = net.connect(Number(h.calls.at(-1).options.env.HF_PORT), '127.0.0.1');
      client.on('error', () => {});
    };
    try { await assert.rejects(h.render(), /runtime_unavailable/); }
    finally { client?.destroy(); }
    const last = h.calls.at(-1);
    assert.equal(last.args[0], mode);
    assert.deepEqual(h.kills.at(-1), [-last.pid, 'SIGKILL']);
    await assertCleaned(last);
  });
}

test('caller cancellation reaps the shared helper and its live controls', async t => {
  const h = shared(t), caller = new AbortController();
  h.hang = '--preflight';
  h.onHang = () => caller.abort(new Error('cancel probe'));
  await assert.rejects(h.renderer.preflight(caller.signal), /cancel probe/);
  const last = h.calls.at(-1);
  assert.deepEqual(h.kills.at(-1), [-last.pid, 'SIGKILL']);
  await assertCleaned(last);
});

test('a changed sentinel invalidates an otherwise successful preflight', async t => {
  const h = shared(t), report = h.ready;
  Object.defineProperty(h, 'ready', { get() {
    writeFileSync(h.calls.at(-1).options.env.HF_FILE, 'changed');
    return report;
  } });
  assert.equal(await h.renderer.preflight(signal), false);
  assert.equal(h.calls.at(-1).args[0], '--preflight');
  await assertCleaned(h.calls.at(-1));
});

test('only the single anchored numeric Mach rendezvous rule is allowed', async t => {
  const h = shared(t), exact = h.grants;
  for (h.grants of [exact.split('\n')[0], exact.replace('[0-9]+$', '.*$'), exact.replace('^com', 'com'),
    exact.replace('[.]', '.'), exact.replace('+$', '+'), exact.replace('hyperframes', 'other'),
    exact.replace('</array>', '<string>(allow mach-lookup)</string></array>'),
    exact.replace('</string>', ' (allow mach-register)</string>'), exact.replace('mach-register', 'mach*')]) {
    assert.equal(await h.renderer.preflight(signal), false);
  }
  assert.ok(h.calls.every(c => c.file !== nested));
});

test('session helper uses pinned release identity, fixed path, source-free probe and validated output', async t => {
  const h = shared(t);
  assert.equal(await h.renderer.preflight(signal), true);
  assert.ok(h.calls.every(c => !c.input));
  const result = await h.render();
  assert.match(result.renderKey, /^runtime-hf-shared-electron-v1:[a-f0-9]{64}$/);
  assert.deepEqual(result.bytes, Uint8Array.from(h.output));
  const verify = h.calls.filter(c => c.args[0] === '--verify' && c.args.at(-1) === nested);
  assert.equal(verify.length, 3);
  assert.match(verify[0].args.join(' '), /notarized.*H7PDHSK3C7.*com\.juggleai\.jugglework\.hyperframes/);
  assert.deepEqual(h.calls.filter(c => c.file === nested).map(c => [c.args, c.input]), [
    [['--preflight'], ''], [['--preflight'], ''], [['--render'], '{"protocol":1,"html":"<p>你好</p>"}'],
  ]);
  h.output = Buffer.from('not media');
  await assert.rejects(h.render(), /runtime_unavailable/);
});

test('missing, redirected, denied, unsigned, unnotarized or overprivileged helper never runs or installs', async t => {
  const h = shared(t);
  for (const key of ['missing', 'redirect']) {
    h[key] = true;
    assert.equal(await h.renderer.preflight(signal), false);
    await assert.rejects(h.render(), /runtime_unavailable/);
    h[key] = false;
  }
  for (h.allowed of [false, undefined, 'true']) await assert.rejects(h.render());
  assert.equal(h.calls.length, 0);
  h.allowed = true;
  for (const change of [{ fail: '--verify' }, { trust: 'source=Developer ID' }, { details: '' },
    { grants: h.vm.grants }, { grants: h.grants + '<key>com.apple.security.network.client</key><true/>' }]) {
    const before = { ...h };
    Object.assign(h, change);
    await assert.rejects(h.render(), /runtime_unavailable/);
    for (const key of Object.keys(change)) h[key] = before[key];
  }
  assert.ok(h.calls.every(c => c.file.startsWith('/usr/')));
  assert.equal(h.ensure.mock.callCount(), 0);
});

test('no source on VM report, failed isolation, crashed probe, replacement or revoked policy', async t => {
  const h = shared(t), valid = h.ready;
  for (h.ready of [h.vm.ready, valid.replace('denied', 'missing'), valid.replace('true', 'false'),
    valid.replace('"none"', '"nat"'), valid.replace('"loopback"', '"loopback":"allowed","loopback"'), valid + 'log']) {
    await assert.rejects(h.render(), /runtime_unavailable/);
  }
  h.ready = valid;
  h.fail = '--preflight';
  await assert.rejects(h.render());
  h.fail = undefined;
  h.swapOnProbe = true;
  await assert.rejects(h.render());
  h.swap = h.swapOnProbe = false;
  assert.ok(h.calls.every(c => !c.input));
  h.calls.length = 0;
  Object.defineProperty(h, 'allowed', { get: () => !h.calls.some(c => c.file === nested) });
  await assert.rejects(h.render(), /runtime_unavailable/);
  assert.deepEqual(h.calls.filter(c => c.file === nested).map(c => c.args), [['--preflight']]);
  assert.ok(h.calls.every(c => !c.input));
});

test('isolated wire format, sealed bytes, cleanup and versioned source binding', async t => {
  const h = harness(t), revision = snapshot();
  const pending = h.render(revision);
  revision.files[0].bytes.fill(0);
  const result = await pending;
  assert.deepEqual(result.bytes, Uint8Array.from(h.output));
  assert.match(result.renderKey, /^runtime-hf-chromium-v1:[a-f0-9]{64}$/);
  assert.deepEqual(h.calls.map(c => c.file), ['/usr/bin/codesign', '/usr/sbin/spctl', '/usr/bin/codesign', executable, executable]);
  assert.match(h.calls[0].args.join(' '), /anchor apple generic.*notarized/);
  assert.deepEqual(h.calls.slice(-2).map(c => c.args), [['--preflight'], ['--render']]);
  assert.deepEqual(h.calls.map(c => c.input), ['', '', '', '', JSON.stringify({ protocol: 1, html: '<p>你好</p>' })]);
  for (const { options } of h.calls) {
    assert.equal(options.detached, true);
    assert.equal(options.shell, false);
    assert.deepEqual(JSON.parse(JSON.stringify(options.env)), { LANG: 'C' });
    assert.equal(options.cwd, h.removed[0]);
  }
  assert.equal(result.renderKey, (await h.render()).renderKey);
  assert.notEqual(result.renderKey, (await h.render(snapshot('other'))).renderKey);
  h.version = '2';
  assert.notEqual(result.renderKey, (await h.render()).renderKey);
});

test('reject unsupported hosts and malformed or tampered snapshots before ensure', async t => {
  const h = harness(t);
  h.platform = 'linux';
  assert.equal(await h.renderer.preflight(signal), false);
  h.platform = 'darwin'; h.arch = 'x64';
  await assert.rejects(h.render());
  h.arch = 'arm64';
  const extra = snapshot(), bad = snapshot(), alias = snapshot();
  extra.files.push(extra.files[0]); bad.files[0].bytes.fill(65); alias.files[0].path = './index.html';
  for (const rev of [extra, bad, alias, snapshot(''), snapshot(Buffer.of(255)), snapshot('a'.repeat(262145))]) {
    await assert.rejects(h.render(rev));
  }
  assert.equal(h.ensure.mock.callCount(), 0);
});

test('trust checks and exact grants precede any runtime invocation', async t => {
  const h = harness(t);
  for (const fail of ['--verify', '--assess', '--display']) {
    h.fail = fail;
    await assert.rejects(h.render(), { message: 'hyperframes_runtime_unavailable' });
  }
  h.fail = null;
  h.swap = true;
  assert.equal(await h.renderer.preflight(signal), false);
  h.swap = false;
  const grants = h.grants;
  for (const value of ['', grants.replace('true', 'false'), grants + grants,
    grants + '<key>com.apple.security.network.client</key><true/>', grants + '<key>extra</key><false/>']) {
    h.grants = value;
    assert.equal(await h.renderer.preflight(signal), false);
  }
  h.grants = grants; h.trust = 'source=Developer ID';
  await assert.rejects(h.render());
  assert.equal(h.calls.some(c => c.file === executable), false);
});

test('no render on ambiguous preflight, oversized streams or nonzero status', async t => {
  const h = harness(t);
  assert.equal(await h.renderer.preflight(signal), true);
  const validReport = h.ready;
  for (const ready of ['{}', '{"protocol":1,"isolated":true}', validReport.replace('none', 'nat'), validReport.replace('chromium', 'webkit'), validReport.replace('"sandbox":true', '"sandbox":false'), '{"protocol":1,"isolated":false}', '{"protocol":1,"isolated":false,"isolated":true}',
    'log' + h.ready, ' '.repeat(1024) + h.ready]) {
    h.ready = ready;
    await assert.rejects(h.render());
  }
  h.trust += 'x'.repeat(16384);
  assert.equal(await h.renderer.preflight(signal), false);
  assert.equal(h.calls.some(c => c.args[0] === '--render'), false);
  h.trust = 'source=Notarized Developer ID'; h.ready = validReport; h.fail = '--render';
  await assert.rejects(h.render());
});

test('reject corrupt framing, tracks, codec, dimensions, timing, references and sample data', async t => {
  const h = harness(t), valid = h.output;
  /** @type {[string, number, string | number][]} */
  const mutations = [['vide', 0, 'soun'], ['avc1', 0, 'mp4a'], ['avc1', 28, 0xffffffff],
    ['tkhd', 80, 0], ['mvhd', 20, 241], ['stts', 12, 241], ['mdhd', 16, 25], ['url ', 4, 0],
    ['stco', 12, 1], ['mdat', 4, 100], ['avcC', 4, 0], ['trak', -4, 0xffffffff]];
  for (const [name, offset, value] of mutations) {
    h.output = Buffer.from(valid);
    const pos = valid.indexOf(name) + offset;
    if (typeof value === 'string') h.output.write(value, pos);
    else h.output.writeUInt32BE(value, pos);
    await assert.rejects(h.render(), /runtime_unavailable/, name);
  }
  const duplicate = Buffer.concat([valid, valid.subarray(valid.indexOf('trak') - 4)]);
  const movie = duplicate.indexOf('moov') - 4;
  duplicate.writeUInt32BE(duplicate.length - movie, movie);
  for (h.output of [duplicate, valid.subarray(0, -1), Buffer.concat([valid, Buffer.of(0)]), Buffer.alloc(16777217)]) {
    await assert.rejects(h.render());
  }
});

test('reject replacement during probe and cancellation while waiting for ensure', async t => {
  const h = harness(t);
  h.swapOnProbe = true;
  assert.equal(await h.renderer.preflight(signal), false);
  const controller = new AbortController();
  h.ensure.mock.mockImplementation(() => new Promise(() => {}));
  const waiting = h.renderer.preflight(controller.signal);
  await assert.rejects(h.render(), /runtime_unavailable/);
  assert.equal(h.ensure.mock.callCount(), 2);
  controller.abort(new Error('cancel install wait'));
  await assert.rejects(waiting, /cancel install wait/);
  assert.equal(h.removed.length, 1);
});

test('abort and deadline kill the detached process group, clean up and release busy guard', async t => {
  const h = harness(t), deadline = new AbortController(), caller = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  h.hang = '--render';
  h.onHang = () => caller.abort(new Error('cancelled'));
  await assert.rejects(h.renderer.renderVerified(snapshot(), caller.signal), /cancelled/);
  assert.deepEqual(h.kills.at(-1), [-h.calls.at(-1).pid, 'SIGKILL']);
  h.hang = '--verify'; h.onHang = () => deadline.abort();
  assert.equal(await h.renderer.preflight(signal), false);
  assert.deepEqual(h.kills.at(-1), [-h.calls.at(-1).pid, 'SIGKILL']);
  assert.equal(h.removed.length, 2);
});
