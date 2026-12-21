const { lstatSync } = require("node:fs");
const path = require("node:path");

const isBundledDesktopPluginResource = (relativePath) => /^(?:(?:jugglegame|toonfactoryv2|code-review)(?:\/|$)|skills\/public-skills\/jugglegame-authoring(?:\/|$))/i.test(relativePath.replaceAll("\\", "/"));

function verifyNoBundledDesktopPlugins(resources) {
  for (const name of ["juggleGame", "toonFactoryV2", "code-review", "skills/public-skills/jugglegame-authoring"]) {
    const file = path.join(resources, name);
    try { lstatSync(file); } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    throw new Error(`Unexpected bundled desktop plugin resource: ${file}`);
  }
}

module.exports = { verifyNoBundledDesktopPlugins, isBundledDesktopPluginResource };
