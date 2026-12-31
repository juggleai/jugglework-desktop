import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { BUN_TRUSTED_RELEASE, inspectToonFactoryExecutable, inventoryToonFactoryBundle, resolveToonFactoryBuildTarget, sha256File, trustedBunForTarget, verifyToonFactoryBundle } from "../electron/toonFactoryBundle.mjs";
import { buildMediaTools } from "./buildMediaTools.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const source = path.join(root, "modules/toonflowV2");
const output = path.join(root, "apps/desktop/resources/toonFactoryV2");
const bundleDirectories = ["server", "web", "nodes", "tools", "skills", "mcp"];

function run(command, args, { cwd = source, capture = false, env = { ...process.env, NODE_ENV: "production" } } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: capture ? "utf8" : undefined,
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    env,
  });
  if (result.error) throw new Error(`Unable to run (${command} ${args.join(" ")}): ${result.error.message}`);
  if (result.status !== 0) {
    const detail = capture ? result.stderr.trim() : `exit code ${result.status}`;
    throw new Error(`Toonflow command failed (${command} ${args.join(" ")}): ${detail || "unknown error"}`);
  }
  return capture ? result.stdout.trim() : "";
}

function executableCandidates(command, environment, platform) {
  if (path.isAbsolute(command) || command.includes("/") || command.includes("\\")) return [path.resolve(command)];
  const extensions = platform === "win32"
    ? String(environment.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
    : [""];
  return String(environment.PATH || "").split(path.delimiter).filter(Boolean).flatMap((directory) => (
    extensions.map((extension) => path.join(directory, platform === "win32" && !path.extname(command) ? `${command}${extension.toLowerCase()}` : command))
  ));
}

export function resolveTrustedBunBinary(command, target, {
  environment = process.env,
  platform = process.platform,
  trustedRelease = BUN_TRUSTED_RELEASE,
} = {}) {
  const candidate = executableCandidates(command, environment, platform).find((entry) => existsSync(entry) && statSync(entry).isFile());
  if (!candidate) throw new Error(`Unable to locate Bun binary: ${command}`);
  const resolved = realpathSync(candidate);
  const executable = inspectToonFactoryExecutable(resolved);
  if (executable.platform !== target.platform || executable.arch !== target.arch || executable.format !== target.format) {
    throw new Error(`Bun binary is ${executable.platform}/${executable.arch}/${executable.format}, expected ${target.platform}/${target.arch}/${target.format}`);
  }
  const trusted = trustedBunForTarget(target.platform, target.arch, trustedRelease);
  const sha256 = sha256File(resolved);
  if (sha256 !== trusted.binarySha256) {
    throw new Error(`Bun binary SHA-256 is not trusted for Bun ${trusted.version} ${target.platform}/${target.arch}: found ${sha256}`);
  }
  return { path: resolved, sha256, trusted };
}

export function ensureDependencies(sourceDirectory, runInstall) {
  const dependencySentinels = [
    "node_modules/.bun",
    "apps/server/node_modules/express",
    "apps/web/node_modules/vite",
  ];
  if (dependencySentinels.every((entry) => existsSync(path.join(sourceDirectory, entry)))) return false;
  const lockfile = path.join(sourceDirectory, "bun.lock");
  if (!existsSync(lockfile)) throw new Error(`Toonflow lockfile is missing: ${lockfile}`);
  const lockfileContents = readFileSync(lockfile);
  console.log("Toonflow dependencies are missing; running bun install --frozen-lockfile");
  let installError;
  try {
    runInstall();
  } catch (error) {
    installError = error;
  }
  if (!existsSync(lockfile) || !readFileSync(lockfile).equals(lockfileContents)) {
    writeFileSync(lockfile, lockfileContents);
    throw new Error("bun install modified modules/toonflowV2/bun.lock despite --frozen-lockfile; the original lockfile was restored", { cause: installError });
  }
  if (installError) throw installError;
  const missing = dependencySentinels.filter((entry) => !existsSync(path.join(sourceDirectory, entry)));
  if (missing.length) throw new Error(`bun install completed with missing Toonflow dependencies: ${missing.join(", ")}`);
  return true;
}

export function sourceRevision(sourceDirectory) {
  const hash = createHash("sha256");
  const ignored = new Set([".git", "backup", "build", "coverage", "data", "node_modules", "work"]);
  const ignoredFiles = new Set(["apps/web/src/types/components.d.ts"]);
  function visit(current) {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (entry.isDirectory() && (ignored.has(entry.name) || entry.name.startsWith("node_modules."))) continue;
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile()) {
        const relative = path.relative(sourceDirectory, absolute).split(path.sep).join("/");
        if (ignoredFiles.has(relative)) continue;
        hash.update(relative);
        hash.update("\0");
        hash.update(readFileSync(absolute));
        hash.update("\0");
      }
    }
  }
  visit(sourceDirectory);
  return `sha256:${hash.digest("hex")}`;
}

