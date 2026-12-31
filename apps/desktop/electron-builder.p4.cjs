// Same isolated trial packaging as P3, with the local vision engine included.
const base = require("./electron-builder.p3.cjs");
module.exports = {
  ...base,
  appId: "com.juggleai.jugglework.p4",
  productName: "JuggleWork P4",
  directories: { ...base.directories, output: "../../tmp/screen-assistant-p4/package" },
  mac: {
    ...base.mac,
    extendInfo: { ...base.mac.extendInfo, NSScreenCaptureUsageDescription: "开启实时视觉后，JuggleWork P4 仅读取你选择的应用窗口，在本机识别画面和控件。" },
    extraResources: [...base.mac.extraResources, {
      from: "../../tmp/screen-assistant-p4/vision", to: "vision",
      filter: ["*.gguf", "*.md", "LICENSE*", "runtime/llama-server", "runtime/*.dylib", "runtime/LICENSE"],
    }],
  },
};
