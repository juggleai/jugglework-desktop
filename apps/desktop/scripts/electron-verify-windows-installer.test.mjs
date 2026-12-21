import assert from "node:assert/strict";
import { test } from "node:test";
import verifyWindowsArtifact from "./electron-verify-windows-installer.cjs";
import beforePack from "./electron-before-pack-windows.cjs";

const { verifyArchiveListing } = verifyWindowsArtifact;
const required = [
  "JuggleWork.exe", "resources\\app.asar", "resources\\mediaTools\\ffmpeg.exe",
  "resources\\mediaTools\\ffprobe.exe", "resources\\sidecars\\opencode.exe",
  "resources\\helpers\\MeetingWindowDisplayWindows.exe",
];

function listing({ headerMethod = "LZMA2:20 LZMA:20 BCJ2", files = required, entryMethod = "BCJ2 LZMA2:20" } = {}) {
  return [
    `Path = installer.exe\nType = 7z\nMethod = ${headerMethod}\n----------`,
    ...files.map((file) => `Path = ${file}\nSize = 256\nMethod = ${entryMethod}`),
  ].join("\n\n");
}

test("accepts a complete payload with compatible compression", () => {
  assert.equal(verifyArchiveListing(listing().replaceAll("\n", "\r\n"), "arm64"), 256);
});

test("rejects legacy plugin payloads on either architecture", () => {
  for (const arch of ["x64", "arm64"]) {
    for (const resource of ["toonFactoryV2\\bun.exe", "juggleGame\\service.mjs", "code-review\\index.html", "skills\\public-skills\\jugglegame-authoring\\SKILL.md"]) {
      assert.throws(() => verifyArchiveListing(listing({ files: [...required, `resources\\${resource}`] }), arch), /Unexpected bundled desktop plugin resource/);
    }
  }
});

test("rejects the ARM64 filter even if modern 7za lists every file", () => {
  assert.throws(() => verifyArchiveListing(listing({ headerMethod: "ARM64 LZMA2:20 BCJ2" }), "arm64"), /Unsupported NSIS compression: ARM64/);
  assert.throws(() => verifyArchiveListing(listing({ entryMethod: "ARM64 LZMA2:20" }), "arm64"), /Unsupported NSIS compression: ARM64/);
});

test("rejects missing or ambiguous embedded payloads and missing critical files", async () => {
  assert.throws(() => verifyArchiveListing("Type = PE\n", "arm64"), /Missing embedded NSIS 7z payload/);
  assert.throws(() => verifyArchiveListing(listing({ files: required.slice(1) }), "arm64"), /Missing embedded NSIS file: JuggleWork.exe/);
  assert.throws(() => verifyArchiveListing(listing({ files: [...required, required[0]] }), "arm64"), /Duplicate embedded NSIS entry/);
  await assert.rejects(verifyWindowsArtifact({ target: { name: "nsis" }, file: "installer.exe", arch: null }), /single-architecture/);
});

test("sets BCJ2 for the ARM64 NSIS target without relying on the host architecture", (t) => {
  const key = "ELECTRON_BUILDER_7Z_FILTER";
  const original = process.env[key];
  t.after(() => original === undefined ? delete process.env[key] : (process.env[key] = original));
  delete process.env[key];
  const context = { electronPlatformName: "win32", targets: [{ name: "nsis" }], packager: { projectDir: "/desktop" } };
  beforePack({ ...context, arch: 1 }, () => assert.equal(process.env[key], undefined));
  beforePack({ ...context, arch: 3, targets: [] }, () => assert.equal(process.env[key], undefined));
  beforePack({ ...context, arch: 3 }, ({ arch }) => {
    assert.equal(arch, "arm64");
    assert.equal(process.env[key], "BCJ2");
  });
});
