import { generateKeyPairSync, createPrivateKey, createPublicKey } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createDesktopPluginCatalog, OFFICIAL_DESKTOP_PLUGIN_CDN } from "../electron/desktopPluginCatalog.mjs";
import { devReleaseEntry } from "../electron/desktopPluginDevCatalog.mjs";
import { createDesktopPluginRegistry } from "../electron/desktopPluginRegistry.mjs";
import { musicPluginId, soundPluginId } from "../electron/juggle3DDeclaration.mjs";
import { prepareWorkshopInstallation } from "../electron/juggle3DPlugin.mjs";
import { createSignedDesktopPluginRelease } from "./signDesktopPlugin.mjs";

// Each preview has its own local identity, separate from the release CLI.
async function devKey(root, storage, slug, label) {
  if (!storage.isEncryptionAvailable() || (process.platform === "linux" && storage.getSelectedStorageBackend?.() === "basic_text")) {
    throw Error(`${label}开发目录需要可用的系统安全存储。`);
  }
  const file = join(root, `local-${slug}-key.bin`);
  try {
    return createPrivateKey(storage.decryptString(await readFile(file)));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const { privateKey } = generateKeyPairSync("ed25519");
  const sealed = storage.encryptString(privateKey.export({ type: "pkcs8", format: "pem" }));
  await mkdir(root, { recursive: true, mode: 0o700 });
  await writeFile(file, sealed, { flag: "wx", mode: 0o600 });
  return privateKey;
}

export async function createWorkshopDevCatalog(userData, target, storage, { id, version, label, name, archive, grants }) {
  if (id !== soundPluginId && id !== musicPluginId) throw Error("Unsupported workshop preview");
  const slug = id.slice("workshop-".length);
  const root = join(userData, "desktop-plugins", `local-${slug}-dev-v1`);
  const key = await devKey(root, storage, slug, label);
  const trustedPublicKey = createPublicKey(key);
  const expected = { id, version, publisher: "jugglework", target: "universal" };
  const release = createSignedDesktopPluginRelease({ archive, expected, key, trustedPublicKey, grants });
  const entry = devReleaseEntry(id, version, expected.target, `${label} · ${name}（本地开发版）`);
  const catalogUrl = `https://${slug}-dev.invalid/catalog`;
  const registry = createDesktopPluginRegistry(join(root, "installed"), { prepareInstallation: prepareWorkshopInstallation });
  const options = { registry, target, trustedPublicKey };
  const local = createDesktopPluginCatalog({ ...options, catalogUrl, downloadOrigin: OFFICIAL_DESKTOP_PLUGIN_CDN,
    // Feed the existing installer only the exact, in-memory artifacts from this
    // checkout. There is no network fallback or user-supplied package root.
    fetcher: async url => {
      if (url.href === catalogUrl) return Response.json({ schemaVersion: 1, entries: [entry] });
      if (url.href === entry.manifest) return new Response(release.manifestBytes);
      if (url.href === entry.signature) return new Response(release.signature);
      if (url.href === entry.archive) return new Response(archive);
      throw Error(`Unexpected ${name} development asset`);
    } });
  function overlay(standard) {
    return {
      async list() {
        const [preview, other] = await Promise.all([local.list(), standard.list().catch(() => ({ entries: [] }))]);
        return { ...preview, entries: [...preview.entries, ...other.entries.filter(item => item.id !== id)] };
      },
      install: (plugin, selected, authorize) => (plugin === id ? local : standard).install(plugin, selected, authorize),
      uninstall: (plugin, authorize) => (plugin === id ? local : standard).uninstall(plugin, authorize),
    };
  }
  return { id, options, overlay };
}
