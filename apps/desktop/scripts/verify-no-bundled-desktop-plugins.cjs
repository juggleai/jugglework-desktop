const { lstatSync, readdirSync, readFileSync } = require("node:fs");
const path = require("node:path");

const isBundledDesktopPluginResource = (relativePath) => /^(?:(?:jugglegame|juggle3d|toonfactoryv2|code-review)(?:\/|$)|skills\/public-skills\/jugglegame-authoring(?:\/|$))/i.test(relativePath.replaceAll("\\", "/"));

function verifyWorkshopPath(name) {
  const normalized = name.replaceAll("\\", "/");
  if (/(^|\/)(node_modules\/(three|\.pnpm\/three@[^/]+)|electron\/test-support|domains\/three-d|juggle3d)(\/|$)|(^|\/)(juggle3d\.json|three-d-[^/]+\.test\.mjs|three-d-desktop\.html)$/i.test(normalized)) {
    throw new Error(`Unexpected bundled workshop path: ${name}`);
  }
}

// Also check copied assets, not just Rollup modules: stale dist directories can
// contain renamed lazy chunks or workers from before the packaging split.
function verifyWorkshopAssets(root) {
  let checked = 0;
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      verifyWorkshopPath(path.relative(root, file));
      if (entry.isDirectory()) visit(file);
      if (!entry.isFile() || !/\.(?:[cm]?js|html|map)$/i.test(entry.name)) continue;
      const code = readFileSync(file, "utf8");
      if (/THREE\.(?:WebGLRenderer|GLTFLoader|TransformControls)|\b__THREE__\b|data-three-d-studio|three_d\.part_hint|juggle3d-model-cache/.test(code) ||
          /threeDWorkshop(?:Models|Jobs)|threeDGame\b|jugglework:three-d:game|\/three-d\/(?:workshop\/|assets\b|preview\b)/.test(code)) {
        throw new Error(`Unexpected bundled workshop implementation: ${file}`);
      }
      checked++;
    }
  }
  visit(root);
  return checked;
}

function verifyNoBundledDesktopPlugins(resources) {
  for (const name of ["juggleGame", "juggle3d", "toonFactoryV2", "code-review", "skills/public-skills/jugglegame-authoring"]) {
    const file = path.join(resources, name);
    try { lstatSync(file); } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    throw new Error(`Unexpected bundled desktop plugin resource: ${file}`);
  }
  for (const name of ["app-dist", "opencode-plugins", "app.asar.unpacked"]) {
    const root = path.join(resources, name);
    try { lstatSync(root); } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    verifyWorkshopAssets(root);
  }
}

module.exports = { verifyNoBundledDesktopPlugins, isBundledDesktopPluginResource, verifyWorkshopPath, verifyWorkshopAssets };
