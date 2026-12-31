#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import {
  DEFAULT_BUCKET,
  LEGACY_BUCKET,
  usesNewReleaseOrigin,
  assertPlatform,
  assertReleaseVersion,
  assertWindowsReleaseVersion,
  normalizeReleaseArchitectures,
} from "./constants.mjs";
import {
  appendAuditRecord,
  assertCanary,
  assertEvidenceMatchesPlan,
  assertLocalVerification,
  assertNoSecrets,
  assertRecordedPromotion,
  createEvidence,
  replaceEvidence,
  withEvidenceResults,
  windowsPreCanaryException,
  writeEvidence,
} from "./evidence.mjs";
import { createReleasePlan, printablePlan } from "./plan.mjs";
import { createQshellAdapter } from "./qshell.mjs";
import { promoteChannel, recoverPromotionLock, uploadVersion, verifyCdn } from "./workflow.mjs";
import { assertStandingPolicy } from "./standing-policy.mjs";
import { assertBootstrap, BOOTSTRAP, WINDOWS_BOOTSTRAP, WINDOWS_1246_BOOTSTRAP } from "./bootstrap.mjs";

const COMMANDS = new Set([
  "plan",
  "build",
  "verify-local",
  "upload-version",
  "verify-cdn",
  "promote-channel",
  "verify-only",
  "resume",
  "recover-lock",
]);
const OPTIONS = new Set([
  "version", "channel", "platform", "arch", "dist", "evidence", "bucket", "releaseDate", "actor", "reason",
  "audit", "commit", "localVerification", "canary", "notarizationExceptionReason", "preCanaryExceptionReason", "cacheExceptionReason", "metadataExceptionReason",
  "standingPolicy", "expectedPreviousChannelDigest", "bootstrap",
]);

export function parseArguments(argv) {
  const [command, ...allTokens] = argv;
  if (!COMMANDS.has(command)) throw new Error(`Unknown command: ${command || "<missing>"}`);
  const separator = allTokens.indexOf("--");
  const tokens = separator === -1 ? allTokens : allTokens.slice(0, separator);
  const commandArgv = separator === -1 ? [] : allTokens.slice(separator + 1);
  if (separator !== -1 && command !== "build") throw new Error("Only build accepts a command after --");
  const options = { dryRun: false };
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (!token.startsWith("--")) throw new Error(`Unexpected argument: ${token}`);
    const [rawName, inline] = token.slice(2).split("=", 2);
    const name = rawName.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    if (!OPTIONS.has(name)) throw new Error(`Unknown option: --${rawName}`);
    const value = inline ?? tokens[++index];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for --${rawName}`);
    if (Object.hasOwn(options, name)) throw new Error(`Duplicate option: --${rawName}`);
    options[name] = value;
  }
  for (const name of ["version", "channel", "platform", "arch", "dist", "evidence"]) {
    if (!options[name]) throw new Error(`Missing required --${name}`);
  }
  const architectures = options.arch.split(",").map((value) => value.trim()).filter(Boolean);
  assertReleaseVersion(options.version, options.channel);
  assertPlatform(options.platform);
  if (options.platform === "windows") assertWindowsReleaseVersion(options.version);
  options.architectures = normalizeReleaseArchitectures(architectures, options.platform);
  if (options.platform === "windows" && options.preCanaryExceptionReason !== undefined) {
    if (command !== "promote-channel") throw new Error("The Windows pre-canary exception is only accepted by promote-channel");
    options.preCanaryExceptionReason = windowsPreCanaryException(options, options.preCanaryExceptionReason).reason;
  }
  if (options.standingPolicy) assertStandingPolicy(options, options);
  const migrated = usesNewReleaseOrigin(options);
  const bucket = migrated ? DEFAULT_BUCKET : LEGACY_BUCKET;
  if (options.bucket !== undefined && options.bucket !== bucket) throw new Error("Bucket does not match the release route");
  if (options.bootstrap !== undefined) {
    if (command !== "promote-channel") throw new Error("Bootstrap is only accepted by promote-channel");
    assertBootstrap(options, { ...options, bucket });
  }
  if (command === "build" && commandArgv.length === 0) throw new Error("build requires a command argv after --");
  if (command === "recover-lock" && (!options.audit || !options.reason)) {
    throw new Error("recover-lock requires --reason TEXT and --audit PATH");
  }
  if (command === "verify-local" && (!options.commit || !options.localVerification)) {
    throw new Error("verify-local requires --commit and --local-verification PATH");
  }
  return { command, commandArgv, options };
}

async function loadJson(filePath, label, read = readFile) {
  try {
    return assertNoSecrets(JSON.parse(await read(filePath, "utf8")));
  } catch (error) {
    throw new Error(`Unable to read ${label} ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function loadEvidence(filePath, read) {
  return loadJson(filePath, "release evidence", read);
}

function executeArgv(argv) {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), { shell: false, stdio: "inherit" });
    child.on("error", reject);
    child.on("close", (status, signal) => {
      if (status === 0) resolve({ status: 0 });
      else reject(new Error(`Build command failed with ${signal ? `signal ${signal}` : `status ${status}`}`));
    });
  });
}

