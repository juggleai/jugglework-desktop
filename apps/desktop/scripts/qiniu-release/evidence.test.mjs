import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  CANARY_SCHEMA,
  EVIDENCE_SCHEMA,
  EXPECTED_BUNDLE_ID,
  EXPECTED_TEAM_ID,
  LOCAL_VERIFICATION_SCHEMA,
  WINDOWS_CANARY_SCHEMA,
  WINDOWS_LOCAL_VERIFICATION_SCHEMA,
  assertCanary,
  assertLocalVerification,
  assertNoSecrets,
  assertPromotionEvidence,
  assertRecordedPromotion,
  createEvidence,
  redactSecrets,
  secretPaths,
  withEvidenceResults,
} from "./evidence.mjs";
import { metadataForBuffer } from "./metadata.mjs";
import { CDN_ORIGIN, RELEASE_CDN_ORIGIN, usesNewReleaseOrigin } from "./constants.mjs";
import { WINDOWS_BOOTSTRAP, WINDOWS_1246_BOOTSTRAP } from "./bootstrap.mjs";
import { runCli } from "./cli.mjs";
import { createReleasePlan } from "./plan.mjs";
import { promoteChannel } from "./workflow.mjs";

function plan(version = "1.2.15", channel = "stable") {
  const artifact = { name: "app.zip", key: `jugglework/releases/v${version}/mac/arm64/app.zip`, url: `https://downloads.jugglechat.cn/jugglework/releases/v${version}/mac/arm64/app.zip`, mime: "application/zip", ...metadataForBuffer("zip", "app.zip") };
  const manifest = { key: `jugglework/releases/v${version}/mac/latest-mac.yml`, url: `https://downloads.jugglechat.cn/jugglework/releases/v${version}/mac/latest-mac.yml`, mime: "text/yaml", ...metadataForBuffer(`version: ${version}\n`, "latest.yml") };
  return { version, channel, platform: "mac", architectures: ["arm64"], objects: [artifact], manifest };
}

function localVerification(releasePlan = plan(), overrides = {}) {
  return {
    schema: LOCAL_VERIFICATION_SCHEMA,
    schemaVersion: 1,
    producer: "verify-packaged-macos",
    version: releasePlan.version,
    platform: "mac",
    architectures: releasePlan.architectures,
    verifiedAt: "2026-09-08T00:00:00.000Z",
    releaseState: "release",
    credentialState: "available",
    identity: { bundleIdentifier: EXPECTED_BUNDLE_ID, teamIdentifier: EXPECTED_TEAM_ID },
    codesign: { status: "accepted", deep: true, strict: true },
    hardenedRuntime: { status: "enabled" },
    notarization: { status: "accepted", submissionId: "submission-id" },
    staple: { status: "validated" },
    gatekeeper: { status: "accepted" },
    dmg: {
      signature: { status: "accepted", teamIdentifier: EXPECTED_TEAM_ID },
      notarization: { status: "accepted", submissionId: "dmg-submission-id" },
      staple: { status: "validated" },
      gatekeeper: { status: "accepted" },
      image: { status: "verified" },
    },
    artifacts: releasePlan.objects.map((object) => ({
      name: object.name,
      size: object.size,
      sha256: object.sha256,
      sha512: object.sha512,
      etag: object.etag,
    })),
    manifest: {
      name: "latest-mac.yml",
      size: releasePlan.manifest.size,
      sha256: releasePlan.manifest.sha256,
      sha512: releasePlan.manifest.sha512,
      etag: releasePlan.manifest.etag,
    },
    ...overrides,
  };
}

function canary(releasePlan = plan()) {
  return {
    schema: CANARY_SCHEMA,
    schemaVersion: 1,
    producer: "jugglework-macos-update-canary",
    result: "passed",
    channel: releasePlan.channel,
    sourceVersion: "1.2.14",
    targetVersion: releasePlan.version,
    feedUrl: releasePlan.manifest.url,
    architectures: ["arm64"],
    manifestSha256: releasePlan.manifest.sha256,
    runId: "canary-123",
    verifiedAt: "2026-09-08T01:00:00.000Z",
    checks: {
      cleanClient: "passed", updateDiscovered: "passed", download: "passed", install: "passed", restart: "passed",
      installedVersion: releasePlan.version, userData: "preserved", workspaceAccess: "preserved", permissions: "preserved",
    },
    network: { manifestOrigin: "https://downloads.jugglechat.cn", artifactOrigin: "https://downloads.jugglechat.cn" },
  };
}

function promotionEvidence(releasePlan = plan()) {
  const checks = [...releasePlan.objects, releasePlan.manifest].map((item) => ({ key: item.key, size: item.size, etag: item.etag }));
  const cdnChecks = [...releasePlan.objects, releasePlan.manifest].map((item) => ({
    key: item.key, url: item.url, https: true, range: true, mime: item.mime, contentLength: item.size,
    size: item.size, sha256: item.sha256, sha512: item.sha512,
  }));
  return withEvidenceResults(createEvidence({ plan: releasePlan, commit: "abc123", localVerification: localVerification(releasePlan), canary: canary(releasePlan), timestamps: { createdAt: "2026-09-08T00:00:00.000Z" } }), {
    workflow: {
      immutable: { status: "verified", verifiedAt: "2026-09-08T02:00:00.000Z", qiniuChecks: checks },
      cdn: { status: "verified", verifiedAt: "2026-09-08T03:00:00.000Z", qiniuChecks: checks, cdnChecks },
    },
  }, "2026-09-08T03:00:00.000Z");
}

function windowsPlan(version = "1.2.18") {
  const origin = usesNewReleaseOrigin({ version, channel: "stable", platform: "windows", architectures: ["arm64", "x64"] }) ? RELEASE_CDN_ORIGIN : CDN_ORIGIN;
  const objects = ["arm64", "x64"].flatMap((arch) => ["exe", "exe.blockmap"].map((type) => {
    const name = `jugglework-win-${arch}-${version}.${type}`;
    const key = `jugglework/releases/v${version}/windows/${arch}/${name}`;
    return { arch, type, name, key, url: `${origin}/${key}`, mime: type === "exe" ? "application/vnd.microsoft.portable-executable" : "application/octet-stream", ...metadataForBuffer(`${arch}-${type}`, name) };
  }));
  const manifest = { key: `jugglework/releases/v${version}/windows/latest.yml`, url: `${origin}/jugglework/releases/v${version}/windows/latest.yml`, content: `version: ${version}\n`, mime: "text/yaml", ...metadataForBuffer(`version: ${version}\n`, "latest.yml") };
  const key = "jugglework/releases/stable/windows/latest.yml";
  return { version, channel: "stable", platform: "windows", architectures: ["arm64", "x64"], origin, objects, manifest, channelManifest: { key, url: `${origin}/${key}` } };
}

function windowsLocalVerification(releasePlan = windowsPlan()) {
  const approvedPublishers = ["CN=Fixture Publisher, O=Test Only, C=US"];
  const signerCertificate = {
    subject: approvedPublishers[0],
    issuer: "CN=Fixture Issuing CA",
    serialNumber: "0102030405",
    sha256Thumbprint: "A".repeat(64),
    notBefore: "2026-01-01T00:00:00.000Z",
    notAfter: "2027-01-01T00:00:00.000Z",
  };
  return {
    schema: WINDOWS_LOCAL_VERIFICATION_SCHEMA,
    schemaVersion: 1,
    producer: "verify-packaged-windows",
    result: "passed",
    releaseState: "release",
    version: releasePlan.version,
    platform: "windows",
    architectures: releasePlan.architectures,
    approvedPublishers,
    verifiedAt: "2026-09-08T00:00:00.000Z",
    packagedUpdater: {
      provider: "generic",
      feedUrl: `${releasePlan.origin ?? CDN_ORIGIN}/jugglework/releases/stable/windows`,
      publisherNames: approvedPublishers,
    },
    artifacts: releasePlan.objects.map((object) => ({
      name: object.name, arch: object.arch, type: object.type, size: object.size, sha256: object.sha256, sha512: object.sha512, etag: object.etag,
      ...(object.type === "exe" ? {
        peArchitecture: object.arch,
        ...(object.arch === "arm64" ? {
          nsisPayload: { status: "verified", machine: "0xaa64", executableSha256: object.sha256 },
        } : {}),
        authenticode: {
          status: "valid",
          digestAlgorithm: "SHA256",
          publisher: approvedPublishers[0],
          signerCertificate: { ...signerCertificate },
          timestamp: { status: "trusted", authority: "Trusted TSA", signedAt: "2026-09-08T00:00:00.000Z" },
        },
      } : {
        postSign: {
          status: "verified",
          executableName: releasePlan.objects.find((candidate) => candidate.arch === object.arch && candidate.type === "exe").name,
          executableSha256: releasePlan.objects.find((candidate) => candidate.arch === object.arch && candidate.type === "exe").sha256,
        },
      }),
    })),
    manifest: { size: releasePlan.manifest.size, sha256: releasePlan.manifest.sha256, sha512: releasePlan.manifest.sha512, etag: releasePlan.manifest.etag },
  };
}

