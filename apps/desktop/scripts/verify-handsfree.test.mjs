import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import prepare from './prepare-handsfree-windows.cjs';
import { checkDigest, checkMachine, checkProduction, inventory, macRequirement, verifyComponents } from './verify-handsfree-release.mjs';
import { verifyRollout } from './verify-handsfree-rollout.mjs';

test('candidate lock checks actual bytes, not just artifact names', async () => {
  const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  await checkDigest(['a', 'bc'], expected);
  await assert.rejects(checkDigest(['abd'], expected), /mismatch/);
  await assert.rejects(checkDigest(['abc'], ''), /locked/);
});

test('Mac signature constraint requires an explicit team', () => {
  assert.match(macRequirement('ABC1234567'), /subject.OU.*ABC1234567/);
  for (const team of [undefined, '', 'ABC1234567" or true']) assert.throws(() => macRequirement(team));
});

function pe(machine) {
  const b = Buffer.alloc(1024);
  b.write('MZ'); b.writeUInt32LE(64, 60); b.write('PE', 64);
  b.writeUInt16LE(machine, 68); b.writeUInt16LE(0x20b, 88);
  return b;
}

for (const [arch, machine] of [['arm64', 0xaa64], ['x64', 0x8664]]) {
  test(`${arch} can be verified independently`, () => {
    checkMachine(pe(machine), arch);
    assert.throws(() => checkMachine(pe(machine), arch === 'x64' ? 'arm64' : 'x64'), /architecture/);
    assert.throws(() => checkMachine(pe(0x14c), arch, true), /CLR/);
  });
}

test('AnyCPU only for IL-only Host, not Node or 32-bit preferred', () => {
  const b = pe(0x14c);
  b.writeUInt16LE(1, 70); b.writeUInt16LE(224, 84); b.writeUInt16LE(0x10b, 88);
  b.writeUInt32LE(16, 180); b.writeUInt32LE(8192, 296); b.writeUInt32LE(72, 300);
  b.writeUInt32LE(8192, 324); b.writeUInt32LE(512, 328); b.writeUInt32LE(512, 332);
  b.writeUInt32LE(72, 512); b.writeUInt32LE(1, 528);
  checkMachine(b, 'arm64', true);
  assert.throws(() => checkMachine(b, 'arm64'), /architecture/);
  for (const flags of [0, 3, 0x20001]) {
    b.writeUInt32LE(flags, 528);
    assert.throws(() => checkMachine(b, 'x64', true), /IL-only/);
  }
});

test('signature failures propagate before component use', () => {
  assert.throws(() => verifyComponents('.', 'x64', 'JW', 'Node', (_, publishers) => {
    assert.deepEqual(publishers, ['JW']);
    throw Error('unsigned');
  }), /unsigned/);
});

test('Mac path skips Windows prerequisites; builder keeps platform boundaries', async () => {
  await prepare({ electronPlatformName: 'darwin', get arch() { throw Error('Windows hook'); } });
  const config = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8');
  const [before, win] = config.split(/^win:$/m);
  assert.match(before, /JuggleWork Computer Use\.app/);
  assert.doesNotMatch(before, /handsfree\/|windows-mcp|node\.exe/);
  assert.match(win, /handsfree\/\$\{arch\}/);
  assert.doesNotMatch(win, /JWChecklist|JWRequest|Computer Use\.app/);
});

test('reject cross-platform payloads, probes and extra files', () => {
  const mac = ['Contents/Resources/helpers/JuggleWork Computer Use.app/Contents/MacOS/ComputerUse'];
  const win = ['node.exe', 'native/Windows/JuggleWork.ComputerUse.Windows.exe', 'src/windows-mcp.mjs',
    'bin/jugglework-handsfree-computer-use.mjs'].map(path => 'resources/handsfree/' + path);
  inventory('darwin', mac); inventory('win32', win);
  for (const platform of ['darwin', 'win32']) assert.throws(() => inventory(platform, [...win, ...mac]));
  for (const extra of ['JWChecklist.exe', 'JWRequest.EXE', 'resources/handsfree/debug.exe', 'JWRequest.exe.',
    'resources /handsfree/debug.exe', 'resources//handsfree/debug.exe', 'extra/jugglework-handsfree-computer-use.mjs']) {
    assert.throws(() => inventory('win32', [...win, extra]));
  }
  assert.throws(() => checkProduction(Buffer.from('notepad-roundtrip', 'utf16le'), ''), /Host/);
  assert.throws(() => checkProduction(Buffer.alloc(0), 'cua_verify_capture'), /MCP/);
});

