import path from "node:path";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, mkdir, rm, writeFile } from "node:fs/promises";
import { installBundledSkillCollection, managedSkillStatus, removeManagedSkill } from "./bundled-jugglechat-skills.mjs";
import { verifyDesktopPluginManifest } from "./desktopPluginPackage.mjs";

export const WEB_CLONE_ID = "web-clone";
const OWNER = "jugglework-desktop:plugin:web-clone";

function inventory(manifest) {
  const [file] = manifest.files;
  if (manifest.files.length !== 1 || file?.path !== "SKILL.md" || file.bytes < 1 || file.bytes > 64 * 1024) throw new Error("WEB_CLONE_INVALID_INVENTORY");
  return file;
}

export async function prepareWebCloneInstallation(directory, input) {
  inventory(verifyDesktopPluginManifest(input));
  await writeFile(path.join(directory, "release.json"), input.manifestBytes, { flag: "wx", mode: 0o600 });
  await writeFile(path.join(directory, "release.sig"), input.signature, { flag: "wx", mode: 0o600 });
  return true;
}

async function readBounded(file, max) {
  const info = await lstat(file);
  if (!info.isFile() || info.size > max) throw new Error("WEB_CLONE_INVALID_FILE");
  const bytes = await readFile(file);
  if (bytes.length !== info.size) throw new Error("WEB_CLONE_INVALID_FILE");
  return bytes;
}

export async function readInstalledWebClone({ registry, target, trustedPublicKey }) {
  const expected = await registry.resolve("jugglework", WEB_CLONE_ID);
  if (!expected?.runtimeReady) return null;
  if (expected.target !== target) throw new Error("WEB_CLONE_TARGET_MISMATCH");
  const [manifestBytes, signature, skill] = await Promise.all([
    readBounded(path.join(expected.directory, "release.json"), 128 * 1024),
    readBounded(path.join(expected.directory, "release.sig"), 64),
    readBounded(path.join(expected.directory, "SKILL.md"), 64 * 1024),
  ]);
  const manifest = verifyDesktopPluginManifest({ expected, trustedPublicKey, manifestBytes, signature });
  const file = inventory(manifest);
  if (manifest.sha256 !== expected.sha256 || skill.length !== file.bytes || createHash("sha256").update(skill).digest("hex") !== file.sha256) throw new Error("WEB_CLONE_ASSET_MISMATCH");
  return skill;
}

export function createWebCloneInstallation(skillsDir) {
  const destination = path.join(skillsDir, WEB_CLONE_ID);
  const status = () => managedSkillStatus(destination, OWNER);
  return {
    async assertInstallable() {
      // An untouched bundled copy is eligible for migration. Do not remove it
      // during preflight: fetching or verifying the new release may still fail.
      if (await status() === "conflict" && await managedSkillStatus(destination) !== "installed") throw new Error("DESKTOP_PLUGIN_SKILL_CONFLICT");
    },
    async install(skill) {
      if (await status() === "conflict" && !await removeManagedSkill(destination)) throw new Error("DESKTOP_PLUGIN_SKILL_CONFLICT");
      await mkdir(skillsDir, { recursive: true });
      const source = await mkdtemp(path.join(skillsDir, ".web-clone-source-"));
      try {
        await mkdir(path.join(source, WEB_CLONE_ID));
        await writeFile(path.join(source, WEB_CLONE_ID, "SKILL.md"), skill);
        const result = await installBundledSkillCollection(source, skillsDir, { ownershipMode: "managed", include: [WEB_CLONE_ID], owner: OWNER });
        if (result.conflicts.length || await status() !== "installed") throw new Error("DESKTOP_PLUGIN_INSTALL_FAILED");
      } finally { await rm(source, { recursive: true, force: true }); }
    },
    async uninstall() {
      if (await status() !== "installed") return;
      if (!await removeManagedSkill(destination, OWNER)) throw new Error("DESKTOP_PLUGIN_SKILL_CONFLICT");
    },
    isInstalled: async () => await status() === "installed",
    removeLegacy: () => removeManagedSkill(destination),
  };
}
