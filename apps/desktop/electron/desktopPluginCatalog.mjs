import { hyperFramesRuntimeId, verifyDesktopPluginManifest } from "./desktopPluginPackage.mjs";
import { resolveInstalledHyperFramesRuntime } from "./hyperframesRuntimeInstaller.mjs";
import { videoWorkshopPluginId, videoWorkshopPluginName } from "./videoWorkshopPlugin.mjs";
import { juggleDesignPluginId, juggleDesignVersion, readJuggleDesignVerifiedState } from "./juggleDesignPlugin.mjs";
import { hyperFramesPluginId, readHyperFramesVerifiedState } from "./hyperframesPlugin.mjs";

const PLUGINS = new Set(["toon-factory", "code-review", "jugglegame", "web-clone", videoWorkshopPluginId, juggleDesignPluginId, hyperFramesRuntimeId, hyperFramesPluginId]);
const PUBLISHER = "jugglework";
const versionPattern = /^\d+\.\d+\.\d+$/;
export const OFFICIAL_DESKTOP_PLUGIN_CATALOG = "https://work.juggle.im/jwork/api/v1/desktop-plugins";
export const OFFICIAL_DESKTOP_PLUGIN_CDN = "https://downloads.jugglework.cn";
const objectNames = { archive: "package.zip", manifest: "release.json", signature: "release.sig" };

// Older clients only understand the v1 declaration. Honor removal and future catalog releases.
export function withWorkshopRelease(entries) {
  return entries.map(entry => {
    if (entry?.id !== videoWorkshopPluginId || entry.target !== "universal" || entry.version !== "1.0.0") return entry;
    const version = "2.0.0";
    const base = `${OFFICIAL_DESKTOP_PLUGIN_CDN}/desktop-plugins/v1/${PUBLISHER}/${videoWorkshopPluginId}/${version}/universal`;
    return { ...entry, version, archive: `${base}/package.zip`, manifest: `${base}/release.json`, signature: `${base}/release.sig` };
  });
}

function httpsUrl(value, origin) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash || (origin && origin !== url.origin)) {
    throw new Error("Invalid official desktop package URL");
  }
  return url;
}

