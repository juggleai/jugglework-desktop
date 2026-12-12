import path from "node:path";
import { fileURLToPath } from "node:url";

import { readTemplateManifest } from "../../../modules/juggleGame/templateLibrary.mjs";
import {
  juggleGameSkillPath,
  packageJuggleGame,
  verifyJuggleGamePackage,
} from "./juggleGamePackage.mjs";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const source = path.resolve(desktop, "../../modules/juggleGame");
const output = path.join(desktop, "resources/juggleGame");
const templates = await readTemplateManifest(path.join(source, "templates"));

// A template that no longer matches its recorded hashes must fail the build,
// not ship and fail at runtime; packageJuggleGame verifies before it bundles.
const built = await packageJuggleGame({ source, output });

// Read the package back the way the app will, so a package that is missing a
// template, a licence or the authoring skill never reaches an installer.
const problems = await verifyJuggleGamePackage(output, { templates, skill: juggleGameSkillPath(desktop) });
if (problems.length) {
  for (const problem of problems) console.error("juggleGame package: " + problem);
  process.exit(1);
}
console.log(`juggleGame package: ${built.files} files -> ${output}`);
