import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdtemp, open, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifySourceSnapshot, type SourceFile, type SourceSnapshotManifest } from "./snapshot.js";

const image = "sha256:705ced6b16477623dfb1d92bfe2d822fed7d151c4fee0e8fc6ba5b41605a319c";
const profileHash = "cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849";
const worker = fileURLToPath(new URL("../../script/hyperframes-docker-worker.mjs", import.meta.url));
const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const MiB = 1024 * 1024;
const fileLimit = 256 * 1024;
const sourceLimit = MiB;
const wireLimit = 1.5 * MiB;
const outputLimit = 16 * MiB;
const textFile = /\.(?:html|css|js|mjs|json|svg)$/i;
const localSocket = /^\/[A-Za-z0-9_./ -]+\.sock$/;
const unavailable = () => new Error("hyperframes_isolation_unavailable");

type Revision = Readonly<{ manifest: SourceSnapshotManifest; files: readonly SourceFile[] }>;
type Options = Readonly<{ dockerPath: string; socketPath: string; seccompProfilePath: string }>;

async function readBounded(path: string, limit: number) {
  const fd = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const metadata = await fd.stat();
    if (!metadata.isFile() || metadata.size > limit) throw unavailable();
    const bytes = Buffer.alloc(limit + 1);
    let size = 0;
    while (size <= limit) {
      const { bytesRead } = await fd.read(bytes, size, bytes.length - size, null);
      if (bytesRead === 0) return bytes.subarray(0, size);
      size += bytesRead;
    }
    throw unavailable();
  } finally {
    await fd.close();
  }
}

function encodeRevision(revision: Revision) {
  // Cap before re-sealing (which copies) and again after base64 and JSON framing.
  if (!Array.isArray(revision.files) || revision.files.length > 32) throw new Error("hyperframes_docker_source_limit");
  let size = 0;
  for (const file of revision.files) {
    if (!(file.bytes instanceof Uint8Array) || file.bytes.byteLength > fileLimit ||
        (size += file.bytes.byteLength) > sourceLimit) throw new Error("hyperframes_docker_source_limit");
  }
  const { files, manifest } = verifySourceSnapshot(revision.manifest, revision.files);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const packet = Buffer.from(JSON.stringify({ version: 1, files: files.map(({ path, bytes }) => {
    if (!textFile.test(path)) throw new Error("hyperframes_docker_source_type");
    decoder.decode(bytes);
    return { path, base64: Buffer.from(bytes).toString("base64") };
  }) }));
  if (packet.length > wireLimit) throw new Error("hyperframes_docker_source_limit");
  return { packet, snapshotId: manifest.id };
}

function verifiedMp4(output: Buffer) {
  const end = output.indexOf(10);
  const header = end > 0 && end < 100 && /^HFMP4\/1 ([1-9][0-9]{0,7}) ([a-f0-9]{64})$/.exec(output.toString("latin1", 0, end));
  const bytes = output.subarray(end + 1);
  if (!header || bytes.length < 16 || bytes.length > outputLimit || Number(header[1]) !== bytes.length ||
      bytes.toString("ascii", 4, 8) !== "ftyp" || sha256(bytes) !== header[2]) {
    throw new Error("hyperframes_docker_invalid_output");
  }
  return bytes;
}

