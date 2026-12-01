const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const exeName = "MeetingWindowDisplayWindows.exe";
const architectures = new Map([
  ["x64", { generatorPlatform: "x64", machine: 0x8664 }],
  ["arm64", { generatorPlatform: "ARM64", machine: 0xaa64 }],
]);

function verifyMeetingWindowDisplayWindows(executable, arch) {
  const target = architectures.get(arch);
  if (!target) throw new Error(`Unsupported Windows meeting window display architecture: ${arch}`);
  if (!fs.existsSync(executable)) throw new Error(`Missing Windows meeting window display helper: ${executable}`);
  const bytes = fs.readFileSync(executable);
  const offset = bytes.length >= 64 && bytes.toString("ascii", 0, 2) === "MZ"
    ? bytes.readUInt32LE(0x3c) : 0;
  if (offset < 64 || offset + 6 > bytes.length || bytes.toString("latin1", offset, offset + 4) !== "PE\0\0") {
    throw new Error(`Invalid PE header in Windows meeting window display helper: ${executable}`);
  }
  const machine = bytes.readUInt16LE(offset + 4);
  if (machine !== target.machine) {
    throw new Error(`Windows meeting window display helper PE machine mismatch for ${arch}: found 0x${machine.toString(16)}`);
  }
}

function buildMeetingWindowDisplayWindows({
  desktopRoot = path.resolve(__dirname, ".."),
  arch = process.arch,
  platform = process.platform,
  runCmake = spawnSync,
} = {}) {
  if (platform !== "win32") throw new Error("MeetingWindowDisplayWindows requires a Windows build host");
  const target = architectures.get(arch);
  if (!target) throw new Error(`Unsupported Windows meeting window display architecture: ${arch}`);

  const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), "jugglework-window-display-"));
  try {
    const source = path.join(__dirname, "..", "native", "meeting-window-display-windows");
    for (const args of [
      ["-S", source, "-B", buildDir, "-G", "Visual Studio 17 2022", "-A", target.generatorPlatform],
      ["--build", buildDir, "--config", "Release"],
    ]) {
      const result = runCmake("cmake.exe", args, { stdio: "inherit", windowsHide: true });
      if (result.error || result.status !== 0) {
        throw new Error(`MeetingWindowDisplayWindows ${arch} build failed; requires CMake, Visual Studio 2022 C++ tools for ${arch}, and Windows SDK`, { cause: result.error });
      }
    }
    const builtExecutable = path.join(buildDir, "Release", exeName);
    verifyMeetingWindowDisplayWindows(builtExecutable, arch);
    const output = path.join(desktopRoot, ".dev-helpers", "window-display", arch);
    fs.mkdirSync(output, { recursive: true });
    const executable = path.join(output, exeName);
    fs.copyFileSync(builtExecutable, executable);
    return executable;
  } finally {
    fs.rmSync(buildDir, { recursive: true, force: true });
  }
}

module.exports = { buildMeetingWindowDisplayWindows, verifyMeetingWindowDisplayWindows, exeName };

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== "--arch")) {
    console.error("Usage: node prepare-meeting-window-display-windows.cjs [--arch x64|arm64]");
    process.exitCode = 1;
  } else {
    try {
      console.log(buildMeetingWindowDisplayWindows({ arch: args[1] }));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
