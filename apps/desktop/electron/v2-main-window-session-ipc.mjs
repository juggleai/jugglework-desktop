// Register only after the ordinary window and its private v2 lease exist.
// The caller supplies Electron IPC explicitly so authorization is testable.
import { v2MainWindowBind, v2MainWindowRevoked, v2MainWindowSession } from "./v2-main-window-channels.mjs";

const arity = new Map([
  ["getSessionReadCapabilities", 0], ["getSessionSnapshot", 1],
  ["getSessionRun", 2], ["startSessionRun", 3], ["listSessions", 0], ["createSession", 1],
]);

function messagesArgs(args) {
  if (args.length < 2 || args.length > 3) return null;
  const [id, limit, before] = args;
  if (typeof id !== "string" || !/^ses_[A-Za-z0-9_-]{1,252}$/.test(id) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      (args.length === 3 && (typeof before !== "string" || !before.length || before.length > 4096))) return null;
  return [id, { limit, before }];
}

export function assertV2MainWindowRuntime(runtime) {
  if (runtime?.workspaceId !== "v2-main-window" || runtime.version !== "2.5.0" ||
      !(runtime.signal instanceof AbortSignal) || runtime.signal.aborted || typeof runtime.close !== "function" ||
      [...arity.keys(), "getSessionMessages"].some(name => typeof runtime[name] !== "function")) {
    throw new Error("v2 main-window lease unavailable");
  }
}

export function registerV2MainWindowSessionIpc({ ipcMain, webContents, rendererUrl, runtime, activate = undefined, fence = undefined, signOut = undefined }) {
  if (runtime.workspaceId !== "v2-main-window" || runtime.version !== "2.5.0" || runtime.signal.aborted) {
    throw new Error("v2 main-window lease unavailable");
  }
  const target = new URL(rendererUrl);
  target.hash = "";
  let boundFrame;
  let disposed = false;
  const authorized = event => {
    try {
      if (disposed || runtime.signal.aborted || webContents.isDestroyed() || event.sender !== webContents ||
          !event.senderFrame || event.senderFrame !== webContents.mainFrame) return false;
      const actual = new URL(event.senderFrame.url);
      actual.hash = "";
      return target.href === actual.href;
    } catch { return false; }
  };
  const bind = event => {
    const accepted = !boundFrame && authorized(event);
    if (accepted) boundFrame = event.senderFrame;
    event.returnValue = accepted;
  };
  ipcMain.handle(v2MainWindowSession, async (event, operation, args, ...extra) => {
    const denied = () => new Error("v2 main-window IPC request denied");
    if (!authorized(event) || event.senderFrame !== boundFrame || !Array.isArray(args) || extra.length) throw denied();
    if (operation === "fence" && fence && !args.length) return fence();
    if (operation === "signOut" && signOut && !args.length) return signOut();
    if (activate && operation === "preferredModel" && args.length === 1 && typeof args[0] === "string") {
      const model = await runtime.preferredModel(args[0]);
      if (!authorized(event)) throw denied();
      return model;
    }
    if (activate && operation === "activate" && args.length === 1) {
      await activate(args[0]);
      if (!authorized(event)) throw denied();
      return;
    }
    const parsed = operation === "cloudAction" && args.length === 3 && args.every(arg => typeof arg === "string")
      ? args : operation === "stopSessionRun" && args.length === 2 && args.every(arg => typeof arg === "string")
      ? args : operation === "getSessionMessages" ? messagesArgs(args) :
      arity.has(operation) && args.length === arity.get(operation) && [...args].every(arg => typeof arg === "string") ? args : null;
    if (!parsed || typeof runtime[operation] !== "function") throw denied();
    let result;
    try { result = await runtime[operation](...parsed); }
    catch {
      if (!authorized(event)) throw new Error("v2 main-window IPC lease revoked");
      throw new Error("v2 main-window runtime request failed");
    }
    if (!authorized(event)) throw new Error("v2 main-window IPC lease revoked");
    return result;
  });
  ipcMain.on(v2MainWindowBind, bind);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (boundFrame) {
      try { if (!webContents.isDestroyed() && boundFrame === webContents.mainFrame) boundFrame.send(v2MainWindowRevoked); }
      catch { /* The renderer may already be gone. */ }
    }
    ipcMain.removeHandler(v2MainWindowSession);
    ipcMain.removeListener(v2MainWindowBind, bind);
    runtime.signal.removeEventListener("abort", dispose);
    webContents.removeListener("destroyed", dispose);
  };
  runtime.signal.addEventListener("abort", dispose, { once: true });
  webContents.once("destroyed", dispose);
  return { dispose, isBound: () => !!boundFrame && !disposed,
    owns: event => authorized(event) && boundFrame === event.senderFrame,
    invalidate: () => { if (boundFrame && !disposed && !webContents.isDestroyed()) boundFrame.send(v2MainWindowRevoked); } };
}
