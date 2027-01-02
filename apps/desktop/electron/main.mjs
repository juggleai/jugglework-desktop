import { isSupportedFileWindowPath } from "../dist/runtime/file-window.js";
import { readWorkflowFile, resolveWorkflowResultFile, writeAtomicFile } from "./workflow-files.mjs";
import { createMeetingScreenPicker } from "./meeting-screen-picker.mjs";
import { CALENDAR_WINDOW_GESTURE, applyCalendarWindowGesture } from "./calendar-window-gestures.mjs";
import { createMeetingAnnotation } from "./meeting-annotation.mjs";
import { createMeetingWindowTracker } from "./meeting-window-tracker.mjs";
import { createWindowsAnnotationDev } from "./meeting-window-windows-dev.mjs";
import { createSemanticOverlayDev, semanticOverlayDevEnabled } from "./meeting-semantic-overlay-dev.mjs";
import { createMeetingSemanticAnnotation } from "./meeting-semantic-annotation.mjs";
import { createMeetingAnnotationRouter, reportMeetingWindowShareReady } from "./meeting-annotation-router.mjs";
import { createWhiteboardStore } from "./whiteboard-store.mjs";
import { createWhiteboardCommands } from "./whiteboard-ipc.mjs";
import { installMeetingDiagnostics } from "./meeting-diagnostics.mjs";
import { installMeetingCompactWindow } from "./meeting-compact-window.mjs";
import { createWindowDisplayLocator } from "./meeting-window-display.mjs";
import { installMainWindowRecovery } from "./main-window-recovery.mjs";
import { installRuntimeHealthMonitor } from "./runtime-health-monitor.mjs";
import { readMeetingConfig } from "./meeting-config.mjs";
import { meetingCollabAnnotationDevEnabled } from "./meeting-collab-dev.mjs";
import { createCloudDocsPanel } from './cloud-docs-panel.mjs';
import { createCloudDocAttachments } from "./cloud-doc-attachments.mjs";
import { createCloudDocsApi } from "./cloud-docs-api.mjs";
import { createNativeActionsApi } from "./native-actions-api.mjs";
import { createOllamaInstaller } from "./ollama-installer.mjs";
import "./socket-tos-compat.mjs";
import { createJuggleGameRuntime } from "./juggleGameRuntime.mjs";
import { renderPublicSpa } from "./web-clone-render.mjs";
import { observationAction, workspaceIdForRoot } from "./juggleGameHost.mjs";
import { createGameInitializer } from "./gameInitialize.mjs";
import { createStarterPicker } from "./gameStarter.mjs";
import { createToonFactoryRuntime } from "./toonFactoryRuntime.mjs";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import net from "node:net";
import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import {
  cp,
  mkdir,
  realpath,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { unzipSync } from "fflate";
import { fileURLToPath, pathToFileURL } from "node:url";

import { cacheSkillHubEntry, readSkillHubEntry } from "./skillhub-catalog.mjs";
import { configureFakeMediaForTests, createMeetingPermissionRequester, installMediaPermissionHandlers } from "./media-permissions.mjs";
import { resolveMacArchitectureDownloadUrl } from "./architecture-download.mjs";
import { registerMigrationIpc } from "./migration.mjs";
import { createRuntimeManager } from "./runtime.mjs";
import { decodeThreeDImage } from "./three-d-image.mjs";
import { createSoundConfirmation } from "./soundConfirmation.mjs";
import { createRuntimeIpcHandlers } from "./runtime-ipc.mjs";
import { registerUpdaterIpc } from "./updater.mjs";
import { createJoinableCleanup, waitForQuitCleanup } from "./quit-cleanup.mjs";
import {
  resolveComputerUseExecutable,
  checkComputerUsePermissions,
  getComputerUseMcpCommand,
  listRunningApps,
  openComputerUseSetupApp,
  requestMainAppScreenRecording,
} from "./computer-use.mjs";
import { createUiControlServer } from "./ui-control-server.mjs";
import {
  getJuggleWorkUiMcpCommand,
  getJuggleWorkUiMcpEnvironment,
  installBundledUiControlMcp,
} from "./ui-control-mcp.mjs";
import { installBundledSkillCollection } from "./bundled-jugglechat-skills.mjs";
import { createWebCloneInstallation, prepareWebCloneInstallation, readInstalledWebClone, WEB_CLONE_ID } from "./web-clone-install.mjs";
import { createJuggleChatSkillBridge } from "./jugglechat-skill-bridge.mjs";
import { startRouterServer, stopRouterServer } from "./router-server.mjs";
import { createApplicationMenu } from "./app-menu.mjs";
import { applyBrandAppName } from "./brand-app-name.mjs";
import { createOfficePanel } from "./office-panel.mjs";
import { createOfficeSelectionBridge } from "./office-selection-bridge.mjs";
import { createSystemFileOpening, systemOfficeFilePaths, secondInstanceOfficeFilePaths } from "./system-file-opening.mjs";
import { createFileWindows } from "./file-windows.mjs";
import { createFileWindowDesktopContext } from "./file-window-desktop-context.mjs";
import { createFileContextBootstrap } from "./file-context-bootstrap.mjs";
import { createFileEditor } from "./file-editor.mjs";
import { readFileWindowAppearance } from "./file-window-appearance.mjs";
import { createFileWindowDock } from "./file-window-dock.mjs";
import { saveArtifactFileCopy, resolveArtifactExternalSource } from "./artifact-file-operations.mjs";
import { createMainProcessFetch, mainProcessFetchBody, mainProcessFetchResponse, selectMainProcessFetch } from "./main-fetch.mjs";
import { createWorkspaceStore } from "./workspace-store.mjs";
import { createWorkspaceActivityWatcher } from "./workspace-activity-watcher.mjs";
import { readVision, createVisionSession } from "./screen-assistant/vision.mjs";
import { createTrial } from "./screen-assistant/trial.mjs";
import { createDesktopPet } from "./pet-window.mjs";
import { installCloseToHide, windowAllClosedAction } from "./window-close-behavior.mjs";
import { createRemoteControlSettingsStore } from "./remote-control-settings.mjs";
import { createOfficeResources } from "./office-resources.mjs";
import { createRemoteControlCredentialStore } from "./remote-control-credentials.mjs";
import { createRemoteControlCloudClient } from "./remote-control-cloud-client.mjs";
import { createRemoteControlOperationRegistry } from "./remote-control-operations.mjs";
import { createManagedRuntimeClient } from "./managed-runtime-client.mjs";
import { createSessionMutationCoordinator } from "./session-mutation-coordinator.mjs";
import { createRemoteControlMutationRegistrations } from "./remote-control-mutation-adapters.mjs";
import { createRemoteControlInteractionStore } from "./remote-control-interaction-store.mjs";
import { createRemoteControlReadRegistrations, createRemoteSessionRootVerifier } from "./remote-control-read-adapters.mjs";
import { createRemoteControlCommandJournal } from "./remote-control-command-journal.mjs";
import { createRemoteControlAgent, normalizeRemoteControlAgentContext } from "./remote-control-agent.mjs";
import { createRemoteControlE2EEKeyStore } from "./remote-control-e2ee.mjs";
import { createManagedRuntimeSseClient } from "./managed-runtime-sse-client.mjs";
import { createRemoteSessionEventBridge } from "./remote-session-event-bridge.mjs";
import { createRuntimeLifecycleFeedPump } from "./runtime-lifecycle-feed-pump.mjs";
import { createRemoteEventDiagnostics } from "./remote-event-diagnostics.mjs";
import { createRemoteControlNotificationController } from "./remote-control-notifications.mjs";
import {
  bindDesktopNotificationClick,
  createDesktopNotificationActionRelay,
  sanitizeDesktopNotificationAction,
} from "./desktop-notification-actions.mjs";
import { createRemoteControlSleepController, createRemoteControlPowerMonitorController } from "./remote-control-power.mjs";
import { createAppTrayIndicator } from "./app-tray.mjs";
import { createPlatformTrayIconImage } from "./tray-icon.mjs";
import { applyLaunchAtLogin as applyLaunchAtLoginSetting, shouldStartHidden } from "./launch-at-login.mjs";
import { createRemoteControlPendingPolicySynchronizer } from "./remote-control-pending-policy.mjs";
import { applyPersistedRemoteControlLocalEffects, reconcilePersistedRemoteControlSettings } from "./remote-control-settings-lifecycle.mjs";
import { createRemoteControlLifecycleManager } from "./remote-control-lifecycle-manager.mjs";
import {
  buildNukeManifest,
  executeNukeFreshStart,
  runPendingNukeCleanup,
} from "./nuke.mjs";
import {
  createConnectLinkReplayGuard,
  extractConnectExchange,
  resolveConnectExchangeUrl,
  verifyConnectLinkUrl,
} from "./connect-link.mjs";
import {
  applyDesktopBootstrapBrandIcon,
  persistConnectLinkBranding,
} from "./connect-link-branding.mjs";
import { resolveConnectLinkPublicKeys } from "./connect-link-keys.mjs";
import { openExternalUrl } from "./open-external.mjs";
import { fetchAgentContextDiagnosticsResponse } from "./agent-context-diagnostics-fetch.mjs";
import { openDevelopmentDevTools } from "./dev-tools.mjs";
import {
  applyWindowsTaskbarIcon,
  windowsBrandAppUserModelId,
  windowsBrandShortcutDetails,
  shouldRegisterWindowsShortcut,
  windowsBrandShortcutFileName,
  windowsInstalledShortcutFileName,
  windowsInstalledExecutablePath,
  windowsStockIcon,
  matchesWindowsStockShortcut,
  writeWindowsBrandShortcut,
  windowsIconFromNativeImage,
} from "./brand-icon-windows.mjs";
import { windowsTitleBarOptions, windowsTitleBarOverlay } from "./windows-titlebar.mjs";
import { canaryScheme, readHyperframesCanaryConfig, registerHyperframesCanary } from "./hyperframes-canary.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
// Electron 35 eagerly resolves every export in a named ESM import, including
// safeStorage. Loading through CommonJS keeps safeStorage lazy so isolated demo
// profiles do not show macOS's native keychain dialog before our switches run.
const {
  app,
  BrowserWindow,
  dialog,
  desktopCapturer,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net: electronNet,
  Notification: ElectronNotification,
  powerMonitor,
  powerSaveBlocker,
  protocol,
  screen,
  session,
  shell,
  systemPreferences,
  Tray,
} = require("electron");
const pty = require(["node", "pty"].join("-"));
const WebSocketClient = require("ws");
const nodeFetch = globalThis.fetch.bind(globalThis);
const mainProcessFetch = createMainProcessFetch({
  nodeFetch,
  electronFetch: (input, init) => electronNet.fetch(input, init),
});
const NATIVE_DEEP_LINK_EVENT = "jugglework:deep-link-native";
const REMOTE_CONTROL_POLICY_RECOVERY_EVENT = "jugglework:remote-control:policy-recovery";
const p16 = app.isPackaged && process.platform === "darwin" && path.basename(process.execPath) === "JuggleWork P16";
const p131 = app.isPackaged && process.platform === "darwin" && path.basename(process.execPath) === "JuggleWork P13.1";
const p13 = p16 || p131 || app.isPackaged && process.platform === "darwin" && path.basename(process.execPath) === "JuggleWork P13";
const p12 = app.isPackaged && process.platform === "darwin" && path.basename(process.execPath) === "JuggleWork P12";
const p11 = app.isPackaged && process.platform === "darwin" && path.basename(process.execPath) === "JuggleWork P11";
const p10 = app.isPackaged && process.platform === "darwin" && path.basename(process.execPath) === "JuggleWork P10";
const p9 = app.isPackaged && process.platform === "darwin" && path.basename(process.execPath) === "JuggleWork P9";
const p8 = app.isPackaged && process.platform === "darwin" && path.basename(process.execPath) === "JuggleWork P8";
// Ordinary builds require a locally packaged model, a rollout flag and user opt-in.
const integratedGuide = !p8 && app.isPackaged && process.platform === "darwin" && process.arch === "arm64" &&
  path.basename(process.execPath) === "JuggleWork" && process.env.JUGGLEWORK_LOCAL_GUIDE === "1" &&
  ["model.int8.onnx","tokens.txt","sherpa-onnx-node/package.json"].every(file => existsSync(path.join(process.resourcesPath,"speech-zh",file)));
const crossApp = p13 || p12 || p11 || p10 || p9 || p8 || app.isPackaged && process.platform === "darwin" && path.basename(process.execPath) === "JuggleWork P7";
const automaticCalculator = crossApp || app.isPackaged && process.platform === "darwin" && path.basename(process.execPath) === "JuggleWork P6";
const dialogueTrial = automaticCalculator || app.isPackaged && process.platform === "darwin" && path.basename(process.execPath) === "JuggleWork P5";
const visionTrial = dialogueTrial || app.isPackaged && process.platform === "darwin" && path.basename(process.execPath) === "JuggleWork P4";
const screenTrial = visionTrial || (app.isPackaged && process.platform === "darwin" && path.basename(process.execPath) === "JuggleWork P3");
const TAURI_APP_IDENTIFIER = "com.juggleai.jugglework";
const DEV_APP_IDENTIFIER = "com.juggleai.jugglework.dev";
const DESKTOP_PROTOCOL_SCHEME = "jugglework";
const isDevMode = process.env.JUGGLEWORK_DEV_MODE === "1";
let hyperFramesRenderer;
let hyperFramesLaunchAllowed = () => false;
async function initializeHyperFrames() {
  if (hyperframesCanaryConfig || (app.isPackaged ? !packagedWorkshop : !isDevMode)) return;
  const start = process.env.JUGGLEWORK_ELECTRON_START_URL;
  const launch = () => ({
    app, env: process.env, connected: process.connected, inspecting: Boolean(inspectorUrl()),
  });
  const eligible = () => start === process.env.JUGGLEWORK_ELECTRON_START_URL &&
    (app.isPackaged ? hyperFramesReleaseAllowed(launch()) : hyperFramesDevAllowed(launch()));
  if (!eligible()) {
    console.info('[HyperFrames] launch rejected', {connected: process.connected, inspecting: Boolean(inspectorUrl()), local: process.env.JUGGLEWORK_HYPERFRAMES_DEV_GENERATION === '1', debugOff: remoteDebugPort === 0});
    return;
  }
  let probing = !app.isPackaged;
  async function authorize() {
    const owner = mainWindow;
    // Only the source-free startup probe may use the bootstrap policy.
    const trusted = () => eligible() && !pluginMutation && !codeReviewContextWrites && owner === mainWindow &&
      (owner ? !owner.isDestroyed() && !owner.webContents.isDestroyed() && !owner.webContents.isDevToolsOpened() &&
        !owner.webContents.debugger.isAttached() && isTrustedCodeReviewAppUrl(owner.webContents.getURL()) : probing);
    if (!trusted() || (!probing && !(await getHyperFramesStatus()).verifiedInstalled)) return false;
    const policy = await fileWindowDesktopContext.read(owner);
    return Boolean(trusted() && policy && policy.allowBuiltInExtensions !== false && policy.allowManageExtensions !== false);
  }
  // Packaged builds verify the notarized helper lazily on first use, under the installed plugin policy.
  if (app.isPackaged) {
    const renderer = createSharedElectronRenderer({ resourcesPath: process.resourcesPath, version: app.getVersion(), authorize });
    hyperFramesRenderer = gateHyperFramesRenderer(renderer, authorize);
    hyperFramesLaunchAllowed = eligible;
    return;
  }
  const candidate = createDevSharedElectronRenderer({ launch, version: app.getVersion(), authorize });
  const ready = await candidate.preflight(AbortSignal.timeout(30000));
  probing = false;
  if (ready) {
    hyperFramesRenderer = gateHyperFramesRenderer(candidate, authorize);
    hyperFramesLaunchAllowed = eligible;
  }
  console.info('[HyperFrames] signed local renderer:', ready ? 'ready' : 'preflight failed');
}
const APP_NAME = screenTrial ? path.basename(process.execPath) :
  process.env.JUGGLEWORK_ELECTRON_APP_NAME?.trim() ||
  (isDevMode ? "JuggleWork - Dev" : "JuggleWork");
let currentDisplayAppName = APP_NAME;
const systemFiles = createSystemFileOpening({
  app,
  openFile: async (file) => {
    await ensureRuntimeBootstrap();
    await runtimeManager.ensureFileRuntime();
    await fileWindows.openLocal(file);
  },
  onError: (file, error) => dialog.showErrorBox(
    "无法打开文件",
    `${path.basename(file)}\n${error instanceof Error ? error.message : String(error)}`,
  ),
});
const startupOfficeFiles = systemOfficeFilePaths(process.argv, { packaged: app.isPackaged });
systemFiles.enqueue(startupOfficeFiles);
const APP_IDENTIFIER = p16 ? "com.juggleai.jugglework.p16" : p131 ? "com.juggleai.jugglework.p13.1" : p13 ? "com.juggleai.jugglework.p13" : p12 ? "com.juggleai.jugglework.p12" : p11 ? "com.juggleai.jugglework.p11" : p10 ? "com.juggleai.jugglework.p10" : p9 ? "com.juggleai.jugglework.p9" : p8 ? "com.juggleai.jugglework.p8" : crossApp ? "com.juggleai.jugglework.p7" : automaticCalculator ? "com.juggleai.jugglework.p6" : dialogueTrial ? "com.juggleai.jugglework.p5" : screenTrial ? (visionTrial ? "com.juggleai.jugglework.p4" : "com.juggleai.jugglework.p3") :
  process.env.JUGGLEWORK_ELECTRON_APP_IDENTIFIER?.trim() ||
  (isDevMode ? DEV_APP_IDENTIFIER : TAURI_APP_IDENTIFIER);
if (process.env.JUGGLEWORK_ELECTRON_USE_MOCK_KEYCHAIN === "1") {
  // Fresh, isolated development profiles otherwise trigger macOS's native
  // "Login" keychain prompt as soon as Chromium persists an authenticated
  // cookie. That modal blocks the entire Electron main loop and makes the demo
  // appear frozen. Production never sets this flag and continues to use the
  // system keychain normally.
  app.commandLine.appendSwitch("use-mock-keychain");
}
const DOCS_PAGE_URL = "https://juggle.im/docs";
const applicationMenu = createApplicationMenu({
  ...(isDevMode ? { restartDevelopmentApp: () => relaunchDesktopApp() } : {}),
  appName: APP_NAME,
  docsUrl: DOCS_PAGE_URL,
  getWindow: () => createMainWindow(),
});

const cloudDocsApi = createCloudDocsApi({ getWindow: () => mainWindow });
const nativeActionsApi = createNativeActionsApi({ getWindow: () => mainWindow });
const uiControlServer = createUiControlServer({
  cloudDocsRequest: (input) => cloudDocsApi.request(input),
  nativeActionsRequest: (input) => nativeActionsApi.request(input),
  appName: APP_NAME,
  appIdentifier: APP_IDENTIFIER,
  getWindow: () => createMainWindow(),
  prepareOfficeSave: (document) => officePanel.prepareSave(document),
  readOfficeSelection: (document) => officePanel.readSelection(document),
  readOfficeText: (document) => officePanel.readText(document),
  juggleGameRequest: (input) => juggleGameHostRequest(input),
});

// Terminal state is owned by the host, never by a mounted renderer view.

function defaultTerminalShell() {
  if (process.platform === "win32") return process.env.COMSPEC || "cmd.exe";
  return process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash");
}

import { TerminalManager, assertTerminalSender } from "./terminal-manager.mjs";
import { withWorkshopRelease, createDesktopPluginCatalog, OFFICIAL_DESKTOP_PLUGIN_CATALOG, OFFICIAL_DESKTOP_PLUGIN_CDN } from "./desktopPluginCatalog.mjs";
import { prepareToonFactoryInstallation, resolveInstalledToonFactory } from "./toonFactoryPlugin.mjs";
import { prepareHyperFramesRuntimeInstallation } from './hyperframesRuntimeInstaller.mjs';
import { gateHyperFramesRenderer, hyperFramesPluginId, prepareHyperFramesInstallation, readHyperFramesVerifiedState } from './hyperframesPlugin.mjs';
import { url as inspectorUrl } from 'node:inspector';
import { createSharedElectronRenderer, hyperFramesReleaseAllowed, createDevSharedElectronRenderer, hyperFramesDevAllowed } from './hyperframesRuntimeRenderer.mjs';
import { registerHyperframesStudio } from './hyperframesStudio.mjs';
import { prepareJuggleGameInstallation, resolveInstalledJuggleGame } from "./juggleGamePlugin.mjs";
import { prepareVideoWorkshopInstallation, readVideoWorkshopVerifiedState, videoWorkshopPluginId } from "./videoWorkshopPlugin.mjs";
import { juggleDesignPluginId, prepareJuggleDesignInstallation, readJuggleDesignVerifiedState } from "./juggleDesignPlugin.mjs";
import { createWorkshopSetEnabledHandler, isWorkshopId, workshopCapabilityAllowed,
  prepareWorkshopInstallation, readWorkshopVerifiedState } from "./juggle3DPlugin.mjs";
import { registerWorkshopScheme, serveWorkshopModules } from "./juggle3DProtocol.mjs";
import { browserPreviewScheme, createBrowserPanel } from "./browser-panel.mjs";
import { createJuggleGameToolRequest } from "./juggleGameService.mjs";
import { createGameAssetHost } from "./game-asset-host.mjs";
import { createDesktopPluginRegistry } from "./desktopPluginRegistry.mjs";
import { createDesktopPluginHost } from "./desktopPluginHost.mjs";
import { codeReviewPluginId, prepareFullCodeReviewInstallation } from "./codeReviewPlugin.mjs";
import { createCodeReviewWorkbenchHost } from "./codeReviewWorkbenchHost.mjs";
import { registerCodeReviewWorkbenchIPC } from "./codeReviewWorkbenchIPC.mjs";
import { DOMESTIC_DESKTOP_PLUGIN_CATALOG } from "./codeReviewAcceptanceCatalog.mjs";
import { devCatalogOptions, useMusicDevCatalog, useSoundDevCatalog } from "./desktopPluginDevCatalog.mjs";
import { createTerminalTargetResolver } from "./terminal-target-resolver.mjs";

// Production and development builds use separate JuggleWork identifiers so
// they can run alongside each other without sharing local state.
//
// Override via JUGGLEWORK_ELECTRON_USERDATA so dogfooders can isolate their
// Electron install from another local JuggleWork profile.
app.setName(APP_NAME);
app.setAppUserModelId(APP_IDENTIFIER);
if (!screenTrial && app.isPackaged && process.env.JUGGLEWORK_ELECTRON_DISABLE_PROTOCOL_REGISTRATION !== "1") {
  app.setAsDefaultProtocolClient(DESKTOP_PROTOCOL_SCHEME);
}
const userDataOverride = process.env.JUGGLEWORK_ELECTRON_USERDATA?.trim();
if (!screenTrial && userDataOverride) {
  app.setPath("userData", userDataOverride);
} else {
  app.setPath(
    "userData",
    path.join(app.getPath("appData"), APP_IDENTIFIER),
  );
}

const originalVoiceStore = process.env.JUGGLEWORK_ENV_STORE || path.join(os.homedir(), ".config/jugglework/env.json");
if (screenTrial) {
  const root = app.getPath("userData");
  for (const kind of ["CONFIG", "CACHE", "STATE", "DATA"]) {
    process.env["XDG_" + kind + "_HOME"] = path.join(root, "xdg", kind.toLowerCase());
  }
  process.env.OPENCODE_CONFIG_DIR = path.join(root, "opencode");
  process.env.JUGGLEWORK_ENV_STORE = path.join(root, "env.json");
  process.env.JUGGLEWORK_SERVER_CONFIG = path.join(root, "server.json");
}

const hyperframesCanaryConfig = readHyperframesCanaryConfig({ env: process.env, isPackaged: app.isPackaged, userData: app.getPath("userData") });
const packagedIndexPath = path.join(process.resourcesPath, "app-dist", "index.html");
registerWorkshopScheme(protocol, {
  browserPreviewScheme,
  canaryScheme: hyperframesCanaryConfig ? canaryScheme : undefined,
});
let invalidateWorkshopModules = (_id = undefined) => {};
let hyperframesCanary;
if (hyperframesCanaryConfig) {
  hyperframesCanary = registerHyperframesCanary({
    config: hyperframesCanaryConfig, appUrl: hyperframesCanaryConfig.devAppUrl ?? pathToFileURL(packagedIndexPath).href, getOwner: () => mainWindow, ipcMain,
    showSaveDialog: async owner => {
      const result = await dialog.showSaveDialog(owner, {
        title: "保存 Hyperframes Canary 参考视频", defaultPath: "hyperframes-canary.mp4",
        filters: [{ name: "MP4", extensions: ["mp4"] }],
      });
      return result.canceled ? undefined : result.filePath;
    },
  });
}

// Resolve and cache the app icon (reused for BrowserWindow + mac dock).
// Packaged builds ship icons via electron-builder config, but for `dev:electron`
// the Electron default icon is shown without this.
function resolveAppIconPath() {
  const candidates = [
    // Dev: match Tauri's separate dev icon so the dev app is visibly distinct.
    ...(isDevMode
      ? [
          path.resolve(__dirname, "../resources/icons/dev/icon.png"),
          path.resolve(__dirname, "../resources/icons/dev/128x128@2x.png"),
          path.resolve(__dirname, "../resources/icons/dev/icon-dev.icns"),
        ]
      : []),
    // Repo-relative path to the Electron resource icon set.
    path.resolve(__dirname, "../resources/icons/icon.png"),
    // Windows packages ship this separately from the icon embedded in the EXE.
    path.join(process.resourcesPath ?? "", "icons", "icon.png"),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

function normalizeRuntimeArch(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (["arm64", "aarch64", "arm64e"].includes(normalized)) return "arm64";
  if (["x64", "x86_64", "amd64"].includes(normalized)) return "x64";
  return normalized || "unknown";
}

function isMacRunningUnderRosetta() {
  if (process.platform !== "darwin" || process.arch !== "x64") return false;
  try {
    return execFileSync("/usr/sbin/sysctl", ["-in", "sysctl.proc_translated"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim() === "1";
  } catch {
    return false;
  }
}

function resolveSystemArch() {
  if (process.platform === "darwin" && isMacRunningUnderRosetta()) return "arm64";
  if (process.platform === "win32") {
    return normalizeRuntimeArch(
      process.env.PROCESSOR_ARCHITEW6432 || process.env.PROCESSOR_ARCHITECTURE || os.arch(),
    );
  }
  if (typeof os.machine === "function") return normalizeRuntimeArch(os.machine());
  return normalizeRuntimeArch(os.arch());
}

function archLabel(arch) {
  if (arch === "arm64") return "ARM";
  if (arch === "x64") return "Intel";
  return arch;
}

async function resolveCorrectArchitectureDownloadUrl(arch) {
  if (process.platform !== "darwin" || (arch !== "arm64" && arch !== "x64")) return null;
  try {
    return await resolveMacArchitectureDownloadUrl({ arch });
  } catch (error) {
    console.warn("[architecture] failed to resolve latest download URL", error);
    return null;
  }
}

async function resolveArchitectureInfo() {
  const appArch = normalizeRuntimeArch(process.arch);
  const systemArch = resolveSystemArch();
  const version = app.getVersion();
  const targetArch = systemArch === "arm64" || systemArch === "x64" ? systemArch : appArch;
  const architectureMismatch = appArch !== systemArch;
  // The manifest is only needed to offer a replacement build. Avoid delaying
  // every normal startup (and producing release-feed noise in source builds).
  const latestDownloadUrl = architectureMismatch
    ? await resolveCorrectArchitectureDownloadUrl(targetArch)
    : null;
  return {
    appArch,
    appArchLabel: archLabel(appArch),
    systemArch,
    systemArchLabel: archLabel(systemArch),
    mismatch: architectureMismatch,
    platform: process.platform === "win32" ? "windows" : process.platform,
    version,
    downloadUrl: latestDownloadUrl,
    releaseUrl: null,
  };
}

const APP_ICON_PATH = resolveAppIconPath();
const APP_ICON_IMAGE = APP_ICON_PATH ? nativeImage.createFromPath(APP_ICON_PATH) : null;
const BRAND_ICON_MAX_BYTES = 2 * 1024 * 1024;
const BRAND_ICON_FETCH_TIMEOUT_MS = 10_000;
// Keep this behavior aligned with the JuggleWork server so logo CDNs that
// expect a browser request behave the same at save time and apply time.
const BRAND_ICON_FETCH_USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
let brandIconApplySequence = 0;
let brandIconRuntimeState = { applied: false, sourceUrl: null, reason: null };

function brandIconCachePath() {
  return path.join(app.getPath("userData"), "brand-icon.png");
}

function brandIconSidecarPath() {
  return path.join(app.getPath("userData"), "brand-icon.json");
}

function brandIconWindowsPath() {
  return path.join(app.getPath("userData"), "brand-icon.ico");
}

function defaultWindowsIcon() {
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, "icons", "icon.ico")
    : path.resolve(__dirname, "../resources/icons/icon.ico");
  return windowsStockIcon({
    executable: windowsExecutablePath(),
    packaged: app.isPackaged,
    iconPath: !isDevMode && existsSync(iconPath) ? iconPath : null,
    loadIcon: (file) => nativeImage.createFromPath(file),
    fallback: APP_ICON_IMAGE,
  });
}

let cachedWindowsProgramsPath = null;
function windowsProgramsPath() {
  if (cachedWindowsProgramsPath) return cachedWindowsProgramsPath;
  const userProfile = app.getPath("userData").split(/[\\/]AppData[\\/]/i)[0];
  cachedWindowsProgramsPath = path.join(userProfile, "AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs");
  return cachedWindowsProgramsPath;
}

function windowsBrandShortcutPath() {
  return path.join(windowsProgramsPath(), windowsBrandShortcutFileName(currentDisplayAppName));
}

function windowsInstalledShortcutPath() {
  return path.join(windowsProgramsPath(), windowsInstalledShortcutFileName(APP_NAME));
}

function windowsBrandShortcutMarkerPath() {
  return path.join(app.getPath("userData"), "windows-brand-shortcut.txt");
}

function windowsExecutablePath() {
  return windowsInstalledExecutablePath({
    packaged: app.isPackaged,
    execPath: app.getPath("exe"),
    resourcesPath: process.resourcesPath,
    shortcutPath: windowsBrandShortcutPath(),
  });
}

async function readWindowsBrandShortcutMarker() {
  return (await readFile(windowsBrandShortcutMarkerPath(), "utf8").catch(() => "")).trim();
}

function repairWindowsShortcutTarget(shortcutPath, details) {
  const payload = Buffer.from(JSON.stringify({ shortcutPath, ...details }), "utf8").toString("base64");
  const script = [
    `$value = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')) | ConvertFrom-Json`,
    "$shell = New-Object -ComObject WScript.Shell",
    "$link = $shell.CreateShortcut($value.shortcutPath)",
    "$link.TargetPath = $value.target",
    "$link.WorkingDirectory = $value.cwd",
    "$link.Description = $value.description",
    "$link.IconLocation = \"$($value.icon),$($value.iconIndex)\"",
    "$link.Save()",
  ].join("\n");
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
    windowsHide: true,
  });
}

async function registerWindowsBrandShortcut(appId, appIconPath) {
  // A development profile can receive the production display name and a legacy
  // marker pointing to the installed shortcut. Never write or remove it from dev.
  if (!shouldRegisterWindowsShortcut(process.platform, app.isPackaged, isDevMode)) return null;
  const shortcutPath = windowsBrandShortcutPath();
  // Explorer indexes every .lnk under Programs, including abandoned staging files.
  const shortcutTempPath = path.join(app.getPath("userData"), `shortcut-${randomUUID()}.lnk`);
  await mkdir(path.dirname(shortcutPath), { recursive: true });
  const details = windowsBrandShortcutDetails({
    target: windowsExecutablePath(),
    appId,
    appIconPath,
    appName: currentDisplayAppName,
  });
  let reuse = false;
  if (appId === APP_IDENTIFIER && appIconPath === details.target && existsSync(shortcutPath)) {
    try {
      reuse = matchesWindowsStockShortcut(shell.readShortcutLink(shortcutPath), details);
    } catch {
      // Replace unreadable shortcuts using the same path as legacy icons.
    }
  }
  if (!reuse) {
    // Stage the replacement first so a failed write cannot remove the old shortcut.
    try {
      const written = writeWindowsBrandShortcut(shell, shortcutTempPath, details, false);
      if (!written) throw new Error(`Windows rejected the organization shortcut: ${shortcutPath}`);
      await rename(shortcutTempPath, shortcutPath);
    } finally {
      await rm(shortcutTempPath, { force: true });
    }
    if (shell.readShortcutLink(shortcutPath).target !== details.target) {
      repairWindowsShortcutTarget(shortcutPath, details);
    }
  }
  const previousShortcutPath = await readWindowsBrandShortcutMarker();
  if (previousShortcutPath && previousShortcutPath !== shortcutPath) {
    await rm(previousShortcutPath, { force: true });
  }
  if (windowsInstalledShortcutPath() !== shortcutPath) {
    await rm(windowsInstalledShortcutPath(), { force: true });
  }
  await writeFile(windowsBrandShortcutMarkerPath(), shortcutPath, "utf8");
  return shortcutPath;
}

async function removeWindowsBrandShortcut() {
  // Match registration: a development profile must not touch the installed shortcut.
  if (!shouldRegisterWindowsShortcut(process.platform, app.isPackaged, isDevMode)) return;
  const shortcutPath = await readWindowsBrandShortcutMarker();
  if (shortcutPath) await rm(shortcutPath, { force: true });
  await rm(windowsBrandShortcutMarkerPath(), { force: true });
}

function resolveBrandIconImage() {
  try {
    const cachePath = brandIconCachePath();
    if (!existsSync(cachePath)) return null;
    const image = nativeImage.createFromPath(cachePath);
    return image && !image.isEmpty() ? image : null;
  } catch {
    return null;
  }
}

function brandIconFailure(reason, error) {
  const detail = error instanceof Error ? error.message : String(error ?? "");
  console.warn(`[brand-icon] ${reason}${detail ? `: ${detail}` : ""}`);
  return { ok: false, reason };
}

function recordBrandIconResult(result, sourceUrl) {
  if (result.ok) {
    brandIconRuntimeState = {
      applied: typeof sourceUrl === "string",
      sourceUrl: typeof sourceUrl === "string" ? sourceUrl : null,
      reason: null,
    };
  } else {
    brandIconRuntimeState = { ...brandIconRuntimeState, reason: result.reason ?? "apply-failed" };
  }
  return result;
}

async function applyAppIconImage(image, { taskbarIconPath = null, taskbarAppId = APP_IDENTIFIER } = {}) {
  if (!image || image.isEmpty()) return brandIconFailure("invalid-image");
  try {
    if (process.platform === "darwin") {
      if (!app.dock) return brandIconFailure("dock-unavailable");
      app.dock.setIcon(image);
      return { ok: true };
    }

    if (process.platform === "win32") {
      if (!taskbarIconPath || !existsSync(taskbarIconPath)) {
        return brandIconFailure("taskbar-icon-missing");
      }
      if (!mainWindow) return { ok: true };
      await applyWindowsTaskbarIcon(mainWindow, {
        image,
        appId: taskbarAppId,
        appIconPath: taskbarIconPath,
        relaunchCommand: `"${windowsExecutablePath()}"`,
        relaunchDisplayName: currentDisplayAppName,
      });
    } else {
      if (!mainWindow) return brandIconFailure("window-unavailable");
      mainWindow.setIcon(image);
    }
    return { ok: true };
  } catch (error) {
    return brandIconFailure("os-apply-failed", error);
  }
}

async function applyDefaultAppIconImage(expectedSequence = null) {
  let image = APP_ICON_IMAGE;
  let taskbarIconPath = null;
  if (process.platform === "win32") {
    try {
      app.setAppUserModelId(APP_IDENTIFIER);
    } catch (error) {
      return brandIconFailure("os-apply-failed", error);
    }
    const stock = defaultWindowsIcon();
    image = stock.image;
    taskbarIconPath = stock.appIconPath;
    if (!image || image.isEmpty()) {
      try {
        image = await app.getFileIcon(taskbarIconPath, { size: "large" });
      } catch (error) {
        return brandIconFailure("stock-icon-unavailable", error);
      }
    }
  }
  if (!image || image.isEmpty()) {
    // Preserve the pre-existing no-op fallback on platforms whose packaged
    // application icon is managed entirely by the bundle.
    return process.platform === "win32" ? brandIconFailure("stock-icon-unavailable") : { ok: true };
  }
  if (process.platform === "win32" && taskbarIconPath) {
    try {
      await registerWindowsBrandShortcut(APP_IDENTIFIER, taskbarIconPath);
    } catch (error) {
      return brandIconFailure("shortcut-write-failed", error);
    }
  }
  if (expectedSequence !== null && expectedSequence !== brandIconApplySequence) {
    return { ok: false, reason: "stale" };
  }
  return applyAppIconImage(image, {
    taskbarIconPath,
    taskbarAppId: APP_IDENTIFIER,
  });
}

async function focusMainWindowFromNotification(href) {
  const win = mainWindow;
  if (!win) return;
  if (win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  if (process.platform === "win32") win.setSkipTaskbar(false);
  win.show();
  win.focus();
  flushPendingDeepLinks();
  const internalHref = typeof href === "string" && href.startsWith("/") && !href.startsWith("//") ? href : "";
  if (internalHref && !win.webContents.isDestroyed()) {
    // TIPS: 通知只允许跳转应用内 HashRouter 路径，禁止把任意 URL 注入渲染进程。
    await win.webContents.executeJavaScript(`window.location.hash = ${JSON.stringify(`#${internalHref}`)}`);
  }
}

/**
 * @param {unknown} input
 * @returns {import("@jugglework/types/desktop-ipc").DesktopNotificationResult}
 */
function showDesktopNotification(input) {
  if (!ElectronNotification.isSupported()) {
    return { ok: false, reason: "notifications unsupported" };
  }

  const record = input && typeof input === "object" ? input : {};
  const title = String(Reflect.get(record, "title") ?? "").trim();
  if (!title) {
    return { ok: false, reason: "missing title" };
  }

  const body = String(Reflect.get(record, "body") ?? "").trim();
  const action = sanitizeDesktopNotificationAction(Reflect.get(record, "action"));
  const icon = resolveBrandIconImage() ?? APP_ICON_IMAGE;
  const options = {
    title,
    ...(body ? { body } : {}),
    ...(Reflect.get(record, "silent") === true ? { silent: true } : {}),
    ...(icon && !icon.isEmpty() ? { icon } : {}),
  };

  try {
    const notification = new ElectronNotification(options);
    bindDesktopNotificationClick(notification, {
      action,
      relay: desktopNotificationActionRelay,
      focus: focusMainWindowFromNotification,
      href: Reflect.get(record, "href"),
      onFocusError: error => {
        console.warn("[desktop-notification] failed to focus main window", error);
      },
    });
    notification.show();
    return { ok: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "failed to show notification";
    return { ok: false, reason };
  }
}

async function readBrandIconSidecar() {
  try {
    const parsed = JSON.parse(await readFile(brandIconSidecarPath(), "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

async function clearBrandIconCache() {
  await Promise.all([
    rm(brandIconCachePath(), { force: true }),
    rm(brandIconSidecarPath(), { force: true }),
    rm(brandIconWindowsPath(), { force: true }),
  ]);
}

function normalizeBrandIconSourceUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

async function fetchBrandIconBuffer(sourceUrl) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), BRAND_ICON_FETCH_TIMEOUT_MS);
  try {
    const response = await electronNet.fetch(sourceUrl, {
      signal: controller.signal,
      credentials: "omit",
      cache: "no-store",
      headers: {
        "user-agent": BRAND_ICON_FETCH_USER_AGENT,
        accept: "image/*,*/*",
      },
    });
    if (!response.ok) return { ok: false, reason: "http-status" };

    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (Number.isFinite(contentLength) && contentLength > BRAND_ICON_MAX_BYTES) {
      return { ok: false, reason: "too-large" };
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > BRAND_ICON_MAX_BYTES) {
      return { ok: false, reason: "too-large" };
    }
    return { ok: true, buffer };
  } catch (error) {
    return { ok: false, reason: error?.name === "AbortError" ? "timeout" : "fetch-failed" };
  } finally {
    clearTimeout(timeout);
  }
}

function brandIconImageRejectionReason(image) {
  if (!image || image.isEmpty()) return "invalid-image";
  const size = image.getSize();
  if (size.width < 64 || size.height < 64) return "too-small";
  const aspectRatio = size.width / size.height;
  if (aspectRatio < 1 / 1.5 || aspectRatio > 1.5) return "invalid-aspect";
  return null;
}

async function writeBrandIconCache(image, sourceUrl) {
  const cachePath = brandIconCachePath();
  const sidecarPath = brandIconSidecarPath();
  const windowsPath = brandIconWindowsPath();
  const suffix = `${process.pid}-${Date.now()}`;
  const cacheTempPath = `${cachePath}.${suffix}.tmp`;
  const sidecarTempPath = `${sidecarPath}.${suffix}.tmp`;
  const windowsTempPath = `${windowsPath}.${suffix}.tmp`;
  const windowsIcon = process.platform === "win32" ? windowsIconFromNativeImage(image) : null;
  try {
    await mkdir(path.dirname(cachePath), { recursive: true });
    await writeFile(cacheTempPath, image.toPNG());
    if (windowsIcon) await writeFile(windowsTempPath, windowsIcon);
    await writeFile(sidecarTempPath, JSON.stringify({
      sourceUrl,
      appliedAt: new Date().toISOString(),
      appVersion: app.getVersion(),
    }, null, 2), "utf8");
    await rename(cacheTempPath, cachePath);
    if (windowsIcon) await rename(windowsTempPath, windowsPath);
    await rename(sidecarTempPath, sidecarPath);
  } catch (error) {
    await Promise.all([
      rm(cacheTempPath, { force: true }),
      rm(sidecarTempPath, { force: true }),
      rm(windowsTempPath, { force: true }),
    ]).catch(() => undefined);
    throw error;
  }
}

async function writeWindowsIconFile(image, destination) {
  const tempPath = `${destination}.${process.pid}-${Date.now()}.tmp`;
  try {
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(tempPath, windowsIconFromNativeImage(image));
    await rename(tempPath, destination);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function ensureWindowsBrandIcon(image) {
  if (process.platform !== "win32") return null;
  const windowsPath = brandIconWindowsPath();
  if (!existsSync(windowsPath)) await writeWindowsIconFile(image, windowsPath);
  return windowsPath;
}

async function registerWindowsDisplayShortcut() {
  if (process.platform !== "win32") return;
  const sidecar = await readBrandIconSidecar();
  const sourceUrl = typeof sidecar?.sourceUrl === "string" ? sidecar.sourceUrl : null;
  const brandedImage = sourceUrl ? resolveBrandIconImage() : null;
  if (brandedImage && sourceUrl) {
    const iconPath = await ensureWindowsBrandIcon(brandedImage);
    await registerWindowsBrandShortcut(windowsBrandAppUserModelId(APP_IDENTIFIER, sourceUrl), iconPath);
    return;
  }
  await registerWindowsBrandShortcut(APP_IDENTIFIER, defaultWindowsIcon().appIconPath);
}

async function applyCachedBrandIcon(image, sourceUrl, expectedSequence = null) {
  let taskbarIconPath = null;
  let taskbarAppId = APP_IDENTIFIER;
  try {
    taskbarIconPath = await ensureWindowsBrandIcon(image);
    if (process.platform === "win32") {
      taskbarAppId = windowsBrandAppUserModelId(APP_IDENTIFIER, sourceUrl);
      await registerWindowsBrandShortcut(taskbarAppId, taskbarIconPath);
      app.setAppUserModelId(taskbarAppId);
    }
  } catch (error) {
    if (expectedSequence !== null && expectedSequence !== brandIconApplySequence) {
      return { ok: false, reason: "stale" };
    }
    return recordBrandIconResult(brandIconFailure("write-failed", error), sourceUrl);
  }
  if (expectedSequence !== null && expectedSequence !== brandIconApplySequence) {
    return { ok: false, reason: "stale" };
  }
  return recordBrandIconResult(await applyAppIconImage(image, {
    taskbarIconPath,
    taskbarAppId,
  }), sourceUrl);
}

async function applyBrandIconUrl(value) {
  const sequence = ++brandIconApplySequence;
  if (value === null) {
    const result = await applyDefaultAppIconImage(sequence);
    if (result.reason === "stale") return result;
    const applied = recordBrandIconResult(result, null);
    if (!applied.ok) return applied;
    try {
      await clearBrandIconCache();
      return applied;
    } catch (error) {
      return recordBrandIconResult(brandIconFailure("clear-failed", error), null);
    }
  }

  const sourceUrl = normalizeBrandIconSourceUrl(value);
  if (!sourceUrl) return recordBrandIconResult(brandIconFailure("invalid-url"), null);

  const sidecar = await readBrandIconSidecar();
  const cachedImage = resolveBrandIconImage();
  if (sidecar?.sourceUrl === sourceUrl && cachedImage) {
    return applyCachedBrandIcon(cachedImage, sourceUrl, sequence);
  }

  const fetched = await fetchBrandIconBuffer(sourceUrl);
  if (sequence !== brandIconApplySequence) return { ok: false, reason: "stale" };
  if (!fetched.ok) return recordBrandIconResult(brandIconFailure(fetched.reason), sourceUrl);

  const image = nativeImage.createFromBuffer(fetched.buffer);
  const rejectionReason = brandIconImageRejectionReason(image);
  if (rejectionReason) return recordBrandIconResult(brandIconFailure(rejectionReason), sourceUrl);

  try {
    await writeBrandIconCache(image, sourceUrl);
  } catch (error) {
    if (sequence !== brandIconApplySequence) return { ok: false, reason: "stale" };
    return recordBrandIconResult(brandIconFailure("write-failed", error), sourceUrl);
  }
  if (sequence !== brandIconApplySequence) {
    const latestSidecar = await readBrandIconSidecar();
    if (latestSidecar?.sourceUrl === sourceUrl) {
      await clearBrandIconCache().catch(() => undefined);
    }
    return { ok: false, reason: "stale" };
  }
  return applyCachedBrandIcon(image, sourceUrl, sequence);
}

async function getBrandIconState() {
  return { ...brandIconRuntimeState };
}

const INITIAL_APP_ICON_IMAGE = resolveBrandIconImage() ?? APP_ICON_IMAGE;
if (process.platform === "darwin" && INITIAL_APP_ICON_IMAGE && !INITIAL_APP_ICON_IMAGE.isEmpty() && app.dock) {
  app.dock.setIcon(INITIAL_APP_ICON_IMAGE);
}

// Expose Chrome DevTools Protocol so the opencode-chrome-devtools plugin can
// drive the built-in browser panel.  Use JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT to
// pin a specific port; otherwise probe for a free one starting at 9223.
// Must resolve before app.commandLine.appendSwitch (before `ready`).
function probePort(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.listen({ port, host: "127.0.0.1" }, () => {
      srv.close(() => resolve(true));
    });
  });
}

async function findFreeCdpPort(candidates) {
  for (const port of candidates) {
    if (await probePort(port)) return port;
  }
  return 0;
}

const explicitCdpPort = Number.parseInt(
  process.env.JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT?.trim() ?? "",
  10,
);
const packagedWorkshop = app.isPackaged && process.platform === "darwin" && process.arch === "arm64" &&
  existsSync(path.join(process.resourcesPath, "../Frameworks/HyperFrames.app/Contents/MacOS/HyperFrames"));
const remoteDebugPort = (packagedWorkshop && !(explicitCdpPort > 0)) || (!app.isPackaged && explicitCdpPort === 0) ? 0 : Number.isFinite(explicitCdpPort) && explicitCdpPort > 0
  ? explicitCdpPort
  : await findFreeCdpPort([9223, 9224, 9225, 9226, 9227]);
if (remoteDebugPort > 0) {
  app.commandLine.appendSwitch("remote-debugging-port", String(remoteDebugPort));
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
}
// Make the resolved port available to the embedded server so it flows into
// agent instructions via ensureJuggleWorkAgent → resolveAgentTemplate.
process.env.JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT = String(remoteDebugPort);
process.env.JUGGLEWORK_WORKFLOW_ROOT = path.join(app.getPath("documents"), "JuggleWork", "Workflows");
process.env.JUGGLEWORK_AUTOMATION_ROOT = path.join(app.getPath("documents"), "JuggleWork", "Automations");

// Apply extra Chromium flags from ELECTRON_EXTRA_LAUNCH_ARGS.
// Used in headless/Daytona environments to pass e.g. --disable-gpu.
const extraLaunchArgs = (process.env.ELECTRON_EXTRA_LAUNCH_ARGS ?? "").trim();
if (extraLaunchArgs) {
  for (const arg of extraLaunchArgs.split(/\s+/)) {
    const cleaned = arg.replace(/^--/, "");
    if (!cleaned) continue;
    const eqIdx = cleaned.indexOf("=");
    if (eqIdx > 0) {
      app.commandLine.appendSwitch(cleaned.slice(0, eqIdx), cleaned.slice(eqIdx + 1));
    } else {
      app.commandLine.appendSwitch(cleaned);
    }
  }
}
configureFakeMediaForTests(app, envFlagEnabled("JUGGLEWORK_ELECTRON_FAKE_MEDIA"));
const DEFAULT_DEN_BASE_URL = "https://work.jugglework.cn";
const DEFAULT_LOCAL_BASE_URL = "http://127.0.0.1:4096";
const FORCE_DESKTOP_REQUIRE_SIGNIN = envFlagEnabled("JUGGLEWORK_FORCE_SIGNIN");
const DEFAULT_DESKTOP_REQUIRE_SIGNIN = FORCE_DESKTOP_REQUIRE_SIGNIN;

function envFlagEnabled(name) {
  const value = process.env[name]?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

const IDLE_ENGINE_INFO = Object.freeze({
  running: false,
  runtime: "direct",
  managedByServer: false,
  baseUrl: null,
  projectDir: null,
  hostname: null,
  port: null,
  opencodeUsername: null,
  opencodePassword: null,
  opencodeBinPath: null,
  opencodeBinSource: null,
  pid: null,
  lastStdout: null,
  lastStderr: null,
});

const IDLE_JUGGLEWORK_SERVER_INFO = Object.freeze({
  running: false,
  remoteAccessEnabled: false,
  host: null,
  port: null,
  baseUrl: null,
  connectUrl: null,
  mdnsUrl: null,
  lanUrl: null,
  clientToken: null,
  ownerToken: null,
  hostToken: null,
  managedOpencodeBinPath: null,
  managedOpencodeBinSource: null,
  pid: null,
  lastStdout: null,
  lastStderr: null,
});

const IDLE_ROUTER_INFO = Object.freeze({
  running: false,
  version: null,
  workspacePath: null,
  opencodeUrl: null,
  healthPort: null,
  pid: null,
  lastStdout: null,
  lastStderr: null,
});

let windowsPrincipal=null,windowsPolicyBlocked=true,windowsPolicyGeneration=0,windowsPersistent=false;
function invalidateWindowsPolicy(){
  windowsPolicyBlocked=true;windowsPrincipal=null;windowsPersistent=false;
  void windowsBroker?.then(b=>b.revoke('POLICY_CHANGED'),()=>{});
}
let mainWindow = null;
let windowsBroker;
let windowsPane;
const desktopUseFlag=()=>path.join(app.getPath('userData'),'windows-computer-use.enabled');
let desktopUseEnabled=process.platform==='win32'&&existsSync(desktopUseFlag());
function desktopUseStatus(){
  const blocked=windowsPolicyBlocked||process.env.JW_CUA_DISABLED==='1';
  return {enabled:desktopUseEnabled,blocked,available:desktopUseEnabled&&!blocked&&!pluginMutation};
}
if(process.platform==='win32')ipcMain.on('jugglework:cua-pane-lost',(event,id)=>{
  if(!id||id!==windowsPane||event.sender!==mainWindow?.webContents||event.senderFrame!==event.sender.mainFrame)return;
  windowsPane=undefined;
  void windowsBroker?.then(b=>b.cancelChat(),()=>{});
});
const windowsPipe = '\\\\.\\pipe\\jugglework-cua-desktopv2';
function assertWindowsControlOwner(event) {
  const owner = event.sender;
  const frame = event.senderFrame;
  if (process.platform !== "win32" || !mainWindow || mainWindow.isDestroyed() ||
      owner.isDestroyed() || owner !== mainWindow.webContents || !frame ||
      frame !== owner.mainFrame || !isTrustedCodeReviewAppUrl(frame.url)) {
    throw new Error("仅限本地主窗口");
  }
}

async function getWindowsBroker(event) {
  assertWindowsControlOwner(event);
  if (windowsBroker) return windowsBroker;
  const { createWindowsBroker } = await import("./windows-computer-use.mjs");
  const { createWindowsTrust } = await import("./windows-trust.mjs");
  const { chatRuntime,localChatScope } = await import("./windows-chat-runtime.mjs");
  const { windowsAccess } = await import('./windows-use-policy.mjs');
  const { createControlBar } = await import("./windows-control-bar.mjs");
  // Navigation, window teardown or a concurrent connection can occur during import.
  assertWindowsControlOwner(event);
  if (!windowsBroker) {
    const owner = event.sender;
    const root = app.isPackaged ? path.join(process.resourcesPath,'handsfree') : path.resolve(__dirname,'../../../packages/handsfree');
    const access=()=>windowsAccess({principal:windowsPrincipal,desktopEnabled:desktopUseEnabled,
      blocked:windowsPolicyBlocked||pluginMutation,
      ownerValid:!owner.isDestroyed()&&owner===mainWindow?.webContents&&isTrustedCodeReviewAppUrl(owner.getURL())});
    const broker = createWindowsBroker(root,async()=>{
      if(owner.isDestroyed() || owner!==mainWindow?.webContents || !isTrustedCodeReviewAppUrl(owner.getURL())) return null;
      const state=await workspaceStore.readWorkspaceState();
      return state.workspaces.find(w=>w.id===state.activeId && w.workspaceType==='local')?.id;
    },app.isPackaged ? path.join(root,'node.exe') : 'node',Date.now,require("electron").globalShortcut,undefined,{
      paneActive:id=>!!id&&windowsPane===id,
      desktopScope:async request=>{
        const state=await workspaceStore.readWorkspaceState();
        if(['chat-policy','chat-revoke'].includes(request.action)){
          const selected=state.workspaces.find(w=>w.id===state.activeId);
          return selected?.workspaceType==='local'&&!selected.hidden&&selected.path?.trim()?selected.id:'@desktop';
        }
        return localChatScope(state,request);
      },
      connection:async(id,sessionId)=>{
        const state=await workspaceStore.readWorkspaceState();
        if(!windowsPane||!access().available||localChatScope(state,{workspaceId:id,sessionId})!==id)throw Error('CHAT_RUNTIME_UNAVAILABLE');
        const pane=windowsPane;
        if(id==='@desktop')return JSON.stringify([owner.id,pane,sessionId,state.activeId]);
        const ws=state.workspaces.find(w=>w.id===id);
        return JSON.stringify([pane,await chatRuntime({engine:await runtimeManager.engineInfo(),directory:ws.path,sessionId})]);
      },
      access,context:()=>({...access(),
        principal:windowsPrincipal,persistence:process.env.JW_CUA_REMEMBER==='1'&&windowsPersistent&&require('electron').safeStorage.isEncryptionAvailable()}),
      bar:options=>createControlBar({BrowserWindow,screen,...options}),
      trust:createWindowsTrust({dir:app.getPath('userData'),safeStorage:require('electron').safeStorage}),
    });
    const clearBroker=()=>{
      if(windowsBroker===pending)windowsBroker=undefined;
      broker.server.close();
      owner.off('destroyed',clearBroker);
      owner.off('did-start-navigation',onNavigate);
      powerMonitor.off('lock-screen',broker.revoke); powerMonitor.off('suspend',broker.revoke);
    };
    const onNavigate=(_event,_url,inPlace,mainFrame)=>{
      if(!inPlace){
        if(mainFrame){windowsPolicyGeneration++;invalidateWindowsPolicy();}
        broker.revoke();
      }
    };
    // Chat dispatches directly to the native host. Only diagnostics need a pipe.
    const pending=process.env.JW_CUA_LEGACY==='1'?broker.start(windowsPipe,clearBroker):Promise.resolve(broker);
    windowsBroker=pending;
    powerMonitor.on('lock-screen',broker.revoke);
    powerMonitor.on('suspend',broker.revoke);
    owner.on('did-start-navigation',onNavigate);
    owner.once('destroyed',clearBroker);
  }
  return windowsBroker;
}
let meetingWindow = null;
const requestMeetingPermission = createMeetingPermissionRequester(process.platform, systemPreferences, requestMainAppScreenRecording);
// The whiteboard is embedded in the meeting window; the main process only
// stores scenes and runs the export dialog. userData is final by this point.
const meetingWhiteboard = createWhiteboardCommands({
  store: createWhiteboardStore({ root: path.join(app.getPath("userData"), "whiteboards") }),
  dialog,
  getMainWindow: () => mainWindow,
  getMeetingWindow: () => meetingWindow,
});
const meetingTrackerPath = app.isPackaged ? path.join(process.resourcesPath, "helpers/MeetingWindowTracker")
  : path.resolve(__dirname, "../resources/helpers/MeetingWindowTracker");
const meetingWindowTracker = process.platform === "darwin" && process.env.JUGGLEWORK_WINDOW_ANNOTATION === "1"
  ? createMeetingWindowTracker({ helperPath: meetingTrackerPath }) : null;
const windowDisplayHelperPath = process.platform === 'darwin' ? meetingTrackerPath : process.platform === 'win32'
  ? (app.isPackaged ? path.join(process.resourcesPath, 'helpers/MeetingWindowDisplayWindows.exe')
    : path.resolve(__dirname, '../.dev-helpers/window-display', process.arch, 'MeetingWindowDisplayWindows.exe')) : undefined;
const locateWindowDisplay = createWindowDisplayLocator({ platform: process.platform, helperPath: windowDisplayHelperPath, screen: {
  getAllDisplays: () => screen.getAllDisplays(), screenToDipPoint: point => screen.screenToDipPoint(point),
} });
const windowsAnnotationDev = createWindowsAnnotationDev({ platform: process.platform, arch: process.arch,
  isPackaged: app.isPackaged, flag: process.env.JUGGLEWORK_WINDOW_ANNOTATION, desktopRoot: path.resolve(__dirname, '..') });
const semanticOverlaySelected = semanticOverlayDevEnabled({ platform: process.platform, arch: process.arch,
  isPackaged: app.isPackaged, flag: process.env.JUGGLEWORK_SEMANTIC_OVERLAY_POC });
const semanticOverlayDev = createSemanticOverlayDev({ platform: process.platform, arch: process.arch,
  isPackaged: app.isPackaged, flag: process.env.JUGGLEWORK_SEMANTIC_OVERLAY_POC, desktopRoot: path.resolve(__dirname, '..') });
const meetingScreenPicker = createMeetingScreenPicker({ desktopCapturer, getMainWindow: () => mainWindow, getMeetingWindow: () => meetingWindow,
  getDisplays: () => screen.getAllDisplays(), resolveWindowIdentity: meetingWindowTracker?.resolveWindowIdentity,
  onWindowCaptureCleared: captureId => semanticMeetingAnnotation.captureCleared(captureId),
  resolveWindowsIdentity: semanticOverlaySelected ? semanticOverlayDev?.resolveWindowsIdentity : windowsAnnotationDev?.resolveWindowsIdentity,
  activateWindowsWindow: semanticOverlaySelected ? semanticOverlayDev?.activateWindow : windowsAnnotationDev?.activateWindow,
  activateMacWindow: meetingWindowTracker?.activateWindow });
const legacyMeetingAnnotation = createMeetingAnnotation({
  BrowserWindow,
  // `screen` is only usable after app ready; resolve it lazily.
  screen: {
    getAllDisplays: () => screen.getAllDisplays(),
    on: (/** @type {any} */ name, /** @type {any} */ listener) => screen.on(name, listener),
    removeListener: (/** @type {any} */ name, /** @type {any} */ listener) => screen.removeListener(name, listener),
  },
  ipcMain,
  preloadPath: path.join(__dirname, "annotation-preload.cjs"),
  getMainWindow: () => mainWindow,
  getMeetingWindow: () => meetingWindow,
  getSharedDisplayId: () => meetingScreenPicker.sharedDisplayId(),
  getSharedWindow: () => { const target = meetingScreenPicker.sharedTarget(); return target?.kind === "window" ? target : null; },
  watchWindow: windowsAnnotationDev?.watchWindow ?? meetingWindowTracker?.watchWindow,
  placeWindowCanvas: windowsAnnotationDev?.placeWindowCanvas,
  getPlacementFailure: windowsAnnotationDev?.getPlacementFailure,
  traceEvent: windowsAnnotationDev?.traceEvent,
  getDisplayMatching: (bounds) => screen.getDisplayMatching(bounds),
  clearShared: () => meetingScreenPicker.clearShared(),
  loadPage: async (window, view) => {
    const url = process.env.JUGGLEWORK_ELECTRON_START_URL?.trim() || process.env.ELECTRON_START_URL?.trim();
    if (url) {
      const target = new URL("/annotation.html", url);
      target.searchParams.set("view", view);
      await window.loadURL(target.href);
    } else await window.loadFile(app.isPackaged ? path.join(process.resourcesPath, "app-dist/annotation.html") : path.resolve(__dirname, "../../app/dist/annotation.html"), { query: { view } });
  },
});
const semanticMeetingAnnotation = createMeetingSemanticAnnotation({
  BrowserWindow,
  screen: { getAllDisplays: () => screen.getAllDisplays() },
  ipcMain,
  preloadPath: path.join(__dirname, 'semantic-annotation-preload.cjs'),
  getMainWindow: () => mainWindow,
  getWindowCapture: meetingScreenPicker.windowCapture,
  watchWindow: semanticOverlayDev?.watchWindow,
  openNative: semanticOverlayDev?.open,
  clearShared: () => meetingScreenPicker.clearShared(),
  enabled: semanticOverlaySelected,
  loadPage: async (window, view) => {
    const url = process.env.JUGGLEWORK_ELECTRON_START_URL?.trim() || process.env.ELECTRON_START_URL?.trim();
    if (url) {
      const target = new URL('/annotation.html', url);
      target.searchParams.set('view', view);
      await window.loadURL(target.href);
    } else await window.loadFile(app.isPackaged ? path.join(process.resourcesPath, 'app-dist/annotation.html') : path.resolve(__dirname, '../../app/dist/annotation.html'), { query: { view } });
  },
});
const meetingAnnotation = createMeetingAnnotationRouter({ legacy: legacyMeetingAnnotation, semantic: semanticMeetingAnnotation });
/** @type {(() => {storageAvailable: boolean, records: Array<Record<string, unknown>>}) & {record?: (event: string, data?: Record<string, unknown>) => void}} */
let readMeetingNativeDiagnostics = () => ({ storageAvailable: false, records: [] });
let runtimeHealthMonitor = null;
/** @type {import("electron").BrowserWindow | null} */
let meetingMiniWindow = null;
/** @type {ReturnType<typeof installMeetingCompactWindow> | null} */
let meetingCompact = null;
const desktopNotificationActionRelay = createDesktopNotificationActionRelay({
  send(owner, action) {
    const contents = mainWindow?.webContents;
    if (!contents || contents.isDestroyed() || contents.id !== owner) return false;
    contents.send("jugglework:desktop-notification-action", action);
    return true;
  },
});
let desktopPet = null;
const pendingDeepLinks = [];
const juggleChatSkillBridge = createJuggleChatSkillBridge({
  ipcMain,
  getWindow: () => mainWindow,
});
let juggleChatRouterServer = null;

function ensureJuggleChatRouterServer() {
  if (juggleChatRouterServer) return juggleChatRouterServer;
  juggleChatRouterServer = startRouterServer(juggleChatSkillBridge.invoke);
  return juggleChatRouterServer;
}

async function stopJuggleChatRouterServer() {
  const server = juggleChatRouterServer;
  juggleChatRouterServer = null;
  await stopRouterServer(server);
  juggleChatSkillBridge.dispose();
}

function bundledSkillsPath(collection) {
  return app.isPackaged
    ? path.join(process.resourcesPath, "skills", collection)
    : path.resolve(__dirname, "../resources/skills", collection);
}

async function installBundledSkills() {
  const destinations = [path.join(globalOpencodeRoot(), "skills")];
  if (isDevMode) {
    destinations.push(path.join(
      app.getPath("userData"),
      "jugglework-dev-data",
      "config",
      "opencode",
      "skills",
    ));
  }
  const results = [];
  for (const destination of destinations) {
    await createWebCloneInstallation(destination).removeLegacy();
    for (const collection of ["jugglechat-skills", "public-skills"]) {
      const result = await installBundledSkillCollection(bundledSkillsPath(collection), destination, {
        ownershipMode: collection === "public-skills" ? "managed" : "force",
        exclude: ["jugglegame-authoring", WEB_CLONE_ID],
      });
      results.push({ collection, destination, ...result });
      if (!result.skipped) {
        console.log(`[bundled-skills] ${collection} installed to ${destination}: ${result.installed.join(", ")}; updated: ${result.updated.join(", ")}`);
      }
      if (result.conflicts.length) {
        console.warn(`[bundled-skills] ${collection} skipped user-owned conflicts in ${destination}: ${result.conflicts.join(", ")}`);
      }
    }
  }
  await syncWebCloneSkill(installedPluginOptions());
  return results;
}

function webCloneSkillsDirectory() {
  const root = isDevMode ? path.join(app.getPath("userData"), "jugglework-dev-data", "config", "opencode") : globalOpencodeRoot();
  return path.join(root, "skills");
}

function webCloneInstallation() {
  return createWebCloneInstallation(webCloneSkillsDirectory());
}

async function syncWebCloneSkill(options) {
  let skill;
  try { skill = await readInstalledWebClone(options); }
  catch (error) { await webCloneInstallation().uninstall(); throw error; }
  if (skill) await webCloneInstallation().install(skill);
  else await webCloneInstallation().uninstall();
}

const cloudDocAttachments = createCloudDocAttachments({
  root: path.join(app.getPath("userData"), "cloud-doc-attachments"),
  openReadOnly: file => fileWindows.openLocal(file, { readOnly: true }),
  closeUnder: directory => fileWindows.closeLocalUnder(directory),
});
const cloudDocsPanel = createCloudDocsPanel({
  getWindow: () => mainWindow,
  getMeetingWindow: () => meetingWindow,
  recentPath: path.join(app.getPath("userData"), "cloud-docs-recent.json"),
  getWindows: () => [mainWindow, ...fileWindows.windows()].filter(Boolean),
  onDocumentChanged: (window, instanceId, document) => fileWindows.updateCloudDocument(window, instanceId, document),
  onOpenInNewTab: (request) => {
    const notifyMain = (window) => {
      if (window && !window.isDestroyed()) {
        window.webContents.send("jugglework:file-window:open-cloud-tab-request", request);
      }
    };
    if (mainWindow && !mainWindow.isDestroyed()) notifyMain(mainWindow);
    else void createMainWindow().then(notifyMain).catch(() => undefined);
  },
  attachments: cloudDocAttachments,
});

const browserPanel = createBrowserPanel({
  remoteDebugPort,
  getWindow: () => mainWindow,
  onDeepLink: (urls) => queueDeepLinks(urls),
  resolvePreviewRoots: async (target) => {
    const client = createManagedRuntimeClient({ getAccess: () => runtimeManager.managedServerAccess(), fetcher: mainProcessFetch });
    const { workspaceId, initialCwd } = await createTerminalTargetResolver({ workspaceStore, client })(target);
    const settings = /** @type {{hiddenCount?: number, folders?: unknown[]}} */ (await client.getJson(`/workspace/${encodeURIComponent(workspaceId)}/authorized-folders`));
    return [initialCwd, ...(settings.hiddenCount === 0 && Array.isArray(settings.folders)
      ? settings.folders.filter(folder => typeof folder === "string" && path.isAbsolute(folder)) : [])];
  },
});

const workspaceStore = createWorkspaceStore({
  app,
  defaultDenBaseUrl: DEFAULT_DEN_BASE_URL,
  defaultRequireSignin: DEFAULT_DESKTOP_REQUIRE_SIGNIN,
  forceRequireSignin: FORCE_DESKTOP_REQUIRE_SIGNIN,
});
const remoteControlSettingsStore = createRemoteControlSettingsStore({ app });
const remoteControlCommandJournal = createRemoteControlCommandJournal({ app });
const remoteControlNotificationController = createRemoteControlNotificationController({
  notify: ({ title, body }) => showDesktopNotification({ title, body }),
});
let remoteControlAgent = null;
let remoteSessionEventBridge = null;
let runtimeLifecycleFeedController = null;
const useLifecycleV3 = process.env.JUGGLEWORK_LIFECYCLE_V3 !== "0";
const useLegacyLifecycleFallback = process.env.JUGGLEWORK_LIFECYCLE_LEGACY_FALLBACK === "1";
const workspaceActivityWatcher = createWorkspaceActivityWatcher({
  workspaceStore,
  getBridge: () => remoteSessionEventBridge,
  logger: console,
});
const remoteEventDiagnostics = createRemoteEventDiagnostics({
  enabled: process.env.JUGGLEWORK_REMOTE_EVENT_DIAGNOSTICS === "1",
  logsDirectory: app.getPath("logs"),
});
const remoteControlSleepController = createRemoteControlSleepController({
  powerSaveBlocker,
  logger: { warn: (message) => console.warn(`[desktop-remote] ${message}`) },
});
const remoteControlPowerMonitorController = createRemoteControlPowerMonitorController({
  powerMonitor,
  getAgent: () => remoteControlAgent,
  onResume: () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send(REMOTE_CONTROL_POLICY_RECOVERY_EVENT);
  },
  logger: { warn: (message) => console.warn(`[desktop-remote] ${message}`) },
});
const remoteControlPendingPolicy = createRemoteControlPendingPolicySynchronizer({
  readSettings: () => remoteControlSettingsStore.read(),
  normalizeContext: (input) => normalizeRemoteControlAgentContext(input, { allowInsecureLoopback: isDevMode }),
  postPolicy: async (policy) => {
    const managedRuntimeClient = createManagedRuntimeClient({
      getAccess: () => runtimeManager.managedServerAccess(),
      fetcher: mainProcessFetch,
    });
    await managedRuntimeClient.postJson("/remote-control/pending/enable", policy);
  },
});
let remoteControlReadRegistrations = [];
let remoteControlSessionRootVerifier = null;
let remoteControlMutationRegistrations = [];
const sessionMutationCoordinator = createSessionMutationCoordinator({
  onActiveRemoteRunCountChanged: (count) => remoteControlSleepController.setActiveRunCount(count),
});
let startMainWindowHidden = false;
// macOS renders the packaged monochrome Template Image at 24x24 pixels (with
// an @2x source representation) so AppKit can adapt it to menu-bar appearance.
// Windows/Linux retain the existing organization-brand/app icon behavior.
function trayIndicatorIconImage() {
  return createPlatformTrayIconImage({
    platform: process.platform,
    nativeImage,
    resourcesPath: process.resourcesPath ?? "",
    moduleDirectory: __dirname,
    brandImage: resolveBrandIconImage(),
    appImage: APP_ICON_IMAGE,
  });
}
// 常驻托盘：macOS 状态栏 / Windows 系统托盘图标，是"关闭仅隐藏"模式下
// 用户找回窗口的唯一可见入口，也是真正的退出入口（Quit 菜单项）。
const appTrayIndicator = createAppTrayIndicator({
  createTray: () => {
    const image = trayIndicatorIconImage();
    if (!image || image.isEmpty()) throw new Error("Tray icon unavailable.");
    return new Tray(image);
  },
  buildMenu: (template) => Menu.buildFromTemplate(template),
  restoreWindow: async () => {
    startMainWindowHidden = false;
    await createMainWindow();
    await focusMainWindowFromNotification();
  },
  quitApp: () => app.quit(),
  logger: { warn: (message) => console.warn(`[desktop-tray] ${message}`) },
});

function stoppedRemoteControlAgentStatus() {
  return {
    schemaVersion: 1,
    state: "stopped",
    started: false,
    connected: false,
    enrolled: false,
    revoked: false,
    revocationPending: false,
    locallyDisabled: true,
    localControlEnabled: false,
    activeControlSessionCount: 0,
    remoteOperationCount: 0,
    controllerDisplayNames: [],
    lifecycleGeneration: 0,
    connectionGeneration: null,
    lastErrorCode: null,
    enrollmentAuthorized: false,
    replacementPending: false,
    replacementStatus: "idle",
    replacementErrorCode: null,
    replacementFailure: null,
  };
}

function createMainRemoteControlAgent() {
  // Keep safeStorage lazy and post-ready. Importing it at module evaluation
  // can trigger native keychain UI for isolated development profiles.
  const { safeStorage } = require("electron");
  if (process.env.JUGGLEWORK_REMOTE_EVENT_DIAGNOSTICS === "1") {
    let secureStorageAvailable = false;
    try { secureStorageAvailable = safeStorage.isEncryptionAvailable() === true; } catch {}
    remoteEventDiagnostics.info("remote_control_secure_storage", {
      status: secureStorageAvailable ? "available" : "unavailable",
      reason: app.commandLine.hasSwitch("use-mock-keychain") ? "mock_keychain" : app.isPackaged ? "packaged" : "development",
    });
  }
  const credentialStore = createRemoteControlCredentialStore({
    app,
    safeStorage,
    platform: normalizePlatform(process.platform),
    allowInsecureLoopback: isDevMode,
  });
  const e2eeKeyStore = createRemoteControlE2EEKeyStore({
    app,
    safeStorage,
    platform: normalizePlatform(process.platform),
  });
  const operationRegistry = createRemoteControlOperationRegistry({
    registrations: [...remoteControlReadRegistrations, ...remoteControlMutationRegistrations],
    getFeatureGates: (context) => /** @type {any} */ (context)?.featureGates ?? null,
    isOperationAllowed: ({ context }) => /** @type {any} */ (context)?.policyFresh === true,
    isPayloadEncryptionReady: async () => {
      await e2eeKeyStore.active();
      return true;
    },
    getBusySessionPolicy: async () => {
      const settings = await remoteControlSettingsStore.read();
      return { steer: settings.allowBusySessionSteer, enqueue: settings.allowBusySessionEnqueue };
    },
    staticFeatures: useLifecycleV3 ? ["live-activity-v3"] : [],
  });
  return createRemoteControlAgent({
    settingsStore: remoteControlSettingsStore,
    credentialStore,
    e2eeKeyStore,
    operationRegistry,
    commandJournal: remoteControlCommandJournal,
    createCloudClient: (controlPlaneBaseUrl) => /** @type {any} */ (createRemoteControlCloudClient({
      controlPlaneBaseUrl,
      fetcher: electronNet.fetch,
      allowInsecureLoopback: isDevMode,
    })),
    createWebSocket: ({ url, accessToken }) => new WebSocketClient(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      // The 28 MiB plaintext prompt budget is encrypted and base64url encoded
      // on the wire, so reserve enough room for that expansion and metadata.
      maxPayload: 48 * 1024 * 1024,
      perMessageDeflate: false,
    }),
    appVersion: app.getVersion(),
    platform: normalizePlatform(process.platform),
    getDisplayName: () => {
      const host = os.hostname().trim().replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 200);
      return `${currentDisplayAppName} on ${host || normalizePlatform(process.platform)}`.slice(0, 500);
    },
    allowInsecureLoopback: isDevMode,
    getActiveRuns: () => sessionMutationCoordinator.activeRuns(),
    verifySessionBinding: (binding) => remoteControlSessionRootVerifier?.(binding) ?? false,
    onSessionBinding: (binding) => remoteSessionEventBridge?.bind(binding),
    onSessionUnbound: ({ controlSessionId }) => remoteSessionEventBridge?.unbind(controlSessionId),
    onTransportReset: ({ hadActiveControl, transition }) => {
      remoteSessionEventBridge?.clear();
      if (hadActiveControl && transition !== null) {
        remoteControlNotificationController.accept({ origin: "live", type: "control.disconnected", transition });
      }
    },
    onControlRevoked: ({ source, transition }) => {
      remoteControlNotificationController.accept({ origin: "live", type: "control.revoked", source, transition });
    },
    onPolicyExpired: () => {
      void remoteControlPendingPolicy.fence().catch(() => undefined);
    },
    onAuthorizationChanged: (authorized) => {
      remoteControlSleepController.setAuthorized(authorized);
    },
    onMutationAuthorizationChanged: (authorized) => {
      if (!authorized) sessionMutationCoordinator.clearRemoteRuns();
    },
    logger: {
      debug: (_message, metadata) => remoteEventDiagnostics.debug("remote_control_agent", metadata),
      info: (_message, metadata) => remoteEventDiagnostics.info("remote_control_agent", metadata),
      warn: (_message, metadata) => {
        console.warn("[desktop-remote] state warning", metadata);
        remoteEventDiagnostics.warn("remote_control_agent", metadata);
      },
      error: (_message, metadata) => {
        console.error("[desktop-remote] state error", metadata);
        remoteEventDiagnostics.error("remote_control_agent", metadata);
      },
    },
  });
}

const connectLinkReplayGuard = createConnectLinkReplayGuard({
  filePath: path.join(app.getPath("userData"), "connect-link-seen.json"),
});

/**
 * @param {string} rawUrl
 * @returns {import("@jugglework/types/connect-link").ConnectLinkVerifyResult}
 */
function verifyConnectLink(rawUrl) {
  return verifyConnectLinkUrl(String(rawUrl ?? ""), {
    publicKeys: resolveConnectLinkPublicKeys(),
    // http is refused everywhere except loopback targets in dev runs.
    allowInsecureLoopback: isDevMode,
  });
}

async function previewConnectLink(rawUrl) {
  if (extractConnectExchange(rawUrl)) {
    return resolveConnectExchangeUrl(rawUrl, {
      mode: "preview",
      fetcher: electronNet.fetch,
      allowInsecureLoopback: isDevMode,
    });
  }
  return verifyConnectLink(rawUrl);
}

async function acceptConnectLink(rawUrl) {
  if (extractConnectExchange(rawUrl)) {
    return resolveConnectExchangeUrl(rawUrl, {
      mode: "exchange",
      fetcher: electronNet.fetch,
      allowInsecureLoopback: isDevMode,
    });
  }
  return verifyConnectLink(rawUrl);
}

async function persistConnectLinkClaims(claims) {
  return persistConnectLinkBranding(claims, {
    persistBootstrap: (config) => workspaceStore.setDesktopBootstrapConfig(config),
    applyBrandIconUrl: (iconUrl) => applyBrandIconUrl(iconUrl).catch((error) =>
      brandIconFailure("connect-apply-failed", error)),
  });
}

function normalizePlatform(value) {
  if (value === "darwin" || value === "linux") return value;
  if (value === "win32") return "windows";
  return "linux";
}

function forwardedDeepLinks(argv) {
  return argv
    .slice(1)
    .map((entry) => entry.trim())
    .filter(
      (entry) =>
        entry.startsWith("jugglework://") ||
        entry.startsWith("jugglework-dev://") ||
        entry.startsWith("https://") ||
        entry.startsWith("http://"),
    );
}

function queueDeepLinks(urls) {
  const nextUrls = urls.filter(Boolean);
  if (nextUrls.length === 0) return;
  pendingDeepLinks.push(...nextUrls);
  if (mainWindow?.webContents) {
    mainWindow.webContents.send(NATIVE_DEEP_LINK_EVENT, nextUrls);
  }
}

function flushPendingDeepLinks() {
  if (!mainWindow?.webContents || pendingDeepLinks.length === 0) return;
  const urls = pendingDeepLinks.splice(0, pendingDeepLinks.length);
  mainWindow.webContents.send(NATIVE_DEEP_LINK_EVENT, urls);
}

function configHomePath() {
  if (process.env.XDG_CONFIG_HOME?.trim()) {
    return process.env.XDG_CONFIG_HOME.trim();
  }
  if (process.platform === "win32" && process.env.APPDATA?.trim()) {
    return process.env.APPDATA.trim();
  }
  return path.join(os.homedir(), ".config");
}

function globalOpencodeRoot() {
  const configuredRoot = process.env.OPENCODE_CONFIG_DIR?.trim();
  if (configuredRoot) return configuredRoot;
  return path.join(configHomePath(), "opencode");
}

function execResult(ok, stdout = "", stderr = "", status = ok ? 0 : 1) {
  return { ok, status, stdout, stderr };
}

/**
 * 本机 git 是否可用：null 表示尚未探测，false 表示未安装（或不在 PATH 中）。
 *
 * TIPS: 未安装 git 时每次调用都会白白 spawn 一次进程，这里探测到 ENOENT 后就
 * 记住结果，后续直接短路。若用户在应用运行期间才安装 git，需重启应用才生效。
 */
let gitExecutableAvailable = null;

/**
 * 在指定目录下异步执行一条 git 命令。
 *
 * TIPS: 必须走异步 execFile —— Electron 主进程是单线程的，同步执行会在慢盘、
 * 网络盘或仓库很大时阻塞全部窗口与 IPC。任何失败（未安装 git、非仓库、超时）
 * 都收敛为空字符串，不向调用方抛异常。
 *
 * @param {string} dir 执行目录（git 的 -C 参数）
 * @param {string[]} gitArgs git 子命令参数
 * @returns {Promise<string>} 标准输出（已 trim）；命令失败返回空字符串
 */
function runGit(dir, gitArgs) {
  if (gitExecutableAvailable === false) return Promise.resolve("");
  return new Promise((resolve) => {
    try {
      execFile(
        "git",
        ["-C", dir, ...gitArgs],
        { encoding: "utf8", timeout: 3000, windowsHide: true, maxBuffer: 1024 * 64 },
        (error, stdout) => {
          if (error) {
            // ENOENT/EACCES 表示 git 本身不可用；其它错误（如 exit 128）说明 git 在、只是命令失败
            const code = error.code;
            if (code === "ENOENT" || code === "EACCES") gitExecutableAvailable = false;
            else gitExecutableAvailable = true;
            resolve("");
            return;
          }
          gitExecutableAvailable = true;
          resolve(String(stdout ?? "").trim());
        },
      );
    } catch {
      resolve("");
    }
  });
}

/**
 * 获取指定目录的 git 分支名称。
 *
 * TIPS: 分离 HEAD（detached HEAD，如 checkout 到某个 commit/tag）下没有分支名，
 * 退回展示短 commit id，避免显示成无意义的 "HEAD"。
 *
 * @param {string} projectDir 项目根目录
 * @returns {Promise<string>} 分支名称；分离 HEAD 返回短 commit id；非 git 目录返回空字符串
 */
async function getGitBranch(projectDir) {
  const dir = String(projectDir ?? "").trim();
  if (!dir || !path.isAbsolute(dir)) return "";
  if (!(await pathExists(dir))) return "";
  // `branch --show-current` 在空仓库（尚无提交）下也能拿到分支名，分离 HEAD 时返回空串
  const branch = await runGit(dir, ["branch", "--show-current"]);
  if (branch) return branch;
  // 走到这里有两种可能：分离 HEAD，或目录根本不是 git 仓库
  const insideWorkTree = await runGit(dir, ["rev-parse", "--is-inside-work-tree"]);
  if (insideWorkTree !== "true") return "";
  return await runGit(dir, ["rev-parse", "--short", "HEAD"]);
}

async function pathExists(targetPath) {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(targetPath) {
  try {
    return (await stat(targetPath)).isDirectory();
  } catch {
    return false;
  }
}

function sanitizeCommandName(raw) {
  const trimmed = String(raw ?? "").trim().replace(/^\/+/, "");
  if (!trimmed) return null;
  const safe = Array.from(trimmed)
    .filter((char) => /[A-Za-z0-9_-]/.test(char))
    .join("");
  return safe || null;
}

function escapeYamlScalar(value) {
  return JSON.stringify(String(value ?? ""));
}

function serializeCommandFrontmatter(command) {
  const template = String(command?.template ?? "").trim();
  if (!template) {
    throw new Error("command.template is required");
  }

  let output = "---\n";
  if (typeof command?.description === "string" && command.description.trim()) {
    output += `description: ${escapeYamlScalar(command.description.trim())}\n`;
  }
  if (typeof command?.agent === "string" && command.agent.trim()) {
    output += `agent: ${escapeYamlScalar(command.agent.trim())}\n`;
  }
  if (typeof command?.model === "string" && command.model.trim()) {
    output += `model: ${escapeYamlScalar(command.model.trim())}\n`;
  }
  if (command?.subtask === true) {
    output += "subtask: true\n";
  }
  output += `---\n\n${template}\n`;
  return output;
}

function validateSkillName(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(trimmed)) {
    throw new Error("skill name must be kebab-case");
  }
  return trimmed;
}

async function workshopAllowed(id, version, capability) {
  const owner = mainWindow;
  const active = () => owner && owner === mainWindow && !owner.isDestroyed() && !owner.webContents.isDestroyed() &&
    !pluginMutation && !quitCleanupInProgress && !quitCleanupComplete && isTrustedCodeReviewAppUrl(owner.webContents.getURL());
  if (!active()) return false;
  const allowed = await workshopCapabilityAllowed(() => fileWindowDesktopContext.read(owner), getWorkshopStatus, id, version, capability);
  return allowed && !!active();
}

let webCloneRenderBusy = false;
const runtimeManager = createRuntimeManager({
  app,
  desktopRoot: path.resolve(__dirname, ".."),
  listLocalWorkspacePaths: () => workspaceStore.listLocalWorkspacePaths(),
  syncGameWorkspaces: entries => workspaceActivityWatcher.mutate(() => workspaceStore.syncGameWorkspaces(entries)),
  videoWorkshopAvailable: async () => (await getVideoWorkshopStatus()).verifiedInstalled,
  workshopAllowed,
  threeDHost: {
    decode: decodeThreeDImage,
    confirmAudio: createSoundConfirmation({ getOwner: () => mainWindow, workshopAllowed,
      getLocale: () => app.getLocale(), showMessageBox: (owner, options) => dialog.showMessageBox(owner, options) }),
    async confirm({ root, model, mode, source, estimatedCny }, signal) {
      if (!mainWindow || mainWindow.isDestroyed() || signal.aborted) return false;
      const image = mode === "image-to-3d";
      const zh = app.getLocale().startsWith("zh");
      const quote = value => JSON.stringify(value).replace(/[\u202a-\u202e\u2066-\u2069]/g, "");
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: "question", signal, defaultId: 0, cancelId: 0,
        message: zh ? `向腾讯混元提交 1 次 3D 生成？预计 ¥${estimatedCny.toFixed(2)}` : `Submit one Tencent 3D job for about CNY ${estimatedCny.toFixed(2)}?`,
        detail: [zh ? "使用个人 API Key，实际费用以腾讯账单为准。停止等待不会取消计费。" : "Uses your personal API key. Tencent determines final charges. Stopping the wait does not cancel billing.",
          `${quote(model.providerID)} / ${model.modelID}`, quote(root),
          zh ? (image ? "上传原图（含元数据）：" : "上传提示词：") : (image ? "Upload original image including metadata:" : "Upload prompt:"), quote(source)].join("\n"),
        buttons: zh ? ["取消", "确认上传并付费生成"] : ["Cancel", "Upload and generate"],
      });
      return response === 1 && !signal.aborted;
    },
  },
  getHyperFramesRenderer: () => hyperFramesRenderer,
  webCloneSkillDirectory: () => path.join(webCloneSkillsDirectory(), WEB_CLONE_ID),
  renderWebClone: async (raw, collector, signal) => {
    if (pluginMutation || !await readInstalledWebClone(installedPluginOptions()) || !await webCloneInstallation().isInstalled()) throw new Error("网站复刻插件未安装");
    if (!mainWindow || mainWindow.isDestroyed() || webCloneRenderBusy) throw new Error("网站复刻渲染暂不可用");
    webCloneRenderBusy = true;
    try {
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
      return await renderPublicSpa({ raw, collector, signal: bounded, electron: { session, BrowserWindow }, confirm: async (url) => {
        if (!mainWindow || mainWindow.isDestroyed() || bounded.aborted) return false;
        const { response } = await dialog.showMessageBox(mainWindow, {
          type: "question", message: "在隔离浏览器中采集公开页面？", detail: url,
          buttons: ["取消", "渲染并采集"], defaultId: 0, cancelId: 0, signal: bounded,
        });
        return response === 1;
      } });
    } finally { webCloneRenderBusy = false; }
  },
  // Lets the engine read its provider catalog from the connected private
  // cloud instead of the public mirror.
  readDenBaseUrl: () => workspaceStore.readDesktopBootstrapConfigSync()?.baseUrl ?? null,
  beforeStop: async () => {
    if (!(await fileWindows.prepareRuntimeStop()))
      throw new Error("已取消运行时重启，文件修改保持打开");
  },
});
let pluginMutation = false;
function pluginRegistryOptions() {
  // Internal reconciliation already runs under mutateDownloadedPlugin's lock.
  // Runtime consumers must continue to use the guarded installedPluginOptions.
  return { registry: desktopPluginRegistry, target: desktopPluginTarget, trustedPublicKey: getDesktopPluginTrustKey() };
}
function installedPluginOptions() {
  if (pluginMutation) throw new Error("DESKTOP_PLUGIN_BUSY");
  return pluginRegistryOptions();
}
function workshopOptions(id, standard) {
  return workshopDev && id === workshopDev.id ? workshopDev.options : standard;
}
const resolveInstalledService = () => resolveInstalledJuggleGame(installedPluginOptions());
const toonFactoryRuntime = createToonFactoryRuntime({
  app, getWindow: () => mainWindow, getAccess: () => runtimeManager.managedServerAccess(),
  resolveInstalledBundle: () => resolveInstalledToonFactory(installedPluginOptions()),
  mediaToolsRoot: app.isPackaged ? path.join(process.resourcesPath, "mediaTools") : path.resolve(__dirname, "../resources/mediaTools"),
  packaged: app.isPackaged,
});
const gameWorkspaces = new Map();
let pendingGameLease = null;
async function ensureGameWorkspace(sourceId, directory, gameProjectId) {
  const { workspaces } = await workspaceStore.readWorkspaceState();
  const source = workspaces.find(item => item.id === sourceId && item.workspaceType === "local" && !item.hidden);
  if (!source) throw new Error("游戏工坊需要本地工作区");
  if (!directory && source.projectType === "game") throw new Error("游戏工作区服务尚未就绪");
  const scope = createHash("sha256").update(sourceId).digest("hex");
  const folderPath = directory ?? path.join(app.getPath("userData"), "game-workspaces", scope);
  const access = await runtimeManager.juggleworkServerInfo();
  if (!access?.baseUrl || !access.hostToken) throw new Error("游戏工作区服务不可用");
  const response = await nodeFetch(`${access.baseUrl}/workspaces/local`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
    headers: { "Content-Type": "application/json", "X-JuggleWork-Host-Token": access.hostToken },
    body: JSON.stringify({ folderPath, purpose: directory && !gameProjectId ? "jugglegame-project" : "jugglegame", gameProjectId }),
  });
  if (!response.ok) throw new Error(`游戏工作区初始化失败 (${response.status})`);
  const { workspaceId } = await response.json();
  if (typeof workspaceId !== "string" || !workspaceId || workspaceId === sourceId) throw new Error("游戏工作区无效");
  gameWorkspaces.set(workspaceId, { id: workspaceId, path: folderPath, workspaceType: "local", sourceId });
  if (!gameProjectId) await inheritManagedProviders(access, workspaceId, sourceId);
  return workspaceId;
}

/**
 * A hidden game workspace never passes through the renderer's cloud-provider
 * sync, so it starts with no managed provider and its chat acts as if no model
 * is available. Copy the source workspace's scope on every open so later cloud
 * imports keep flowing into the game surface too. Best-effort: a provider
 * problem must not block opening the project.
 */
async function inheritManagedProviders(access, workspaceId, sourceId) {
  try {
    const response = await nodeFetch(`${access.baseUrl}/workspace/${encodeURIComponent(workspaceId)}/managed-provider-inherit`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/json", "X-JuggleWork-Host-Token": access.hostToken },
      body: JSON.stringify({ from: sourceId }),
    });
    return response.ok;
  } catch {
    return false;
  }
}
import { createGameWorkspaceRouter, indexedGames } from "./gameWorkspaceRouter.mjs";
import { configuredTemplates } from "./gameTemplateDefaults.mjs";
let gameCache;
function templateCache() {
  return gameCache ??= configuredTemplates(app.getPath("userData"));
}
const juggleGameRuntime = createJuggleGameRuntime({
  getWindow: () => mainWindow,
  downloadedOnly: true,
  resolveInstalledService,
  async resolveWorkspace(id) {
    const game = runtimeManager.gameWorkspace(id);
    if (game) return game.path;
    if (gameWorkspaces.has(id)) return gameWorkspaces.get(id).path;
    const { workspaces } = await workspaceStore.readWorkspaceState();
    const workspace = workspaces.find(item => item.id === id);
    if (!workspace || workspace.workspaceType !== "local" || !path.isAbsolute(workspace.path)) {
      throw new Error("游戏工坊需要本地工作区");
    }
    return workspace.path;
  },
});
const gameRouter = createGameWorkspaceRouter({
  templateCache,
  runtime: juggleGameRuntime,
  ensure: ensureGameWorkspace,
  publish: game => runtimeManager.publishGameWorkspace(game),
  indexRoot: () => path.join(app.getPath("userData"), "game-workspace-index"),
  async chooseDirectory() {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "选择或新建游戏工作区文件夹",
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths.length) return null;
    const root = await realpath(result.filePaths[0]);
    if (path.dirname(root) === path.join(app.getPath("userData"), "game-workspaces")) throw new Error("请选择工坊管理目录以外的文件夹");
    if (!path.basename(root) || existsSync(path.join(root, "JuggleGame"))) throw new Error("请选择新的游戏工作区文件夹");
    return root;
  },
});
function assertJuggleGameHost(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
    throw new Error("仅主窗口可访问游戏工坊");
  }
}

