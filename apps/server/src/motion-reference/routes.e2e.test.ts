import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startServer } from "../server.js";
import { TokenService } from "../tokens.js";
import type { ServerConfig } from "../types.js";
import type { ReferenceJob } from "./jobs.js";

const stops: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

async function setup(host = "127.0.0.1", readOnly = false) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "motion-reference-http-"));
  stops.push(() => rm(root, { recursive: true, force: true }));
  const config: ServerConfig = { host, port: 0, token: "test-client", hostToken: "test-host",
    configPath: join(root, "server.json"), approval: { mode: "auto", timeoutMs: 1_000 }, corsOrigins: [],
    workspaces: [], authorizedRoots: [], readOnly, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli",
    logFormat: "pretty", logRequests: false };
  const { token } = await new TokenService(config).create("owner");
  const server = await startServer(config);
  stops.push(() => server.stop());
  const base = `http://127.0.0.1:${server.port}/motion-reference`;
  const headers = { "X-JuggleWork-Host-Token": config.hostToken };
  const other = { Authorization: `Bearer ${token}` };
  return { root, base, headers, other };
}

const ffmpeg = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"]
  .find(path => spawnSync(path, ["-version"], { stdio: "ignore" }).status === 0);

async function waitForTerminal(get: () => Promise<ReferenceJob>) {
  const deadline = Date.now() + 4_000;
  for (let job = await get(); ; job = await get()) {
    if ((job.state !== "ingesting" && job.state !== "analyzing") || Date.now() >= deadline) return job;
    await delay(20);
  }
}

test.skipIf(!ffmpeg)("real local MP4 upload, review, scoped drafts, media and DELETE via HTTP", async () => {
  const { root, base, headers, other } = await setup();
  const path = join(root, "fixture.mp4");
  const made = spawnSync(ffmpeg!, ["-v", "error", "-f", "lavfi", "-i", "color=red:s=160x90:r=30:d=0.5",
    "-f", "lavfi", "-i", "color=blue:s=160x90:r=30:d=0.5", "-filter_complex", "concat=n=2:v=1:a=0",
    "-c:v", "mpeg4", path]);
  expect(made.stderr.toString()).toBe("");
  expect(made.status).toBe(0);
  const bytes = new Uint8Array(await readFile(path));
  const response = await fetch(base, { method: "POST", headers: { ...headers, "Content-Type": "application/octet-stream" }, body: bytes });
  expect(response.status).toBe(202);
  const { id } = await response.json() as { id: string };
  expect(await (await fetch(base, { headers: other })).json()).toEqual({ jobs: [] });
  expect((await fetch(`${base}/${id}`, { headers: other })).status).toBe(404);
  expect((await fetch(`${base}/${id}`, { method: "DELETE", headers: other })).status).toBe(404);
  expect((await fetch(`${base}/${id}/media?name=source`, { headers: other })).status).toBe(404);
  const get = async () => (await (await fetch(`${base}/${id}`, { headers })).json()) as ReferenceJob;
  const job = await waitForTerminal(get);
  expect(job).toMatchObject({ state: "review", totalFrames: 30, aspectRatio: "16:9", cuts: [15] });
  const { revision, thumbnails } = job;
  expect(thumbnails).toHaveLength(2);
  const source = await fetch(`${base}/${id}/media?name=source`, { headers });
  expect(source.headers.get("content-type")).toBe("video/mp4");
  expect(new Uint8Array(await source.arrayBuffer())).toEqual(bytes);
  const thumbnail = await fetch(`${base}/${id}/media?name=${thumbnails![0]}`, { headers });
  expect(thumbnail.headers.get("content-type")).toBe("image/jpeg");
  expect(new Uint8Array(await thumbnail.arrayBuffer()).slice(0, 2)).toEqual(Uint8Array.of(255, 216));
  for (const name of ["../source.mp4", "source.mp4", "fake.jpg", "..\\source.mp4"]) {
    expect((await fetch(`${base}/${id}/media?name=${encodeURIComponent(name)}`, { headers })).status).toBe(404);
  }
  const save = (cuts: number[], auth: HeadersInit = headers) => fetch(`${base}/${id}/cuts`, {
    method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ revision, cuts }),
  });
  expect((await save([10], other)).status).toBe(404);
  expect((await save([0, 15, 30])).status).toBe(400);
  expect(await (await save([10, 20])).json()).toMatchObject({ revision: revision + 1, cuts: [10, 20] });
  expect((await save([10])).status).toBe(409);
  const workspace = join(root, "workspace");
  const unused = join(root, "unused");
  await Promise.all([mkdir(workspace), mkdir(unused)]);
  const create = (extra = {}, auth: HeadersInit = headers) => fetch(new URL("/workspaces/local", base), {
    method: "POST", headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ folderPath: workspace, motionReference: { id, revision: revision + 1 }, ...extra }),
  });
  expect((await create({}, other)).status).toBe(404);
  expect((await create({ motionReference: { id, revision } })).status).toBe(409);
  expect((await create({ motionTemplate: "模板" })).status).toBe(400);
  const results = await Promise.all([create(), create()]);
  expect(results.map(result => result.status).sort()).toEqual([200, 201]);
  const entries = await Promise.all(results.map(result => result.json() as Promise<{ activeId: string }>));
  expect(entries[0].activeId).toBeTruthy();
  expect(entries[0].activeId).toBe(entries[1].activeId);
  const manifest = join(workspace, "motion.json");
  const text = await readFile(manifest, "utf8");
  const { id: projectId, ...project } = JSON.parse(text);
  expect(project).toEqual({ revision: 1, fps: 30, resolution: 720, aspectRatio: "16:9",
    scenes: [1, 2, 3].map(n => ({ id: `scene-${n}`, title: `镜头 ${n}`, frames: 10 })) });
  expect((await create({ folderPath: unused })).status).toBe(409);
  const reopened = await create({ motionReference: undefined, motionProjectId: projectId });
  expect(await reopened.json()).toMatchObject({ activeId: entries[0].activeId });
  expect(await readFile(manifest, "utf8")).toBe(text);
  expect(await (await fetch(`${base}/${id}`, { method: "DELETE", headers })).json()).toMatchObject({ state: "cancelled" });
  expect((await fetch(`${base}/${id}/media?name=source`, { headers })).status).toBe(404);
}, 10_000);

test("host authorization, read-only, local binding, content type and URL payload boundaries", async () => {
  const { base, headers } = await setup();
  expect((await fetch(base)).status).toBe(401);
  expect((await fetch(base, { headers: { Authorization: "Bearer test-client" } })).status).toBe(401);
  expect((await fetch(base, { method: "POST", headers, body: "bad type" })).status).toBe(415);
  const post = (body: unknown) => fetch(base, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  expect((await post({ path: "/tmp/source.mp4" })).status).toBe(400);
  expect((await post({ url: "x".repeat(10_000) })).status).toBe(400);
  const submitted = await post({ url: "http://127.0.0.1/example.mp4" });
  expect(submitted.status).toBe(202);
  const { id } = await submitted.json() as { id: string };
  expect(await waitForTerminal(async () => (await fetch(`${base}/${id}`, { headers })).json() as Promise<ReferenceJob>)).toMatchObject({ state: "failed" });
  const remote = await setup("0.0.0.0");
  expect((await fetch(remote.base, { headers: remote.headers })).status).toBe(404);
  const readonly = await setup("127.0.0.1", true);
  expect((await fetch(readonly.base, { method: "POST", headers: readonly.headers })).status).toBe(403);
});
