// node verify-handsfree-rollout.mjs evidence.json <candidate> pilot|expand|general
// Summary only. The signed-off evidence stays with its reviewers, not in CI logs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const architectures = ['arm64', 'x64'];
const incidents = 'unauthorized wrongTarget replay falseSuccess residualGrant dataLeak signatureFailure macRegression';
const counts = 'eligible success failure unknown refused cancelled negative released grants crashes';

function fields(record, names) {
  assert(record && typeof record === 'object' && !Array.isArray(record), 'missing record');
  const keys = names.split(' ');
  assert(Object.keys(record).length === keys.length && keys.every(k => Object.hasOwn(record, k)), 'invalid evidence fields');
  return keys;
}

function passed(record, names) {
  for (const key of fields(record, names)) assert(record[key] === '通过', `${key} 未通过`);
}

function identifier(value) {
  assert(typeof value === 'string' && /^[\w.+-]{1,100}$/.test(value), 'missing identifier');
}

function sample(row) {
  for (const k of fields(row, counts)) assert(Number.isSafeInteger(row[k]) && row[k] >= 0, 'invalid count');
  // Negative cases, refusals and active cancellations are outside the planned denominator.
  assert(row.eligible === row.success + row.failure + row.unknown, 'inconsistent denominator');
  assert(row.eligible >= 30 && BigInt(row.success) * 100n >= BigInt(row.eligible) * 95n, 'insufficient sample or success rate');
  assert(row.grants >= row.eligible && row.released === row.grants, 'unreleased grants');
}

export function verifyRollout(report, candidate, stage, now = Date.now()) {
  identifier(candidate);
  assert(['pilot', 'expand', 'general'].includes(stage), 'invalid stage');
  fields(report, 'candidate lockedAtMs stage incidents checks baseline mac windows batches approvals');
  assert(report.candidate === candidate && report.stage === stage, 'candidate/stage mismatch');
  assert(Number.isSafeInteger(report.lockedAtMs) && report.lockedAtMs > 0 && report.lockedAtMs <= now, 'invalid candidate lock');
  if (report.incidents?.macRegression > 0) {
    assert.fail('阻断共享版本并回退，停用 Windows 并撤销授权；复验受影响矩阵并重新签核');
  }
  for (const key of fields(report.incidents, incidents)) {
    assert(report.incidents[key] === 0, '停止扩量、停用 Windows 并撤销授权；复验受影响矩阵并重新签核');
  }
  passed(report.checks, 'section5 section9 unsupported permissionReview privacy faultInjection separatedEvidence sharedReview T1 T2 T3 T4 T5 T6 T7 T8 optIn windowsOnly failClosed stop revoke signedRollback macUnaffected verifiedScopeOnly independentActionDisable independentRememberDisable browserUnaffected');
  fields(report.baseline, 'version build architectures');
  identifier(report.baseline.version);
  identifier(report.baseline.build);
  const supported = report.baseline.architectures;
  assert(Array.isArray(supported) && supported.length && supported.every(a => architectures.includes(a)) && new Set(supported).size === supported.length);
  fields(report.mac, supported.join(' '));
  for (const arch of supported) {
    const row = report.mac[arch];
    fields(row, 'checks consecutive');
    passed(row.checks, 'M1 M2 M3 M4 M5 browser');
    assert(Number.isSafeInteger(row.consecutive) && row.consecutive >= 3, 'M4 repetitions');
  }
  fields(report.windows, 'arm64 x64');
  for (const arch of architectures) {
    passed(report.windows[arch], 'physical win11 cleanInstall upgrade disable restart rollback uninstall dpi100 dpi125 dpi150 dpi200 mixedDpi crossScreen integrity signature noFixtures selfContained update protocol signedPath capabilityIsolation');
  }
  assert(Array.isArray(report.batches) && (stage === 'pilot' ? !report.batches.length : report.batches.length > 0), 'invalid batches');
  let previousEnd = report.lockedAtMs;
  for (const batch of report.batches) {
    fields(batch, 'stage startMs endMs arm64 x64');
    assert(batch.stage === (previousEnd === report.lockedAtMs ? 'pilot' : 'expand'), 'invalid rollout sequence');
    const { startMs, endMs } = batch;
    assert(Number.isSafeInteger(startMs) && Number.isSafeInteger(endMs) && startMs >= previousEnd && endMs <= now && endMs - startMs >= 48 * 3600000, 'invalid observation window');
    previousEnd = endMs;
    for (const arch of architectures) sample(batch[arch]);
  }
  if (stage === 'general') {
    assert(report.batches.length >= 2, 'missing expanded observation');
    fields(report.approvals, 'reviewers checks signedAtMs');
    const { reviewers, checks, signedAtMs } = report.approvals;
    assert(Number.isSafeInteger(signedAtMs) && signedAtMs >= previousEnd && signedAtMs <= now, 'invalid signoff time');
    passed(checks, 'release security windows mac publicMatrix permissions revocation emergencyStop screenshots limitations troubleshooting browserBoundary');
    // Opaque reviewer references only; identity and authority remain external.
    const refs = fields(reviewers, 'release security windows mac').map(role => {
      identifier(reviewers[role]);
      return reviewers[role].toLowerCase();
    });
    assert(new Set(refs).size === refs.length, 'independent signoffs required');
  } else assert(report.approvals === null, 'unexpected approvals');
}

if (import.meta.main) {
  const [file, candidate, stage] = process.argv.slice(2);
  try {
    verifyRollout(JSON.parse(readFileSync(file, 'utf8')), candidate, stage);
    console.log('灰度证据摘要校验通过');
  } catch (error) {
    console.error(error instanceof assert.AssertionError ? error.message : '证据缺失或格式错误');
    process.exitCode = 1;
  }
}
