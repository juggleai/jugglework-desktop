import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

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
  it("replaces a stale package with only the service and licences", async () => {
    const output = path.join(temporary("build"), "juggleGame");
    mkdirSync(path.join(output, "templates"), { recursive: true });
    writeFileSync(path.join(output, "templates/manifest.json"), "{}");
    const built = await packageJuggleGame({ source, output });
    assert.equal(built.files, 3);
    assert.equal(existsSync(path.join(output, "templates")), false);

    const problems = await verifyJuggleGamePackage(output, { skill: juggleGameSkillPath(desktop) });
    assert.deepEqual(problems, []);

    const manifest = JSON.parse(readFileSync(path.join(output, "manifest.json"), "utf8"));
    assert.equal(manifest.version, JUGGLEGAME_PACKAGE_VERSION);
    assert.equal(manifest.name, "juggleGame");
    assert.equal(manifest.entry, "service.mjs");
    assert.deepEqual(manifest.templates, []);
    assert.deepEqual(manifest.licences, ["LICENSE", "NOTICE.txt"]);
    for (const name of ["service.mjs", "LICENSE", "NOTICE.txt"]) {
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

    writeFileSync(path.join(output, "service.mjs"), "{}");
    writeFileSync(path.join(output, "client.js.map"), "{}");
    mkdirSync(path.join(output, "templates"));
    writeFileSync(path.join(output, "templates/manifest.json"), "{}");
    const problems = await verifyJuggleGamePackage(output, { skill: path.join(output, "missing/SKILL.md") });
    assert.ok(problems.some(problem => problem.includes("文件内容与清单不一致：service.mjs")));
    assert.ok(problems.some(problem => problem.includes("未记录在清单里的文件：client.js.map")));
    assert.ok(problems.some(problem => problem.includes("预装模板不得打包")));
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

  it("does not publish a failed bundle", async () => {
    const root = temporary("failed");
    await assert.rejects(
      packageJuggleGame({ source, output: path.join(root, "out/juggleGame"), esbuild: async () => { throw Error("bundle failed"); } }),
      /bundle failed/,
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

  it("keeps the game runtime and its authoring skill out of the installer", () => {
    const builder = readFileSync(path.join(desktop, "electron-builder.yml"), "utf8");
    assert.doesNotMatch(builder, /- from: resources\/juggleGame/);
    assert.match(builder, /- from: resources\/skills\s*\n\s*to: skills/);
    assert.match(builder, /!public-skills\/jugglegame-authoring/);
  });
});
