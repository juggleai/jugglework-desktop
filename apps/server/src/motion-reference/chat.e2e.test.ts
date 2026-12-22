import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { link, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { runtimeStorageDir } from "../runtime-db.js";
import { startServer } from "../server.js";
import { TokenService } from "../tokens.js";
import type { ServerConfig, WorkspaceInfo } from "../types.js";

const stops: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const stop of stops.splice(0).reverse()) await stop(); });

async function setup(readOnly = false, host = "127.0.0.1") {
  const root = await mkdtemp(join(await realpath(tmpdir()), "motion-chat-http-"));
  stops.push(() => rm(root, { recursive: true, force: true }));
  const parent = join(root, "parent"), approved = join(root, "approved"), outside = join(root, "outside");
  const similarlyNamed = `${approved}-outside`;
  await Promise.all([parent, approved, outside, similarlyNamed].map(dir => mkdir(dir)));
  const alias = join(root, "alias");
  await symlink(parent, alias, "dir");
  const lookups: string[] = [];
  let sessionDirectory = parent;
  const engine = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    if (!path.startsWith("/session/") || request.method !== "GET") return Response.json({});
    lookups.push(path);
    if (path !== "/session/ses_current") return Response.json({}, { status: 404 });
    return Response.json({ id: "ses_current", directory: sessionDirectory });
  } });
  stops.push(() => { engine.stop(true); });
  const entry = (id: string, path = parent, extra?: Partial<WorkspaceInfo>): WorkspaceInfo => ({
    id, name: id, path, workspaceType: "local", preset: "starter", baseUrl: `http://127.0.0.1:${engine.port}`, ...extra,
  });
  const config: ServerConfig = { host, port: 0, token: "plugin-chat-test", hostToken: "host-chat-test",
    configPath: join(root, "server.json"), approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [],
    workspaces: [entry("parent"), entry("outside", outside), entry("alias", alias), entry("hidden", parent, { hidden: true }),
      entry("assistant", parent, { fileAssistantManaged: true }), entry("game", parent, { projectType: "game" }),
      entry("remote", parent, { workspaceType: "remote" })],
    authorizedRoots: [parent, approved, alias], readOnly, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli",
    logFormat: "pretty", logRequests: false };
  const { token } = await new TokenService(config).create("owner");
  const server = await startServer(config);
  stops.push(() => server.stop());
  const base = `http://127.0.0.1:${server.port}`;
  const endpoint = (workspace = "parent") => `${base}/workspace/${workspace}/motion-chat`;
  const auth = { "X-JuggleWork-Host-Token": config.hostToken };
  const plugin = { Authorization: `Bearer ${config.token}` };
  const owner = { Authorization: `Bearer ${token}` };
  const post = (body: object, headers = auth as HeadersInit, workspace = "parent") => fetch(endpoint(workspace), {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return { parent, approved, outside, similarlyNamed, base, config, endpoint, auth, owner, plugin, post, lookups,
    setSessionDirectory(value: string) { sessionDirectory = value; } };
}

const input = { sessionId: "ses_current", requestId: "create-1", scenes: [{ title: "开场", frames: 37 }, { title: "结尾", frames: 61 }] };
type Delivery = { activeId: string; workspaces: WorkspaceInfo[]; persisted: boolean };

test("Motion chat delivers a registered child to host/owner, with idempotent retries", async () => {
  const f = await setup();
  expect((await f.post(input, f.plugin)).status).toBe(401);
  expect((await f.post(input, {})).status).toBe(401);
  expect((await fetch(f.endpoint(), { headers: f.plugin })).status).toBe(404);
  expect(f.lookups).toEqual([]);
  const request = { ...input, aspectRatio: "9:16" };
  const results = await Promise.all([f.post(request, f.owner), f.post(request, f.owner)]);
  expect(results.map(r => r.status).sort()).toEqual([200, 201]);
  const [first, second] = await Promise.all(results.map(r => r.json() as Promise<Delivery>));
  expect(first).toEqual(second);
  expect(first.persisted).toBe(true);
  const workspace = first.workspaces.find(w => w.id === first.activeId)!;
  expect(workspace.projectType).toBe("motion");
  expect(dirname(workspace.path)).toBe(f.parent);
  expect(basename(workspace.path)).toMatch(/^motion-[0-9a-f-]{36}$/);
  expect(await readdir(f.parent)).toEqual([basename(workspace.path)]);
  expect(JSON.parse(await readFile(join(workspace.path, "motion.json"), "utf8"))).toEqual({
    id: workspace.motionProjectId, revision: 1, fps: 30, aspectRatio: "9:16", resolution: 720,
    scenes: request.scenes.map((scene, i) => ({ id: `scene-${i + 1}`, ...scene })),
  });
  const stored = JSON.parse(await readFile(f.config.configPath!, "utf8"));
  expect(stored.workspaces).toContainEqual(expect.objectContaining({ id: workspace.id, motionProjectId: workspace.motionProjectId }));
  expect(stored.authorizedRoots).toContain(workspace.path);
  const snapshot = await fetch(`${f.base}/workspace/${workspace.id}/motion`, { headers: f.owner });
  expect(snapshot.status).toBe(200);
  expect(await snapshot.json()).toMatchObject({ id: workspace.motionProjectId, scenes: request.scenes });
  expect((await f.post({ ...request, aspectRatio: "1:1" }, f.owner)).status).toBe(409);
  f.setSessionDirectory(f.approved);
  expect((await f.post(request, f.owner)).status).toBe(404);
});

test("Motion chat fails closed before creating for invalid input, workspace or session", async () => {
  const f = await setup();
  for (const payload of [
    { ...input, outputPath: f.outside }, { ...input, folderPath: f.parent },
    { ...input, source: { kind: "local", value: "clip.mp4" } }, { ...input, scenes: [] },
    { ...input, scenes: [{ title: "开场", frames: 1.5 }] }, { ...input, scenes: [{ title: "开场", frames: 108001 }] },
    { ...input, scenes: [{ title: "开场", frames: 1, media: "/tmp/a" }] }, { ...input, sessionId: "../other" },
    { ...input, requestId: "" }, { ...input, aspectRatio: "4:3" },
    { sessionId: input.sessionId, requestId: input.requestId, source: { kind: "https", value: "https://example.com/a.mp4", output: "x" } },
  ]) expect((await f.post(payload)).status).toBe(400);
  for (const workspace of ["outside", "alias", "hidden", "assistant", "game", "remote"]) {
    expect((await f.post(input, f.auth, workspace)).status).toBe(403);
  }
  expect((await fetch(f.endpoint(), { method: "POST", headers: f.auth, body: "plain" })).status).toBe(415);
  expect(f.lookups).toEqual([]);
  expect((await f.post({ ...input, sessionId: "ses_missing" })).status).toBe(404);
  f.setSessionDirectory(f.approved);
  expect((await f.post(input)).status).toBe(404);
  expect(await readdir(f.parent)).toEqual([]);
});

test("Motion chat rejects noncanonical local sources and disallowed URLs", async () => {
  const f = await setup();
  const file = join(f.outside, "clip.mp4");
  await writeFile(file, "not mp4");
  await writeFile(join(f.similarlyNamed, "clip.mp4"), "not mp4");
  await symlink(file, join(f.parent, "linked.mp4"));
  await symlink(f.outside, join(f.parent, "linked-dir"), "dir");
  await link(file, join(f.parent, "hard.mp4"));
  const send = (kind: "local" | "https", value: string) => f.post({ sessionId: input.sessionId, requestId: input.requestId, source: { kind, value } });
  for (const path of [file, join(f.similarlyNamed, "clip.mp4"), "../outside/clip.mp4", "linked.mp4", "linked-dir/clip.mp4", "hard.mp4"]) {
    const rejected = await send("local", path);
    expect(rejected.status).toBe(403);
    expect((await rejected.json() as { code: string }).code).toBe("motion_chat_source_forbidden");
  }
  for (const url of ["http://example.com/clip.mp4", "https://127.0.0.1/clip.mp4", "https://x:y@example.com/clip.mp4"]) {
    const rejected = await send("https", url);
    expect(rejected.status).toBe(422);
    expect(await rejected.text()).not.toContain(url);
  }
  expect(await readdir(f.parent)).toHaveLength(3);
  expect(await (await fetch(`${f.base}/motion-reference`, { headers: f.auth })).json()).toEqual({ jobs: [] });
});

test("Motion chat is unavailable on non-loopback and does not write in read-only mode", async () => {
  const local = await setup(true);
  expect((await local.post(input)).status).toBe(403);
  const network = await setup(false, "0.0.0.0");
  expect((await network.post(input)).status).toBe(404);
  expect(await readdir(local.parent)).toEqual([]);
  expect(await readdir(network.parent)).toEqual([]);
});

const ffmpeg = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"]
  .find(path => spawnSync(path, ["-version"], { stdio: "ignore" }).status === 0);
test.skipIf(!ffmpeg)("Motion chat compiles detected cuts from an authorized MP4 without delivering the original", async () => {
  const f = await setup();
  const path = join(f.approved, "参考.mp4");
  const clip = spawnSync(ffmpeg!, ["-v", "error", "-f", "lavfi", "-i", "color=red:s=160x90:r=30:d=0.4",
    "-f", "lavfi", "-i", "color=blue:s=160x90:r=30:d=0.6", "-filter_complex", "concat=n=2:v=1:a=0", "-c:v", "mpeg4", path]);
  expect(clip.status, clip.stderr?.toString()).toBe(0);
  const before = await readFile(path);
  const response = await f.post({ sessionId: input.sessionId, requestId: input.requestId, source: { kind: "local", value: path } });
  const result = await response.json() as Delivery;
  expect(response.status, JSON.stringify(result)).toBe(201);
  const workspace = result.workspaces.find(w => w.id === result.activeId)!;
  expect(await readdir(workspace.path)).toEqual(["motion.json"]);
  expect(JSON.parse(await readFile(join(workspace.path, "motion.json"), "utf8"))).toEqual({
    id: workspace.motionProjectId, revision: 1, fps: 30, resolution: 720, aspectRatio: "16:9",
    scenes: [{ id: "scene-1", title: "镜头 1", frames: 12 }, { id: "scene-2", title: "镜头 2", frames: 18 }],
  });
  expect(await readFile(path)).toEqual(before);
  expect(await (await fetch(`${f.base}/motion-reference`, { headers: f.auth })).json()).toEqual({ jobs: [] });
  const cache = join(runtimeStorageDir(f.config), "motion-reference");
  const runs = await readdir(cache);
  expect(runs).toHaveLength(1);
  expect(await readdir(join(cache, runs[0]))).toEqual([]);
}, 15_000);