function compileToonflow(sourceDirectory, trustedBun, env) {
  const packageFile = path.join(sourceDirectory, "package.json");
  const lockfile = path.join(sourceDirectory, "bun.lock");
  if (!existsSync(packageFile)) throw new Error(`Toonflow package manifest is missing: ${packageFile}`);
  if (!existsSync(lockfile)) throw new Error(`Toonflow lockfile is missing: ${lockfile}`);
  const toonflowPackage = JSON.parse(readFileSync(packageFile, "utf8"));
  const expectedBunVersion = /^bun@(\d+\.\d+\.\d+)$/.exec(toonflowPackage.packageManager || "")?.[1];
  if (!expectedBunVersion) throw new Error("modules/toonflowV2/package.json must pin packageManager to an exact bun version");
  if (expectedBunVersion !== trustedBun.trusted.version) throw new Error(`Toonflow requires Bun ${expectedBunVersion}, but the trusted release is ${trustedBun.trusted.version}`);
  const revision = sourceRevision(sourceDirectory);
  const version = toonflowPackage.version || "unversioned";
  const lockfileSha256 = sha256File(lockfile);
  console.log(`Toonflow source: revision=${revision} version=${version} bun=${trustedBun.trusted.version} compiler=${trustedBun.trusted.platform}/${trustedBun.trusted.arch} lockfileSha256=${lockfileSha256}`);

  const bun = (args, cwd = sourceDirectory) => run(trustedBun.path, args, { cwd, env });
  ensureDependencies(sourceDirectory, () => bun(["install", "--frozen-lockfile"]));
  bun(["run", "build:server"]);
  bun(["build", "src/jugglework.ts", "--target=bun", "--outdir", "../../build/server"], path.join(sourceDirectory, "apps/server"));
  return { revision, version, lockfileSha256 };
}

function makeWindowsServerRelocatable(sourceDirectory) {
  // Bun embeds the CJS __dirname of photon's optional WASM loader. The plugin
  // does not ship that asset; keep lookup local to the payload, never the host.
  const photon = path.join(sourceDirectory, "node_modules/.bun/@silvia-odwyer+photon-node@0.3.4/node_modules/@silvia-odwyer/photon-node");
  const literal = JSON.stringify(photon);
  const sourcePrefix = JSON.stringify(path.dirname(sourceDirectory)).slice(1, -1).toLowerCase();
  for (const name of ["index.js", "jugglework.js"]) {
    const file = path.join(sourceDirectory, "build/server", name);
    const original = readFileSync(file, "utf8");
    const relocated = original.replaceAll(`__dirname=${literal}`, "__dirname=import.meta.dirname")
      .replaceAll(`__dirname = ${literal}`, "__dirname = import.meta.dirname");
    if (relocated.toLowerCase().includes(sourcePrefix) || relocated.toLowerCase().includes(path.dirname(sourceDirectory).replaceAll("\\", "/").toLowerCase())) {
      throw new Error(`Unexpected absolute build path in server/${name}`);
    }
    if (relocated !== original) writeFileSync(file, relocated);
  }
}

