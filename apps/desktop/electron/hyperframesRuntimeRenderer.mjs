import childProcess from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const digest = value => createHash('sha256').update(value).digest('hex');
const unavailable = () => new Error('hyperframes_runtime_unavailable');
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Single-file specialization of server/hyperframes/snapshot.ts. Seal before any await.
function encode({ files, manifest }) {
  const path = 'index.html';
  if (!Array.isArray(files) || files.length !== 1 || files[0]?.path !== path) throw new Error('source_type');
  const source = files[0].bytes;
  if (!(source instanceof Uint8Array) || !source.length || source.length > 256 * 1024) throw new Error('source_limit');
  const bytes = Buffer.from(source);
  const entry = { path, size: bytes.length, sha256: digest(bytes) };
  const id = digest(JSON.stringify({ version: 1, files: [entry] }));
  if (manifest?.version !== 1 || manifest.id !== id || !Array.isArray(manifest.files) || manifest.files.length !== 1 ||
      Object.keys(entry).some(key => manifest.files[0]?.[key] !== entry[key])) throw new Error('manifest mismatch');
  const html = utf8.decode(bytes);
  if (html.includes('\0')) throw new Error('source_type');
  const packet = Buffer.from(JSON.stringify({ protocol: 1, html }));
  if (packet.length > 65536) throw new Error('source_limit');
  return { id, packet };
}

function run(cwd, signal, file, args, limit, input, controls) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(file, args, {
      cwd, detached: true, shell: false, argv0: 'hf', stdio: ['pipe', 'pipe', 'pipe'],
      // Node otherwise implicitly propagates NODE_V8_COVERAGE.
      env: { __proto__: null, LANG: 'C', NODE_V8_COVERAGE: undefined, ...controls },
    });
    let done = false, size = 0, diagnostics = 0;
    const chunks = [], errors = [];
    function finish(ok = false) {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', stop);
      // Include helpers even if the leader exited with its pipes still open.
      if (child.pid > 1) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch (e) {
          if (e.code !== 'ESRCH') ok = false;
        }
      }
      for (const stream of [child.stdin, child.stdout, child.stderr]) stream.destroy();
      if (!ok) reject(unavailable());
      else resolve({ out: Buffer.concat(chunks), err: Buffer.concat(errors) });
    }
    const stop = () => finish(false);
    child.once('error', stop);
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on('error', stop);
    child.stdout.on('data', chunk => {
      if ((size += chunk.length) > limit) return stop();
      chunks.push(chunk);
    });
    child.stderr.on('data', chunk => {
      if ((diagnostics += chunk.length) > 16384) return stop();
      errors.push(chunk);
    });
    child.once('close', (code, killed) => finish(code === 0 && !killed && child.stdin.writableFinished &&
      child.stdout.readableEnded && child.stderr.readableEnded));
    signal.addEventListener('abort', stop, { once: true });
    child.stdin.end(input);
  });
}

// Each launch gets independent live targets. Only the host's own before/after
// connections are allowed; a successful helper connect invalidates even exit 0.
async function runGuarded(cwd, parent, executable, args, limit, input, unchanged) {
  const host = '127.0.0.1';
  const token = randomBytes(32);
  const file = join(cwd, randomBytes(16).toString('hex'));
  const violation = new AbortController();
  const signal = AbortSignal.any([parent, violation.signal]);
  const fail = () => violation.abort(unavailable());
  let expected = false, peerPort;
  const server = net.createServer(socket => {
    if (!expected) fail();
    peerPort = socket.remotePort;
    expected = false;
    socket.destroy();
  });
  server.on('error', fail);
  async function control(port) {
    if (!(await fs.readFile(file, { signal })).equals(token)) throw unavailable();
    signal.throwIfAborted();
    const client = new net.Socket();
    try {
      expected = true;
      const accepted = once(server, 'connection', { signal });
      const connected = once(client, 'connect', { signal });
      client.on('error', fail);
      client.connect({ host, port });
      await Promise.all([accepted, connected]);
      if (!client.localPort || peerPort !== client.localPort) throw unavailable();
    } finally {
      expected = false;
      client.destroy();
    }
  }
  try {
    await fs.writeFile(file, token, { flag: 'wx', mode: 0o600, signal });
    server.listen({ host, port: 0, exclusive: true });
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw unavailable();
    const { port } = address;
    await control(port);
    await unchanged();
    const result = await run(cwd, signal, executable, args, limit, input, { HF_FILE: file, HF_PORT: String(port) });
    await control(port);
    return result;
  } finally {
    try {
      if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    } finally {
      await fs.rm(file, { force: true });
    }
    signal.throwIfAborted();
  }
}

