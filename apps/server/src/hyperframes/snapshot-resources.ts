import { type SourceFile, type SourceSnapshotManifest, verifySourceSnapshot } from "./snapshot.js";

export const snapshotResourceOrigin = "https://hyperframes.invalid";

export type SnapshotResourceRequest = Readonly<{
  method: string;
  /** Raw absolute URL, before any URL parsing or normalization. */
  url: string;
  /** Combined Range field value, if present. No other request headers are needed. */
  range?: string;
}>;

const contentTypes: ReadonlyMap<string, string> = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".json", "application/json"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".avif", "image/avif"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".ttf", "font/ttf"],
  [".otf", "font/otf"],
  [".mp4", "video/mp4"],
  [".webm", "video/webm"],
  [".mp3", "audio/mpeg"],
  [".m4a", "audio/mp4"],
  [".wav", "audio/wav"],
  [".ogg", "audio/ogg"],
]);

const securityHeaders = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": [
    "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self'", "font-src 'self'", "media-src 'self'", "connect-src 'none'",
    "object-src 'none'", "frame-src 'none'", "frame-ancestors 'none'", "worker-src 'none'",
    "base-uri 'none'", "form-action 'none'",
  ].join("; "),
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function resolveRange(range: string, size: number): [start: number, end: number] | undefined {
  if (size === 0 || range.length > 128) return;
  const match = /^bytes=([0-9]*)-([0-9]*)$/i.exec(range);
  // Require the whole field (including rejecting a trailing newline matched by `$`).
  if (!match || match[0] !== range || (!match[1] && !match[2])) return;
  // Decimal values above the safe integer limit are still larger than any snapshot file.
  if (!match[1]) {
    const length = Number(match[2]);
    if (length === 0) return;
    return [Math.max(0, size - length), size - 1];
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start <= end) return [start, end];
}

function emptyResponse(status: number, headers?: Record<string, string>) {
  return new Response(null, { status, headers: { ...securityHeaders, "Content-Length": "0", ...headers } });
}

/**
 * Bind an already authorized snapshot to an in-memory request handler. The caller must
 * scope it to one renderer job and enforce isolation; this does not start a server.
 */
export function createSnapshotResources(manifest: SourceSnapshotManifest, files: readonly SourceFile[]) {
  const sealed = verifySourceSnapshot(manifest, files);
  const resources = new Map<string, { bytes: Uint8Array; contentType: string }>();
  for (const { path, bytes } of sealed.files) {
    const dot = path.lastIndexOf(".");
    const contentType = dot < 0 ? undefined : contentTypes.get(path.slice(dot).toLowerCase());
    if (contentType) resources.set(`${snapshotResourceOrigin}/${path}`, { bytes, contentType });
  }

  return ({ method, url, range }: SnapshotResourceRequest): Response => {
    // No URL parser, decoding, path fallback, or case folding of the request target.
    const resource = resources.get(url);
    if (!resource) return emptyResponse(404);
    if (method !== "GET" && method !== "HEAD") return emptyResponse(405, { Allow: "GET, HEAD" });

    const { bytes, contentType } = resource;
    const size = bytes.length;
    const ranged = contentType.startsWith("audio/") || contentType.startsWith("video/");
    const headers: Record<string, string> = {
      ...securityHeaders,
      "Content-Type": contentType,
      "Content-Length": String(size),
      "Accept-Ranges": ranged ? "bytes" : "none",
    };
    // Range applies only to GET and is enabled only for seekable media.
    if (method === "GET" && ranged && range !== undefined) {
      const interval = resolveRange(range, size);
      if (!interval) {
        return emptyResponse(416, { "Accept-Ranges": "bytes", "Content-Range": `bytes */${size}` });
      }
      const [start, end] = interval;
      headers["Content-Length"] = String(end - start + 1);
      headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
      return new Response(Uint8Array.from(bytes.subarray(start, end + 1)), { status: 206, headers });
    }
    return new Response(method === "HEAD" ? null : Uint8Array.from(bytes), { status: 200, headers });
  };
}
