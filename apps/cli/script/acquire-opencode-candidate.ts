import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import candidate from "../distribution/opencode-v2.5.0.json" with { type: "json" };
import { isDistributionTarget, type DistributionTarget } from "../src/distribution.js";
import { acquirePinnedOpenCode } from "./acquire-opencode.js";

export async function acquireCandidate(target: DistributionTarget, archive: string): Promise<string> {
  const archivePath = resolve(archive);
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(archive) ||
      (process.platform === "win32" && archivePath.startsWith("\\\\")) ||
      !(await stat(archivePath)).isFile()) {
    throw new Error("--archive must name a local archive file");
  }

  const pin = candidate.targets[target];
  if (candidate.version !== "2.5.0" || !pin || !/^[a-f0-9]{64}$/.test(pin.sha256) ||
      (pin.format !== "zip" && pin.format !== "tar.gz") ||
      (pin.executable !== "opencode" && pin.executable !== "opencode.exe")) {
    throw new Error(`Invalid OpenCode v2.5.0 candidate pin for ${target}`);
  }

  // This is a sidecar only, not the stable build's --sidecar-dir layout.
  const outputDirectory = await mkdtemp(join(tmpdir(), `jugglework-opencode-candidate-v2.5.0-${target}-`));
  try {
    return await acquirePinnedOpenCode({
      target,
      asset: { ...pin, format: pin.format, executable: pin.executable },
      source: { archivePath },
      outputDirectory,
    });
  } catch (error) {
    await rm(outputDirectory, { recursive: true, force: true });
    throw error;
  }
}

function candidateArguments(): { target: DistributionTarget; archive: string } {
  const { values: { target, archive } } = parseArgs({
    options: { target: { type: "string" }, archive: { type: "string" } },
  });
  if (!target || !isDistributionTarget(target) || !archive) throw new Error("Expected a supported --target and --archive");
  return { target, archive };
}

if (import.meta.main) {
  try {
    const { target, archive } = candidateArguments();
    acquireCandidate(target, archive)
      .then((path) => console.log(path))
      .catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error("Usage: acquire-opencode-candidate.ts --target <supported-target> --archive <local-file>");
    process.exitCode = 2;
  }
}