function windowsCanary(releasePlan = windowsPlan()) {
  return {
    schema: WINDOWS_CANARY_SCHEMA,
    schemaVersion: 1,
    producer: "jugglework-windows-update-canary",
    result: "passed",
    channel: releasePlan.channel,
    targetVersion: releasePlan.version,
    feedUrl: releasePlan.manifest.url,
    architectures: releasePlan.architectures,
    manifestSha256: releasePlan.manifest.sha256,
    verifiedAt: "2026-09-08T01:00:00.000Z",
    runs: releasePlan.architectures.map((arch) => {
      const executable = releasePlan.objects.find((object) => object.arch === arch && object.type === "exe");
      return {
        arch, result: "passed", runId: `run-${arch}`, sourceVersion: "1.2.17", targetVersion: releasePlan.version,
        machineKind: "physical", nativeArchitecture: arch, emulated: false, machineId: `machine-${arch}`,
        artifactName: executable.name, artifactSha256: executable.sha256, verifiedAt: "2026-09-08T01:00:00.000Z",
        checks: { cleanClient: "passed", updateDiscovered: "passed", download: "passed", install: "passed", restart: "passed", installedVersion: releasePlan.version, userData: "preserved", workspaceAccess: "preserved", permissions: "preserved", publisherIdentity: "passed" },
        network: { manifestOrigin: releasePlan.origin ?? CDN_ORIGIN, artifactOrigin: releasePlan.origin ?? CDN_ORIGIN },
      };
    }),
  };
}

function windowsPromotionEvidence(releasePlan = windowsPlan()) {
  const qiniuChecks = [...releasePlan.objects, releasePlan.manifest].map((item) => ({ key: item.key, size: item.size, etag: item.etag }));
  const cdnChecks = [...releasePlan.objects, releasePlan.manifest].map((item) => ({
    key: item.key, url: item.url, https: true, range: true, mime: item.mime, contentLength: item.size,
    size: item.size, sha256: item.sha256, sha512: item.sha512,
  }));
  return withEvidenceResults(createEvidence({
    plan: releasePlan,
    commit: "abc123",
    localVerification: windowsLocalVerification(releasePlan),
    canary: windowsCanary(releasePlan),
    timestamps: { createdAt: "2026-09-08T00:00:00.000Z" },
  }), {
    workflow: {
      immutable: { status: "verified", verifiedAt: "2026-09-08T02:00:00.000Z", qiniuChecks },
      cdn: { status: "verified", verifiedAt: "2026-09-08T03:00:00.000Z", qiniuChecks, cdnChecks },
    },
  }, "2026-09-08T03:00:00.000Z");
}

const windowsWaiverReason = "Operator approved skipping only the absent Windows aggregate canary";

test("Windows canary exception cannot waive failed, partial, or mismatched evidence", async () => {
  const plan = windowsPlan("1.2.47");
  const options = { preCanaryExceptionReason: windowsWaiverReason, expectedPreviousChannelDigest: "a".repeat(64),
    dryRun: true, qiniu: { setCacheControl() {} }, refresh() {} };
  const evidence = windowsPromotionEvidence(plan);
  const passing = await promoteChannel(plan, evidence, options);
  assert.equal(passing.preCanaryException, undefined);
  for (const mutate of [
    (e) => { e.canary.result = "failed"; },
    (e) => { e.canary.manifestSha256 = "wrong"; },
    (e) => { e.canary.runs.pop(); },
    (e) => { e.canary.runs[0].artifactSha256 = "wrong"; },
    (e) => { e.canary = false; },
  ]) {
    const invalid = structuredClone(evidence);
    mutate(invalid);
    await assert.rejects(promoteChannel(plan, invalid, options), /canary/i);
  }
  delete evidence.canary;
  const dryRun = await promoteChannel(plan, evidence, options);
  assert.deepEqual(dryRun.preCanaryException, { scope: "stable-windows-1.2.47-only", reason: windowsWaiverReason });
  await assert.rejects(promoteChannel(plan, evidence, { ...options, expectedPreviousChannelDigest: undefined }), /approved predecessor digest/);
});

test("Windows migrated evidence follows plan origin and retains trusted and physical canary gates", () => {
  const plan = windowsPlan("1.2.42");
  assertPromotionEvidence(plan, windowsPromotionEvidence(plan));
  for (const mutate of [
    (e) => { e.localVerification.packagedUpdater.feedUrl = `${CDN_ORIGIN}/jugglework/releases/stable/windows`; },
    (e) => { e.localVerification.artifacts[0].authenticode.status = "untrusted"; },
    (e) => { e.localVerification.artifacts[0].authenticode.timestamp.status = "untrusted"; },
    (e) => { e.canary = null; },
    (e) => { e.canary.runs.pop(); },
    (e) => { e.canary.runs[0].machineKind = "virtual"; },
    (e) => { e.canary.runs[0].network.manifestOrigin = CDN_ORIGIN; },
    (e) => { e.canary.runs[1].network.artifactOrigin = CDN_ORIGIN; },
    (e) => { e.canary.runs[1].artifactSha256 = "wrong"; },
  ]) {
    const evidence = windowsPromotionEvidence(plan);
    mutate(evidence);
    assert.throws(() => assertPromotionEvidence(plan, evidence));
  }
});

