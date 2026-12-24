// Yue Tan, CC BY-SA, https://github.com/hugolpz/audio-cmn (existing HSK recordings).
// Keep source files and decoded PCM in ignored local test storage only.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";

const work = resolve(import.meta.dirname, "../../../../tmp/screen-assistant-p2");
mkdirSync(work, { recursive: true });
for (const [word, digest] of Object.entries({
  ...(process.argv.includes("--benchmark") ? {
    一: "ea4cb8a06fee90dbe37028bb9a09c5cdb206e4dc3de6bf406dc5241dc80cc1e4",
    二: "1559f192016e69827ca0ca6773ecbca4b13958699d2df9d4a49783d79e1d9631",
    三: "0bf9fefc5665b48045b7aeb4bb02d5993b2d6361787e41bd7eace60a04a7a78f",
    四: "87b2d0249291dc5b277f81c4b65895ddb19fec93fd054d1aca9818eede26035f",
    五: "aa7597e887e088639622ce63c9c3b8c6fe2f2d9c8ef06009ffe221b1be1b3c99",
    六: "7f58041cc359748c1349f3bde85c4be1e4d22216722449fa2ee84fc5c02153e1",
    九: "a1327a789814cf5f9eff3e9f3f1bd83c1d7b3846535acdf18bb53dc49662c8f7",
    减: "7e5ffffed0d507b40b8c8db33035e7192340f5eb29993a2612cb79426f52dcd1",
    乘: "bc0a86ad7e769b922b77935483e61e821d24576fdaa9795493d2762b6cc89a9a",
  } : {}),
  七: "a43c805248d7c8eb42bb2bfed5e03d6f61a802dd88bfd3848316d3d105759393",
  加: "9fba522357472061d2cac9f0ea6cea72e281a1bdb0031db3d8bf0d21371617ba",
  八: "465d8457becce43f9304d6cc4807b58c240d1f7465f2f3dd69737811159c8c53",
  等于: "fa1b816d2c1a2b440dc6f383f84a8a08784f1ca8a3cdf180b14e863f75b5ceec",
  输入: "9c1db045f42d01af27b102e8382d9de46afa59f0eb4670ce92b0c00a33c7eda4",
})) {
  const source = join(work, word + ".mp3");
  if (!existsSync(source)) execFileSync("curl", ["-fsSL", "--max-time", "30",
    "https://raw.githubusercontent.com/hugolpz/audio-cmn/master/64k/hsk/cmn-" + encodeURIComponent(word) + ".mp3", "-o", source]);
  if (createHash("sha256").update(readFileSync(source)).digest("hex") !== digest) throw new Error("Unexpected speech clip");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", source, "-ar", "16000", "-ac", "1", join(work, word + ".wav")]);
}
