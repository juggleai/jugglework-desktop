// desktopPluginDevelopment alone is also present on packaged main windows.
// A local sample is only available inside an allowed workshop.
export function canUseLocalSample(devBuild: boolean, desktop: boolean, workshopAllowed: boolean, location?: Pick<Location, "protocol" | "hostname">) {
  return workshopAllowed && devBuild && desktop && !!location &&
    (location.protocol === "http:" || location.protocol === "https:") &&
    ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
}
