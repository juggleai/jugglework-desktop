// The process launcher is the only authority that can select this mode. Keep
// both imports lazy: even evaluating the ordinary host starts legacy services.
const handoff = process.env.JUGGLEWORK_ISOLATED_SESSION_READ_HANDOFF;
const input = process.env.JUGGLEWORK_ISOLATED_SESSION_INPUT_HANDOFF;
if (process.env.JUGGLEWORK_DEV_OPENCODE_V2 === "1") {
  try {
    const { startDevV2 } = await import("./dev-v2-profile.mjs");
    await startDevV2();
  } catch {
    console.error("[dev-v2] Isolated development host unavailable");
    process.exit(1);
  }
} else if (process.env.JUGGLEWORK_V2_MAIN_WINDOW_PROFILE !== undefined) {
  try {
    if (handoff !== undefined || input !== undefined) throw new Error();
    // An env marker is not an authority. Only a trusted main-process launcher
    // can stage a lease factory before importing this entry.
    const { takeV2MainWindowLaunch, configureV2MainWindowProfile } = await import("./v2-main-window-launch.mjs");
    const { profileRoot, acquireRuntime } = takeV2MainWindowLaunch();
    const { createRequire } = await import("node:module");
    // Keep safeStorage lazy until the mock-keychain switch has been set.
    const electron = createRequire(import.meta.url)("electron");
    configureV2MainWindowProfile(electron.app, profileRoot);
    const { startV2MainWindowHost } = await import("./v2-main-window-host.mjs");
    // Do not await Electron readiness during entry evaluation.
    void startV2MainWindowHost(electron, acquireRuntime);
  } catch {
    console.error("[v2-main-window] Host runtime binding unavailable");
    process.exit(1);
  }
} else if (handoff === undefined && input === undefined) {
  await import("./main-legacy.mjs");
} else {
  delete process.env.JUGGLEWORK_ISOLATED_SESSION_READ_HANDOFF;
  delete process.env.JUGGLEWORK_ISOLATED_SESSION_INPUT_HANDOFF;
  const fail = () => {
    // Never print handoff contents or load the ordinary desktop on failure.
    console.error("[isolated-session-read] Startup failed");
    process.exit(1);
  };
  try {
    if (handoff !== undefined && input !== undefined) fail();
    const { startIsolatedSessionRead, startIsolatedSessionInput } = await import("./isolated-session-read.mjs");
    // Electron emits ready after loading this module; don't await window startup here.
    void (input === undefined ? startIsolatedSessionRead(handoff) : startIsolatedSessionInput(input)).catch(fail);
  } catch {
    fail();
  }
}
