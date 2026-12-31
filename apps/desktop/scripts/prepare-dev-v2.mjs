import { createHash } from "node:crypto";
import candidate from "../../cli/distribution/opencode-v2.5.0.json" with { type: "json" };
import { execFileSync } from "node:child_process";
import { readFileSync, chmodSync, linkSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { resolveCandidate } from "./dev-v2.mjs";

if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("Requires macOS arm64");
const temp = execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim();
const dir = join(temp, "opencode/opencode-v2.5.0-darwin-arm64");
const target = join(dir, "opencode");
const scratch = mkdtempSync(join(temp, "jw-install-v2-"));
try {
  const archive = process.env.JUGGLEWORK_DEV_V2_ARCHIVE || join(scratch, "release.zip");
  const bin = join(scratch, "opencode");
  if (!process.env.JUGGLEWORK_DEV_V2_ARCHIVE)
    execFileSync(
      "/usr/bin/curl",
      [
        "-q",
        "--fail",
        "--location",
        "--proto",
        "=https",
        "--max-time",
        "180",
        "-o",
        archive,
        "https://github.com/anomalyco/opencode/releases/download/v2.5.0/opencode-darwin-arm64.zip",
      ],
      { stdio: "inherit" },
    );
  if (
    createHash("sha256").update(readFileSync(archive)).digest("hex") !==
    candidate.targets["bun-darwin-arm64"].sha256
  )
    throw new Error("Unexpected OpenCode v2.5.0 archive");
  execFileSync("/usr/bin/unzip", ["-qq", archive, "opencode", "-d", scratch]);
  await resolveCandidate(temp, bin);
  chmodSync(bin, 0o700);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    linkSync(bin, target);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  console.log(await resolveCandidate(temp, target));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
