import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { packagingEnvironment, runElectronBuilder } from "./package-electron.mjs";

describe("local Electron packaging", () => {
  it("uses the custom ad-hoc macOS signer when no release identity is configured", () => {
    assert.deepEqual(packagingEnvironment("darwin", { KEEP: "yes" }), {
      KEEP: "yes",
      CSC_NAME: "-",
      JUGGLEWORK_COMPUTER_USE_CODESIGN_IDENTITY: "-",
    });
    assert.equal(packagingEnvironment("darwin", { CSC_NAME: "Developer ID" }).CSC_NAME, "Developer ID");
    assert.equal(packagingEnvironment("linux", {}).CSC_NAME, undefined);
  });

  it("forwards arguments and the resolved identity to electron-builder", () => {
    let received;
    runElectronBuilder(["--", "--dir", "--arm64"], {
      platform: "darwin",
      environment: { KEEP: "yes" },
      spawn(command, args, options) {
        received = { command, args, options };
        return { status: 0 };
      },
    });
    assert.equal(received.command, "pnpm");
    assert.deepEqual(received.args, ["exec", "electron-builder", "--config", "electron-builder.yml", "--dir", "--arm64"]);
    assert.equal(received.options.env.CSC_NAME, "-");
    assert.equal(received.options.env.KEEP, "yes");
  });
});