/**
 * Agent-side observation requests arrive over the loopback control channel, keyed by workspace
 * path rather than id: the plugin already knows the workspace it is bound to, and an id it
 * guessed could belong to a workspace the person never opened.
 */
const gameStarters = createStarterPicker(templateCache);
const initializeLocalGame = createGameInitializer({
  pickStarter: gameStarters.pick,
  userDataDir: app.getPath("userData"),
  downloadedOnly: true,
  resolveInstalledService,
  resolveLocal: root => runtimeManager.localGameTarget(root),
  confirm: async ({ root }) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const en = !app.getLocale().startsWith("zh");
    const choice = await dialog.showMessageBox(mainWindow, {
      type: "question", title: "JuggleGame", defaultId: 0, cancelId: 0,
      buttons: en ? ["Cancel", "Create game"] : ["取消", "创建游戏"],
      message: en ? "This folder is not empty. Convert this workspace to a game workspace?" : "当前目录非空，是否将此工作区转换为游戏工作区？",
      detail: `${root}\n${en ? "Creates a JuggleGame folder without replacing existing files." : "将新增 JuggleGame 文件夹，不覆盖现有文件。"}`,
    });
    return choice.response === 1;
  },
  publish: game => runtimeManager.publishGameWorkspace(game),
});

const gameToolRequests = createJuggleGameToolRequest({ resolveInstalledService, async resolveWorkspace(root) {
  if (typeof root !== "string" || !path.isAbsolute(root)) return null;
  const canonical = await realpath(root);
  const { workspaces } = await workspaceStore.readWorkspaceState();
  const registered = [...gameWorkspaces.values(), ...workspaces].filter(w => w.workspaceType === "local" && !w.fileAssistantManaged);
  for (const workspace of registered) {
    if (await realpath(workspace.path).catch(() => null) === canonical) return canonical;
  }
  return runtimeManager.localGameTarget(canonical)?.path ?? null;
} });