// Accept only the canonical codesign XML subset. No duplicate keys, comments,
// entities, additional grants (even false), or substring-based trust decisions.
const sandbox = /^(?:<\?xml version="1\.0" encoding="UTF-8"\?>\s*)?(?:<!DOCTYPE plist PUBLIC "-\/\/Apple\/\/DTD PLIST 1\.0\/\/EN" "http:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd">\s*)?<plist version="1\.0">\s*<dict>\s*<key>com\.apple\.security\.app-sandbox<\/key>\s*<true\s*\/>\s*<key>com\.apple\.security\.virtualization<\/key>\s*<true\s*\/>\s*<\/dict>\s*<\/plist>$/;
const chromiumReady = '{"protocol":1,"isolated":true,"engine":"chromium","network":"none","sandbox":true}';

async function pinExecutable(executable) {
  // Thin arm64 MH_EXECUTE only: a script or another slice could run with different grants.
  const fd = await fs.open(executable, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await fd.stat({ bigint: true });
    const header = Buffer.alloc(16);
    if (!stat.isFile() || (stat.mode & 0o6022n) !== 0n || !(stat.mode & 0o100n) || (await fd.read(header)).bytesRead !== 16 ||
        header.readUInt32LE() !== 0xfeedfacf || header.readUInt32LE(4) !== 0x0100000c ||
        header.readUInt32LE(12) !== 2) throw unavailable();
    return async () => {
      const current = await fs.lstat(executable, { bigint: true });
      if (['dev', 'ino', 'size', 'ctimeNs'].some(key => current[key] !== stat[key])) throw unavailable();
    };
  } finally { await fd.close(); }
}

// Private capability: no environment variable, helper property or caller path selects this policy.
const localBuilds = new WeakSet();
async function verify(executable, exec, helper) {
    const pinned = await pinExecutable(executable);
    const encoder = helper && await pinExecutable(helper.ffmpeg);
    const local = localBuilds.has(helper);
    const requirement = 'anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' + (local ? '' : ' and notarized');
    const verifyCode = (target, rule) => exec('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', `-R=${rule}`, target]);
    async function assess(target) {
      const { err } = await exec('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=4', target]);
      if (!/^source=Notarized Developer ID$/m.test(utf8.decode(err))) throw unavailable();
    }
    async function grants(target) {
      const { out, err } = await exec('/usr/bin/codesign', ['--display', '--verbose=4', '--entitlements', helper ? ':-' : '-', target]);
      const info = utf8.decode(err);
      if (helper && (!/^CodeDirectory .*flags=.*\bruntime\b/m.test(info) || !/^Timestamp=.+$/m.test(info) ||
          !info.split('\n').includes(`Executable=${target}`))) throw unavailable();
      const xml = utf8.decode(out).trim();
      return helper ? xml.replace('"https://www.apple.com/DTDs/PropertyList-1.0.dtd"', '"http://www.apple.com/DTDs/PropertyList-1.0.dtd"')
        .replace(machRule.replaceAll('"', '&quot;'), machRule) : xml;
    }
    if (helper) {
      const host = `${requirement} and certificate leaf[subject.OU] = "H7PDHSK3C7"`;
      const nested = `${host} and identifier "com.juggleai.jugglework.hyperframes"`;
      await verifyCode(helper.host, `${host} and identifier "${helper.hostId}"`);
      if (!local) await assess(helper.host);
      await verifyCode(helper.framework, host);
      await verifyCode(helper.bundle, nested);
      // Verify sealed resources and nested Chromium children, not just the launcher.
      await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures', helper.bundle]);
      await verifyCode(executable, nested);
      await verifyCode(helper.ffmpeg, host);
      if (!encoderSandbox.test(await grants(helper.ffmpeg))) throw unavailable();
    } else await verifyCode(executable, requirement);
    if (!local) await assess(helper?.bundle ?? executable);
    const xml = await grants(executable);
    if (!(helper ? validElectronSandbox(xml) : sandbox.test(xml))) throw unavailable();
    return async () => {
      if (helper) await helper.checkPaths();
      if (encoder) await encoder();
      await pinned();
    };
}

