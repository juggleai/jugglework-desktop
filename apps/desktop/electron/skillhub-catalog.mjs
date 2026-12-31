import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// 使用安装路径和包内容区分同名技能。卸载后换成本地同名包不会继承市场身份。
function cacheFile(cacheDir, directory, content) {
  const key = createHash("sha256").update(directory).update("\0").update(content).digest("hex");
  return path.join(cacheDir, key + ".json");
}

async function cachedIcon(url) {
  if (!url || new URL(url).origin !== "https://openplatform-cdn.codebuddy.ai") return url;
  const response = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: "error" });
  const mime = response.headers.get("content-type")?.split(";")[0];
  if (!response.ok || !/^image\/(svg\+xml|png|jpeg|webp|gif)$/.test(mime)) return url;
  const bytes = Buffer.from(await response.arrayBuffer());
  return bytes.length <= 512 * 1024 ? `data:${mime};base64,${bytes.toString("base64")}` : url;
}

/**
 * 在应用数据目录保存安装版本的展示信息，不改写技能包。
 * @param {string} cacheDir 缓存目录
 * @param {string} directory 技能目录
 * @param {string} content 安装的 SKILL.md 内容
 * @param {import("@jugglework/types/desktop-ipc").SkillHubSkill} skill 市场条目
 */
export async function cacheSkillHubEntry(cacheDir, directory, content, skill) {
  const file = cacheFile(cacheDir, directory, content);
  const { id, slug, namespace, displayName, summary, headlineVersion, catalog } = skill;
  const entry = { id, slug, namespace, displayName, summary, headlineVersion, catalog };
  await mkdir(cacheDir, { recursive: true });
  await writeFile(file, JSON.stringify(entry));
  if (catalog?.icon) {
    const icon = await cachedIcon(catalog.icon).catch(() => catalog.icon);
    if (icon !== catalog.icon) {
      entry.catalog = { ...catalog, icon };
      await writeFile(file, JSON.stringify(entry));
    }
  }
  return entry;
}

/**
 * 只为本地实际存在的技能补齐市场信息。旧版导入包需同时匹配名称、版本及中文摘要。
 * @param {string} cacheDir 缓存目录
 * @param {string} base SkillHub 服务地址
 * @param {string} directory 已核对的技能目录
 */
export async function readSkillHubEntry(cacheDir, base, directory) {
  const content = await readFile(path.join(directory, "SKILL.md"), "utf8");
  const file = cacheFile(cacheDir, directory, content);
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    // 旧版没有来源记录，只尝试补齐具有目录导入格式的公开包。
  }
  const slug = path.basename(directory);
  const header = content.replaceAll("\r\n", "\n").match(/^---\n([\s\S]*?)\n---/)?.[1];
  const field = (key) => header?.match(new RegExp(`^${key}:[ \\t]*(.+)$`, "m"))?.[1].trim().replace(/^['"]|['"]$/g, "");
  const version = field("version");
  const summary = field("description_zh");
  if (!version || !summary || field("name") !== slug || field("display_name") !== slug || field("visibility") !== "public") return null;
  const response = await fetch(`${base}/api/web/skills/global/${encodeURIComponent(slug)}`, { signal: AbortSignal.timeout(4000) });
  if (!response.ok) return null;
  const { data } = await response.json();
  if (data?.slug !== slug || data.namespace !== "global" || data.headlineVersion?.version !== version || data.summary !== summary) return null;
  return cacheSkillHubEntry(cacheDir, directory, content, data);
}