for (const [version, bootstrap] of [["1.2.42", WINDOWS_BOOTSTRAP], ["1.2.46", WINDOWS_1246_BOOTSTRAP]]) {
test(`Windows ${version} bootstrap retains absence, ownership, immutable, cache, refresh and durable read-back gates`, async (t) => {
  const failures = {
    "no-bootstrap": version === "1.2.42" ? /requires explicit .* bootstrap/ : /requires an explicit approved predecessor digest/,
    canary: /canary/i, signature: /Authenticode/i, immutable: /Qiniu stat mismatch/, "held-lock": /Promotion lock is held/,
    exists: /object exists/, "public-exists": /requires public HTTP 404; received 200/, "404": /does not prove Qiniu object absence/,
    race: /object exists/, ownership: /lock ownership changed/, collision: /insert collision/,
    cache: /cache failure/, refresh: /refresh failure/, digest: /digest|length/i, persist: /persist failure/,
  };
  for (const failure of [null, ...(version === "1.2.46" ? ["waived"] : []), ...Object.keys(failures)]) await t.test(failure ?? "success", async () => {
    const plan = windowsPlan(version);
    const evidence = windowsPromotionEvidence(plan);
    const waived = version === "1.2.46" && failure !== "canary" && failure !== null;
    const state = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { ...item, content: item.content ?? `${item.arch}-${item.type}` }]));
    const lockKey = "jugglework/releases/locks/stable-windows.lock";
    const channelKey = plan.channelManifest.key;
    const existing = { content: "existing channel" };
    if (failure === "exists") state.set(channelKey, existing);
    if (failure === "held-lock") state.set(lockKey, { etag: "held" });
    if (failure === "immutable") state.get(plan.objects[0].key).etag = "wrong";
    if (waived || failure === "canary") evidence.canary = null;
    if (failure === "signature") evidence.localVerification.artifacts[0].authenticode.status = "untrusted";
    const calls = [];
    let absence = 0;
    let refreshed = false;
    const qiniu = {
      bucket: "jugglework",
      async stat(key) { calls.push(["stat", key]); return state.get(key) ?? null; },
      async readContent() { throw new Error("bootstrap must not read predecessor"); },
      async assertObjectAbsent(key) {
        calls.push(["absence", key]);
        if (failure === "race" && ++absence === 4) state.set(key, { etag: "raced" });
        if (state.has(key)) throw new Error("object exists");
        if (failure === "ownership" && calls.filter(([op]) => op === "absence").length === 4) state.set(lockKey, { etag: "stolen" });
      },
      async uploadContent(key, content, mime, options) {
        calls.push(["upload", key, options]);
        assert.equal(options.overwrite, false);
        if (failure === "collision" && key === plan.channelManifest.key) throw new Error("insert collision");
        state.set(key, { ...metadataForBuffer(content, key), content });
      },
      async setCacheControl(key, value, expected) {
        calls.push(["cache", key]);
        assert.equal(expected.etag, state.get(key).etag);
        if (failure === "cache") throw new Error("cache failure");
        return { ...state.get(key), cacheControl: value };
      },
      async delete(key) { calls.push(["delete", key]); state.delete(key); },
    };
    const operation = promoteChannel(plan, evidence, {
      qiniu, bootstrap: failure === "no-bootstrap" ? undefined : bootstrap,
      preCanaryExceptionReason: waived ? `  ${windowsWaiverReason}  ` : undefined,
      refresh: async (urls) => { calls.push(["refresh"]); assert.deepEqual(urls, [plan.channelManifest.url]); if (failure === "refresh") throw new Error("refresh failure"); refreshed = true; },
      readBack: (url, digest, options) => import("./cdn.mjs").then(({ readBackDigest }) => readBackDigest(url, digest, { ...options, attempts: 1 })),
      fetchImpl: async (url, request) => {
        const key = new URL(url).pathname.slice(1);
        const item = state.get(key);
        if (!item) {
          assert.equal(key, channelKey);
          calls.push(["public-absence", key]);
          if (failure === "public-exists") return new Response("existing channel");
          return Response.json({ error: failure === "404" ? "routing error" : "Document not found" }, { status: 404 });
        }
        if (key === channelKey) calls.push(["public-readback", key]);
        const range = request.headers?.Range;
        const body = failure === "digest" && key === plan.channelManifest.key ? "wrong" : item.content;
        return new Response(request.method === "HEAD" ? null : range ? body.slice(0, 1) : body, {
          status: range ? 206 : 200, headers: { "content-type": item.mime, "content-length": range ? 1 : item.size, "cache-control": "public, max-age=31536000",
            ...(range ? { "content-range": `bytes 0-0/${item.size}` } : {}) },
        });
      },
      onPromotionVerified: async (result) => {
        calls.push(["persist"]);
        assert.equal(refreshed, true);
        assert.equal(state.has(lockKey), true);
        const recorded = withEvidenceResults(evidence, { workflow: { promotion: { ...result, status: "verified", promotedAt: result.readBack.checkedAt } } });
        assertRecordedPromotion(plan, recorded, { expectedBootstrap: bootstrap });
        assert.deepEqual(result.preCanaryException, waived ? { scope: `stable-windows-${version}-only`, reason: windowsWaiverReason } : null);
        if (waived) {
          for (const mutate of [
            (e) => { delete e.workflow.promotion.preCanaryException; },
            (e) => { e.workflow.promotion.preCanaryException.scope = "stable-windows-1.2.47-only"; },
            (e) => { e.workflow.promotion.preCanaryException.reason = "short"; },
            (e) => { e.canary = windowsCanary(plan); },
          ]) {
            const changed = JSON.parse(JSON.stringify(recorded));
            mutate(changed);
            assert.throws(() => assertRecordedPromotion(plan, changed), /canary/i);
          }
          const changed = structuredClone(recorded);
          changed.workflow.promotion.preCanaryException.reason = "Another sufficiently long but unselected reason";
          assert.throws(() => assertRecordedPromotion(plan, changed, { expectedWindowsCanaryException: result.preCanaryException }), /selected promotion exception/);
        }
        const missing = structuredClone(recorded);
        delete missing.workflow.promotion.bootstrap;
        assert.throws(() => assertRecordedPromotion(plan, missing, { expectedBootstrap: bootstrap }), /requires bootstrap evidence|selected bootstrap mode/);
        for (const proof of ["preLock", "postLock"]) {
          const incomplete = structuredClone(recorded);
          delete incomplete.workflow.promotion.bootstrap[proof];
          assert.throws(() => assertRecordedPromotion(plan, incomplete, { expectedBootstrap: bootstrap }), /missing absence proof/);
        }
        if (failure === "persist") throw new Error("persist failure");
      },
    });
    if (failure && failure !== "waived") await assert.rejects(operation, failures[failure]);
    else {
      const result = await operation;
      assert.equal(result.bootstrap.mode, bootstrap);
      assert.equal(result.bootstrap.insertOnly, true);
      assert.deepEqual(calls.filter(([op]) => op !== "stat"), [
        ["absence", channelKey], ["public-absence", channelKey], ["absence", channelKey],
        ["upload", lockKey, { overwrite: false }],
        ["absence", channelKey], ["public-absence", channelKey], ["absence", channelKey],
        ["upload", channelKey, { overwrite: false }], ["cache", channelKey], ["refresh"],
        ["public-readback", channelKey], ["persist"], ["delete", lockKey],
      ]);
      assert.equal(result.cacheControl.verified, true);
    }
    if (["no-bootstrap", "canary", "signature"].includes(failure)) assert.deepEqual(calls, []);
    if (["exists", "public-exists"].includes(failure)) {
      assert.equal(state.get(channelKey), failure === "exists" ? existing : undefined);
      assert.ok(!calls.some(([op]) => ["upload", "cache", "refresh", "persist", "delete"].includes(op)));
    }
    assert.equal(state.has(lockKey), ["held-lock", "ownership", "collision", "cache", "refresh", "digest", "persist"].includes(failure));
  });
});
}

test("Windows 1.2.46 CLI persists the waiver under lock and still verifies the approved predecessor", async (t) => {
  const dist = await mkdtemp(path.join(tmpdir(), "qiniu-windows-waiver-"));
  t.after(() => rm(dist, { recursive: true, force: true }));
  const planOptions = { version: "1.2.46", channel: "stable", platform: "windows", architectures: ["arm64", "x64"], dist };
  for (const arch of planOptions.architectures) {
    const dir = path.join(dist, arch);
    await mkdir(dir);
    const name = `jugglework-win-${arch}-1.2.46.exe`;
    const { size, sha512 } = metadataForBuffer(`${arch}-exe`, name);
    await writeFile(path.join(dir, name), `${arch}-exe`);
    await writeFile(path.join(dir, `${name}.blockmap`), `${arch}-exe.blockmap`);
    await writeFile(path.join(dir, "latest.yml"), JSON.stringify({ version: "1.2.46", files: [{ url: name, size, sha512 }], path: name, sha512 }));
  }
  const plan = await createReleasePlan(planOptions);
  for (const status of ["matches", "missing", "wrong", "changed-under-lock", "corrupt-reread", "failed-canary-on-disk"]) await t.test(status, async () => {
    const evidence = windowsPromotionEvidence(plan);
    evidence.canary = status === "failed-canary-on-disk" ? { ...evidence.canary, result: "failed" } : null;
    const evidencePath = path.join(dist, `${status}.json`);
    await writeFile(evidencePath, JSON.stringify(evidence));
    const canaryPath = path.join(dist, "passed-canary.json");
    if (status === "failed-canary-on-disk") await writeFile(canaryPath, JSON.stringify(windowsCanary(plan)));
    const channelKey = plan.channelManifest.key;
    const lockKey = "jugglework/releases/locks/stable-windows.lock";
    const predecessor = "version: 1.2.45\n";
    const state = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { ...item, content: item.content ?? `${item.arch}-${item.type}` }]));
    const writes = [];
    let reads = 0;
    const qiniu = {
      bucket: "jugglework",
      async stat(key) { return state.get(key) ?? null; },
      async readContent(key) {
        assert.equal(key, channelKey);
        reads++;
        if (status === "missing") return null;
        return status === "wrong" || (status === "changed-under-lock" && reads === 2) ? "different bytes" : predecessor;
      },
      async assertObjectAbsent() { assert.fail("normal promotion must not use bootstrap absence checks"); },
      async uploadContent(key, content, mime, options) {
        writes.push([key, options.overwrite]);
        state.set(key, { ...metadataForBuffer(content, key), content });
      },
      async setCacheControl(key, value) { return { ...state.get(key), cacheControl: value }; },
      async delete(key) { state.delete(key); },
    };
    const digest = metadataForBuffer(predecessor, channelKey).sha256;
    const operation = runCli([
      "promote-channel", "--version", plan.version, "--platform", "windows", "--channel", "stable", "--arch", "arm64,x64",
      "--bucket", "jugglework", "--dist", dist, "--evidence", evidencePath, "--expected-previous-channel-digest", digest,
      "--pre-canary-exception-reason", windowsWaiverReason,
      ...(status === "failed-canary-on-disk" ? ["--canary", canaryPath] : []),
    ], {
      qiniu, output() {},
      async read(file, encoding) {
        const content = await readFile(file, encoding);
        const record = JSON.parse(content);
        if (record.workflow?.promotion) {
          assert.equal(state.has(lockKey), true);
          if (status === "corrupt-reread") record.workflow.promotion.preCanaryException.reason = "Altered waiver reason on disk read-back";
        }
        return JSON.stringify(record);
      },
      refresh: async () => {},
      fetchImpl: async (url, request) => {
        const item = state.get(new URL(url).pathname.slice(1));
        const range = request.headers?.Range;
        return new Response(request.method === "HEAD" ? null : range ? item.content.slice(0, 1) : item.content, {
          status: range ? 206 : 200, headers: { "content-type": item.mime, "content-length": range ? 1 : item.size, "cache-control": "public, max-age=31536000",
            ...(range ? { "content-range": `bytes 0-0/${item.size}` } : {}) },
        });
      },
    });
    if (status === "matches") {
      const result = await operation;
      assert.equal(result.bootstrap, undefined);
      assert.equal(result.lock.expectedPreviousChannelDigest, digest);
      assert.deepEqual(writes, [[lockKey, false], [channelKey, true]]);
      assert.equal(reads, 2);
      const recorded = JSON.parse(await readFile(evidencePath, "utf8"));
      assertRecordedPromotion(plan, recorded);
      assert.deepEqual(recorded.workflow.promotion.preCanaryException, { scope: "stable-windows-1.2.46-only", reason: windowsWaiverReason });
    } else if (status === "corrupt-reread") {
      await assert.rejects(operation, /selected promotion exception/);
      assert.deepEqual(writes, [[lockKey, false], [channelKey, true]]);
    } else if (status === "failed-canary-on-disk") {
      await assert.rejects(operation, /passed aggregated Windows update canary/);
      assert.deepEqual(writes, []);
    } else if (status === "changed-under-lock") {
      await assert.rejects(operation, /changed after lock acquisition/);
      assert.deepEqual(writes, [[lockKey, false]]);
      assert.equal(reads, 2);
    } else {
      await assert.rejects(operation, /does not match the approved predecessor digest/);
      assert.deepEqual(writes, []);
      assert.equal(reads, 1);
    }
    assert.equal(state.has(lockKey), status === "corrupt-reread");
  });
});

