import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { getReferenceDraft, MAX_REFERENCE_BYTES, ReferenceJobs } from "./jobs.js";

const fixture = Buffer.from("00000018667479706d703432000000006d70343269736f6d000000096d64617400", "hex");
const source = () => new Blob([new Uint8Array(fixture)]).stream();
const roots: string[] = [];
const services: ReferenceJobs[] = [];

afterEach(async () => {
  await Promise.all(services.splice(0).map(service => service.dispose()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function setup(timeouts?: ConstructorParameters<typeof ReferenceJobs>[2], analyze?: ConstructorParameters<typeof ReferenceJobs>[1]) {
  const root = await mkdtemp(join(tmpdir(), "reference-jobs-"));
  roots.push(root);
  const stale = join(root, "run-2147483647-AbCd12");
  await mkdir(stale);
  await writeFile(join(stale, "source.mp4"), fixture);
  const jobs = new ReferenceJobs(root, analyze ?? { async analyze(file, dir) {
    expect(file).toBe(join(dir, "source.mp4"));
    expect(await readFile(file)).toEqual(fixture);
    await writeFile(join(dir, "shot-1.png"), "thumbnail");
    return { totalFrames: 60, aspectRatio: "16:9", cuts: [30], thumbnails: ["shot-1.png"] };
  } }, timeouts);
  services.push(jobs);
  async function dirs() {
    const names = await readdir(root);
    expect(names).toHaveLength(1);
    expect(names[0]).not.toBe("run-2147483647-AbCd12");
    return readdir(join(root, names[0]));
  }
  return { jobs, dirs };
}

test("chunked ingestion enforces 64 MiB, fails invalid MP4 and cleans disk", async () => {
  const { jobs, dirs } = await setup();
  let sent = 0;
  const chunk = new Uint8Array(1024 * 1024);
  chunk.set(fixture);
  const overflow = jobs.start("alice", () => new ReadableStream({ pull(controller) {
    if (sent++ <= MAX_REFERENCE_BYTES / chunk.length) controller.enqueue(chunk);
    else controller.close();
  } }));
  await overflow.ingested;
  expect(jobs.get("alice", overflow.id)).toMatchObject({ state: "failed", error: expect.stringContaining("64 MiB") });
  expect(await dirs()).toEqual([]);
  const invalid = jobs.start("alice", () => new Blob(["<!doctype html>Not an MP4"] as const).stream());
  await invalid.ingested;
  expect(jobs.get("alice", invalid.id)).toMatchObject({ state: "failed", error: expect.stringContaining("MP4") });
  expect(await dirs()).toEqual([]);
});

test("cancels in-flight streams, times out, and does not leak cache slots", async () => {
  const { jobs, dirs } = await setup({ ingest: 100, analyze: 1_000, ttl: 60_000, preview: 1_000 });
  let opened!: () => void;
  const ready = new Promise<void>(resolve => { opened = resolve; });
  let cancelled = false;
  const first = jobs.start("alice", () => new ReadableStream({ start() { opened(); }, cancel() { cancelled = true; } }));
  const second = jobs.start("bob", () => new ReadableStream({}));
  expect(() => jobs.start("carol", source)).toThrow("参考视频任务已达上限");
  await ready;
  await jobs.cancel("alice", first.id);
  expect(jobs.get("alice", first.id).state).toBe("cancelled");
  await Promise.all([first.ingested, second.ingested]);
  expect(cancelled).toBe(true);
  expect(jobs.get("bob", second.id)).toMatchObject({ state: "failed", error: "参考视频处理超时" });
  expect(await dirs()).toEqual([]);
});

test("reservations cover retained files; draft reads are revision-checked snapshots; TTL reclaims them", async () => {
  const { jobs, dirs } = await setup({ ingest: 1_000, analyze: 1_000, ttl: 500, preview: 1_000 });
  const ids: string[] = [];
  for (let i = 0; i < 4; i++) {
    const { id, ingested } = jobs.start("alice", source);
    ids.push(id);
    await ingested;
    for (let attempt = 0; attempt < 100 && jobs.get("alice", id).state === "analyzing"; attempt++) await delay(5);
    expect(jobs.get("alice", id).state).toBe("review");
  }
  expect(() => jobs.start("bob", source)).toThrow("参考视频任务已达上限");
  expect(await dirs()).toHaveLength(4);
  const id = ids[0];
  const job = jobs.get("alice", id);
  expect(() => getReferenceDraft("bob", id, job.revision)).toThrow("找不到参考视频任务");
  getReferenceDraft("alice", id, job.revision).cuts!.push(45);
  expect(jobs.get("alice", id).cuts).toEqual([30]);
  const revised = jobs.updateCuts("alice", id, job.revision, []);
  expect(revised.cuts).toEqual([]);
  expect(() => getReferenceDraft("alice", id, job.revision)).toThrow("参考视频草稿已变更或尚未就绪");
  for (let attempt = 0; attempt < 200 && jobs.list("alice").length; attempt++) await delay(10);
  expect(jobs.list("alice")).toEqual([]);
  expect(await dirs()).toEqual([]);
});
