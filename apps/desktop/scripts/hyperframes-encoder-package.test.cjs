"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { packageEncoder } = require("./hyperframes-encoder-package.cjs");

test("rejects missing, ad hoc and distribution identities before installation", () => {
  for (const id of [undefined, "-", "Apple Distribution: Test"]) {
    assert.throws(() => packageEncoder(null, id), /Developer ID Application/);
  }
});

// Explicit opt-in: HF_TEST_SIGN=1 node --test hyperframes-encoder-package.test.cjs
test("installed encoder is self-contained and signed for sandbox inheritance", {
  skip: process.platform !== "darwin" || process.env.HF_TEST_SIGN !== "1",
}, t => {
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "encoder-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const contents = path.join(root, "Probe.app/Contents");
  const parent = path.join(contents, "MacOS/probe");
  fs.mkdirSync(path.dirname(parent), { recursive: true });
  const binary = packageEncoder(contents, "Developer ID Application:");
  assert.equal(binary, path.join(contents, "Resources/bin/ffmpeg"));
  const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8" });
  const xml = run("/usr/bin/codesign", "-d", "--entitlements", "-", "--xml", binary);
  const rights = execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], { input: xml, encoding: "utf8" });
  assert.deepEqual(JSON.parse(rights), {
    "com.apple.security.app-sandbox": true, "com.apple.security.inherit": true,
  });
  const files = new Set([binary]);
  let bytes = 0;
  for (const file of files) {
    assert.equal(fs.realpathSync(file), path.join(fs.realpathSync(root), path.relative(root, file)));
    bytes += fs.statSync(file).size;
    run("/usr/bin/codesign", "--verify", "--strict", file);
    const links = run("/usr/bin/otool", "-L", file).trimEnd().split("\n").slice(1);
    for (const line of links) {
      const dep = line.trim().split(" (compatibility")[0];
      if (/^\/(System\/Library|usr\/lib)\//.test(dep)) continue;
      assert.match(dep, /^@loader_path\/(fflibs\/)?\d+\.dylib$/);
      files.add(path.join(path.dirname(file), dep.slice("@loader_path/".length)));
    }
  }
  t.diagnostic(`${process.arch}: ${files.size - 1} libraries, ${bytes} bytes`);
  // An inherit-only child cannot be launched directly by unsandboxed Node.
  execFileSync("/usr/bin/clang", ["-x", "c", "-", "-o", parent], { input: `
    #include <unistd.h>
    int main(int argc, char **argv) {
      execl(argv[1], "ffmpeg", "-hide_banner", "-encoders", (char *)0);
      return 1;
    }` });
  const plist = path.join(root, "parent.plist");
  fs.writeFileSync(plist, '<plist version="1.0"><dict><key>com.apple.security.app-sandbox</key><true/></dict></plist>');
  fs.writeFileSync(path.join(contents, "Info.plist"), `<plist version="1.0"><dict>
    <key>CFBundleIdentifier</key><string>local.hyperframes.encoderprobe</string>
    <key>CFBundleExecutable</key><string>probe</string></dict></plist>`);
  run("/usr/bin/codesign", "-s", "Developer ID Application:", "-f", "--timestamp=none",
    "--options", "runtime", "--entitlements", plist, path.dirname(contents));
  assert.match(run(parent, binary), /\blibx264\s/);
});
