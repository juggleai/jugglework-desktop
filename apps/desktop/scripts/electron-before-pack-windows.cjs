const { buildMeetingWindowDisplayWindows } = require("./prepare-meeting-window-display-windows.cjs");

module.exports = function beforePack(context, buildHelper = buildMeetingWindowDisplayWindows) {
  if (context.electronPlatformName !== "win32") return;
  const { normalizeArch } = require("./electron-after-pack.cjs");
  buildHelper({ desktopRoot: context.packager.projectDir, arch: normalizeArch(context.arch) });
};
