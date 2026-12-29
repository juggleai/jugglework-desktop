import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const id = "juggledesign";
const version = "1.0.0";

// The implementation ships in the dev tree. Only its activation record is installed;
// never admit this ID to the remote package or executable allowlist.
export function withJuggleDesign(catalog, { isDevMode, isPackaged, root }) {
  if (!isDevMode || isPackaged) return catalog;
  const file = join(root, `${id}.state`);
  async function entry() {
    const state = await readFile(file, "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    const enabled = state === `${version}:enabled`;
    const verifiedInstalled = enabled || state === `${version}:disabled`;
    return { id, name: "JuggleDesign", version, installedVersion: verifiedInstalled ? version : null, verifiedInstalled, enabled };
  }
  async function save(enabled, authorize) {
    await mkdir(root, { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    try {
      await writeFile(temp, `${version}:${enabled ? "enabled" : "disabled"}`, { mode: 0o600, flag: "wx" });
      await authorize();
      await rename(temp, file);
    } finally { await rm(temp, { force: true }); }
  }
  return {
    ...catalog,
    async list() {
      const result = await catalog.list().catch(() => ({ configured: false, entries: [], remoteFailed: true }));
      return { ...result, entries: [...result.entries.filter(item => item.id !== id), await entry()] };
    },
    async install(key, requested, authorize) {
      if (key !== id) return catalog.install(key, requested, authorize);
      if (requested !== version) throw new Error("Official desktop plugin release changed");
      if (!(await entry()).verifiedInstalled) await save(true, authorize);
    },
    async setEnabled(key, enabled, authorize) {
      if (key !== id || typeof enabled !== "boolean") throw new Error("DESKTOP_PLUGIN_UNSUPPORTED");
      if (!(await entry()).verifiedInstalled) throw new Error("DESKTOP_PLUGIN_NOT_INSTALLED");
      await save(enabled, authorize);
    },
    async uninstall(key, authorize) {
      if (key !== id) return catalog.uninstall(key, authorize);
      await authorize();
      await rm(file, { force: true });
    },
  };
}
