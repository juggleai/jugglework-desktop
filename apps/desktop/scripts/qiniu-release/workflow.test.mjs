import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parse as parseYaml } from "yaml";

import { CANARY_SCHEMA, EXPECTED_BUNDLE_ID, EXPECTED_TEAM_ID, LOCAL_VERIFICATION_SCHEMA, assertRecordedPromotion, createEvidence, withEvidenceResults } from "./evidence.mjs";
import { readBackDigest } from "./cdn.mjs";
import { CHANNEL_MANIFEST_CACHE_CONTROL, RELEASE_CDN_ORIGIN, publicUrl } from "./constants.mjs";
import { BOOTSTRAP } from "./bootstrap.mjs";
import { metadataForBuffer } from "./metadata.mjs";
import { preflightImmutable, promoteChannel, recoverPromotionLock, uploadVersion, verifyCdn } from "./workflow.mjs";
import { STANDING_POLICY_SCOPE, standingPolicyException } from "./standing-policy.mjs";

const standing = {
  standingPolicy: STANDING_POLICY_SCOPE,
  preCanaryExceptionReason: "Operator selected standing policy to omit only absent real-client upgrade canary for this release",
  metadataExceptionReason: "Operator selected standing policy to omit only mutable Cache-Control metadata mutation and validation for this release",
};

function object(key, content, type = "artifact") {
  return {
    key, url: publicUrl(key), name: key.split("/").at(-1), path: `/dist/${key.split("/").at(-1)}`, type,
    content: type === "manifest" ? content : undefined, ...metadataForBuffer(content, key),
  };
}

function fixturePlan(version = "1.2.15") {
  const root = `jugglework/releases/v${version}/mac/arm64`;
  const objects = [
    object(`${root}/jugglework-mac-arm64-${version}.zip`, "zip"),
    object(`${root}/jugglework-mac-arm64-${version}.dmg`, "dmg"),
    object(`${root}/jugglework-mac-arm64-${version}.zip.blockmap`, "zip-blockmap"),
    object(`${root}/jugglework-mac-arm64-${version}.dmg.blockmap`, "dmg-blockmap"),
  ];
  const manifest = object(`jugglework/releases/v${version}/mac/latest-mac.yml`, `version: ${version}\n`, "manifest");
  return {
    version, channel: "stable", platform: "mac", architectures: ["arm64"], objects, manifest,
    channelManifest: { key: "jugglework/releases/stable/mac/latest-mac.yml", url: publicUrl("jugglework/releases/stable/mac/latest-mac.yml") },
  };
}

function createFakeQiniu(initial = new Map()) {
  const state = new Map(initial);
  const calls = [];
  let putTime = 1_000;
  return {
    state, calls,
    async stat(key) { calls.push(["stat", key]); return state.get(key) ?? null; },
    async uploadFile(key, localPath, mime, options) {
      calls.push(["uploadFile", key, localPath, mime, options]);
      const source = fixturePlan().objects.find((item) => item.key === key);
      state.set(key, { size: source.size, etag: source.etag });
    },
    async uploadContent(key, content, mime, options) {
      calls.push(["uploadContent", key, content, mime, options]);
      putTime += 1;
      state.set(key, { ...metadataForBuffer(content, key), putTime: String(putTime) });
    },
    async setCacheControl(key, cacheControl, expected) {
      calls.push(["setCacheControl", key, cacheControl, expected]);
      const existing = state.get(key);
      if (!existing || existing.size !== expected.size || existing.etag !== expected.etag || existing.putTime !== expected.putTime) throw new Error("conditional metadata mismatch");
      const updated = { ...existing, cacheControl };
      state.set(key, updated);
      return updated;
    },
    async readContent(key) {
      calls.push(["readContent", key]);
      return state.get(key)?.content ?? null;
    },
    async delete(key) { calls.push(["delete", key]); state.delete(key); },
  };
}

function verifiedEvidence(plan) {
  const localVerification = {
    schema: LOCAL_VERIFICATION_SCHEMA, schemaVersion: 1, producer: "verify-packaged-macos", version: plan.version, platform: "mac",
    architectures: plan.architectures, verifiedAt: "2026-09-08T00:00:00.000Z", releaseState: "release",
    credentialState: "available",
    identity: { bundleIdentifier: EXPECTED_BUNDLE_ID, teamIdentifier: EXPECTED_TEAM_ID },
    codesign: { status: "accepted", deep: true, strict: true }, hardenedRuntime: { status: "enabled" },
    notarization: { status: "accepted", submissionId: "notary-id" }, staple: { status: "validated" }, gatekeeper: { status: "accepted" },
    dmg: {
      signature: { status: "accepted", teamIdentifier: EXPECTED_TEAM_ID },
      notarization: { status: "accepted", submissionId: "dmg-notary-id" },
      staple: { status: "validated" },
      gatekeeper: { status: "accepted" },
      image: { status: "verified" },
    },
    artifacts: plan.objects.map((item) => ({ name: item.name, size: item.size, sha256: item.sha256, sha512: item.sha512, etag: item.etag })),
    manifest: { name: "latest-mac.yml", size: plan.manifest.size, sha256: plan.manifest.sha256, sha512: plan.manifest.sha512, etag: plan.manifest.etag },
    ...(plan.origin ? { packagedUpdater: Object.fromEntries(["app", "zip", "dmg"].map((kind) => [kind, {
      provider: "generic", url: `${plan.origin}/jugglework/releases/stable/mac`, monotonic: true,
    }])) } : {}),
  };
  const canary = {
    schema: CANARY_SCHEMA, schemaVersion: 1, producer: "jugglework-macos-update-canary", result: "passed", channel: plan.channel,
    sourceVersion: "1.2.14", targetVersion: plan.version, feedUrl: plan.manifest.url, runId: "canary-run", verifiedAt: "2026-09-08T01:00:00.000Z",
    architectures: plan.architectures, manifestSha256: plan.manifest.sha256,
    checks: { cleanClient: "passed", updateDiscovered: "passed", download: "passed", install: "passed", restart: "passed", installedVersion: plan.version, userData: "preserved", workspaceAccess: "preserved", permissions: "preserved" },
    network: { manifestOrigin: "https://downloads.jugglechat.cn", artifactOrigin: "https://downloads.jugglechat.cn" },
  };
  const qiniuChecks = [...plan.objects, plan.manifest].map((item) => ({ key: item.key, size: item.size, etag: item.etag, verified: true }));
  const cdnChecks = [...plan.objects, plan.manifest].map((item) => ({ key: item.key, url: item.url, https: true, mime: item.mime, contentLength: item.size, range: true, size: item.size, sha256: item.sha256, sha512: item.sha512 }));
  return withEvidenceResults(createEvidence({ plan, commit: plan.origin ? "a".repeat(40) : "abc123", localVerification, canary, timestamps: { createdAt: "2026-09-08T00:00:00.000Z" } }), {
    workflow: {
      immutable: { status: "verified", qiniuChecks, verifiedAt: "2026-09-08T02:00:00.000Z" },
      cdn: { status: "verified", qiniuChecks, cdnChecks, verifiedAt: "2026-09-08T03:00:00.000Z" },
    },
  }, "2026-09-08T03:00:00.000Z");
}