// Restricted non-fragmented ISO BMFF profile. Offsets below are relative to box payloads.
function check(condition) {
  if (!condition) throw new Error('hyperframes_invalid_mp4');
}

function boxes(data, allowed) {
  const result = new Map();
  for (let pos = 0; pos < data.length;) {
    check(pos + 8 <= data.length);
    const size = data.readUInt32BE(pos), name = data.toString('latin1', pos + 4, pos + 8);
    check(size >= 8 && pos + size <= data.length && allowed.includes(name) && !result.has(name));
    result.set(name, data.subarray(pos + 8, pos + size));
    pos += size;
  }
  return result;
}

function required(map, name, min = 0) {
  const data = map.get(name);
  check(data && data.length >= min);
  return data;
}

function verifySamples(table, media, frames) {
  const sizes = required(table, 'stsz', 12), offsets = required(table, 'stco', 8), runs = required(table, 'stsc', 8);
  const fixed = sizes.readUInt32BE(4), chunks = offsets.readUInt32BE(4), count = runs.readUInt32BE(4);
  check([sizes, offsets, runs].every(b => b.readUInt32BE() === 0) && sizes.readUInt32BE(8) === frames &&
    sizes.length === 12 + (fixed ? 0 : frames * 4) && chunks > 0 && chunks <= frames && offsets.length === 8 + chunks * 4 &&
    count > 0 && count <= chunks && runs.length === 8 + count * 12 && runs.readUInt32BE(8) === 1);
  let pos = 0, frame = 0, run = 8;
  for (let chunk = 1; chunk <= chunks; chunk++) {
    if (run + 12 < runs.length && runs.readUInt32BE(run + 12) === chunk) run += 12;
    const n = runs.readUInt32BE(run + 4);
    check(n > 0 && frame + n <= frames && runs.readUInt32BE(run + 8) === 1 &&
      offsets.readUInt32BE(4 + chunk * 4) === media.byteOffset + pos);
    for (let i = 0; i < n; i++, frame++) {
      const end = pos + (fixed || sizes.readUInt32BE(12 + frame * 4));
      check(end <= media.length);
      let picture = false;
      for (let units = 0; pos < end; units++) {
        check(units < 256 && pos + 5 <= end);
        const length = media.readUInt32BE(pos), type = media[pos + 4] & 31;
        check(length > 0 && pos + 4 + length <= end && media[pos + 4] < 128 && [1, 5, 6, 9, 12].includes(type));
        if (type === 1 || type === 5) picture = true;
        pos += length + 4;
      }
      check(picture);
    }
  }
  check(run + 12 === runs.length && frame === frames && pos === media.length);
}

