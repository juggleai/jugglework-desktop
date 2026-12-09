import os from "node:os";
import path from "node:path";

export function resolveJuggleWorkServerConfigPath(env = process.env) {
  const override = String(env.JUGGLEWORK_SERVER_CONFIG ?? "").trim();
  if (override) return path.resolve(override);
  if (process.platform === "win32") {
    const appData = String(env.APPDATA ?? "").trim();
    const root = appData || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(root, "jugglework", "server.json");
  }
  const xdgConfigHome = String(env.XDG_CONFIG_HOME ?? "").trim();
  const root = xdgConfigHome || path.join(os.homedir(), ".config");
  return path.join(root, "jugglework", "server.json");
}

export function resolveDevModePaths(userDataPath, platform = process.platform) {
  const paths = platform === "win32" ? path.win32 : path.posix;
  const root = paths.join(userDataPath, "jugglework-dev-data");
  const home = paths.join(root, "home");
  return {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: paths.join(root, "xdg", "config"),
    XDG_DATA_HOME: paths.join(root, "xdg", "data"),
    XDG_CACHE_HOME: paths.join(root, "xdg", "cache"),
    XDG_STATE_HOME: paths.join(root, "xdg", "state"),
    OPENCODE_CONFIG_DIR: paths.join(root, "config", "opencode"),
    OPENCODE_TEST_HOME: home,
    // Windows uses APPDATA for the server registry and credential store.
    ...(platform === "win32" ? { APPDATA: paths.join(home, "AppData", "Roaming") } : {}),
  };
}
