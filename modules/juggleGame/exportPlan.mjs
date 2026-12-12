/**
 * Export planning lives outside the store so it can be read and tested without a workspace:
 * what a package is allowed to contain, what blocks it, and how a playable file is inlined.
 */

/** Playable networks cap a single creative at a few megabytes; 5 MiB leaves room for the CTA. */
export const playableLimitBytes = 5 * 1024 * 1024;

/** Two artifacts, never one: a runnable package and an editable backup answer different questions. */
export const exportArtifacts = ["runtime", "backup"];
export const exportFormats = ["zip", "playable"];

const mimeByExtension = new Map(Object.entries({
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".json": "application/json",
}));

export function mimeFor(name) {
  const dot = String(name ?? "").lastIndexOf(".");
  return dot < 0 ? null : mimeByExtension.get(String(name).slice(dot).toLowerCase()) ?? null;
}

/** `external` covers anything a static package cannot fetch offline. */
export function referenceKind(reference) {
  const value = String(reference ?? "").trim();
  if (!value) return "empty";
  if (value.startsWith("#")) return "anchor";
  if (/^data:/i.test(value)) return "inline";
  if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(value)) return "external";
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return "scheme";
  return "local";
}

export function localTarget(reference) {
  const value = String(reference ?? "").trim().split("?")[0].split("#")[0];
  return value.replace(/^\.\//, "").replace(/^\/+/, "");
}

/**
 * A `.js` or `.css` that pulls in more files cannot be turned into one document by concatenation,
 * so saying so is better than shipping a playable that silently misses half of itself.
 */
export function hasModuleImports(source) {
  return /(?:^|[\s;}])(?:import|export)\s[^"'`]*from\s*["'][^"']+["']|(?:^|[\s;}])import\s*["'][^"']+["']|\bimport\s*\(\s*["'][^"']+["']\s*\)/m
    .test(String(source ?? ""));
}

const tagPattern = /<(script|link|img|source|video|audio|iframe)\b([^>]*)>/gi;

/** Every `src`/`href` an entry page names, with the tag that named it. */
export function referencesOf(source) {
  const references = [];
  for (const [, tag, attributes] of String(source ?? "").matchAll(tagPattern)) {
    const name = tag.toLowerCase();
    for (const match of attributes.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
      references.push({ tag: name, reference: match[1], kind: referenceKind(match[1]) });
    }
  }
  return references;
}

const planPattern = /(?:^|\/)DESIGN\.md$|^design\//;
const coverPattern = /(?:^|\/)cover\.(?:webp|png|jpg|jpeg)$/i;

/** The plan and the cover are described by the whole tree, including files that never ship. */
export function projectHas(names, pattern) {
  return names.some(name => pattern.test(name));
}

/**
 * Static checks the workshop runs before packaging. Blocking issues stop the export; the rest
 * travel with the package summary so the person can see what they are shipping.
 *
 * A backup is deliberately exempt from these: its whole purpose is to rescue a project that no
 * longer validates, so it is only checked for being readable by the caller.
 */
export function exportIssues({ artifact = "runtime", format = "zip", names = [], entry = null, source = "", card = null, hasPlan = false, hasCover = false, bytes = 0 }) {
  const issues = [];
  if (artifact === "backup") {
    if (!entry) issues.push({ level: "warning", code: "GAME_ENTRY_MISSING", message: "备份里的工程没有入口页，恢复后仍需补上" });
    if (!card || !card.title) issues.push({ level: "warning", code: "GAME_CARD_INCOMPLETE", message: "备份的卡片缺少标题等字段" });
    return issues;
  }
  if (!entry) {
    issues.push({ level: "error", code: "GAME_ENTRY_MISSING", message: "缺少入口 HTML" });
    return issues;
  }
  if (!card) issues.push({ level: "error", code: "GAME_CARD_MISSING", message: "缺少 game.json" });
  const shipped = new Set(names);
  for (const { tag, reference, kind } of referencesOf(source)) {
    if (kind === "anchor" || kind === "inline") continue;
    if (kind === "external" || kind === "scheme") {
      if (format === "playable") {
        issues.push({
          level: "error", code: "GAME_PLAYABLE_CDN", file: reference,
          message: "可玩广告不能带外部引用，" + tag + " 指向了 " + reference,
          hint: "把脚本、样式与素材放到工程内，再导出单文件",
        });
      } else {
        issues.push({
          level: "warning", code: "GAME_EXTERNAL_REFERENCE", file: reference,
          message: "入口页引用了外部资源，断网运行时这一项会失效",
        });
      }
      continue;
    }
    if (kind === "empty") continue;
    const target = localTarget(reference);
    if (!shipped.has(target)) {
      issues.push({ level: "error", code: "GAME_ASSET_MISSING", message: "入口页引用的文件不存在", file: target });
      continue;
    }
    if (format === "playable" && (tag === "video" || tag === "audio" || tag === "iframe" || tag === "source")) {
      issues.push({
        level: "error", code: "GAME_PLAYABLE_MEDIA", file: target,
        message: "单文件可玩广告无法内联 " + tag + " 引用的媒体",
        hint: "改用内联图片与 Web Audio，或导出 ZIP 运行包",
      });
    }
  }
  if (!hasPlan) {
    issues.push({ level: "warning", code: "GAME_PLAN_MISSING", message: "工程没有 DESIGN.md，导出物里也就没有设计说明" });
  }
  if (artifact === "runtime" && !hasCover) {
    issues.push({ level: "warning", code: "GAME_COVER_MISSING", message: "工程没有封面图，交付前建议补一张" });
  }
  if (format === "playable" && bytes > playableLimitBytes) {
    issues.push({
      level: "error", code: "GAME_PLAYABLE_TOO_LARGE", file: entry,
      message: "内联后为 " + bytes + " 字节，超过单文件上限 " + playableLimitBytes + " 字节",
      hint: "压缩图片或改用 ZIP 运行包",
    });
  }
  return issues;
}

const escapeScript = text => String(text).replace(/<\/script/gi, "<\\/script");
const escapeStyle = text => String(text).replace(/<\/style/gi, "<\\/style");

function dataUrl(name, bytes) {
  const mime = mimeFor(name);
  if (!mime || !bytes) return null;
  return "data:" + mime + ";base64," + Buffer.from(bytes).toString("base64");
}

/** A relative reference resolves against the file that made it, the way a browser resolves it. */
function siblingOf(base, reference) {
  const cut = String(base ?? "").lastIndexOf("/");
  const directory = cut < 0 ? "" : String(base).slice(0, cut + 1);
  return localTarget(directory + localTarget(reference));
}

/** `url(...)` inside an inlined stylesheet resolves the same way a browser would, relatively. */
function inlineCssUrls(css, { base, names, read, inlined, unsupported }) {
  return String(css).replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (whole, _quote, reference) => {
    const kind = referenceKind(reference);
    if (kind === "inline") return whole;
    if (kind !== "local") {
      unsupported.push({ reference, reason: kind === "external" ? "external" : kind });
      return whole;
    }
    const target = siblingOf(base, reference);
    if (!names.has(target)) {
      unsupported.push({ reference, reason: "missing" });
      return whole;
    }
    const url = dataUrl(target, read(target));
    if (!url) {
      unsupported.push({ reference, reason: "unsupported-type" });
      return whole;
    }
    inlined.push(target);
    return "url(" + url + ")";
  });
}

