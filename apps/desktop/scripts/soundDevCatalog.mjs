import { generateKeyPairSync, createPrivateKey, createPublicKey } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createDesktopPluginCatalog, OFFICIAL_DESKTOP_PLUGIN_CDN } from "../electron/desktopPluginCatalog.mjs";
import { devReleaseEntry } from "../electron/desktopPluginDevCatalog.mjs";
import { createDesktopPluginRegistry } from "../electron/desktopPluginRegistry.mjs";
import { soundPluginId as id, soundVersion as version } from "../electron/juggle3DDeclaration.mjs";
import { prepareWorkshopInstallation } from "../electron/juggle3DPlugin.mjs";
import { buildSoundPluginArchive } from "./buildSoundPlugin.mjs";
import { createSignedDesktopPluginRelease } from "./signDesktopPlugin.mjs";

// Dedicated local identity, never the release CLI's key or a renderer-provided
// path. Used only by the dev launcher for the fixed Sound build.
async function devKey(root, storage) {
  if (!storage.isEncryptionAvailable() || (process.platform === "linux" && storage.getSelectedStorageBackend?.() === "basic_text")) {
    throw Error("声音工作台开发目录需要可用的系统安全存储。");
  }
  const file = join(root, "local-sound-key.bin");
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

export async function createSoundDevCatalog(userData, target, storage) {
  const root = join(userData, "desktop-plugins", "local-sound-dev-v1");
  const archive = await buildSoundPluginArchive();
  const key = await devKey(root, storage);
  const trustedPublicKey = createPublicKey(key);
  const expected = { id, version, publisher: "jugglework", target: "universal" };
  const release = createSignedDesktopPluginRelease({ archive, expected, key, trustedPublicKey,
    grants: ["media:audio", "voice:enroll"] });
  const entry = devReleaseEntry(id, version, expected.target, "声音工作台 · JuggleSound（本地开发版）");
  const catalogUrl = "https://sound-dev.invalid/catalog";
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
      throw Error("Unexpected Sound development asset");
    } });
  function overlay(standard) {
    return {
      async list() {
        const [sound, other] = await Promise.all([local.list(), standard.list().catch(() => ({ entries: [] }))]);
        return { ...sound, entries: [...sound.entries, ...other.entries.filter(item => item.id !== id)] };
      },
      install: (plugin, selected, authorize) => (plugin === id ? local : standard).install(plugin, selected, authorize),
      uninstall: (plugin, authorize) => (plugin === id ? local : standard).uninstall(plugin, authorize),
    };
  }
  return { id, options, overlay };
}