export async function runCli(argv, {
  run,
  execute = executeArgv,
  fetchImpl,
  read = readFile,
  output = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`),
  qiniu: injectedQiniu,
  refresh,
  readBack,
  writeNewEvidence = writeEvidence,
  updateEvidence = replaceEvidence,
  appendAudit = appendAuditRecord,
  now = () => new Date(),
} = {}) {
  const { command, commandArgv, options } = parseArguments(argv);
  if (command === "build") {
    const result = options.dryRun
      ? { ok: true, command, dryRun: true, executable: commandArgv[0], argumentCount: commandArgv.length - 1, executed: false }
      : { ok: true, command, dryRun: false, ...(await execute(commandArgv)), executed: true };
    output(result);
    return result;
  }
  const migrated = usesNewReleaseOrigin(options);
  if (!migrated && !options.dryRun && ["upload-version", "resume", "promote-channel", "recover-lock"].includes(command)) {
    throw new Error("Legacy release route is read-only; migrate this target before publishing");
  }
  const qiniu = injectedQiniu ?? createQshellAdapter({ bucket: migrated ? DEFAULT_BUCKET : LEGACY_BUCKET, run });
  if (command === "recover-lock") {
    const result = await recoverPromotionLock({
      channel: options.channel,
      platform: options.platform,
      qiniu,
      reason: options.reason,
      actor: options.actor,
      dryRun: options.dryRun,
      now,
      onAudit: (record) => appendAudit(options.audit, record),
    });
    output({ ...result, auditPath: options.audit });
    return result;
  }
  const plan = await createReleasePlan({
    version: options.version,
    channel: options.channel,
    platform: options.platform,
    architectures: options.architectures,
    dist: options.dist,
    releaseDate: options.releaseDate,
    persistManifest: command === "plan" && !options.dryRun,
  });
  if (command === "plan") {
    const result = { ok: true, command, dryRun: options.dryRun, evidencePath: options.evidence, plan: printablePlan(plan) };
    output(result);
    return result;
  }
  if (command === "verify-local") {
    const localVerification = assertLocalVerification(plan, await loadJson(options.localVerification, "local verification", read), { stable: false });
    const canary = options.canary ? assertCanary(plan, await loadJson(options.canary, "canary verification", read)) : null;
    const evidence = createEvidence({ plan, commit: options.commit, localVerification, canary, timestamps: { createdAt: now().toISOString() } });
    if (!options.dryRun) await writeNewEvidence(options.evidence, evidence);
    const result = { ok: true, command, dryRun: options.dryRun, evidencePath: options.evidence, plan: printablePlan(plan), evidence };
    output(result);
    return result;
  }
  if (command === "upload-version" || command === "resume") {
    const evidence = (plan.platform === "windows" || (migrated && !options.dryRun)) ? await loadEvidence(options.evidence, read) : null;
    if (evidence) {
      assertEvidenceMatchesPlan(plan, evidence);
      assertLocalVerification(plan, evidence.localVerification, { stable: migrated });
    }
    const checks = await uploadVersion(plan, { qiniu, evidence, resume: command === "resume", dryRun: options.dryRun });
    if (!options.dryRun) {
      const persistedEvidence = evidence ?? await loadEvidence(options.evidence, read);
      assertEvidenceMatchesPlan(plan, persistedEvidence);
      await updateEvidence(options.evidence, withEvidenceResults(persistedEvidence, {
        workflow: { immutable: { status: "verified", qiniuChecks: checks, verifiedAt: now().toISOString() } },
      }, now().toISOString()));
    }
    output(checks);
    return checks;
  }
  if (command === "verify-cdn" || command === "verify-only") {
    const result = await verifyCdn(plan, { qiniu, fetchImpl });
    if (!options.dryRun) {
      const evidence = await loadEvidence(options.evidence, read);
      assertEvidenceMatchesPlan(plan, evidence);
      const canary = options.canary ? assertCanary(plan, await loadJson(options.canary, "canary verification", read)) : evidence.canary;
      await updateEvidence(options.evidence, withEvidenceResults(evidence, {
        canary,
        workflow: { cdn: { status: "verified", ...result, verifiedAt: now().toISOString() } },
      }, now().toISOString()));
    }
    output(result);
    return result;
  }
  const evidence = await loadEvidence(options.evidence, read);
  if (command === "promote-channel") {
    if (options.canary) {
      if (plan.platform === "windows" && options.preCanaryExceptionReason && evidence.canary != null) assertCanary(plan, evidence.canary);
      evidence.canary = assertCanary(plan, await loadJson(options.canary, "canary verification", read));
    }
    const result = await promoteChannel(plan, evidence, {
      qiniu,
      refresh: refresh ?? qiniu.refresh?.bind(qiniu),
      readBack,
      fetchImpl,
      dryRun: options.dryRun,
      actor: options.actor,
      notarizationExceptionReason: options.notarizationExceptionReason,
      preCanaryExceptionReason: options.preCanaryExceptionReason,
      cacheExceptionReason: options.cacheExceptionReason,
      metadataExceptionReason: options.metadataExceptionReason,
      standingPolicy: options.standingPolicy,
      expectedPreviousChannelDigest: options.expectedPreviousChannelDigest,
      bootstrap: options.bootstrap,
      now,
      onPromotionVerified: options.dryRun ? undefined : async (verified) => {
        const persisted = withEvidenceResults(evidence, {
          ...(verified.releasePolicy ? { releasePolicy: verified.releasePolicy } : {}),
          workflow: { ...verified.workflow, promotion: {
            status: "verified",
            channelKey: verified.channelKey,
            cacheControl: verified.cacheControl,
            readBack: verified.readBack,
            notarizationException: verified.notarizationException,
            preCanaryException: verified.preCanaryException,
            cacheException: verified.cacheException,
            metadataException: verified.metadataException,
            channelObject: verified.channelObject,
            ...(migrated ? { lockKey: verified.lockKey, lock: verified.lock } : {}),
            ...(verified.bootstrap ? { bootstrap: verified.bootstrap } : {}),
            ...(verified.mutableCdn ? { mutableCdn: verified.mutableCdn } : {}),
            ...(verified.immutableReadBack ? { immutableReadBack: verified.immutableReadBack } : {}),
            ...(verified.releasePolicy ? { observedMutableCacheControl: verified.observedMutableCacheControl, olderVersionCacheRisk: verified.olderVersionCacheRisk } : {}),
            promotedAt: now().toISOString(),
          } },
        }, now().toISOString());
        const recordedOptions = { expectedBootstrap: options.bootstrap,
          ...(plan.platform === "windows" ? { expectedWindowsCanaryException: verified.preCanaryException } : {}) };
        assertRecordedPromotion(plan, persisted, recordedOptions);
        await updateEvidence(options.evidence, persisted);
        assertRecordedPromotion(plan, await loadEvidence(options.evidence, read), recordedOptions);
      },
    });
    output(result);
    return result;
  }
  throw new Error(`Unhandled command: ${command}`);
}

export function usage() {
  const bootstrapUsage = `Manual-transition bootstrap: promote-channel --bootstrap ${BOOTSTRAP} (macOS standing policy and its two reasons still required), ${WINDOWS_BOOTSTRAP}, or ${WINDOWS_1246_BOOTSTRAP} (local first publication of the exact Windows Stable version named by the mode). Windows bootstrap requires arm64,x64 and trusted verification. All bootstrap modes require the jugglework bucket and verified absence, and are mutually exclusive with --expected-previous-channel-digest. Without bootstrap, Windows Stable >=1.2.46 requires an approved predecessor digest. Legacy release routes are read-only.\n\n`;
  const windowsUsage = "Windows Stable >=1.2.46: promote-channel --pre-canary-exception-reason TEXT (at least 20 trimmed characters) waives only an absent aggregate canary, including for the exact 1.2.46 bootstrap. Failed or mismatched evidence is rejected. Without the exception, both physical native canaries are required. Signing, locks, bootstrap absence or predecessor checks, Cache-Control, CDN refresh and public read-back remain required.\n\n";
  const standingUsage = "Standing policy is opt-in per release: --standing-policy stable-mac-arm64-standing-policy --pre-canary-exception-reason TEXT --metadata-exception-reason TEXT --expected-previous-channel-digest SHA256. Only exact stable/mac/arm64 >=1.2.35, including 1.2.36, is eligible; two independent trimmed reasons >=20 characters are required. Canary is waived only when absent; supplied failed/mismatched evidence is rejected. Only mutable Cache-Control mutation/validation is skipped; notarization, lock/predecessor/race/size/ETag, immutable/full public digests, CDN refresh and public read-back remain required.\n\n";
  return bootstrapUsage + windowsUsage + standingUsage + historicalUsage().replace("Future 1.2.35 is not authorized", "Without explicit standing policy, 1.2.35 and later are not authorized by historical scopes");
}

function historicalUsage() {
  return `Usage: node cli.mjs <command> --version VERSION --channel stable|alpha --platform mac|windows --arch ARCH[,ARCH] --dist PATH --evidence PATH [options] [-- argv...]\n\nmac architectures: arm64, x64, universal (universal must be used alone). windows architectures: exactly arm64,x64; input order is normalized and VERSION must be greater than 1.2.17. Stable requires X.Y.Z; alpha also accepts SemVer prereleases. build executes argv after -- without a shell. Windows immutable upload requires persisted, passed local-verification evidence. recover-lock additionally requires --reason TEXT and --audit PATH and recovers only the selected --platform lock. Audited Apple pre-canary exceptions include stable macOS arm64 1.2.22 through 1.2.34 via --pre-canary-exception-reason TEXT. The cache exception is restricted to stable macOS arm64 1.2.23 through 1.2.26 and skips Cache-Control, CDN refresh, and public Stable-manifest convergence validation. Exact stable macOS arm64 1.2.27, 1.2.28, 1.2.29, 1.2.30, 1.2.31, 1.2.32, 1.2.33, or 1.2.34 accepts --metadata-exception-reason TEXT to skip only Qiniu Cache-Control metadata change/verification; CDN refresh and public Stable digest/size read-back remain required. Exceptions require separate audited reasons of at least 20 trimmed characters each; signing and notarization remain mandatory. Exact stable macOS arm64 1.2.31 allows independent pre-canary and metadata-only exceptions scoped to stable-1.2.31-only, never notarization or broader cache exceptions. Exact stable macOS arm64 1.2.32 allows independent pre-canary and metadata-only exceptions scoped to stable-1.2.32-only, never notarization or broader cache exceptions. Exact stable macOS arm64 1.2.33 allows independent pre-canary and metadata-only exceptions scoped to stable-1.2.33-only, never notarization or broader cache exceptions. Exact stable macOS arm64 1.2.34 allows independent pre-canary and metadata-only exceptions scoped to stable-1.2.34-only, never notarization or broader cache exceptions. Without --pre-canary-exception-reason TEXT a real matching local upgrade canary is required; an explicitly failed or mismatched canary is never bypassed. Future 1.2.35 is not authorized for any exception.\nCommands: plan, build, verify-local, upload-version, verify-cdn, promote-channel, verify-only, resume, recover-lock\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${usage()}`);
    process.exitCode = 1;
  }
}