const record = (keys, value = '通过') => Object.fromEntries(keys.split(' ').map(key => [key, value]));
const duration = 48 * 3600000;
function evidence() {
  const matrix = () => record('physical win11 cleanInstall upgrade disable restart rollback uninstall dpi100 dpi125 dpi150 dpi200 mixedDpi crossScreen integrity signature noFixtures selfContained update protocol signedPath capabilityIsolation');
  const sample = () => ({ eligible: 40, success: 38, failure: 1, unknown: 1, refused: 3, cancelled: 1, negative: 4, released: 41, grants: 41, crashes: 0 });
  return {
    candidate: 'v1.2.3+4', lockedAtMs: 1000, stage: 'general',
    incidents: record('unauthorized wrongTarget replay falseSuccess residualGrant dataLeak signatureFailure macRegression', 0),
    checks: record('section5 section9 unsupported permissionReview privacy faultInjection separatedEvidence sharedReview T1 T2 T3 T4 T5 T6 T7 T8 optIn windowsOnly failClosed stop revoke signedRollback macUnaffected verifiedScopeOnly independentActionDisable independentRememberDisable browserUnaffected'),
    baseline: { version: '1.2.2', build: '3', architectures: ['arm64'] },
    mac: { arm64: { checks: record('M1 M2 M3 M4 M5 browser'), consecutive: 3 } },
    windows: { arm64: matrix(), x64: matrix() },
    batches: ['pilot', 'expand'].map((stage, i) => ({ stage, startMs: 1000 + i * duration,
      endMs: 1000 + (i + 1) * duration, arm64: sample(), x64: sample() })),
    approvals: {
      signedAtMs: 1000 + 2 * duration,
      reviewers: { release: 'R1', security: 'R2', windows: 'R3', mac: 'R4' },
      checks: record('release security windows mac publicMatrix permissions revocation emergencyStop screenshots limitations troubleshooting browserBoundary'),
    },
  };
}

test('stage-specific thresholds and signoffs', () => {
  const report = evidence();
  verifyRollout(report, report.candidate, 'general');
  report.stage = 'expand'; report.approvals = null;
  report.batches.pop();
  verifyRollout(report, report.candidate, 'expand');
  report.batches = [];
  assert.throws(() => verifyRollout(report, report.candidate, 'expand'));
  report.stage = 'pilot';
  verifyRollout(report, report.candidate, 'pilot');
});

test('missing Mac evidence, sample pooling, unknown exclusion and rollback triggers block', () => {
  for (const mutate of [
    r => r.baseline.architectures.push('x64'), r => r.mac.arm64.consecutive--,
    r => r.mac.arm64.checks.M1 = '未验证', r => r.windows.x64.dpi125 = '不在声明范围',
    r => r.batches[0].endMs--, r => r.batches[0].x64.unknown++,
    r => Object.assign(r.batches[0].x64, { success: 37, unknown: 2 }),
    r => Object.assign(r.batches[0].arm64, { success: 29, eligible: 29, failure: 0, unknown: 0 }),
    r => r.batches[0].arm64.released--, r => r.batches.push(r.batches[0]),
    r => r.incidents.replay++, r => r.incidents.macRegression++, r => r.token = 'test',
    r => r.approvals.checks.security = '未验证', r => r.candidate = 'other',
  ]) {
    const report = evidence(); mutate(report);
    assert.throws(() => verifyRollout(report, 'v1.2.3+4', 'general'), String(mutate));
  }
});

test('block stale observations, skipped stages, and premature or reused signoff', () => {
  for (const mutate of [
    r => r.lockedAtMs++, r => r.batches.pop(), r => r.batches[0].stage = 'expand',
    r => r.batches[1].stage = 'pilot', r => r.batches[1].arm64.unknown++,
    r => r.approvals.signedAtMs--, r => r.approvals.signedAtMs++,
    r => r.approvals.reviewers.security = 'r1', r => delete r.approvals.reviewers.mac,
    ...['permissionReview', 'verifiedScopeOnly', 'independentActionDisable', 'independentRememberDisable',
      'browserUnaffected'].map(key => r => r.checks[key] = '未验证'),
  ]) {
    const report = evidence(); mutate(report);
    assert.throws(() => verifyRollout(report, report.candidate, 'general', 1000 + 2 * duration), String(mutate));
  }
});

test('all emergency triggers block; simultaneous incidents retain Mac rollback instructions', () => {
  const report = evidence();
  for (const key of Object.keys(report.incidents)) {
    report.incidents[key] = 1;
    assert.throws(() => verifyRollout(report, report.candidate, 'general'), /撤销授权.*重新签核/);
    report.incidents[key] = 0;
  }
  report.incidents.replay = report.incidents.macRegression = 1;
  assert.throws(() => verifyRollout(report, report.candidate, 'general'), /阻断共享版本/);
});