test("recursively rejects and redacts broad secret-like evidence key names", () => {
  for (const key of ["accessKey", "secretKey", "token", "cookie", "password", "privateKey", "apiKey", "clientSecret", "authorization", "sessionToken", "refresh_token"]) {
    assert.throws(() => assertNoSecrets({ safe: [{ nested: { [key]: "do-not-record" } }] }), /secret-like keys/);
    assert.equal(redactSecrets({ [key]: "secret" })[key], "[REDACTED]");
  }
});

test("standing policy authorization enum is allowed only at the two exact structural workflow paths", () => {
  for (const wrap of [(workflow) => ({ workflow }), (workflow) => ({ evidence: { workflow } })]) {
    assert.deepEqual(secretPaths(wrap({ authorization: "standing_policy" })), []);
    for (const authorization of ["Bearer fixture-not-a-real-token", "standing_policy ", "STANDING_POLICY", "", null,
      { value: "standing_policy", token: "fixture" }, ["standing_policy"]]) {
      assert.throws(() => assertNoSecrets(wrap({ authorization })), /secret-like keys/);
    }
    for (const key of ["token", "accessKey", "secretKey", "refresh_token", "apiKey", "Authorization"]) {
      assert.throws(() => assertNoSecrets(wrap({ authorization: "standing_policy", [key]: "fixture" })), /secret-like keys/);
    }
  }
  for (const value of [
    { authorization: "standing_policy" }, { nested: { workflow: { authorization: "standing_policy" } } },
    { evidence: { nested: { workflow: { authorization: "standing_policy" } } } },
    { evidence: { evidence: { workflow: { authorization: "standing_policy" } } } },
    { workflow: { nested: { authorization: "standing_policy" } } },
    { workflow: [{ authorization: "standing_policy" }] }, [{ workflow: { authorization: "standing_policy" } }],
    { "evidence.workflow": { authorization: "standing_policy" } },
    { evidence: [{ workflow: { authorization: "standing_policy" } }] },
  ]) assert.throws(() => assertNoSecrets(value), /secret-like keys/);
});

test("creates versioned evidence without converting absent external results into success", () => {
  const evidence = createEvidence({ plan: plan(), commit: "abc123", timestamps: { createdAt: "2026-09-08T00:00:00.000Z" } });
  assert.equal(evidence.schema, EVIDENCE_SCHEMA);
  assert.equal(evidence.schemaVersion, 2);
  assert.equal(evidence.localVerification, null);
  assert.equal(evidence.canary, null);
  assert.equal(evidence.workflow.local, null);
  assert.equal(evidence.workflow.immutable, null);
});

test("recorded promotion is bound to channel bytes, cache metadata, and public read-back", () => {
  const releasePlan = { ...plan(), channelManifest: { key: "jugglework/releases/stable/mac/latest-mac.yml" } };
  const evidence = withEvidenceResults(createEvidence({ plan: releasePlan, commit: "abc123", timestamps: { createdAt: "2026-09-08T00:00:00.000Z" } }), {
    workflow: { promotion: {
      status: "verified",
      channelKey: releasePlan.channelManifest.key,
      cacheControl: {
        key: releasePlan.channelManifest.key,
        value: "no-cache, no-store, must-revalidate",
        size: releasePlan.manifest.size,
        etag: releasePlan.manifest.etag,
        verified: true,
      },
      readBack: { sha256: releasePlan.manifest.sha256, size: releasePlan.manifest.size, checkedAt: "2026-09-08T00:59:00.000Z" },
      promotedAt: "2026-09-08T01:00:00.000Z",
    } },
  }, "2026-09-08T01:00:00.000Z");
  assert.equal(assertRecordedPromotion(releasePlan, evidence).status, "verified");
  evidence.workflow.promotion.cacheControl.value = "public, max-age=31536000";
  assert.throws(() => assertRecordedPromotion(releasePlan, evidence), /Recorded promotion/);
});

test("stable promotion accepts only exact machine verification and canary contracts", () => {
  assert.equal(assertPromotionEvidence(plan(), promotionEvidence()).schemaVersion, 2);
  assert.throws(() => assertPromotionEvidence(plan(), { ...promotionEvidence(), schemaVersion: 1 }), /schema or version/);
  const wrongTeam = promotionEvidence();
  wrongTeam.localVerification.identity.teamIdentifier = "WRONGTEAM";
  assert.throws(() => assertPromotionEvidence(plan(), wrongTeam), /identities/);
  const selfAsserted = promotionEvidence();
  selfAsserted.localVerification = null;
  selfAsserted.gates = { codesignVerified: true, notarized: true, canaryPassed: true };
  assert.throws(() => assertPromotionEvidence(plan(), selfAsserted), /Local verification schema/);
});

test("candidate and missing-credential states can be recorded but never authorize stable promotion", () => {
  const candidate = localVerification(plan(), { releaseState: "candidate", notarization: { status: "unavailable", reason: "credentials-unavailable" } });
  assert.equal(assertLocalVerification(plan(), candidate, { stable: false }).releaseState, "candidate");
  const evidence = promotionEvidence();
  evidence.localVerification = candidate;
  assert.throws(() => assertPromotionEvidence(plan(), evidence), /rejects candidate/);

  const missingCredentials = promotionEvidence();
  missingCredentials.localVerification.credentialState = "missing";
  assert.throws(() => assertPromotionEvidence(plan(), missingCredentials), /credential state/);
});

test("an audited notarization exception is restricted to approved stable versions and preserves every other gate", () => {
  const evidence = promotionEvidence();
  evidence.localVerification = localVerification(plan(), {
    releaseState: "candidate",
    credentialState: "missing",
    notarization: { status: "unavailable" },
    staple: { status: "unavailable" },
    gatekeeper: { status: "unavailable" },
  });
  const reason = "Operator explicitly authorized one-time unnotarized stable 1.2.15 publication";
  assert.equal(assertPromotionEvidence(plan(), evidence, { notarizationExceptionReason: reason }).schemaVersion, 2);
  assert.throws(() => assertPromotionEvidence(plan(), evidence, { notarizationExceptionReason: "too short" }), /audited reason/);
  const approvedPlan = plan("1.2.17");
  const approvedEvidence = promotionEvidence(approvedPlan);
  approvedEvidence.localVerification = localVerification(approvedPlan, {
    releaseState: "candidate",
    credentialState: "missing",
    notarization: { status: "unavailable" },
    staple: { status: "unavailable" },
    gatekeeper: { status: "unavailable" },
  });
  const approvedReason = "Operator explicitly authorized one-time unnotarized stable 1.2.17 publication";
  assert.equal(assertPromotionEvidence(approvedPlan, approvedEvidence, { notarizationExceptionReason: approvedReason }).schemaVersion, 2);
  const approvedPatchPlan = plan("1.2.18");
  const approvedPatchEvidence = promotionEvidence(approvedPatchPlan);
  approvedPatchEvidence.localVerification = localVerification(approvedPatchPlan, {
    releaseState: "candidate",
    credentialState: "missing",
    notarization: { status: "unavailable" },
    staple: { status: "unavailable" },
    gatekeeper: { status: "unavailable" },
  });
  const approvedPatchReason = "Operator explicitly authorized one-time unnotarized stable 1.2.18 publication";
  assert.equal(assertPromotionEvidence(approvedPatchPlan, approvedPatchEvidence, { notarizationExceptionReason: approvedPatchReason }).schemaVersion, 2);
  const futurePlan = plan("1.2.21");
  const futureEvidence = promotionEvidence(futurePlan);
  assert.throws(() => assertPromotionEvidence(futurePlan, futureEvidence, { notarizationExceptionReason: reason }), /restricted to stable 1\.2\.15, stable 1\.2\.16, stable 1\.2\.17, stable 1\.2\.18, stable 1\.2\.19, or stable 1\.2\.20/);
  const laterMajorPlan = plan("2.1.19");
  const laterMajorEvidence = promotionEvidence(laterMajorPlan);
  assert.throws(() => assertPromotionEvidence(laterMajorPlan, laterMajorEvidence, { notarizationExceptionReason: approvedPatchReason }), /restricted to stable/);
  const brokenCanary = structuredClone(evidence);
  brokenCanary.canary.result = "failed";
  assert.throws(() => assertPromotionEvidence(plan(), brokenCanary, { notarizationExceptionReason: reason }), /passed machine-generated/);
});

