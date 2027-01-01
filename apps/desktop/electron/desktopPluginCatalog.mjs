import { hyperFramesRuntimeId, isOfficialDesktopPluginId, verifyDesktopPluginManifest } from "./desktopPluginPackage.mjs";
import { resolveInstalledHyperFramesRuntime } from "./hyperframesRuntimeInstaller.mjs";
import { videoWorkshopPluginId, videoWorkshopPluginName } from "./videoWorkshopPlugin.mjs";
import { juggleDesignPluginId, juggleDesignVersion, readJuggleDesignVerifiedState } from "./juggleDesignPlugin.mjs";
import { isWorkshopId, isWorkshopVersion, workshopMaxManifest, juggle3DPluginId, newerWorkshopVersion } from "./juggle3DDeclaration.mjs";
import { readWorkshopVerifiedState } from "./juggle3DPlugin.mjs";
import { hyperFramesPluginId, readHyperFramesVerifiedState } from "./hyperframesPlugin.mjs";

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
  requiresRuntimeProof = (_id) => false, onChanged = (_id) => {}, mapEntries = entries => entries, devOverlay = undefined,
  readVideoWorkshopStatus = async () => ({ verifiedInstalled: false, installedVersion: null }),
  readJuggleDesignStatus = () => readJuggleDesignVerifiedState({ registry, target, trustedPublicKey }),
  readWorkshopStatus = id => readWorkshopVerifiedState({ registry, trustedPublicKey }, id),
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

  function selectReleases(entries) {
    const selected = new Map();
    const seen = new Set();
    for (const entry of entries) {
      if (!isOfficialDesktopPluginId(entry?.id) || (entry.publisher !== undefined && entry.publisher !== PUBLISHER) ||
          (entry.target !== target && entry.target !== "universal")) continue;
      if (entry.id === hyperFramesRuntimeId && (entry.target === "universal" || entry.target !== target)) continue;
      if (entry.id === hyperFramesPluginId && entry.target !== "universal") continue;
      if (entry.id === juggleDesignPluginId && (entry.target !== "universal" || entry.version !== juggleDesignVersion)) continue;
      const workshop = isWorkshopId(entry.id);
      if (workshop && (entry.target !== "universal" || !isWorkshopVersion(entry.version))) continue;
      if (typeof entry.version !== "string" || entry.version.trim() !== entry.version || !versionPattern.test(entry.version) ||
        typeof entry.name !== "string" || entry.name.length < 1 || entry.name.length > 100) throw new Error("Invalid official desktop plugin release");
      for (const key of Object.keys(objectNames)) assetUrl(entry, key);
      const identity = `${entry.id}/${entry.target}` + (workshop ? `/${entry.version}` : "");
      if (seen.has(identity)) throw new Error("Duplicate official desktop plugin release");
      seen.add(identity);
      const previous = selected.get(entry.id);
      if (!previous || (workshop ? newerWorkshopVersion(entry.version, previous.version) : entry.target === target)) selected.set(entry.id, entry);
    }
    return selected;
  }

  async function publicReleases() {
    const raw = JSON.parse((await boundedFetch(catalog, 128 * 1024, fetcher)).toString("utf8"));
    if (raw?.schemaVersion !== 1 || !Array.isArray(raw.entries) || raw.entries.length > 64) throw new Error("Invalid official desktop plugin catalog");
    return selectReleases(mapEntries(raw.entries));
  }

  function releases() {
    return devOverlay ? devOverlay(catalog, publicReleases, selectReleases) : publicReleases();
  }

  const declarations = new Map([
    [videoWorkshopPluginId, { name: videoWorkshopPluginName, read: readVideoWorkshopStatus }],
    [juggleDesignPluginId, { name: "JuggleDesign", read: readJuggleDesignStatus }],
    [hyperFramesPluginId, { name: "HyperFrames", read: readHyperFramesStatus }],
  ]);
  async function workshopEntry(id, name, version = undefined) {
    const status = await readWorkshopStatus(id);
    const verifiedInstalled = status.id === id && status.verifiedInstalled === true && isWorkshopVersion(status.installedVersion);
    const installedVersion = verifiedInstalled ? status.installedVersion : null;
    const capabilities = verifiedInstalled && status.enabled === true ? status.capabilities ?? [] : [];
    // Stale mirrors cannot advertise a downgrade. Offline labels are display-only.
    return { id, name: id === juggle3DPluginId ? "Juggle3D" : name, workshop: true,
      version: version === undefined || newerWorkshopVersion(installedVersion, version) ? installedVersion : version,
      ...(capabilities.length ? { capabilities } : {}), verifiedInstalled, installedVersion, enabled: verifiedInstalled && status.enabled === true };
  }
  async function localEntries(installed, selected = new Map()) {
    const entries = [];
    for (const [id, { name, read }] of declarations) {
      if (selected.has(id)) continue;
      const status = await read();
      if (status.verifiedInstalled && status.installedVersion) entries.push({ id, name, version: status.installedVersion, ...status });
    }
    const seen = new Set(selected.keys());
    for (const { publisher, id, name } of installed) {
      if (publisher !== PUBLISHER || !isWorkshopId(id) || seen.has(id)) continue;
      seen.add(id);
      const entry = await workshopEntry(id, typeof name === "string" && name.length && name.length <= 100 ? name : id);
      if (entry.verifiedInstalled) entries.push(entry);
    }
    return entries;
  }

  return {
    resolveHyperFramesRuntime: () => serialize(() => resolveInstalledHyperFramesRuntime({ registry, target, trustedPublicKey })),
    async list() {
      if (!trustedPublicKey) return { configured: false, entries: [] };
      if (!catalog) return { configured: false, entries: await localEntries(await registry.list()) };
      let selected;
      try {
        selected = await releases();
      } catch (error) {
        // Keep a verified installation visible for offline use/uninstall, without advertising a download.
        const local = await localEntries(await registry.list());
        if (local.length) return { configured: false, entries: local };
        throw error;
      }
      const installed = await registry.list();
      const entries = await Promise.all([...selected.values()].map(async ({ id, name, version }) => {
        if (isWorkshopId(id)) return workshopEntry(id, name, version);
        const declaration = declarations.get(id);
        if (declaration) {
          const status = await declaration.read();
          return { id, name: declaration.name, version, ...status };
        }
        return { id, name, version, installedVersion: installed.find(item => item.id === id && item.publisher === PUBLISHER &&
          (!requiresRuntimeProof(id) || item.runtimeReady === true))?.version ?? null };
      }));
      entries.push(...await localEntries(installed, selected));
      return { configured: true, entries };
    },
    install: (id, version, authorize) => serialize(async () => {
      if (!catalog || !isOfficialDesktopPluginId(id) || typeof version !== "string") throw new Error("Unknown official desktop plugin");
      const release = (await releases()).get(id);
      if (release?.version !== version) throw new Error("Official desktop plugin release changed; refresh the catalog");
      const workshop = isWorkshopId(id);
      if (workshop) {
        const current = (await registry.list()).find(item => item.publisher === PUBLISHER && item.id === id);
        if (newerWorkshopVersion(current?.version, version)) throw new Error("WORKSHOP_DOWNGRADE");
      }
      const get = (key, limit) => boundedFetch(assetUrl(release, key), limit, fetcher);
      const limit = workshop ? workshopMaxManifest : 2 * 1024 * 1024;
      const [manifestBytes, signature] = await Promise.all([get("manifest", limit), get("signature", 64)]);
      const expected = { publisher: PUBLISHER, id, version, target: release.target };
      const { bytes } = verifyDesktopPluginManifest({ manifestBytes, signature, trustedPublicKey, expected });
      const archive = await get("archive", bytes);
      if (await authorize() === false) throw new Error("DESKTOP_PLUGIN_POLICY_DENIED");
      await registry.install({ manifestBytes, signature, trustedPublicKey, archive, expected,
        ...(workshop ? { name: release.name } : {}),
        ...(workshop || id === hyperFramesRuntimeId || declarations.has(id) || requiresRuntimeProof(id) ? { authorizeCommit: authorize } : {}) });
      onChanged(id);
      await registry.collectPreviewOrphans().catch(() => {});
    }),
    uninstall: (id, authorize) => serialize(async () => {
      if (!isOfficialDesktopPluginId(id) || (!catalog && !isWorkshopId(id))) throw new Error("Unknown official desktop plugin");
      if (await authorize() === false) throw new Error("DESKTOP_PLUGIN_POLICY_DENIED");
      await registry.unregister(PUBLISHER, id);
      onChanged(id);
      // Unregister is the committed uninstall. Cleanup is best-effort and must
      // not prevent host-side teardown or report the completed mutation as failed.
      await registry.collectPreviewOrphans().catch(() => {});
    }),
  };
}
