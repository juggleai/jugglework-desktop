import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { zipSync } from "fflate";
import { juggleDesignDeclaration, juggleDesignDeclarationFile } from "../electron/juggleDesignDeclaration.mjs";

const { values: { out } } = parseArgs({ options: { out: { type: "string" } } });
if (!out) throw new Error("Required: --out <new package.zip>");
const archive = zipSync({ [juggleDesignDeclarationFile]: juggleDesignDeclaration() }, { mtime: new Date(2000, 0, 1) });
await writeFile(out, archive, { flag: "wx", mode: 0o600 });
