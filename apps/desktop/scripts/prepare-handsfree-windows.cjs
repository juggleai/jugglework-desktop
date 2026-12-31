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

const fixtures = ['JWChecklist.exe', 'JWRequest.exe'];
const previewTools = {
  commands: [['cua_verify_capture', ['probe', 'Briefly show two overlapping test windows. Only returns pixel comparison counts.']]],
  tools: { cua_notepad_roundtrip: 'Requires separate one-time Notepad test approval. Open a new temporary document, type fixed sample, verify with UIA and return window PNG. Never retry on failure.' },
  apps: ['checklist', 'request'],
  plan: 'Checklist (JWChecklist.exe): assert_blank, fill:验收清单, optional toggle and select:重要, preview, assert_preview. Request (JWRequest.exe): single goal draft:软件:紧急 (设备/软件, 普通/紧急), skip satisfied actions. ',
  semantic: 'act:fill=验收清单,toggle=on,select,invoke — 1–4 comma-separated tokens, one per distinct string ID in ids order. Also toggle=off and choose=软件. fill takes 1–32 Chinese characters. Each control must advertise the same action name in visualMap capabilities. draft:软件:紧急 (设备/软件,普通/紧急): ComboBox, target RadioButton, 摘要 TabItem. check:验收清单: Edit, 标记 CheckBox, 重要 ListItem, 生成预览 Button.',
};

function configureProfile(context, requested = process.env.HANDSFREE_WINDOWS_PROFILE) {
  // electron-builder omits the dir pseudo-target from the concrete target list.
  const directory = Array.isArray(context.targets) && context.targets.every(t => t.name === 'dir');
  const profile = requested ?? (directory ? 'preview' : 'release');
  if (profile !== 'release' && !(profile === 'preview' && directory)) {
    throw Error('Expected release, or preview for a directory build only');
  }
  const resources = context.packager.platformSpecificBuildOptions.extraResources;
  const entry = resources.find(r => r.to === 'handsfree' && r.filter?.includes('src/windows-mcp.mjs'));
  if (!entry) throw Error('Missing Handsfree profile resources');
  entry.from = '.dev-helpers/handsfree/${arch}/' + profile;
  entry.filter = ['src/windows-mcp.mjs', 'native/Windows/JuggleWork.ComputerUse.Windows.exe'];
  if (profile === 'preview') entry.filter.push(...fixtures.map(name => `native/Windows/${name}`));
  return profile;
}

async function stageProfile(root, stage, profile) {
  if (!['preview', 'release'].includes(profile)) throw Error('Invalid Handsfree profile');
  const source = resolve(root, '../../packages/handsfree');
  const native = join(stage, profile, 'native', 'Windows');
  const scripts = join(stage, profile, 'src');
  await mkdir(native, { recursive: true });
  await mkdir(scripts, { recursive: true });
  const binary = join(native, 'JuggleWork.ComputerUse.Windows.exe');
  execFileSync(process.execPath, [join(source, 'native/Windows/build.mjs'), binary, profile], { stdio: 'inherit' });
  let mcp = await readFile(join(source, 'src/windows-mcp.mjs'), 'utf8');
  if (profile === 'preview') {
    const marker = 'const preview=null;';
    if (mcp.split(marker).length !== 2) throw Error('Missing unique preview insertion point');
    mcp = mcp.replace(marker, () => `const preview=${JSON.stringify(previewTools)};`);
  } else {
    const { checkProduction } = await import('./verify-handsfree-release.mjs');
    checkProduction(await readFile(binary), mcp);
  }
  await writeFile(join(scripts, 'windows-mcp.mjs'), mcp);
}

async function prepare(root, arch, profile) {
  if (process.platform !== 'win32' || !Object.hasOwn(hashes, arch)) {
    throw new Error(`Windows build machine and arm64/x64 target required (got ${process.platform}, ${arch})`);
  }
  const stage = join(root, '.dev-helpers', 'handsfree', arch);
  await stageProfile(root, stage, profile);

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
  console.log(`Handsfree: Windows ${profile} host built, Node ${version} win-${arch} SHA-256 verified`);
}

module.exports = async function beforePack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const { normalizeArch } = require('./electron-after-pack.cjs');
  const arch = normalizeArch(context.arch);
  if (!Object.hasOwn(hashes, arch)) throw new Error('Expected one Windows target: arm64 or x64');
  const profile = configureProfile(context);
  await require('./electron-before-pack-windows.cjs')(context);
  await prepare(context.packager.projectDir, arch, profile);
};

module.exports.nodeHashes = Object.freeze(hashes);
module.exports.configureProfile = configureProfile;
module.exports.stageProfile = stageProfile;

if (require.main === module) {
  prepare(resolve(__dirname, '..'), process.argv[2] ?? process.arch, process.argv[3] ?? process.env.HANDSFREE_WINDOWS_PROFILE ?? 'preview').catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
