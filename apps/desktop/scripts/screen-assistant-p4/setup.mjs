// Materialize only pinned artifacts in the ignored staging area. No online model calls.
import { createHash } from "node:crypto";
import { createReadStream, copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
const work = resolve(import.meta.dirname, "../../../../tmp/screen-assistant-p4");
const model = join(work, "vision"),
  runtime = join(model, "runtime");
mkdirSync(runtime, { recursive: true });
async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
async function prepare(file, url, sha) {
  if (existsSync(file) && (await digest(file)) === sha) return;
  const temp = file + ".part";
  try {
    execFileSync("curl", [
      "-q",
      "-fLsS",
      "--proto",
      "=https",
      "--retry",
      "2",
      "--max-time",
      "1200",
      url,
      "-o",
      temp,
    ]);
    if ((await digest(temp)) !== sha) throw new Error("Unexpected artifact digest");
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}
const repo =
  "https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct-GGUF/resolve/52d6c8ffea26cc873ac5ad116f8631268d7eb503/";
for (const [file, sha] of Object.entries({
  "Qwen3VL-2B-Instruct-Q4_K_M.gguf": "089d75c52f4b7ffc56ba998ffc50aae89fcafc755f9e7208aacca281dca6c2ae",
  "mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf": "f9a68fabba69c3b81e153367b2c7521030b0fa8bb0de400c9599c8e6725f9c82",
}))
  await prepare(join(model, file), repo + file, sha);
const archive = join(work, "llama.tar.gz");
await prepare(
  archive,
  "https://github.com/ggml-org/llama.cpp/releases/download/b13689/llama-b13689-bin-macos-arm64.tar.gz",
  "f32c2a356a543af62a5b0ac607fed704271279d1dba05ce4650268f40adb0a19",
);
const bin = join(work, "llama-b13689");
rmSync(bin, { recursive: true, force: true });
mkdirSync(bin);
execFileSync("tar", ["-xzf", archive, "--strip-components=1", "-C", bin]);
for (const file of [
  "LICENSE",
  "llama-server",
  "libllama-server-impl.dylib",
  ...["ggml", "ggml-base", "ggml-blas", "ggml-cpu", "ggml-metal", "ggml-rpc", "llama", "llama-common", "mtmd"].map(
    (name) => "lib" + name + ".1.dylib",
  ),
]) {
  copyFileSync(join(bin, file), join(runtime, file));
}
for (const file of ["LICENSE-Apache-2.0", "NOTICE.md"])
  copyFileSync(join(import.meta.dirname, file), join(model, file));
