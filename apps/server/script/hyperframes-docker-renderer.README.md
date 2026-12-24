# Local HyperFrames Docker renderer

This is a host-only dev adapter, usable from the repository checkout with Bun and
`JUGGLEWORK_DEV_MODE=1` (`NODE_ENV=production` disables it). The caller supplies
three trusted absolute host paths: `dockerPath`, `socketPath` (a local Unix Docker
daemon socket), and `seccompProfilePath`. Do not expose these options to content
authors or remote requests. Use a trusted daemon with Linux arm64 and cgroup v2.
The worker script must come from a trusted checkout.

```ts
const renderer = createDockerHyperFramesRenderer({ dockerPath, socketPath, seccompProfilePath });
if (!(await renderer.preflight(signal))) throw new Error("HyperFrames Docker unavailable");
const { bytes, renderKey } = await renderer.renderVerified({ manifest, files }, signal);
```

`manifest` and `files` are the sealed values returned by `createSourceSnapshot` or
the project store's `read`. `preflight(signal)` checks the profile, local daemon,
and image, then performs a real tiny render and verification in the same container
configuration; the probe is discarded. It returns `false` on unavailability;
cancellation and failure to confirm container cleanup reject. `renderVerified`
rechecks the pins and worker boundary, takes an `AbortSignal`, and rejects on
any failure without returning partial bytes. It returns only a verified MP4
in memory and an opaque key derived from the pins, worker source and snapshot ID
(not a guarantee of bit-for-bit reproducibility). No fallback, install or pull.

Use the exact local image and seccomp JSON from the existing Linux arm64 experiment
in `apps/desktop/scripts/hyperframes-isolation.README.md`:

- Image ID `sha256:705ced6b16477623dfb1d92bfe2d822fed7d151c4fee0e8fc6ba5b41605a319c`.
- Playwright v1.60.0 profile SHA-256 `cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849`.

The image ID identifies the previously built image, not a registry reference;
rebuilding from the smoke Dockerfile does not guarantee the same ID. Docker uses
an empty per-invocation config directory and passes no host environment to the
container. There are no user-supplied host mounts, including source, output, or
Docker socket mounts. The worker's trusted code is staged in tmpfs from a fixed CLI
argument; only the versioned source packet enters on stdin. Chromium stays
sandboxed and uses a CDP pipe. Producer uses private container loopback; the
container has no external network.

Limits: one invocation at a time per adapter instance; 32 UTF-8 HTML/CSS/JS/MJS/JSON/SVG
files, 256 KiB each, 1 MiB decoded total, and 1.5 MiB of framed stdin. A root
`index.html` must declare even width and height (each at most 1280, at most
921,600 pixels) and a finite duration from 1/24 through 10 seconds. Authored
audio/video markup and binary assets are not supported. Output is 24 fps, SDR,
H.264 with exactly one video stream and no other streams, at most 240 frames and
16 MiB. `ffprobe` checks the actual streams inside the container; the host verifies
the declared length and digest of the returned bytes. Container limits are 2 CPUs,
2 GiB RAM with no swap, 192 PIDs, 64 MiB shared memory and 512 MiB `/tmp`. The worker
has a 60-second deadline with a 5-second kill grace; the attached Docker CLI has
a 70-second deadline. CLI setup and cleanup commands have separate 10-second deadlines.

The adapter removes the container and confirms its absence before returning a
result. If the host is forcibly terminated or the daemon is unreachable, teardown
cannot be guaranteed; the worker deadline still applies to a started container.
Inspect containers labeled `com.jugglework.hyperframes.dev=1` for stale jobs after
such a failure. This is a local developer profile, not a production sandbox or
a multi-tenant isolation guarantee.

Run the real-container test from the repository root (requires host `ffprobe`):

```sh
JUGGLEWORK_DEV_MODE=1 HF_DOCKER_TEST=1 \
  HF_DOCKER_BIN=/absolute/path/to/docker \
  HF_DOCKER_SOCKET=/absolute/path/to/docker.sock \
  HF_DOCKER_SECCOMP=/absolute/path/to/playwright-seccomp.json \
  bun test apps/server/src/hyperframes/docker-renderer.test.ts
```
