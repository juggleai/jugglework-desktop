import assert from "node:assert/strict";
import test from "node:test";

import { parseArguments, runCli, usage } from "./cli.mjs";
import { WINDOWS_BOOTSTRAP, WINDOWS_1246_BOOTSTRAP } from "./bootstrap.mjs";

const REQUIRED = [
  "--version", "1.2.15",
  "--channel", "stable",
  "--platform", "mac",
  "--arch", "arm64,x64",
  "--dist", "/tmp/dist",
  "--evidence", "/tmp/evidence.json",
];

test("Windows bootstrap is exact stable 1.2.42 dual-architecture jugglework without Mac policy", () => {
  const base = REQUIRED.with(1, "1.2.42").with(5, "windows");
  const parse = (args) => parseArguments(["promote-channel", ...args, "--bootstrap", WINDOWS_BOOTSTRAP]);
  assert.equal(parse(base).options.bootstrap, WINDOWS_BOOTSTRAP);
  assert.equal(parse([...base, "--bucket", "jugglework"]).options.bucket, "jugglework");
  for (const args of [base.with(1, "1.2.41"), base.with(1, "1.2.43"), base.with(3, "alpha"),
    base.with(5, "mac"), base.with(7, "x64"), [...base, "--bucket", "juggleim"],
    [...base, "--expected-previous-channel-digest", "a".repeat(64)],
    [...base, "--standing-policy", "stable-mac-arm64-standing-policy"]]) assert.throws(() => parse(args));
  assert.throws(() => parseArguments(["plan", ...base, "--bootstrap", WINDOWS_BOOTSTRAP]), /only accepted/);
  assert.match(usage(), /manual-transition-windows-1\.2\.42/);
});

test("Windows 1.2.46 has its own promote-only bootstrap mode", () => {
  const base = REQUIRED.with(1, "1.2.46").with(5, "windows");
  const flags = ["--bootstrap", WINDOWS_1246_BOOTSTRAP];
  const predecessor = ["--expected-previous-channel-digest", "a".repeat(64)];
  const parse = (args, extra = flags) => parseArguments(["promote-channel", ...args, ...extra]);
  assert.equal(parse([...base.with(7, "x64,arm64"), "--bucket", "jugglework"]).options.bootstrap, WINDOWS_1246_BOOTSTRAP);
  assert.equal(parse(base, predecessor).options.expectedPreviousChannelDigest, predecessor[1]);
  for (const args of [base.with(1, "1.2.42"), base.with(1, "1.2.45"), base.with(1, "1.2.47"), base.with(3, "alpha"),
    base.with(5, "mac").with(7, "arm64"), base.with(7, "arm64"), base.with(7, "x64,x64"), [...base, "--bucket", "juggleim"],
    [...base, ...predecessor], [...base, "--standing-policy", "stable-mac-arm64-standing-policy"]]) assert.throws(() => parse(args));
  assert.throws(() => parse(base, ["--bootstrap", WINDOWS_BOOTSTRAP]), /bootstrap/);
  for (const command of ["plan", "verify-local", "upload-version", "resume", "verify-only"]) {
    assert.throws(() => parseArguments([command, ...base, ...flags]), /only accepted/);
  }
  assert.match(usage(), /manual-transition-windows-1\.2\.46/);
});

test("Windows pre-canary reason is explicit, promote-only and scoped by SemVer", () => {
  const base = REQUIRED.with(1, "1.2.46").with(5, "windows");
  const reason = "Operator approved skipping only the absent Windows canary";
  const flags = ["--pre-canary-exception-reason", `  ${reason}  `];
  for (const version of ["1.2.46", "1.2.47", "1.3.0"]) {
    assert.equal(parseArguments(["promote-channel", ...base.with(1, version), ...flags]).options.preCanaryExceptionReason, reason);
  }
  assert.equal(parseArguments(["promote-channel", ...base, ...flags, "--bootstrap", WINDOWS_1246_BOOTSTRAP]).options.bootstrap, WINDOWS_1246_BOOTSTRAP);
  for (const args of [base.with(1, "1.2.45"), base.with(1, "1.2.42"), base.with(3, "alpha"), base.with(7, "x64")]) {
    assert.throws(() => parseArguments(["promote-channel", ...args, ...flags]));
  }
  assert.throws(() => parseArguments(["promote-channel", ...base, ...flags.with(1, "  too short  ")]), /audited reason/);
  assert.throws(() => parseArguments(["verify-only", ...base, ...flags]), /only accepted by promote-channel/);
});

test("CLI strictly parses release coordinates and dry-run", () => {
  const parsed = parseArguments(["plan", ...REQUIRED, "--dry-run", "--pre-canary-exception-reason", "Operator authorized the live upgrade validation"]);
  assert.equal(parsed.options.dryRun, true);
  assert.deepEqual(parsed.options.architectures, ["arm64", "x64"]);
  assert.equal(parsed.options.preCanaryExceptionReason, "Operator authorized the live upgrade validation");
});

