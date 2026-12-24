import { expect, test } from "bun:test";
import { createSourceSnapshot } from "./snapshot.js";
import { createSnapshotResources, snapshotResourceOrigin } from "./snapshot-resources.js";

const html = "<script>throw new Error('HTML must remain bytes')</script>\r\n";
const videoPath = "media/Clip.MP4";
const fixture = () => createSourceSnapshot([
  { path: "index.html", bytes: Buffer.from(html) },
  { path: "src/main.mjs", bytes: Buffer.from("export {}") },
  { path: videoPath, bytes: Uint8Array.of(0, 1, 2, 3, 255) },
  { path: "media/empty.mp4", bytes: new Uint8Array() },
  { path: "src/opaque.bin", bytes: Uint8Array.of(23) },
  { path: "src/active.svg", bytes: Buffer.from("<svg/>") },
]);

function reader() {
  const { manifest, files } = fixture();
  return createSnapshotResources(manifest, files);
}

function request(path: string, method = "GET", range?: string) {
  return { url: `${snapshotResourceOrigin}/${path}`, method, range };
}

test("checks the trusted manifest and keeps private copies of input and response bytes", async () => {
  const { manifest, files } = fixture();
  expect(() => createSnapshotResources({ ...manifest, id: "wrong" }, files)).toThrow("manifest mismatch");
  const serve = createSnapshotResources(manifest, files);
  files.find(({ path }) => path === videoPath)!.bytes.fill(42);
  expect(() => createSnapshotResources(manifest, files)).toThrow("manifest mismatch");

  const full = serve(request(videoPath));
  const returned = new Uint8Array(await full.arrayBuffer());
  expect([...returned]).toEqual([0, 1, 2, 3, 255]);
  returned.fill(99);
  const partial = new Uint8Array(await serve(request(videoPath, "GET", "bytes=1-2")).arrayBuffer());
  expect([...partial]).toEqual([1, 2]);
  partial.fill(99);
  expect([...new Uint8Array(await serve(request(videoPath)).arrayBuffer())]).toEqual([0, 1, 2, 3, 255]);

  const other = createSourceSnapshot([{ path: "index.html", bytes: Buffer.from("other job") }]);
  const serveOther = createSnapshotResources(other.manifest, other.files);
  expect(serveOther(request(videoPath)).status).toBe(404);
  expect(await serveOther(request("index.html")).text()).toBe("other job");
  expect(await serve(request("index.html")).text()).toBe(html);
});

test("rejects nonliteral targets and never redirects or falls back", async () => {
  const serve = reader();
  const origin = snapshotResourceOrigin;
  for (const url of [
    "/index.html", "index.html", origin, `${origin}/`, `${origin}/Index.html`,
    `${origin}/missing.js`, `${origin}/src`, `${origin}/src/`, `${origin}/src//main.mjs`,
    `${origin}/./index.html`, `${origin}/src/../index.html`, `${origin}/src/%2e%2e/index.html`,
    `${origin}/src%2fmain.mjs`, `${origin}/%69ndex.html`, `${origin}\\index.html`,
    `${origin}/index.html?`, `${origin}/index.html#x`, `${origin}/index.html\n`,
    ` ${origin}/index.html`, `${origin}:443/index.html`, `${origin}./index.html`,
    "https://HYPERFRAMES.invalid/index.html", "http://hyperframes.invalid/index.html",
    "https://user:secret@hyperframes.invalid/index.html", `${origin}@elsewhere.invalid/index.html`,
    `${origin}.elsewhere.invalid/index.html`, "https://127.0.0.1/index.html",
    "file:///index.html", "data:text/html,index.html", "blob:https://hyperframes.invalid/index.html",
  ]) {
    const response = serve({ method: "GET", url });
    expect(response.status).toBe(404);
    expect(response.headers.has("location")).toBe(false);
    expect(response.body).toBeNull();
  }
  expect(await serve(request("src/main.mjs")).text()).toBe("export {}");
});

