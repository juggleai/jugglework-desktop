"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const prefix = process.arch === "arm64" ? "/opt/homebrew" : "/usr/local";
const libDir = "fflibs";
const entitlements = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>com.apple.security.app-sandbox</key><true/>
  <key>com.apple.security.inherit</key><true/>
</dict></plist>`;

function run(tool, ...args) {
  return execFileSync(tool.startsWith("/") ? tool : `/usr/bin/${tool}`, args, {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
  });
}

function system(name) {
  return path.normalize(name) === name && /^\/(usr\/lib|System\/Library)\//.test(name);
}

function source(name, main) {
  if (!name.startsWith(`${prefix}/`) || path.normalize(name) !== name) {
    throw new Error(`Unsupported dependency: ${name}`);
  }
  const file = fs.realpathSync(name);
  const cellar = `${prefix}/Cellar/`;
  const valid = main ? /^ffmpeg\/[^/]+\/bin\/ffmpeg$/ : /^[^/]+\/[^/]+\/lib\/[\w.+-]+\.dylib$/;
  if (!file.startsWith(cellar) || !valid.test(file.slice(cellar.length)) || !fs.statSync(file).isFile()) {
    throw new Error(`Untrusted Homebrew source: ${file}`);
  }
  return file;
}

function inspect(file) {
  const arch = process.arch === "arm64" ? "arm64" : "x86_64";
  if (run("lipo", "-archs", file).trim() !== arch) throw new Error(`Expected thin ${arch}: ${file}`);
  const deps = [], rpaths = [];
  let id;
  for (const block of run("otool", "-l", file).split(/^Load command \d+$/m)) {
    const cmd = block.match(/^\s*cmd (LC_\w+)/m)?.[1];
    if (!cmd) continue;
    if (cmd === "LC_DYLD_ENVIRONMENT") throw new Error(`Unsafe loader environment: ${file}`);
    if (!cmd.endsWith("_DYLIB") && cmd !== "LC_RPATH") continue;
    const name = block.match(/^\s*(?:name|path) (.+) \(offset \d+\)$/m)?.[1];
    if (!name) throw new Error(`Malformed ${cmd}: ${file}`);
    if (cmd === "LC_RPATH") rpaths.push(name);
    else if (cmd === "LC_ID_DYLIB") id = name;
    else if (!system(name)) deps.push(name);
  }
  return { deps, rpaths, id };
}

function bundle(stage, identity, timestamp) {
  const files = new Map();
  const plist = path.join(stage, "child.plist");
  fs.writeFileSync(plist, entitlements);
  fs.mkdirSync(path.join(stage, libDir));

  function visit(input, main = false) {
    const src = source(input, main);
    if (files.has(src)) return files.get(src);
    const name = main ? "ffmpeg" : `${libDir}/${files.size}.dylib`;
    const dest = path.join(stage, name);
    files.set(src, name); // Reserve before descending: aliases and cycles share one copy.
    fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(dest, 0o755);
    const { deps, rpaths } = inspect(dest);
    const id = main ? undefined : `@loader_path/${path.basename(name)}`;
    const edits = id ? ["-id", id] : [];
    for (const item of new Set(rpaths)) edits.push("-delete_rpath", item);
    const expected = deps.map(dep => {
      const target = visit(dep);
      const local = `@loader_path/${path.relative(path.dirname(name), target)}`;
      edits.push("-change", dep, local);
      return local;
    });
    if (edits.length) run("install_name_tool", ...edits, dest);
    function sign(rights) {
      run("codesign", "--force", "--sign", identity, "--options", "runtime", timestamp ? "--timestamp" : "--timestamp=none",
        ...(rights ? ["--entitlements", plist] : []), dest);
      run("codesign", "--verify", "--strict", "-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists", dest);
    }
    const actual = inspect(dest);
    if (actual.rpaths.length || actual.id !== id || actual.deps.length !== expected.length ||
        actual.deps.some((dep, i) => dep !== expected[i])) {
      throw new Error(`Unexpected install names: ${dest}`);
    }
    // The build process has no App Sandbox to inherit. Probe before sealing the child.
    if (main) {
      sign(false);
      if (!/^\s*V\S{5}\s+libx264\s/m.test(run(dest, "-hide_banner", "-encoders"))) {
        throw new Error("Missing libx264 video encoder");
      }
    }
    sign(main);
    return name;
  }

  visit(`${prefix}/bin/ffmpeg`, true);
}

exports.packageEncoder = function packageEncoder(contents, identity, timestamp = false) {
  if (typeof identity !== "string" || (!identity.startsWith("Developer ID Application:") && !/^[a-f0-9]{40}$/i.test(identity))) {
    throw new Error("Developer ID Application: signing identity required");
  }
  if (process.platform !== "darwin") throw new Error("macOS required");
  const bin = path.resolve(contents, "Resources/bin");
  for (const dir of [path.resolve(contents), path.dirname(bin), bin]) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir);
    if (!fs.lstatSync(dir).isDirectory()) throw new Error(`Unsafe directory: ${dir}`);
  }
  const stage = fs.mkdtempSync(path.join(bin, ".encoder-"));
  const libs = path.join(bin, libDir);
  const binary = path.join(bin, "ffmpeg");
  const backup = path.join(stage, "previous");
  try {
    bundle(stage, identity, timestamp);
    if (fs.existsSync(libs)) fs.renameSync(libs, backup);
    try {
      fs.renameSync(path.join(stage, libDir), libs);
      fs.renameSync(path.join(stage, "ffmpeg"), binary);
    } catch (error) {
      if (!fs.existsSync(path.join(stage, libDir))) fs.renameSync(libs, path.join(stage, libDir));
      if (fs.existsSync(backup)) fs.renameSync(backup, libs);
      throw error;
    }
    return binary;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
};
