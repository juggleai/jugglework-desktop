import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { SessionImageRequest } from "@jugglework/types/media-generation";
import { automationSqliteAdapter } from "../automation/sqlite.js";
import type { WorkspaceInfo } from "../types.js";
import { ImageGenerationRepository } from "./repository.js";
import { SessionImages, imageTurnContext, sessionImageInput } from "./session-images.js";

const dirs: string[] = [];
const databases: Database[] = [];
afterEach(async () => {
  while (databases.length) databases.pop()?.close();
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const request = (): SessionImageRequest => ({
  clientRequestId: randomUUID(), messageId: "msg_0123456789abcdef", prompt: "保持文字", model: { providerID: "test", modelID: "image" },
  style: "illustration", aspectRatio: "2:3", references: ["b", "a"].map(name => ({
    path: ".opencode/jugglework/inbox/chat-attachments/ses_test/" + name + ".png", digest: digest(name),
  })),
});

async function setup() {
  const sqlite = new Database(":memory:");
  databases.push(sqlite);
  const db = automationSqliteAdapter({ kind: "bun", sqlite, db: null as never, close: () => sqlite.close() });
  const path = await mkdtemp(join(tmpdir(), "jw-images-"));
  dirs.push(path);
  const workspace = { id: "ws", path } as WorkspaceInfo;
  const repository = ImageGenerationRepository.fromDatabase(db);
  const images = new SessionImages({ config: {} as never, env: {} as never, repository }, async () => ({
    model: request().model, mode: "multi-image-to-image", hashes: [digest("b"), digest("a")],
    async execute() { throw new Error("no provider dispatch expected"); },
  }));
  return { db, workspace, repository, images };
}

test("normalize size, style and ordered sources without changing the stored prompt", () => {
  const body = request();
  expect(sessionImageInput(body)).toMatchObject({ size: "1024x1536", mode: "multi-image-to-image",
    sourceImagePaths: body.references.map(ref => ref.path), prompt: "保持文字\n\nRender in illustration style." });
  expect(body.prompt).toBe("保持文字");
  expect(sessionImageInput({ ...body, references: [] }).mode).toBe("text-to-image");
  expect(sessionImageInput({ ...body, references: body.references.slice(1) }).mode).toBe("image-to-image");
});

test("invalid model, foreign references and changed bytes fail before user admission", async () => {
  const { workspace, images, repository } = await setup();
  let admissions = 0;
  const send = (body: unknown) => images.submit(workspace, "ses_test", body, async () => { admissions++; });
  const body = request();
  await expect(send({ ...body, model: null })).rejects.toThrow("Invalid image request");
  await expect(send({ ...body, references: [{ path: "artifacts/unknown.png", digest: digest("x") }] })).rejects.toThrow("attach");
  await expect(send({ ...body, references: body.references.slice().reverse() })).rejects.toThrow("changed");
  const unavailable = new SessionImages({ config: {} as never, env: {} as never, repository }, async () => null);
  await expect(unavailable.submit(workspace, "ses_test", body, async () => { admissions++; })).rejects.toThrow("unavailable");
  for (const source of ["artifacts/./image-" + randomUUID() + ".png", ".opencode/jugglework/inbox/chat-attachments/ses_other/file.png"]) {
    await expect(images.agent(workspace, "ses_test", "msg_other", { sourceImagePaths: [source] })).rejects.toThrow("this conversation");
  }
  expect(admissions).toBe(0);
  expect(images.list(workspace.id, "ses_test")).toEqual([]);
});

test("restart reconciles only a matching published artifact, without replay or leaking another session", async () => {
  const { db, workspace, repository } = await setup();
  const body = request();
  const { job } = repository.claim({ workspaceId: workspace.id, clientRequestId: "key", requestHash: "hash",
    model: body.model, mode: "multi-image-to-image", turn: { sessionId: "ses_test", messageId: body.messageId,
      request: { request: body, origin: "composer" } } });
  repository.phase(job.id, "saving", digest("original"));
  await mkdir(join(workspace.path, "artifacts"));
  const path = join(workspace.path, "artifacts", "image-" + job.id + ".png");
  await writeFile(path, "replaced");
  const images = new SessionImages({ config: {} as never, env: {} as never, repository: ImageGenerationRepository.fromDatabase(db) });
  expect((await images.recover(workspace, "ses_test"))[0]?.status).toBe("submission_unknown");
  await writeFile(path, "original");
  const turns = await images.recover(workspace, "ses_test");
  expect(turns[0]?.status).toBe("completed");
  expect(turns[0]?.artifact?.digest).toBe(digest("original"));
  expect(images.list(workspace.id, "ses_other")).toEqual([]);
  expect(imageTurnContext(turns, [])).toBe("");
  expect(imageTurnContext(turns, [body.messageId])).toContain("image-" + job.id + ".png");
  images.forget(workspace.id, "ses_test");
  expect(images.list(workspace.id, "ses_test")).toEqual([]);
});