function bootstrapFixture() {
  const plan = fixturePlan("1.2.41");
  plan.origin = RELEASE_CDN_ORIGIN;
  for (const item of [...plan.objects, plan.manifest, plan.channelManifest]) item.url = publicUrl(item.key, plan.origin);
  const evidence = verifiedEvidence(plan);
  evidence.canary = null;
  const immutable = new Map([...plan.objects, plan.manifest].map((item, index) => [item.url, {
    ...item, content: ["zip", "dmg", "zip-blockmap", "dmg-blockmap", plan.manifest.content][index],
  }]));
  const qiniu = createFakeQiniu(new Map([...immutable.values()].map((item) => [item.key, item])));
  qiniu.bucket = "jugglework";
  qiniu.assertObjectAbsent = async (key) => {
    qiniu.calls.push(["absence", key]);
    if (qiniu.state.has(key)) throw new Error("object exists");
  };
  const options = { ...standing, bootstrap: BOOTSTRAP, qiniu,
    refresh: async (urls) => qiniu.calls.push(["refresh", ...urls]),
    fetchImpl: async (url, request) => {
      const object = immutable.get(url) ?? (qiniu.state.has(plan.channelManifest.key) && !immutable.has(url) ? plan.manifest : null);
      if (!object) return Response.json({ error: "Document not found" }, { status: 404 });
      const range = request.headers?.Range;
      return new Response(request.method === "HEAD" ? null : range ? object.content.slice(0, 1) : object.content, {
        status: range ? 206 : 200,
        headers: { "content-type": object.mime, "content-length": range ? 1 : object.size,
          "cache-control": "public, max-age=31536000", ...(range ? { "content-range": `bytes 0-0/${object.size}` } : {}) },
      });
    },
  };
  return { plan, evidence, qiniu, options };
}

test("first new Stable requires two absence proofs, insert-only and exact public read-back", async () => {
  const { plan, evidence, qiniu, options } = bootstrapFixture();
  const result = await promoteChannel(plan, evidence, options);
  assert.equal(result.bootstrap.preLock.httpStatus, 404);
  assert.equal(result.bootstrap.postLock.qiniu, "object_absent");
  assert.equal(Object.hasOwn(result.lock, "expectedPreviousChannelDigest"), false);
  assert.deepEqual(qiniu.calls.find(([op, key]) => op === "uploadContent" && key === plan.channelManifest.key).at(-1), { overwrite: false });
  assert.equal(qiniu.calls.filter(([op]) => op === "absence").length, 4);
  assert.equal(qiniu.calls.some(([op]) => op === "setCacheControl"), false);
  assert.equal(result.mutableCdn.sha256, plan.manifest.sha256);
  assert.equal(result.workflow.canary, "skipped_by_standing_policy");
  const { workflow, releasePolicy, ...promotion } = result;
  const recorded = withEvidenceResults(evidence, { releasePolicy, workflow: { ...workflow,
    promotion: { ...promotion, status: "verified", promotedAt: result.readBack.checkedAt },
  } });
  assertRecordedPromotion(plan, recorded);
  delete recorded.workflow.promotion.bootstrap;
  assert.throws(() => assertRecordedPromotion(plan, recorded), /requires bootstrap evidence/);
});

test("first new Stable fails closed on wrong public status, post-lock race, or insert collision", async () => {
  for (const scenario of ["5xx", "unrelated 404", "post-lock", "insert collision"]) {
    const { plan, evidence, qiniu, options } = bootstrapFixture();
    const fetch = options.fetchImpl;
    const upload = qiniu.uploadContent;
    qiniu.uploadContent = async (key, ...args) => {
      if (scenario === "insert collision" && key === plan.channelManifest.key) {
        assert.equal(args.at(-1).overwrite, false);
        qiniu.state.set(key, { etag: "other-writer" });
        throw new Error("insert collided");
      }
      await upload(key, ...args);
      if (scenario === "post-lock" && /\.lock$/.test(key)) qiniu.state.set(plan.channelManifest.key, { etag: "other-writer" });
    };
    options.fetchImpl = (url, request) => url !== plan.channelManifest.url ? fetch(url, request)
      : scenario === "5xx" ? new Response(null, { status: 503 })
        : scenario === "unrelated 404" ? Response.json({ error: "routing error" }, { status: 404 }) : fetch(url, request);
    await assert.rejects(promoteChannel(plan, evidence, options), /HTTP 404|does not prove|object exists|insert collided/);
    assert.equal(qiniu.calls.some(([op]) => op === "refresh"), false);
    assert.equal(qiniu.calls.some(([op, key]) => op === "uploadContent" && key === plan.channelManifest.key), false);
    if (scenario === "post-lock" || scenario === "insert collision") assert.equal(qiniu.state.get(plan.channelManifest.key).etag, "other-writer");
  }
});

test("immutable preflight distinguishes absent, matching resume, and mismatch", async () => {
  const target = fixturePlan().objects[0];
  assert.equal((await preflightImmutable([target], { qiniu: createFakeQiniu(), resume: false }))[0].action, "upload");
  const matching = createFakeQiniu(new Map([[target.key, { size: target.size, etag: target.etag }]]));
  assert.equal((await preflightImmutable([target], { qiniu: matching, resume: true }))[0].action, "skip-matching");
  await assert.rejects(preflightImmutable([target], { qiniu: matching, resume: false }), /already exists/);
  const mismatch = createFakeQiniu(new Map([[target.key, { size: target.size + 1, etag: target.etag }]]));
  await assert.rejects(preflightImmutable([target], { qiniu: mismatch, resume: true }), /mismatch/);
});

test("CDN verification binds each digest result to its immutable object key", async () => {
  const plan = fixturePlan();
  const initial = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }]));
  const result = await verifyCdn(plan, {
    qiniu: createFakeQiniu(initial),
    verifyObject: async (object) => ({ url: object.url, sha256: object.sha256 }),
  });
  assert.deepEqual(
    result.cdnChecks.map((check) => ({ key: check.key, url: check.url })),
    [...plan.objects, plan.manifest].map((item) => ({ key: item.key, url: item.url })),
  );
});

test("partial resume skips exact objects and uploads manifest after all binaries", async () => {
  const plan = fixturePlan();
  const existing = plan.objects[0];
  const qiniu = createFakeQiniu(new Map([[existing.key, { size: existing.size, etag: existing.etag }]]));
  const events = [];
  await uploadVersion(plan, { qiniu, resume: true, onEvent: (event) => events.push(event) });
  assert.equal(qiniu.calls.some((call) => call[0] === "uploadFile" && call[1] === existing.key), false);
  assert.equal(events.at(-1).type, "upload-manifest");
  assert.deepEqual(qiniu.calls.find((call) => call[0] === "uploadContent")[4], { overwrite: false });
});

test("resume is exact-only and never overwrites a mismatched partial upload", async () => {
  const plan = fixturePlan();
  const corrupt = plan.objects[2];
  const qiniu = createFakeQiniu(new Map([[corrupt.key, { size: corrupt.size, etag: "wrong" }]]));
  await assert.rejects(uploadVersion(plan, { qiniu, resume: true }), /mismatch/);
  assert.equal(qiniu.calls.some((call) => call[0].startsWith("upload")), false);
});

test("lock contention fails before channel mutation", async () => {
  const plan = fixturePlan();
  const lockKey = "jugglework/releases/locks/stable-mac.lock";
  const qiniu = createFakeQiniu(new Map([[lockKey, { size: 10, etag: "held", putTime: "123" }]]));
  await assert.rejects(promoteChannel(plan, verifiedEvidence(plan), { qiniu, refresh: async () => {}, readBack: async () => ({}) }), /Promotion lock is held.*putTime=123/);
  assert.equal(qiniu.calls.some((call) => call[0] === "uploadContent"), false);
});