async function juggleGameHostRequest(input) {
  await requireDownloadedPlugin("jugglegame");
  if (input?.action === "service") return gameToolRequests.request(input);
  if (input?.action === "search-templates") await juggleGameRuntime.resolveService();
  if (input?.action === "initialize" || input?.action === "search-templates") {
    const { sessionId, brief, templateId, version, query, limit } = input.input ?? {};
    const root = typeof input.root === "string" && path.isAbsolute(input.root) ? path.resolve(input.root) : null;
    const ws = root && runtimeManager.localGameTarget(root);
    if (!ws || typeof sessionId !== "string" || !/^[\w-]{8,128}$/.test(sessionId)) throw new Error("需要当前本地工作区的有效会话");
    const session = await fileHostClient.getJson(`/workspace/${encodeURIComponent(ws.id)}/opencode/session/${encodeURIComponent(sessionId)}`);
    if (!session || typeof session !== "object" || !("id" in session) || session.id !== sessionId ||
        !("directory" in session) || typeof session.directory !== "string" || !session.directory ||
        path.resolve(session.directory) !== root) throw new Error("会话与工作区不匹配");
    if (input.action === "search-templates") return {templates:await gameStarters.search(query,limit)};
    if (typeof brief !== 'string' || !brief.trim() || brief.length > 4000) throw Error('请输入游戏需求');
    const result = await initializeLocalGame({ root, sessionId, brief, templateId, version });
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("jugglegame:initialized", {
      workspaceId: result.workspaceId, sessionId, gameProjectId: result.id,
    });
    return result;
  }
  const action = observationAction(input?.action);
  const { workspaces } = await workspaceStore.readWorkspaceState();
  const workspaceId = workspaceIdForRoot([...gameWorkspaces.values(), ...workspaces], input?.root);
  return await juggleGameRuntime.runIn(workspaceId, action, input?.input ?? {});
}

