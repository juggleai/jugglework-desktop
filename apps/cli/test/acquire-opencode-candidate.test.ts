import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import candidate from "../distribution/opencode-v2.5.0.json" with { type: "json" };
import { DISTRIBUTION_TARGETS } from "../src/distribution.js";

const script = fileURLToPath(new URL("../script/acquire-opencode-candidate.ts", import.meta.url));

test("candidate acquisition rejects missing or non-local archives, output overrides, and unpinned targets", () => {
  const target = ["--target", "bun-darwin-arm64"];
  const archive = ["--archive", "local.zip"];
  for (const args of [
    target,
    [...target, ...archive, "--outdir", "dist"],
    [...target, ...archive, "--release-base-url", "https://example.invalid"],
    ["--target", "bun-darwin-x64-baseline", ...archive],
  ]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /Usage:/);
    assert.equal(result.stdout, "");
  }
  const result = spawnSync(process.execPath, [script, ...target, "--archive", "https://example.invalid/opencode.zip"], { encoding: "utf8" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /local archive file/);
  assert.equal(result.stdout, "");
});

test("all six candidate targets reject corrupt input against their v2 pins and leave no output", async () => {
  assert.equal(candidate.version, "2.5.0");
  assert.deepEqual(Object.keys(candidate.targets).sort(), [...DISTRIBUTION_TARGETS].sort());
  const root = await mkdtemp(join(tmpdir(), "jugglework-candidate-test-"));
  const temp = join(root, "temp");
  const stable = join(root, "dist", "bin", "opencode");
  try {
    await mkdir(temp);
    await mkdir(join(root, "dist", "bin"), { recursive: true });
    await writeFile(stable, "stable sidecar");
    await writeFile(join(root, "corrupt.zip"), "not an archive");
    for (const target of DISTRIBUTION_TARGETS) {
      const result = spawnSync(process.execPath, [script, `--target=${target}`, "--archive=corrupt.zip"], {
        cwd: root, encoding: "utf8", env: { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp },
      });
      assert.equal(result.status, 1, result.stderr);
      assert.ok(result.stderr.includes(`checksum mismatch for ${target}: expected ${candidate.targets[target].sha256}`), result.stderr);
      assert.equal(result.stdout, "");
    }
    assert.deepEqual(await readdir(temp), []);
    assert.equal(await readFile(stable, "utf8"), "stable sidecar");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
