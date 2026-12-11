import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";

type Options = {
  electron: string; baseUrl: string; clientToken: string; corsOrigins: string[];
  workspaceId: string; sessionId: string; title: string; prompt: string; answer: string;
  release: () => void;
};

/** Run only as a child of the sandboxed product acceptance test. */
export async function runSessionReadBoundary(o: Options) {
  assert.match(o.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.deepEqual(o.corsOrigins, []);
  const app = resolve(import.meta.dir, "../../app");
  const bundle = await build({ entryPoints: [join(app, "tests/fixtures/session-read-boundary.tsx")],
    tsconfig: join(app, "tsconfig.json"), bundle: true, write: false, platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" } });
  const ui = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request, server) {
    if (request.method !== "GET") return new Response(null, { status: 405 });
    if (request.url === server.url.origin + "/") return new Response(
      '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/renderer.js"></script>', { headers: {
        "content-type": "text/html",
        "content-security-policy": `default-src 'none'; script-src 'self'; connect-src ${o.baseUrl}; base-uri 'none'; frame-ancestors 'none'`,
      } });
    if (request.url === server.url.origin + "/renderer.js") return new Response(bundle.outputFiles[0]!.text,
      { headers: { "content-type": "text/javascript" } });
    return new Response(null, { status: 404 });
  } });
  let dir: string | undefined, child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    o.corsOrigins.push(ui.url.origin); // Native fetch + real CORS, no relay or disabled web security.
    dir = await mkdtemp(join(tmpdir(), "jw-session-read-electron-"));
    for (const name of ["home", "appData", "tmp", "userData", "sessionData", "logs", "crashDumps"]) await mkdir(join(dir, name));
    const { baseUrl, clientToken, workspaceId, sessionId, title, prompt, answer } = o;
    await writeFile(join(dir, "input.json"), JSON.stringify({ url: ui.url.href, baseUrl, clientToken, workspaceId, sessionId,
      title, prompt, answer }), { mode: 0o600 });
    // macOS Chromium helpers cannot install a second Seatbelt sandbox. Keep the
    // outer loopback/file policy; Main checks that it actually inherited it.
    child = Bun.spawn([o.electron, `--user-data-dir=${join(dir, "userData")}`, "--disable-background-networking", "--use-mock-keychain",
      "--no-proxy-server", "--no-sandbox", join(import.meta.dir, "session-read-boundary-electron.cjs")], { cwd: dir, env: {
      PATH: "/usr/bin:/bin", HOME: join(dir, "home"), CFFIXED_USER_HOME: join(dir, "home"),
      TMPDIR: join(dir, "tmp"), MAC_CHROMIUM_TMPDIR: join(dir, "tmp"),
      JW_TEST_V2_DENIED_READ: join(process.cwd(), "denied-read"),
    }, stdout: "inherit", stderr: "inherit", timeout: 25000, killSignal: "SIGKILL" });
    const deadline = Date.now() + 12000;
    for (;;) {
      const busy = await readFile(join(dir, "busy"), "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (busy === "busy") break;
      assert.ok(Date.now() < deadline && child.exitCode === null && child.signalCode === null,
        `Electron did not observe busy (${child.signalCode ?? child.exitCode ?? "timeout"})`);
      await Bun.sleep(25);
    }
    o.release();
    assert.equal(await child.exited, 0, "Electron renderer acceptance failed");
    const { electron, snapshots } = await Bun.file(join(dir, "result.json")).json();
    assert.equal(electron, "44.0.0");
    assert.ok(snapshots >= 3, "Expected busy, idle, and a repeated snapshot read");
    console.info(`PASS Electron ${electron} SessionReadBoundary: busy → idle after SSE disconnect; one user row, one final assistant text after ${snapshots} GET snapshots`);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await child.exited; }
    o.corsOrigins.length = 0;
    ui.stop(true);
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
