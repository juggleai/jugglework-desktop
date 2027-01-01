import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { stageDesktopPluginPackage } from "./desktopPluginPackage.mjs";
import { isWorkshopId, isWorkshopVersion, newerWorkshopVersion } from "./juggle3DDeclaration.mjs";
import { verifyWorkshopInstallation } from "./juggle3DPlugin.mjs";

const identifier = value => typeof value === "string" && value.length > 0 && value.length <= 80 &&
  !/[^a-z0-9-]/.test(value) && /^[a-z0-9]/.test(value);
const digest = value => typeof value === "string" && value.length === 64 && !/[^a-f0-9]/.test(value);

/** Single writer, owned by the Electron main process. No renderer paths are accepted. */
export function createDesktopPluginRegistry(root, { prepareInstallation = null } = {}) {
  const registry = path.join(root, "registry.json");
  const packageRoot = path.join(root, "packages");
  const stagingRoot = path.join(root, "staging");
  let pending = Promise.resolve();
  /** @template T @param {() => Promise<T>} job */
  const serialize = job => {
    const result = pending.then(job);
    pending = result.then(() => {}, () => {});
    return result;
  };

  // Do not follow a redirected registry, staging tree or package root. In
  // particular orphan collection must never recurse through a junction.
  async function checkDirectory(directory) {
    if (!(await lstat(directory)).isDirectory()) throw new Error("Invalid desktop plugin directory");
  }

  async function read() {
    try {
      await checkDirectory(root);
      const stat = await lstat(registry);
      if (!stat.isFile() || stat.nlink !== 1) throw new Error("Invalid desktop plugin registry");
      const state = JSON.parse(await readFile(registry, "utf8"));
      if (state?.schemaVersion !== 1 || !Array.isArray(state.installations) || state.installations.some(entry =>
        !identifier(entry?.publisher) || !identifier(entry.id) || !digest(entry.sha256) || typeof entry.version !== "string" ||
        typeof entry.target !== "string" || !identifier(entry.directory))) throw new Error("Invalid desktop plugin registry");
      return state.installations;
    } catch (error) {
      if (error?.code === "ENOENT") return [];
      throw error;
    }
  }

  async function save(installations) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    await checkDirectory(root);
    const temporary = `${registry}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify({ schemaVersion: 1, installations }), { flag: "wx", mode: 0o600, flush: true });
      await rename(temporary, registry);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  const same = (entry, publisher, id) => entry.publisher === publisher && entry.id === id;

  return {
    // Only call on the dedicated preview root: no runtime ever leases these files.
    collectPreviewOrphans: () => serialize(async () => {
      const current = new Set((await read()).map(entry => entry.directory));
      const directories = await checkDirectory(packageRoot).then(() => readdir(packageRoot)).catch(error => {
        if (error?.code === "ENOENT") return [];
        throw error;
      });
      for (const directory of directories) {
        if (!current.has(directory) && /^[0-9a-f-]{36}$/.test(directory)) {
          await rm(path.join(packageRoot, directory), { recursive: true, force: true });
        }
      }
    }),
    list: () => serialize(read),
    resolve: (publisher, id) => serialize(async () => {
      const entry = (await read()).find(item => same(item, publisher, id));
      if (!entry) return null;
      const directory = path.join(packageRoot, entry.directory);
      const info = await checkDirectory(packageRoot).then(() => lstat(directory)).catch(error => {
        if (error?.code === "ENOENT") return null;
        throw error;
      });
      return info?.isDirectory() ? { ...entry, directory } : null;
    }),
    install: input => serialize(async () => {
      const { publisher, id } = input.expected ?? {};
      if (!identifier(publisher) || !identifier(id)) throw new Error("Invalid desktop plugin identity");
      const installations = await read();
      const workshop = isWorkshopId(id);
      const previous = installations.find(item => same(item, publisher, id));
      if (workshop && newerWorkshopVersion(previous?.version, input.expected.version)) throw new Error("WORKSHOP_DOWNGRADE");
      const staged = await stageDesktopPluginPackage(stagingRoot, input);
      const directory = randomUUID();
      const destination = path.join(packageRoot, directory);
      let moved = false;
      try {
        const runtimeReady = await prepareInstallation?.(staged.directory, input);
        const entry = { publisher, id, version: staged.manifest.version, target: staged.manifest.target,
          sha256: staged.manifest.sha256, directory, ...(runtimeReady === true ? { runtimeReady: true } : {}),
          ...(workshop && typeof input.name === "string" ? { name: input.name } : {}),
          // A v1 declaration can carry a disable preference, never executable proof.
          ...(workshop ? { enabled: previous?.enabled === undefined || previous.enabled === true } : {}) };
        await mkdir(packageRoot, { recursive: true, mode: 0o700 });
        if (await input.authorizeCommit?.() === false) throw new Error("DESKTOP_PLUGIN_POLICY_DENIED");
        if (workshop) {
          await checkDirectory(root);
          await checkDirectory(stagingRoot);
          await checkDirectory(packageRoot);
        }
        await rename(staged.directory, destination);
        moved = true;
        if (workshop) await verifyWorkshopInstallation({ ...entry, directory: destination }, input.trustedPublicKey);
        await save([...installations.filter(item => !same(item, publisher, id)), entry]);
        // Old directories are retained until the caller runs garbage collection.
        return entry;
      } catch (error) {
        await checkDirectory(root).then(() => checkDirectory(moved ? packageRoot : stagingRoot))
          .then(() => rm(moved ? destination : staged.directory, { recursive: true, force: true })).catch(() => {});
        throw error;
      }
    }),
    setWorkshopEnabled: (verified, enabled, authorizeCommit) => serialize(async () => {
      if (verified?.publisher !== "jugglework" || !isWorkshopId(verified.id) || typeof enabled !== "boolean") {
        throw new Error("DESKTOP_PLUGIN_INVALID_ARGUMENT");
      }
      const installations = await read();
      const entry = installations.find(item => same(item, "jugglework", verified.id));
      // Never apply a pending toggle to a replacement installation.
      if (!entry || !isWorkshopVersion(entry.version) || entry.runtimeReady !== true || entry.target !== "universal" ||
          path.join(packageRoot, entry.directory) !== verified.directory || entry.sha256 !== verified.sha256 ||
          entry.version !== verified.version || entry.target !== verified.target) throw new Error("DESKTOP_PLUGIN_NOT_INSTALLED");
      if (await authorizeCommit() === false) throw new Error("DESKTOP_PLUGIN_POLICY_DENIED");
      entry.enabled = enabled;
      await save(installations);
    }),
    unregister: (publisher, id) => serialize(async () => {
      const installations = await read();
      const entry = installations.find(item => same(item, publisher, id));
      if (!entry) return null;
      await save(installations.filter(item => !same(item, publisher, id)));
      // Deliberately does not delete files: the runtime must release leases first.
      return entry;
    }),
  };
}
