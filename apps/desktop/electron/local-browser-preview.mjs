import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const previewScheme = "jugglework-preview";
const origin = `${previewScheme}://local`;
const html = new Set([".html", ".htm"]);
const types = new Map(Object.entries({
  ".html": "text/html", ".htm": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript",
  ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".avif": "image/avif",
  ".woff": "font/woff", ".woff2": "font/woff2", ".wasm": "application/wasm",
}));
const maxBytes = 16 * 1024 * 1024;
const policy = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'";
const inside = (root, value) => {
  const relative = path.relative(root, value);
  return relative !== "" && !path.isAbsolute(relative) && relative.split(path.sep)[0] !== "..";
};
const usable = (relative) => relative.split(path.sep).every(part => !part.startsWith(".") && !part.includes(":"));

export function isPreviewUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === `${previewScheme}:` && url.host === "local" && !url.username && !url.password;
  } catch { return false; }
}

export async function createLocalPreview(fileUrl, roots) {
  if (!/^file:\/\/\//i.test(fileUrl) || /[\x00-\x1f\\]/.test(fileUrl)) throw new Error("Invalid local file URL");
  const input = new URL(fileUrl);
  if (input.host) throw new Error("Only local file URLs are allowed");
  const requested = fileURLToPath(input);
  if (!html.has(path.extname(requested).toLowerCase())) throw new Error("Expected an HTML file");
  const target = await realpath(requested);
  const root = (await Promise.all(roots.map(async (entry) => {
    try {
      const canonical = await realpath(entry);
      // Require containment through the same root both before and after resolving links.
      return inside(path.resolve(entry), requested) && inside(canonical, target) ? canonical : null;
    } catch { return null; }
  }))).filter(Boolean).sort((a, b) => b.length - a.length)[0];
  if (!root || !usable(path.relative(root, target)) || !html.has(path.extname(target).toLowerCase())) throw new Error("HTML is outside the preview scope");

  async function read(url, method = "GET") {
    if (!isPreviewUrl(url) || !["GET", "HEAD"].includes(method)) return new Response(null, { status: 403 });
    let handle;
    try {
      const parts = new URL(url).pathname.slice(1).split("/").map(decodeURIComponent);
      if (parts.some(part => !part || part.startsWith(".") || /[\\/:\x00-\x1f]/.test(part))) return new Response(null, { status: 403 });
      const candidate = path.join(root, ...parts);
      const real = await realpath(candidate);
      const mime = types.get(path.extname(candidate).toLowerCase());
      if (!inside(root, real) || !usable(path.relative(root, real)) || !mime || mime !== types.get(path.extname(real).toLowerCase())) return new Response(null, { status: 403 });
      handle = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      const info = await handle.stat();
      if (!info.isFile() || info.size > maxBytes || await realpath(candidate) !== real) return new Response(null, { status: 403 });
      const confirmed = await lstat(real);
      if (confirmed.dev !== info.dev || confirmed.ino !== info.ino || !confirmed.isFile() || await realpath(real) !== real) return new Response(null, { status: 403 });
      const bytes = Buffer.alloc(info.size);
      let offset = 0;
      while (method === "GET" && offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      return new Response(method === "HEAD" ? null : bytes.subarray(0, offset), { headers: {
        "Content-Type": mime, "Content-Security-Policy": policy, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
      } });
    } catch { return new Response(null, { status: 404 }); }
    finally { await handle?.close(); }
  }

  const start = `${origin}/${path.relative(root, target).split(path.sep).map(encodeURIComponent).join("/")}${input.search}${input.hash}`;
  const probe = await read(start, "HEAD");
  if (!probe.ok) throw new Error("HTML is unavailable");
  return { root, start, read, display(value) {
    if (value === start || !isPreviewUrl(value)) return fileUrl;
    const url = new URL(value);
    try { return `${pathToFileURL(path.join(root, ...url.pathname.slice(1).split("/").map(decodeURIComponent))).href}${url.search}${url.hash}`; }
    catch { return fileUrl; }
  } };
}
