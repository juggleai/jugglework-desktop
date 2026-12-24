// Run with Node 24 and npm 11. Pass --offline to reuse a populated cache.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const registry = 'https://registry.npmjs.org/';
const archive = 'node-v24.16.0-linux-arm64.tar.xz';
// https://nodejs.org/dist/v24.16.0/SHASUMS256.txt
const digest = '524659219d6a207a7400f2bde15d19ba060ffbe0d32a8643319ad67e3bb64c78';
const json = path => JSON.parse(readFileSync(path, 'utf8'));

export function targetPackages({ packages, lockfileVersion }) {
  assert.equal(lockfileVersion, 3);
  const target = new Map();
  for (const [path, entry] of Object.entries(packages)) {
    if (!path) continue;
    assert.match(path, /^(node_modules\/(?:@[\w.-]+\/)?[\w-][\w.-]*\/?)+$/);
    assert.ok(entry.resolved?.startsWith(registry), `Unexpected source: ${path}`);
    assert.match(entry.integrity ?? '', /^sha512-[A-Za-z0-9+/]{86}==$/);
    const { os, cpu, libc } = entry;
    if ((!os || os.includes('linux')) && (!cpu || cpu.includes('arm64')) &&
        (!libc || libc.includes('glibc'))) target.set(path, entry.version);
  }
  // Platform-neutral children of excluded optional packages (e.g. WASM) are unreachable.
  const reachable = new Set(['']);
  for (const path of reachable) {
    const entry = packages[path];
    for (const name of Object.keys({ ...entry.dependencies, ...entry.optionalDependencies, ...entry.peerDependencies })) {
      const parts = path.split('node_modules/');
      while (parts.length) {
        const base = parts.join('node_modules/');
        const child = `${base ? base + '/' : ''}node_modules/${name}`;
        if (packages[child]) {
          if (target.has(child)) reachable.add(child);
          break;
        }
        parts.pop();
      }
    }
  }
  return [...target].filter(([path]) => reachable.has(path));
}

function prepare(offline) {
  const parent = join(tmpdir(), 'opencode');
  const root = join(parent, 'hf-node');
  const cache = join(root, 'cache');
  for (const dir of [parent, root, cache]) {
    if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
    assert.ok(lstatSync(dir).isDirectory());
  }
  const cwd = mkdtempSync(join(root, 'deps-'));
  for (const file of ['package.json', 'package-lock.json']) {
    copyFileSync(new URL(file, import.meta.url), join(cwd, file));
  }
  const packages = targetPackages(json(join(cwd, 'package-lock.json')));
  const node = join(root, archive);
  const source = join(cwd, archive);
  if (!existsSync(node) && !offline) {
    execFileSync('curl', ['-q', '-fsS', '-o', source, `https://nodejs.org/dist/v24.16.0/${archive}`]);
  }
  const file = existsSync(source) ? source : node;
  assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), digest);
  if (file === source) renameSync(source, node);

  const ci = ['ci', '--ignore-scripts', '--omit=dev', '--include=optional', '--no-audit', '--no-fund',
    '--os=linux', '--cpu=arm64', '--libc=glibc', `--registry=${registry}`, `--cache=${cache}`];
  const options = { cwd, stdio: 'inherit' };
  if (!offline) execFileSync('npm', ci, options);
  // ci removes the previous tree. Missing optional tarballs may not fail npm.
  execFileSync('npm', [...ci, '--offline'], options);
  for (const [path, version] of packages) {
    assert.equal(json(join(cwd, path, 'package.json')).version, version, path);
  }
  console.log(`Offline verified: ${packages.length} packages in ${cwd}; Node: ${node}`);
}

if (import.meta.main) prepare(process.argv.includes('--offline'));
