import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createPublicKey } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { zipSync } from "fflate";
import { verifyDesktopPluginPackage } from "../electron/desktopPluginPackage.mjs";

const keyUrl = new URL("../electron/desktop-plugin-release-public.pem", import.meta.url);
const keyFile = process.env.JUGGLEWORK_PLUGIN_SIGNING_KEY_FILE;

test("desktop release trust anchor is an Ed25519 public PEM included by electron-builder", async () => {
  const pem = await readFile(keyUrl, "utf8");
  assert.match(pem, /^-----BEGIN PUBLIC KEY-----\n[\w+/=]+\n-----END PUBLIC KEY-----\n$/);
  const key = createPublicKey(pem);
  assert.equal(key.asymmetricKeyType, "ed25519");
  assert.equal(createHash("sha256").update(key.export({ type: "spki", format: "der" })).digest("hex"),
    "57d3432113b46ba496faf821508af87fd53ac93bd2b90c4b4ea951a621386a91");
  const builder = await readFile(new URL("../electron-builder.yml", import.meta.url), "utf8");
  assert.ok(builder.split("\n").includes("  - electron/**/*"));
});

test("locally sign an inert fixture and reject tampered release bytes", { skip: !keyFile }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), "desktop-plugin-sign-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, "fixture.zip");
  const out = path.join(root, "signed");
  const payload = Buffer.from("Inert signing fixture. Do not publish.\n");
  await writeFile(source, zipSync({ "fixture.txt": payload }));
  const argv = [fileURLToPath(new URL("./signDesktopPlugin.mjs", import.meta.url)), "--id", "code-review", "--version", "0.0.0",
    "--target", "universal", "--archive", source, "--out", out];
  execFileSync(process.execPath, argv);
  const [archive, manifestBytes, signature, trustedPublicKey] = await Promise.all([
    ...["package.zip", "release.json", "release.sig"].map(name => readFile(path.join(out, name))), readFile(keyUrl),
  ]);
  const expected = { publisher: "jugglework", id: "code-review", version: "0.0.0", target: "universal" };
  const input = { archive, manifestBytes, signature, trustedPublicKey, expected };
  assert.deepEqual(Buffer.from(verifyDesktopPluginPackage(input).files.get("fixture.txt")), payload);
  const changedArchive = Buffer.from(archive);
  changedArchive[0] ^= 1;
  assert.throws(() => verifyDesktopPluginPackage({ ...input, archive: changedArchive }), /archive digest/);
  assert.throws(() => verifyDesktopPluginPackage({ ...input, manifestBytes: Buffer.concat([manifestBytes, Buffer.from(" ")]) }), /signature/);
  assert.throws(() => execFileSync(process.execPath, argv, { stdio: "pipe" }), /EEXIST/);
  assert.deepEqual(await readFile(path.join(out, "release.sig")), signature);
});