function assembleBundle(sourceDirectory, destination, target, trustedBun, toonflow, plugin = false) {
  // Always build from the pinned source tree; never use a developer's external checkout.
  mkdirSync(destination, { recursive: true });
  for (const name of bundleDirectories) cpSync(path.join(sourceDirectory, "build", name), path.join(destination, name), { recursive: true });
  for (const name of ["videoNode", "videoGenerationNode", "frameAnalysisNode"]) {
    if (!existsSync(path.join(destination, "nodes", `${name}.umd.js`))) throw new Error(`Required local-media node was not built: ${name}`);
  }
  copyFileSync(path.join(sourceDirectory, "LICENSE"), path.join(destination, "LICENSE"));
  if (plugin) verifyWindowsPluginAssets(destination);
  const runtime = path.join(destination, target.executableName);
  copyFileSync(trustedBun.path, runtime);
  chmodSync(runtime, 0o755);

  const executable = inspectToonFactoryExecutable(runtime);
  if (executable.platform !== target.platform || executable.arch !== target.arch || executable.format !== target.format) {
    throw new Error(`Resolved Bun is ${executable.platform}/${executable.arch}/${executable.format}, expected ${target.platform}/${target.arch}/${target.format}`);
  }
  const files = inventoryToonFactoryBundle(destination);
  const inventorySha256 = createHash("sha256").update(JSON.stringify(files)).digest("hex");
  writeFileSync(path.join(destination, "build-manifest.json"), `${JSON.stringify({
    schemaVersion: 3,
    toonflow,
    target,
    bun: { version: trustedBun.trusted.version, platform: target.platform, arch: target.arch, executableName: target.executableName, format: target.format, bytes: statSync(runtime).size, sha256: trustedBun.sha256, provenance: trustedBun.trusted.provenance },
    inventorySha256,
    files,
  }, null, 2)}\n`);
  return inventorySha256;
}

export function verifyWindowsPluginAssets(directory) {
  // Only JS and the static formats emitted by the current build are portable.
  // In particular: no node_modules, native addons, bytecode or host media binaries.
  const allowed = {
    server: /^(index|jugglework)\.js$/,
    web: /^(index\.html|.+\.(js|css|svg|png))$/,
    nodes: /^[\w]+\.umd\.js$/,
    tools: /^[\w]+\.tool\.js$/,
    skills: /\.md$/,
    mcp: /^(index\.js|stdio\.js|package\.json|skill\.d\.ts|README\.md|skills\/.+\.md)$/,
  };
  const seen = new Set();
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  function visit(current, prefix = "") {
    if (!lstatSync(current).isDirectory()) throw new Error(`Invalid plugin asset directory: ${current}`);
    const entries = readdirSync(current, { withFileTypes: true });
    if (!entries.length) throw new Error(`Empty plugin asset directory: ${current}`);
    for (const entry of entries) {
      const relative = prefix + entry.name;
      if (relative.length > 240 || !/^[a-z0-9_@.-]+$/i.test(entry.name) || entry.name.endsWith(".") ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(entry.name) || seen.has(relative.toLowerCase())) {
        throw new Error(`Invalid Windows plugin asset path: ${relative}`);
      }
      seen.add(relative.toLowerCase());
      const file = path.join(current, entry.name);
      const [group, ...parts] = relative.split("/");
      if (entry.isDirectory() && Object.hasOwn(allowed, group)) {
        visit(file, `${relative}/`);
        continue;
      }
      if (!entry.isFile() || !(relative === "LICENSE" || (Object.hasOwn(allowed, group) && allowed[group].test(parts.join("/"))))) {
        throw new Error(`Unexpected plugin asset: ${relative}`);
      }
      const bytes = readFileSync(file);
      try {
        if (relative.endsWith(".png")) {
          if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" || bytes.toString("ascii", 12, 16) !== "IHDR" ||
              bytes.subarray(-12).toString("hex") !== "0000000049454e44ae426082") throw new Error();
        } else {
          // Bundled JS can contain literal control characters inside strings.
          utf8.decode(bytes);
          if (/^(4d5a|7f454c46|0061736d)/.test(bytes.subarray(0, 4).toString("hex")) ||
              (!relative.endsWith(".js") && bytes.includes(0))) throw new Error();
        }
      } catch {
        throw new Error(`Invalid plugin asset content: ${relative}`);
      }
    }
  }
  visit(directory);
}