test("uses an explicit MIME allowlist; serves HTML as bytes with restrictive headers", async () => {
  const serve = reader();
  const response = serve(request("index.html", "GET", "bytes=0-1"));
  expect(response.status).toBe(200);
  expect(await response.text()).toBe(html);
  expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(response.headers.get("content-length")).toBe(String(Buffer.byteLength(html)));
  expect(response.headers.get("accept-ranges")).toBe("none");
  expect(response.headers.has("content-range")).toBe(false);
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  const csp = response.headers.get("content-security-policy")!;
  for (const directive of ["default-src 'none'", "connect-src 'none'", "script-src 'self'", "worker-src 'none'", "frame-ancestors 'none'", "form-action 'none'"]) {
    expect(csp.split("; ")).toContain(directive);
  }
  expect(csp).not.toContain("'unsafe-eval'");
  expect(response.headers.has("set-cookie")).toBe(false);
  expect(response.headers.has("access-control-allow-origin")).toBe(false);
  expect(serve(request("src/main.mjs")).headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  expect(serve(request("src/opaque.bin")).status).toBe(404);
  expect(serve(request("src/active.svg")).status).toBe(404);
});

test("HEAD has GET metadata without a body; write methods and preflight are denied", () => {
  const serve = reader();
  const get = serve(request(videoPath));
  const head = serve(request(videoPath, "HEAD", "bytes=100-"));
  expect(head.status).toBe(200);
  expect([...head.headers.entries()]).toEqual([...get.headers.entries()]);
  expect(head.body).toBeNull();
  expect(head.headers.get("content-type")).toBe("video/mp4");
  expect(head.headers.get("content-length")).toBe("5");
  expect(head.headers.get("accept-ranges")).toBe("bytes");
  expect(serve(request("missing.mp4", "HEAD")).status).toBe(404);
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS", "CONNECT", "get"]) {
    const denied = serve(request(videoPath, method));
    expect(denied.status).toBe(405);
    expect(denied.headers.get("allow")).toBe("GET, HEAD");
    expect(denied.headers.get("cache-control")).toBe("no-store");
    expect(denied.body).toBeNull();
  }
});

test("serves single closed, open, suffix and clamped byte ranges for media", async () => {
  const serve = reader();
  for (const [range, contentRange, bytes] of [
    ["bytes=0-0", "bytes 0-0/5", [0]],
    ["bytes=1-3", "bytes 1-3/5", [1, 2, 3]],
    ["bytes=3-", "bytes 3-4/5", [3, 255]],
    ["bytes=-2", "bytes 3-4/5", [3, 255]],
    ["bytes=-99", "bytes 0-4/5", [0, 1, 2, 3, 255]],
    ["bytes=4-9999999999999999999999", "bytes 4-4/5", [255]],
  ] as const) {
    const response = serve(request(videoPath, "GET", range));
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(contentRange);
    expect(response.headers.get("content-length")).toBe(String(bytes.length));
    expect(response.headers.get("content-type")).toBe("video/mp4");
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([...bytes]);
  }
});

test("rejects malformed, unsatisfiable and multiple ranges without sending resource bytes", () => {
  const serve = reader();
  for (const range of [
    "", "bytes=-", "bytes=-0", "bytes=4-3", "bytes=5-", "bytes=99999999999999999999-",
    "bytes=0-1,3-4", "bytes=0-1, bytes=3-4", "items=0-1", "bytes=0-1\n",
    "bytes=0 -1", "bytes=+0-1", "bytes=0-1e2", `bytes=0-${"9".repeat(128)}`,
  ]) {
    const denied = serve(request(videoPath, "GET", range));
    expect(denied.status).toBe(416);
    expect(denied.headers.get("content-range")).toBe("bytes */5");
    expect(denied.headers.get("content-length")).toBe("0");
    expect(denied.body).toBeNull();
  }
  const empty = serve(request("media/empty.mp4", "GET", "bytes=0-"));
  expect(empty.status).toBe(416);
  expect(empty.headers.get("content-range")).toBe("bytes */0");
  expect(serve(request("media/empty.mp4")).status).toBe(200);
  expect(serve(request("missing.mp4", "GET", "bytes=0-1")).status).toBe(404);
});
