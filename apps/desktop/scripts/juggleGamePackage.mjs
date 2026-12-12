import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";

import { readTemplateManifest, verifyTemplates } from "../../../modules/juggleGame/templateLibrary.mjs";

/**
 * The resource package at resources/juggleGame is what the desktop app and the
 * packaged installer run; nothing is read from the repository at runtime. The
 * version below is the shape of manifest.json, so a package built by an older
 * script is recognised as stale instead of silently half-verified.
 */
export const JUGGLEGAME_PACKAGE_VERSION = 2;
export const JUGGLEGAME_PACKAGE_NAME = "juggleGame";

const copied = ["templates", "LICENSE", "NOTICE.txt"];

// A package is source plus assets, never build leftovers. A sourcemap or a
// node_modules directory in here means the bundling step leaked the repo.
const forbidden = [
  { test: name => name.endsWith(".map"), reason: "source maps must not ship" },
  { test: name => name.endsWith(".test.mjs") || name.endsWith(".test.ts"), reason: "tests must not ship" },
  { test: name => /(^|\/)node_modules(\/|$)/.test(name), reason: "dependencies must be bundled, not copied" },
  { test: name => /\.(?:cts|mts|tsx?)$/.test(name), reason: "sources must not ship next to the bundle" },
  { test: name => name === "package.json" || name === "tsconfig.json", reason: "package metadata must not ship" },
];

export const juggleGameSkillPath = desktopRoot =>
  path.join(desktopRoot, "resources/skills/public-skills/jugglegame-authoring/SKILL.md");

async function sha256(file) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

async function walk(directory, prefix = "") {
  const names = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = prefix ? prefix + "/" + entry.name : entry.name;
    if (entry.isDirectory()) names.push(...await walk(path.join(directory, entry.name), name));
    else if (entry.isFile()) names.push(name);
  }
  return names;
}

/** Every file in a built package, relative to its root, sorted for stable output. */
export async function inventoryJuggleGamePackage(directory) {
  const names = (await walk(directory)).sort();
  const files = {};
  for (const name of names) files[name] = await sha256(path.join(directory, ...name.split("/")));
  return files;
}

/**
 * Builds the resource package. The staging directory is only renamed into place
 * after template verification and bundling both succeed, so a failed build
 * never leaves a half-written package behind.
 */
export async function packageJuggleGame({ source, output, esbuild = build }) {
  const templatesDir = path.join(source, "templates");
  await verifyTemplates(templatesDir, await readTemplateManifest(templatesDir));
  const templates = await readTemplateManifest(templatesDir);

  await mkdir(path.dirname(output), { recursive: true });
  const stage = await mkdtemp(path.join(path.dirname(output), "." + JUGGLEGAME_PACKAGE_NAME + "-build-"));
  try {
    await esbuild({
      entryPoints: [path.join(source, "service.mjs")],
      outfile: path.join(stage, "service.mjs"),
      bundle: true, format: "esm", platform: "node", target: "node22",
    });
    for (const name of copied) await cp(path.join(source, name), path.join(stage, name), { recursive: true });

    const files = await inventoryJuggleGamePackage(stage);
    await writeFile(path.join(stage, "manifest.json"), JSON.stringify({
      version: JUGGLEGAME_PACKAGE_VERSION,
      name: JUGGLEGAME_PACKAGE_NAME,
      entry: "service.mjs",
      templates: templates.templates.map(entry => entry.id),
      licences: ["LICENSE", "NOTICE.txt"],
      files,
    }, null, 2) + "\n");

    await rm(output, { recursive: true, force: true });
    await rename(stage, output);
    return { output, files: Object.keys(files).length };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

/**
 * Checks a built package the way the app will use it. Returns problems instead
 * of throwing so a caller can report all of them, and the caller decides
 * whether a problem is fatal (the build) or a warning (a developer machine
 * whose package predates this script).
 */
export async function verifyJuggleGamePackage(directory, { templates, skill } = {}) {
  const problems = [];
  const manifestFile = path.join(directory, "manifest.json");
  let manifest = null;
  try { manifest = JSON.parse(await readFile(manifestFile, "utf8")); }
  catch { problems.push("缺少 manifest.json"); }

  if (manifest) {
    if (manifest.version !== JUGGLEGAME_PACKAGE_VERSION) {
      problems.push(`包清单版本为 ${String(manifest.version)}，应为 ${JUGGLEGAME_PACKAGE_VERSION}`);
    }
    if (manifest.name !== JUGGLEGAME_PACKAGE_NAME) problems.push("包清单缺少模块名");
  }

  const recorded = manifest?.files && typeof manifest.files === "object" ? manifest.files : {};
  let actual = {};
  try { actual = await inventoryJuggleGamePackage(directory); }
  catch { problems.push("包目录不可读"); }

  for (const [name, hash] of Object.entries(recorded)) {
    if (!(name in actual)) problems.push(`清单记录了缺失文件：${name}`);
    else if (actual[name] !== hash) problems.push(`文件内容与清单不一致：${name}`);
  }
  for (const name of Object.keys(actual)) {
    if (name === "manifest.json") continue;
    if (!(name in recorded)) problems.push(`未记录在清单里的文件：${name}`);
    const hit = forbidden.find(rule => rule.test(name));
    if (hit) problems.push(`${hit.reason}：${name}`);
  }

  for (const name of ["service.mjs", "LICENSE", "NOTICE.txt"]) {
    if (!(name in actual)) problems.push(`包内缺少 ${name}`);
  }
  if (!Object.keys(actual).some(name => name.startsWith("templates/"))) problems.push("包内缺少模板");

  if (templates) {
    for (const entry of templates.templates) {
      if (!Object.keys(actual).some(name => name.startsWith("templates/" + entry.id + "/"))) {
        problems.push(`包内缺少模板 ${entry.id}`);
      }
    }
    const scaffold = templates.templates.find(entry => entry.kind === "kit");
    if (scaffold && !(`templates/${scaffold.id}/game.json` in actual)) {
      problems.push(`包内缺少骨架 ${scaffold.id} 的 game.json`);
    }
  }

  if (skill && !(await stat(skill).then(() => true, () => false))) problems.push("包外缺少 jugglegame-authoring 技能");
  return problems;
}