function buildWindowsPlugin([runName, x64Bun, arm64Bun, ...extra]) {
  if (!runName || !/^[a-z0-9][a-z0-9-]{0,63}$/i.test(runName) || !path.isAbsolute(x64Bun ?? "") || !path.isAbsolute(arm64Bun ?? "") || extra.length) {
    throw new Error("Usage: buildToonFactory.mjs --windows-plugin <new-output-name> <absolute-x64-bun.exe> <absolute-arm64-bun.exe>");
  }
  const host = resolveToonFactoryBuildTarget();
  if (host.platform !== "win32") throw new Error("The Windows plugin build requires Windows host tooling");
  const runtimes = [["x64", x64Bun], ["arm64", arm64Bun]].map(([arch, file]) => {
    const target = { platform: "win32", arch, executableName: "bun.exe", format: "pe" };
    return { target, bun: resolveTrustedBunBinary(file, target) };
  });
  const compiler = runtimes.find(({ target }) => target.arch === host.arch).bun;
  const directory = path.join(root, "out", "toon-factory-plugin", runName);
  mkdirSync(path.dirname(directory), { recursive: true });
  mkdirSync(directory); // Never delete or overwrite a previous payload.
  let scratch;
  try {
    // Keep Bun's deeply nested Windows install paths short.
    scratch = mkdtempSync(path.join(root, "out", "tf"));
    const cleanSource = path.join(scratch, "s");
    mkdirSync(cleanSource);
    const commit = run("git", ["rev-parse", "--verify", "HEAD"], { cwd: root, capture: true });
    const archive = path.join(scratch, "source.tar");
    run("git", ["archive", "--format=tar", `--output=${archive}`, `${commit}:modules/toonflowV2`], { cwd: root });
    const systemRoot = process.env.SystemRoot;
    const system32 = path.join(systemRoot, "System32");
    run(path.join(system32, "tar.exe"), ["-xf", archive, "-C", cleanSource], { cwd: scratch });
    console.log(`Building Windows Toon Factory plugin from Git ${commit}`);
    // Keep ambient VITE_*, appVersion, NODE_OPTIONS and target overrides out of the build.
    const env = {
      SystemRoot: systemRoot, ComSpec: path.join(system32, "cmd.exe"), PATHEXT: ".COM;.EXE;.BAT;.CMD",
      PATH: [path.dirname(compiler.path), path.dirname(process.execPath), system32].join(path.delimiter),
      USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA, TEMP: scratch, TMP: scratch,
      NODE_ENV: "production",
    };
    const toonflow = compileToonflow(cleanSource, compiler, env);
    makeWindowsServerRelocatable(cleanSource);
    for (const { target, bun } of runtimes) {
      const destination = path.join(directory, `win32-${target.arch}`, "toonFactoryV2");
      assembleBundle(cleanSource, destination, target, bun, toonflow, true);
      const result = verifyToonFactoryBundle(destination, target);
      console.log(`Static verification: ${destination} (${result.fileCount} files, inventorySha256=${result.inventorySha256})`);
    }
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

export async function main(args = process.argv.slice(2)) {
  if (args[0] === "--windows-plugin") return buildWindowsPlugin(args.slice(1));
  if (args.length) throw new Error(`Unknown Toon Factory build option: ${args[0]}`);
  const target = resolveToonFactoryBuildTarget();
  await buildMediaTools({ target });
  const trustedBun = resolveTrustedBunBinary(process.env.BUN_BINARY || "bun", target);
  const toonflow = compileToonflow(source, trustedBun);
  rmSync(output, { recursive: true, force: true });
  const inventorySha256 = assembleBundle(source, output, target, trustedBun, toonflow);
  console.log(`Toonflow v2 module built: ${output} (inventorySha256=${inventorySha256})`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
