// Local Apple Silicon build. Keep the release signing hooks and resource checks.
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const config = require("yaml").parse(readFileSync(join(__dirname, "electron-builder.yml"), "utf8"));
const asr = "../../tmp/screen-assistant-asr";
config.appId = "com.juggleai.jugglework.p3";
config.productName = "JuggleWork P3";
config.protocols = [];
config.directories.output = "../../tmp/screen-assistant-p3/package";
config.mac.fileAssociations = [];
config.mac.target = ["dir"];
config.mac.extraResources.push(
  ...["sherpa-onnx-node", "sherpa-onnx-darwin-arm64"].map(name => ({
    from: asr + "/node_modules/" + name, to: "speech-zh/" + name,
    filter: ["*.js", "*.node", "*.dylib", "package.json", "README.md", "LICENSE*"],
  })),
  { from: asr + "/sherpa-onnx-paraformer-zh-small-2024-03-09", to: "speech-zh", filter: ["model.int8.onnx", "tokens.txt", "README.md"] },
);
module.exports = config;
