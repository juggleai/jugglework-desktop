import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { verifyPackagedLinux } from "./verify-packaged-linux.mjs";

test("finds the unpacked host, rejects bundled plugins, and preserves the native media gate", (t) => {
  const staging = mkdtempSync(path.join(tmpdir(), "jugglework-verify-linux-"));
  t.after(() => rmSync(staging, { recursive: true, force: true }));
  const resources = path.join(staging, "squashfs-root/usr/lib/jugglework/resources");
  mkdirSync(resources, { recursive: true });
  assert.throws(() => verifyPackagedLinux(staging, "arm64"), /exactly one resources\/app.asar/);
  writeFileSync(path.join(resources, "app.asar"), "fixture");
  const verifyMedia = (root, target) => ({ root, target });
  const result = verifyPackagedLinux(staging, "aarch64", verifyMedia);
  assert.deepEqual(result.mediaTools, { root: path.join(resources, "mediaTools"), target: { platform: "linux", arch: "arm64" } });
  assert.throws(() => verifyPackagedLinux(staging, "arm64"), /Unsupported native target linux/);
  for (const resource of ["juggleGame", "toonFactoryV2", "code-review", "skills/public-skills/jugglegame-authoring"]) {
    const directory = path.join(resources, resource);
    mkdirSync(directory, { recursive: true });
    assert.throws(() => verifyPackagedLinux(staging, "arm64", verifyMedia), /Unexpected bundled desktop plugin resource/);
    rmSync(directory, { recursive: true });
  }
});