test("stable 1.2.16 requires two audited exceptions before a signed candidate can precede its canary", () => {
  const releasePlan = plan("1.2.16");
  const evidence = promotionEvidence(releasePlan);
  evidence.localVerification = localVerification(releasePlan, {
    releaseState: "candidate",
    credentialState: "missing",
    notarization: { status: "unavailable" },
    staple: { status: "unavailable" },
    gatekeeper: { status: "unavailable" },
  });
  evidence.canary = null;
  const notarizationReason = "Operator authorized unnotarized stable 1.2.16 for the live upgrade validation";
  const preCanaryReason = "Operator authorized exposing stable 1.2.16 before validating the live 1.2.15 upgrade";
  assert.equal(assertPromotionEvidence(releasePlan, evidence, {
    notarizationExceptionReason: notarizationReason,
    preCanaryExceptionReason: preCanaryReason,
  }).schemaVersion, 2);
  assert.throws(() => assertPromotionEvidence(releasePlan, evidence, { notarizationExceptionReason: notarizationReason }), /Canary schema|machine-generated macOS update canary/);
  assert.throws(() => assertPromotionEvidence(releasePlan, evidence, { preCanaryExceptionReason: preCanaryReason }), /credential state|rejects candidate/);
  assert.throws(() => assertPromotionEvidence(releasePlan, evidence, {
    notarizationExceptionReason: notarizationReason,
    preCanaryExceptionReason: "too short",
  }), /audited reason/);

  const failedCanary = structuredClone(evidence);
  failedCanary.canary = canary(releasePlan);
  failedCanary.canary.result = "failed";
  assert.throws(() => assertPromotionEvidence(releasePlan, failedCanary, {
    notarizationExceptionReason: notarizationReason,
    preCanaryExceptionReason: preCanaryReason,
  }), /passed machine-generated/);

  const wrongTeam = structuredClone(evidence);
  wrongTeam.localVerification.identity.teamIdentifier = "WRONGTEAM";
  assert.throws(() => assertPromotionEvidence(releasePlan, wrongTeam, {
    notarizationExceptionReason: notarizationReason,
    preCanaryExceptionReason: preCanaryReason,
  }), /identities/);

  const alphaPlan = plan("1.2.16-alpha.1", "alpha");
  const alphaEvidence = promotionEvidence(alphaPlan);
  assert.throws(() => assertPromotionEvidence(alphaPlan, alphaEvidence, { preCanaryExceptionReason: preCanaryReason }), /restricted to stable 1\.2\.16/);
});

test("stable 1.2.18 accepts both audited macOS exceptions and rejects them elsewhere", () => {
  const releasePlan = plan("1.2.18");
  const evidence = promotionEvidence(releasePlan);
  evidence.localVerification = localVerification(releasePlan, {
    releaseState: "candidate",
    credentialState: "missing",
    notarization: { status: "unavailable" },
    staple: { status: "unavailable" },
    gatekeeper: { status: "unavailable" },
  });
  evidence.canary = null;
  const notarizationReason = "Operator authorized unnotarized stable 1.2.18 after correcting the release version";
  const preCanaryReason = "Operator authorized stable 1.2.18 promotion without a local macOS canary for this release only";
  assert.equal(assertPromotionEvidence(releasePlan, evidence, {
    notarizationExceptionReason: notarizationReason,
    preCanaryExceptionReason: preCanaryReason,
  }).schemaVersion, 2);
  assert.throws(() => assertPromotionEvidence(releasePlan, evidence, {
    notarizationExceptionReason: notarizationReason,
  }), /Canary schema|machine-generated macOS update canary/);
  assert.throws(() => assertPromotionEvidence(plan("1.2.21"), promotionEvidence(plan("1.2.21")), {
    preCanaryExceptionReason: preCanaryReason,
  }), /restricted to stable .*stable 1\.2\.27/);
});

test("stable 1.2.19 accepts both audited macOS exceptions and preserves all other gates", () => {
  const releasePlan = plan("1.2.19");
  const evidence = promotionEvidence(releasePlan);
  evidence.localVerification = localVerification(releasePlan, {
    releaseState: "candidate",
    credentialState: "missing",
    notarization: { status: "unavailable" },
    staple: { status: "unavailable" },
    gatekeeper: { status: "unavailable" },
  });
  evidence.canary = null;
  const notarizationReason = "Operator authorized stable macOS 1.2.19 without production notarization for this release only";
  const preCanaryReason = "Operator authorized stable macOS 1.2.19 without a local installation canary for this release only";
  assert.equal(assertPromotionEvidence(releasePlan, evidence, {
    notarizationExceptionReason: notarizationReason,
    preCanaryExceptionReason: preCanaryReason,
  }).schemaVersion, 2);
  const wrongTeam = structuredClone(evidence);
  wrongTeam.localVerification.identity.teamIdentifier = "WRONGTEAM";
  assert.throws(() => assertPromotionEvidence(releasePlan, wrongTeam, {
    notarizationExceptionReason: notarizationReason,
    preCanaryExceptionReason: preCanaryReason,
  }), /identities/);
});

test("stable 1.2.20 accepts the authorized recovery exceptions and fails closed elsewhere", () => {
  const releasePlan = plan("1.2.20");
  const evidence = promotionEvidence(releasePlan);
  evidence.localVerification = localVerification(releasePlan, {
    releaseState: "candidate",
    credentialState: "missing",
    notarization: { status: "unavailable" },
    staple: { status: "unavailable" },
    gatekeeper: { status: "unavailable" },
  });
  evidence.canary = null;
  const notarizationReason = "Operator authorized stable macOS arm64 1.2.20 without Apple notarization for recovery only";
  const preCanaryReason = "Operator authorized stable macOS arm64 1.2.20 without a local installation canary for recovery only";
  assert.equal(assertPromotionEvidence(releasePlan, evidence, {
    notarizationExceptionReason: notarizationReason,
    preCanaryExceptionReason: preCanaryReason,
  }).schemaVersion, 2);
  assert.throws(() => assertPromotionEvidence(plan("1.2.21"), promotionEvidence(plan("1.2.21")), {
    notarizationExceptionReason: notarizationReason,
  }), /restricted to stable .*1\.2\.20/);
  const x64Plan = { ...releasePlan, architectures: ["x64"] };
  const x64Evidence = { ...evidence, architectures: ["x64"], localVerification: { ...evidence.localVerification, architectures: ["x64"] } };
  assert.throws(() => assertPromotionEvidence(x64Plan, x64Evidence, {
    notarizationExceptionReason: notarizationReason,
    preCanaryExceptionReason: preCanaryReason,
  }), /restricted to macOS arm64/);
});

test("stable macOS arm64 1.2.22 accepts only the audited pre-canary exception", () => {
  const releasePlan = plan("1.2.22");
  const evidence = promotionEvidence(releasePlan);
  evidence.canary = null;
  const reason = "Operator explicitly authorized stable macOS arm64 1.2.22 without a local upgrade canary";
  assert.equal(assertPromotionEvidence(releasePlan, evidence, {
    preCanaryExceptionReason: reason,
  }).schemaVersion, 2);
  const x64Plan = { ...releasePlan, architectures: ["x64"] };
  const x64Evidence = { ...evidence, architectures: ["x64"], localVerification: { ...evidence.localVerification, architectures: ["x64"] } };
  assert.throws(() => assertPromotionEvidence(x64Plan, x64Evidence, {
    preCanaryExceptionReason: reason,
  }), /restricted to macOS arm64/);
  assert.throws(() => assertPromotionEvidence(plan("1.2.35"), promotionEvidence(plan("1.2.35")), {
    preCanaryExceptionReason: reason,
  }), /restricted to stable/);
});

test("stable macOS arm64 1.2.23 accepts only the audited pre-canary exception", () => {
  const releasePlan = plan("1.2.23");
  const evidence = promotionEvidence(releasePlan);
  evidence.canary = null;
  const reason = "Operator explicitly authorized stable macOS arm64 1.2.23 without a local upgrade canary";
  assert.equal(assertPromotionEvidence(releasePlan, evidence, {
    preCanaryExceptionReason: reason,
  }).schemaVersion, 2);
  const x64Plan = { ...releasePlan, architectures: ["x64"] };
  const x64Evidence = { ...evidence, architectures: ["x64"], localVerification: { ...evidence.localVerification, architectures: ["x64"] } };
  assert.throws(() => assertPromotionEvidence(x64Plan, x64Evidence, {
    preCanaryExceptionReason: reason,
  }), /restricted to macOS arm64/);
});