async function boundedFetch(url, limit, fetcher) {
  const response = await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(120_000) });
  if (!response.ok || !response.body) throw new Error("Official desktop package download failed");
  const reader = response.body.getReader();
  let size = 0;
  const parts = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(parts, size);
      size += value.byteLength;
      if (size > limit) throw new Error("Official desktop package download exceeds its size limit");
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Package source and runtime opt-in belong to the main process. */
export function createDesktopPluginCatalog({ catalogUrl, downloadOrigin = undefined, trustedPublicKey, registry, target, fetcher = fetch,
  requiresRuntimeProof = (_id) => false, onChanged = (_id) => {}, mapEntries = entries => entries,
  readVideoWorkshopStatus = async () => ({ verifiedInstalled: false, installedVersion: null }),
  readJuggleDesignStatus = () => readJuggleDesignVerifiedState({ registry, target, trustedPublicKey }),
  readHyperFramesStatus = () => readHyperFramesVerifiedState({ registry, target, trustedPublicKey }) }) {
  const catalog = catalogUrl && trustedPublicKey ? httpsUrl(catalogUrl) : null;
  const pinnedOrigin = downloadOrigin ? httpsUrl(downloadOrigin).origin : null;
  function assetUrl(entry, key) {
    const url = httpsUrl(entry[key], pinnedOrigin ?? catalog.origin);
    if (pinnedOrigin) {
      const expected = `/desktop-plugins/v1/${PUBLISHER}/${entry.id}/${entry.version}/${entry.target}/${objectNames[key]}`;
      if (url.pathname !== expected || url.search) throw new Error("Invalid official desktop package object path");
    }
    return url;
  }
  let pending = Promise.resolve();
  const serialize = action => {
    const result = pending.then(action);
    pending = result.catch(() => {});
    return result;
  };

  async function releases() {
    const raw = JSON.parse((await boundedFetch(catalog, 128 * 1024, fetcher)).toString("utf8"));
    if (raw?.schemaVersion !== 1 || !Array.isArray(raw.entries) || raw.entries.length > 64) throw new Error("Invalid official desktop plugin catalog");
    const selected = new Map();
    const seen = new Set();
    for (const entry of mapEntries(raw.entries)) {
      if (!PLUGINS.has(entry?.id) || (entry.target !== target && entry.target !== "universal")) continue;
      if (entry.id === hyperFramesRuntimeId && (entry.target === "universal" || entry.target !== target)) continue;
      if (entry.id === hyperFramesPluginId && entry.target !== "universal") continue;
      if (entry.id === juggleDesignPluginId && (entry.target !== "universal" || entry.version !== juggleDesignVersion)) continue;
      if (typeof entry.version !== "string" || entry.version.trim() !== entry.version || !versionPattern.test(entry.version) ||
        typeof entry.name !== "string" || entry.name.length < 1 || entry.name.length > 100) throw new Error("Invalid official desktop plugin release");
      for (const key of Object.keys(objectNames)) assetUrl(entry, key);
      const identity = `${entry.id}/${entry.target}`;
      if (seen.has(identity)) throw new Error("Duplicate official desktop plugin release");
      seen.add(identity);
      const previous = selected.get(entry.id);
      if (!previous || entry.target === target) selected.set(entry.id, entry);
    }
    return selected;
  }

  const declarations = new Map([
    [videoWorkshopPluginId, { name: videoWorkshopPluginName, read: readVideoWorkshopStatus }],
    [juggleDesignPluginId, { name: "JuggleDesign", read: readJuggleDesignStatus }],
    [hyperFramesPluginId, { name: "HyperFrames", read: readHyperFramesStatus }],
  ]);
  async function localEntries(selected = new Map()) {
    const entries = [];
    for (const [id, { name, read }] of declarations) {
      if (selected.has(id)) continue;
      const status = await read();
      if (status.verifiedInstalled && status.installedVersion) entries.push({ id, name, version: status.installedVersion, ...status });
    }
    return entries;
  }

  return {
    resolveHyperFramesRuntime: () => serialize(() => resolveInstalledHyperFramesRuntime({ registry, target, trustedPublicKey })),
    async list() {
      if (!catalog) return { configured: false, entries: [] };
      let selected, installed;
      try {
        [selected, installed] = await Promise.all([releases(), registry.list()]);
      } catch (error) {
        // Keep a verified installation visible for offline use/uninstall, without advertising a download.
        const local = await localEntries();
        if (local.length) return { configured: false, entries: local };
        throw error;
      }
      const entries = await Promise.all([...selected.values()].map(async ({ id, name, version }) => {
        const declaration = declarations.get(id);
        if (declaration) return { id, name: declaration.name, version, ...await declaration.read() };
        return { id, name, version, installedVersion: installed.find(item => item.id === id && item.publisher === PUBLISHER &&
          (!requiresRuntimeProof(id) || item.runtimeReady === true))?.version ?? null };
      }));
      entries.push(...await localEntries(selected));
      return { configured: true, entries };
    },
    install: (id, version, authorize) => serialize(async () => {
      if (!catalog || !PLUGINS.has(id) || typeof version !== "string") throw new Error("Unknown official desktop plugin");
      const release = (await releases()).get(id);
      if (release?.version !== version) throw new Error("Official desktop plugin release changed; refresh the catalog");
      const get = (key, limit) => boundedFetch(assetUrl(release, key), limit, fetcher);
      const [manifestBytes, signature] = await Promise.all([get("manifest", 2 * 1024 * 1024), get("signature", 64)]);
      const expected = { publisher: PUBLISHER, id, version, target: release.target };
      const { bytes } = verifyDesktopPluginManifest({ manifestBytes, signature, trustedPublicKey, expected });
      const archive = await get("archive", bytes);
      await authorize();
      await registry.install({ manifestBytes, signature, trustedPublicKey, archive, expected,
        ...(id === hyperFramesRuntimeId || declarations.has(id) || requiresRuntimeProof(id) ? { authorizeCommit: authorize } : {}) });
      onChanged(id);
      await registry.collectPreviewOrphans().catch(() => {});
    }),
    uninstall: (id, authorize) => serialize(async () => {
      if (!catalog || !PLUGINS.has(id)) throw new Error("Unknown official desktop plugin");
      await authorize();
      await registry.unregister(PUBLISHER, id);
      onChanged(id);
      // Unregister is the committed uninstall. Cleanup is best-effort and must
      // not prevent host-side teardown or report the completed mutation as failed.
      await registry.collectPreviewOrphans().catch(() => {});
    }),
  };
}