const runtimeIpcHandlers = createRuntimeIpcHandlers(runtimeManager);
const fileHostClient = createManagedRuntimeClient({
  getAccess: () => runtimeManager.managedServerAccess(),
  getHostAccess: async () => {
    const info = await runtimeManager.juggleworkServerInfo();
    return info?.running ? { baseUrl: info.baseUrl, hostToken: info.hostToken } : null;
  },
  fetcher: nodeFetch, timeoutMs: 60_000,
});
const fileEditor = createFileEditor({
  client: fileHostClient,
  getWindows: () => [mainWindow, ...fileWindows.windows()].filter(Boolean),
  onDocumentChanged: (window, instanceId, document) => fileWindows.updateCloudDocument(window, instanceId, document),
  authorizeFileEditor: (event, input, operation) => fileWindows.authorizeFileEditor(event, input, operation),
  canReceiveFileEditor: (window, input) => fileWindows.canReceiveFileEditor(window, input),
});
let officeResources;
/** 延迟初始化配套资源，让未供应 Office 的平台仍可启动普通文件浏览器。 */
function getOfficeResources() {
  if (!officeResources) {
    officeResources = createOfficeResources({
      assetsDirectory: path.join(app.isPackaged ? process.resourcesPath : path.resolve(__dirname, "../resources"), "office-assets"),
      cacheDirectory: path.join(app.getPath("userData"), "office-fonts"),
    });
    officeResources.subscribe((documentId) => {
      for (const window of [mainWindow, ...fileWindows.windows()])
        if (window && !window.isDestroyed()) window.webContents.send("jugglework:office:resources-changed", { documentId });
    });
  }
  return officeResources;
}
const officeComposerWindow = (input) => input.windowId === undefined || input.windowId === mainWindow?.id
  ? mainWindow : fileWindows.officeComposerWindow(input);
const officeSelectionBridge = createOfficeSelectionBridge({ ipcMain, getWindow: officeComposerWindow });
const officePanel = createOfficePanel({
  getWindow: () => mainWindow,
  getWindows: () => fileWindows.windows(),
  resolveWindow: (sender) => sender === mainWindow?.webContents ? mainWindow : fileWindows.windowFor(sender),
  authorizeReferences: (event, input) => { if (event.sender !== mainWindow?.webContents) return fileWindows.authorizeOfficeReferences(event, input); },
  authorizeTarget: (event, input) => { if (event.sender !== mainWindow?.webContents) return fileWindows.authorizeOfficeTarget(event, input); },
  authorizeContext: (event, input) => { if (event.sender !== mainWindow?.webContents) return fileWindows.authorizeOfficeContext(event, input); },
  onDocumentClosed: (id) => fileWindows.documentClosed(id),
  onOpenFile: (window, input) => fileWindows.openDialog(window, input),
  client: fileHostClient,
  resources: getOfficeResources,
  composer: {
    async request(input) {
      if (input.action === "guard" && !input.closingDocumentId && !officeComposerWindow(input))
        return { epoch: 0, scope: "unavailable", referenceIds: [], needsConfirmation: false };
      // TIPS: 关闭的是共享模型，两边未发送的选区都必须确认；普通切换仅检查当前宿主草稿。
      if (input.action === "guard" && input.closingDocumentId) {
        const hosts = [mainWindow, ...fileWindows.officeComposerWindows(input.workspaceId, input.sessionId)].filter((window) => window && !window.isDestroyed());
        const guards = [];
        for (const window of hosts) guards.push({ windowId: window.id, ...await officeSelectionBridge.request({ ...input, windowId: window.id }) });
        return { epoch: 0, scope: JSON.stringify(guards.map(({ windowId, epoch, scope }) => ({ windowId, epoch, scope }))),
          referenceIds: guards.flatMap((guard) => guard.referenceIds), needsConfirmation: guards.some((guard) => guard.needsConfirmation), guards };
      }
      if (input.action === "clear" && input.guards) {
        const results = [];
        for (const guard of input.guards) results.push(await officeSelectionBridge.request({ ...input, ...guard, action: "clear", guards: undefined }));
        return { ok: results.every((result) => result.ok), releaseIds: [...new Set(results.flatMap((result) => result.releaseIds ?? []))] };
      }
      const result = await officeSelectionBridge.request(input);
      const window = officeComposerWindow(input);
      if (input.action === "append" && window && !window.isDestroyed()) { window.show(); window.focus(); }
      return result;
    },
  },
});
const fileWindowIconPath = app.isPackaged ? path.join(process.resourcesPath, "app-dist/file-window-logo.png") : path.resolve(__dirname, "../../app/public/file-window-logo.png");
const fileWindowDock = createFileWindowDock({
  iconPath: fileWindowIconPath,
  helperPath: path.join(app.isPackaged ? process.resourcesPath : path.resolve(__dirname, "../resources"), "helpers/JuggleWork File Browser.app/Contents/MacOS/DocumentDock"),
  cachePath: app.getPath("userData"),
  activate: (id) => fileWindows.activate(id),
  closeAll: () => fileWindows.closeAll(),
});
const fileWindowDesktopContext = createFileWindowDesktopContext({
  path: path.join(app.getPath("userData"), "file-window-desktop-context.json"),
  bootstrap: () => workspaceStore.getDesktopBootstrapConfig(),
  initialize: () => fileContextBootstrap.initialize(),
});
const fileContextFallback = () => ({ lang: app.getLocale().toLowerCase().startsWith("zh") ? "zh" : "en", theme: nativeTheme.shouldUseDarkColors ? "dark" : "light" });
const fileContextBootstrap = createFileContextBootstrap({
  BrowserWindow, ipcMain, preload: path.join(__dirname, "file-context-preload.cjs"),
  bootstrap: () => workspaceStore.getDesktopBootstrapConfig(), fetcher: mainProcessFetch,
  apply: (context) => fileWindowDesktopContext.sync(context), fallback: fileContextFallback,
  async load(window) {
    const startUrl = process.env.JUGGLEWORK_ELECTRON_START_URL?.trim() || process.env.ELECTRON_START_URL?.trim();
    if (startUrl) {
      const url = new URL(startUrl); url.searchParams.set("file-context", "1");
      await window.loadURL(url.href);
    } else await window.loadFile(app.isPackaged ? path.join(process.resourcesPath, "app-dist/index.html") : path.resolve(__dirname, "../../app/dist/index.html"), { query: { "file-context": "1" } });
  },
});
const fileWindows = createFileWindows({
  cloudDocs: cloudDocsPanel,
  getAppearance: () => mainWindow && !mainWindow.isDestroyed()
    ? readFileWindowAppearance(mainWindow, fileContextFallback())
    : fileContextBootstrap.initialize().catch(() => fileContextFallback()),
  getDesktopConfig: () => fileWindowDesktopContext.read(mainWindow),
  lookupCloud: async (input) => {
    mainWindow?.webContents.send("jugglework:file-window:upload-cloud", { ...input, lookup: true, requestId: crypto.randomUUID() });
  },
  // 主窗口不存在时不创建：没有登录态可用，子工作区保持未导入，与此前行为一致。
  syncProviders: async (input) => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
    mainWindow.webContents.send("jugglework:file-window:sync-providers", input);
  },
  uploadCloud: async (input) => {
    await createMainWindow();
    mainWindow?.show();
    mainWindow?.webContents.send("jugglework:file-window:upload-cloud", { ...input, requestId: crypto.randomUUID() });
  },
  fetcher: nodeFetch,
  openSession: async ({ workspaceId, sessionId, exact }) => {
    await createMainWindow();
    await focusMainWindowFromNotification(`/workspace/${encodeURIComponent(workspaceId)}/session/${encodeURIComponent(sessionId)}${exact ? "?exact=1" : ""}`);
  },
  registerLocalFile: async (file) => {
    const access = await runtimeManager.juggleworkServerInfo();
    if (!access?.baseUrl || !access.hostToken) throw new Error("本机文件服务不可用");
    const response = await nodeFetch(`${access.baseUrl}/office/local-files/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-JuggleWork-Host-Token": access.hostToken },
      body: JSON.stringify({ path: file }),
      signal: AbortSignal.timeout(60_000),
      redirect: "error",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message ?? result.error?.message ?? "文件打开失败");
    return result;
  },
  fileEditor,
  dock: fileWindowDock,
  client: fileHostClient,
  getAccess: () => runtimeManager.managedServerAccess(),
  office: officePanel,
  getMainWindow: () => mainWindow,
  preloadPath: path.join(__dirname, "../dist/preload/file-window-preload.cjs"),
  iconPath: fileWindowIconPath,
  recentPath: path.join(app.getPath("userData"), "file-window-recent.json"),
  async loadWindow(window) {
    const startUrl = process.env.JUGGLEWORK_ELECTRON_START_URL?.trim() || process.env.ELECTRON_START_URL?.trim();
    if (startUrl) await window.loadURL(new URL("/file-window.html", startUrl).href);
    else await window.loadFile(app.isPackaged ? path.join(process.resourcesPath, "app-dist/file-window.html") : path.resolve(__dirname, "../../app/dist/file-window.html"));
  },
});
const remoteControlInteractionStore = createRemoteControlInteractionStore({
  managedRuntimeClient: createManagedRuntimeClient({
    getAccess: () => runtimeManager.managedServerAccess(),
    fetcher: mainProcessFetch,
  }),
});
// 远程快照里的大图换成最长边 1024 的 JPEG 缩略图（手机气泡显示足够）。
// 解码失败或没变小时返回 null，由调用方保留原图。
const REMOTE_SNAPSHOT_THUMBNAIL_MAX_SIDE = 1024;
function remoteSnapshotImageThumbnail({ url }) {
  const comma = url.indexOf(",");
  if (comma < 0) return null;
  const image = nativeImage.createFromBuffer(Buffer.from(url.slice(comma + 1), "base64"));
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  const scale = Math.min(1, REMOTE_SNAPSHOT_THUMBNAIL_MAX_SIDE / Math.max(width, height));
  const resized = scale < 1
    ? image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: "good" })
    : image;
  const jpeg = resized.toJPEG(80);
  if (!jpeg.length) return null;
  return { mime: "image/jpeg", url: `data:image/jpeg;base64,${jpeg.toString("base64")}` };
}
remoteControlReadRegistrations = createRemoteControlReadRegistrations({
  workspaceStore,
  managedRuntimeClient: createManagedRuntimeClient({
    getAccess: () => runtimeManager.managedServerAccess(),
    fetcher: mainProcessFetch,
    // Snapshot normalization allows a 28 MiB transcript. The HTTP reader must
    // not reject it before file parts reach the remote adapter.
    maxResponseBytes: 32 * 1024 * 1024,
  }),
  interactions: remoteControlInteractionStore,
  logger: {
    warn: (_message, metadata) =>
      console.warn("[desktop-remote] operation validation warning", metadata),
  },
  imageThumbnailer: remoteSnapshotImageThumbnail,
  onPermissionModeSnapshot: (binding, mode) => remoteSessionEventBridge?.recordPermissionModeSnapshot(binding, mode) ?? false,
});
remoteControlSessionRootVerifier = createRemoteSessionRootVerifier({
  workspaceStore,
  managedRuntimeClient: createManagedRuntimeClient({
    getAccess: () => runtimeManager.managedServerAccess(),
    fetcher: mainProcessFetch,
  }),
});
remoteControlMutationRegistrations = createRemoteControlMutationRegistrations({
  workspaceStore,
  permissionModeHostClient: fileHostClient,
  getDesktopConfig: () => mainWindow && !mainWindow.isDestroyed() ? fileWindowDesktopContext.read(mainWindow) : null,
  managedRuntimeClient: createManagedRuntimeClient({
    getAccess: () => runtimeManager.managedServerAccess(),
    fetcher: mainProcessFetch,
  }),
  coordinator: sessionMutationCoordinator,
  interactions: remoteControlInteractionStore,
});

function createMainRemoteSessionEventBridge() {
  const managedRuntimeClient = createManagedRuntimeClient({
    getAccess: () => runtimeManager.managedServerAccess(),
    fetcher: mainProcessFetch,
  });
  return createRemoteSessionEventBridge({
    timers: {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    },
    sseClient: createManagedRuntimeSseClient({
      getAccess: () => runtimeManager.managedServerAccess(),
      fetcher: mainProcessFetch,
      // OpenCode emits inline image data URLs in a single SSE record.
      maxBufferBytes: 32 * 1024 * 1024,
      logger: remoteEventDiagnostics,
    }),
    coordinator: sessionMutationCoordinator,
    listActiveRuns: ({ workspaceId }) => managedRuntimeClient.getJson(
      `/workspace/${encodeURIComponent(workspaceId)}/session-runs`,
    ),
    ...(useLegacyLifecycleFallback ? createMainActivityTerminalOptions(managedRuntimeClient) : {}),
    observeRun: async ({ workspaceId, sessionId, runId, status }) => {
      return managedRuntimeClient.postJson(
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}/observations`,
        { status },
      );
    },
    listSessionModelEvents: ({ workspaceId, since, signal }) => managedRuntimeClient.getJson(
      `/workspace/${encodeURIComponent(workspaceId)}/session-model-events?since=${encodeURIComponent(String(since))}`,
      { signal },
    ),
    listSessionPermissionModeEvents: ({ workspaceId, since, signal }) => managedRuntimeClient.getJson(
      `/workspace/${encodeURIComponent(workspaceId)}/session-permission-mode-events?since=${encodeURIComponent(String(since))}`,
      { signal },
    ),
    publish: (event, options) => remoteControlAgent?.publishSessionEvent(event, options) ?? false,
    publishActivityTaskStatus: useLifecycleV3 ? null : (event, options) => remoteControlAgent?.publishActivityTaskStatus(event, options) ?? false,
    randomUUID,
    now: Date.now,
    logger: remoteEventDiagnostics,
    onNotificationEvent: (event) => remoteControlNotificationController.accept(event),
    onStop: () => remoteControlSleepController.setAuthorized(false),
    interactions: remoteControlInteractionStore,
  });
}

let relaunchAfterCleanup = false;
let quitCleanupComplete = false;
let quitCleanupInProgress = false;
let updaterInstallQuitRequested = false;
let runtimeBootstrapPromise = null;
const terminalManager = new TerminalManager({
  resolveTarget: createTerminalTargetResolver({ workspaceStore, client: createManagedRuntimeClient({
    getAccess: () => runtimeManager.managedServerAccess(), fetcher: mainProcessFetch,
  }) }),
  spawn: (...args) => pty.spawn(...args), shell: defaultTerminalShell(), env: process.env,
});
const disposeRuntimeBeforeQuit = createJoinableCleanup(() => {
  terminalManager.dispose();
  return runtimeManager.dispose();
});

async function activeSessionRunsBeforeShutdown() {
  try {
    return await runtimeManager.reconcileActiveSessionRuns();
  } catch (error) {
    console.warn("[quit] active-run reconciliation failed; preserving the shutdown fence", error);
    return runtimeManager.listActiveSessionRuns();
  }
}

