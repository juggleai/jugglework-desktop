import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { readTemplateManifest } from "../../../modules/juggleGame/templateLibrary.mjs";
import {
  JUGGLEGAME_PACKAGE_VERSION,
  juggleGameSkillPath,
  packageJuggleGame,
  verifyJuggleGamePackage,
} from "./juggleGamePackage.mjs";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const source = path.resolve(desktop, "../../modules/juggleGame");
const roots = [];
const temporary = name => {
  const root = mkdtempSync(path.join(os.tmpdir(), "juggleGame-" + name + "-"));
  roots.push(root);
  return root;
};

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("juggleGame resource package", () => {
  it("ships the service, every template, the scaffold card and the licences", async () => {
    const output = path.join(temporary("build"), "juggleGame");
    const built = await packageJuggleGame({ source, output });
    assert.ok(built.files > 20, "a real package has the templates in it");

    const templates = await readTemplateManifest(path.join(source, "templates"));
    const problems = await verifyJuggleGamePackage(output, { templates, skill: juggleGameSkillPath(desktop) });
    assert.deepEqual(problems, []);

    const manifest = JSON.parse(readFileSync(path.join(output, "manifest.json"), "utf8"));
    assert.equal(manifest.version, JUGGLEGAME_PACKAGE_VERSION);
    assert.equal(manifest.name, "juggleGame");
    assert.equal(manifest.entry, "service.mjs");
    assert.deepEqual(manifest.templates, templates.templates.map(entry => entry.id));
    assert.deepEqual(manifest.licences, ["LICENSE", "NOTICE.txt"]);
    for (const name of ["service.mjs", "LICENSE", "NOTICE.txt", "templates/arcade-2d/game.json"]) {
      assert.ok(name in manifest.files, name + " is listed");
    }
    assert.ok(!Object.keys(manifest.files).some(name => /\.map$|node_modules\/|\.test\./.test(name)), "no build residue");
    // The bundle is self-contained: nothing but the entry reads from modules/.
    const bundle = readFileSync(path.join(output, "service.mjs"), "utf8");
    assert.ok(!/from "\.\/projectStore/.test(bundle), "the store is bundled, not imported from the repo");
  });

  it("names what is wrong instead of shipping a broken package", async () => {
    const output = path.join(temporary("broken"), "juggleGame");
    await packageJuggleGame({ source, output });

    writeFileSync(path.join(output, "templates/arcade-2d/game.json"), "{}");
    writeFileSync(path.join(output, "templates/arcade-2d/client.js.map"), "{}");
    const problems = await verifyJuggleGamePackage(output, { skill: path.join(output, "missing/SKILL.md") });
    assert.ok(problems.some(problem => problem.includes("文件内容与清单不一致：templates/arcade-2d/game.json")));
    assert.ok(problems.some(problem => problem.includes("未记录在清单里的文件：templates/arcade-2d/client.js.map")));
    assert.ok(problems.some(problem => problem.includes("source maps must not ship")));
    assert.ok(problems.some(problem => problem.includes("jugglegame-authoring")));
  });

  it("reports a stale manifest version and missing licence rather than guessing", async () => {
    const output = path.join(temporary("stale"), "juggleGame");
    await packageJuggleGame({ source, output });
    const manifestFile = path.join(output, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
    manifest.version = 1;
    delete manifest.files["LICENSE"];
    writeFileSync(manifestFile, JSON.stringify(manifest));
    rmSync(path.join(output, "LICENSE"));

    const problems = await verifyJuggleGamePackage(output);
    assert.ok(problems.some(problem => problem.includes("包清单版本为 1")));
    assert.ok(problems.some(problem => problem.includes("包内缺少 LICENSE")));
  });

  it("refuses to build when a template no longer matches its recorded hashes", async () => {
    const root = temporary("tampered");
    cpSync(source, path.join(root, "juggleGame"), { recursive: true });
    writeFileSync(path.join(root, "juggleGame/templates/tidebreaker/logic.js"), "// edited by hand\n");
    await assert.rejects(
      packageJuggleGame({ source: path.join(root, "juggleGame"), output: path.join(root, "out/juggleGame") }),
      /tidebreaker/,
    );
    assert.equal(existsSync(path.join(root, "out/juggleGame")), false, "a failed build leaves no package behind");
  });
});

describe("juggleGame package inputs", () => {
  it("keeps the authoring skill beside the package so the tool surface is described", () => {
    const skill = readFileSync(juggleGameSkillPath(desktop), "utf8");
    assert.match(skill, /jugglegame/i);
    assert.ok(skill.length > 400, "the skill is real guidance, not a stub");
  });

  it("copies the package into the installer rather than reading the repo at runtime", () => {
    const builder = readFileSync(path.join(desktop, "electron-builder.yml"), "utf8");
    assert.match(builder, /- from: resources\/juggleGame\s*\n\s*to: juggleGame/);
    assert.match(builder, /- from: resources\/skills\s*\n\s*to: skills/);
  });
});