function verifiedMp4(output) {
  // Dedicated backing store makes byteOffset equal to the file offset.
  const bytes = Buffer.alloc(output.length);
  output.copy(bytes);
  const root = boxes(bytes, ['ftyp', 'free', 'moov', 'mdat']);
  const brand = required(root, 'ftyp', 8);
  check(brand.byteOffset === 8 && brand.length % 4 === 0 && ['isom', 'iso2', 'mp41', 'mp42', 'avc1'].includes(brand.toString('latin1', 0, 4)));
  const movie = boxes(required(root, 'moov'), ['mvhd', 'trak', 'udta']);
  const track = boxes(required(movie, 'trak'), ['tkhd', 'mdia']);
  const media = boxes(required(track, 'mdia'), ['mdhd', 'hdlr', 'minf']);
  const info = boxes(required(media, 'minf'), ['vmhd', 'dinf', 'stbl']);
  const refs = required(boxes(required(info, 'dinf'), ['dref']), 'dref');
  check(refs.toString('hex', 0, 20) === '00000000000000010000000c75726c2000000001' && refs.length === 20);
  const table = boxes(required(info, 'stbl'), ['stsd', 'stts', 'stsz', 'stsc', 'stco', 'stss']);
  check(required(media, 'hdlr', 24).toString('latin1', 8, 12) === 'vide');
  const descriptions = required(table, 'stsd', 8);
  check(descriptions.readBigUInt64BE() === 1n);
  const avc = required(boxes(descriptions.subarray(8), ['avc1']), 'avc1', 78);
  const config = required(boxes(avc.subarray(78), ['avcC', 'pasp', 'colr', 'btrt']), 'avcC', 11);
  const pps = 8 + config.readUInt16BE(6);
  check(config[0] === 1 && config[4] === 255 && config[5] === 225 && pps > 8 && pps + 4 <= config.length &&
    (config[8] & 31) === 7 && config[pps] === 1 && (config[pps + 3] & 31) === 8 &&
    config.readUInt16BE(pps + 1) > 0 && pps + 3 + config.readUInt16BE(pps + 1) <= config.length);
  const width = avc.readUInt16BE(24), height = avc.readUInt16BE(26);
  const tk = required(track, 'tkhd', 84);
  check(tk.length === 84 && tk[0] === 0 && avc.readUInt16BE(6) === 1 &&
    [width, height].every(n => n >= 2 && n <= 1280 && n % 2 === 0) && width * height <= 1280 * 720 &&
    tk.readUInt32BE(76) === width * 65536 && tk.readUInt32BE(80) === height * 65536);
  const timing = required(table, 'stts', 16), frames = timing.readUInt32BE(8);
  const mv = required(movie, 'mvhd', 100), md = required(media, 'mdhd', 24);
  const duration = mv.readUInt32BE(16), scale = mv.readUInt32BE(12), delta = timing.readUInt32BE(12);
  check(timing.length === 16 && timing.readBigUInt64BE() === 1n && frames >= 1 && frames <= 240 &&
    mv[0] === 0 && md[0] === 0 && delta > 0 && delta * 24 === md.readUInt32BE(12) && frames * delta === md.readUInt32BE(16) &&
    scale > 0 && duration > 0 && duration <= scale * 10 && duration === tk.readUInt32BE(20) && Math.abs(duration / scale - frames / 24) < 0.002);
  verifySamples(table, required(root, 'mdat', 1), frames);
  return new Uint8Array(bytes.buffer);
}

