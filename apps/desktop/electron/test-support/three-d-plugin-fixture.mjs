import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { buildJuggle3DPluginArchive } from "../../scripts/buildJuggle3DPlugin.mjs";
import { buildWorkshopArchive } from "../../scripts/buildWorkshopPlugin.mjs";
import { createSignedDesktopPluginRelease } from "../../scripts/signDesktopPlugin.mjs";
import { DOMESTIC_DESKTOP_PLUGIN_CATALOG } from "../codeReviewAcceptanceCatalog.mjs";
import { createDesktopPluginCatalog, OFFICIAL_DESKTOP_PLUGIN_CDN } from "../desktopPluginCatalog.mjs";
import { devCatalogOptions, devReleaseEntry } from "../desktopPluginDevCatalog.mjs";
import { createDesktopPluginRegistry } from "../desktopPluginRegistry.mjs";
import { serveWorkshopModules } from "../juggle3DProtocol.mjs";
import {
  createWorkshopSetEnabledHandler, juggle3DPluginId as id, juggle3DVersion as version,
  workshopCapabilityAllowed, prepareWorkshopInstallation, readJuggle3DVerifiedState, readWorkshopVerifiedState,
} from "../juggle3DPlugin.mjs";

// The caller owns dir and removes it after the test.
export async function createPluginFixture(dir, owner) {
  const root = await mkdtemp(resolve(dir, "juggle3d-"));
  const file = join(root, "catalog.json");
  const target = "universal";
  await writeFile(file, JSON.stringify({ schemaVersion: 1, entries: [{ id, version, target }] }));

  const { publicKey: trustedPublicKey, privateKey: key } = generateKeyPairSync("ed25519");
  const archive = await buildJuggle3DPluginArchive();
  const grants = ["directory:list", "game:assets", "media:model3d"];
  const { manifestBytes, signature } = createSignedDesktopPluginRelease({
    expected: { publisher: "jugglework", id, version, target }, archive, key, trustedPublicKey, grants,
  });
  const entry = devReleaseEntry(id, version, target);
  const assets = new Map([[entry.manifest, manifestBytes], [entry.signature, signature], [entry.archive, archive]]);
  const options = {
    target: "win32-x64", trustedPublicKey,
    registry: createDesktopPluginRegistry(root, { prepareInstallation: prepareWorkshopInstallation }),
  };
  const dev = devCatalogOptions({
    isPackaged: false, isDevMode: true, target: options.target,
    env: { JUGGLEWORK_DESKTOP_PLUGIN_DEV_CATALOG: file },
    fetcher: async url => {
      if (url.href === DOMESTIC_DESKTOP_PLUGIN_CATALOG) return Response.json({ schemaVersion: 1, entries: [] });
      if (!assets.has(url.href)) throw new Error(`Unexpected plugin download: ${url.href}`);
      return new Response(assets.get(url.href));
    },
  });
  // Never fall back to the catalog's default network fetcher.
  if (!dev.fetcher || !dev.devOverlay) throw new Error("Development plugin catalog unavailable");
  const catalog = createDesktopPluginCatalog({
    ...options, ...dev, catalogUrl: DOMESTIC_DESKTOP_PLUGIN_CATALOG, downloadOrigin: OFFICIAL_DESKTOP_PLUGIN_CDN,
  });
  const authorize = async () => {};
  const toggle = createWorkshopSetEnabledHandler({ authorize, getOptions: () => options });
  const state = () => readJuggle3DVerifiedState(options);
  const { ipcMain, protocol } = await import("electron");
  const invalidate = serveWorkshopModules({ ipcMain, protocol, options: () => options,
    authorize: async event => {
      if (owner()?.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) throw Error("unauthorized");
    } });
  let available = version;
  const authorizeService = (plugin, v, capability) => workshopCapabilityAllowed(async () => ({ allowBuiltInExtensions: true }),
    key => readWorkshopVerifiedState(options, key), plugin, v, capability);
  const notesId = "workshop-notes";
  return {
    async notes(next) {
      invalidate(notesId);
      if (!next) return catalog.uninstall(notesId, authorize);
      const zip = buildWorkshopArchive(notesId, next, `export const abi=1,version=${JSON.stringify(next)};
        export const styles='[data-test-notes]{padding:9px}';
        export function activate({react},createParser){
          return { Studio({sessionId}) {
            const [text,setText]=react.useState('');
            react.useEffect(()=>{let worker;createParser().then(w=>{worker=w;w.onmessage=e=>setText(e.data);w.postMessage(sessionId)});return ()=>worker?.terminate()},[]);
            return react.createElement('div',{'data-test-notes':version},text);
          }};
        }`, `self.onmessage=e=>self.postMessage('notes:'+e.data);`);
      const release = createSignedDesktopPluginRelease({ expected: { publisher: "jugglework", id: notesId, version: next, target }, archive: zip, key, trustedPublicKey });
      const urls = devReleaseEntry(notesId, next, target);
      assets.set(urls.archive, zip); assets.set(urls.manifest, release.manifestBytes); assets.set(urls.signature, release.signature);
      await writeFile(file, JSON.stringify({ schemaVersion: 1, entries: [{ id, version: available, target }, { id: notesId, name: "笔记工坊", version: next, target }] }));
      await catalog.install(notesId, next, authorize);
    },
    install: () => { invalidate(); return catalog.install(id, available, authorize); },
    offer: async next => {
      const zip = await buildJuggle3DPluginArchive(next);
      const release = createSignedDesktopPluginRelease({ expected: { publisher: "jugglework", id, version: next, target }, archive: zip, key, trustedPublicKey, grants });
      const urls = devReleaseEntry(id, next, target);
      assets.set(urls.archive, zip); assets.set(urls.manifest, release.manifestBytes); assets.set(urls.signature, release.signature);
      await writeFile(file, JSON.stringify({ schemaVersion: 1, entries: [{ id, version: next, target }] }));
      available = next;
    },
    catalog: () => catalog.list(),
    setEnabled: enabled => { invalidate(); return toggle({}, id, enabled); },
    authorizeService,
    allowed: async () => authorizeService(id, (await state()).installedVersion, "media:model3d"),
    uninstall: () => { invalidate(); return catalog.uninstall(id, authorize); },
    state,
  };
}
