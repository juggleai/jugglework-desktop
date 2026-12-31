import { test, expect } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEmbeddedServer } from "./embedded.js";

test.serial("视频模板只允许独占创建，重开复用身份", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "motion-create-"));
  const env = { HOME: process.env.HOME, JUGGLEWORK_RUNTIME_DB: process.env.JUGGLEWORK_RUNTIME_DB };
  process.env.HOME = root;
  process.env.JUGGLEWORK_RUNTIME_DB = join(root, "runtime.sqlite");
  let server: Awaited<ReturnType<typeof startEmbeddedServer>> | undefined;
  try {
    server = await startEmbeddedServer({ host: "127.0.0.1", port: 0, token: "server-token", hostToken: "host-token",
      configPath: join(root, "config.json"), workspaces: [], manageOpencode: false });
    const post = (folderPath: string, extra = {}) => fetch(`${server!.url}/workspaces/local`, {
      method: "POST", headers: { Authorization: "Bearer server-token", "X-JuggleWork-Host-Token": "host-token", "Content-Type": "application/json" },
      body: JSON.stringify({ folderPath, motionTemplate: " 开场\n\n结尾 ", ...extra }),
    });
    const path = join(root, "video");
    await mkdir(path);
    await symlink(path, join(root, "alias"));
    expect((await post(join(root, "alias"))).status).toBe(409);
    expect((await post(path, { purpose: "jugglegame-project" })).status).toBe(409);
    expect((await post(path, { motionTemplate: " " })).status).toBe(400);
    const taken = join(root, "taken");
    await mkdir(taken);
    await writeFile(join(taken, "game.json"), "{}");
    expect((await post(taken)).status).toBe(409);
    const results = await Promise.all([post(path), post(path)]);
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    const created = await results.find(r => r.status === 201)!.json() as { activeId: string };
    const manifest = join(path, "motion.json");
    const text = await readFile(manifest, "utf8");
    const project = JSON.parse(text);
    expect(project.scenes.map((s: {title: string}) => s.title)).toEqual(["开场", "结尾"]);
    expect((await post(path)).status).toBe(409);
    const reopened = await post(path, { motionTemplate: undefined, motionProjectId: project.id });
    expect(await reopened.json()).toMatchObject({ activeId: created.activeId });
    expect(await readFile(manifest, "utf8")).toBe(text);
  } finally {
    await server?.stop();
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
});
