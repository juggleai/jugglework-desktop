import { expect, test } from "bun:test";
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEmbeddedServer, type EmbeddedServerHandle } from "./embedded.js";
import { MediaGenerationRepository } from "./media-generation/repository.js";

test.serial("新工程只复制明确授权的同区同会话 MP4", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "motion-handoff-"));
  const env = { HOME: process.env.HOME, JUGGLEWORK_RUNTIME_DB: process.env.JUGGLEWORK_RUNTIME_DB };
  process.env.HOME = root;
  process.env.JUGGLEWORK_RUNTIME_DB = join(root, "runtime.sqlite");
  let server: EmbeddedServerHandle | undefined;
  try {
    const source = join(root, "source"), target = join(root, "target"), dir = join(source, "artifacts");
    await mkdir(dir, { recursive: true });
    await mkdir(target);
    server = await startEmbeddedServer({ host: "127.0.0.1", port: 0, token: "server-token", hostToken: "host-token",
      configPath: join(root, "config.json"), workspaces: [source], manageOpencode: false });
    const repo = await MediaGenerationRepository.open(server.config);
    const workspaceId = server.config.workspaces[0]!.id, sessionId = "session-one";
    function box(type: string, data: Buffer) {
      const header = Buffer.alloc(8);
      header.writeUInt32BE(data.length + 8);
      header.write(type, 4);
      return Buffer.concat([header, data]);
    }
    const container = (handler: string) => Buffer.concat([
      box("ftyp", Buffer.from("isom0000")),
      box("moov", box("trak", box("mdia", box("hdlr", Buffer.from(`00000000${handler}000000000000`))))),
      box("mdat", Buffer.from("data")),
    ]);
    const video = container("vide");
    const bytes = video.length, name = "sample.mp4", file = join(dir, name);
    const queued = repo.createOrGet({ workspaceId, sessionId, mode: "text-to-video", model: { providerID: "p", modelID: "m" },
      clientRequestId: "r", requestHash: "h" });
    const jobId = queued.id;
    const pinned = repo.setAdapterBinding(jobId, queued.revision, { adapterId: "adapter", protocol: "openai", origin: "https://example.test", configFingerprint: "config", cloudProviderId: "provider", organizationId: "org" });
    const submitting = repo.transition(jobId, pinned.revision, "submitting");
    const submitted = repo.transition(jobId, submitting.revision, "submitted", { providerJobId: "p" });
    const downloading = repo.transition(jobId, submitted.revision, "downloading");
    repo.transition(jobId, downloading.revision, "completed", { artifact: { path: `artifacts/${name}`, mimeType: "video/mp4", bytes } });
    repo.close();
    const post = async (extra = {}, motionTemplate = "片头") => (await fetch(`${server!.url}/workspaces/local`, {
      method: "POST", headers: { Authorization: "Bearer server-token", "X-JuggleWork-Host-Token": "host-token", "Content-Type": "application/json" },
      body: JSON.stringify({ folderPath: target, motionTemplate, motionImport: { workspaceId, sessionId, jobId, bytes, name, authorized: true, ...extra } }),
    })).status;
    await writeFile(file, video);
    expect(await post({}, "字".repeat(97))).toBe(400);
    for (const invalid of [{ authorized: false }, { sessionId: "other" }, { workspaceId: "other" }, { jobId: "other" },
      { path: file }, { name: "../sample.mp4" }, { name: "other.mp4" }, { bytes: 64 * 1024 * 1024 + 1 }]) {
      expect(await post(invalid)).toBe(403);
    }
    await rename(dir, join(source, "other"));
    await symlink(join(source, "other"), dir);
    expect(await post()).toBe(403);
    await unlink(dir);
    await mkdir(dir);
    for (const create of [link, symlink]) {
      await create(join(source, "other", name), file);
      expect(await post()).toBe(403);
      await unlink(file);
    }
    await writeFile(file, Buffer.alloc(bytes));
    expect(await post()).toBe(403);
    await writeFile(file, container("soun"));
    expect(await post()).toBe(403);
    expect(await readdir(target)).toEqual([]);
    await writeFile(file, video);
    expect(await post({}, "字".repeat(96))).toBe(201);
    expect(await readFile(join(target, "assets/video.mp4"))).toEqual(video);
    const manifest = await readFile(join(target, "motion.json"), "utf8");
    expect(JSON.parse(manifest).assets).toEqual([{ path: "assets/video.mp4", mimeType: "video/mp4", name, bytes }]);
    expect(manifest).not.toContain(sessionId);
    expect(manifest).not.toContain(source);
  } finally {
    await server?.stop();
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
});
