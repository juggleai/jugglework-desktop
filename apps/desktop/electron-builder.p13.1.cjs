// Same pinned weights as P4. Keep user data and privacy permissions isolated.
const base = require("./electron-builder.p4.cjs");
module.exports = {
  ...base,
  appId: "com.juggleai.jugglework.p13.1",
  productName: "JuggleWork P13.1",
  directories: { ...base.directories, output: "../../tmp/screen-assistant-p13.1/package" },
  mac: {
    ...base.mac,
    extendInfo: {
      ...base.mac.extendInfo,
      NSScreenCaptureUsageDescription: "开启实时视觉或视觉任务后，P13.1 在本机读取所选窗口，回答问题并核对操作结果。",
      NSMicrophoneUsageDescription: "按住说话或开启连续对话后，用麦克风识别中文问题。可随时停止。",
    },
  },
};