test("lock recovery re-stats ownership before delete and emits durable audit events", async () => {
  const lockKey = "jugglework/releases/locks/stable-mac.lock";
  const lock = { size: 10, etag: "held", putTime: "123" };
  const qiniu = createFakeQiniu(new Map([[lockKey, lock]]));
  const audit = [];
  await recoverPromotionLock({ channel: "stable", qiniu, reason: "CI publisher was confirmed terminated", actor: "operator", onAudit: async (event) => audit.push(event) });
  assert.deepEqual(audit.map((event) => event.status), ["authorized", "completed"]);
  assert.equal(qiniu.state.has(lockKey), false);

  const raced = createFakeQiniu(new Map([[lockKey, lock]]));
  let observations = 0;
  const originalStat = raced.stat;
  raced.stat = async (key) => {
    const value = await originalStat.call(raced, key);
    observations += 1;
    return observations === 2 ? { ...value, etag: "replacement" } : value;
  };
  await assert.rejects(recoverPromotionLock({ channel: "stable", qiniu: raced, reason: "CI publisher was confirmed terminated", onAudit: async () => {} }), /changed after inspection/);
  assert.equal(raced.calls.some((call) => call[0] === "delete"), false);
});

test("lock recovery dry-run does not delete or emit a completed audit", async () => {
  const lockKey = "jugglework/releases/locks/stable-mac.lock";
  const qiniu = createFakeQiniu(new Map([[lockKey, { size: 10, etag: "held", putTime: "123" }]]));
  const events = [];
  const result = await recoverPromotionLock({ channel: "stable", qiniu, reason: "CI publisher was confirmed terminated", dryRun: true, onAudit: async (event) => events.push(event) });
  assert.equal(result.observedPutTime, "123");
  assert.equal(qiniu.state.has(lockKey), true);
  assert.deepEqual(events, []);
});

test("Windows immutable upload fails closed on absent local verification before Qiniu calls", async () => {
  const plan = { ...fixturePlan("1.2.18"), platform: "windows", architectures: ["arm64", "x64"] };
  const qiniu = createFakeQiniu();
  await assert.rejects(uploadVersion(plan, { qiniu }), /evidence schema|local verification/i);
  assert.deepEqual(qiniu.calls, []);
});

test("lock recovery is isolated by Windows platform", async () => {
  const lockKey = "jugglework/releases/locks/stable-windows.lock";
  const qiniu = createFakeQiniu(new Map([[lockKey, { size: 10, etag: "held", putTime: "123" }]]));
  const result = await recoverPromotionLock({
    channel: "stable",
    platform: "windows",
    qiniu,
    reason: "Windows publisher was confirmed terminated",
    dryRun: true,
  });
  assert.equal(result.platform, "windows");
  assert.equal(result.lockKey, lockKey);
  assert.equal(qiniu.calls[0][1], lockKey);
});

test("missing machine verification or canary makes no Qiniu calls", async () => {
  const plan = fixturePlan();
  for (const mutate of [(e) => { e.localVerification = null; }, (e) => { e.canary.result = "failed"; }]) {
    const evidence = verifiedEvidence(plan);
    mutate(evidence);
    const qiniu = createFakeQiniu();
    await assert.rejects(promoteChannel(plan, evidence, { qiniu, refresh: async () => {}, readBack: async () => ({}) }), /verification|canary/i);
    assert.deepEqual(qiniu.calls, []);
  }
});

test("promotion order is lock, verification, overwrite, cache metadata, refresh, read-back, unlock", async () => {
  const plan = fixturePlan();
  const initial = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }]));
  const qiniu = createFakeQiniu(initial);
  const events = [];
  const readBackCalls = [];
  const result = await promoteChannel(plan, verifiedEvidence(plan), {
    qiniu, refresh: async () => {}, readBack: async (...args) => { readBackCalls.push(args); return { converged: true }; }, onEvent: (event) => events.push(event.type),
  });
  assert.deepEqual(events, ["lock-acquire", "channel-upload", "channel-cache-control", "cdn-refresh", "channel-readback", "lock-release"]);
  assert.equal(readBackCalls[0][2].expectedSize, plan.manifest.size);
  assert.deepEqual(qiniu.calls.find((call) => call[0] === "uploadContent" && call[1] === plan.channelManifest.key)[4], { overwrite: true });
  assert.deepEqual(qiniu.calls.find((call) => call[0] === "setCacheControl"), [
    "setCacheControl",
    plan.channelManifest.key,
    CHANNEL_MANIFEST_CACHE_CONTROL,
    { size: plan.manifest.size, etag: plan.manifest.etag, putTime: "1002" },
  ]);
  assert.deepEqual(result.cacheControl, {
    key: plan.channelManifest.key,
    value: CHANNEL_MANIFEST_CACHE_CONTROL,
    size: plan.manifest.size,
    etag: plan.manifest.etag,
    verified: true,
  });
  assert.equal(qiniu.state.has("jugglework/releases/locks/stable-mac.lock"), false);
  const lockCall = qiniu.calls.find((call) => call[0] === "uploadContent" && call[1].endsWith(".lock"));
  const lock = JSON.parse(lockCall[2]);
  assert.equal(lock.expectedPreviousChannelDigest, null);
  assert.equal(lock.candidateDigest, plan.manifest.sha256);
});

test("promotion lock records previous digest and refuses channel races before overwrite", async () => {
  const plan = fixturePlan();
  const previous = "version: 1.2.14\n";
  const initial = new Map([
    ...[...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }]),
    [plan.channelManifest.key, { ...metadataForBuffer(previous, plan.channelManifest.key), content: Buffer.from(previous) }],
  ]);
  const qiniu = createFakeQiniu(initial);
  const originalRead = qiniu.readContent;
  let reads = 0;
  qiniu.readContent = async (key) => {
    const value = await originalRead.call(qiniu, key);
    reads += 1;
    return reads === 2 ? Buffer.from("version: raced\n") : value;
  };
  await assert.rejects(promoteChannel(plan, verifiedEvidence(plan), {
    qiniu, refresh: async () => {}, readBack: async () => ({}),
  }), /changed after lock acquisition/);
  assert.equal(qiniu.calls.some((call) => call[0] === "uploadContent" && call[1] === plan.channelManifest.key), false);
  assert.equal(qiniu.state.has("jugglework/releases/locks/stable-mac.lock"), false);
  const lock = JSON.parse(qiniu.calls.find((call) => call[0] === "uploadContent" && call[1].endsWith(".lock"))[2]);
  assert.equal(lock.expectedPreviousChannelDigest, metadataForBuffer(previous, plan.channelManifest.key).sha256);
  assert.equal(lock.candidateDigest, plan.manifest.sha256);
});

test("promotion revalidates lock ownership immediately before channel overwrite", async () => {
  const plan = fixturePlan();
  const initial = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }]));
  const qiniu = createFakeQiniu(initial);
  const originalStat = qiniu.stat;
  let lockStats = 0;
  qiniu.stat = async (key) => {
    const value = await originalStat.call(qiniu, key);
    if (key.endsWith(".lock") && value) {
      lockStats += 1;
      if (lockStats === 2) return { ...value, etag: "stolen" };
    }
    return value;
  };
  await assert.rejects(promoteChannel(plan, verifiedEvidence(plan), {
    qiniu, refresh: async () => {}, readBack: async () => ({}),
  }), /ownership changed before channel overwrite/);
  assert.equal(qiniu.calls.some((call) => call[0] === "uploadContent" && call[1] === plan.channelManifest.key), false);
  assert.equal(qiniu.state.has("jugglework/releases/locks/stable-mac.lock"), true);
});

