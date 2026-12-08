// Serve (dev) and emit (build) Excalidraw's bundled fonts under
// /whiteboard-assets/ so the whiteboard never falls back to its esm.sh CDN.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { Plugin } from "vite";
import { collectWebDistributionAssets, patchExcalidrawFonts, requireMatch, verifyBundledWebFonts, verifyExcalidrawFontReferences } from "./web-distribution-assets";
import { collectWhiteboardCodeNotices, WHITEBOARD_NPM_NOTICES } from "./whiteboard-code-notices";

export const WHITEBOARD_ASSET_BASE = "whiteboard-assets";

export function excalidrawFontsDir(fromDir: string): string {
  // package.json is not in the package's exports map; the main entry lives in dist/prod.
  const require = createRequire(join(fromDir, "package.json"));
  const entry = require.resolve("@excalidraw/excalidraw");
  const fonts = join(dirname(entry), "fonts");
  if (!existsSync(fonts)) throw new Error(`Excalidraw fonts not found: ${fonts}`);
  return fonts;
}

export function whiteboardAssetsPlugin(appRoot: string): Plugin {
  const fonts = excalidrawFontsDir(appRoot);
  const dist = resolve(fonts, "../..");
  const prefix = `/${WHITEBOARD_ASSET_BASE}/fonts/`;
  const distribution = collectWebDistributionAssets(appRoot, fonts);
  return {
    name: "jugglework-whiteboard-assets",
    enforce: "pre",
    config: () => ({
      optimizeDeps: { exclude: ["@excalidraw/excalidraw"] },
    }),
    transform(code, id) {
      const path = relative(dist, id.split("?")[0]).split(sep).join("/");
      if (!/^(dev|prod)\/.*\.js$/.test(path)) return;
      const patched = patchExcalidrawFonts(path, code);
      if (patched !== null) {
        verifyExcalidrawFontReferences(path, patched, distribution.whiteboardFonts);
        return { code: patched, map: null };
      }
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.split("?")[0] ?? "";
        if (!url.startsWith(prefix)) return next();
        const face = distribution.whiteboardFonts.get(url.slice(prefix.length));
        if (!face) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.setHeader("Content-Type", "font/woff2");
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        res.end(face);
      });
    },
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const output = Object.values(bundle);
        requireMatch(output.some((item) => item.type === "chunk" && item.code.includes("SVG export requires a bundled WOFF2 face")),
          "expected the patched Excalidraw SVG path in output");
        verifyBundledWebFonts(distribution.webFonts, output);
        distribution.notices.set(WHITEBOARD_NPM_NOTICES, collectWhiteboardCodeNotices(output));
        for (const [path, source] of distribution.whiteboardFonts) {
          this.emitFile({ type: "asset", fileName: `${WHITEBOARD_ASSET_BASE}/fonts/${path}`, source });
        }
        for (const [path, source] of distribution.notices) {
          this.emitFile({ type: "asset", fileName: `third-party-notices/${path}`, source });
        }
      },
    },
  };
}
