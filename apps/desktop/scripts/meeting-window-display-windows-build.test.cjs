const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { parse } = require("yaml");

const desktopRoot = path.resolve(__dirname, "..");
const exeName = "MeetingWindowDisplayWindows.exe";

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jugglework-window-display-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function pe(machine) {
  const bytes = Buffer.alloc(512);
  bytes.write("MZ");
  bytes.writeUInt32LE(0x80, 0x3c);
  bytes.write("PE\0\0", 0x80);
  bytes.writeUInt16LE(machine, 0x84);
  return bytes;
}

test("Windows prepares its own build before extraResources are copied, with no macOS or Linux helper resource", async () => {
  const config = parse(fs.readFileSync(path.join(desktopRoot, "electron-builder.yml"), "utf8"));
  assert.ok(config.beforePack, "missing Windows helper preparation hook");
  const beforePack = require(path.join(desktopRoot, config.beforePack));
  for (const platform of ["darwin", "linux"]) {
    await beforePack({ electronPlatformName: platform });
  }
  const helperResource = ({ filter = [] }) => filter.includes(exeName);
  assert.deepEqual(config.win.extraResources.filter(helperResource), [{
    from: ".dev-helpers/window-display/${arch}",
    to: "helpers",
    filter: [exeName],
  }]);
  for (const options of [config, config.mac, config.linux]) {
    assert.ok(!options.extraResources.some(helperResource));
  }
});

test("Windows pack target builds and copies only its own architecture's helper outside app.asar", async (t) => {
  const beforePack = require("./electron-before-pack-windows.cjs");
  const { buildMeetingWindowDisplayWindows } = require("./prepare-meeting-window-display-windows.cjs");
  const requireFromBuilder = createRequire(require.resolve("electron-builder"));
  const { copyFiles, getFileMatchers } = requireFromBuilder("app-builder-lib/out/fileMatcher.js");
  const config = parse(fs.readFileSync(path.join(desktopRoot, "electron-builder.yml"), "utf8"));
  const root = temp(t);
  const output = path.join(root, "out");
  const resources = path.join(output, "resources");
  const x64 = path.join(root, ".dev-helpers", "window-display", "x64");
  fs.mkdirSync(x64, { recursive: true });
  fs.writeFileSync(path.join(x64, "compiler.obj"), "must not ship");
  for (const [target, arch, generatorPlatform, machine] of [
    [1, "x64", "x64", 0x8664],
    [3, "arm64", "ARM64", 0xaa64],
  ]) {
    let buildDir;
    beforePack({ electronPlatformName: "win32", arch: target, packager: { projectDir: root } }, (options) => (
      buildMeetingWindowDisplayWindows({
        ...options,
        platform: "win32",
        runCmake(command, args) {
          assert.equal(command, "cmake.exe");
          if (args[0] === "-S") {
            assert.equal(args[args.indexOf("-A") + 1], generatorPlatform);
            buildDir = args[args.indexOf("-B") + 1];
          } else {
            assert.deepEqual(args, ["--build", buildDir, "--config", "Release"]);
            fs.mkdirSync(path.join(buildDir, "Release"));
            fs.writeFileSync(path.join(buildDir, "Release", exeName), pe(machine));
          }
          return { status: 0 };
        },
      })
    ));
    assert.deepEqual(fs.readFileSync(path.join(root, ".dev-helpers", "window-display", arch, exeName)), pe(machine));
    assert.ok(!fs.existsSync(buildDir), "temporary build files must not be left behind");
    const helperResources = config.win.extraResources.filter(({ to }) => to === "helpers");
    await copyFiles(getFileMatchers({}, "extraResources", resources, {
      defaultSrc: root,
      globalOutDir: output,
      customBuildOptions: { extraResources: helperResources },
      macroExpander: (value) => value.replaceAll("${arch}", arch),
    }));
    const packaged = path.join(resources, "helpers");
    assert.deepEqual(fs.readdirSync(packaged), [exeName]);
    assert.deepEqual(fs.readFileSync(path.join(packaged, exeName)), pe(machine));
  }
});

test("a compiler target mismatch is rejected before any helper is published", (t) => {
  const { buildMeetingWindowDisplayWindows } = require("./prepare-meeting-window-display-windows.cjs");
  const root = temp(t);
  assert.throws(() => buildMeetingWindowDisplayWindows({
    desktopRoot: root, arch: "arm64", platform: "win32", runCmake(_command, args) {
      if (args[0] === "--build") {
        fs.mkdirSync(path.join(args[1], "Release"));
        fs.writeFileSync(path.join(args[1], "Release", exeName), pe(0x8664));
      }
      return { status: 0 };
    },
  }), /PE machine mismatch for arm64/);
  assert.ok(!fs.existsSync(path.join(root, ".dev-helpers")));
});

test("Windows afterPack rejects a missing or wrong-architecture helper outside app.asar", async (t) => {
  const afterPack = require("./electron-after-pack.cjs");
  const root = temp(t);
  const context = { electronPlatformName: "win32", arch: 3, appOutDir: root };
  await assert.rejects(afterPack(context), /Missing Windows meeting window display helper/);
  const helpersDir = path.join(root, "resources", "helpers");
  fs.mkdirSync(helpersDir, { recursive: true });
  fs.writeFileSync(path.join(helpersDir, exeName), pe(0x8664));
  await assert.rejects(afterPack(context), /PE machine mismatch for arm64/);
});

test("the real Windows helper emits only one null result for unusable input", { skip: process.platform !== "win32" }, (t) => {
  const { buildMeetingWindowDisplayWindows } = require("./prepare-meeting-window-display-windows.cjs");
  const executable = buildMeetingWindowDisplayWindows({ desktopRoot: temp(t), arch: process.arch });
  for (const args of [[], [""], ["0"], ["1"], ["-1"], ["+123"], [" 123"], ["0x123"], ["１２３"], ["18446744073709551616"], ["1", "2"]]) {
    const result = spawnSync(executable, args, { encoding: "utf8", windowsHide: true, timeout: 3000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.equal(result.stdout.replaceAll("\r\n", "\n"), "null\n");
    assert.equal(result.stderr, "");
  }
});
