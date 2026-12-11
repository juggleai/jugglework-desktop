import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import pin from "../distribution/opencode-v2.5.0.json" with { type: "json" };
import pkg from "../package.json" with { type: "json" };
import { hostDistributionTarget, sha256File } from "../src/distribution.js";
import { acquireCandidate } from "./acquire-opencode-candidate.js";
import { stageDistribution } from "./build.js";

const target = "bun-darwin-arm64";
const cliRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values: { archive } } = parseArgs({ options: { archive: { type: "string" } } });
if (!archive || hostDistributionTarget() !== target) throw new Error("Requires native macOS arm64 and --archive <local zip>");
const sidecar = await acquireCandidate(target, archive);
try {
  const output = mkdtempSync(join(tmpdir(), "jugglework-cli-candidate-"));
  const scratch = join(output, "build");
  mkdirSync(scratch);
  try {
    const cli = join(scratch, "jugglework");
    execFileSync(process.execPath, ["build", "--no-install", "--compile", "src/candidate-cli.mjs", "--define",
      `__JUGGLEWORK_BUILD_PIN__=${JSON.stringify(pin)}`, "--outfile", cli], { cwd: cliRoot, stdio: "inherit" });
    const root = join(scratch, "package");
    stageDistribution({ target, root, cliBinary: cli, opencodeBinary: sidecar, pin,
      pluginSource: resolve(cliRoot, "../server/dist/opencode-plugins") });
    const path = join(output, `jugglework-cli-v${pkg.version}-candidate-opencode-${pin.version}-${target}.tar.gz`);
    execFileSync("tar", ["-czf", path, "."], { cwd: root, env: { ...process.env, COPYFILE_DISABLE: "1" } });
    writeFileSync(`${path}.sha256`, `${await sha256File(path)}  ${basename(path)}\n`);
    rmSync(scratch, { recursive: true });
    console.log(path);
  } catch (error) {
    rmSync(output, { recursive: true, force: true });
    throw error;
  }
} finally {
  rmSync(dirname(sidecar), { recursive: true, force: true });
}
