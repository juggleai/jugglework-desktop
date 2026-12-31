// node verify-handsfree-release.mjs win32 <arch> <installer.exe> | darwin <arch> <app>
// Windows: set JUGGLEWORK_WINDOWS_PUBLISHER_NAMES and HANDSFREE_NODE_PUBLISHER.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import prepare from './prepare-handsfree-windows.cjs';
import installer from './electron-verify-windows-installer.cjs';

const prefix = 'resources/handsfree/';
const host = prefix + 'native/Windows/JuggleWork.ComputerUse.Windows.exe';
const node = prefix + 'node.exe';
const scripts = ['bin/jugglework-handsfree-computer-use.mjs', 'src/windows-mcp.mjs'];
const windows = [host, node, ...scripts.map(name => prefix + name)];
const helper = 'Contents/Resources/helpers/JuggleWork Computer Use.app';
const swift = helper + '/Contents/MacOS/ComputerUse';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// Pin the downloaded file before unpacking it or reading any evidence.
export async function checkDigest(stream, expected) {
  assert(typeof expected === 'string' && /^[a-f0-9]{64}$/.test(expected), 'missing locked SHA-256');
  const digest = createHash('sha256');
  for await (const chunk of stream) digest.update(chunk);
  assert(digest.digest('hex') === expected, 'candidate SHA-256 mismatch');
}

export function inventory(platform, names) {
  assert(['win32', 'darwin'].includes(platform));
  const seen = new Set();
  for (const name of names) {
    assert(name && !/(^|\/)\.\.?($|\/)|^\/|\/\/|[:\\\x00-\x1f]/.test(name), 'invalid archive path');
    if (platform === 'win32') assert(!/[. ](\/|$)/.test(name), 'ambiguous Windows path');
    const key = name.toLowerCase();
    assert(!seen.has(key), 'duplicate archive path');
    seen.add(key);
    assert(!/(jwchecklist|jwrequest|jwcontrolfixture|notepadprobe|jugglework\.computeruse\.windows\.probe)\.exe$/i.test(name), 'test fixture');
    if (platform === 'darwin') {
      assert(!/(^|\/)(handsfree\/|windows-mcp\.mjs$|node\.exe$|jugglework\.computeruse\.windows\.exe$)/i.test(name), 'Windows payload on Mac');
    } else {
      assert(!/(^|\/)(jugglework computer use\.app(\/|$)|handsfreecomputeruse$)/i.test(name), 'Mac helper on Windows');
      if (key.startsWith(prefix) || /(^|\/)(node\.exe|jugglework\.computeruse\.windows\.exe|windows-mcp\.mjs|jugglework-handsfree-computer-use\.mjs)$/i.test(name)) {
        assert(windows.includes(name), 'unexpected Windows runtime file');
      }
    }
  }
  for (const file of platform === 'win32' ? windows : [swift]) assert(names.includes(file), `missing ${file}`);
}

// Framework csc /platform:anycpu emits I386 PE32. Never accept arbitrary x86 binaries.
export function checkMachine(bytes, arch, managed = false) {
  assert(Object.hasOwn(prepare.nodeHashes, arch), 'unsupported architecture');
  const pe = bytes.readUInt32LE(60);
  assert(bytes.readUInt16LE() === 0x5a4d && bytes.readUInt32LE(pe) === 0x4550, 'invalid PE');
  const machine = bytes.readUInt16LE(pe + 4);
  const opt = pe + 24;
  if (!managed || machine !== 0x14c) {
    assert(machine === (arch === 'arm64' ? 0xaa64 : 0x8664) && bytes.readUInt16LE(opt) === 0x20b, 'wrong architecture');
    return;
  }
  const size = bytes.readUInt16LE(pe + 20);
  assert(size >= 216 && bytes.readUInt16LE(opt) === 0x10b && bytes.readUInt32LE(opt + 92) >= 15, 'missing CLR directory');
  const rva = bytes.readUInt32LE(opt + 208);
  assert(rva && bytes.readUInt32LE(opt + 212) >= 72, 'missing CLR header');
  for (let i = 0; i < bytes.readUInt16LE(pe + 6); i++) {
    const section = opt + size + i * 40;
    const delta = rva - bytes.readUInt32LE(section + 12);
    if (delta < 0 || delta + 72 > bytes.readUInt32LE(section + 16)) continue;
    const clr = bytes.readUInt32LE(section + 20) + delta;
    assert(clr + 72 <= bytes.length && bytes.readUInt32LE(clr) === 72 &&
      (bytes.readUInt32LE(clr + 16) & 0x20013) === 1, 'not IL-only AnyCPU');
    return;
  }
  throw Error('invalid CLR address');
}