// Check the native JPEG envelope and baseline dimensions without decoding pixels in the host.
function previewFrame(frame, width, height) {
  if (typeof frame !== 'string' || !frame.startsWith('/9j/')) return false;
  const bytes = Buffer.from(frame, 'base64');
  if (bytes.toString('base64') !== frame || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  let sized = false;
  for (let i = 2; i + 4 < bytes.length - 2;) {
    const marker = bytes.readUInt16BE(i), size = bytes.readUInt16BE(i + 2);
    if (size < 2 || i + 2 + size >= bytes.length - 2) return false;
    if (marker === 0xffc0) {
      if (sized || size < 11 || bytes[i + 4] !== 8 || bytes.readUInt16BE(i + 5) !== height ||
          bytes.readUInt16BE(i + 7) !== width) return false;
      sized = true;
    } else if (marker === 0xffda) return sized && size >= 8;
    else if (![0xffdb, 0xffc4, 0xffdd, 0xfffe].includes(marker) && (marker < 0xffe0 || marker > 0xffef)) return false;
    i += 2 + size;
  }
  return false;
}

function verifiedPreview(output) {
  const text = utf8.decode(output);
  const { width, height, duration, fps, frames } = JSON.parse(text);
  if (!Number.isInteger(width) || width < 2 || width > 640 || !Number.isInteger(height) || height < 1 || height > 720 ||
      !Number.isFinite(duration) || duration < 1 / 24 || duration > 10 || fps !== 12 || !Array.isArray(frames) ||
      frames.length / fps < duration || (frames.length - 1) / fps >= duration ||
      !frames.every(frame => previewFrame(frame, width, height))) throw unavailable();
  const result = { width, height, duration, fps, frames };
  if (JSON.stringify(result) !== text) throw unavailable();
  return result;
}

function install(ensure, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const stop = () => reject(unavailable());
    signal.addEventListener('abort', stop, { once: true });
    Promise.resolve(ensure()).then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

// Shared Electron v1: one invocation per process, no workspace or output paths.
// --preflight: empty stdin; stdout is exactly this UTF-8 JSON (optional LF).
// Denials require OS permission errors against live controls; service crashes,
// missing files and refused connections are failures. Probe a live sandboxed
// renderer and repeat the isolation checks inside --render before loading HTML.
// --render: stdin UTF-8 {protocol:1,html} through EOF (64 KiB), stdout raw silent
// H.264 MP4 (16 MiB). --preview: same stdin, canonical JPEG sequence JSON (16 MiB).
// Diagnostics only on stderr. All require clean exit 0.
const electronReady = '{"protocol":1,"engine":"shared-electron","appSandbox":true,"rendererSandbox":true,"externalFile":"denied","loopback":"denied","network":"none","frameCapture":true}';
const machRule = '(allow mach-register mach-lookup (global-name-regex #"^com[.]juggleai[.]jugglework[.]hyperframes[.]MachPortRendezvousServer[.][0-9]+$"))';
function validElectronSandbox(xml) {
  const match = /^(?:<\?xml version="1\.0" encoding="UTF-8"\?>\s*)?(?:<!DOCTYPE plist PUBLIC "-\/\/Apple\/\/DTD PLIST 1\.0\/\/EN" "http:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd">\s*)?<plist version="1\.0">\s*<dict>\s*<key>com\.apple\.security\.app-sandbox<\/key>\s*<true\s*\/>\s*<key>com\.apple\.security\.temporary-exception\.sbpl<\/key>\s*<array>\s*<string>([^<]*)<\/string>\s*<\/array>\s*<\/dict>\s*<\/plist>$/.exec(xml);
  return match?.[1] === machRule;
}

const encoderSandbox = new RegExp(sandbox.source.replace('virtualization', 'inherit'));
const devResources = fileURLToPath(new URL('../.hyperframes-dev/ProbeHost.app/Contents/Resources', import.meta.url));

// The launcher marks only its own Vite instance. Never derive a binary path
// from the URL, cwd, a configuration override or a renderer request.
export function hyperFramesReleaseAllowed({ app, env, inspecting }) {
  return app.isPackaged === true && os.platform() === 'darwin' && os.arch() === 'arm64' && !inspecting &&
    !env.JUGGLEWORK_ELECTRON_START_URL && !env.ELECTRON_START_URL && !env.ELECTRON_DISABLE_SANDBOX &&
    env.JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT === '0' &&
    !['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'inspect', 'inspect-brk',
      'inspect-port', 'inspect-wait', 'auto-open-devtools-for-tabs', 'no-sandbox', 'disable-web-security']
      .some(flag => app.commandLine.hasSwitch(flag));
}

export function hyperFramesDevAllowed({ app, env, connected, inspecting }) {
  if (app.isPackaged !== false || os.platform() !== 'darwin' || os.arch() !== 'arm64' || connected !== true || inspecting ||
      env.JUGGLEWORK_DEV_MODE !== '1' || env.JUGGLEWORK_HYPERFRAMES_DEV_GENERATION !== '1' || env.NODE_ENV === 'production' ||
      env.JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT !== '0' || env.ELECTRON_START_URL || env.JUGGLEWORK_HYPERFRAMES_CANARY === '1' ||
      env.JUGGLEWORK_HYPERFRAMES_DEV_CANARY === '1' || env.ELECTRON_DISABLE_SANDBOX ||
      ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'inspect', 'inspect-brk', 'inspect-port',
       'inspect-wait', 'auto-open-devtools-for-tabs', 'no-sandbox', 'disable-web-security'].some(flag => app.commandLine.hasSwitch(flag))) return false;
  const port = Number.parseInt(env.PORT ?? '', 10);
  const vitePort = port > 0 ? port : 5173;
  return vitePort <= 65535 && ['127.0.0.1', '[::1]', 'localhost'].some(host => {
    const origin = `http://${host}:${vitePort}`;
    return env.JUGGLEWORK_ELECTRON_START_URL === origin || env.JUGGLEWORK_ELECTRON_START_URL === origin + '/';
  });
}

const localPolicy = Symbol('local signed build');
export function createDevSharedElectronRenderer({ version, authorize, launch }) {
  const eligible = () => hyperFramesDevAllowed(launch());
  if (!eligible()) throw unavailable();
  return sharedRenderer(devResources, 'com.juggleai.jugglework.dev.hyperframeshost', version,
    async () => eligible() && await authorize() === true && eligible(), localPolicy);
}

export function createSharedElectronRenderer({ resourcesPath, version, authorize }) {
  return sharedRenderer(resourcesPath, 'com.juggleai.jugglework', version, authorize);
}

function sharedRenderer(resourcesPath, hostId, version, authorize, policy = undefined) {
  const contents = dirname(resourcesPath);
  const host = dirname(contents);
  const framework = join(contents, 'Frameworks/Electron Framework.framework');
  const bundle = join(contents, 'Frameworks/HyperFrames.app');
  const executable = join(bundle, 'Contents/MacOS/HyperFrames');
  const ffmpeg = join(bundle, 'Contents/Resources/bin/ffmpeg');
  async function checkPaths() {
    if (!host.endsWith('.app') || resourcesPath !== join(host, 'Contents/Resources') ||
        await fs.realpath(resourcesPath) !== resourcesPath || await fs.realpath(ffmpeg) !== ffmpeg ||
        await fs.realpath(executable) !== executable || await fs.realpath(framework) !== framework) throw unavailable();
  }
  const helper = { host, hostId, framework, bundle, ffmpeg, checkPaths, authorize };
  if (policy === localPolicy) localBuilds.add(helper);
  return createHyperFramesRuntimeRenderer({ ensure: async () => {
    await checkPaths();
    if (await authorize() !== true) throw unavailable();
    return { executable, version };
  } }, helper);
}

export function createHyperFramesRuntimeRenderer({ ensure }, helper = undefined) {
  let busy = false;
  async function invoke(source, caller, preview = false) {
    caller.throwIfAborted();
    if (busy || os.platform() !== 'darwin' || os.arch() !== 'arm64') throw unavailable();
    const signal = AbortSignal.any([caller, AbortSignal.timeout(source ? 160000 : 30000)]);
    busy = true;
    let cwd;
    try {
      const { executable, version } = await install(ensure, signal);
      if (!isAbsolute(executable) || /[\x00-\x1f]/.test(executable) || typeof version !== 'string' ||
          !/^[\w.+-]{1,128}$/.test(version)) throw unavailable();
      cwd = await fs.mkdtemp(join(os.tmpdir(), 'hf-'));
      const exec = (file, args, max = 16384, input) => run(cwd, signal, file, args, max, input);
      const unchanged = await verify(executable, exec, helper);
      if (helper && await install(helper.authorize, signal) !== true) throw unavailable();
      const launch = async (mode, limit, input = undefined) => {
        if (helper) return runGuarded(cwd, signal, executable, [mode], limit, input, unchanged);
        await unchanged();
        return exec(executable, [mode], limit, input);
      };
      const ready = await launch('--preflight', 1024);
      const response = utf8.decode(ready.out);
      if (helper ? response !== electronReady && response !== electronReady + '\n' : response.trim() !== chromiumReady) throw unavailable();
      // A separate process consumes the source. Revalidate its bundle and shared
      // framework after probing, while retaining the original inode guard.
      if (helper && source) await verify(executable, exec, helper);
      if (helper && await install(helper.authorize, signal) !== true) throw unavailable();
      if (!source) await unchanged();
      signal.throwIfAborted();
      if (!source) return true;
      const { out } = await launch(preview ? '--preview' : '--render', 16 * 1024 * 1024, source.packet);
      await unchanged();
      signal.throwIfAborted();
      if (helper && await install(helper.authorize, signal) !== true) throw unavailable();
      if (preview) return verifiedPreview(out);
      const engine = helper ? 'shared-electron' : 'chromium';
      return { bytes: verifiedMp4(out), renderKey: `runtime-hf-${engine}-v1:${digest(JSON.stringify([version, source.id]))}` };
    } catch {
      caller.throwIfAborted();
      throw unavailable();
    } finally {
      try {
        if (cwd) await fs.rm(cwd, { recursive: true, force: true });
      } catch { throw unavailable(); } finally {
        busy = false;
        caller.throwIfAborted();
        if (signal.aborted) throw unavailable();
      }
    }
  }
  return {
    async preflight(signal) {
      try { return await invoke(null, signal); } catch { signal.throwIfAborted(); return false; }
    },
    async previewVerified(revisionData, signal) {
      signal.throwIfAborted();
      if (!helper) throw unavailable();
      return invoke(encode(revisionData), signal, true);
    },
    async renderVerified(revision, signal) {
      signal.throwIfAborted();
      return invoke(encode(revision), signal);
    },
  };
}