async function confirmActiveTaskInterruption(action = "quit", activeRuns = runtimeManager.listActiveSessionRuns()) {
  if (!activeRuns.length) return true;
  const installingUpdate = action === "update";
  const visibleRuns = activeRuns.slice(0, 3).map((run) => {
    const title = typeof run?.title === "string" && run.title.trim()
      ? run.title.trim()
      : typeof run?.sessionId === "string"
        ? run.sessionId
        : "未命名任务";
    const workspace = typeof run?.workspaceId === "string" ? run.workspaceId : "未知工作区";
    return `• ${title}（${workspace}）`;
  });
  const remaining = Math.max(0, activeRuns.length - visibleRuns.length);
  const taskDetails = [
    `${activeRuns.length} 个任务仍被服务端确认为运行中：`,
    ...visibleRuns,
    ...(remaining > 0 ? [`• 以及其他 ${remaining} 个任务`] : []),
    "",
  ].join("\n");
  /** @type {import("electron").MessageBoxOptions} */
  const options = {
    type: "warning",
    title: installingUpdate ? "安装更新会中断任务" : "退出会中断任务",
    message: "仍有服务端任务正在运行",
    detail: installingUpdate
      ? `${taskDetails}安装更新并重启 JuggleWork 会立即停止这些任务，未生成完成的回复可能无法恢复。`
      : `${taskDetails}退出 JuggleWork 会立即停止这些任务，未生成完成的回复可能无法恢复。`,
    buttons: ["取消", installingUpdate ? "中断任务并安装更新" : "中断任务并退出"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  const result = owner
    ? await dialog.showMessageBox(owner, options)
    : await dialog.showMessageBox(options);
  return result.response === 1;
}

function showShutdownScreen() {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  try {
    win.show();
    win.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body { height: 100%; margin: 0; background: #0b0b0f; color: #f4f4f5; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
      body { display: grid; place-items: center; }
      main { display: grid; gap: 10px; justify-items: center; }
      .spinner { width: 22px; height: 22px; border: 2px solid rgba(244,244,245,.25); border-top-color: #f4f4f5; border-radius: 50%; animation: spin .9s linear infinite; }
      .title { font-size: 15px; font-weight: 600; }
      .body { font-size: 13px; color: #a1a1aa; }
      @keyframes spin { to { transform: rotate(360deg); } }
    </style>
  </head>
  <body>
    <main>
      <div class="spinner" aria-hidden="true"></div>
      <div class="title">Stopping JuggleWork services</div>
      <div class="body">Closing local workers and background services...</div>
    </main>
  </body>
</html>`)}`);
  } catch {
    // Ignore renderer teardown races during quit.
  }
}

function assertJuggleWorkServerReady(info) {
  if (!info?.running) {
    throw new Error("JuggleWork server did not stay running after startup.");
  }
  if (!info.baseUrl) {
    throw new Error("JuggleWork server did not report a base URL after startup.");
  }
  if (!info.ownerToken && !info.clientToken) {
    throw new Error("JuggleWork server did not report an access token after startup.");
  }
  return info;
}

async function bootRuntimeForSelectedWorkspace() {
  const list = await workspaceStore.readWorkspaceState();
  const requestedId = list.selectedId || list.activeId || "";
  const requestedWorkspace = requestedId
    ? list.workspaces.find((entry) => entry?.id === requestedId)
    : undefined;
  const fallbackWorkspace = list.workspaces.find((entry) => (
    entry?.workspaceType !== "remote" && String(entry?.path ?? "").trim()
  )) ?? list.workspaces[0];
  const workspace = requestedWorkspace ?? fallbackWorkspace;
  if (!requestedWorkspace && workspace) {
    console.warn("[runtime] selected workspace is unavailable; repairing selection before boot", {
      selectedWorkspaceId: requestedId || null,
      fallbackWorkspaceId: workspace.id ?? null,
    });
    await workspaceStore.writeWorkspaceState({
      ...list,
      selectedId: String(workspace.id ?? ""),
      watchedId: String(workspace.id ?? ""),
    }).catch(() => undefined);
  }
  const workspaceRoot = String(workspace?.path ?? "").trim();
  if (!workspaceRoot || workspace?.workspaceType === "remote") {
    return { ok: true, skipped: true, reason: "no-local-workspace" };
  }

  const workspacePaths = [];
  for (const entry of list.workspaces) {
    if (entry?.workspaceType === "remote") continue;
    const workspacePath = String(entry?.path ?? "").trim();
    if (workspacePath && !workspacePaths.includes(workspacePath)) workspacePaths.push(workspacePath);
  }
  if (!workspacePaths.includes(workspaceRoot)) workspacePaths.unshift(workspaceRoot);

  let bootWorkspace = workspace;
  let bootWorkspaceRoot = workspaceRoot;
  let engine;
  try {
    engine = await runtimeManager.engineStart(workspaceRoot, {
      runtime: "direct",
      workspacePaths,
    });
  } catch (error) {
    const fallback = list.workspaces.find((entry) => {
      const candidatePath = String(entry?.path ?? "").trim();
      return entry?.workspaceType !== "remote" && candidatePath && candidatePath !== workspaceRoot;
    });
    const fallbackRoot = String(fallback?.path ?? "").trim();
    if (!fallback || !fallbackRoot) throw error;
    console.warn("[runtime] selected workspace failed during boot; trying fallback workspace", {
      selectedWorkspaceId: workspace?.id ?? null,
      fallbackWorkspaceId: fallback.id ?? null,
      error: error instanceof Error ? error.message : String(error),
    });
    const fallbackWorkspacePaths = [
      fallbackRoot,
      ...workspacePaths.filter((entry) => entry !== fallbackRoot && entry !== workspaceRoot),
    ];
    engine = await runtimeManager.engineStart(fallbackRoot, {
      runtime: "direct",
      workspacePaths: fallbackWorkspacePaths,
    });
    bootWorkspace = fallback;
    bootWorkspaceRoot = fallbackRoot;
    await workspaceStore.writeWorkspaceState({
      ...list,
      selectedId: String(fallback.id ?? ""),
      watchedId: String(fallback.id ?? ""),
    }).catch(() => undefined);
  }
  await runtimeManager.workspaceActivate({
    workspacePath: bootWorkspaceRoot,
    name: bootWorkspace.name ?? bootWorkspace.displayName ?? null,
  }).catch(() => undefined);
  const juggleworkServer = assertJuggleWorkServerReady(await runtimeManager.juggleworkServerInfo());
  return { ok: true, skipped: false, engine, juggleworkServer, workspaceId: bootWorkspace.id ?? null };
}

function ensureRuntimeBootstrap() {
  if (!runtimeBootstrapPromise) {
    runtimeBootstrapPromise = bootRuntimeForSelectedWorkspace().catch((error) => ({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }));
  }
  return runtimeBootstrapPromise;
}

function resolveOpencodeConfigPath(scope, projectDir) {
  let root;
  if (scope === "project") {
    if (!String(projectDir ?? "").trim()) {
      throw new Error("projectDir is required");
    }
    root = projectDir;
  } else if (scope === "global") {
    root = globalOpencodeRoot();
  } else {
    throw new Error("scope must be 'project' or 'global'");
  }

  const jsoncPath = path.join(root, "opencode.jsonc");
  const jsonPath = path.join(root, "opencode.json");
  return { jsoncPath, jsonPath };
}

async function readOpencodeConfig(scope, projectDir) {
  const { jsoncPath, jsonPath } = resolveOpencodeConfigPath(scope, projectDir);
  const chosenPath = (await pathExists(jsoncPath)) ? jsoncPath : (await pathExists(jsonPath)) ? jsonPath : jsoncPath;
  const exists = await pathExists(chosenPath);
  return {
    path: chosenPath,
    exists,
    content: exists ? await readFile(chosenPath, "utf8") : null,
  };
}

async function writeOpencodeConfig(scope, projectDir, content) {
  const { jsoncPath, jsonPath } = resolveOpencodeConfigPath(scope, projectDir);
  const targetPath = (await pathExists(jsoncPath)) ? jsoncPath : (await pathExists(jsonPath)) ? jsonPath : jsoncPath;
  await mkdir(path.dirname(targetPath), { recursive: true });
  await writeFile(targetPath, content, "utf8");
  return execResult(true, `Wrote ${targetPath}`);
}

function resolveCommandsDir(scope, projectDir) {
  if (scope === "workspace") {
    if (!String(projectDir ?? "").trim()) {
      throw new Error("projectDir is required");
    }
    return path.join(projectDir, ".opencode", "commands");
  }
  if (scope === "global") {
    return path.join(globalOpencodeRoot(), "commands");
  }
  throw new Error("scope must be 'workspace' or 'global'");
}

async function listCommandNames(scope, projectDir) {
  const commandsDir = resolveCommandsDir(scope, projectDir);
  if (!(await isDirectory(commandsDir))) {
    return [];
  }
  const entries = await readdir(commandsDir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name.replace(/\.md$/, ""))
    .sort();
}

async function writeCommandFile(scope, projectDir, command) {
  const safeName = sanitizeCommandName(command?.name);
  if (!safeName) {
    throw new Error("command.name is required");
  }
  const commandsDir = resolveCommandsDir(scope, projectDir);
  await mkdir(commandsDir, { recursive: true });
  const filePath = path.join(commandsDir, `${safeName}.md`);
  await writeFile(filePath, serializeCommandFrontmatter({ ...command, name: safeName }), "utf8");
  return execResult(true, `Wrote ${filePath}`);
}

async function deleteCommandFile(scope, projectDir, name) {
  const safeName = sanitizeCommandName(name);
  if (!safeName) {
    throw new Error("name is required");
  }
  const commandsDir = resolveCommandsDir(scope, projectDir);
  const filePath = path.join(commandsDir, `${safeName}.md`);
  if (await pathExists(filePath)) {
    await rm(filePath, { force: true });
  }
  return execResult(true, `Deleted ${filePath}`);
}

async function collectProjectSkillRoots(projectDir) {
  const roots = [];
  let current = path.resolve(projectDir);

  while (true) {
    const opencodeSkills = path.join(current, ".opencode", "skills");
    const legacySkills = path.join(current, ".opencode", "skill");
    const claudeSkills = path.join(current, ".claude", "skills");

    if (await isDirectory(opencodeSkills)) roots.push(opencodeSkills);
    if (await isDirectory(legacySkills)) roots.push(legacySkills);
    if (await isDirectory(claudeSkills)) roots.push(claudeSkills);

    if (await pathExists(path.join(current, ".git"))) {
      break;
    }

    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  return roots;
}

async function collectGlobalSkillRoots() {
  const roots = [];
  const candidates = [
    path.join(globalOpencodeRoot(), "skills"),
    path.join(os.homedir(), ".claude", "skills"),
    path.join(os.homedir(), ".agents", "skills"),
    path.join(os.homedir(), ".agent", "skills"),
  ];

  for (const candidate of candidates) {
    if (await isDirectory(candidate)) {
      roots.push(candidate);
    }
  }

  return roots;
}

async function collectSkillRoots(projectDir) {
  const roots = [...(await collectProjectSkillRoots(projectDir)), ...(await collectGlobalSkillRoots())];
  return roots.filter((value, index) => roots.indexOf(value) === index);
}

async function findSkillDirsInRoot(root) {
  const found = [];
  if (!(await isDirectory(root))) return found;

  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const direct = path.join(root, entry.name);
    if (await pathExists(path.join(direct, "SKILL.md"))) {
      found.push(direct);
      continue;
    }

    const nestedEntries = await readdir(direct, { withFileTypes: true }).catch(() => []);
    for (const nested of nestedEntries) {
      if (!nested.isDirectory()) continue;
      const nestedDir = path.join(direct, nested.name);
      if (await pathExists(path.join(nestedDir, "SKILL.md"))) {
        found.push(nestedDir);
      }
    }
  }

  return found;
}

function extractFrontmatterValue(raw, keys) {
  const match = raw.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return null;
  for (const line of match[1].split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim().toLowerCase();
    if (!keys.includes(key)) continue;
    const value = line.slice(separator + 1).trim().replace(/^['"]|['"]$/g, "");
    if (value) return value;
  }
  return null;
}

function extractTrigger(raw) {
  return extractFrontmatterValue(raw, ["trigger", "when"]);
}

function extractDescription(raw) {
  let inFrontmatter = false;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed === "---") {
      inFrontmatter = !inFrontmatter;
      continue;
    }
    if (inFrontmatter || trimmed.startsWith("#")) continue;
    const cleaned = trimmed.replace(/`/g, "");
    return cleaned.length > 180 ? `${cleaned.slice(0, 180)}...` : cleaned;
  }
  return null;
}

async function listLocalSkills(projectDir) {
  if (!String(projectDir ?? "").trim()) {
    throw new Error("projectDir is required");
  }

  const seen = new Set();
  const out = [];
  // TIPS: 项目级根目录与全局根目录分开遍历，为每个技能打上 scope；
  // 项目级排在前，同名去重时优先保留项目级，保证项目内技能覆盖全局同名技能。
  /** @type {{ scope: "project" | "global", roots: string[] }[]} */
  const scopedGroups = [
    { scope: "project", roots: await collectProjectSkillRoots(projectDir) },
    { scope: "global", roots: await collectGlobalSkillRoots() },
  ];
  for (const group of scopedGroups) {
    for (const root of group.roots) {
      for (const skillDir of await findSkillDirsInRoot(root)) {
        const name = path.basename(skillDir);
        if (seen.has(name)) continue;
        seen.add(name);
        let raw = "";
        try {
          raw = await readFile(path.join(skillDir, "SKILL.md"), "utf8");
        } catch {
          raw = "";
        }
        out.push({
          name,
          path: skillDir,
          description: extractDescription(raw) ?? undefined,
          trigger: extractTrigger(raw) ?? undefined,
          scope: group.scope,
        });
      }
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 递归列出技能目录下的文件（用于技能详情的文件列表）。
 * @param {string} skillPath 技能目录绝对路径（listLocalSkills 返回的 path）
 * @returns {Promise<{ files: { relPath: string, size: number }[] }>}
 */
async function listSkillFiles(skillPath) {
  const root = String(skillPath ?? "").trim();
  if (!root) throw new Error("skillPath is required");
  if (!(await isDirectory(root))) return { files: [] };

  /** @type {{ relPath: string, size: number }[]} */
  const files = [];
  const MAX_FILES = 800;
  async function walk(dir, rel) {
    if (files.length >= MAX_FILES) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (files.length >= MAX_FILES) break;
      const abs = path.join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(abs, relPath);
      } else if (entry.isFile()) {
        if (!rel && entry.name === ".jugglework-managed-skill.json") continue;
        let size = 0;
        try {
          size = (await stat(abs)).size;
        } catch {
          size = 0;
        }
        files.push({ relPath, size });
      }
    }
  }
  await walk(root, "");
  files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return { files };
}

// SkillHub 技能市场服务地址；默认公开实例，可用 SKILLHUB_BASE_URL 覆盖。
const SKILLHUB_BASE = (process.env.SKILLHUB_BASE_URL || "https://skillhub.juggle.im").replace(/\/+$/, "");

/**
 * 判断解压目标路径是否仍位于技能目录内（zip-slip 防护）。
 * @param {string} child 归一化后的目标绝对路径
 * @param {string} parent 技能目标根目录绝对路径
 */
function isPathInside(child, parent) {
  const rel = path.relative(parent, child);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * 检索 SkillHub 技能市场。
 * @param {{ q?: string, sort?: string, namespace?: string, label?: string, page?: number, size?: number }} params
 * @returns {Promise<import("@jugglework/types/desktop-ipc").SkillHubSearchResult>}
 */
async function skillhubSearch(params = {}) {
  const { q = "", sort = "newest", namespace = "", label = "", page = 0, size = 12 } = params ?? {};
  const url = new URL(`${SKILLHUB_BASE}/api/web/skills`);
  url.searchParams.set("q", String(q ?? ""));
  url.searchParams.set("sort", String(sort ?? "newest"));
  if (namespace) url.searchParams.set("namespace", String(namespace));
  if (label) url.searchParams.set("label", String(label));
  url.searchParams.set("page", String(page ?? 0));
  url.searchParams.set("size", String(size ?? 12));
  const response = await fetch(url, { headers: { accept: "application/json" } });
  if (!response.ok) {
    throw new Error(`SkillHub search failed: HTTP ${response.status}`);
  }
  const body = await response.json();
  const data = body?.data ?? {};
  return /** @type {import("@jugglework/types/desktop-ipc").SkillHubSearchResult} */ ({
    items: Array.isArray(data.items) ? data.items : [],
    total: Number(data.total ?? 0),
    page: Number(data.page ?? page ?? 0),
    size: Number(data.size ?? size ?? 12),
  });
}

/**
 * 根据完整安装清单读取展示信息，兼容服务端的文件路径和桌面端的目录路径。
 * @param {string} projectDir 当前项目根目录，全局设置传空字符串
 * @param {Pick<import("@jugglework/types/desktop-ipc").LocalSkillCard, "path" | "name" | "scope">[]} skills 本地技能
 */
async function skillhubInstalled(projectDir, skills) {
  const roots = projectDir ? await collectProjectSkillRoots(projectDir) : [];
  const globalRoot = path.join(globalOpencodeRoot(), "skills");
  const cacheDir = path.join(app.getPath("userData"), "skillhub");
  const entries = await Promise.all(skills.map(async (skill) => {
    try {
      const name = validateSkillName(skill.name);
      const directory = path.resolve(skill.path);
      const candidates = skill.scope === "global" ? [globalRoot] : roots;
      const dir = candidates.map((root) => path.join(root, name))
        .find((dir) => dir === directory || path.join(dir, "SKILL.md") === directory);
      if (!dir) return null;
      const entry = await readSkillHubEntry(cacheDir, SKILLHUB_BASE, dir);
      return entry ? { path: skill.path, skill: entry } : null;
    } catch {
      // 本地文件被删除或旧包查询失败时，其他技能仍能正常展示。
      return null;
    }
  }));
  return entries.filter(Boolean);
}

/**
 * 从 SkillHub 下载技能包（ZIP）并安装到指定作用域的技能目录。
 * @param {{ projectDir?: string, namespace?: string, slug?: string, version?: string, scope?: "project" | "global", skill?: import("@jugglework/types/desktop-ipc").SkillHubSkill }} params
 * @returns {Promise<{ ok: boolean, installedPath?: string, skippedEntries?: string[], stdout?: string, stderr?: string, status?: number, message?: string }>}
 */
async function skillhubInstall(params = {}) {
  const projectDir = String(params?.projectDir ?? "").trim();
  const namespace = String(params?.namespace ?? "").trim();
  const slug = String(params?.slug ?? "").trim();
  const version = params?.version ? String(params.version).trim() : "";
  const scope = params?.scope === "global" ? "global" : "project";
  if (scope === "project" && !projectDir) throw new Error("projectDir is required");
  if (!namespace || !slug) throw new Error("namespace and slug are required");
  const safeSlug = validateSkillName(slug);

  const base = `${SKILLHUB_BASE}/api/web/skills/${encodeURIComponent(namespace)}/${encodeURIComponent(slug)}`;
  const downloadUrl = version
    ? `${base}/versions/${encodeURIComponent(version)}/download`
    : `${base}/download`;
  const response = await fetch(downloadUrl, { headers: { accept: "application/zip" } });
  if (!response.ok) {
    return execResult(false, "", `Download failed: HTTP ${response.status}`);
  }

  const buffer = new Uint8Array(await response.arrayBuffer());
  let files;
  try {
    files = unzipSync(buffer);
  } catch (error) {
    return execResult(false, "", `Unzip failed: ${error?.message ?? String(error)}`);
  }

  if (!files["SKILL.md"]?.length) return execResult(false, "", "Skill package is missing SKILL.md");
  const skillRoot = await ensureSkillRoot(scope, projectDir);
  const destination = path.join(skillRoot, safeSlug);
  await rm(destination, { recursive: true, force: true });
  await mkdir(destination, { recursive: true });

  const skippedEntries = [];
  let written = 0;
  for (const [entryPath, content] of Object.entries(files)) {
    // 目录项（以 / 结尾）无需单独创建，写文件时按需建目录。
    if (!entryPath || entryPath.endsWith("/")) continue;
    const target = path.join(destination, entryPath);
    // TIPS: zip-slip 防护——归一化后的目标必须仍在技能目录内，否则丢弃。
    if (!isPathInside(target, destination)) {
      skippedEntries.push(entryPath);
      continue;
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, Buffer.from(content));
    written += 1;
  }

  if (written === 0) {
    await rm(destination, { recursive: true, force: true });
    return execResult(false, "", "Skill package contained no installable files");
  }

  if (params.skill?.slug === safeSlug && params.skill.namespace === namespace) {
    // 缓存失败不改变已完成的安装结果。
    await cacheSkillHubEntry(path.join(app.getPath("userData"), "skillhub"), destination,
      Buffer.from(files["SKILL.md"]).toString("utf8"), params.skill).catch(() => {});
  }
  return {
    ok: true,
    installedPath: destination,
    skippedEntries,
    message: `Installed ${safeSlug} (${written} files)`,
  };
}

const NPM_REGISTRY_BASE = (process.env.NPM_REGISTRY_URL || "https://registry.npmjs.org").replace(/\/+$/, "");
const NPM_PACKAGE_NAME_PATTERN = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;

const NPM_README_MAX_CHARS = 200_000;

/**
 * 取 npm 包的 README 原文，供渲染端提取环境变量键建议。
 * @param {{ packageName?: string }} params
 * @returns {Promise<import("@jugglework/types/desktop-ipc").NpmPackageReadme>}
 *
 * TIPS: 只负责取原文、不做提取——提取规则连同其单测都留在渲染端 `mcp-env-hints.ts`，
 * 避免主进程再抄一份正则造成两处漂移。
 * TIPS: 建议是加速器不是前置条件——包名非法、网络失败、包不存在一律返回 found:false 的空结果，
 * 绝不抛错中断添加流程。
 */
async function npmPackageReadme(params = {}) {
  const packageName = String(params?.packageName ?? "").trim();
  const empty = { packageName, found: false, readme: "", homepage: "" };
  if (!packageName || !NPM_PACKAGE_NAME_PATTERN.test(packageName)) return empty;

  const homepage = `https://www.npmjs.com/package/${packageName}`;
  try {
    const url = `${NPM_REGISTRY_BASE}/${packageName.replace("/", "%2f")}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let body;
    try {
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) return { ...empty, homepage };
      body = await response.json();
    } finally {
      clearTimeout(timer);
    }
    const readme = typeof body?.readme === "string" ? body.readme.slice(0, NPM_README_MAX_CHARS) : "";
    return { packageName, found: Boolean(readme), readme, homepage };
  } catch {
    return { ...empty, homepage };
  }
}

async function findSkillFile(projectDir, name) {
  const safeName = validateSkillName(name);
  for (const root of await collectSkillRoots(projectDir)) {
    const direct = path.join(root, safeName, "SKILL.md");
    if (await pathExists(direct)) return direct;

    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const nested = path.join(root, entry.name, safeName, "SKILL.md");
      if (await pathExists(nested)) return nested;
    }
  }
  return null;
}

async function ensureProjectSkillRoot(projectDir) {
  if (!String(projectDir ?? "").trim()) {
    throw new Error("projectDir is required");
  }
  const opencodeRoot = path.join(projectDir, ".opencode");
  const legacy = path.join(opencodeRoot, "skill");
  const modern = path.join(opencodeRoot, "skills");
  if ((await isDirectory(legacy)) && !(await pathExists(modern))) {
    await rename(legacy, modern);
  }
  await mkdir(modern, { recursive: true });
  return modern;
}

/**
 * 解析并创建技能安装根目录。
 * @param {"project" | "global"} scope 安装作用域
 * @param {string} projectDir 工作区目录；全局安装时忽略
 */
async function ensureSkillRoot(scope, projectDir) {
  if (scope === "global") {
    const root = path.join(globalOpencodeRoot(), "skills");
    await mkdir(root, { recursive: true });
    return root;
  }
  return ensureProjectSkillRoot(projectDir);
}

function engineDoctor(options = {}) {
  return runtimeManager.engineDoctor(options);
}

function activeWindowFromEvent(event) {
  return BrowserWindow.fromWebContents(event.sender) ?? mainWindow ?? undefined;
}

function macosVibrancyForCurrentTheme() {
  return nativeTheme.shouldUseDarkColors ? "under-window" : "sidebar";
}

function applyNativeTheme(mode) {
  nativeTheme.themeSource = mode;

  if (process.platform === "win32") {
    mainWindow?.setTitleBarOverlay(windowsTitleBarOverlay(nativeTheme.shouldUseDarkColors));
    return true;
  }

  if (process.platform !== "darwin") {
    return true;
  }

  mainWindow?.setVibrancy(macosVibrancyForCurrentTheme());
  mainWindow?.setBackgroundColor("#00000001");

  return true;
}

async function executeRemoteControlStopAll() {
  remoteControlSleepController.setAuthorized(false);
  remoteControlSleepController.setPreventSleepWhileWaiting(false);
  return remoteControlLifecycleManager.disable();
}

async function cancelRemoteControlPendingWork() {
  const managedRuntimeClient = createManagedRuntimeClient({
    getAccess: () => runtimeManager.managedServerAccess(),
    fetcher: mainProcessFetch,
  });
  await managedRuntimeClient.postJson("/remote-control/pending/cancel-all", {
    commandCorrelationId: randomUUID(),
  });
}

const remoteControlLifecycleManager = createRemoteControlLifecycleManager({
  getAgent: () => remoteControlAgent ?? { status: stoppedRemoteControlAgentStatus },
  disableSettings: () => remoteControlSettingsStore.disable(),
  enableSettings: () => remoteControlSettingsStore.update({ enabled: true }),
  applyLocalEffects: (settings) => {
    remoteControlSleepController.setPreventSleepWhileWaiting(settings.enabled && settings.preventSleepWhileWaiting);
    applyRemoteControlLocalEffects(settings);
  },
  cancelPendingWork: cancelRemoteControlPendingWork,
  synchronizePendingPolicy: () => remoteControlPendingPolicy.synchronize(),
  logger: remoteEventDiagnostics,
});

// Desktop IPC command registry. Every command invokable from the renderer's
// desktopBridge Proxy (apps/app/src/app/lib/desktop.ts) has exactly one
// entry here; handlers receive the ipcMain event followed by the renderer
// arguments. The @type below asserts this registry against the shared
// DesktopCommandMap contract (packages/types/src/desktop-ipc.ts): a missing,
// extra, or renamed command fails `pnpm --filter @jugglework/desktop
// typecheck:electron`.
/** @type {import("@jugglework/types/desktop-ipc").DesktopCommandHandlers<import("electron").IpcMainInvokeEvent>} */
const desktopCommandHandlers = {
  "meetingScreenSources": (event, requestId) => meetingScreenPicker.list(event, requestId),
  "meetingScreenChoose": (event, requestId, sourceId) => meetingScreenPicker.choose(event, requestId, sourceId),
  "meetingDiagnosticsGet": async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可读取会议诊断");
    return readMeetingNativeDiagnostics();
  },
  "meetingMediaPermission": async (event, kind, prompt) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可申请设备权限");
    return requestMeetingPermission(kind, prompt);
  },
  "meetingPrivacySettings": async (event, kind) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可打开隐私设置");
    const panes = { camera: "Privacy_Camera", microphone: "Privacy_Microphone", screen: "Privacy_ScreenCapture" };
    if (!Object.hasOwn(panes, kind)) throw new Error("无效权限类型");
    if (process.platform === "darwin") await shell.openExternal("x-apple.systempreferences:com.apple.preference.security?" + panes[kind]);
    else if (process.platform === "win32" && kind !== "screen") await shell.openExternal(kind === "camera" ? "ms-settings:privacy-webcam" : "ms-settings:privacy-microphone");
    else throw new Error("请在系统设置中手动打开对应的隐私权限页面。");
  },
  "meetingConfigGet": async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可读取会议配置");
    const filePath = process.env.JUGGLEWORK_MEETING_CONFIG?.trim() || (app.isPackaged ? path.join(app.getPath("userData"), "meeting.json") : path.join(__dirname, "../config/meeting.json"));
    return { ...await readMeetingConfig(filePath), collabAnnotation: meetingCollabAnnotationDevEnabled({
      platform: process.platform, isPackaged: app.isPackaged, flag: process.env.JUGGLEWORK_MEETING_COLLAB_ANNOTATION }) };
  },
  "meetingMiniReady": async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可初始化会议小窗");
    meetingCompact?.markReady();
  },
  "meetingShareCaptureId": async (event) => meetingScreenPicker.readCaptureId(event),
  "meetingShareCaptureRelease": async (event, captureId) => { meetingScreenPicker.releaseCapture(event, captureId); },
  "meetingSharePresentation": async (event, sharing, captureId, keepMeetingVisible = false) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame ||
        typeof sharing !== 'boolean' || typeof keepMeetingVisible !== 'boolean' ||
        (keepMeetingVisible && (!sharing || captureId !== undefined)) ||
        (captureId !== undefined && (typeof captureId !== 'string' || !sharing)))
      throw new Error('Invalid meeting presentation request');
    if (captureId !== undefined && captureId !== meetingScreenPicker.readCaptureId(event)) return;
    meetingCompact?.setSharing(sharing, meetingScreenPicker.sourceForCapture(captureId), keepMeetingVisible);
  },
  "meetingWindowState": async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可读取会议窗口状态");
    return { compact: meetingCompact?.isCompact() ?? false };
  },
  "meetingWindowFocus": async (event, target) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可切换会议窗口");
    if (target !== "main" && target !== "meeting") throw new Error("无效窗口目标");
    if (target === "meeting") meetingCompact?.restore();
    const window = target === "main" ? mainWindow : meetingWindow;
    if (!window || window.isDestroyed()) throw new Error("会议窗口已关闭");
    if (target === "main" && meetingWindow && !meetingWindow.isDestroyed()) meetingWindow.hide();
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  },
  "meetingWhiteboardOpen": (event, input) => meetingWhiteboard.open(event, input),
  "meetingWhiteboardSave": (event, input) => meetingWhiteboard.save(event, input),
  "meetingWhiteboardExport": (event, input) => meetingWhiteboard.exportFile(event, input),
  "meetingAnnotationState": async (event) => meetingAnnotation.state(event),
  "meetingWindowShareTarget": async (event) => meetingScreenPicker.readSharedWindow(event),
  "meetingWindowShareReady": async (event, input) => reportMeetingWindowShareReady(event, input, meetingAnnotation, meetingScreenPicker),
  "meetingAnnotationOpen": (event, expectedSpace) => meetingAnnotation.open(event, expectedSpace),
  "meetingAnnotationClose": async (event, input) => meetingAnnotation.close(event, { shareStopped: input?.shareStopped === true }),
  "meetingSemanticAnnotationWrite": (event, input) => meetingAnnotation.writeSemantic(event, input),
  "meetingAnnotationCollabStart": async (event, expectedSpace) => meetingAnnotation.collabStart(event, expectedSpace),
  "meetingAnnotationCollabScene": (event, input) => meetingAnnotation.collabScene(event, input),
  "juggleGameOpen": async (event, workspaceId, lease) => {
    assertJuggleGameHost(event);
    pendingGameLease = lease;
    const game = runtimeManager.gameWorkspace(workspaceId);
    if (game) {
      const binding = (await indexedGames(app.getPath("userData"))).find(entry =>
        entry.workspaceId === workspaceId && entry.root === game.path && entry.gameProjectId === game.gameProjectId);
      if (pendingGameLease !== lease) throw new Error("游戏工坊已切换");
      return gameRouter.open(workspaceId, workspaceId, lease, { path: game.path, gameProjectId: game.gameProjectId, file: binding?.file });
    }
    const gameWorkspaceId = await ensureGameWorkspace(workspaceId);
    if (pendingGameLease !== lease) throw new Error("游戏工坊已切换");
    return gameRouter.open(workspaceId, gameWorkspaceId, lease);
  },
  "juggleGameAction": async (event, lease, input) => {
    assertJuggleGameHost(event);
    return gameRouter.act(lease, input);
  },
  "juggleGameLayout": async (event, lease, rect) => {
    assertJuggleGameHost(event);
    juggleGameRuntime.layout(lease, rect);
  },
  "juggleGameClose": async (event, lease) => {
    assertJuggleGameHost(event);
    if (pendingGameLease === lease) pendingGameLease = null;
    gameRouter.forget(lease);
    juggleGameRuntime.close(lease);
  },
  "toonFactoryOpen": async (event, ...args) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可打开漫剧工厂");
    return toonFactoryRuntime.open(args[0]);
  },
  "toonFactoryHide": async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可隐藏漫剧工厂");
    toonFactoryRuntime.hide();
  },
  "toonFactoryClose": async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可关闭漫剧工厂");
    await toonFactoryRuntime.close();
  },
  "toonFactoryCloseAndClearGrants": async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可撤销漫剧工厂授权");
    await toonFactoryRuntime.close();
    await toonFactoryRuntime.clearAllProjectGrants();
  },
  "toonFactoryRestart": async (event, ...args) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可重启漫剧工厂");
    return toonFactoryRuntime.restart(args[0]);
  },
  "toonFactoryLayout": async (event, ...args) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可控制漫剧工厂");
    toonFactoryRuntime.layout(args[0]);
  },
  "toonFactorySnapshot": async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可捕获漫剧工厂画面");
    return toonFactoryRuntime.snapshot();
  },
  "toonFactoryStatus": async (event, ...args) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可读取模块状态");
    return toonFactoryRuntime.state();
  },
  "toonFactoryProjectState": async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可读取漫剧项目");
    return toonFactoryRuntime.projectState();
  },
  "toonFactoryEnter": async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可进入漫剧工厂");
    return toonFactoryRuntime.enter();
  },
  "toonFactoryChooseProject": async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可选择漫剧项目");
    return toonFactoryRuntime.chooseProject();
  },
  "toonFactoryOpenProject": async (event, ...args) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可打开漫剧项目");
    return toonFactoryRuntime.openProject(args[0]);
  },
  "toonFactoryAuthorizeProject": async (event, ...args) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可授权漫剧项目");
    return toonFactoryRuntime.authorizeProject(args[0]);
  },
  "toonFactoryRenameProject": async (event, ...args) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可重命名漫剧项目");
    return toonFactoryRuntime.renameProject(args[0], args[1]);
  },
  "toonFactoryRemoveProject": async (event, ...args) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可移除漫剧项目");
    return toonFactoryRuntime.removeProject(args[0]);
  },
  "desktopRemoteControlSettingsRead": async (event) => {
      void event;
      return remoteControlSettingsStore.read();
  },
  "desktopRemoteControlSettingsUpdate": async (event, ...args) => {
      if (args[0]?.enabled === false) return remoteControlLifecycleManager.disable();
      if (args[0]?.enabled === true) {
        const patch = args[0];
        return remoteControlLifecycleManager.enableExisting(() => remoteControlSettingsStore.update(patch));
      }
      const settings = await remoteControlSettingsStore.update(args[0] ?? {});
      remoteControlSleepController.setPreventSleepWhileWaiting(settings.enabled && settings.preventSleepWhileWaiting);
      return reconcilePersistedRemoteControlSettings({
        settings,
        applyLaunchAtLogin,
        updateBackgroundIndicator: updateRemoteControlBackgroundIndicator,
        refreshLocalSettings: () => remoteControlAgent?.refreshLocalSettings(),
        synchronizePendingPolicy: () => remoteControlPendingPolicy.synchronize(),
      });
  },
  "desktopRemoteControlStopAll": async (event) => {
      void event;
      return executeRemoteControlStopAll();
  },
  "desktopRemoteControlContextSync": async (event, ...args) => {
      if (!remoteControlAgent) return stoppedRemoteControlAgentStatus();
      const status = await remoteControlPendingPolicy.syncContext(args[0], (input) => remoteControlAgent.syncContext(input));
      return remoteControlLifecycleManager.project(status);
  },
  "syncFileWindowDesktopConfig": async (event, input) => {
      if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame)
        throw new Error("仅主窗口可同步文件模式配置");
      fileContextBootstrap.invalidate();
      const sync=()=>changeCodeReviewContext(()=>fileWindowDesktopContext.sync(input));
      if(process.platform!=='win32')return sync();
      assertWindowsControlOwner(event);
      const generation=++windowsPolicyGeneration;
      const {desktopScope}=await import('./windows-use-policy.mjs');
      if(generation!==windowsPolicyGeneration)return;
      const next=desktopScope(input);
      if(next.blocked||next.principal!==windowsPrincipal)invalidateWindowsPolicy();
      try{
        await sync();
        if(generation!==windowsPolicyGeneration)return;
        assertWindowsControlOwner(event);
        windowsPrincipal=next.principal;windowsPolicyBlocked=next.blocked;windowsPersistent=next.persistent;
      }catch(error){if(generation===windowsPolicyGeneration)invalidateWindowsPolicy();throw error;}
  },
  "invalidateFileWindowProviderCatalog": async (event) => {
      if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame)
        throw new Error("仅主窗口可通知文件模式模型目录变化");
      for (const window of fileWindows.windows()) {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send("jugglework:file-window:provider-catalog-changed");
      }
  },
  "desktopRemoteControlEnroll": async (event, ...args) => {
      if (!remoteControlAgent) return stoppedRemoteControlAgentStatus();
      remoteControlLifecycleManager.assertMutationAvailable();
      return remoteControlLifecycleManager.project(await remoteControlAgent.enroll(args[0]));
  },
  "desktopRemoteControlReregisterAndEnable": async (event, ...args) => {
      void event;
      if (!remoteControlAgent) {
        return {
          ok: false,
          status: stoppedRemoteControlAgentStatus(),
          error: { code: "startup_failed", message: "Remote control is unavailable. Try again.", retryable: true },
        };
      }
      return remoteControlLifecycleManager.reregisterAndEnable(args[0]);
  },
  "desktopRemoteControlCredentialDelete": async (event) => {
      void event;
      if (!remoteControlAgent) return stoppedRemoteControlAgentStatus();
      remoteControlLifecycleManager.assertMutationAvailable();
      return remoteControlLifecycleManager.project(await remoteControlAgent.deleteCredential());
  },
  "desktopRemoteControlStatusRead": async (event) => {
      void event;
      return remoteControlAgent ? remoteControlLifecycleManager.status() : stoppedRemoteControlAgentStatus();
  },
  "workspaceBootstrap": async (event, ...args) => {
      return workspaceStore.readWorkspaceState();
  },
  "workspaceSetSelected": async (event, ...args) => {
      return changeCodeReviewContext(() => workspaceStore.setSelectedWorkspace(typeof args[0] === "string" ? args[0] : ""));
  },
  "workspaceSetRuntimeActive": async (event, ...args) => {
      studio.invalidate();
      return workspaceStore.setRuntimeActiveWorkspace(typeof args[0] === "string" && args[0].trim() ? args[0] : null);
  },
  "workspaceCreate": async (event, ...args) => {
      return workspaceActivityWatcher.mutate(() => workspaceStore.createWorkspace(args[0] ?? {}));
  },
  "workspaceCreateRemote": async (event, ...args) => {
      return workspaceStore.createRemoteWorkspace(args[0] ?? {});
  },
  "workspaceUpdateRemote": async (event, ...args) => {
      return workspaceStore.updateRemoteWorkspace(args[0] ?? {});
  },
  "workspaceUpdateDisplayName": async (event, ...args) => {
      return workspaceStore.updateWorkspaceDisplayName(args[0] ?? {});
  },
  "workspaceForget": async (event, ...args) => {
      codeReviewWorkbenchIPC.invalidate();
      const workspaceId = String(args[0] ?? "").trim();
      juggleGameRuntime.forget(workspaceId);
      for (const [id, game] of gameWorkspaces) {
        if (id === workspaceId || game.sourceId === workspaceId) { juggleGameRuntime.forget(id); gameWorkspaces.delete(id); }
      }
      if (toonFactoryRuntime.state().workspaceId === workspaceId) await toonFactoryRuntime.close();
      await toonFactoryRuntime.clearProjectGrants(workspaceId);
      return changeCodeReviewContext(() => workspaceActivityWatcher.mutate(() => workspaceStore.forgetWorkspace(workspaceId)));
  },
  "workspaceAddAuthorizedRoot": async (event, ...args) => {
      return workspaceStore.addAuthorizedRoot(args[0] ?? {});
  },
  "workspaceJuggleWorkRead": async (event, ...args) => {
      return workspaceStore.readWorkspaceJuggleWorkConfig(String(args[0]?.workspacePath ?? "").trim());
  },
  "workspaceJuggleWorkWrite": async (event, ...args) => {
      return workspaceStore.writeWorkspaceJuggleWorkConfig(
        String(args[0]?.workspacePath ?? "").trim(),
        args[0]?.config ?? workspaceStore.defaultWorkspaceJuggleWorkConfig(""),
      );
  },
  "workspaceExportConfig": async (event, ...args) => {
      return workspaceStore.exportConfig(args[0] ?? {});
  },
  "workspaceImportConfig": async (event, ...args) => {
      return workspaceActivityWatcher.mutate(() => workspaceStore.importConfig(args[0] ?? {}));
  },
  "opencodeCommandList": async (event, ...args) => {
      return listCommandNames(String(args[0]?.scope ?? "").trim(), String(args[0]?.projectDir ?? "").trim());
  },
  "opencodeCommandWrite": async (event, ...args) => {
      return writeCommandFile(
        String(args[0]?.scope ?? "").trim(),
        String(args[0]?.projectDir ?? "").trim(),
        args[0]?.command ?? {},
      );
  },
  "opencodeCommandDelete": async (event, ...args) => {
      return deleteCommandFile(
        String(args[0]?.scope ?? "").trim(),
        String(args[0]?.projectDir ?? "").trim(),
        String(args[0]?.name ?? "").trim(),
      );
  },
  "engineStart": async (event, ...args) => {
      const projectDir = String(args[0] ?? "").trim();
      const options = args[1] ?? {};
      return runtimeManager.engineStart(projectDir, options);
  },
  "prepareFreshRuntime": async (event, ...args) => {
      return runtimeManager.prepareFreshRuntime();
  },
  "runtimeBootstrap": async (event, ...args) => {
      return ensureRuntimeBootstrap();
  },
  "runtimeStatus": async (event, ...args) => {
      return runtimeIpcHandlers.runtimeStatus();
  },
  "workspaceActivate": async (event, ...args) => {
      return runtimeIpcHandlers.workspaceActivate(args[0]);
  },
  "engineStop": async (event, ...args) => {
      return runtimeManager.engineStop();
  },
  "engineDispose": async (event, ...args) => {
      return runtimeIpcHandlers.engineDispose(args[0]);
  },
  "engineRestart": async (event, ...args) => {
      return runtimeManager.engineRestart(args[0] ?? {});
  },
  "engineInfo": async (event, ...args) => {
      return runtimeManager.engineInfo();
  },
  "engineDoctor": async (event, ...args) => {
      return engineDoctor(args[0]);
  },
  "engineInstall": async (event, ...args) => {
      return runtimeManager.engineInstall();
  },
  "appBuildInfo": async (event, ...args) => {
      return {
        version: app.getVersion(),
        gitSha: process.env.JUGGLEWORK_GIT_SHA ?? null,
        buildEpoch: process.env.JUGGLEWORK_BUILD_EPOCH ?? null,
        juggleworkDevMode: process.env.JUGGLEWORK_DEV_MODE === "1",
      };
  },
  "desktopNotificationShow": async (event, ...args) => {
      return showDesktopNotification(args[0] ?? {});
  },
  "getUiControlBridgeInfo": async (event, ...args) => {
      try {
        const raw = await readFile(path.join(app.getPath("userData"), "jugglework-ui-control.json"), "utf8");
        return JSON.parse(raw);
      } catch {
        return null;
      }
  },
  "getJuggleWorkUiMcpCommand": async (event, ...args) => {
      const bundledPath = app.isPackaged
        ? await installBundledUiControlMcp({
            resourcesPath: process.resourcesPath,
            userDataPath: app.getPath("userData"),
            version: app.getVersion(),
          })
        : undefined;
      return getJuggleWorkUiMcpCommand({
        packaged: app.isPackaged,
        executablePath: process.execPath,
        resourcesPath: process.resourcesPath,
        bundledPath,
      });
  },
  "windowsComputerUse": async (event, request) => {
    assertWindowsControlOwner(event);
    if(request?.action==='desktop-status')return desktopUseStatus();
    if(request?.action==='desktop-toggle'){
      if(!mainWindow.isFocused()||typeof request.enabled!=='boolean'||(request.enabled&&desktopUseStatus().blocked))throw Error('CHAT_DENIED');
      if(request.enabled){
        if(!desktopUseEnabled)writeFileSync(desktopUseFlag(),'1',{flag:'wx',mode:0o600});
        desktopUseEnabled=true;
      }else{
        desktopUseEnabled=false;windowsPane=undefined;
        void windowsBroker?.then(b=>b.revoke('POLICY_DISABLED'),()=>{});
        if(existsSync(desktopUseFlag()))unlinkSync(desktopUseFlag());
      }
      return desktopUseStatus();
    }
    if(request?.action==='chat-available'&&!desktopUseStatus().available)return {available:false};
    if(request?.action==='status'&&process.env.JW_CUA_LEGACY!=='1')return {paired:false,disabled:true};
    if(request?.action==='chat-open'){
      if(!mainWindow.isFocused()||typeof request.pane!=='string'||request.pane.length!==36)throw Error('CHAT_PANE_REQUIRED');
      windowsPane=request.pane;
    }
    const broker=await getWindowsBroker(event);
    assertWindowsControlOwner(event);
    if(['chat-open','chat-approve','chat-resume'].includes(request?.action)&&!mainWindow?.isFocused())throw Error('请在当前聊天确认');
    return broker.settings(request);
  },
  "getComputerUseMcpCommand": async (event, ...args) => {
      if(process.platform==='win32') return process.env.JW_CUA_LEGACY==='1'?(await getWindowsBroker(event)).command(windowsPipe):null;
      return getComputerUseMcpCommand();
  },
  "checkComputerUsePermissions": async (event, ...args) => {
      // Spawn --check → fresh TCC read → always accurate.
      return checkComputerUsePermissions();
  },
  "listRunningApps": async (event, ...args) => {
      // Running regular macOS apps for composer @App mentions.
      return listRunningApps();
  },
  "openComputerUsePermissionSetup": async (event, ...args) => {
      // Open the GUI app. Returns immediately — React shows "verify" CTA.
      await openComputerUseSetupApp();
      // Return a fresh check so the UI shows the current state.
      return checkComputerUsePermissions();
  },
  "openComputerUsePermissionSettings": async (event, ...args) => {
      // Legacy: open the setup app (same as above).
      await openComputerUseSetupApp();
      return checkComputerUsePermissions();
  },
  "getJuggleWorkUiMcpEnvironment": async (event, ...args) => {
      return getJuggleWorkUiMcpEnvironment(app.getPath("userData"));
  },
  "getDesktopBootstrapConfig": async (event, ...args) => {
      return workspaceStore.getDesktopBootstrapConfig();
  },
  "debugDesktopBootstrapConfig": async (event, ...args) => {
      return workspaceStore.debugDesktopBootstrapConfig();
  },
  "clearDesktopBootstrapConfig": async (event, ...args) => {
      return workspaceStore.clearDesktopBootstrapConfig();
  },
  "setDesktopBootstrapConfig": async (event, ...args) => {
      return workspaceStore.setDesktopBootstrapConfig(args[0] ?? {});
  },
  "connectLinkVerify": async (event, ...args) => {
      // Read-only check — parses + verifies the deep link, writes nothing.
      // Replay is surfaced here too so an already-used link gets its refusal
      // before the user is ever shown a confirmation.
      const verified = await previewConnectLink(String(args[0] ?? ""));
      if (verified.ok === false) return verified;
      if (verified.transport === "signed" && await connectLinkReplayGuard.has(verified.claims.jti)) {
        return { ok: false, code: "replayed", message: "This connect link was already used on this machine." };
      }
      return verified;
  },
  "connectLinkAccept": async (event, ...args) => {
      // The renderer passes the raw URL back after the user confirmed; claims
      // shaped in the renderer are never trusted (desktop-ipc trust boundary).
      const verified = await acceptConnectLink(String(args[0] ?? ""));
      if (verified.ok === false) return verified;
      if (verified.transport === "exchange") {
        const config = await persistConnectLinkClaims(verified.claims);
        return { ok: true, config };
      }
      if (await connectLinkReplayGuard.has(verified.claims.jti)) {
        return { ok: false, code: "replayed", message: "This connect link was already used on this machine." };
      }
      // Consume before mutation. If the replay ledger cannot be persisted,
      // fail closed and leave the existing bootstrap untouched.
      if (!(await connectLinkReplayGuard.remember(verified.claims.jti))) {
        return { ok: false, code: "replayed", message: "This connect link was already used on this machine." };
      }
      const config = await persistConnectLinkClaims(verified.claims);
      return { ok: true, config };
  },
  "nukeJuggleWorkAndOpencodeConfigPreview": async (event, ...args) => {
      return buildNukeManifest({
        env: process.env,
        homedir: os.homedir(),
        platform: process.platform,
        preserveBootstrap: args[0]?.preserveBootstrap !== false,
        userDataPath: app.getPath("userData"),
      });
  },
  "nukeJuggleWorkAndOpencodeConfigAndExit": async (event, ...args) => {
      return executeNukeFreshStart({
        app,
        session,
        runtimeManager,
        uiControlServer,
        removeWindowsBrandShortcut,
      }, { preserveBootstrap: args[0]?.preserveBootstrap !== false });
  },
  "sandboxStart": async (event, ...args) => {
      return runtimeManager.sandboxStart(args[0] ?? {});
  },
  "sandboxDoctor": async (event, ...args) => {
      return runtimeManager.sandboxDoctor();
  },
  "sandboxStop": async (event, ...args) => {
      return runtimeManager.sandboxStop(String(args[0] ?? "").trim());
  },
  "sandboxCleanupJuggleWorkContainers": async (event, ...args) => {
      return runtimeManager.sandboxCleanupJuggleWorkContainers();
  },
  "sandboxDebugProbe": async (event, ...args) => {
      return runtimeManager.sandboxDebugProbe();
  },
  "juggleworkServerInfo": async (event, ...args) => {
      return runtimeManager.juggleworkServerInfo();
  },
  "juggleworkServerRestart": async (event, ...args) => {
      return runtimeManager.juggleworkServerRestart(args[0] ?? {});
  },
  "pickDirectory": async (event, ...args) => {
      const options = args[0] ?? {};
      /** @type {import("electron").OpenDialogOptions["properties"]} */
      const properties = options.multiple
        ? ["openDirectory", "createDirectory", "multiSelections"]
        : ["openDirectory", "createDirectory"];
      const result = await dialog.showOpenDialog(activeWindowFromEvent(event), {
        title: options.title,
        defaultPath: options.defaultPath,
        properties,
      });
      if (result.canceled) return null;
      return options.multiple ? result.filePaths : (result.filePaths[0] ?? null);
  },
  /** 从工作流打开已经交付的本机文件，复用文件浏览器的分组和标签。 */
  "openWorkflowResult": async (event, input) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("仅主窗口可打开工作流成果");
    const target = await resolveWorkflowResultFile(await runtimeManager.juggleworkServerInfo(), input, nodeFetch);
    if (isSupportedFileWindowPath(target)) await fileWindows.openLocal(target);
    else shell.showItemInFolder(target);
  },
  /** 只从原生选择框读取单个工作流文件，限制原始字节数。 */
  "pickWorkflow": async (event) => {
    const result = await dialog.showOpenDialog(activeWindowFromEvent(event), {
      title: "导入工作流文件", properties: ["openFile"], filters: [{ name: "工作流", extensions: ["json"] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return readWorkflowFile(result.filePaths[0]);
  },
  "pickFile": async (event, ...args) => {
      const options = args[0] ?? {};
      /** @type {import("electron").OpenDialogOptions["properties"]} */
      const properties = options.multiple ? ["openFile", "multiSelections"] : ["openFile"];
      const result = await dialog.showOpenDialog(activeWindowFromEvent(event), {
        title: options.title,
        defaultPath: options.defaultPath,
        filters: options.filters,
        properties,
      });
      if (result.canceled) return null;
      return options.multiple ? result.filePaths : (result.filePaths[0] ?? null);
  },
  "saveFile": async (event, ...args) => {
      const options = args[0] ?? {};
      const result = await dialog.showSaveDialog(activeWindowFromEvent(event), {
        title: options.title,
        defaultPath: options.defaultPath,
        filters: options.filters,
      });
      return result.canceled ? null : (result.filePath ?? null);
  },
  "saveArtifactCopy": async (event, options) => {
    const original = await resolveArtifactExternalSource(fileHostClient, options.workspaceRoot, options.relativePath);
    return saveArtifactFileCopy({
      workspaceRoot: original ? path.dirname(original) : options.workspaceRoot,
      relativePath: original ? path.basename(original) : options.relativePath,
      assertDestination: async (destination) => { await fileHostClient.postJson("/office/check-copy-target", { path: destination }); },
      choosePath: async (name) => {
        const result = await dialog.showSaveDialog(activeWindowFromEvent(event), {
          title: options.title,
          defaultPath: name,
        });
        return result.canceled ? null : result.filePath ?? null;
      },
    });
  },
  "saveFileContent": async (event, ...args) => {
      const options = args[0] ?? {};
      const dataBase64 = typeof options.dataBase64 === "string" ? options.dataBase64.trim() : "";
      if (!dataBase64 || dataBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(dataBase64)) {
        throw new Error("File content must be valid base64 data.");
      }
      const data = Buffer.from(dataBase64, "base64");
      if (data.byteLength === 0 || data.byteLength > 50 * 1024 * 1024) {
        throw new Error("File content must be between 1 byte and 50 MB.");
      }
      const result = await dialog.showSaveDialog(activeWindowFromEvent(event), {
        title: options.title,
        defaultPath: options.defaultPath,
        filters: options.filters,
      });
      if (result.canceled || !result.filePath) return null;
      if (options.atomic) {
        await writeAtomicFile(result.filePath, data);
      } else {
        await writeFile(result.filePath, data);
      }
      return result.filePath;
  },
  "importSkill": async (event, ...args) => {
      const projectDir = String(args[0] ?? "").trim();
      const sourceDir = String(args[1] ?? "").trim();
      const overwrite = args[2]?.overwrite === true;
      const scope = args[2]?.scope === "global" ? "global" : "project";
      if (!sourceDir || (scope === "project" && !projectDir)) {
        throw new Error(scope === "global" ? "sourceDir is required" : "projectDir and sourceDir are required");
      }
      const skillRoot = await ensureSkillRoot(scope, projectDir);
      const name = validateSkillName(path.basename(sourceDir));
      const destination = path.join(skillRoot, name);
      if (await pathExists(destination)) {
        if (!overwrite) {
          return execResult(false, "", `Skill already exists at ${destination}`);
        }
        await rm(destination, { recursive: true, force: true });
      }
      await cp(sourceDir, destination, { recursive: true });
      return execResult(true, `Imported skill to ${destination}`);
  },
  "installSkillTemplate": async (event, ...args) => {
      const projectDir = String(args[0] ?? "").trim();
      const name = validateSkillName(args[1]);
      const content = String(args[2] ?? "");
      const overwrite = args[3]?.overwrite === true;
      const skillRoot = await ensureProjectSkillRoot(projectDir);
      const destination = path.join(skillRoot, name);
      if (await pathExists(destination)) {
        if (!overwrite) {
          return execResult(false, "", `Skill already exists at ${destination}`);
        }
        await rm(destination, { recursive: true, force: true });
      }
      await mkdir(destination, { recursive: true });
      await writeFile(path.join(destination, "SKILL.md"), content, "utf8");
      return execResult(true, `Installed skill to ${destination}`);
  },
  "listLocalSkills": async (event, ...args) => {
      return listLocalSkills(String(args[0] ?? "").trim());
  },
  "readLocalSkill": async (event, ...args) => {
      const projectDir = String(args[0] ?? "").trim();
      const skillPath = await findSkillFile(projectDir, args[1]);
      if (!skillPath) {
        throw new Error("Skill not found");
      }
      return { path: skillPath, content: await readFile(skillPath, "utf8") };
  },
  "writeLocalSkill": async (event, ...args) => {
      const projectDir = String(args[0] ?? "").trim();
      const skillPath = await findSkillFile(projectDir, args[1]);
      if (!skillPath) {
        return execResult(false, "", "Skill not found");
      }
      const content = String(args[2] ?? "");
      const next = content.endsWith("\n") ? content : `${content}\n`;
      await writeFile(skillPath, next, "utf8");
      return execResult(true, `Saved skill ${path.basename(path.dirname(skillPath))}`);
  },
  "uninstallSkill": async (event, ...args) => {
      const projectDir = String(args[0] ?? "").trim();
      const skillPath = await findSkillFile(projectDir, args[1]);
      if (!skillPath) {
        return execResult(false, "", "Skill not found in .opencode/skills or .claude/skills");
      }
      await rm(path.dirname(skillPath), { recursive: true, force: true });
      return execResult(true, `Removed skill ${args[1]}`);
  },
  "listSkillFiles": async (event, ...args) => {
      return listSkillFiles(String(args[0] ?? "").trim());
  },
  "skillhubSearch": async (event, ...args) => {
      return skillhubSearch(args[0] ?? {});
  },
  "skillhubInstalled": async (event, projectDir, skills) => skillhubInstalled(projectDir, skills),
  "skillhubInstall": async (event, ...args) => {
      return skillhubInstall(args[0] ?? {});
  },
  "npmPackageReadme": async (event, ...args) => {
      return npmPackageReadme(args[0] ?? {});
  },
  "getGitBranch": async (event, ...args) => {
      return getGitBranch(String(args[0] ?? "").trim());
  },
  "readProjectInstructions": async (event, ...args) => {
      const projectDir = String(args[0] ?? "").trim();
      if (!projectDir) throw new Error("projectDir is required");
      const filePath = path.join(projectDir, "AGENTS.md");
      let content = "";
      let exists = false;
      try {
        content = await readFile(filePath, "utf8");
        exists = true;
      } catch {
        content = "";
        exists = false;
      }
      return { path: filePath, exists, content };
  },
  "writeProjectInstructions": async (event, ...args) => {
      const projectDir = String(args[0] ?? "").trim();
      if (!projectDir) throw new Error("projectDir is required");
      const content = String(args[1] ?? "");
      const filePath = path.join(projectDir, "AGENTS.md");
      const next = content.endsWith("\n") || content === "" ? content : `${content}\n`;
      await writeFile(filePath, next, "utf8");
      return execResult(true, `Saved ${filePath}`);
  },
  "updaterEnvironment": async (event, ...args) => {
      const executablePath = app.isPackaged ? app.getPath("exe") : process.execPath;
      return {
        supported: true,
        reason: null,
        executablePath,
        appBundlePath:
          process.platform === "darwin"
            ? path.resolve(executablePath, "../../..")
            : path.dirname(executablePath),
      };
  },
  "readOpencodeConfig": async (event, ...args) => {
      return readOpencodeConfig(String(args[0] ?? "").trim(), String(args[1] ?? "").trim());
  },
  "writeOpencodeConfig": async (event, ...args) => {
      return writeOpencodeConfig(
        String(args[0] ?? "").trim(),
        String(args[1] ?? "").trim(),
        String(args[2] ?? ""),
      );
  },
  "resetJuggleWorkState": async (event, ...args) => {
      juggleGameRuntime.close();
      await toonFactoryRuntime.close();
      await toonFactoryRuntime.clearAllProjectGrants();
      return workspaceActivityWatcher.mutate(() => workspaceStore.resetJuggleWorkState());
  },
  "resetOpencodeCache": async (event, ...args) => {
      return { removed: [], missing: [], errors: [] };
  },
  "opencodeMcpAuth": async (event, ...args) => {
      return runtimeManager.opencodeMcpAuth(String(args[0] ?? "").trim(), String(args[1] ?? "").trim());
  },
  "setWindowDecorations": async (event, ...args) => {
      return undefined;
  },
  "__openPath": async (event, ...args) => {
      const target = String(args[0] ?? "").trim();
      if (!target) return "Path is required.";
      return shell.openPath(target);
  },
  "__revealItemInDir": async (event, ...args) => {
      const target = String(args[0] ?? "").trim();
      if (!target) return "Path is required.";
      if (existsSync(target)) {
        shell.showItemInFolder(target);
        return undefined;
      }
      // The exact file may not exist yet (or path is slightly off); fall back to
      // opening the containing directory so the user still lands in the right place.
      const parent = path.dirname(target);
      if (parent && parent !== target && existsSync(parent)) {
        const error = await shell.openPath(parent);
        return error && error.trim() ? error : undefined;
      }
      return `Could not find "${target}" on disk.`;
  },
  "__getFileIcon": async (event, ...args) => {
      const target = String(args[0] ?? "").trim();
      if (!target) return null;
      const requestedSize = args[1];
      /** @type {"small" | "normal" | "large"} */
      let validSize = "normal";
      if (requestedSize === "small" || requestedSize === "normal" || requestedSize === "large") {
        validSize = requestedSize;
      }
      try {
        const image = await app.getFileIcon(target, { size: validSize });
        return image.isEmpty() ? null : image.toDataURL();
      } catch {
        return null;
      }
  },
  "__applyBrandAppName": async (event, ...args) => {
    currentDisplayAppName = applyBrandAppName(args[0], {
      fallbackName: APP_NAME,
      platform: process.platform,
      updateElectronAppName: process.platform === "darwin",
      runtimeProcess: process,
      app,
      applicationMenu,
      window: mainWindow,
    });
    if (process.platform === "win32") {
      await registerWindowsDisplayShortcut();
    }
    return { ok: true, appName: currentDisplayAppName };
  },
  "__applyBrandIcon": async (event, ...args) => {
      const value = args[0] === null ? null : String(args[0] ?? "");
      return applyBrandIconUrl(value);
  },
  "__getBrandIconState": async (event, ...args) => {
      return getBrandIconState();
  },
  "__getApplicationsForFile": async (event, ...args) => {
      const target = String(args[0] ?? "").trim();
      if (!target) return [];
      const platform = process.platform;
      const results = [];

      try {
        if (platform === "darwin") {
          // Scan /Applications and /System/Applications for .app bundles
          const appDirs = ["/Applications", "/System/Applications", "/Applications/Utilities", `${os.homedir()}/Applications`];
          const seen = new Set();
          for (const dir of appDirs) {
            let entries;
            try { entries = await readdir(dir); } catch { continue; }
            for (const entry of entries) {
              if (!entry.endsWith(".app")) continue;
              const appPath = path.join(dir, entry);
              if (seen.has(appPath)) continue;
              seen.add(appPath);
              const name = entry.replace(/\.app$/i, "");
              let icon = null;
              try {
                const img = await app.getFileIcon(appPath, { size: "small" });
                icon = img.isEmpty() ? null : img.toDataURL();
              } catch {}
              results.push({ name, appPath, icon });
            }
          }
        } else if (platform === "linux") {
          // Parse .desktop files in standard directories
          const desktopDirs = ["/usr/share/applications", "/usr/local/share/applications", `${os.homedir()}/.local/share/applications`];
          const seen = new Set();
          for (const dir of desktopDirs) {
            let entries;
            try { entries = await readdir(dir); } catch { continue; }
            for (const entry of entries) {
              if (!entry.endsWith(".desktop")) continue;
              const filePath = path.join(dir, entry);
              if (seen.has(filePath)) continue;
              seen.add(filePath);
              try {
                const content = await readFile(filePath, "utf-8");
                const nameMatch = content.match(/^Name=(.+)$/m);
                const execMatch = content.match(/^Exec=(.+)$/m);
                if (!nameMatch || !execMatch) continue;
                const name = nameMatch[1].trim();
                const appPath = execMatch[1].trim().replace(/%[fFuU]/g, "").trim();
                if (!appPath) continue;
                let icon = null;
                try {
                  const img = await app.getFileIcon(filePath, { size: "small" });
                  icon = img.isEmpty() ? null : img.toDataURL();
                } catch {}
                results.push({ name, appPath, icon });
              } catch {}
            }
          }
        }
      } catch {}

      return results;
  },
  "__openWithApp": async (event, ...args) => {
      const target = String(args[0] ?? "").trim();
      const appPath = String(args[1] ?? "").trim();
      if (!target || !appPath) return "Target and app path are required.";
      const platform = process.platform;
      try {
        if (platform === "darwin") {
          execFileSync("open", ["-a", appPath, target]);
        } else if (platform === "linux") {
          const child = spawn(appPath, [target], { detached: true, stdio: "ignore" });
          child.unref();
        } else {
          return `Open with app is not supported on ${platform}`;
        }
      } catch (err) {
        return String(err?.message ?? err);
      }
  },
  "__fetch": async (event, ...args) => {
      // 只有主窗口顶层保留通用网络能力；其他来源必须通过登记文件窗口的白名单。
      if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents ||
          !event.senderFrame || event.senderFrame !== event.sender.mainFrame || event.sender.isDestroyed()) {
        return fileWindows.fetch(event, args[0], args[1], nodeFetch);
      }
      const url = String(args[0] ?? "").trim();
      const init = args[1] ?? {};
      if (!url) throw new Error("URL is required.");
      /** @type {RequestInit} */
      const requestInit = {
        method: typeof init.method === "string" ? init.method : undefined,
        headers: init.headers && typeof init.headers === "object" ? init.headers : undefined,
        body: mainProcessFetchBody(init),
        credentials: "omit",
        cache: "no-store",
      };
      const fetchImpl = selectMainProcessFetch(url, {
        nodeFetch,
        electronFetch: (input, fetchInit) => electronNet.fetch(input, fetchInit),
      });
      if (init.agentContextDiagnostics && typeof init.agentContextDiagnostics === "object") {
        return fetchAgentContextDiagnosticsResponse(
          fetchImpl,
          url,
          requestInit,
          init.agentContextDiagnostics.deadlineAtMs,
        );
      }
      const timeoutMs = Number(init.timeoutMs);
      const response = await fetchImpl(url, {
        ...requestInit,
        signal: Number.isFinite(timeoutMs) && timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined,
      });
      return mainProcessFetchResponse(response);
  },
  "__homeDir": async (event, ...args) => {
      return os.homedir();
  },
  "__joinPath": async (event, ...args) => {
      if (args.length === 2) {
        const original = await resolveArtifactExternalSource(fileHostClient, String(args[0] ?? ""), String(args[1] ?? ""));
        if (original) return original;
      }
      return path.join(...args.map((value) => String(value ?? "")));
  },
  "__setZoomFactor": async (event, ...args) => {
      const factor = Number(args[0]);
      const window = activeWindowFromEvent(event);
      if (!window || !Number.isFinite(factor) || factor <= 0) {
        return false;
      }
      window.webContents.setZoomFactor(factor);
      return true;
  },
  "__setNativeTheme": async (event, ...args) => {
      return applyNativeTheme(String(args[0]));
  },
  "__setApplicationMenuVisible": async (event, ...args) => {
      return applicationMenu.setVisible(args[0]);
  },
};

let developmentRelaunchRequested = false;

/** 开发启动器保留前端服务并接管重启；独立启动及正式包沿用 Electron 原生重启。 */
function relaunchDesktopApp() {
  if (isDevMode && process.connected && typeof process.send === "function") {
    developmentRelaunchRequested = true;
  } else {
    relaunchAfterCleanup = true;
  }
  app.quit();
}

// TIPS：完成保存和清理后才通知启动器。取消退出不会让下一次普通退出意外重启。
app.on("will-quit", () => {
  if (developmentRelaunchRequested) process.send?.({ type: "jugglework:dev-relaunch" });
});

if (isDevMode) {
  desktopCommandHandlers.__evalRelaunch = async () => {
    // Chromium persists localStorage/leveldb lazily; force a flush so the
    // relaunched instance sees the same renderer storage (otherwise the app
    // can come back signed out and eval flows misread that as a regression).
    try {
      mainWindow?.webContents.session.flushStorageData();
      session.defaultSession.flushStorageData();
    } catch {
      // Best effort — never block the relaunch on a flush failure.
    }
    setTimeout(() => {
      relaunchDesktopApp();
    }, 150);
    return { ok: true };
  };
}

function desktopErrorMessageSegment(error, includeName = false) {
  try {
    if (error && (typeof error === "object" || typeof error === "function")) {
      const message = typeof error.message === "string" ? error.message.trim() : "";
      if (message) {
        const name = typeof error.name === "string" ? error.name.trim() : "";
        return includeName && name && name !== "Error" && !message.startsWith(`${name}:`)
          ? `${name}: ${message}`
          : message;
      }
    }
    return String(error);
  } catch {
    return "Unknown error";
  }
}

function desktopErrorCause(error) {
  try {
    return error && (typeof error === "object" || typeof error === "function") ? error.cause : undefined;
  } catch {
    return undefined;
  }
}

function desktopErrorMessageWithCauses(error) {
  try {
    const messages = [];
    const seenMessages = new Set();
    const seenErrors = new Set();
    let current = error;
    for (let depth = 0; current != null && depth < 8; depth += 1) {
      if (typeof current === "object" || typeof current === "function") {
        if (seenErrors.has(current)) break;
        seenErrors.add(current);
      }
      const message = desktopErrorMessageSegment(current, depth === 0).trim();
      if (message && !seenMessages.has(message)) {
        seenMessages.add(message);
        messages.push(message);
      }
      current = desktopErrorCause(current);
    }
    const combined = messages.join(": ") || "Unknown desktop command error";
    return combined.length > 2000 ? `${combined.slice(0, 1997)}...` : combined;
  } catch {
    return "Unknown desktop command error";
  }
}

async function handleDesktopInvoke(event, command, ...args) {
  const handler = desktopCommandHandlers[command];
  if (!handler) {
    throw new Error(`Electron desktop bridge method is not implemented yet: ${command}`);
  }
  try {
    const plugin = command.startsWith("toonFactory") && !["toonFactoryClose", "toonFactoryHide"].includes(command) ? "toon-factory"
      : command.startsWith("juggleGame") && command !== "juggleGameClose" ? "jugglegame" : null;
    if (plugin) {
      assertTerminalSender(event, mainWindow);
      await requireDownloadedPlugin(plugin);
    }
    return await handler(event, ...args);
  } catch (error) {
    throw new Error(desktopErrorMessageWithCauses(error), { cause: error });
  }
}


async function createMainWindow() {
  if (mainWindow) return mainWindow;

  const preloadPath = path.join(__dirname, "preload.mjs");
  const windowAppearanceOptions = {};
  if (process.platform === "darwin") {
    Object.assign(windowAppearanceOptions, {
      backgroundColor: "#00000001",
      titleBarStyle: "hiddenInset",
      vibrancy: macosVibrancyForCurrentTheme(),
      visualEffectState: "active",
    });
  } else if (process.platform === "win32") {
    Object.assign(windowAppearanceOptions, windowsTitleBarOptions(nativeTheme.shouldUseDarkColors));
  }

  const bootSidecar = await readBrandIconSidecar();
  const bootSourceUrl = typeof bootSidecar?.sourceUrl === "string" ? bootSidecar.sourceUrl : null;
  const cachedBrandImage = bootSourceUrl ? resolveBrandIconImage() : null;
  const stockIcon = process.platform === "win32" && !cachedBrandImage ? defaultWindowsIcon() : null;
  const windowIconImage = cachedBrandImage ?? stockIcon?.image ?? APP_ICON_IMAGE;
  if (process.platform === "win32" && cachedBrandImage && bootSourceUrl) {
    try {
      const taskbarIconPath = await ensureWindowsBrandIcon(cachedBrandImage);
      const taskbarAppId = windowsBrandAppUserModelId(APP_IDENTIFIER, bootSourceUrl);
      await registerWindowsBrandShortcut(taskbarAppId, taskbarIconPath);
      app.setAppUserModelId(taskbarAppId);
    } catch (error) {
      console.warn("[brand-icon] failed to register cached Windows shortcut before window creation", error);
    }
  }
  if (process.platform === "darwin" && windowIconImage && !windowIconImage.isEmpty() && app.dock) {
    app.dock.setIcon(windowIconImage);
  }

  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    // Keep the responsive shell usable at its narrowest supported layout.
    // These are logical pixels, so the minimum matches the compact macOS
    // window proportions without allowing the renderer to collapse further.
    minWidth: 480,
    minHeight: 600,
    title: currentDisplayAppName,
    show: false,
    ...(process.platform === "win32" ? { skipTaskbar: true } : {}),
    ...windowAppearanceOptions,
    ...(windowIconImage && !windowIconImage.isEmpty() ? { icon: windowIconImage } : {}),
    webPreferences: {
      // The renderer owns session dispatch + event streams; keep it running
      // while hidden/minimized so background tasks are not interrupted.
      backgroundThrottling: false,
      autoplayPolicy: "no-user-gesture-required",
      preload: preloadPath,
      // The renderer's existing capability flag selects the installed-plugin UI.
      devTools: !hyperFramesRenderer,
      additionalArguments: ["--jugglework-desktop-plugin-development",
        ...(screenTrial || integratedGuide ? ["--jugglework-screen-trial"] : []),
        ...((hyperFramesRenderer || (!app.isPackaged && isDevMode)) ? ["--jugglework-hyperframes-menu"] : []),
        ...(hyperFramesRenderer ? ["--jugglework-hyperframes-chat"] : []),
        ...(hyperframesCanary ? ["--jugglework-hyperframes-canary"] : [])],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // Enable Chromium's built-in PDF viewer so PDFs render inside the
      // artifact panel (<embed> pointed at a blob URL).
      plugins: true,
    },
  });
  hyperframesCanary?.attach(mainWindow);
  mainWindow.webContents.on("render-process-gone", () => {
    invalidateWorkshopModules();
    juggleGameRuntime.close();
  });
  mainWindow.webContents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) {
      invalidateWorkshopModules();
      juggleGameRuntime.close();
    }
  });
  const windowRecovery = installMainWindowRecovery(mainWindow, {
    record: (event, data) => readMeetingNativeDiagnostics.record?.(event, data),
  });
  ensureJuggleChatRouterServer();
  if (!desktopPet) {
    desktopPet = createDesktopPet({
      screenAssistant: process.platform === "darwin" ? {
        dialogue: dialogueTrial || integratedGuide,
        integratedGuide,
        automaticCalculator: automaticCalculator || integratedGuide, crossApp: crossApp || integratedGuide,
        extended: p13 || p12 || p11 || p10 || p9 || p8 || integratedGuide, discoverApps: p13 || p12 || p11 || p10 || p9, genericControls: p13 || p12 || p11 || p10, visualTasks: p13 || p12 || p11, modelTasks: p13 || p12, robustTasks: p13, adaptiveTasks: p16,
        vision: dialogueTrial ? createVisionSession(path.join(process.resourcesPath,"vision")) : visionTrial ? (text, frame, signal) => readVision(path.join(process.resourcesPath, "vision"), text, frame, signal) : undefined,
        trial: screenTrial || integratedGuide ? createTrial({
          p16, p13, p12, p11, p10, p9, p8, integratedGuide,
          visionTrial, dialogueTrial, automaticCalculator, crossApp,
          profile: app.getPath("userData"), resources: process.resourcesPath, originalEnv: originalVoiceStore,
          shell, systemPreferences,
        }) : undefined,
        powerMonitor,
        binary: resolveComputerUseExecutable,
        meetingActive: () => Boolean(meetingWindow && !meetingWindow.isDestroyed()),
        async plan({ workspaceId, model }, input, signal) {
          const access = await runtimeManager.juggleworkServerInfo();
          if (!access?.hostToken || !access.baseUrl) throw new Error("host_unavailable");
          const url = new URL(access.baseUrl);
          if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !["http:", "https:"].includes(url.protocol)) throw new Error("local_only");
          url.pathname = "/workspace/" + encodeURIComponent(workspaceId) + "/screen-assistant/plan-step";
          const reply = await nodeFetch(url.href, {
            method: "POST", redirect: "error", signal,
            headers: { "Content-Type": "application/json", "X-JuggleWork-Host-Token": access.hostToken },
            body: JSON.stringify({ ...input, model }),
          });
          if (!reply.ok) throw new Error("plan_failed");
          return reply.json();
        },
      } : undefined,
      BrowserWindow, screen, ipcMain, Menu,
      getMainWindow: () => mainWindow,
      preferencesPath: path.join(app.getPath("userData"), "desktop-pet.json"),
      preloadPath: path.join(__dirname, "pet-preload.mjs"),
      loadPage: async (window) => {
        const url = process.env.JUGGLEWORK_ELECTRON_START_URL?.trim() || process.env.ELECTRON_START_URL?.trim();
        if (url) await window.loadURL(new URL("/pet.html", url).href);
        else await window.loadFile(app.isPackaged ? path.join(process.resourcesPath, "app-dist/pet.html") : path.resolve(__dirname, "../../app/dist/pet.html"));
      },
    });
  }
  // TIPS: hash会话跳转也会触发loading，但宿主没有重载；仅跨文档主框架导航才失效未决操作。
  const docsOwnerWindow = mainWindow;
  mainWindow.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      cloudDocsPanel.detachWindow(docsOwnerWindow);
      desktopPet?.resetHost();
      desktopNotificationActionRelay.reset(mainWindow?.webContents.id);
    }
  });
  mainWindow.webContents.on("render-process-gone", () => cloudDocsPanel.detachWindow(docsOwnerWindow));
  if (cachedBrandImage && bootSourceUrl) {
    await applyCachedBrandIcon(cachedBrandImage, bootSourceUrl);
  } else if (stockIcon && windowIconImage && !windowIconImage.isEmpty()) {
    // Give Explorer a stable EXE resource before the first taskbar button exists.
    await applyAppIconImage(windowIconImage, { taskbarIconPath: stockIcon.appIconPath });
  }
  applicationMenu.applyVisibility(mainWindow);

  mainWindow.on("page-title-updated", (event) => {
    event.preventDefault();
    mainWindow?.setTitle(currentDisplayAppName);
  });
  mainWindow.setTitle(currentDisplayAppName);

  if (process.platform === "win32") {
    // Also covers the first show from the tray after a hidden launch.
    mainWindow.setSkipTaskbar(false);
  }
  mainWindow.once("ready-to-show", () => {
    mainWindow?.setTitle(currentDisplayAppName);
    if (!startMainWindowHidden) {
      mainWindow?.show();
      flushPendingDeepLinks();
    }
  });

  // 关闭窗口只隐藏到托盘（跨平台）；仅当托盘图标真实存在时才允许隐藏，
  // 否则放行原生关闭行为，避免出现无可见入口的后台进程。
  installCloseToHide({
    window: mainWindow,
    canQuit: () => quitCleanupComplete || updaterInstallQuitRequested,
    canHide: () => appTrayIndicator.active(),
  });

  let closingOfficeWindow = false;
  mainWindow.on("close", (event) => {
    if (event.defaultPrevented || quitCleanupComplete || quitCleanupInProgress || (!officePanel.hasViews() && !cloudDocsPanel.hasViews(mainWindow))) return;
    event.preventDefault();
    if (closingOfficeWindow) return;
    closingOfficeWindow = true;
    const window = mainWindow;
    void (async () => {
      if (!await cloudDocsPanel.prepareQuit(window)) throw new Error("云文档尚未完成本地保存，请稍后重试");
      return officePanel.closeWindow(window);
    })().then((confirmed) => { if (confirmed && window && !window.isDestroyed()) window.destroy(); })
      .catch((error) => dialog.showErrorBox("文档未能保存，已取消关闭", error instanceof Error ? error.message : String(error)))
      .finally(() => { closingOfficeWindow = false; });
  });

  const officeComposerContents = mainWindow.webContents;
  mainWindow.on("closed", () => {
    invalidateWorkshopModules();
    windowRecovery.dispose();
    desktopNotificationActionRelay.reset(officeComposerContents.id);
    desktopPet?.closeHost();
    officeSelectionBridge.cancel(officeComposerContents);
    cloudDocsPanel.closeWindow(docsOwnerWindow);
    browserPanel.destroy();
    juggleGameRuntime.close();
    void toonFactoryRuntime.close().catch(() => {});
    mainWindow = null;
  });

  mainWindow.webContents.on("did-create-window", (child, details) => {
    if (details.frameName === 'jugglework-meeting-whiteboard') {
      child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      child.webContents.on('will-navigate', event => event.preventDefault());
      return;
    }
    if (!["jugglework-meeting", "jugglework-meeting-mini"].includes(details.frameName)) return;
    if (details.frameName === "jugglework-meeting") {
      desktopPet?.pauseGuide();
      meetingWindow = child;
      child.on("closed", () => { cloudDocsPanel.closeWindow(child); if (meetingWindow === child) { meetingWindow = null; meetingCompact = null; } });
    } else {
      meetingMiniWindow = child;
      if (meetingWindow) meetingCompact = installMeetingCompactWindow(mainWindow, meetingWindow, child,
        bounds => {
          const display = screen.getDisplayMatching(bounds);
          return (screen.getAllDisplays().some(connected => connected.id === display.id) ? display : screen.getPrimaryDisplay()).workArea;
        }, { screen, locateWindowDisplay,
          isCurrentSource: meetingScreenPicker.isCurrentSource,
          getDisplay: id => screen.getAllDisplays().find(display => display.id === id),
          getDisplays: () => screen.getAllDisplays() });
      child.on("closed", () => { if (meetingMiniWindow === child) meetingMiniWindow = null; });
    }
    child.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    child.webContents.on("will-navigate", (event) => event.preventDefault());
  });
  session.defaultSession.setDisplayMediaRequestHandler(meetingScreenPicker.handle, { useSystemPicker: false });

  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url === 'about:blank' && frameName === 'jugglework-meeting-whiteboard') {
      return { action: 'allow', overrideBrowserWindowOptions: { width: 1200, height: 800, minWidth: 720, minHeight: 540, autoHideMenuBar: true,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, preload: undefined, backgroundThrottling: false } } };
    }
    // The meeting UI is a React portal owned by the authenticated main renderer.
    // No second app runtime, IM login or preload is loaded in the blank child.
    if (url === "about:blank" && frameName === "jugglework-meeting-mini") {
      return { action: "allow", overrideBrowserWindowOptions: { width: 260, height: 82, minWidth: 260, minHeight: 82, show: false, frame: false, resizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, roundedCorners: true, backgroundColor: "#ffffff", webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, preload: undefined, backgroundThrottling: false, autoplayPolicy: "no-user-gesture-required" } } };
    }
    if (url === "about:blank" && frameName === "jugglework-meeting") {
      return { action: "allow", overrideBrowserWindowOptions: { width: 1200, height: 800, minWidth: 720, minHeight: 540, titleBarStyle: "hidden", autoHideMenuBar: true, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, preload: undefined, backgroundThrottling: false, autoplayPolicy: "no-user-gesture-required" } } };
    }
    if (url.startsWith("file://")) {
      try {
        void shell.openPath(fileURLToPath(url));
      } catch {
        void openExternalUrl(url);
      }

      return { action: "deny" };
    }

    const local =
      url.startsWith("http://127.0.0.1") ||
      url.startsWith("http://localhost");
    if (!local) {
      void openExternalUrl(url);
      return { action: "deny" };
    }
    return { action: "allow" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (browserPanel.isMainWindowAllowedNavigation(url)) return;
    event.preventDefault();
    browserPanel.routeBlockedMainWindowNavigation(url);
  });

  // `will-navigate` does NOT fire for CDP `Page.navigate` (it behaves like
  // loadURL), so agent automation that picks the wrong CDP target — the app
  // window itself is the first page target when no browser tab exists — used
  // to replace the entire workspace UI with the website, with no way back
  // (#2000). Catch those at `did-start-navigation`, cancel the load, and
  // reroute the URL into a built-in browser tab instead.
  mainWindow.webContents.on("did-start-navigation", (_event, url, isInPlace, isMainFrame) => {
    if (!isMainFrame || isInPlace) return;
    officeSelectionBridge.cancel(officeComposerContents);
    if (browserPanel.isMainWindowAllowedNavigation(url)) return;
    try {
      mainWindow?.webContents.stop();
    } catch {
      // best effort — routing below still gives the user a way back
    }
    browserPanel.routeBlockedMainWindowNavigation(url);
  });

  const startUrl = process.env.JUGGLEWORK_ELECTRON_START_URL?.trim() || process.env.ELECTRON_START_URL?.trim();
  if (hyperFramesRenderer && isDevMode && !app.isPackaged) {
    mainWindow.webContents.once('did-finish-load', () => console.info('[HyperFrames] development window loaded'));
  }
  if (startUrl) {
    await mainWindow.loadURL(startUrl);
  } else {
    const devIndexPath = path.resolve(__dirname, "../../app/dist/index.html");
    await mainWindow.loadFile(app.isPackaged ? packagedIndexPath : devIndexPath);
  }

  openDevelopmentDevTools(mainWindow.webContents, isDevMode && !hyperFramesRenderer);
  void desktopPet?.restore().catch((error) => console.warn("[pet] 无法恢复宠物窗口", error));

  return mainWindow;
}

