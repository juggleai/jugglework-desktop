import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEmbeddedServer, type EmbeddedServerHandle, type EmbeddedServerOptions } from "./embedded.js";
import type { Job } from "./motion-export.js";
import type { MotionProject } from "./motion-project.js";

function request(url: string, body?: object) {
  return fetch(url, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Bearer server-token",
      "X-JuggleWork-Host-Token": "host-token",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

async function json<T>(url: string, body?: object, status = 200): Promise<T> {
  const response = await request(url, body);
  const result = await response.json();
  expect(response.status, JSON.stringify(result)).toBe(status);
  return result as T;
}

async function withMotion(run: (endpoint: string, folderPath: string) => Promise<void>,
  mediaTools?: EmbeddedServerOptions["referenceMediaTools"],
  videoWorkshopAvailable?: EmbeddedServerOptions["videoWorkshopAvailable"]) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "motion-integration-"));
  const env = { HOME: process.env.HOME, JUGGLEWORK_RUNTIME_DB: process.env.JUGGLEWORK_RUNTIME_DB };
  process.env.HOME = root;
  process.env.JUGGLEWORK_RUNTIME_DB = join(root, "runtime.sqlite");
  let server: EmbeddedServerHandle | undefined;
  try {
    const folderPath = join(root, "video");
    await mkdir(folderPath);
    server = await startEmbeddedServer({
      host: "127.0.0.1", port: 0, token: "server-token", hostToken: "host-token",
      configPath: join(root, "server.json"), workspaces: [], manageOpencode: false,
      referenceMediaTools: mediaTools,
      videoWorkshopAvailable,
    });
    const { activeId } = await json<{ activeId: string }>(`${server.url}/workspaces/local`, {
      folderPath, motionTemplate: "开场",
    }, 201);
    await run(`${server.url}/workspace/${activeId}/motion`, folderPath);
  } finally {
    try {
      await server?.stop();
    } finally {
      for (const [name, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
      await rm(root, { recursive: true, force: true });
    }
  }
}

const version = (project: MotionProject) => ({ projectId: project.id, revision: project.revision });

test.serial("Video Workshop rechecks installation and preserves the project when removed", async () => {
  let installed = true;
  let verifyError = false;
  await withMotion(async (endpoint, folderPath) => {
    const project = await json<MotionProject>(endpoint);
    const reference = new URL("/motion-reference", endpoint).href;
    const create = new URL("/workspaces/local", endpoint).href;
    const child = join(folderPath, "new-motion");
    await mkdir(child);
    installed = false;
    for (const url of [endpoint, `${endpoint}/export`, reference]) {
      expect(await json(url, undefined, 403)).toMatchObject({ code: "video_workshop_unavailable" });
    }
    expect(await json(create, { folderPath: child, motionTemplate: "Opening" }, 403)).toMatchObject({ code: "video_workshop_unavailable" });
    expect(await readdir(child)).toEqual([]);
    expect(await readdir(folderPath)).toContain("motion.json");
    installed = true;
    verifyError = true;
    await json(endpoint, undefined, 403);
    verifyError = false;
    expect(await json<MotionProject>(endpoint)).toEqual(project);
  }, undefined, async () => {
    if (verifyError) throw new Error("Invalid plugin installation");
    return installed;
  });
}, 15000);

for (const mode of ["unverified", "missing binary"] as const) {
  test.serial(`Motion export fails closed with ${mode} packaged tools`, () => {
    const missing = join(tmpdir(), "motion-missing-" + crypto.randomUUID());
    const tools = mode === "unverified" ? null : { ffmpeg: join(missing, "ffmpeg"), ffprobe: join(missing, "ffprobe") };
    return withMotion(async endpoint => {
      const project = await json<MotionProject>(endpoint);
      const url = `${endpoint}/export`;
      // A request body cannot override the embedded server's tool choice.
      const { job } = await json<{ job: Job }>(url, { action: "start", ...version(project), ffmpeg: "/opt/homebrew/bin/ffmpeg" });
      expect(job.status).toBe("running");
      const deadline = Date.now() + 5000;
      let result = await json<{ job: Job; outputs?: unknown[] }>(url);
      while (result.job.status === "running" && Date.now() < deadline) {
        await Bun.sleep(25);
        result = await json(url);
      }
      expect(result).toMatchObject({ job: { status: "failed", progress: 0 }, outputs: [] });
    }, tools);
  }, 15000);
}

test.serial("模板创建后两个会话并发编辑同一版本，仅一个提交成功", () => withMotion(async endpoint => {
  const titles = ["会话甲", "会话乙"];
  const sessions = await Promise.all(titles.map(() => json<MotionProject>(endpoint)));
  const initial = sessions[0];
  expect(sessions[1]).toEqual(initial);
  expect(initial.scenes.map(scene => scene.title)).toEqual(["开场"]);
  const results = await Promise.all(sessions.map((project, i) => request(`${endpoint}/edit`, {
    ...version(project), sceneId: project.scenes[0].id, title: titles[i],
  })));
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  const winner = results.findIndex(r => r.ok);
  expect(await results[1 - winner].text()).toContain("motion_conflict");
  const saved = await results[winner].json();
  expect(saved).toEqual({
    ...initial, revision: initial.revision + 1, scenes: [{ ...initial.scenes[0], title: titles[winner] }],
  });
  expect(await json(endpoint)).toEqual(saved);
  const exportUrl = `${endpoint}/export`;
  await json(exportUrl, { action: "start", ...version(initial) }, 409);
  expect(await json<{job: Job | null; outputs: unknown[]}>(exportUrl)).toEqual({ job: null, outputs: [] });
}), 15000);

test.serial('素材导入、读取、编辑及撤销形成闭环', () => withMotion(async endpoint => {
  const initial = await json<MotionProject>(endpoint);
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const url = endpoint + '/assets';
  const upload = (ext:string) => fetch(`${url}?ext=${ext}`,{method:'POST',headers:{Authorization:'Bearer server-token'},body:bytes});
  expect((await upload('mp4')).status).toBe(400);
  const response = await upload('png');
  expect(response.status).toBe(200);
  const {path} = await response.json() as {path:string};
  expect(await json(url)).toMatchObject({paths:[path]});
  const result = await request(`${url}?path=${encodeURIComponent(path)}`);
  expect(result.headers.get('content-type')).toBe('image/png');
  expect(Buffer.from(await result.arrayBuffer())).toEqual(bytes);
  expect((await request(`${url}?path=..%2Fmotion.json`)).status).toBe(404);
  const sceneId = initial.scenes[0].id;
  const saved = await json<MotionProject>(endpoint+'/edit',{...version(initial),sceneId,media:path,animation:'rise',transition:'fade',volume:0});
  expect(saved.scenes[0]).toMatchObject({media:path,animation:'rise',transition:'fade'});
  const undone = await json<MotionProject>(endpoint+'/edit',{...version(saved),undo:true});
  expect(undone.scenes).toEqual(initial.scenes);
}));

const ffmpeg = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"].find(p => existsSync(p));
function canRender() {
  if (!ffmpeg) return false;
  const supports = (option: string, feature: string) => execFileSync(ffmpeg, ["-hide_banner", option], {
    encoding: "utf8", timeout: 5000,
  }).includes(feature);
  if (!supports("-encoders", "libx264 ")) return false;
  if (process.platform === "darwin") return existsSync("/usr/bin/osascript");
  return process.platform === "linux" && supports("-filters", "drawtext") && [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
  ].some(p => existsSync(p));
}

test.serial.skipIf(!canRender())("取消后重开导出，离开页面且另一个会话编辑后仍保存旧快照", () =>
  withMotion(async (endpoint, folderPath) => {
    const project = await json<MotionProject>(endpoint);
    const sceneId = project.scenes[0].id;
    const snapshot = await json<MotionProject>(`${endpoint}/edit`, { ...version(project), sceneId, frames: 12 });
    const exportUrl = `${endpoint}/export`;
    const command = (action: "start" | "cancel") => json<{ job: Job }>(exportUrl, { action, ...version(snapshot) });
    const { revision } = snapshot;
    expect((await command("start")).job).toMatchObject({ status: "running", revision });
    expect((await command("cancel")).job).toMatchObject({ status: "cancelled", revision });
    expect(await json(exportUrl)).toMatchObject({ job: { status: "cancelled", revision } });
    expect((await command("start")).job).toMatchObject({ status: "running", revision });

    // 导出会话离开；另一个会话只提交一次编辑，产物出现前不再发 HTTP 请求。
    const edited = await json<MotionProject>(`${endpoint}/edit`, {
      ...version(snapshot), sceneId, frames: 36, title: "新版",
    });
    expect(edited.revision).toBe(revision + 1);
    expect(edited.scenes[0].frames).toBe(36);
    const artifacts = join(folderPath, "artifacts");
    const deadline = Date.now() + 15000;
    while (!(await readdir(artifacts)).some(name => name.endsWith(".mp4")) && Date.now() < deadline) {
      await Bun.sleep(50);
    }
    const files = await readdir(artifacts);
    const { job } = await json<{ job: Job }>(exportUrl);
    expect(job).toMatchObject({ status: "completed", revision, progress: 1 });
    expect(files).toHaveLength(1);
    expect(job.path).toBe(`artifacts/${files[0]}`);
    expect(files[0]).toMatch(new RegExp(`^motion-r${revision}-[a-f0-9-]+\\.mp4$`));
    const frames = execFileSync(ffmpeg!, ["-v", "error", "-i", join(artifacts, files[0]),
      "-vf", "scale=16:9", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"], { timeout: 5000 });
    expect(frames.length).toBe(12 * 16 * 9);
    expect(await json<MotionProject>(endpoint)).toEqual(edited);
    expect(await json(exportUrl)).toMatchObject({outputs:[{path:job.path,revision}]});
  }), 30000);
