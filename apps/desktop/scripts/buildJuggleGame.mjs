import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  juggleGameSkillPath,
  packageJuggleGame,
  verifyJuggleGamePackage,
} from "./juggleGamePackage.mjs";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const source = path.resolve(desktop, "../../modules/juggleGame");
const output = path.join(desktop, "resources/juggleGame");

const built = await packageJuggleGame({ source, output });

const problems = await verifyJuggleGamePackage(output, { skill: juggleGameSkillPath(desktop) });
if (problems.length) {
  for (const problem of problems) console.error("juggleGame package: " + problem);
  process.exit(1);
}
console.log(`juggleGame package: ${built.files} files -> ${output}`);
