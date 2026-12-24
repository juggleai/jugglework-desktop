import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { createRequire } from "node:module";

const root = resolve(import.meta.dirname, "../../../..");
const tmp = join(root, "tmp/screen-assistant-asr");
const native = join(root, "packages/handsfree/native/HandsFree");
if (process.platform !== "darwin") throw new Error("P0 requires macOS");
function run(cmd, args, cwd = root) {
  const result = spawnSync(cmd, args, { cwd, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
mkdirSync(tmp, { recursive: true });
const model = "sherpa-onnx-paraformer-zh-small-2024-03-09";
if (process.argv.includes("--setup")) {
  run("npm", ["install", "--prefix", ".", "--ignore-scripts", "--no-audit", "--no-fund", "sherpa-onnx-node@2.0.4"], tmp);
  run("curl", ["-fsSL", "--max-time", "180", "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/" + model + ".tar.bz2", "-o", "model.tar.bz2"], tmp);
  const checksum = createHash("sha256").update(readFileSync(join(tmp, "model.tar.bz2"))).digest("hex");
  if (checksum !== "da92b3db5218c5be53aad53e57d1b6e63e7fc98a0e054fbdd6dbe18e9c6b1450") throw new Error("Unexpected model archive");
  run("tar", ["-xjf", "model.tar.bz2"], tmp);
}
if (!existsSync(join(tmp, model, "model.int8.onnx"))) throw new Error("首次运行请添加 --setup，安装本地语音识别模型");
const p2 = process.argv.includes("--p2");
const p1 = p2 || process.argv.includes("--p1");
if (p1) run("node", [join(import.meta.dirname, "../prepare-computer-use-helper.mjs")]);
else run("swift", ["build", "--package-path", native, "--product", "HandsFreeComputerUse"]);
if (p1) {
  const work = join(root, "tmp/screen-assistant-p1");
  mkdirSync(work, { recursive: true });
  if (p2 && process.argv.includes("--verify")) {
    run("node", [join(import.meta.dirname, "../screen-assistant-p2/fixtures.mjs")]);
  } else if (process.argv.includes("--verify")) {
    const wav = join(work, "1_jackson_0.wav");
    if (!existsSync(wav)) run("curl", ["-fsSL", "--max-time", "30", "https://raw.githubusercontent.com/Jakobovski/free-spoken-digit-dataset/master/recordings/1_jackson_0.wav", "-o", wav]);
    if (createHash("sha256").update(readFileSync(wav)).digest("hex") !== "b3739400f793620875bb7849bfd8629dc6b2966ed6bda8276aa14178a612f13a") throw new Error("Unexpected speech fixture");
  }
  run("node", [join(import.meta.dirname, "../screen-assistant-p1/build.mjs")]);
} else if (process.argv.includes("--verify")) {
  const bundle = join(tmp, "WindowFixture.app/Contents");
  mkdirSync(join(bundle, "MacOS"), { recursive: true });
  run("swiftc", [join(import.meta.dirname, "native-fixture.swift"), "-o", join(bundle, "MacOS/Fixture")]);
  run("cp", [join(import.meta.dirname, "Fixture.plist"), join(bundle, "Info.plist")]);
}
const electron = createRequire(import.meta.url)("electron");
run(electron, [join(import.meta.dirname, p1 ? "../screen-assistant-p1/main.mjs" : "main.mjs"), ...process.argv.slice(2)], root);