for (const version of ["1.2.31", "1.2.32", "1.2.33", "1.2.34"]) {
test(`${version} approved predecessor digest rejects wrong or absent channels before lock acquisition`, async () => {
  const plan = fixturePlan(version);
  for (const predecessor of [null, Buffer.from("version: unexpected\n")]) {
    const qiniu = createFakeQiniu();
    qiniu.readContent = async () => predecessor;
    await assert.rejects(promoteChannel(plan, verifiedEvidence(plan), {
      qiniu, refresh: async () => {}, expectedPreviousChannelDigest: "a".repeat(64),
      metadataExceptionReason: "Operator authorized only the Cache-Control metadata exception",
    }), /approved predecessor digest/);
    assert.equal(qiniu.calls.some(([method]) => method === "uploadContent"), false);
  }
  for (const digest of [null, "", "not-a-digest", "A".repeat(64)]) {
    const qiniu = createFakeQiniu();
    await assert.rejects(promoteChannel(plan, verifiedEvidence(plan), {
      qiniu, expectedPreviousChannelDigest: digest,
    }), /Expected predecessor/);
    assert.deepEqual(qiniu.calls, []);
  }
});

test(`${version} approved predecessor preserves lock race checks and records the approved digest`, async () => {
  const plan = fixturePlan(version);
  const previous = Buffer.from("version: 1.2.30\n");
  const digest = metadataForBuffer(previous, "latest-mac.yml").sha256;
  for (const race of [false, true]) {
    const qiniu = createFakeQiniu(new Map([...plan.objects, plan.manifest].map((item) => [item.key, item])));
    let reads = 0;
    qiniu.readContent = async () => ++reads === 2 && race ? Buffer.from("version: changed\n") : previous;
    const options = {
      qiniu, expectedPreviousChannelDigest: digest,
      metadataExceptionReason: "Operator authorized only the Cache-Control metadata exception",
      refresh: async () => {}, readBack: async () => ({ sha256: plan.manifest.sha256, size: plan.manifest.size }),
    };
    if (race) await assert.rejects(promoteChannel(plan, verifiedEvidence(plan), options), /changed after lock acquisition/);
    else await promoteChannel(plan, verifiedEvidence(plan), options);
    const lock = JSON.parse(qiniu.calls.find(([method, key]) => method === "uploadContent" && key.endsWith(".lock"))[2]);
    assert.equal(lock.expectedPreviousChannelDigest, digest);
    assert.equal(qiniu.calls.some(([method, key]) => method === "uploadContent" && key === plan.channelManifest.key), !race);
  }
});
}

test("production scheduler serializes channel/platform publishers without cancellation", async () => {
  const workflow = await readFile(new URL("../../../../.github/workflows/qiniu-desktop-release.yml", import.meta.url), "utf8");
  assert.match(workflow, /^concurrency:\s*\n  group: qiniu-desktop-release-\$\{\{ inputs\.channel \}\}-\$\{\{ inputs\.platform \}\}\s*\n  cancel-in-progress: false\s*$/m);
});

test("exact continuation shares the existing production job and validates before qshell authentication", async () => {
  const workflow = parseYaml(await readFile(new URL("../../../../.github/workflows/qiniu-desktop-release.yml", import.meta.url), "utf8"));
  const job = workflow.jobs["promote-existing-macos-arm64"];
  assert.equal(job.environment, "qiniu-desktop-release");
  assert.equal(job.if, "inputs.mode == 'promotion-only'");
  const index = (pattern) => job.steps.findIndex((step) => pattern.test(step.run ?? ""));
  const versionGate = index(/false:true\) test "\$VERSION" = 1\.2\.46/);
  const validate = index(/promotion-continuation\.mjs --validate-only/);
  const authenticate = index(/qshell account/);
  const verify = index(/promotion-continuation\.mjs --verify-only/);
  assert.ok(versionGate >= 0 && versionGate < validate && validate < authenticate && authenticate < verify);
  assert.match(job.steps[verify].run, /test "\$VERIFICATION_ONLY" = false\s+node apps\/desktop\/scripts\/qiniu-release\/promotion-continuation\.mjs\n/);
});

test("promotion-only installs the source-pinned pnpm under Node 24 without a conflicting action version", async () => {
  const workflow = parseYaml(await readFile(new URL("../../../../.github/workflows/qiniu-desktop-release.yml", import.meta.url), "utf8"));
  const steps = workflow.jobs["promote-existing-macos-arm64"].steps;
  const nodeIndex = steps.findIndex((step) => step.uses === "actions/setup-node@v6");
  const pnpmIndex = steps.findIndex((step) => step.uses === "pnpm/action-setup@v4");
  const installIndex = steps.findIndex((step) => step.run === "pnpm install --frozen-lockfile --ignore-scripts");
  assert.ok(nodeIndex >= 0 && nodeIndex < pnpmIndex && pnpmIndex < installIndex);
  assert.equal(steps[nodeIndex].with["node-version"], 24);
  assert.equal(steps[nodeIndex].with.cache, undefined);
  assert.equal(steps[pnpmIndex].with?.version, undefined);
  assert.equal(steps[pnpmIndex].with?.["package_json_file"], undefined);
  const root = JSON.parse(await readFile(new URL("../../../../package.json", import.meta.url), "utf8"));
  assert.match(root.packageManager, /^pnpm@\d+\.\d+\.\d+\+sha512\.[a-f0-9]{128}$/);
});

test("records the narrowly scoped notarization exception in promotion output", async () => {
  const plan = fixturePlan();
  const evidence = verifiedEvidence(plan);
  evidence.localVerification.releaseState = "candidate";
  evidence.localVerification.credentialState = "missing";
  evidence.localVerification.notarization = { status: "unavailable" };
  evidence.localVerification.staple = { status: "unavailable" };
  evidence.localVerification.gatekeeper = { status: "unavailable" };
  const initial = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }]));
  const reason = "Operator explicitly authorized one-time unnotarized stable 1.2.15 publication";
  const result = await promoteChannel(plan, evidence, {
    qiniu: createFakeQiniu(initial),
    refresh: async () => {},
    readBack: async () => ({ sha256: plan.manifest.sha256, size: plan.manifest.size }),
    notarizationExceptionReason: reason,
  });
  assert.deepEqual(result.notarizationException, { scope: "stable-1.2.15-only", reason });
  assert.equal(result.preCanaryException, null);
});

test("records both stable 1.2.16 pre-canary candidate exceptions", async () => {
  const plan = fixturePlan("1.2.16");
  const evidence = verifiedEvidence(plan);
  evidence.localVerification.releaseState = "candidate";
  evidence.localVerification.credentialState = "missing";
  evidence.localVerification.notarization = { status: "unavailable" };
  evidence.localVerification.staple = { status: "unavailable" };
  evidence.localVerification.gatekeeper = { status: "unavailable" };
  evidence.canary = null;
  const initial = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }]));
  const notarizationReason = "Operator authorized unnotarized stable 1.2.16 for the live upgrade validation";
  const preCanaryReason = "Operator authorized exposing stable 1.2.16 before validating the live 1.2.15 upgrade";
  const result = await promoteChannel(plan, evidence, {
    qiniu: createFakeQiniu(initial),
    refresh: async () => {},
    readBack: async () => ({ sha256: plan.manifest.sha256, size: plan.manifest.size }),
    notarizationExceptionReason: notarizationReason,
    preCanaryExceptionReason: preCanaryReason,
  });
  assert.deepEqual(result.notarizationException, { scope: "stable-1.2.16-only", reason: notarizationReason });
  assert.deepEqual(result.preCanaryException, { scope: "stable-1.2.16-only", reason: preCanaryReason });
});

