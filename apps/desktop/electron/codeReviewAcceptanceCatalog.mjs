import { OFFICIAL_DESKTOP_PLUGIN_CDN } from "./desktopPluginCatalog.mjs";

export const DOMESTIC_DESKTOP_PLUGIN_CATALOG = "https://work.jugglework.cn/jwork/api/v1/desktop-plugins";

// Fixed, opt-in development release. Assets still use the ordinary pinned CDN and verifier.
export function withCodeReviewAcceptanceRelease(entries) {
  const base = `${OFFICIAL_DESKTOP_PLUGIN_CDN}/desktop-plugins/v1/jugglework/code-review/1.0.1/darwin-arm64`;
  return [...entries.filter(entry => !(entry?.id === "code-review" && entry.target === "darwin-arm64")),
    { id: "code-review", name: "代码审查", version: "1.0.1", target: "darwin-arm64",
      archive: `${base}/package.zip`, manifest: `${base}/release.json`, signature: `${base}/release.sig` }];
}
