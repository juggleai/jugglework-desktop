import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { stageDesktopPluginPackage } from "./desktopPluginPackage.mjs";

const identifier = value => typeof value === "string" && value.length > 0 && value.length <= 80 &&
  !/[^a-z0-9-]/.test(value) && /^[a-z0-9]/.test(value);
const digest = value => typeof value === "string" && value.length === 64 && !/[^a-f0-9]/.test(value);

/** Single writer, owned by the Electron main process. No renderer paths are accepted. */
export function createDesktopPluginRegistry(root, { prepareInstallation = null } = {}) {
  const registry = path.join(root, "registry.json");
  const packageRoot = path.join(root, "packages");
  let pending = Promise.resolve();
  /** @template T @param {() => Promise<T>} job */
  const serialize = job => {
    const result = pending.then(job);
    pending = result.then(() => {}, () => {});
    return result;
  };

  async function read() {
    try {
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
      const directories = await readdir(packageRoot).catch(error => {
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
      const info = await lstat(directory).catch(error => {
        if (error?.code === "ENOENT") return null;
        throw error;
      });
      return info?.isDirectory() ? { ...entry, directory } : null;
    }),
    install: input => serialize(async () => {
      const { publisher, id } = input.expected ?? {};
      if (!identifier(publisher) || !identifier(id)) throw new Error("Invalid desktop plugin identity");
      const installations = await read();
      const staged = await stageDesktopPluginPackage(path.join(root, "staging"), input);
      const directory = randomUUID();
      const destination = path.join(packageRoot, directory);
      let moved = false;
      try {
        const runtimeReady = await prepareInstallation?.(staged.directory, input);
        const entry = { publisher, id, version: staged.manifest.version, target: staged.manifest.target,
          sha256: staged.manifest.sha256, directory, ...(runtimeReady === true ? { runtimeReady: true } : {}) };
        await mkdir(packageRoot, { recursive: true, mode: 0o700 });
        await input.authorizeCommit?.();
        await rename(staged.directory, destination);
        moved = true;
        await save([...installations.filter(item => !same(item, publisher, id)), entry]);
        // Old directories are retained until the caller runs garbage collection.
        return entry;
      } catch (error) {
        await rm(moved ? destination : staged.directory, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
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
