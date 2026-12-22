const { execFileSync } = require("node:child_process");
const { closeSync, mkdtempSync, openSync, readSync, rmSync, statSync } = require("node:fs");
const { createRequire } = require("node:module");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { isBundledDesktopPluginResource } = require("./verify-no-bundled-desktop-plugins.cjs");

// Keep this allowlist aligned with the bundled NSIS decoder, not the host 7za.
const compatibleMethods = new Set(["COPY", "LZMA", "LZMA2", "BCJ", "BCJ2"]);
const arm64Required = [
  "JuggleWork.exe", "resources/app.asar", "resources/mediaTools/ffmpeg.exe",
  "resources/mediaTools/ffprobe.exe", "resources/sidecars/opencode.exe",
  "resources/helpers/MeetingWindowDisplayWindows.exe",
];

function readPeMachine(file) {
  const fd = openSync(file, "r");
  try {
    const dos = Buffer.alloc(64);
    const pe = Buffer.alloc(6);
    if (readSync(fd, dos, 0, dos.length, 0) !== dos.length || dos.readUInt16LE() !== 0x5a4d
      || readSync(fd, pe, 0, pe.length, dos.readUInt32LE(0x3c)) !== pe.length || pe.readUInt32LE() !== 0x4550) {
      throw new Error(`Invalid PE header in ${file}`);
    }
    return pe.readUInt16LE(4);
  } finally {
    closeSync(fd);
  }
}

function verifyArchiveListing(listing, arch) {
  const [header, inventory] = listing.split(/^----------\s*\r?$/m);
  if (!inventory || !/^Type = 7z\r?$/m.test(header)) throw new Error("Missing embedded NSIS 7z payload");
  const files = new Map();
  const unsupported = new Set();
  for (const line of listing.matchAll(/^Method = (\S[^\r\n]*)/gm)) {
    for (const method of line[1].trim().split(/\s+/)) {
      const codec = method.split(":")[0].toUpperCase();
      if (!compatibleMethods.has(codec)) unsupported.add(codec);
    }
  }
  if (!/^Method = \S/m.test(header)) throw new Error("Missing embedded NSIS compression methods");
  if (unsupported.size) throw new Error(`Unsupported NSIS compression: ${[...unsupported].join(", ")}; rebuild with BCJ2`);
  for (const block of inventory.split(/\r?\n\s*\r?\n/)) {
    const file = /^Path = (.+)\r?$/m.exec(block)?.[1].replaceAll("\\", "/");
    const size = /^Size = (\d+)\r?$/m.exec(block)?.[1];
    if (/^resources\//i.test(file) && isBundledDesktopPluginResource(file.slice("resources/".length))) {
      throw new Error(`Unexpected bundled desktop plugin resource: ${file}`);
    }
    if (file && size !== undefined) {
      if (files.has(file)) throw new Error(`Duplicate embedded NSIS entry: ${file}`);
      files.set(file, Number(size));
    }
  }
  for (const file of arch === "arm64" ? arm64Required : arm64Required.slice(0, 2)) {
    if (!(files.get(file) > 0)) throw new Error(`Missing embedded NSIS file: ${file}`);
  }
  return files.get("JuggleWork.exe");
}

async function verifyWindowsInstaller(file, arch) {
  const expected = { arm64: 0xaa64, x64: 0x8664 }[arch];
  if (!expected) throw new Error(`Unsupported NSIS payload architecture: ${arch}`);
  const builderRequire = createRequire(require.resolve("electron-builder/package.json"));
  const { getPath7za } = builderRequire("app-builder-lib/out/toolsets/7zip.js");
  const sevenZip = await getPath7za();
  const installer = path.resolve(file);
  const run = (args) => execFileSync(sevenZip, args, {
    encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 180_000, windowsHide: true,
  });
  // The standard NSIS installer embeds its 7z uncompressed. Ignore the EXE
  // wrapper and inspect the actual archive used at install time.
  const size = verifyArchiveListing(run(["l", "-t7z", "-slt", "-sccUTF-8", "--", installer]), arch);
  const directory = mkdtempSync(path.join(tmpdir(), "jugglework-nsis-"));
  try {
    run(["e", "-t7z", "-spd", "-y", `-o${directory}`, "--", installer, "JuggleWork.exe"]);
    const executable = path.join(directory, "JuggleWork.exe");
    if (statSync(executable).size !== size) throw new Error(`Truncated embedded NSIS executable for ${arch}`);
    const machine = readPeMachine(executable);
    if (machine !== expected) {
      throw new Error(`PE machine mismatch for ${arch} payload: expected 0x${expected.toString(16)}, found 0x${machine.toString(16)}`);
    }
    return { arch, machine: `0x${machine.toString(16)}` };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

module.exports = async function verifyWindowsArtifact(event) {
  if (event.target?.name !== "nsis" || !event.file?.endsWith(".exe")) return;
  if (event.arch == null) throw new Error("Expected a single-architecture NSIS installer");
  if (event.arch !== 3 && event.arch !== "arm64") return;
  await verifyWindowsInstaller(event.file, "arm64");
  console.log(`[nsis-payload] ARM64 payload verified: ${path.basename(event.file)}`);
};
module.exports.verifyWindowsInstaller = verifyWindowsInstaller;
module.exports.verifyArchiveListing = verifyArchiveListing;
module.exports.readPeMachine = readPeMachine;