export function checkProduction(hostBytes, mcp) {
  for (const marker of ['notepad-roundtrip', 'COVER_LEAK', 'JWChecklist.exe', 'JWRequest.exe', 'probe']) {
    assert(!hostBytes.includes(Buffer.from(marker, 'utf16le')), 'diagnostic Host');
  }
  assert(!/cua_verify_capture|cua_notepad_roundtrip|JWChecklist|JWRequest|['"]probe['"]/i.test(mcp), 'diagnostic MCP');
}

export function verifyComponents(dir, arch, publisher, upstream, verifySignature) {
  const read = name => readFileSync(join(dir, name));
  for (const name of ['JuggleWork.exe', host, node]) {
    verifySignature(join(dir, name), [name === node ? upstream : publisher]);
    checkMachine(read(name), arch, name === host);
  }
  assert.equal(sha(read(node)), prepare.nodeHashes[arch], 'untrusted Node');
  for (const script of scripts) {
    const source = resolve(import.meta.dirname, '../../../packages/handsfree', script);
    assert.equal(sha(read(prefix + script)), sha(readFileSync(source)), 'script source mismatch');
  }
  checkProduction(read(host), read(prefix + scripts[1]).toString());
  return sha(read(host));
}

async function verifyWindows(file, arch) {
  const { verifyAuthenticodeSignature, expectedPublisherNames } = await import('./verify-packaged-windows.mjs');
  const publisher = verifyAuthenticodeSignature(file, expectedPublisherNames([])).signerCertificate.subject;
  const upstream = process.env.HANDSFREE_NODE_PUBLISHER?.trim();
  assert(upstream, 'missing Node publisher');
  await installer.verifyWindowsInstaller(file, arch);
  const require = createRequire(import.meta.url);
  const builder = createRequire(require.resolve('electron-builder/package.json'));
  const zip = await builder('app-builder-lib/out/toolsets/7zip.js').getPath7za();
  const run = (...args) => execFileSync(zip, args, { encoding: 'utf8', timeout: 180000, maxBuffer: 16 << 20 });
  const listing = run('l', '-t7z', '-slt', '-sccUTF-8', '--', file).split(/^----------\s*\r?$/m)[1];
  const paths = listing.split(/\r?\n\s*\r?\n/).filter(block => !/^Attributes = D/m.test(block))
    .map(block => /^Path = (.+)$/m.exec(block)?.[1].replaceAll('\\', '/')).filter(Boolean);
  inventory('win32', paths);
  const dir = mkdtempSync(join(tmpdir(), 'jw-cu-'));
  try {
    run('x', '-t7z', '-spd', '-y', `-o${dir}`, '--', file, ...windows, 'JuggleWork.exe');
    const hostSha256 = verifyComponents(dir, arch, publisher, upstream, verifyAuthenticodeSignature);
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(file)) digest.update(chunk);
    return { installerSha256: digest.digest('hex'), hostSha256 };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function macRequirement(team) {
  assert(typeof team === 'string' && /^[A-Z0-9]{10}$/.test(team), 'missing or invalid Apple Team ID');
  return `anchor apple generic and certificate leaf[subject.OU] = "${team}"`;
}

function verifyMac(app, arch) {
  const requirement = macRequirement(process.env.HANDSFREE_MAC_TEAM_ID);
  const entries = readdirSync(app, { recursive: true, withFileTypes: true });
  inventory('darwin', entries.map(entry => join(entry.parentPath, entry.name).slice(app.length + 1)));
  assert(lstatSync(join(app, swift)).isFile(), 'missing Swift binary');
  for (const path of [swift, helper, '.']) {
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', requirement, join(app, path)]);
  }
  for (const path of [swift, 'Contents/MacOS/JuggleWork']) {
    execFileSync('/usr/bin/lipo', [join(app, path), '-verify_arch', arch === 'x64' ? 'x86_64' : arch]);
  }
  execFileSync('/usr/bin/xcrun', ['stapler', 'validate', app]);
  execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', app]);
}

if (import.meta.main) {
  const [platform, arch, file] = process.argv.slice(2);
  if (platform === 'digest') {
    assert(lstatSync(file).isFile(), 'expected regular candidate file');
    await checkDigest(createReadStream(file), arch);
  } else {
    assert(platform === process.platform && ['darwin', 'win32'].includes(platform) && Object.hasOwn(prepare.nodeHashes, arch));
    const result = platform === 'win32' ? await verifyWindows(resolve(file), arch) : verifyMac(resolve(file), arch);
    console.log(JSON.stringify({ platform, arch, ...result }));
  }
}
