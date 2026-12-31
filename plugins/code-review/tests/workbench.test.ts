import { expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { projectReviewWorkbench } from "../../../apps/app/src/react-app/domains/reviews/review-workbench-projection";
import { detail, item, otherItem } from "./fixture";
import { createDesktopPluginRegistry } from "../../../apps/desktop/electron/desktopPluginRegistry.mjs";

const chrome = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const dist = new URL("../dist/", import.meta.url);
const { zipSync } = createRequire(new URL("../../../apps/desktop/package.json", import.meta.url))("fflate");
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function signedBuild() {
  const entries = await Promise.all((await readdir(dist)).map(async name => [name, await readFile(new URL(name, dist))] as const));
  const archive = Buffer.from(zipSync(Object.fromEntries(entries)));
  const files = entries.map(([name, bytes]) => ({ path: name, bytes: bytes.length, sha256: sha256(bytes) }));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return (version: string) => {
    const expected = { publisher: "jugglework", id: "code-review", version, target: "universal" };
    const manifestBytes = Buffer.from(JSON.stringify({ schemaVersion: 1, ...expected, bytes: archive.length, sha256: sha256(archive),
      unpackedBytes: files.reduce((sum, file) => sum + file.bytes, 0), files }));
    return { archive, manifestBytes, expected, signature: sign(null, manifestBytes, privateKey), trustedPublicKey: publicKey };
  };
}

test("signed workbench opens an inbox summary from the installed directory after an update", async () => {
  const profile = await mkdtemp(join(tmpdir(), "review-workbench-"));
  try {
  const registry = createDesktopPluginRegistry(join(profile, "registry"));
  const build = await signedBuild();
  const first = await registry.install(build("1.0.0"));
  const initial = await registry.resolve("jugglework", "code-review");
  expect(initial?.version).toBe("1.0.0");
  expect(await Bun.file(join(initial!.directory, "index.html")).exists()).toBe(true);
  await registry.install(build("1.1.0"));
  const updated = await registry.resolve("jugglework", "code-review");
  expect(updated?.version).toBe("1.1.0");
  const installed = updated!.directory;
  expect(installed.endsWith(first.directory)).toBe(false);
  const html = await Bun.file(join(installed, "index.html")).text();
  const snapshot = projectReviewWorkbench([item, otherItem], new Map([[item.id, detail]]));
  const page = html.replace('{"version":1,"items":[]}', () => JSON.stringify(snapshot).replaceAll("<", "\\u003c"));
  const requests: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      requests.push(pathname);
      if (pathname === "/") {
        return new Response(page.replace("</body>", '<script defer src="/smoke.js"></script></body>'), {
          headers: { "Content-Type": "text/html" },
        });
      }
      if (pathname === "/smoke.js") return new Response(`
        const buttons = document.querySelectorAll("main button");
        const summary = document.querySelector("#summary");
        if (buttons.length === 2 && buttons[0].getAttribute("aria-pressed") === "true"
          && summary.textContent.includes("Example Author · Team review requested")
          && summary.querySelector(".description").textContent.includes("<img src=/not-an-image>")
          && !summary.querySelector("img")) {
          buttons[1].click();
          document.body.dataset.switched = buttons[0].getAttribute("aria-pressed") === "false"
            && buttons[1].getAttribute("aria-pressed") === "true";
        }
      `, { headers: { "Content-Type": "text/javascript" } });
      if (/^\/index-[\w-]+\.(js|css)$/.test(pathname)) return new Response(Bun.file(join(installed, pathname.slice(1))));
      return new Response(null, { status: 404 });
    },
  });
  try {
    const process = Bun.spawn([
      chrome, "--headless", "--disable-background-networking", "--no-first-run",
      `--user-data-dir=${profile}`, "--dump-dom", server.url.href,
    ], { stdout: "pipe", stderr: "pipe", signal: AbortSignal.timeout(15_000) });
    const [dom, errors, exitCode] = await Promise.all([
      new Response(process.stdout).text(), new Response(process.stderr).text(), process.exited,
    ]);
    expect(exitCode, errors).toBe(0);
    expect(dom).toContain('data-switched="true"');
    expect(dom).toContain("<h2>Update toolbar</h2>");
    expect(dom).toContain("Summary unavailable in this snapshot.");
    expect(requests).not.toContain("/not-an-image");
  } finally {
    server.stop(true);
    await registry.unregister("jugglework", "code-review");
    await registry.collectPreviewOrphans();
    expect(await registry.resolve("jugglework", "code-review")).toBeNull();
    expect(await Bun.file(join(installed, "index.html")).exists()).toBe(false);
  }
  } finally { await rm(profile, { recursive: true, force: true }); }
}, 20_000);
