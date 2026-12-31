const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const { join, resolve } = require('node:path');

// https://nodejs.org/dist/v24.22.3/SHASUMS256.txt — win-<arch>/node.exe
const version = 'v24.22.3';
const hashes = {
  arm64: '172e320db179ce416fc012b96b9917dacfb442beb081de57c4deaed7b5a24644',
  x64: '86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6',
};

async function prepare(root, arch) {
  if (process.platform !== 'win32' || !Object.hasOwn(hashes, arch)) {
    throw new Error(`Windows build machine and arm64/x64 target required (got ${process.platform}, ${arch})`);
  }
  const stage = join(root, '.dev-helpers', 'handsfree', arch);
  const native = join(stage, 'native', 'Windows');
  await mkdir(native, { recursive: true });
  execFileSync(process.execPath, [
    resolve(root, '../../packages/handsfree/native/Windows/build.mjs'),
    join(native, 'JuggleWork.ComputerUse.Windows.exe'),
  ], { stdio: 'inherit' });

  const runtime = join(stage, 'node.exe');
  const matches = bytes => createHash('sha256').update(bytes).digest('hex') === hashes[arch];
  const cached = await readFile(runtime).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!cached || !matches(cached)) {
    const url = `https://nodejs.org/dist/${version}/win-${arch}/node.exe`;
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(180000) });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!matches(bytes)) throw new Error(`SHA-256 mismatch: ${url}`);
    await writeFile(runtime, bytes);
  }
  console.log(`Handsfree: Windows host built, Node ${version} win-${arch} SHA-256 verified`);
}

module.exports = async function beforePack(context) {
  if (context.electronPlatformName !== 'win32') return;
  await require('./electron-before-pack-windows.cjs')(context);
  const { normalizeArch } = require('./electron-after-pack.cjs');
  await prepare(context.packager.projectDir, normalizeArch(context.arch));
};

if (require.main === module) {
  prepare(resolve(__dirname, '..'), process.argv[2] ?? 'arm64').catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