/** Host-only dev adapter; all paths and the local daemon must be operator-controlled. */
export function createDockerHyperFramesRenderer({ dockerPath, socketPath, seccompProfilePath }: Options) {
  let busy = false;

  async function invoke(mode: "preflight" | "render", signal: AbortSignal, packet?: Buffer) {
    signal.throwIfAborted();
    if (process.env.JUGGLEWORK_DEV_MODE !== "1" || process.env.NODE_ENV === "production" ||
        !isAbsolute(dockerPath) || !isAbsolute(seccompProfilePath) || !localSocket.test(socketPath)) throw unavailable();
    if (busy) throw new Error("hyperframes_docker_busy");
    busy = true;
    let scratch: string | undefined;
    try {
      const [profile, code, socket] = await Promise.all([
        readBounded(seccompProfilePath, 128 * 1024), readBounded(worker, 64 * 1024), stat(socketPath),
      ]);
      if (sha256(profile) !== profileHash || !socket.isSocket()) throw unavailable();
      const workerCode = new TextDecoder("utf-8", { fatal: true }).decode(code);
      signal.throwIfAborted();
      scratch = await mkdtemp(join(tmpdir(), "hf-docker-"));
      const verifiedProfile = join(scratch, "seccomp.json");
      await writeFile(verifiedProfile, profile, { flag: "wx", mode: 0o600 });
      // Docker never reads the user's CLI config, context, proxy settings or credential helpers.
      const prefix = ["--config", scratch, "--host", `unix://${socketPath}`];
      const env = { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: scratch, LANG: "C" };
      function docker(args: string[], options: { signal?: AbortSignal; input?: Buffer; max?: number; ms?: number } = {}) {
        const { signal: stop, input, max = 16 * 1024, ms = 10_000 } = options;
        stop?.throwIfAborted();
        return new Promise<{ stdout: Buffer; stderr: string; code: number | null }>((resolve, reject) => {
          const child = spawn(dockerPath, [...prefix, ...args], { env, cwd: scratch, stdio: ["pipe", "pipe", "pipe"] });
          const out: Buffer[] = [], err: Buffer[] = [];
          let stdoutSize = 0, stderrSize = 0, failure: Error | undefined;
          const fail = (error: Error) => {
            if (failure) return;
            failure = error;
            child.stdin.destroy();
            child.kill("SIGKILL");
          };
          const aborted = () => fail(new Error("hyperframes_docker_cancelled"));
          const timer = setTimeout(() => fail(new Error("hyperframes_docker_timeout")), ms);
          stop?.addEventListener("abort", aborted, { once: true });
          child.stdout.on("data", (chunk: Buffer) => {
            stdoutSize += chunk.length;
            if (stdoutSize > max) fail(new Error("hyperframes_docker_stdout_limit"));
            if (!failure) out.push(chunk);
          });
          child.stderr.on("data", (chunk: Buffer) => {
            stderrSize += chunk.length;
            if (stderrSize > 64 * 1024) fail(new Error("hyperframes_docker_stderr_limit"));
            if (!failure) err.push(chunk);
          });
          child.stdin.on("error", () => fail(new Error("hyperframes_docker_stdin_failed")));
          child.on("error", () => fail(new Error("hyperframes_docker_cli_failed")));
          child.once("close", (code) => {
            clearTimeout(timer);
            stop?.removeEventListener("abort", aborted);
            if (failure) reject(failure);
            else resolve({ stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString("utf8"), code });
          });
          if (stop?.aborted) aborted();
          else child.stdin.end(input);
        });
      }

      const checked = async (args: string[], stop?: AbortSignal) => {
        const result = await docker(args, { signal: stop });
        if (result.code !== 0) throw unavailable();
        return result.stdout.toString("utf8").trim();
      };
      if (await checked(["version", "--format", "{{.Server.Os}}/{{.Server.Arch}}"], signal) !== "linux/arm64" ||
          await checked(["image", "inspect", "--format", '{{.Id}} {{.Os}}/{{.Architecture}} {{json (index .Config "Volumes")}}', image], signal) !==
            `${image} linux/arm64 null`) throw unavailable();

      const name = `jw-hf-dev-${randomUUID()}`;
      let result: Awaited<ReturnType<typeof docker>>;
      signal.throwIfAborted();
      try {
        // Let an in-flight create return its result on cancellation. The finally block
        // can then remove it before it ever starts. Worker's source is an argument, not a mount.
        const id = await checked(["create", "--pull=never", "--platform=linux/arm64", "--name", name,
          "--label", "com.jugglework.hyperframes.dev=1", "--interactive", "--init", "--network=none", "--read-only",
          "--ipc=private", "--cgroupns=private", "--log-driver=none", "--restart=no",
          "--cpus=2", "--memory=2g", "--memory-swap=2g", "--pids-limit=192", "--shm-size=64m",
          "--tmpfs", "/tmp:rw,nosuid,nodev,exec,size=512m", "--cap-drop=ALL", "--cap-add=SYS_CHROOT",
          "--security-opt=no-new-privileges", "--security-opt", `seccomp=${verifiedProfile}`, "--user", "65534:65534",
          "--workdir", "/opt/hyperframes-smoke", "--entrypoint", "/usr/bin/env", image,
          "-i", "PATH=/usr/local/bin:/usr/bin:/bin", "/usr/bin/timeout", "-k", "5", "60",
          "/bin/sh", "-ec", 'umask 077; dir=$(mktemp -d /tmp/hf-worker.XXXXXXXX); ' +
            'ln -s /opt/hyperframes-smoke/node_modules "$dir/node_modules"; ' +
            'printf "%s" "$1" > "$dir/worker.mjs"; exec /usr/local/bin/node "$dir/worker.mjs" "$2"',
          "hf-worker", workerCode, mode]);
        if (!/^[a-f0-9]{64}$/.test(id)) throw unavailable();
        result = await docker(["start", "-ai", id], { signal, input: packet, max: mode === "render" ? outputLimit + 100 : 100, ms: 70_000 });
        if (result.code !== 0) {
          // Diagnostics can include page-controlled content. Expose only the exit status.
          throw new Error(`hyperframes_docker_worker_failed (${result.code ?? "signal"})`);
        }
      } finally {
        // Killing the CLI is not cancellation of a render. Always remove the container's
        // PID namespace, even on abort, using an independent deadline and the assigned name.
        try {
          const removed = await docker(["rm", "-f", name]);
          if (removed.code !== 0 && !removed.stderr.includes("No such container:")) throw unavailable();
          const remaining = await docker(["ps", "-aq", "--filter", `name=^/${name}$`]);
          if (remaining.code !== 0 || remaining.stdout.length !== 0) throw unavailable();
        } catch {
          throw new Error(`hyperframes_docker_cleanup_failed (${name})`);
        }
      }
      signal.throwIfAborted();
      return { stdout: result.stdout, workerHash: sha256(code) };
    } finally {
      try {
        if (scratch) await rm(scratch, { recursive: true, force: true });
      } finally {
        busy = false;
      }
    }
  }

  return {
    async preflight(signal: AbortSignal): Promise<boolean> {
      try {
        const { stdout } = await invoke("preflight", signal);
        signal.throwIfAborted();
        return stdout.equals(Buffer.from("HFREADY/1\n"));
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("hyperframes_docker_cleanup_failed")) throw error;
        signal.throwIfAborted();
        return false;
      }
    },
    async renderVerified(revision: Revision, signal: AbortSignal): Promise<{ bytes: Uint8Array; renderKey: string }> {
      signal.throwIfAborted();
      const { packet, snapshotId } = encodeRevision(revision);
      const { stdout, workerHash } = await invoke("render", signal, packet);
      signal.throwIfAborted();
      const bytes = verifiedMp4(stdout);
      const renderKey = `docker-hf-v1:${sha256([image, profileHash, workerHash, snapshotId].join("\n"))}`;
      return { bytes, renderKey };
    },
  };
}
