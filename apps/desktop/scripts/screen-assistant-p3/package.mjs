// Run after screen-assistant:p0 --setup and build:electron. Never modify the release lock or bundle.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAllDocuments } from "yaml";

const here = fileURLToPath(new URL(".", import.meta.url));
const desktop = resolve(here, "../..");
const root = resolve(desktop, "../..");
const version = process.argv.includes("--p16") ? "P16" : process.argv.includes("--p13.1") ? "P13.1" : process.argv.includes("--p13") ? "P13" : process.argv.includes("--p12") ? "P12" : process.argv.includes("--p11") ? "P11" : process.argv.includes("--p10") ? "P10" : process.argv.includes("--p9") ? "P9" : process.argv.includes("--p8") ? "P8" : process.argv.includes("--p7") ? "P7" : process.argv.includes("--p6") ? "P6" : process.argv.includes("--p5") ? "P5" : process.argv.includes("--p4") ? "P4" : "P3";
const work = join(root, "tmp/screen-assistant-" + version.toLowerCase());
const bundle = join(work, "package/mac-arm64/JuggleWork " + version + ".app");
const env = {
  ...process.env,
  CSC_NAME: "-",
  JUGGLEWORK_COMPUTER_USE_CODESIGN_IDENTITY: "-",
  MACOS_NOTARIZE: "false",
};
const read = (file) => readFileSync(file, "utf8");
function run(file, args, cwd = desktop) {
  execFileSync(file, args, { cwd, stdio: "inherit", env });
}

// pnpm 12 may write a package-manager document before the dependency document,
// while its list command expects a single document. Query a temporary mirror of
// the installed graph only if its lock matches the dependency document exactly.
function prepareList(mirror) {
  const lock = read(join(root, "pnpm-lock.yaml"));
  const documents = parseAllDocuments(lock);
  if (documents.length === 1) return;
  const installed = read(join(root, "node_modules/.pnpm/lock.yaml"));
  if (documents.length !== 2 || !lock.endsWith("\n---\n" + installed))
    throw new Error("Install the locked dependencies first");
  const link = (rel) => symlinkSync(join(root, rel), join(mirror, rel), "dir");
  for (const rel of [
    "",
    "apps/desktop",
    ...readdirSync(join(root, "packages")).map((name) => "packages/" + name),
  ]) {
    const file = join(rel, "package.json");
    if (!existsSync(join(root, file))) continue;
    mkdirSync(join(mirror, rel), { recursive: true });
    cpSync(join(root, file), join(mirror, file));
    link(join(rel, "node_modules"));
  }
  cpSync(join(root, "pnpm-workspace.yaml"), join(mirror, "pnpm-workspace.yaml"));
  writeFileSync(join(mirror, "pnpm-lock.yaml"), installed);
  const deps = execFileSync(
    "pnpm",
    ["list", "--prod", "--json", "--depth", "Infinity", "--silent", "--loglevel=error"],
    {
      cwd: join(mirror, "apps/desktop"),
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    },
  ).replaceAll(mirror + "/", root + "/");
  if (JSON.parse(deps)[0]?.path !== desktop) throw new Error("Unexpected pnpm graph");
  writeFileSync(join(mirror, "deps.json"), deps);
  const pnpm = execFileSync("which", ["pnpm"], { encoding: "utf8" }).trim();
  writeFileSync(
    join(mirror, "pnpm"),
    [
      "#!/bin/sh",
      'if [ "$1" = list ]; then exec cat "$(dirname "$0")/deps.json"; fi',
      'exec "$P3_PNPM" "$@"',
      "",
    ].join("\n"),
    { mode: 0o700 },
  );
  env.P3_PNPM = pnpm;
  env.PATH = mirror + ":" + env.PATH;
}

if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("Apple Silicon macOS required");
mkdirSync(work, { recursive: true });
const mirror = mkdtempSync(join(work, "list-"));
try {
  if (version !== "P3") run(process.execPath, [resolve(here, "../screen-assistant-p4/setup.mjs")]);
  prepareList(mirror);
  run(join(desktop, "node_modules/.bin/electron-builder"), [
    "--config",
    "electron-builder." + version.toLowerCase() + ".cjs",
    "--mac",
    "dir",
    "--arm64",
    "--publish",
    "never",
  ]);
  run(process.execPath, [join(here, "sign.mjs"), bundle]);
  run("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", bundle, join(work, "JuggleWork-" + version + "-arm64.zip")]);
  console.log(bundle);
} finally {
  rmSync(mirror, { recursive: true, force: true });
}