for (const version of ["1.2.28", "1.2.29", "1.2.30", "1.2.31", "1.2.32", "1.2.33", "1.2.34"]) {
  test(`CLI parses separate ${version} exception reasons and documents retained gates`, () => {
    const parsed = parseArguments(["promote-channel", ...REQUIRED.with(1, version).with(7, "arm64"), "--pre-canary-exception-reason", "Operator authorized skipping only the canary", "--metadata-exception-reason", "Operator authorized skipping only Qiniu cache metadata verification"]);
    assert.equal(parsed.options.preCanaryExceptionReason, "Operator authorized skipping only the canary");
    assert.equal(parsed.options.metadataExceptionReason, "Operator authorized skipping only Qiniu cache metadata verification");
    assert.match(usage(), /--metadata-exception-reason/);
    assert.match(usage(), /1\.2\.27, 1\.2\.28, 1\.2\.29, 1\.2\.30, 1\.2\.31, 1\.2\.32, 1\.2\.33, or 1\.2\.34/);
    assert.match(usage(), /CDN refresh and public Stable digest\/size read-back remain required/);
    assert.match(usage(), /Without explicit standing policy, 1\.2\.35 and later are not authorized by historical scopes/);
  });
}

for (const version of ["1.2.31", "1.2.32", "1.2.33", "1.2.34"]) {
test(`CLI documents independent ${version} exceptions with a real canary required by default`, () => {
  const reason = `Operator authorized stable macOS arm64 ${version} to skip only Cache-Control metadata change/verification`;
  const parsed = parseArguments(["promote-channel", ...REQUIRED.with(1, version).with(7, "arm64"), "--metadata-exception-reason", reason]);
  assert.equal(parsed.options.metadataExceptionReason, reason);
  assert.equal(parsed.options.preCanaryExceptionReason, undefined);
  const preCanary = parseArguments(["promote-channel", ...REQUIRED.with(1, version).with(7, "arm64"), "--pre-canary-exception-reason", "Operator authorized skipping only the real-client canary"]);
  assert.equal(preCanary.options.preCanaryExceptionReason, "Operator authorized skipping only the real-client canary");
  assert.equal(preCanary.options.metadataExceptionReason, undefined);
  assert.match(usage(), /1\.2\.22 through 1\.2\.34 via --pre-canary-exception-reason TEXT/);
  assert.ok(usage().includes(`Exact stable macOS arm64 ${version} allows independent pre-canary and metadata-only exceptions scoped to stable-${version}-only, never notarization or broader cache exceptions`));
  assert.match(usage(), /separate audited reasons of at least 20 trimmed characters each/);
  assert.match(usage(), /Without --pre-canary-exception-reason TEXT a real matching local upgrade canary is required/);
  assert.match(usage(), /explicitly failed or mismatched canary is never bypassed/);
});

test("CLI future 1.2.36 standing policy is explicit, scoped, and requires both audited reasons", () => {
  const args = ["promote-channel", ...REQUIRED.with(1, "1.2.36").with(7, "arm64"),
    "--standing-policy", "stable-mac-arm64-standing-policy",
    "--pre-canary-exception-reason", "Operator selected standing policy to omit absent real-client canary",
    "--metadata-exception-reason", "Operator selected standing policy to omit only Cache-Control metadata",
    "--expected-previous-channel-digest", "a".repeat(64)];
  assert.equal(parseArguments(args).options.standingPolicy, "stable-mac-arm64-standing-policy");
  for (const [index, value] of [[2, "1.2.34"], [2, "1.2.36-alpha.1"], [4, "alpha"], [6, "windows"], [8, "x64"],
    [14, "wrong"], [16, "short"], [18, "short"]]) {
    assert.throws(() => parseArguments(args.with(index, value)));
  }
  assert.match(usage(), /--standing-policy stable-mac-arm64-standing-policy/);
});

test("CLI documents 1.2.36 as a standing-policy release coordinate", () => {
  assert.match(usage(), /including 1\.2\.36, is eligible/);
  const parsed = parseArguments(["promote-channel", ...REQUIRED.with(1, "1.2.36").with(7, "arm64"),
    "--standing-policy", "stable-mac-arm64-standing-policy",
    "--pre-canary-exception-reason", "Operator selected standing policy to omit absent real-client canary",
    "--metadata-exception-reason", "Operator selected standing policy to omit only Cache-Control metadata",
    "--expected-previous-channel-digest", "a".repeat(64)]);
  assert.equal(parsed.options.version, "1.2.36");
});
}

test("SemVer prereleases are alpha-only and targets stay restricted", () => {
  assert.equal(parseArguments(["plan", ...REQUIRED.with(1, "1.2.16-alpha.1").with(3, "alpha")]).options.version, "1.2.16-alpha.1");
  assert.throws(() => parseArguments(["plan", ...REQUIRED.with(1, "1.2.16-alpha.1")]), /Invalid stable version/);
  assert.throws(() => parseArguments(["plan", ...REQUIRED.with(1, "1.2.16+build.1").with(3, "alpha")]), /Invalid release version/);
  assert.throws(() => parseArguments(["plan", ...REQUIRED.with(3, "beta")]), /Unsupported channel/);
});