const localScript = /<script\b([^>]*)\bsrc\s*=\s*["']([^"']+)["']([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const localStyle = /<link\b([^>]*)\bhref\s*=\s*["']([^"']+)["']([^>]*)>/gi;
const localImage = /<(img|source)\b([^>]*)\bsrc\s*=\s*["']([^"']+)["']([^>]*)>/gi;
const inlineableTags = new Set(["script", "link", "img", "source"]);

/**
 * Turns an entry page plus its local files into one document. Anything that cannot be carried
 * inside a single HTML file is reported instead of dropped silently.
 */
export function inlinePlayable({ entry, source, names, read }) {
  const known = new Set(names);
  const inlined = [];
  const unsupported = [];
  const give = (reference, reason) => unsupported.push({ reference, reason });
  const local = (reference, kind) => {
    if (kind === "inline" || kind === "anchor" || kind === "empty") return null;
    if (kind !== "local") { give(reference, kind === "external" ? "external" : kind); return null; }
    const target = localTarget(reference);
    if (!known.has(target) || !read(target)) { give(reference, "missing"); return null; }
    return target;
  };

  let html = String(source ?? "").replace(localScript, (whole, _before, reference, _after, _text) => {
    const target = local(reference, referenceKind(reference));
    if (!target) return whole;
    const body = Buffer.from(read(target)).toString("utf8");
    if (hasModuleImports(body)) { give(reference, "module-import"); return whole; }
    inlined.push(target);
    const type = (whole.match(/<script\b[^>]*\btype\s*=\s*["']([^"']+)["']/i) ?? [])[1];
    return "<script" + (type ? ' type="' + type + '"' : "") + ">" + escapeScript(body) + "</script>";
  });

  html = html.replace(localStyle, (whole, _before, reference, after) => {
    if (!/rel\s*=\s*["']?stylesheet/i.test(whole)) return whole;
    const target = local(reference, referenceKind(reference));
    if (!target) return whole;
    inlined.push(target);
    const css = inlineCssUrls(Buffer.from(read(target)).toString("utf8"), { base: target, names: known, read, inlined, unsupported });
    void after;
    return "<style>" + escapeStyle(css) + "</style>";
  });

  html = html.replace(localImage, (whole, tag, _before, reference) => {
    const target = local(reference, referenceKind(reference));
    if (!target) return whole;
    const url = dataUrl(target, read(target));
    if (!url) { give(reference, "unsupported-type"); return whole; }
    inlined.push(target);
    return whole.replace(reference, url);
  });

  // An entry can also carry its module script inline. Its imports are resolved by the browser
  // against an origin the single file does not have, so the same refusal applies.
  for (const [, body] of html.matchAll(/<script\b[^>]*\btype\s*=\s*["']module["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const mentioned = [...String(body).matchAll(/\bimport\s*(?:[^"'`()]*?\bfrom\s*)?["']([^"']+)["']/g)]
      .map(match => localTarget(match[1]))
      .filter(name => known.has(name));
    if (mentioned.length) give(mentioned[0], "module-import");
  }

  // A tag that still names a local file is one this function does not know how to carry over.
  const reported = new Set(unsupported.map(item => item.reference));
  for (const { tag, reference, kind } of referencesOf(html)) {
    if (kind !== "local" || reported.has(reference)) continue;
    if (inlineableTags.has(tag) && !html.includes('"' + reference + '"')) continue;
    give(reference, "uninlineable-tag");
  }
  return { html, inlined: [...new Set(inlined)], unsupported, entry };
}
