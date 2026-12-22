import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { access, lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { createZstdDecompress } from "node:zlib";

// Upstream release asset metadata. Bump the URL, size and digest together.
const assetFor = (name, size, sha256) => ({ name, size, sha256,
  url: `https://github.com/ollama/ollama/releases/download/v0.40.25/${name}` });
const release = assetFor("Ollama.dmg", 239326175, "7c21d02ccd19b472df08842f5d16995244352ba9a6b7d0d4c8c815e82acbdc9d");
const windowsRelease = assetFor("OllamaSetup.exe", 2108669680, "60604424688d1f4faf091db6fc83b7c995124f2f5880ef49385108cd8fad2489");
const linuxX64Release = assetFor("ollama-linux-amd64.tar.zst", 1756992961, "48dae470e2cf4a5d42d36dcf8a9364facef4bd277bf2a7a5e7518a9991d4ef99");
const linuxArm64Release = assetFor("ollama-linux-arm64.tar.zst", 1822796688, "cdc2e8b70f6550fc42979eafc2dc1b8d1d2ed9343f430660696bb0a81027c373");
const officialDownload = "https://ollama.com/download";
const run = promisify(execFile);

/**
 * @param {string} file
 * @param {string[]} args
 * @param {import('node:child_process').ExecFileOptionsWithStringEncoding} options
 * @returns {Promise<{ stdout: string }>}
 */
async function executeFile(file, args, options) {
  return run(file, args, options);
}

export async function downloadOllamaImage(destination, { fetcher = fetch, asset = release } = {}) {
  const signal = AbortSignal.timeout(30 * 60 * 1000);
  let url = new URL(asset.url);
  for (let redirects = 0; redirects <= 3; redirects++) {
    if (url.protocol !== "https:" || url.port || url.username || url.password ||
        !["github.com", "release-assets.githubusercontent.com"].includes(url.hostname)) {
      throw new Error("Unexpected Ollama download origin");
    }
    const response = await fetcher(url, { redirect: "manual", signal });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) throw new Error("Missing Ollama download redirect");
      url = new URL(location, url);
      continue;
    }
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw new Error("Ollama download failed");
    }
    const hash = createHash("sha256");
    let size = 0;
    await pipeline(Readable.fromWeb(response.body), new Transform({
      transform(chunk, _encoding, done) {
        size += chunk.length;
        if (size > asset.size) return done(new Error("Ollama image exceeds expected size"));
        hash.update(chunk);
        done(null, chunk);
      },
    }), createWriteStream(destination, { flags: "wx", mode: 0o600 }), { signal });
    if (size !== asset.size || hash.digest("hex") !== asset.sha256) throw new Error("Ollama image integrity check failed");
    return;
  }
  throw new Error("Too many Ollama download redirects");
}

async function extractLinuxArchive(archive, destination) {
  const signal = AbortSignal.timeout(10 * 60 * 1000);
  const tar = spawn("/usr/bin/tar", ["-xf", "-", "-C", destination, "--no-same-owner", "--no-same-permissions"], {
    signal, env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, stdio: ["pipe", "ignore", "ignore"],
  });
  const closed = new Promise((resolve, reject) => {
    tar.once("error", reject);
    tar.once("close", code => code === 0 ? resolve() : reject(new Error("Could not unpack Ollama")));
  });
  try {
    await Promise.all([closed, pipeline(createReadStream(archive), createZstdDecompress(), tar.stdin, { signal })]);
  } finally {
    tar.kill();
    await closed.catch(() => {});
  }
}