test("records both stable 1.2.18 macOS exceptions with the corrected scope", async () => {
  const plan = fixturePlan("1.2.18");
  const evidence = verifiedEvidence(plan);
  evidence.localVerification.releaseState = "candidate";
  evidence.localVerification.credentialState = "missing";
  evidence.localVerification.notarization = { status: "unavailable" };
  evidence.localVerification.staple = { status: "unavailable" };
  evidence.localVerification.gatekeeper = { status: "unavailable" };
  evidence.canary = null;
  const initial = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }]));
  const notarizationReason = "Operator authorized unnotarized stable 1.2.18 after correcting the release version";
  const preCanaryReason = "Operator authorized stable 1.2.18 promotion without a local macOS canary for this release only";
  const result = await promoteChannel(plan, evidence, {
    qiniu: createFakeQiniu(initial),
    refresh: async () => {},
    readBack: async () => ({ sha256: plan.manifest.sha256, size: plan.manifest.size }),
    notarizationExceptionReason: notarizationReason,
    preCanaryExceptionReason: preCanaryReason,
  });
  assert.deepEqual(result.notarizationException, { scope: "stable-1.2.18-only", reason: notarizationReason });
  assert.deepEqual(result.preCanaryException, { scope: "stable-1.2.18-only", reason: preCanaryReason });
});

test("records both stable 1.2.19 macOS exceptions with exact release scope", async () => {
  const plan = fixturePlan("1.2.19");
  const evidence = verifiedEvidence(plan);
  evidence.localVerification.releaseState = "candidate";
  evidence.localVerification.credentialState = "missing";
  evidence.localVerification.notarization = { status: "unavailable" };
  evidence.localVerification.staple = { status: "unavailable" };
  evidence.localVerification.gatekeeper = { status: "unavailable" };
  evidence.canary = null;
  const initial = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }]));
  const notarizationReason = "Operator authorized stable macOS 1.2.19 without production notarization for this release only";
  const preCanaryReason = "Operator authorized stable macOS 1.2.19 without a local installation canary for this release only";
  const result = await promoteChannel(plan, evidence, {
    qiniu: createFakeQiniu(initial),
    refresh: async () => {},
    readBack: async () => ({ sha256: plan.manifest.sha256, size: plan.manifest.size }),
    notarizationExceptionReason: notarizationReason,
    preCanaryExceptionReason: preCanaryReason,
  });
  assert.deepEqual(result.notarizationException, { scope: "stable-1.2.19-only", reason: notarizationReason });
  assert.deepEqual(result.preCanaryException, { scope: "stable-1.2.19-only", reason: preCanaryReason });
});

test("records both stable 1.2.20 recovery exceptions with exact release scope", async () => {
  const plan = fixturePlan("1.2.20");
  const evidence = verifiedEvidence(plan);
  evidence.localVerification.releaseState = "candidate";
  evidence.localVerification.credentialState = "missing";
  evidence.localVerification.notarization = { status: "unavailable" };
  evidence.localVerification.staple = { status: "unavailable" };
  evidence.localVerification.gatekeeper = { status: "unavailable" };
  evidence.canary = null;
  const initial = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }]));
  const notarizationReason = "Operator authorized stable macOS arm64 1.2.20 without Apple notarization for recovery only";
  const preCanaryReason = "Operator authorized stable macOS arm64 1.2.20 without a local installation canary for recovery only";
  const result = await promoteChannel(plan, evidence, {
    qiniu: createFakeQiniu(initial),
    refresh: async () => {},
    readBack: async () => ({ sha256: plan.manifest.sha256, size: plan.manifest.size }),
    notarizationExceptionReason: notarizationReason,
    preCanaryExceptionReason: preCanaryReason,
  });
  assert.deepEqual(result.notarizationException, { scope: "stable-1.2.20-only", reason: notarizationReason });
  assert.deepEqual(result.preCanaryException, { scope: "stable-1.2.20-only", reason: preCanaryReason });
});

test("failed CDN refresh or read-back fails promotion and retains the lock", async () => {
  const plan = fixturePlan();
  const initial = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }]));
  for (const dependencies of [{ refresh: async () => { throw new Error("refresh failed"); }, readBack: async () => ({}) }, { refresh: async () => {}, readBack: async () => { throw new Error("read-back failed"); } }]) {
    const qiniu = createFakeQiniu(new Map(initial));
    await assert.rejects(promoteChannel(plan, verifiedEvidence(plan), { qiniu, ...dependencies }), /failed/);
    assert.equal(qiniu.state.has("jugglework/releases/locks/stable-mac.lock"), true);
  }
});

test("failed channel Cache-Control mutation stops before CDN refresh and retains the lock", async () => {
  const plan = fixturePlan();
  const initial = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }]));
  const qiniu = createFakeQiniu(initial);
  qiniu.setCacheControl = async (...args) => {
    qiniu.calls.push(["setCacheControl", ...args]);
    throw new Error("metadata verification failed");
  };
  let externalCalls = 0;
  await assert.rejects(promoteChannel(plan, verifiedEvidence(plan), {
    qiniu,
    refresh: async () => { externalCalls += 1; },
    readBack: async () => { externalCalls += 1; },
  }), /metadata verification failed/);
  assert.equal(externalCalls, 0);
  assert.equal(qiniu.state.has("jugglework/releases/locks/stable-mac.lock"), true);
});

test("failed durable promotion evidence after read-back retains the lock", async () => {
  const plan = fixturePlan();
  const initial = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }]));
  const qiniu = createFakeQiniu(initial);
  await assert.rejects(promoteChannel(plan, verifiedEvidence(plan), {
    qiniu,
    refresh: async () => {},
    readBack: async () => ({ converged: true, sha256: plan.manifest.sha256, size: plan.manifest.size, checkedAt: "2026-09-08T03:30:00.000Z" }),
    onPromotionVerified: async () => { throw new Error("evidence persistence failed"); },
  }), /evidence persistence failed/);
  assert.equal(qiniu.state.has("jugglework/releases/locks/stable-mac.lock"), true);
});

test("indeterminate channel upload failure retains the lock", async () => {
  const plan = fixturePlan();
  const initial = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }]));
  const qiniu = createFakeQiniu(initial);
  const originalUpload = qiniu.uploadContent;
  qiniu.uploadContent = async (key, ...args) => {
    await originalUpload.call(qiniu, key, ...args);
    if (key === plan.channelManifest.key) throw new Error("upload response lost");
  };
  await assert.rejects(promoteChannel(plan, verifiedEvidence(plan), {
    qiniu,
    refresh: async () => {},
    readBack: async () => ({}),
  }), /upload response lost/);
  assert.equal(qiniu.state.has("jugglework/releases/locks/stable-mac.lock"), true);
  assert.equal(qiniu.state.has(plan.channelManifest.key), true);
});

test("promotion fails clearly when cache refresh is unavailable", async () => {
  const plan = fixturePlan();
  const qiniu = createFakeQiniu();
  await assert.rejects(promoteChannel(plan, verifiedEvidence(plan), { qiniu, readBack: async () => ({}) }), /refresh operation is unavailable/);
  assert.deepEqual(qiniu.calls, []);
});

