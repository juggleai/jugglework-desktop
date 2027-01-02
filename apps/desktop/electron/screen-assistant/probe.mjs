import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export function launchProbe(binary, onKey, onFailure, hotkey = true, operations = false, dialogue = false, crossApp = false, discoverApps = false, genericControls = false) {
  const child = spawn(
    binary,
    [
      "assistant",
      ...(dialogue ? ["--dialogue"] : []),
      ...(crossApp ? ["--cross-app"] : []),
      ...(crossApp && discoverApps ? ["--app-directory"] : []),
      ...(crossApp && genericControls ? ["--generic-controls"] : []),
      ...(hotkey ? [] : ["--no-hotkey"]),
      ...(operations ? ["--operations"] : []),
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const pending = new Map();
  let sequence = 0,
    closed = false;
  function close(error) {
    if (closed) return;
    closed = true;
    for (const { reject } of pending.values()) reject(error ?? new Error("probe_closed"));
    pending.clear();
    child.stdin.end();
    if (child.exitCode === null) child.kill();
    if (error) onFailure(error);
  }
  function wait(id, timeout = 5000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => close(new Error("probe_timeout")), timeout);
      pending.set(id, {
        resolve: (result) => {
          clearTimeout(timer);
          resolve(result);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
  }
  const ready = wait(0, crossApp ? 14000 : 5000);
  child.once("error", close);
  child.stdin.on("error", close);
  child.once("exit", () => close(new Error("probe_exited")));
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (closed) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return close(new Error("invalid_probe_event"));
    }
    if (
      message.event === "down" ||
      message.event === "up" ||
      message.event === "escape" ||
      message.event === "activation" ||
      message.event === "interrupt"
    )
      return onKey(message.event, message.app, message.reason);
    const id = message.event === "ready" ? 0 : message.request;
    const handler = pending.get(id);
    if (!handler) return close(new Error("unknown_probe_reply"));
    pending.delete(id);
    if (message.error) handler.reject(new Error(message.error));
    else handler.resolve(message);
  });
  function request(op, fields) {
    if (closed) return Promise.reject(new Error("probe_closed"));
    const request = ++sequence;
    const reply = wait(request, op === "activateApp" ? 15000 : op === "catalog" && discoverApps ? 12000 : 5000);
    child.stdin.write(JSON.stringify({ op, request, ...fields }) + "\n");
    return reply;
  }
  return {
    ready,
    close,
    demo: () => request("visionDemo", {}),
    swap: (token, revision) => request("demoSwap", { token, revision }),
    startVision: (token) => request("visionStart", { token }),
    stopVision: (token) => request("visionStop", { token }),
    visionStatus: (token) => request("visionStatus", { token }),
    checkVision: (token, snapshot) => request("visionCheck", { token, snapshot }),
    visionImage: (token, snapshot) => request("visionImage", { token, snapshot }),
    windows: () => request("windows", {}),
    select: (id) => request("select", { id }),
    catalog: () => request("catalog", {}),
    activateApp: (app) => request("activateApp", { app }),
    cancelSwitch: () => request("cancelSwitch", {}),
    inspect: (token, kind, argument) => request("inspect", { token, kind, argument }),
    boundFocus: token => request("boundFocus", { token }),
    calculatorFocus: (token, raise) => request("calculatorFocus", { token, raise }),
    calculatorReading: (token) => request("calculatorReading", { token }),
    prepare: (token, kind, argument, receipt, revision, initial, selection = undefined) =>
      request("prepare", { token, kind, argument, receipt, revision, initial, selection }),
    commit: (token, ticket, revision) => request("commit", { token, ticket, revision }),
    scan: (token, controls = true) => request("scan", { token, controls }),
    mark: (token, snapshot, ref) => request("mark", { token, snapshot, ref }),
    clear: (token) => request("clear", { token }),
    bind: (pid, windowId) => request("bind", { pid, windowId }),
    observe: (token) => request("observe", { token }),
    release: (token) => request("release", { token }),
  };
}
