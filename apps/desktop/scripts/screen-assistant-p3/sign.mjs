// Local-only ad hoc signature. Never mark media as signed by the release team.
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import signer from "../electron-sign-macos.cjs";
import { verifyMediaTools } from "../../electron/mediaTools.mjs";
const app = resolve(process.argv[2]);
const id = execFileSync("plutil", ["-extract", "CFBundleIdentifier", "raw", join(app, "Contents/Info.plist")], {
  encoding: "utf8",
}).trim();
if (!["com.juggleai.jugglework.p3", "com.juggleai.jugglework.p4", "com.juggleai.jugglework.p5", "com.juggleai.jugglework.p6", "com.juggleai.jugglework.p7", "com.juggleai.jugglework.p8", "com.juggleai.jugglework.p9", "com.juggleai.jugglework.p10", "com.juggleai.jugglework.p11", "com.juggleai.jugglework.p12", "com.juggleai.jugglework.p13", "com.juggleai.jugglework.p13.1", "com.juggleai.jugglework.p16"].includes(id)) throw new Error("Expected local trial app");
const entitlements = resolve(import.meta.dirname, "../../build/entitlements.mac.plist");
await signer.signMacApplication(
  {
    app,
    platform: "darwin",
    identity: "-",
    identityValidation: false,
    gatekeeperAssess: false,
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    optionsForFile: () => ({ entitlements, hardenedRuntime: true, timestamp: "none" }),
    ignore: (path) => /\/Contents\/Resources\/(office-engine|mediaTools|helpers)(\/|$)/.test(path),
  },
  {
    signMediaTools(_, target) {
      const check = () => verifyMediaTools(join(app, "Contents/Resources/mediaTools"), target, { phase: "built" });
      check();
      return check;
    },
  },
);
execFileSync("codesign", ["--verify", "--strict", "--deep", app]);