test("stable macOS arm64 1.2.23 cache exception promotes without cache metadata, refresh, or public read-back", async () => {
  const plan = fixturePlan("1.2.23");
  const initial = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }]));
  const qiniu = createFakeQiniu(initial);
  delete qiniu.setCacheControl;
  const evidence = verifiedEvidence(plan);
  evidence.canary = null;
  const result = await promoteChannel(plan, evidence, {
    qiniu,
    preCanaryExceptionReason: "Operator authorized stable macOS arm64 1.2.23 without a local real-client upgrade canary",
    cacheExceptionReason: "Operator authorized stable macOS arm64 1.2.23 without cache expiry, refresh, or public Stable convergence validation",
  });
  assert.deepEqual(result.channelObject, { size: plan.manifest.size, etag: plan.manifest.etag, verified: true });
  assert.equal(result.cacheException.scope, "stable-1.2.23-only");
  assert.equal(qiniu.calls.some(([method]) => method === "setCacheControl"), false);
  assert.equal(qiniu.state.has("jugglework/releases/locks/stable-mac.lock"), false);
});

for (const version of ["1.2.24", "1.2.25", "1.2.26"]) {
  test(`stable macOS arm64 ${version} cache exception still verifies the channel object under lock`, async () => {
    const plan = fixturePlan(version);
    const initial = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }]));
    const qiniu = createFakeQiniu(initial);
    delete qiniu.setCacheControl;
    const evidence = verifiedEvidence(plan);
    evidence.canary = null;
    const result = await promoteChannel(plan, evidence, {
      qiniu,
      preCanaryExceptionReason: `Operator authorized stable macOS arm64 ${version} without a local real-client upgrade canary`,
      cacheExceptionReason: `Operator authorized stable macOS arm64 ${version} without cache expiry or public Stable convergence validation`,
    });
    assert.deepEqual(result.channelObject, { size: plan.manifest.size, etag: plan.manifest.etag, verified: true });
    assert.equal(result.cacheException.scope, `stable-${version}-only`);
    assert.equal(qiniu.state.has("jugglework/releases/locks/stable-mac.lock"), false);
  });
}

test("promotion fails before Qiniu calls when cache metadata management is unavailable", async () => {
  const plan = fixturePlan();
  const qiniu = createFakeQiniu();
  delete qiniu.setCacheControl;
  await assert.rejects(promoteChannel(plan, verifiedEvidence(plan), {
    qiniu,
    refresh: async () => {},
    readBack: async () => ({}),
  }), /Cache-Control metadata operation is unavailable/);
  assert.deepEqual(qiniu.calls, []);
});

for (const version of ["1.2.27", "1.2.28", "1.2.29", "1.2.30", "1.2.31", "1.2.32", "1.2.33", "1.2.34"]) {
  test(`${version} metadata-only exception refreshes and reads back under lock without metadata calls`, async () => {
    const plan = fixturePlan(version);
    const qiniu = createFakeQiniu(new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }])));
    delete qiniu.setCacheControl;
    qiniu.prepareCacheControl = async () => { throw new Error("metadata preflight must not run"); };
    const evidence = verifiedEvidence(plan);
    evidence.canary = null;
    const calls = [];
    const options = {
      qiniu, preCanaryExceptionReason: `Operator authorized stable macOS arm64 ${version} without a real-client canary`,
      metadataExceptionReason: `Operator authorized stable macOS arm64 ${version} without Qiniu cache metadata verification`,
      refresh: async (urls) => { calls.push(["refresh", urls]); },
      readBack: async (url, digest, { expectedSize }) => {
        calls.push(["readBack", url, digest, expectedSize]);
        return { sha256: digest, size: expectedSize, checkedAt: "2026-10-12T01:00:00.000Z" };
      },
      onPromotionVerified: async () => {
        assert.equal(qiniu.state.has("jugglework/releases/locks/stable-mac.lock"), true);
        assert.deepEqual(calls.map(([operation]) => operation), ["refresh", "readBack"]);
      },
    };
    const result = await promoteChannel(plan, evidence, options);
    assert.deepEqual(result.preCanaryException, { scope: `stable-${version}-only`, reason: options.preCanaryExceptionReason });
    assert.equal(result.notarizationException, null);
    assert.equal(result.cacheException, undefined);
    assert.equal(result.metadataException.scope, `stable-${version}-only`);
    assert.equal(result.metadataException.reason, options.metadataExceptionReason);
    assert.deepEqual(result.channelObject, { size: plan.manifest.size, etag: plan.manifest.etag, verified: true });
    assert.deepEqual(calls, [["refresh", [plan.channelManifest.url]], ["readBack", plan.channelManifest.url, plan.manifest.sha256, plan.manifest.size]]);
    assert.equal(qiniu.calls.some(([method]) => method === "setCacheControl"), false);
    assert.equal(qiniu.state.has("jugglework/releases/locks/stable-mac.lock"), false);
    for (const operation of ["refresh", "readBack"]) {
      const failedQiniu = createFakeQiniu(new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }])));
      const failing = { ...options, qiniu: failedQiniu, [operation]: async () => { throw new Error(`${operation} failed`); } };
      await assert.rejects(promoteChannel(plan, evidence, failing), /failed/);
      assert.equal(failedQiniu.state.has("jugglework/releases/locks/stable-mac.lock"), true);
    }
    const missingQiniu = createFakeQiniu();
    await assert.rejects(promoteChannel(plan, evidence, { ...options, qiniu: missingQiniu, refresh: undefined }), /refresh operation is unavailable/);
    assert.deepEqual(missingQiniu.calls, []);
    await assert.rejects(promoteChannel(plan, evidence, { ...options, qiniu: missingQiniu, readBack: null }), /read-back operation is unavailable/);
    assert.deepEqual(missingQiniu.calls, []);
    const persistenceQiniu = createFakeQiniu(new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }])));
    await assert.rejects(promoteChannel(plan, evidence, {
      ...options, qiniu: persistenceQiniu,
      onPromotionVerified: async () => { throw new Error("evidence persistence failed"); },
    }), /evidence persistence failed/);
    assert.equal(persistenceQiniu.state.has("jugglework/releases/locks/stable-mac.lock"), true);
  });
}