for (const version of ["1.2.24", "1.2.25", "1.2.26"]) {
  test(`stable macOS arm64 ${version} requires scoped audited pre-canary and cache exceptions`, () => {
    const releasePlan = plan(version);
    const evidence = promotionEvidence(releasePlan);
    evidence.canary = null;
    const options = {
      preCanaryExceptionReason: `Operator authorized stable macOS arm64 ${version} without a local real-client upgrade canary`,
      cacheExceptionReason: `Operator authorized stable macOS arm64 ${version} without cache expiry or public Stable convergence validation`,
    };
    assert.equal(assertPromotionEvidence(releasePlan, evidence, options).schemaVersion, 2);
    assert.throws(() => assertPromotionEvidence(releasePlan, evidence, { cacheExceptionReason: options.cacheExceptionReason }), /canary/i);
    assert.throws(() => assertPromotionEvidence({ ...releasePlan, architectures: ["x64"] }, evidence, options), /architectures|arm64/i);
    const alphaPlan = plan(version, "alpha");
    assert.throws(() => assertPromotionEvidence(alphaPlan, promotionEvidence(alphaPlan), options), /restricted to stable/);
    const laterPlan = plan("1.2.29");
    assert.throws(() => assertPromotionEvidence(laterPlan, promotionEvidence(laterPlan), options), /restricted to stable/);
  });
}

test("stable macOS arm64 1.2.26 exceptions never bypass notarization or a failed canary", () => {
  const releasePlan = plan("1.2.26");
  const options = {
    preCanaryExceptionReason: "Operator authorized stable macOS arm64 1.2.26 without a local real-client upgrade canary",
    cacheExceptionReason: "Operator authorized stable macOS arm64 1.2.26 without forced cache expiry, refresh, or public convergence",
  };
  const unnotarized = promotionEvidence(releasePlan);
  unnotarized.canary = null;
  unnotarized.localVerification.notarization.status = "unavailable";
  assert.throws(() => assertPromotionEvidence(releasePlan, unnotarized, options), /accepted notarization/);
  assert.throws(() => assertPromotionEvidence(releasePlan, promotionEvidence(releasePlan), {
    ...options, notarizationExceptionReason: "Operator authorized an unnotarized 1.2.26 release",
  }), /notarization exception is restricted/);
  const failedCanary = promotionEvidence(releasePlan);
  failedCanary.canary.result = "failed";
  assert.throws(() => assertPromotionEvidence(releasePlan, failedCanary, options), /passed machine-generated/);
});

test("recorded 1.2.26 cache exception requires exact Stable object metadata and scoped reason", () => {
  const releasePlan = { ...plan("1.2.26"), channelManifest: { key: "jugglework/releases/stable/mac/latest-mac.yml" } };
  const promotion = {
    status: "verified", channelKey: releasePlan.channelManifest.key,
    channelObject: { size: releasePlan.manifest.size, etag: releasePlan.manifest.etag, verified: true },
    cacheException: { scope: "stable-1.2.26-only", reason: "Operator authorized skipping forced cache expiry, refresh, and public convergence" },
    promotedAt: "2026-10-09T01:00:00.000Z",
  };
  const evidence = withEvidenceResults(createEvidence({ plan: releasePlan, commit: "abc123" }), {
    workflow: { promotion },
  });
  assert.equal(assertRecordedPromotion(releasePlan, evidence).status, "verified");
  for (const change of [
    { channelObject: { ...promotion.channelObject, etag: "wrong" } },
    { cacheException: { ...promotion.cacheException, scope: "stable-1.2.27-only" } },
    { cacheException: { ...promotion.cacheException, reason: "short" } },
  ]) {
    const invalid = structuredClone(evidence);
    Object.assign(invalid.workflow.promotion, change);
    assert.throws(() => assertRecordedPromotion(releasePlan, invalid), /Recorded .*promotion/);
  }
});

for (const version of ["1.2.27", "1.2.28", "1.2.29", "1.2.30", "1.2.31", "1.2.32", "1.2.33", "1.2.34"]) {
  test(`stable macOS arm64 ${version} metadata exception requires public read-back and cannot bypass notarization or a failed canary`, () => {
    const releasePlan = plan(version);
    const evidence = promotionEvidence(releasePlan);
    evidence.canary = null;
    const options = {
      preCanaryExceptionReason: `Operator authorized stable macOS arm64 ${version} without a real-client canary`,
      metadataExceptionReason: `Operator authorized stable macOS arm64 ${version} without Qiniu cache metadata verification`,
    };
    assert.equal(assertPromotionEvidence(releasePlan, evidence, options).schemaVersion, 2);
    assert.throws(() => assertPromotionEvidence(releasePlan, evidence, { metadataExceptionReason: options.metadataExceptionReason }), /canary/i);
    assert.throws(() => assertPromotionEvidence(releasePlan, evidence, { ...options, cacheExceptionReason: "Operator authorized cache bypass for this release" }), /cannot be combined/);
    assert.throws(() => assertPromotionEvidence(releasePlan, evidence, {
      preCanaryExceptionReason: options.preCanaryExceptionReason,
      cacheExceptionReason: "Operator authorized cache bypass for this release",
    }), /cache exception is restricted/);
    assert.throws(() => assertPromotionEvidence(releasePlan, evidence, { ...options, notarizationExceptionReason: "Operator authorized no notarization for this release" }), /notarization exception is restricted/);
    const failed = structuredClone(evidence);
    failed.canary = canary(releasePlan);
    failed.canary.result = "failed";
    assert.throws(() => assertPromotionEvidence(releasePlan, failed, options), /passed machine-generated/);
    const mismatched = structuredClone(evidence);
    mismatched.canary = canary(releasePlan);
    mismatched.canary.manifestSha256 = "0".repeat(64);
    assert.throws(() => assertPromotionEvidence(releasePlan, mismatched, options), /manifest digest/);
    const unnotarized = structuredClone(evidence);
    unnotarized.localVerification.notarization.status = "unavailable";
    assert.throws(() => assertPromotionEvidence(releasePlan, unnotarized, options), /accepted notarization/);
    for (const invalidPlan of [
      { ...releasePlan, architectures: ["x64"] },
      { ...releasePlan, architectures: ["arm64", "x64"] },
      { ...releasePlan, architectures: ["universal"] },
      plan(version, "alpha"), plan(version, "beta"), plan("1.2.35"), { ...releasePlan, platform: "windows" },
    ]) {
      const invalidEvidence = promotionEvidence(invalidPlan);
      invalidEvidence.canary = null;
      assert.throws(() => assertPromotionEvidence(invalidPlan, invalidEvidence, options), /metadata exception is restricted/i);
      assert.throws(() => assertPromotionEvidence(invalidPlan, invalidEvidence, {
        preCanaryExceptionReason: options.preCanaryExceptionReason,
      }), /restricted|only for macOS/i);
    }
    assert.throws(() => assertPromotionEvidence(releasePlan, evidence, { ...options, metadataExceptionReason: "short" }), /audited reason/);
    assert.throws(() => assertPromotionEvidence(releasePlan, evidence, { ...options, preCanaryExceptionReason: "short" }), /audited reason/);
  });
}

for (const version of ["1.2.27", "1.2.28", "1.2.29", "1.2.30", "1.2.31", "1.2.32", "1.2.33", "1.2.34"]) {
  test(`recorded ${version} metadata exception requires exact Stable object and public digest/size read-back`, () => {
    const releasePlan = { ...plan(version), channelManifest: { key: "jugglework/releases/stable/mac/latest-mac.yml" } };
    const promotion = {
      status: "verified", channelKey: releasePlan.channelManifest.key,
      channelObject: { size: releasePlan.manifest.size, etag: releasePlan.manifest.etag, verified: true },
      metadataException: { scope: `stable-${version}-only`, reason: "Operator authorized skipping Qiniu cache metadata verification only" },
      readBack: { sha256: releasePlan.manifest.sha256, size: releasePlan.manifest.size, checkedAt: "2026-10-12T01:00:00.000Z" },
      promotedAt: "2026-10-12T01:01:00.000Z",
    };
    const evidence = withEvidenceResults(createEvidence({ plan: releasePlan, commit: "abc123" }), { workflow: { promotion } });
    assert.equal(assertRecordedPromotion(releasePlan, evidence).status, "verified");
    for (const change of [
      { channelObject: { ...promotion.channelObject, etag: "wrong" } },
      { channelObject: { ...promotion.channelObject, size: 0 } },
      { channelObject: { ...promotion.channelObject, verified: false } },
      { metadataException: { ...promotion.metadataException, scope: `stable-${version === "1.2.27" ? "1.2.28" : "1.2.27"}-only` } },
      { metadataException: { ...promotion.metadataException, reason: "short" } },
      { readBack: { ...promotion.readBack, sha256: "wrong" } },
      { readBack: { ...promotion.readBack, size: 0 } },
      { readBack: { ...promotion.readBack, checkedAt: "invalid" } },
      { cacheException: { scope: `stable-${version}-only`, reason: "Operator authorized skipping refresh and readback" } },
    ]) {
      const invalid = structuredClone(evidence);
      Object.assign(invalid.workflow.promotion, change);
      assert.throws(() => assertRecordedPromotion(releasePlan, invalid), /Recorded .*promotion|timestamp/i);
    }
    const otherPlan = { ...releasePlan, version: version === "1.2.27" ? "1.2.28" : "1.2.27" };
    assert.throws(() => assertRecordedPromotion(otherPlan, evidence), /release plan|evidence/i);
  });
}

