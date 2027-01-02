// Same pinned weights as P4. Keep user data and privacy permissions isolated.
const base = require("./electron-builder.p4.cjs");
module.exports = {
  ...base,
  appId: "com.juggleai.jugglework.p16",
  extraMetadata: { main: "electron/screen-assistant/p16-launcher.mjs" },
  productName: "JuggleWork P16",
  directories: { ...base.directories, output: "../../tmp/screen-assistant-p16/package" },
  mac: {
    ...base.mac,
    extendInfo: {
      ...base.mac.extendInfo,
      NSScreenCaptureUsageDescription: "开启实时视觉或视觉任务后，P16 在本机读取所选窗口，回答问题并核对操作结果。",
      NSMicrophoneUsageDescription: "按住说话或开启连续对话后，本机识别中文指令，智能任务执行时仅响应停止口令。可随时停止。",
    },
  },
};
