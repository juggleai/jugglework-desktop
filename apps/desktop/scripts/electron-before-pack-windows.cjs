const { buildMeetingWindowDisplayWindows } = require("./prepare-meeting-window-display-windows.cjs");

module.exports = function beforePack(context, buildHelper = buildMeetingWindowDisplayWindows) {
  if (context.electronPlatformName !== "win32") return;
  const { normalizeArch } = require("./electron-after-pack.cjs");
  const arch = normalizeArch(context.arch);
  // Newer 7za auto-selects ARM64 BCJ for ARM64 PE files. The bundled Nsis7z
  // silently drops those files. BCJ2 is a compression filter, not the app's architecture.
  if (arch === "arm64" && context.targets?.some(({ name }) => name === "nsis")) {
    process.env.ELECTRON_BUILDER_7Z_FILTER = "BCJ2";
  }
  buildHelper({ desktopRoot: context.packager.projectDir, arch });
};
