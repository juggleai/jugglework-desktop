import { open } from "node:fs/promises";
import path from "node:path";
import { DOMESTIC_DESKTOP_PLUGIN_CATALOG, withCodeReviewAcceptanceRelease } from "./codeReviewAcceptanceCatalog.mjs";
import { OFFICIAL_DESKTOP_PLUGIN_CDN } from "./desktopPluginCatalog.mjs";
import { isWorkshopId, isWorkshopVersion, juggle3DPluginId } from "./juggle3DDeclaration.mjs";

const universalNames = new Map([
  ["hyperframes", "视频动效工坊"], ["jugglemotion", "视频动效工坊"], ["juggledesign", "图文工作台"],
]);

function localDevLaunch({ isPackaged, isDevMode, startUrl }) {
  if (isPackaged || !isDevMode) return false;
  try {
    const url = new URL(startUrl);
    return url.protocol === "http:" && !url.username && !url.password &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch { return false; }
}

export function useSoundDevCatalog(launch) {
  return localDevLaunch(launch) && launch.argv.includes("--sound-dev-catalog");
}

export function useMusicDevCatalog(launch) {
  return localDevLaunch(launch) && launch.argv.includes("--music-dev-catalog") &&
    !launch.argv.includes("--sound-dev-catalog") && !launch.remoteDebugging && launch.nodeEnv !== "production";
}

export function devReleaseEntry(id, version, target, name = id) {
  const supported = id === "jugglegame"
    ? typeof target === "string" && /^(universal|(darwin|win32|linux)-(arm64|x64))$/.test(target)
    : target === "universal" && (universalNames.has(id) || (isWorkshopId(id) && isWorkshopVersion(version)));
  if (!supported || typeof version !== "string" || !/^\d{1,20}\.\d{1,20}\.\d{1,20}$/.test(version)) {
    throw new Error("Invalid development plugin release");
  }
  const base = `${OFFICIAL_DESKTOP_PLUGIN_CDN}/desktop-plugins/v1/jugglework/${id}/${version}/${target}`;
  return { id, version, target, name: id === juggle3DPluginId ? "3D 工坊" : id === "jugglegame" ? "游戏工坊" : universalNames.get(id) ?? name,
    archive: `${base}/package.zip`, manifest: `${base}/release.json`, signature: `${base}/release.sig` };
}

// Only the catalog can come from disk. Downloads still go through the pinned CDN and verifier.
export function devCatalogOptions({ isPackaged, isDevMode, target = undefined, env, fetcher = fetch, workshopPreview = false }) {
  if (isPackaged || !isDevMode) return {};
  const options = {};
  if (target === "darwin-arm64" && env.JUGGLEWORK_CODE_REVIEW_ACCEPTANCE === "1") {
    options.mapEntries = withCodeReviewAcceptanceRelease;
  }
  const file = env.JUGGLEWORK_DESKTOP_PLUGIN_DEV_CATALOG;
  // Never make a local preview wait for the full package download timeout.
  if (file || workshopPreview) {
    options.fetcher = (url, init) => url.href === DOMESTIC_DESKTOP_PLUGIN_CATALOG
      ? fetcher(url, { ...init, signal: AbortSignal.any([init.signal, AbortSignal.timeout(workshopPreview ? 3000 : 10_000)]) })
      : fetcher(url, init);
  }
  if (!file) return options;
  if (!path.isAbsolute(file)) throw new Error("Development plugin catalog requires an absolute path");
  async function readEntries() {
    const handle = await open(file, "r");
    let raw;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 128 * 1024) throw new Error("Invalid development plugin catalog file");
      const buffer = Buffer.alloc(stat.size);
      const { bytesRead } = await handle.read(buffer);
      if (bytesRead !== stat.size) throw new Error("Incomplete development plugin catalog");
      raw = JSON.parse(buffer.toString("utf8"));
    } finally { await handle.close(); }
    if (raw?.schemaVersion !== 1 || !Array.isArray(raw.entries) || raw.entries.length > 64) {
      throw new Error("Invalid development plugin catalog");
    }
    return raw.entries.map(({ id, version, target, publisher, name }) => {
      if (publisher !== undefined && publisher !== "jugglework") throw new Error("Invalid development plugin publisher");
      return devReleaseEntry(id, version, target, name);
    });
  }

  options.devOverlay = async (catalog, publicReleases, selectReleases) => {
    if (catalog.href !== DOMESTIC_DESKTOP_PLUGIN_CATALOG) return publicReleases();
    // Keep each source's size, duplicate, platform and URL checks independent.
    // Both listing and installation take a fresh snapshot through this path.
    const [remote, local] = await Promise.allSettled([publicReleases(), readEntries().then(selectReleases)]);
    if (remote.status === "rejected") {
      if (local.status === "fulfilled" && local.value.size) return local.value;
      throw remote.reason;
    }
    const merged = remote.value;
    if (local.status === "rejected") {
      console.warn("[desktop-plugins] Development catalog unavailable or invalid; using public releases only.");
      return merged;
    }
    for (const [id, entry] of local.value) {
      const existing = merged.get(id);
      // A platform-specific build always beats a universal fallback. Within
      // the same target, allow testing an explicitly pinned local version.
      if (!existing || entry.target === existing.target || existing.target === "universal") merged.set(id, entry);
    }
    return merged;
  };
  return options;
}
