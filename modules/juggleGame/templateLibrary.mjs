import { createHash } from "node:crypto";
import { readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";

const manifestName = "manifest.json";

export class TemplateManifestError extends Error {}

function safeName(name) {
  if (typeof name !== "string" || !name || name.split("/").some(part => !part || part === ".." || part === ".")) {
    throw new TemplateManifestError("模板清单包含无效路径：" + String(name));
  }
  return name;
}

async function walk(directory, prefix = "") {
  const names = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = prefix ? prefix + "/" + entry.name : entry.name;
    if (entry.isSymbolicLink()) throw new TemplateManifestError("模板包含链接文件：" + name);
    if (entry.isDirectory()) names.push(...await walk(path.join(directory, entry.name), name));
    else if (entry.isFile()) names.push(name);
  }
  return names;
}

export async function readTemplateManifest(templatesRoot) {
  const file = path.join(templatesRoot, manifestName);
  let parsed;
  try { parsed = JSON.parse(await readFile(file, "utf8")); }
  catch (error) { throw new TemplateManifestError("无法读取模板清单：" + error.message); }
  if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed.templates)) {
    throw new TemplateManifestError("模板清单格式无效");
  }
  const seen = new Set();
  for (const entry of parsed.templates) {
    if (typeof entry?.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(entry.id)) {
      throw new TemplateManifestError("模板 id 无效：" + String(entry?.id));
    }
    if (seen.has(entry.id)) throw new TemplateManifestError("模板重复：" + entry.id);
    seen.add(entry.id);
    if (typeof entry.title !== "string" || typeof entry.license !== "string" || typeof entry.upstreamRevision !== "string") {
      throw new TemplateManifestError("模板缺少来源字段：" + entry.id);
    }
    if (!entry.files || typeof entry.files !== "object" || Array.isArray(entry.files)) {
      throw new TemplateManifestError("模板缺少文件清单：" + entry.id);
    }
    for (const name of Object.keys(entry.files)) safeName(name);
  }
  return parsed;
}

/** Verifies every recorded hash and that nothing unrecorded is shipped. */
export async function verifyTemplates(templatesRoot, manifest) {
  const problems = [];
  for (const entry of manifest.templates) {
    const directory = path.join(templatesRoot, entry.id);
    const actual = await walk(directory).catch(() => null);
    if (!actual) { problems.push("缺少模板目录：" + entry.id); continue; }
    const recorded = Object.keys(entry.files);
    for (const name of recorded) {
      let bytes;
      try { bytes = await readFile(path.join(directory, name)); }
      catch { problems.push(entry.id + " 缺少文件：" + name); continue; }
      if (createHash("sha256").update(bytes).digest("hex") !== entry.files[name]) {
        problems.push(entry.id + " 文件哈希不符：" + name);
      }
    }
    for (const name of actual) {
      if (!Object.prototype.hasOwnProperty.call(entry.files, name)) problems.push(entry.id + " 存在未登记文件：" + name);
    }
  }
  if (problems.length) throw new TemplateManifestError(problems.join("；"));
  return true;
}

export function publicTemplate(entry) {
  return {
    id: entry.id,
    title: entry.title,
    description: entry.description ?? "",
    orientation: entry.orientation === "landscape" ? "landscape" : "portrait",
    kind: entry.kind === "kit" ? "kit" : "template",
    logic: entry.logic === true,
    license: entry.license,
  };
}

/** Resolves an id to an on-disk template, refusing anything outside the manifest. */
export async function resolveTemplate(templatesRoot, manifest, id) {
  const entry = manifest.templates.find(candidate => candidate.id === id);
  if (!entry) throw new TemplateManifestError("模板不存在：" + String(id));
  const directory = path.join(templatesRoot, entry.id);
  if (await realpath(directory) !== directory) throw new TemplateManifestError("模板目录包含链接：" + entry.id);
  return { entry, directory };
}