export function createOllamaInstaller({ home, temporaryDirectory, openExternal, platform = process.platform,
  arch = process.arch, localAppData = process.env.LOCALAPPDATA, systemRoot = process.env.SystemRoot,
  execute = executeFile, download = downloadOllamaImage, extract = extractLinuxArchive }) {
  const userApplications = path.join(home, "Applications");
  const target = path.join(userApplications, "Ollama.app");
  const linuxParent = path.join(home, ".local", "share", "JuggleWork");
  const linuxTarget = path.join(linuxParent, "ollama");
  const windowsTarget = path.join(localAppData || path.join(home, "AppData", "Local"), "Programs", "Ollama");
  const windowsExecutable = path.join(windowsTarget, "ollama.exe");
  const asset = platform === "darwin" ? release
    : platform === "win32" && ["x64", "arm64"].includes(arch) ? windowsRelease
    : platform === "linux" && arch === "x64" ? linuxX64Release
    : platform === "linux" && arch === "arm64" ? linuxArm64Release : null;
  let installing = false;

  async function executableExists(file) {
    try {
      if (!(await lstat(file)).isFile()) return false;
      await access(file, constants.X_OK);
      return true;
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "EACCES") return false;
      throw error;
    }
  }

  async function checkBundle(bundle) {
    const info = path.join(bundle, "Contents/Info.plist");
    const { stdout } = await execute("/usr/bin/plutil", ["-extract", "CFBundleExecutable", "raw", "-o", "-", info], { timeout: 5000 });
    const binary = stdout.trim();
    if (!/^[A-Za-z0-9._-]+$/.test(binary) || binary === "." || binary === "..") throw new Error("Invalid Ollama bundle executable");
    await access(path.join(bundle, "Contents/MacOS", binary), constants.X_OK);
  }

  const isInstalled = async () => {
    if (platform === "win32") return executableExists(windowsExecutable);
    if (platform === "linux") {
      for (const file of [path.join(linuxTarget, "bin", "ollama"), path.join(home, ".local", "bin", "ollama"), "/usr/local/bin/ollama", "/usr/bin/ollama"]) {
        if (await executableExists(file)) return true;
      }
      return false;
    }
    if (platform !== "darwin") return false;
    for (const bundle of [target, "/Applications/Ollama.app"]) {
      try {
        await access(path.join(bundle, "Contents/Info.plist"));
        await checkBundle(bundle);
        return true;
      } catch { /* Continue checking standard install locations. */ }
    }
    return false;
  };

  return {
    status: async () => ({ installed: await isInstalled(), automatic: Boolean(asset),
      ...(platform === "linux" && await executableExists(path.join(linuxTarget, "bin", "ollama")) ? { managedLinux: true } : {}) }),
    async install(authorize) {
      if (installing) throw new Error("Ollama installation is already in progress");
      installing = true;
      try {
        await authorize();
        if (await isInstalled()) return "installed";
        if (!asset) {
          await openExternal(officialDownload);
          return "external";
        }
        const temporary = await mkdtemp(path.join(temporaryDirectory, "jugglework-ollama-"));
        const image = path.join(temporary, asset.name);
        const mount = path.join(temporary, "volume");
        let mounted = false;
        let staging;
        try {
          await download(image, { asset });
          await authorize();
          if (platform === "win32") {
            if (await isInstalled()) return "installed";
            const powershell = path.join(systemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
            await execute(powershell, ["-NoProfile", "-NonInteractive", "-Command",
              "if ((Get-AuthenticodeSignature -LiteralPath $env:JUGGLEWORK_OLLAMA_INSTALLER).Status -ne 'Valid') { exit 1 }"],
            { windowsHide: true, timeout: 120000, env: { ...process.env, JUGGLEWORK_OLLAMA_INSTALLER: image } });
            await authorize();
            // Keep the upstream wizard interactive; its finish screen controls whether Ollama launches.
            await execute(image, [`/DIR=${windowsTarget}`, "/NORESTART"], { timeout: 30 * 60 * 1000 });
            if (!await isInstalled()) throw new Error("Ollama installer did not leave a detectable installation");
            return "installed";
          }
          if (platform === "linux") {
            await mkdir(linuxParent, { recursive: true, mode: 0o700 });
            staging = await mkdtemp(path.join(linuxParent, ".ollama-"));
            const extracted = path.join(staging, "app");
            await mkdir(extracted, { mode: 0o700 });
            await extract(image, extracted);
            if (!await executableExists(path.join(extracted, "bin", "ollama"))) throw new Error("Ollama executable missing from archive");
            await authorize();
            if (await isInstalled()) return "installed";
            const existing = await lstat(linuxTarget).catch(error => {
              if (error.code !== "ENOENT") throw error;
              return null;
            });
            if (existing) throw new Error("An Ollama installation already exists at the installation path");
            await rename(extracted, linuxTarget);
            return "installed";
          }
          await mkdir(mount, { mode: 0o700 });
          await execute("/usr/bin/hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", mount, image], { timeout: 120000 });
          mounted = true;
          const bundle = path.join(mount, "Ollama.app");
          if (!(await lstat(bundle)).isDirectory()) throw new Error("Ollama app bundle missing from disk image");
          await execute("/usr/sbin/spctl", ["--assess", "--type", "execute", bundle], { timeout: 120000 });
          await mkdir(userApplications, { recursive: true });
          staging = await mkdtemp(path.join(userApplications, ".jugglework-ollama-"));
          const stagedApp = path.join(staging, "Ollama.app");
          await execute("/usr/bin/ditto", [bundle, stagedApp], { timeout: 120000 });
          await checkBundle(stagedApp);
          await authorize();
          if (await isInstalled()) return "installed";
          // Do not replace a user's existing app, including a damaged bundle or symlink.
          const existing = await lstat(target).catch(error => {
            if (error.code !== "ENOENT") throw error;
            return null;
          });
          if (existing) throw new Error("An Ollama app already exists at the installation path");
          await rename(stagedApp, target);
          return "installed";
        } finally {
          if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {});
          if (mounted) {
            await execute("/usr/bin/hdiutil", ["detach", mount], { timeout: 30000 })
              .then(() => { mounted = false; }, () => {});
          }
          if (!mounted) await rm(temporary, { recursive: true, force: true }).catch(() => {});
        }
      } finally {
        installing = false;
      }
    },
  };
}