for (const version of ["1.2.30", "1.2.31", "1.2.32", "1.2.33", "1.2.34"]) {
  test(`${version} scoped exceptions preserve immutable, lock, race, and channel metadata gates`, async () => {
    const plan = fixturePlan(version);
    const evidence = verifiedEvidence(plan);
    evidence.canary = null;
    const options = {
      preCanaryExceptionReason: `Operator authorized stable macOS arm64 ${version} without a real-client canary`,
      metadataExceptionReason: `Operator authorized stable macOS arm64 ${version} without Qiniu cache metadata verification`,
      refresh: async () => { assert.fail("refresh must not run after a failed gate"); },
      readBack: async () => { assert.fail("read-back must not run after a failed gate"); },
    };
    const lockKey = "jugglework/releases/locks/stable-mac.lock";
    for (const gate of ["immutable", "lock", "ownership", "race", "channel-size", "channel-etag"]) {
      const qiniu = createFakeQiniu(new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }])));
      if (gate === "immutable") qiniu.state.get(plan.objects[0].key).etag = "wrong";
      if (gate === "lock") qiniu.state.set(lockKey, { size: 4, etag: "held", putTime: "123" });
      if (gate === "ownership") {
        const originalStat = qiniu.stat;
        let lockStats = 0;
        qiniu.stat = async (key) => {
          const value = await originalStat.call(qiniu, key);
          return key === lockKey && value && ++lockStats === 2 ? { ...value, etag: "stolen" } : value;
        };
      }
      if (gate === "race") {
        let reads = 0;
        qiniu.readContent = async () => Buffer.from(++reads === 1 ? "version: 1.2.29\n" : "version: raced\n");
      }
      if (gate.startsWith("channel-")) {
        const originalStat = qiniu.stat;
        qiniu.stat = async (key) => {
          const value = await originalStat.call(qiniu, key);
          if (key !== plan.channelManifest.key || !value) return value;
          return gate === "channel-size" ? { ...value, size: value.size + 1 } : { ...value, etag: "wrong" };
        };
      }
      await assert.rejects(promoteChannel(plan, evidence, { ...options, qiniu }), /mismatch|lock is held|ownership changed|changed after lock acquisition/);
      if (gate === "race") {
        const lock = JSON.parse(qiniu.calls.find(([method, key]) => method === "uploadContent" && key === lockKey)[2]);
        assert.equal(lock.expectedPreviousChannelDigest, metadataForBuffer("version: 1.2.29\n", plan.channelManifest.key).sha256);
        assert.equal(lock.candidateDigest, plan.manifest.sha256);
      }
      assert.equal(qiniu.calls.some(([method, key]) => method === "uploadContent" && key === plan.channelManifest.key), gate.startsWith("channel-"));
      assert.equal(qiniu.state.has(lockKey), gate === "lock" || gate === "ownership" || gate.startsWith("channel-"));
    }
  });
}

for (const version of ["1.2.31", "1.2.32", "1.2.33", "1.2.34"]) {
for (const mode of ["pre-canary", "metadata-only", "both"]) {
  test(`${version} ${mode} exception preserves independent gates and records exact scoped evidence before unlock`, async () => {
    const plan = fixturePlan(version);
    const evidence = verifiedEvidence(plan);
    if (mode !== "metadata-only") evidence.canary = null;
    const options = {
      ...(mode !== "metadata-only" ? { preCanaryExceptionReason: `Operator authorized stable macOS arm64 ${version} without a real-client canary` } : {}),
      ...(mode !== "pre-canary" ? { metadataExceptionReason: `Operator authorized stable macOS arm64 ${version} to skip only Qiniu Cache-Control metadata` } : {}),
    };
    const initial = new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }]));
    const lockKey = "jugglework/releases/locks/stable-mac.lock";
    for (const failure of [null, "public-digest", "public-size", "durable-evidence"]) {
      const qiniu = createFakeQiniu(initial);
      let refreshed = false;
      let persisted = false;
      const promotion = promoteChannel(plan, evidence, {
        ...options, qiniu,
        refresh: async () => { refreshed = true; },
        readBack: (url, digest, { expectedSize }) => readBackDigest(url, digest, {
          expectedSize, attempts: 1,
          fetchImpl: async () => {
            assert.equal(refreshed, true);
            const body = failure === "public-digest" ? plan.manifest.content.replace(version, "1.2.30") : plan.manifest.content;
            return new Response(body, { headers: { "content-length": String(expectedSize + (failure === "public-size" ? 1 : 0)) } });
          },
        }),
        onPromotionVerified: async (verified) => {
          assert.equal(qiniu.state.has(lockKey), true);
          const recorded = withEvidenceResults(evidence, { workflow: { promotion: {
            ...verified, status: "verified", promotedAt: "2026-10-27T01:00:00.000Z",
          } } });
          assertRecordedPromotion(plan, recorded);
          assert.deepEqual(verified.preCanaryException, options.preCanaryExceptionReason
            ? { scope: `stable-${version}-only`, reason: options.preCanaryExceptionReason } : null);
          assert.deepEqual(verified.metadataException, options.metadataExceptionReason
            ? { scope: `stable-${version}-only`, reason: options.metadataExceptionReason } : undefined);
          assert.equal(verified.notarizationException, null);
          assert.equal(verified.cacheException, undefined);
          if (failure === "durable-evidence") throw new Error("evidence persistence failed");
          persisted = true;
        },
      });
      if (failure) await assert.rejects(promotion, /not converged|evidence persistence failed/);
      else await promotion;
      assert.equal(persisted, failure === null);
      assert.equal(qiniu.state.has(lockKey), failure !== null);
      assert.equal(qiniu.calls.some(([method]) => method === "setCacheControl"), mode === "pre-canary");
    }
  });
}

test(`${version} needs an audited pre-canary reason and never masks an explicit failed or mismatched canary`, async () => {
  const plan = fixturePlan(version);
  for (const canary of [null, { ...verifiedEvidence(plan).canary, result: "failed" }, { ...verifiedEvidence(plan).canary, manifestSha256: "wrong" }]) {
    const evidence = verifiedEvidence(plan);
    evidence.canary = canary;
    for (const preCanaryExceptionReason of canary === null ? [""] : ["", "Operator authorized skipping only the real-client canary"]) {
      const qiniu = createFakeQiniu();
      await assert.rejects(promoteChannel(plan, evidence, {
        qiniu, preCanaryExceptionReason, metadataExceptionReason: "Operator authorized skipping only Qiniu Cache-Control metadata verification",
      }), /canary/i);
      assert.deepEqual(qiniu.calls, []);
    }
  }
});
}

for (const version of ["1.2.31", "1.2.32", "1.2.33", "1.2.34", "1.2.35"]) {
  test(`${version} unauthorized exceptions fail before any Qiniu call`, async () => {
    const plan = fixturePlan(version);
    const evidence = verifiedEvidence(plan);
    for (const options of [
      ...(version === "1.2.35" ? [{ preCanaryExceptionReason: "Operator authorized skipping the real-client canary" }] : []),
      { notarizationExceptionReason: "Operator authorized skipping Apple notarization" },
      { cacheExceptionReason: "Operator authorized skipping cache convergence" },
      ...(version === "1.2.35" ? [{ metadataExceptionReason: "Operator authorized skipping only Qiniu cache metadata verification" }] : []),
    ]) {
      const qiniu = createFakeQiniu();
      await assert.rejects(promoteChannel(plan, evidence, { ...options, qiniu }), /exception is restricted/);
      assert.deepEqual(qiniu.calls, []);
    }
  });
}

test("cache metadata preflight fails before acquiring the promotion lock", async () => {
  const plan = fixturePlan();
  const qiniu = createFakeQiniu();
  qiniu.prepareCacheControl = async () => { throw new Error("metadata credentials missing"); };
  await assert.rejects(promoteChannel(plan, verifiedEvidence(plan), {
    qiniu,
    refresh: async () => {},
    readBack: async () => ({}),
  }), /metadata credentials missing/);
  assert.deepEqual(qiniu.calls, []);
});

test("dry runs cause no Qiniu, refresh, or read-back mutation", async () => {
  const plan = fixturePlan();
  const qiniu = createFakeQiniu();
  let externalCalls = 0;
  const refresh = async () => { externalCalls += 1; };
  const readBack = async () => { externalCalls += 1; };
  assert.equal((await uploadVersion(plan, { qiniu, dryRun: true })).dryRun, true);
  const promotion = await promoteChannel(plan, verifiedEvidence(plan), { qiniu, refresh, readBack, dryRun: true });
  assert.deepEqual(promotion.cacheControl, {
    conditional: true,
    value: CHANNEL_MANIFEST_CACHE_CONTROL,
    verifiedBeforeRefresh: true,
  });
  assert.equal(promotion.refreshUrl, plan.channelManifest.url);
  assert.deepEqual(promotion.readBack, { sha256: plan.manifest.sha256, size: plan.manifest.size });
  assert.deepEqual(qiniu.calls, []);
  assert.equal(externalCalls, 0);
});