for (const version of ["1.2.31", "1.2.32", "1.2.33", "1.2.34"]) {
test(`${version} independent exceptions preserve explicit canary failures and every unrelated evidence gate`, () => {
  const releasePlan = plan(version);
  const options = { metadataExceptionReason: `Operator authorized stable macOS arm64 ${version} to skip only Cache-Control metadata change/verification` };
  const preCanary = { preCanaryExceptionReason: `Operator authorized stable macOS arm64 ${version} to skip only the real-client upgrade canary` };
  assert.equal(assertPromotionEvidence(releasePlan, promotionEvidence(releasePlan), options).schemaVersion, 2);
  for (const absent of [null, undefined]) {
    const evidence = promotionEvidence(releasePlan);
    evidence.canary = absent;
    assert.throws(() => assertPromotionEvidence(releasePlan, evidence), /canary/i);
    assert.throws(() => assertPromotionEvidence(releasePlan, evidence, options), /canary/i);
    assert.equal(assertPromotionEvidence(releasePlan, evidence, preCanary).schemaVersion, 2);
    assert.equal(assertPromotionEvidence(releasePlan, evidence, { ...options, ...preCanary }).schemaVersion, 2);
    for (const reason of ["short", " ".repeat(30)]) {
      assert.throws(() => assertPromotionEvidence(releasePlan, evidence, { preCanaryExceptionReason: reason }), /audited reason/);
    }
  }
  for (const [label, mutate, presentCanary = false] of [
    [/passed machine-generated/, (value) => { value.canary.result = "failed"; }, true],
    [/release coordinates/, (value) => { value.canary.targetVersion = "1.2.30"; }, true],
    [/targeted feed/, (value) => { value.canary.feedUrl = "https://downloads.jugglechat.cn/jugglework/releases/stable/mac/latest-mac.yml"; }, true],
    [/architectures/, (value) => { value.canary.architectures = ["x64"]; }, true],
    [/manifest digest/, (value) => { value.canary.manifestSha256 = "0".repeat(64); }, true],
    [/semantically older/, (value) => { value.canary.sourceVersion = version; }, true],
    [/check install/, (value) => { value.canary.checks.install = "failed"; }, true],
    [/check restart/, (value) => { value.canary.checks.restart = "failed"; }, true],
    [/identities/, (value) => { value.localVerification.identity.teamIdentifier = "WRONGTEAM"; }],
    [/codesign/, (value) => { value.localVerification.codesign.status = "failed"; }],
    [/hardened runtime/, (value) => { value.localVerification.hardenedRuntime.status = "disabled"; }],
    [/credential state/, (value) => { value.localVerification.credentialState = "missing"; }],
    [/rejects candidate/, (value) => { value.localVerification.releaseState = "candidate"; }],
    [/accepted notarization/, (value) => { value.localVerification.notarization.status = "unavailable"; }],
    [/accepted notarization/, (value) => { value.localVerification.notarization.submissionId = ""; }],
    [/outer DMG signed/, (value) => { value.localVerification.dmg.signature.status = "failed"; }],
    [/DMG notarization/, (value) => { value.localVerification.dmg.notarization.status = "unavailable"; }],
    [/DMG notarization/, (value) => { value.localVerification.dmg.notarization.submissionId = ""; }],
    [/DMG notarization/, (value) => { value.localVerification.dmg.staple.status = "unavailable"; }],
    [/DMG notarization/, (value) => { value.localVerification.dmg.gatekeeper.status = "failed"; }],
    [/DMG notarization/, (value) => { value.localVerification.dmg.image.status = "failed"; }],
    [/stapled ticket/, (value) => { value.localVerification.staple.status = "unavailable"; }],
    [/Gatekeeper/, (value) => { value.localVerification.gatekeeper.status = "failed"; }],
    [/artifact digest/, (value) => { value.localVerification.artifacts[0].sha256 = "wrong"; }],
    [/manifest digest/, (value) => { value.localVerification.manifest.sha256 = "wrong"; }],
    [/manifest does not match/, (value) => { value.manifest.sha256 = "wrong"; }],
    [/immutable verification/, (value) => { value.workflow.immutable.status = "failed"; }],
    [/Immutable Qiniu check/, (value) => { value.workflow.immutable.qiniuChecks[0].etag = "wrong"; }],
    [/Immutable Qiniu check/, (value) => { value.workflow.immutable.qiniuChecks[0].size += 1; }],
    [/CDN verification/, (value) => { value.workflow.cdn.status = "failed"; }],
    [/CDN-stage Qiniu check/, (value) => { value.workflow.cdn.qiniuChecks = value.workflow.cdn.qiniuChecks.map((check) => ({ ...check, etag: "wrong" })); }],
    [/CDN evidence/, (value) => { value.workflow.cdn.cdnChecks[0].sha256 = "wrong"; }],
    [/CDN evidence/, (value) => { value.workflow.cdn.cdnChecks[0].sha512 = "wrong"; }],
    [/CDN evidence/, (value) => { value.workflow.cdn.cdnChecks[0].contentLength += 1; }],
    [/CDN evidence/, (value) => { value.workflow.cdn.cdnChecks[0].range = false; }],
  ]) {
    for (const exceptions of [options, preCanary, { ...options, ...preCanary }]) {
      const invalid = promotionEvidence(releasePlan);
      if (exceptions.preCanaryExceptionReason && !presentCanary) invalid.canary = null;
      mutate(invalid);
      assert.throws(() => assertPromotionEvidence(releasePlan, invalid, exceptions), label);
    }
  }
  for (const reason of ["short", " ".repeat(30)]) {
    assert.throws(() => assertPromotionEvidence(releasePlan, promotionEvidence(releasePlan), { metadataExceptionReason: reason }), /audited reason/);
  }
  for (const invalidPlan of [
    { ...releasePlan, architectures: ["x64"] },
    { ...releasePlan, architectures: ["arm64", "x64"] },
    { ...releasePlan, architectures: ["universal"] },
    plan(version, "alpha"), plan(`${version}-alpha.1`, "alpha"), plan(version, "beta"), plan("1.2.35"), { ...releasePlan, platform: "windows" },
  ]) {
    assert.throws(() => assertPromotionEvidence(invalidPlan, promotionEvidence(invalidPlan), options), /metadata exception is restricted/);
    assert.throws(() => assertPromotionEvidence(invalidPlan, promotionEvidence(invalidPlan), preCanary), /restricted|only for macOS/);
  }
  for (const [field, error] of [
    ["notarizationExceptionReason", /notarization exception is restricted/],
    ["cacheExceptionReason", /cannot be combined/],
  ]) {
    assert.throws(() => assertPromotionEvidence(releasePlan, promotionEvidence(releasePlan), { ...options, [field]: "Operator authorized bypassing an unrelated gate" }), error);
  }
  assert.throws(() => assertPromotionEvidence(releasePlan, promotionEvidence(releasePlan), {
    cacheExceptionReason: "Operator authorized bypassing cache convergence",
  }), /cache exception is restricted/);
});
}

for (const version of ["1.2.32", "1.2.33", "1.2.34"]) {
test(`${version} independently enforces the trimmed 20-character reason boundary`, () => {
  const releasePlan = plan(version);
  const evidence = promotionEvidence(releasePlan);
  evidence.canary = null;
  const options = {
    preCanaryExceptionReason: "  " + "p".repeat(20) + "  ",
    metadataExceptionReason: "  " + "m".repeat(20) + "  ",
  };
  assert.equal(assertPromotionEvidence(releasePlan, evidence, options).schemaVersion, 2);
  for (const field of Object.keys(options)) {
    for (const reason of ["  " + "r".repeat(19) + "  ", " ".repeat(30)]) {
      assert.throws(() => assertPromotionEvidence(releasePlan, evidence, { ...options, [field]: reason }), /audited reason/);
    }
  }
});
}

test("future 1.2.35 rejects pre-canary and metadata-only exceptions including recorded evidence", () => {
  const releasePlan = { ...plan("1.2.35"), channelManifest: { key: "jugglework/releases/stable/mac/latest-mac.yml" } };
  const evidence = promotionEvidence(releasePlan);
  assert.throws(() => assertPromotionEvidence(releasePlan, evidence, {
    preCanaryExceptionReason: "Operator authorized skipping the real-client canary",
  }), /pre-canary promotion exception is restricted/);
  assert.throws(() => assertPromotionEvidence(releasePlan, evidence, {
    metadataExceptionReason: "Operator authorized skipping Qiniu cache metadata verification only",
  }), /metadata exception is restricted/);
  evidence.workflow.promotion = {
    status: "verified", channelKey: releasePlan.channelManifest.key,
    channelObject: { size: releasePlan.manifest.size, etag: releasePlan.manifest.etag, verified: true },
    metadataException: { scope: "stable-1.2.35-only", reason: "Operator authorized skipping Qiniu cache metadata verification only" },
    readBack: { sha256: releasePlan.manifest.sha256, size: releasePlan.manifest.size, checkedAt: "2026-10-16T01:00:00.000Z" },
    promotedAt: "2026-10-16T01:01:00.000Z",
  };
  assert.throws(() => assertRecordedPromotion(releasePlan, evidence), /Recorded metadata-exception promotion/);
});