test("CLI rejects missing inputs, unknown subcommands, and unaudited recovery", () => {
  assert.throws(() => parseArguments(["publish", ...REQUIRED]), /Unknown command/);
  assert.throws(() => parseArguments(["plan", ...REQUIRED.slice(0, -2)]), /Missing required --evidence/);
  assert.throws(() => parseArguments(["plan", ...REQUIRED, "--unknown", "value"]), /Unknown option/);
  assert.throws(() => parseArguments(["plan", ...REQUIRED.with(5, "linux")]), /Unsupported release platform/);
  assert.throws(() => parseArguments(["plan", ...REQUIRED.with(7, "ia32")]), /Unsupported architecture/);
  assert.throws(() => parseArguments(["recover-lock", ...REQUIRED, "--reason", "publisher terminated"]), /requires --reason TEXT and --audit/);
  assert.throws(() => parseArguments(["recover-lock", ...REQUIRED, "--audit", "/secure/audit.jsonl"]), /requires --reason TEXT and --audit/);
});

test("CLI accepts Windows arm64,x64 and rejects universal", () => {
  const windows = REQUIRED.with(1, "1.2.18").with(5, "windows").with(7, "x64,arm64");
  assert.deepEqual(parseArguments(["plan", ...windows]).options.architectures, ["arm64", "x64"]);
  assert.throws(() => parseArguments(["plan", ...windows.with(7, "universal")]), /exactly arm64 and x64|Unsupported architecture/);
  assert.throws(() => parseArguments(["plan", ...windows.with(1, "1.2.17")]), /greater than 1\.2\.17/);
  assert.throws(() => parseArguments(["plan", ...windows.with(7, "arm64")]), /exactly arm64 and x64/);
  assert.match(usage(), /--platform mac\|windows/);
  assert.match(usage(), /selected --platform lock/);
});

test("build executes caller argv without shell while dry-run never executes", async () => {
  const calls = [];
  const execute = async (argv) => { calls.push(argv); return { status: 0 }; };
  const output = () => {};
  const command = ["node", "script with spaces.mjs", "value;not-shell"];
  await runCli(["build", ...REQUIRED, "--", ...command], { execute, output });
  await runCli(["build", ...REQUIRED, "--dry-run", "--", ...command], { execute, output });
  assert.deepEqual(calls, [command]);
  assert.throws(() => parseArguments(["build", ...REQUIRED]), /requires a command argv/);
});

test("recover-lock routes authorized and completed records to the required audit artifact", async () => {
  const lock = { size: 4, etag: "etag", putTime: "123" };
  let present = true;
  const qiniu = {
    async stat() { return present ? lock : null; },
    async delete() { present = false; },
  };
  const records = [];
  await runCli([
    "recover-lock", ...REQUIRED.with(1, "1.2.41").with(7, "arm64"), "--reason", "publisher confirmed terminated", "--actor", "operator", "--audit", "/secure/audit.jsonl",
  ], {
    qiniu,
    output: () => {},
    appendAudit: async (filePath, record) => records.push({ filePath, record }),
    now: () => new Date("2026-09-08T00:00:00.000Z"),
  });
  assert.deepEqual(records.map(({ filePath, record }) => [filePath, record.status]), [
    ["/secure/audit.jsonl", "authorized"],
    ["/secure/audit.jsonl", "completed"],
  ]);
  assert.equal(records[0].record.platform, "mac");
});

test("bootstrap is explicit for the exact first Mac route and legacy commands cannot write", async () => {
  const base = REQUIRED.with(1, "1.2.41").with(7, "arm64");
  const flags = ["--bootstrap", "manual-transition-1.2.41", "--standing-policy", "stable-mac-arm64-standing-policy",
    "--pre-canary-exception-reason", "Standing authorization to omit the real upgrade canary",
    "--metadata-exception-reason", "Standing authorization to omit only mutable cache metadata"];
  assert.equal(parseArguments(["promote-channel", ...base, ...flags]).options.bootstrap, "manual-transition-1.2.41");
  assert.throws(() => parseArguments(["promote-channel", ...base, ...flags, "--bucket", "juggleim"]), /Bucket/);
  assert.throws(() => parseArguments(["promote-channel", ...base.with(1, "1.2.42"), ...flags]), /bootstrap/);
  assert.throws(() => parseArguments(["promote-channel", ...base, ...flags, "--expected-previous-channel-digest", "a".repeat(64)]), /bootstrap/);
  await assert.rejects(runCli(["upload-version", ...REQUIRED], { run: () => assert.fail("must not call qshell") }), /Legacy release route is read-only/);
});