ipcMain.on(CALENDAR_WINDOW_GESTURE, (event, action, position) => {
  if (process.platform !== "darwin" || !mainWindow || mainWindow.isDestroyed() ||
      event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame ||
      !/^#\/calendar\/?(?:\?|$)/.test(new URL(event.senderFrame.url).hash)) return;
  applyCalendarWindowGesture(mainWindow, action, position, systemPreferences);
});

ipcMain.on("jugglework:desktop-bootstrap-sync", (event) => {
  event.returnValue = workspaceStore.readDesktopBootstrapConfigSync();
});
ipcMain.on("jugglework:desktop-notification-actions-ready", (event) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;
  desktopNotificationActionRelay.ready(event.sender.id);
});
ipcMain.on("jugglework:desktop-notification-actions-not-ready", (event) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;
  desktopNotificationActionRelay.reset(event.sender.id);
});
ipcMain.handle("jugglework:desktop", handleDesktopInvoke);

let desktopPluginCatalog;
let workshopDev;
// Leave the old preview registry untouched: its read-only package is not a full workbench.
const desktopPluginRegistry = createDesktopPluginRegistry(path.join(app.getPath("userData"), "desktop-plugins", app.isPackaged ? "downloaded-v1" : "downloaded-dev-v1"), {
  prepareInstallation: (directory, input) => {
    if (isWorkshopId(input.expected.id)) return prepareWorkshopInstallation(directory, input);
    switch (input.expected.id) {
      case "jugglegame": return prepareJuggleGameInstallation(directory, input);
      case WEB_CLONE_ID: return prepareWebCloneInstallation(directory, input);
      case videoWorkshopPluginId: return prepareVideoWorkshopInstallation(directory, input);
      case juggleDesignPluginId: return prepareJuggleDesignInstallation(directory, input);
      case "toon-factory": return prepareToonFactoryInstallation(directory, input);
      case "hyperframes-runtime": return prepareHyperFramesRuntimeInstallation(directory, input);
      case hyperFramesPluginId: return prepareHyperFramesInstallation(directory, input);
      case codeReviewPluginId: return prepareFullCodeReviewInstallation(directory, input);
      default: throw new Error("DESKTOP_PLUGIN_UNSUPPORTED");
    }
  },
});
const desktopPluginTarget = `${process.platform}-${process.arch}`;
function getDesktopPluginTrustKey() {
  try {
    return readFileSync(path.join(__dirname, "desktop-plugin-release-public.pem"), "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
}
const getLegacyHyperFramesStatus = () => verifiedPluginStatus(readHyperFramesVerifiedState);
async function getHyperFramesStatus() {
  const workshop = await getVideoWorkshopStatus();
  return workshop.includesHyperFrames ? workshop : getLegacyHyperFramesStatus();
}
const getVideoWorkshopStatus = () => verifiedPluginStatus(readVideoWorkshopVerifiedState);
const getWorkshopStatus = id => verifiedPluginStatus(options => readWorkshopVerifiedState(workshopOptions(id, options), id));

const gameAssets = createGameAssetHost({
  assertHost: assertJuggleGameHost, trusted: isTrustedCodeReviewAppUrl,
  blocked: () => pluginMutation || quitCleanupInProgress || quitCleanupComplete || !runtimeManager.gameImportAvailable(),
  requireGame: () => requireDownloadedPlugin("jugglegame"),
  workshopAllowed,
  readWorkspaces: async () => (await workspaceStore.readWorkspaceState()).workspaces,
  runtimeManager, resolveInstalledService,
});
ipcMain.handle("jugglework:workshop:game-assets", gameAssets.handle);
async function verifiedPluginStatus(readState) {
  try {
    const status = await readState(installedPluginOptions());
    if (!pluginMutation) return status;
  } catch { /* Busy or trust key unavailable. */ }
  return { verifiedInstalled: false, installedVersion: null };
}
function isTrustedCodeReviewAppUrl(value) {
    const url = new URL(value);
    const start = process.env.JUGGLEWORK_ELECTRON_START_URL?.trim() || process.env.ELECTRON_START_URL?.trim();
    const expected = start ? new URL(start) : pathToFileURL(app.isPackaged
      ? path.join(process.resourcesPath, "app-dist/index.html") : path.resolve(__dirname, "../../app/dist/index.html"));
    url.hash = expected.hash = "";
    return url.href === expected.href;
}
let codeReviewContextWrites = 0;
const codeReviewWorkbenchIPC = registerCodeReviewWorkbenchIPC({
  ipcMain, getOwner: () => mainWindow, isTrustedAppUrl: isTrustedCodeReviewAppUrl,
  readWorkspaceState: () => workspaceStore.readWorkspaceState(),
  readPolicy: window => fileWindowDesktopContext.read(window),
  isBlocked: () => pluginMutation || codeReviewContextWrites > 0,
  workbench: createCodeReviewWorkbenchHost({ host: createDesktopPluginHost(), registry: desktopPluginRegistry,
    getTrustKey: getDesktopPluginTrustKey, target: desktopPluginTarget }),
});
async function changeCodeReviewContext(update) {
  invalidateWorkshopModules();
  studio.invalidate();
  codeReviewContextWrites++;
  codeReviewWorkbenchIPC.invalidate();
  try { return await update(); } finally { codeReviewContextWrites--; }
}
function getDesktopPluginCatalog() {
  if (desktopPluginCatalog) return desktopPluginCatalog;
  const standard = createDesktopPluginCatalog({
    catalogUrl: app.isPackaged
      ? OFFICIAL_DESKTOP_PLUGIN_CATALOG + (packagedWorkshop ? "?workshop=2" : "")
      : DOMESTIC_DESKTOP_PLUGIN_CATALOG,
    ...(isDevMode && !app.isPackaged ? { mapEntries: withWorkshopRelease } : {}),
    ...devCatalogOptions({ isPackaged: app.isPackaged, isDevMode, target: desktopPluginTarget, env: process.env, workshopPreview: !!workshopDev }),
    downloadOrigin: OFFICIAL_DESKTOP_PLUGIN_CDN,
    trustedPublicKey: getDesktopPluginTrustKey(),
    registry: desktopPluginRegistry,
    target: desktopPluginTarget,
    requiresRuntimeProof: () => true,
    readVideoWorkshopStatus: getVideoWorkshopStatus,
    readJuggleDesignStatus: () => verifiedPluginStatus(readJuggleDesignVerifiedState),
    readWorkshopStatus: getWorkshopStatus,
    readHyperFramesStatus: getLegacyHyperFramesStatus,
  });
  return desktopPluginCatalog = workshopDev ? workshopDev.overlay(standard) : standard;
}

const studio = registerHyperframesStudio({
  ipcMain, dialog, getOwner: () => mainWindow, isTrustedAppUrl: isTrustedCodeReviewAppUrl,
  allowed: () => Boolean(hyperFramesRenderer && hyperFramesLaunchAllowed() && !pluginMutation && !codeReviewContextWrites),
  authorize: async event => {
    await authorizeDesktopPlugins(event, true);
    if (!(await getHyperFramesStatus()).verifiedInstalled) throw new Error("DESKTOP_PLUGIN_NOT_INSTALLED");
  },
  readWorkspaceState: () => workspaceStore.readWorkspaceState(),
  access: id => runtimeManager.hyperframesStudioAccess(id),
});
let runtimeCheck;
ipcMain.handle('jugglework:hyperframes:ensure', async event => {
  if (!hyperFramesRenderer || event.senderFrame !== mainWindow?.webContents.mainFrame ||
      !isTrustedCodeReviewAppUrl(event.senderFrame.url)) return false;
  await authorizeDesktopPlugins(event, true);
  runtimeCheck ??= hyperFramesRenderer.preflight(AbortSignal.timeout(120_000)).finally(() => { runtimeCheck = undefined; });
  return runtimeCheck;
});

async function requireDownloadedPlugin(id) {
  const policy = await fileWindowDesktopContext.read(mainWindow);
  if (!policy || policy.allowBuiltInExtensions === false) throw new Error("DESKTOP_PLUGIN_POLICY_DENIED");
  const installed = await desktopPluginRegistry.resolve("jugglework", id);
  if (pluginMutation || !installed?.runtimeReady) throw new Error("DESKTOP_PLUGIN_NOT_INSTALLED");
}

async function mutateDownloadedPlugin(id, operation) {
  if (pluginMutation) throw new Error("DESKTOP_PLUGIN_BUSY");
  pluginMutation = true;
  if (isWorkshopId(id)) invalidateWorkshopModules(id);
  studio.invalidate();
  try {
    if (id === hyperFramesPluginId || id === videoWorkshopPluginId) hyperFramesRenderer?.invalidate();
    if (id === "toon-factory") await toonFactoryRuntime.close();
    if (id === "jugglegame" || isWorkshopId(id)) await gameAssets.drain();
    if (id === "jugglegame") {
      pendingGameLease = null;
      await Promise.all([juggleGameRuntime.drain(), initializeLocalGame.drain(), gameToolRequests.drain()]);
    }
    if (id === codeReviewPluginId) codeReviewWorkbenchIPC.invalidate();
    return await operation();
  } finally { pluginMutation = false; }
}

async function authorizeDesktopPlugins(event, mutate) {
  const owner = mainWindow;
  const frame = event.senderFrame;
  const checkSender = () => {
    assertTerminalSender(event, owner);
    if (owner !== mainWindow || !frame || frame !== event.senderFrame || frame.detached || frame.isDestroyed() ||
        !isTrustedCodeReviewAppUrl(frame.url)) throw new Error("DESKTOP_PLUGIN_POLICY_DENIED");
  };
  checkSender();
  const config = await fileWindowDesktopContext.read(owner);
  checkSender();
  if (!config || config.allowBuiltInExtensions === false || (mutate && config.allowManageExtensions === false)) {
    throw new Error("DESKTOP_PLUGIN_POLICY_DENIED");
  }
}

ipcMain.handle("jugglework:desktop-plugin:catalog", async event => {
  await authorizeDesktopPlugins(event, false);
  const catalog = await getDesktopPluginCatalog().list();
  await authorizeDesktopPlugins(event, false);
  return catalog;
});
ipcMain.handle("jugglework:desktop-plugin:hyperframes-status", async event => {
  await authorizeDesktopPlugins(event, false);
  const status = await getHyperFramesStatus();
  await authorizeDesktopPlugins(event, false);
  return status;
});
ipcMain.handle("jugglework:desktop-plugin:video-workshop-status", async event => {
  await authorizeDesktopPlugins(event, false);
  const status = await getVideoWorkshopStatus();
  await authorizeDesktopPlugins(event, false);
  return status;
});
const ollamaInstaller = createOllamaInstaller({
  home: app.getPath("home"), temporaryDirectory: app.getPath("temp"),
  openExternal: async (url) => {
    const result = await openExternalUrl(url);
    if (!result.ok) throw new Error("Could not open the official Ollama download page");
  },
});
ipcMain.handle("jugglework:ollama:status", async event => {
  await authorizeDesktopPlugins(event, false);
  return ollamaInstaller.status();
});
ipcMain.handle("jugglework:ollama:install", event =>
  ollamaInstaller.install(() => authorizeDesktopPlugins(event, true)));
ipcMain.handle("jugglework:desktop-plugin:install", async (event, id, version) => {
  const authorize = () => authorizeDesktopPlugins(event, true);
  await authorize();
  await mutateDownloadedPlugin(id, async () => {
    if (id === WEB_CLONE_ID) await webCloneInstallation().assertInstallable();
    await getDesktopPluginCatalog().install(id, version, authorize);
    if (id === WEB_CLONE_ID) await syncWebCloneSkill(pluginRegistryOptions());
  });
});
const setWorkshopEnabled = createWorkshopSetEnabledHandler({
  authorize: authorizeDesktopPlugins, getOptions: id => workshopOptions(id, pluginRegistryOptions()),
});
ipcMain.handle("jugglework:desktop-plugin:set-enabled", async (event, id, enabled) => {
  await authorizeDesktopPlugins(event, true);
  if (!isWorkshopId(id) || typeof enabled !== "boolean") throw new Error("DESKTOP_PLUGIN_INVALID_ARGUMENT");
  return mutateDownloadedPlugin(id, () => setWorkshopEnabled(event, id, enabled));
});
ipcMain.handle("jugglework:desktop-plugin:uninstall", async (event, id) => {
  const authorize = () => authorizeDesktopPlugins(event, true);
  await authorize();
  await mutateDownloadedPlugin(id, async () => {
    await getDesktopPluginCatalog().uninstall(id, authorize);
    if (id === WEB_CLONE_ID) await syncWebCloneSkill(pluginRegistryOptions());
  });
});
ipcMain.handle("jugglework:shell:openExternal", async (_event, url) => {
  if (typeof url !== "string" || url.trim().length === 0) {
    return { ok: false, error: "empty url" };
  }
  return openExternalUrl(url.trim());
});
ipcMain.handle("jugglework:shell:relaunch", async () => {
  relaunchDesktopApp();
});
ipcMain.handle("jugglework:system:architecture", async () => resolveArchitectureInfo());
ipcMain.handle("jugglework:system:microphoneStatus", async () => {
  if (process.platform !== "darwin") return { platform: process.platform, status: "not-mac" };
  return { platform: process.platform, status: systemPreferences.getMediaAccessStatus("microphone") };
});
ipcMain.handle("jugglework:system:askMicrophoneAccess", async () => {
  if (process.platform !== "darwin") return { platform: process.platform, granted: true, status: "not-mac" };
  const before = systemPreferences.getMediaAccessStatus("microphone");
  const granted = await systemPreferences.askForMediaAccess("microphone");
  const after = systemPreferences.getMediaAccessStatus("microphone");
  return { platform: process.platform, before, after, granted };
});

// ── Terminal IPC ────────────────────────────────────────────────────────
const terminalOwners = new WeakSet();
for (const operation of ["open", "read", "write", "resize", "terminate", "restart"]) {
  ipcMain.handle(`jugglework:terminal:${operation}`, (event, ...args) => {
    assertTerminalSender(event, mainWindow);
    if (!terminalOwners.has(event.sender)) {
      terminalOwners.add(event.sender);
      const owner = event.sender.id;
      event.sender.once("destroyed", () => terminalManager.disposeOwner(owner));
      event.sender.on("render-process-gone", () => terminalManager.disposeOwner(owner));
    }
    return terminalManager[operation](event.sender.id, ...args);
  });
}

browserPanel.registerIpc(ipcMain);
cloudDocsPanel.registerIpc(ipcMain);
cloudDocsApi.registerIpc(ipcMain);
nativeActionsApi.registerIpc(ipcMain);
officePanel.registerIpc(ipcMain);
fileWindows.registerIpc(ipcMain);
fileEditor.registerIpc(ipcMain);

registerMigrationIpc({ app, ipcMain });
const { ensureAutoUpdater } = registerUpdaterIpc({
  disabled: screenTrial,
  app,
  ipcMain,
  getMainWindow: () => mainWindow,
  onInstallAndRestart: async () => {
    if (!(await fileEditor.prepareQuit())) throw new Error("已取消更新，文件修改保持打开");
    // TIPS: 更新器会先停止 Runtime，必须在此之前完成全部 Office 文档的保存或取消决定。
    if (!(await officePanel.prepareQuit())) throw new Error("已取消更新，Office 文档保持打开");
    if (!(await cloudDocsPanel.prepareQuit())) throw new Error("云文档尚未完成本地保存，已取消更新");
    // Main owns the last-moment authority check. Renderer state may be stale,
    // and a task may start while an asynchronous save decision is open.
    const activeRuns = await activeSessionRunsBeforeShutdown();
    if (activeRuns.length > 0 && !await confirmActiveTaskInterruption("update", activeRuns)) {
      throw new Error("已取消更新，正在运行的任务不会被中断");
    }
    fileWindows.dispose();
    await disposeRuntimeBeforeQuit();
    // Keep ordinary close-to-tray behavior active while shutdown is pending.
    // Set intent only after critical cleanup, immediately before the native
    // updater is invoked and may close the window itself.
    updaterInstallQuitRequested = true;
  },
  onInstallAndRestartFailed: () => {
    updaterInstallQuitRequested = false;
  },
});

if (!app.requestSingleInstanceLock({ systemFileOpening: { version: 1, files: startupOfficeFiles } })) {
  app.quit();
} else {
  app.on("before-quit", (event) => {
    if (quitCleanupComplete) return;
    event.preventDefault();
    if (quitCleanupInProgress) return;
    quitCleanupInProgress = true;
    void (async () => {
      try {
        if (!await fileEditor.prepareQuit() || !await officePanel.prepareQuit()) {
          relaunchAfterCleanup = false;
          developmentRelaunchRequested = false;
          quitCleanupInProgress = false;
          return;
        }
        if (!await cloudDocsPanel.prepareQuit()) throw new Error("云文档尚未完成本地保存，请稍后重试");
      } catch (error) {
        relaunchAfterCleanup = false;
        dialog.showErrorBox("文档未能保存，已取消退出", error instanceof Error ? error.message : String(error));
        developmentRelaunchRequested = false;
        quitCleanupInProgress = false;
        return;
      }
      // Confirm only after every asynchronous save decision, using the latest
      // authoritative run state immediately before Runtime disposal.
      const activeRuns = await activeSessionRunsBeforeShutdown();
      if (activeRuns.length > 0) {
        if (!await confirmActiveTaskInterruption("quit", activeRuns)) {
          relaunchAfterCleanup = false;
          developmentRelaunchRequested = false;
          quitCleanupInProgress = false;
          return;
        }
      }
      desktopPet?.dispose();
      runtimeHealthMonitor?.dispose();
      fileWindows.dispose();
      remoteControlPowerMonitorController.stop();
      appTrayIndicator.stop();
      remoteControlSleepController.stop();
      runtimeLifecycleFeedController?.abort("app_quit");
      showShutdownScreen();
      void waitForQuitCleanup([
        remoteSessionEventBridge?.stop(),
        remoteControlAgent?.stop(),
        remoteEventDiagnostics.flush(),
        juggleGameRuntime.close(),
        gameAssets.drain(),
        toonFactoryRuntime.dispose(),
        disposeRuntimeBeforeQuit(),
        uiControlServer.stop(),
        stopJuggleChatRouterServer(),
      ]).then(({ timedOut, results }) => {
        if (timedOut) console.warn("[quit] cleanup timed out; allowing updater exit");
        else if (results.some((result) => result.status === "rejected")) {
          console.warn("[quit] one or more cleanup tasks failed; allowing exit");
        }
      }).finally(() => {
        quitCleanupComplete = true;
        quitCleanupInProgress = false;
        officePanel.destroy();
        if (relaunchAfterCleanup) app.relaunch();
        app.quit();
      });
    })();
  });

  app.on("browser-window-focus", (_event, window) => {
    applicationMenu.setFileWindowActive(Boolean(fileWindows.windowFor(window.webContents)));
  });

  app.on("second-instance", async (_event, argv, workingDirectory, additionalData) => {
    const openedFiles = systemFiles.enqueue(secondInstanceOfficeFilePaths(argv, additionalData, {
      cwd: workingDirectory, packaged: app.isPackaged,
    }));
    if (openedFiles && !forwardedDeepLinks(argv).length) return;
    startMainWindowHidden = false;
    await createMainWindow();
    await focusMainWindowFromNotification();
    queueDeepLinks(forwardedDeepLinks(argv));
    flushPendingDeepLinks();
  });

  app.on("open-url", async (event, url) => {
    event.preventDefault();
    startMainWindowHidden = false;
    await createMainWindow();
    queueDeepLinks([url]);
    await focusMainWindowFromNotification();
  });

  app.whenReady().then(async () => {
    const previewLaunch = { isPackaged: app.isPackaged, isDevMode, argv: process.argv,
      startUrl: process.env.JUGGLEWORK_ELECTRON_START_URL, nodeEnv: process.env.NODE_ENV,
      remoteDebugging: remoteDebugPort > 0 || app.commandLine.hasSwitch("remote-debugging-port") || app.commandLine.hasSwitch("remote-debugging-pipe") };
    const musicPreview = useMusicDevCatalog(previewLaunch);
    if (musicPreview || useSoundDevCatalog(previewLaunch)) {
      const label = musicPreview ? "音乐工坊" : "声音工作台";
      try {
        const createPreview = musicPreview ? (await import("../scripts/musicDevCatalog.mjs")).createMusicDevCatalog
          : (await import("../scripts/soundDevCatalog.mjs")).createSoundDevCatalog;
        workshopDev = await createPreview(app.getPath("userData"), desktopPluginTarget, require("electron").safeStorage);
        console.log(`[desktop-plugins] ${label}（本地开发版）已加入插件市场，需手动安装。`);
      } catch (error) {
        console.error(`[desktop-plugins] ${label}开发目录初始化失败：`, error.message);
        app.exit(1);
        return;
      }
    }
    invalidateWorkshopModules = serveWorkshopModules({ ipcMain, protocol, options: id => workshopOptions(id, installedPluginOptions()),
      authorize: event => authorizeDesktopPlugins(event, false),
      getOwner: () => mainWindow, isTrustedAppUrl: isTrustedCodeReviewAppUrl,
      isBlocked: () => pluginMutation || codeReviewContextWrites > 0 || quitCleanupInProgress || quitCleanupComplete,
    });
    readMeetingNativeDiagnostics = installMeetingDiagnostics(app, path.join(app.getPath("userData"), "meeting-native-diagnostics.json"),
      window => window === mainWindow ? "main" : window === meetingWindow ? "meeting" : "other");
    runtimeHealthMonitor = installRuntimeHealthMonitor({
      runtimeManager,
      record: (event, data) => readMeetingNativeDiagnostics.record?.(event, data),
    });
    installMediaPermissionHandlers(session, () => mainWindow, () => meetingWindow);
    await runPendingNukeCleanup({
      env: process.env,
      homedir: os.homedir(),
      platform: process.platform,
      userDataPath: app.getPath("userData"),
    }).catch((error) => {
      console.warn("[nuke] pending cleanup failed", error);
    });
    await workspaceStore.importBundledDesktopBootstrapConfigIfPreferred();
    await initializeHyperFrames().catch(() => console.warn('[HyperFrames] initialization failed'));
    const bootstrapConfig = await workspaceStore.getDesktopBootstrapConfig();
    currentDisplayAppName = applyBrandAppName(bootstrapConfig.brandAppName, {
      fallbackName: APP_NAME,
      platform: process.platform,
      updateElectronAppName: true,
      runtimeProcess: process,
      app,
      applicationMenu,
    });
    remoteSessionEventBridge = createMainRemoteSessionEventBridge();
    await workspaceActivityWatcher.initialize();
    remoteControlAgent = createMainRemoteControlAgent();
    remoteControlPowerMonitorController.start();
    await remoteControlAgent.start().catch((error) => {
      console.warn("[desktop-remote] failed to initialize", error instanceof Error ? error.name : "unknown_error");
    });
    if (useLifecycleV3) {
      runtimeLifecycleFeedController = new AbortController();
      createRuntimeLifecycleFeedPump({
        runtimeClient: createManagedRuntimeClient({ getAccess: () => runtimeManager.managedServerAccess(), fetcher: mainProcessFetch, timeoutMs: 12_000 }),
        publish: (event, options) => remoteControlAgent?.publishActivityTaskStatus(event, options) ?? false,
        getConsumerId: () => remoteControlAgent?.deviceId() ?? null,
        signal: runtimeLifecycleFeedController.signal,
        logger: remoteEventDiagnostics,
      });
    }
    if (process.platform === "win32") {
      await registerWindowsDisplayShortcut().catch((error) => {
        console.warn("[brand-icon] could not update the Start Menu shortcut", error);
      });
    }
    if (process.platform !== "linux") {
      await applyDesktopBootstrapBrandIcon(bootstrapConfig, applyBrandIconUrl);
    }
    applicationMenu.install();
    await installBundledSkills().catch((error) => {
      console.warn("[bundled-skills] install failed", error);
    });
    await runtimeManager.prepareFreshRuntime().catch(() => undefined);
    // The new managed server remains fenced until a fresh organization policy
    // context is synchronized by the renderer.

    await uiControlServer.start().catch((error) => {
      console.warn("[ui-control] failed to start", error);
    });
    runtimeBootstrapPromise = bootRuntimeForSelectedWorkspace().catch((error) => ({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }));

    queueDeepLinks(forwardedDeepLinks(process.argv));
    const remoteSettings = await remoteControlSettingsStore.read();
    remoteControlSleepController.setPreventSleepWhileWaiting(
      remoteSettings.enabled === true && remoteSettings.preventSleepWhileWaiting === true,
    );
    startMainWindowHidden = shouldStartHidden({ argv: process.argv, settings: remoteSettings });
    updateRemoteControlBackgroundIndicator(remoteSettings);
    // TIPS: fail-closed —— 托盘创建失败时禁止隐藏启动，否则会得到一个
    // 没有任何可见入口的后台进程。
    if (!appTrayIndicator.start()) startMainWindowHidden = false;
    await systemFiles.start();
    const fileOnlyStartup = systemFiles.requested() && fileWindows.windows().length && !forwardedDeepLinks(process.argv).length;
    const win = fileOnlyStartup ? null : await createMainWindow();
    if (process.platform === "linux") {
      await applyDesktopBootstrapBrandIcon(bootstrapConfig, applyBrandIconUrl);
    }
    win?.webContents.on("did-finish-load", () => {
      flushPendingDeepLinks();
    });

    // Initialize the packaged updater after the window is up so the user sees
    // a working app first. Renderer-owned checks pass the selected release
    // channel explicitly, avoiding stale stable-feed results for alpha users.
    void ensureAutoUpdater();
  });

  app.on("activate", async () => {
    if (desktopPet?.isKeyboardActive()) return;
    if (systemFiles.requested() && !mainWindow) {
      if (fileWindows.windows().length) {
        fileWindows.activate();
        return;
      }
      if (systemFiles.processing()) return;
    }
    startMainWindowHidden = false;
    if (BrowserWindow.getAllWindows().length === 0) {
      await createMainWindow();
      await focusMainWindowFromNotification();
      return;
    }
    await createMainWindow();
    await focusMainWindowFromNotification();
  });

  app.on("window-all-closed", () => {
    if (remoteControlSettingsStore) {
      remoteControlSettingsStore.read().then((settings) => {
        if (windowAllClosedAction({
          platform: process.platform,
          settings,
          backgroundIndicatorActive: appTrayIndicator.active(),
        }) === "quit") app.quit();
      }).catch(() => {
        app.quit();
      });
    } else if (process.platform !== "darwin") {
      app.quit();
    }
  });

  // Apply launch-at-login when remote control settings change.
  remoteControlSettingsStore?.read().then(async (settings) => {
    applyLaunchAtLogin(settings);
  }).catch(() => undefined);
  // Re-apply on settings updates via the IPC handler (already calls refreshLocalSettings).
}

/**
 * @param {{ launchAtLogin: boolean }} settings
 */
function applyLaunchAtLogin(settings) {
  return applyLaunchAtLoginSetting({
    app,
    platform: process.platform,
    enabled: settings.launchAtLogin === true,
    logger: { warn: (message) => console.warn(`[desktop-remote] ${message}`) },
  });
}

function updateRemoteControlBackgroundIndicator(settings) {
  const backgroundRequested = settings.enabled === true && settings.backgroundMode === true;
  appTrayIndicator.updateRemoteControl({
    backgroundRequested,
    stopAll: () => executeRemoteControlStopAll(),
  });
  return appTrayIndicator.active();
}

function applyRemoteControlLocalEffects(settings) {
  remoteControlSleepController.setPreventSleepWhileWaiting(
    settings.enabled === true && settings.preventSleepWhileWaiting === true,
  );
  return applyPersistedRemoteControlLocalEffects({
    settings,
    applyLaunchAtLogin,
    updateBackgroundIndicator: updateRemoteControlBackgroundIndicator,
  });
}
import { createMainActivityTerminalOptions } from "./main-activity-terminal-options.mjs";
