import { fileURLToPath } from "node:url";
import { codeReviewPluginId, readFullCodeReviewAssets } from "./codeReviewPlugin.mjs";
import { bindCodeReviewPluginTransport } from "./codeReviewPluginTransport.mjs";

const preload = fileURLToPath(new URL("./codeReviewPluginPreload.cjs", import.meta.url));

/** The caller supplies a host-authorized scope, not values from the guest. */
export function createCodeReviewWorkbenchHost({ host, registry, getTrustKey, target }) {
  let generation = 0;
  function invalidate() {
    generation++;
    host.close(codeReviewPluginId);
  }

  async function mount({ owner, bounds, assertScope, dispatch }) {
    assertScope();
    if (!bounds) throw new Error("DESKTOP_PLUGIN_INVALID_BOUNDS");
    invalidate();
    const current = generation;
    const ownerContents = owner.webContents;
    const ownerFrame = ownerContents.mainFrame;
    const ownerUrl = ownerFrame.url;
    let departed = false;
    const onNavigation = (details, _url, _inPlace, isMainFrame) => {
      if (details.isMainFrame ?? isMainFrame) departed = true;
    };
    const assertCurrent = () => {
      if (current !== generation || departed || ownerContents.isDestroyed() || ownerFrame.isDestroyed() ||
        ownerContents.mainFrame !== ownerFrame || ownerFrame.url !== ownerUrl) {
        throw new Error("DESKTOP_PLUGIN_REVIEW_CONTEXT_REVOKED");
      }
      assertScope();
    };
    ownerContents.on("did-start-navigation", onNavigation);
    let assets;
    try {
      const entry = await registry.resolve("jugglework", codeReviewPluginId);
      assertCurrent();
      assets = await readFullCodeReviewAssets(entry, getTrustKey(), target);
      assertCurrent();
      // AppInsetSurface uses an 18px radius and a 1px border; clip the native content at the inner edge.
      return await host.open({ id: codeReviewPluginId, owner, assets, assertCurrent, embeddedBounds: bounds, embeddedRadius: 17,
        guestBridge: { preload, bind: options => bindCodeReviewPluginTransport({ ...options,
          async dispatch(request, transport) {
            const assertAuthorized = () => { transport.assertCurrent(); assertCurrent(); };
            assertAuthorized();
            const result = await dispatch(request, { signal: transport.signal, assertCurrent: assertAuthorized });
            assertAuthorized();
            return result;
          },
        }) },
      });
    } catch (error) {
      assets?.clear();
      throw error;
    } finally {
      ownerContents.removeListener("did-start-navigation", onNavigation);
    }
  }

  return { mount, invalidate };
}
