import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createDockerHyperFramesRenderer } from "./docker-renderer.js";
import { createSourceSnapshot } from "./snapshot.js";

const revision = (html: string) => createSourceSnapshot([{ path: "index.html", bytes: Buffer.from(html) }]);
const options = { dockerPath: "/does/not/exist", socketPath: "/does/not/exist.sock", seccompProfilePath: "/does/not/exist.json" };
const signal = () => new AbortController().signal;

test("unavailable runtime fails closed, and abort is not reported as unavailable", async () => {
  const renderer = createDockerHyperFramesRenderer(options);
  expect(await renderer.preflight(signal())).toBe(false);
  await expect(renderer.preflight(AbortSignal.abort(new Error("cancelled")))).rejects.toThrow("cancelled");
  await expect(renderer.renderVerified(revision("<html></html>"), signal())).rejects.toThrow();
});

test("oversize, unsupported and changed snapshot inputs are rejected before Docker", async () => {
  const renderer = createDockerHyperFramesRenderer(options);
  await expect(renderer.renderVerified(revision("x".repeat(256 * 1024 + 1)), signal())).rejects.toThrow("source_limit");
  const sealed = revision("<html></html>");
  const withMedia = createSourceSnapshot([...sealed.files, { path: "audio.wav", bytes: Buffer.alloc(1) }]);
  await expect(renderer.renderVerified(withMedia, signal())).rejects.toThrow("source_type");
  sealed.files[0]!.bytes[0] = 0;
  await expect(renderer.renderVerified(sealed, signal())).rejects.toThrow("manifest mismatch");
});

test.skipIf(process.env.HF_DOCKER_TEST !== "1")("pinned Docker renders silent MP4 and removes failed and cancelled containers", async () => {
  const dockerPath = process.env.HF_DOCKER_BIN ?? "/usr/local/bin/docker";
  const socketPath = process.env.HF_DOCKER_SOCKET!;
  const seccompProfilePath = process.env.HF_DOCKER_SECCOMP!;
  const config = { dockerPath, socketPath, seccompProfilePath };
  const renderer = createDockerHyperFramesRenderer(config);
  const docker = (...args: string[]) => execFileSync(dockerPath, ["--host", `unix://${socketPath}`, ...args],
    { encoding: "utf8", timeout: 5_000, env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C" } }).trim();
  const jobs = (all = false) => docker("ps", ...(all ? ["-a"] : []), "-q", "--no-trunc", "--filter", "label=com.jugglework.hyperframes.dev=1")
    .split("\n").filter(Boolean);
  const baseline = jobs(true).sort();
  const fixture = await readFile(new URL("../../script/hyperframes-smoke-fixture.html", import.meta.url), "utf8");
  expect(await createDockerHyperFramesRenderer({ ...config, seccompProfilePath: fileURLToPath(import.meta.url) })
    .preflight(signal())).toBe(false);
  expect(await renderer.preflight(signal())).toBe(true);
  const result = await renderer.renderVerified(createSourceSnapshot([
    { path: "index.html", bytes: Buffer.from(fixture.replace(/<style>[\s\S]*?<\/style>/, '<link rel="stylesheet" href="assets/motion.css">')) },
    { path: "assets/motion.css", bytes: Buffer.from(fixture.match(/<style>([\s\S]*?)<\/style>/)![1]!) },
  ]), signal());
  expect(result.renderKey).toMatch(/^docker-hf-v1:[a-f0-9]{64}$/);
  const probe = JSON.parse(execFileSync(process.env.HF_DOCKER_FFPROBE ?? "ffprobe", ["-v", "error", "-count_frames",
    "-show_entries", "format=format_name,duration:stream=codec_type,codec_name,width,height,avg_frame_rate,nb_read_frames",
    "-of", "json", "-i", "pipe:0"], { input: result.bytes, encoding: "utf8", timeout: 10_000 }));
  expect(probe.format.format_name.split(",")).toContain("mp4");
  expect(Number(probe.format.duration)).toBe(1);
  expect(probe.streams).toEqual([{ codec_type: "video", codec_name: "h264", width: 320, height: 180,
    avg_frame_rate: "24/1", nb_read_frames: "24" }]);
  expect(jobs(true).sort()).toEqual(baseline);

  await expect(renderer.renderVerified(revision(fixture.replace("</body>", "<audio></audio></body>")), signal()))
    .rejects.toThrow("worker_failed");
  expect(jobs(true).sort()).toEqual(baseline);

  const controller = new AbortController();
  const tall = fixture.replace('data-width="320" data-height="180"', 'data-width="1280" data-height="720"')
    .replace('data-duration="1"', 'data-duration="10"');
  const pending = renderer.renderVerified(revision(tall), controller.signal);
  const outcome = pending.then(() => "unexpected publication", (error: Error) => error.message);
  try {
    let id: string | undefined;
    const deadline = Date.now() + 10_000;
    while (!id && Date.now() < deadline) {
      id = jobs().find(candidate => !baseline.includes(candidate));
      if (!id) await delay(40);
    }
    expect(id).toBeDefined();
    const [container] = JSON.parse(docker("inspect", id!));
    expect(container.HostConfig.NetworkMode).toBe("none");
    expect(container.HostConfig.ReadonlyRootfs).toBe(true);
    expect(container.HostConfig.Binds ?? []).toEqual([]);
    expect(container.Mounts.every((mount: { Type: string }) => mount.Type === "tmpfs")).toBe(true);
    expect(container.Config.Env.every((entry: string) => /^(PATH|NODE_VERSION|YARN_VERSION)=/.test(entry))).toBe(true);
    let capturing = false;
    const captureDeadline = Date.now() + 10_000;
    while (!capturing && Date.now() < captureDeadline) {
      const processes = docker("top", id!, "-eo", "pid,comm").split(/\s+/);
      capturing = processes.includes("chromium") && processes.includes("ffmpeg");
      if (!capturing) await delay(40);
    }
    expect(capturing).toBe(true);
    await expect(renderer.renderVerified(revision(fixture), signal())).rejects.toThrow("docker_busy");
  } finally {
    controller.abort(new Error("test cancellation"));
    expect(await outcome).toMatch(/cancel/i);
  }
  expect(jobs(true).sort()).toEqual(baseline);
}, 120_000);