for (const version of ["1.2.35", "1.2.36"]) {
  test(`${version} standing policy retains locked promotion, refresh, full public digest and durable scoped evidence`, async () => {
    const plan = fixturePlan(version);
    const evidence = verifiedEvidence(plan);
    evidence.commit = "a".repeat(40);
    const matchingCanary = { ...evidence.canary, commit: evidence.commit,
      artifacts: plan.objects.map(({ name, sha256 }) => ({ name, sha256 })) };
    const predecessor = "version: 1.2.34\n";
    const expectedPreviousChannelDigest = metadataForBuffer(predecessor, "latest-mac.yml").sha256;
    const lockKey = "jugglework/releases/locks/stable-mac.lock";
    for (const presentCanary of [false, true]) {
      evidence.canary = presentCanary ? matchingCanary : null;
      for (const failure of [null, "predecessor", "immutable", "ownership", "race", "size", "etag", "refresh", "digest", "length", "persist"]) {
        const qiniu = createFakeQiniu(new Map([...plan.objects, plan.manifest].map((item) => [item.key, { size: item.size, etag: item.etag }])));
        qiniu.state.set(plan.channelManifest.key, { content: predecessor });
        if (failure === "immutable") qiniu.state.get(plan.objects[0].key).etag = "wrong";
        const stat = qiniu.stat;
        let lockStats = 0;
        qiniu.stat = async (key) => {
          const value = await stat(key);
          if (failure === "ownership" && key === lockKey && value && ++lockStats === 2) return { ...value, etag: "stolen" };
          if (key === plan.channelManifest.key && value && !value.content) {
            if (failure === "size") return { ...value, size: value.size + 1 };
            if (failure === "etag") return { ...value, etag: "wrong" };
          }
          return value;
        };
        if (failure === "race") {
          let reads = 0;
          qiniu.readContent = async () => ++reads === 1 ? predecessor : "raced";
        }
        let refreshed = false;
        let recorded;
        const operation = promoteChannel(plan, evidence, { ...standing, qiniu,
          expectedPreviousChannelDigest: failure === "predecessor" ? "a".repeat(64) : expectedPreviousChannelDigest,
          refresh: async () => { if (failure === "refresh") throw new Error("refresh failed"); refreshed = true; },
          fetchImpl: async () => {
            assert.equal(refreshed, true);
            return new Response(failure === "digest" ? "wrong" : plan.manifest.content,
              { headers: { "content-length": String(plan.manifest.size + (failure === "length" ? 1 : 0)) } });
          },
          readBack: (url, digest, options) => readBackDigest(url, digest, { ...options, attempts: 1 }),
          onPromotionVerified: async (verified) => {
            assert.equal(qiniu.state.has(lockKey), true);
            recorded = withEvidenceResults(evidence, { releasePolicy: verified.releasePolicy,
              workflow: { ...verified.workflow, promotion: { ...verified, workflow: undefined, status: "verified", promotedAt: "2026-11-11T00:00:00Z" } } });
            assertRecordedPromotion(plan, recorded);
            assert.equal(recorded.workflow.authorization, "standing_policy");
            assert.equal(recorded.workflow.canary, presentCanary ? "verified" : "skipped_by_standing_policy");
            assert.equal(recorded.workflow.mutableCacheControlMutation, "skipped_by_standing_policy");
            assert.equal(recorded.workflow.mutableCacheControlValidation, "skipped_by_standing_policy");
            assert.equal(verified.observedMutableCacheControl.status, "absent");
            for (const mutate of [
              (e) => { e.releasePolicy.currentCoordinates.commit = "b".repeat(40); },
              (e) => { e.releasePolicy.currentCoordinates.immutableManifestDigest = "b".repeat(64); },
              (e) => { e.workflow.canary = "passed"; },
              (e) => { delete e.workflow.promotion.olderVersionCacheRisk; },
            ]) {
              const changed = structuredClone(recorded); mutate(changed);
              assert.throws(() => assertRecordedPromotion(plan, changed));
            }
            assert.deepEqual(verified.preCanaryException, presentCanary ? null : standingPolicyException(plan, standing.preCanaryExceptionReason));
            assert.deepEqual(verified.metadataException, standingPolicyException(plan, standing.metadataExceptionReason));
            if (failure === "persist") throw new Error("persist failed");
          },
        });
        if (failure) await assert.rejects(operation);
        else {
          await operation;
          for (const field of ["scope", "policyVersion", "minimumVersion", "version", "channel", "platform", "architectures", "reason"]) {
            const changed = structuredClone(recorded);
            changed.workflow.promotion.metadataException[field] = "wrong";
            assert.throws(() => assertRecordedPromotion(plan, changed));
          }
        }
        assert.equal(qiniu.calls.some(([method]) => method === "setCacheControl"), false);
        assert.equal(qiniu.state.has(lockKey), ["ownership", "size", "etag", "refresh", "digest", "length", "persist"].includes(failure));
      }
    }
  });
}

test("standing policy rejects wrong scope/coordinates, missing reasons, failed/mismatched canary and wider waivers before Qiniu", async () => {
  for (const mutation of [
    (p, e, o) => { o.standingPolicy = "wrong"; }, (p, e, o) => { delete o.standingPolicy; },
    (p, e, o) => { o.preCanaryExceptionReason = " "; }, (p, e, o) => { delete o.metadataExceptionReason; },
    (p) => { p.version = "1.2.34"; }, (p) => { p.version = "1.2.36-alpha.1"; },
    (p) => { p.channel = "alpha"; }, (p) => { p.platform = "windows"; }, (p) => { p.architectures = ["x64"]; },
    (p, e) => { e.canary = { ...verifiedEvidence(p).canary, result: "failed" }; },
    (p, e) => { e.canary = { ...verifiedEvidence(p).canary, manifestSha256: "wrong" }; },
    (p, e) => { e.canary = { ...verifiedEvidence(p).canary, commit: "b".repeat(40), artifacts: p.objects }; },
    (p, e) => { e.canary = { ...verifiedEvidence(p).canary, commit: e.commit, artifacts: p.objects.map((o) => ({ ...o, sha256: "wrong" })) }; },
    (p, e) => { e.localVerification.notarization.status = "unavailable"; },
    (p, e, o) => { o.notarizationExceptionReason = "Operator asks to waive all Apple notarization gates"; },
    (p, e, o) => { o.cacheExceptionReason = "Operator asks to waive public cache convergence gates"; },
    (p, e, o) => { delete o.expectedPreviousChannelDigest; },
  ]) {
    const plan = fixturePlan("1.2.36");
    const evidence = verifiedEvidence(plan); evidence.canary = null; evidence.commit = "a".repeat(40);
    const options = { ...standing, expectedPreviousChannelDigest: "a".repeat(64) };
    mutation(plan, evidence, options);
    const qiniu = createFakeQiniu();
    await assert.rejects(promoteChannel(plan, evidence, { ...options, qiniu }));
    assert.deepEqual(qiniu.calls, []);
  }
});