test("accepted notarization without an Apple submission ID cannot authorize stable promotion", () => {
  const evidence = promotionEvidence();
  evidence.localVerification.notarization = { status: "accepted", submissionId: "" };
  assert.throws(() => assertPromotionEvidence(plan(), evidence), /accepted notarization/);
});

test("local verification is bound to exact artifact and manifest digests", () => {
  const artifactMismatch = promotionEvidence();
  artifactMismatch.localVerification.artifacts[0].sha256 = "0".repeat(64);
  assert.throws(() => assertPromotionEvidence(plan(), artifactMismatch), /artifact digest/);
  const manifestMismatch = promotionEvidence();
  manifestMismatch.localVerification.manifest.sha256 = "0".repeat(64);
  assert.throws(() => assertPromotionEvidence(plan(), manifestMismatch), /manifest digest/);
});

test("canary source must be semantically older than the target", () => {
  const evidence = promotionEvidence();
  evidence.canary.sourceVersion = "1.2.16-alpha.1";
  assert.throws(() => assertPromotionEvidence(plan(), evidence), /semantically older/);
});

test("canary and evidence bind to the exact immutable manifest", () => {
  const canaryMismatch = promotionEvidence();
  canaryMismatch.canary.manifestSha256 = "0".repeat(64);
  assert.throws(() => assertPromotionEvidence(plan(), canaryMismatch), /manifest digest/);
  const evidenceMismatch = promotionEvidence();
  evidenceMismatch.manifest.size += 1;
  assert.throws(() => assertPromotionEvidence(plan(), evidenceMismatch), /manifest does not match/);
});

test("Windows local verification binds signing, publisher input, PE architecture, post-sign blockmaps, and packaged updater", () => {
  const releasePlan = windowsPlan();
  assert.equal(assertLocalVerification(releasePlan, windowsLocalVerification(releasePlan)).result, "passed");
  const mutations = [
    ["publisher", (value) => { value.artifacts[0].authenticode.publisher = "Unapproved"; }],
    ["publisher", (value) => { value.artifacts[0].authenticode.signerCertificate.subject = "Unapproved"; }],
    ["digest algorithm", (value) => { value.artifacts[0].authenticode.digestAlgorithm = "SHA1"; }],
    ["digest algorithm", (value) => { delete value.artifacts[0].authenticode.digestAlgorithm; }],
    ["timestamp", (value) => { value.artifacts[0].authenticode.timestamp.status = "untrusted"; }],
    ["timestamp", (value) => { value.artifacts[0].authenticode.timestamp.authority = ""; }],
    ["timestamp", (value) => { value.artifacts[0].authenticode.timestamp.signedAt = "not-a-time"; }],
    ["validity period", (value) => { value.artifacts[0].authenticode.timestamp.signedAt = "2028-01-01T00:00:00.000Z"; }],
    ["PE architecture", (value) => { value.artifacts[0].peArchitecture = "x64"; }],
    ["post-sign", (value) => { value.artifacts[1].postSign.executableSha256 = "0".repeat(64); }],
    ["updater", (value) => { value.packagedUpdater.feedUrl = "https://example.test"; }],
  ];
  for (const [label, mutate] of mutations) {
    const verification = windowsLocalVerification(releasePlan);
    mutate(verification);
    assert.throws(() => assertLocalVerification(releasePlan, verification), new RegExp(label, "i"));
  }
  const absentPublisherInput = windowsLocalVerification(releasePlan);
  absentPublisherInput.approvedPublishers = [];
  assert.throws(() => assertLocalVerification(releasePlan, absentPublisherInput), /explicit non-empty approved publisher list/);

  for (const field of ["subject", "issuer", "serialNumber", "sha256Thumbprint", "notBefore", "notAfter"]) {
    const missingSignerField = windowsLocalVerification(releasePlan);
    delete missingSignerField.artifacts[0].authenticode.signerCertificate[field];
    assert.throws(() => assertLocalVerification(releasePlan, missingSignerField), /signer certificate/i);
  }
});

test("Windows 1.2.45 and later require ARM64 NSIS verification bound to the exact signed EXE", () => {
  for (const version of ["1.2.44", "1.2.45", "1.3.0"]) {
    const plan = windowsPlan(version);
    const evidence = windowsLocalVerification(plan);
    const arm64 = evidence.artifacts.find(({ arch, type }) => arch === "arm64" && type === "exe");
    assert.equal(assertLocalVerification(plan, evidence).result, "passed");
    arm64.nsisPayload.executableSha256 = "0".repeat(64);
    if (version !== "1.2.44") assert.throws(() => assertLocalVerification(plan, evidence), /ARM64 NSIS payload verification/);
    delete arm64.nsisPayload;
    if (version === "1.2.44") assert.equal(assertLocalVerification(plan, evidence).result, "passed");
    else assert.throws(() => assertLocalVerification(plan, evidence), /ARM64 NSIS payload verification/);
  }
});

test("Windows canary requires aggregate passed runs bound to both architecture EXEs", () => {
  const releasePlan = windowsPlan();
  assert.equal(assertCanary(releasePlan, windowsCanary(releasePlan)).result, "passed");
  const missing = windowsCanary(releasePlan);
  missing.runs.pop();
  assert.throws(() => assertCanary(releasePlan, missing), /exactly one run per architecture/);
  const mismatched = windowsCanary(releasePlan);
  mismatched.runs[0].artifactSha256 = "0".repeat(64);
  assert.throws(() => assertCanary(releasePlan, mismatched), /missing or mismatched for arm64/);
  const duplicateExtra = windowsCanary(releasePlan);
  duplicateExtra.runs.push(structuredClone(duplicateExtra.runs[0]));
  assert.throws(() => assertCanary(releasePlan, duplicateExtra), /exactly one run per architecture/);

  const mutations = [
    ["physical", (value) => { value.runs[0].machineKind = "virtual"; }],
    ["native arm64", (value) => { value.runs[0].nativeArchitecture = "x64"; }],
    ["non-emulated", (value) => { value.runs[0].emulated = true; }],
    ["unique non-empty", (value) => { value.runs[0].machineId = ""; }],
    ["unique non-empty", (value) => { value.runs[1].machineId = value.runs[0].machineId; }],
    ["unique non-empty", (value) => { value.runs[1].runId = value.runs[0].runId; }],
    ["unique non-empty", (value) => { value.runs[1].machineId = ` ${value.runs[0].machineId} `; }],
    ["unique non-empty", (value) => { value.runs[1].runId = ` ${value.runs[0].runId} `; }],
    ["missing or mismatched", (value) => { value.runs[0].runId = " "; }],
    ["publisherIdentity", (value) => { value.runs[0].checks.publisherIdentity = "failed"; }],
  ];
  for (const [label, mutate] of mutations) {
    const canaryEvidence = windowsCanary(releasePlan);
    mutate(canaryEvidence);
    assert.throws(() => assertCanary(releasePlan, canaryEvidence), new RegExp(label, "i"));
  }
});

test("stable Windows promotion accepts only the complete platform-specific evidence chain", () => {
  const releasePlan = windowsPlan();
  assert.equal(assertPromotionEvidence(releasePlan, windowsPromotionEvidence(releasePlan)).platform, "windows");
  const candidate = windowsPromotionEvidence(releasePlan);
  candidate.localVerification.releaseState = "candidate";
  assert.throws(() => assertPromotionEvidence(releasePlan, candidate), /rejects candidate/);
  const macCanary = windowsPromotionEvidence(releasePlan);
  macCanary.canary = canary();
  assert.throws(() => assertPromotionEvidence(releasePlan, macCanary), /Windows canary schema/);
});

test("Windows rejects macOS evidence and all Apple-only promotion exceptions", () => {
  const releasePlan = windowsPlan();
  assert.throws(() => assertLocalVerification(releasePlan, localVerification()), /Windows local verification schema/);
  const evidence = createEvidence({ plan: releasePlan, commit: "abc", localVerification: windowsLocalVerification(releasePlan), canary: windowsCanary(releasePlan) });
  assert.throws(() => assertPromotionEvidence(releasePlan, evidence, { notarizationExceptionReason: "Audited but forbidden Windows Apple exception" }), /only for macOS/);
  assert.throws(() => assertPromotionEvidence(releasePlan, evidence, { preCanaryExceptionReason: "Audited but forbidden Windows pre-canary exception" }), /restricted to Windows Stable >=1\.2\.46/);
});
