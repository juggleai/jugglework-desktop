import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { resolveJuggleWorkServerConfigPath } from "./runtime-config-paths.mjs";
import { createWorkspaceStore } from "./workspace-store.mjs";
import {
  collectTrustedLegacyHostTokenHashes,
  commandMatchesPackagedSidecar,
  createRuntimeManager,
  denModelsCatalogUrl,
  embeddedServerImportUrl,
  enrichedPath,
  extraPathEntries,
  goBinPaths,
  prioritizeWorkspacePaths,
  resolveOfficeEngineResourceDirectory,
  resolveReferenceMediaTools,
  seedWorkspacePathsForEmbeddedServer,
  selectStickyJuggleWorkPortWorkspace,
  shouldReuseHealthyManagedRuntime,
  snapshotEngineState,
} from "./runtime.mjs";

describe("collectTrustedLegacyHostTokenHashes", () => {
  it("hashes and deduplicates retained host credentials without returning plaintext", () => {
    const hashes = collectTrustedLegacyHostTokenHashes({
      workspaces: {
        first: { hostToken: "legacy-host-a" },
        duplicate: { hostToken: "legacy-host-a" },
        second: { hostToken: "legacy-host-b" },
        malformed: { hostToken: "" },
      },
    });

    assert.equal(hashes.length, 2);
    assert.equal(hashes.every((value) => /^[a-f0-9]{64}$/.test(value)), true);
    assert.equal(hashes.includes("legacy-host-a"), false);
    assert.equal(hashes.includes("legacy-host-b"), false);
  });
});

async function listen(server, port = 0) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return address.port;
}

async function closeServer(server) {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

describe("prioritizeWorkspacePaths", () => {
  it("keeps the active runtime workspace first", () => {
    assert.deepEqual(
      prioritizeWorkspacePaths("/workspace/current", ["/workspace/other", "/workspace/current"]),
      ["/workspace/current", "/workspace/other"],
    );
  });

  it("dedupes equivalent paths", () => {
    assert.deepEqual(
      prioritizeWorkspacePaths("/workspace/current/../current", ["/workspace/current"]),
      ["/workspace/current/../current"],
    );
  });
});

describe("seedWorkspacePathsForEmbeddedServer", () => {
  it("uses persisted server config instead of Electron workspace state once config exists", () => {
    assert.deepEqual(
      seedWorkspacePathsForEmbeddedServer(["/workspace/legacy"], true),
      [],
    );
  });

  it("seeds from Electron workspace state before server config exists", () => {
    assert.deepEqual(
      seedWorkspacePathsForEmbeddedServer(["/workspace/first"], false),
      ["/workspace/first"],
    );
  });
});

describe("selectStickyJuggleWorkPortWorkspace", () => {
  it("uses the requested workspace even when server config owns workspace loading", () => {
    assert.equal(
      selectStickyJuggleWorkPortWorkspace(["/workspace/current"], []),
      "/workspace/current",
    );
  });

  it("falls back to server workspace paths when no requested path is available", () => {
    assert.equal(
      selectStickyJuggleWorkPortWorkspace([], ["/workspace/from-server"]),
      "/workspace/from-server",
    );
  });
});

describe("shouldReuseHealthyManagedRuntime", () => {
  it("reuses one healthy managed engine when the selected workspace changes", () => {
    assert.equal(shouldReuseHealthyManagedRuntime({
      forceRestart: false,
      inProcess: true,
      lifecycleState: "healthy",
      remoteAccessEnabled: false,
      requestedRemoteAccess: false,
      running: true,
      baseUrl: "http://127.0.0.1:4097",
      hasToken: true,
    }), true);
  });

  it("does not reuse when a restart or remote-access change is required", () => {
    const healthy = {
      inProcess: true,
      lifecycleState: "healthy",
      remoteAccessEnabled: false,
      requestedRemoteAccess: false,
      running: true,
      baseUrl: "http://127.0.0.1:4097",
      hasToken: true,
    };
    assert.equal(shouldReuseHealthyManagedRuntime({ ...healthy, forceRestart: true }), false);
    assert.equal(shouldReuseHealthyManagedRuntime({ ...healthy, forceRestart: false, requestedRemoteAccess: true }), false);
  });
});

describe("commandMatchesPackagedSidecar", () => {
  it("matches packaged opencode sidecars with platform suffixes", () => {
    assert.equal(
      commandMatchesPackagedSidecar(
        "/Applications/JuggleWork.app/Contents/Resources/sidecars/opencode-aarch64-apple-darwin serve --hostname 127.0.0.1 --port 49174 --cors *",
        ["/Applications/JuggleWork.app/Contents/Resources/sidecars"],
      ),
      true,
    );
  });

  it("does not match unrelated opencode processes outside sidecar directories", () => {
    assert.equal(
      commandMatchesPackagedSidecar(
        "/usr/local/bin/opencode serve --hostname 127.0.0.1 --port 49174",
        ["/Applications/JuggleWork.app/Contents/Resources/sidecars"],
      ),
      false,
    );
  });

  it("does not inspect retired orchestrator processes during runtime cleanup", () => {
    assert.equal(
      commandMatchesPackagedSidecar(
        "/Applications/JuggleWork.app/Contents/Resources/sidecars/jugglework-orchestrator daemon run",
        ["/Applications/JuggleWork.app/Contents/Resources/sidecars"],
      ),
      false,
    );
  });
});

describe("Electron managed runtime", () => {
  it("marks missing or untrusted packaged reference tools unavailable but keeps development defaults", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "jugglework-reference-tools-"));
    try {
      const resources = path.join(root, "JuggleWork.app", "Contents", "Resources");
      assert.equal(resolveReferenceMediaTools(false, resources), undefined);
      assert.equal(resolveReferenceMediaTools(true, resources), null);
      const mediaTools = path.join(resources, "mediaTools");
      await mkdir(mediaTools, { recursive: true });
      const suffix = process.platform === "win32" ? ".exe" : "";
      for (const tool of ["ffmpeg", "ffprobe"]) {
        await writeFile(path.join(mediaTools, `${tool}${suffix}`), "not a trusted executable", { mode: 0o755 });
      }
      assert.equal(resolveReferenceMediaTools(true, resources), null);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("resolves Office resources from the application rather than working directory or external App", () => {
    for (const resourcesPath of ["/Applications/JuggleWork.app/Contents/Resources", "C:/Program Files/JuggleWork/resources"]) {
      assert.equal(resolveOfficeEngineResourceDirectory({ isPackaged: true, desktopRoot: "/unrelated/app.asar", resourcesPath }), path.join(resourcesPath, "office-engine"));
    }
    assert.equal(resolveOfficeEngineResourceDirectory({ isPackaged: false, desktopRoot: "/project/apps/desktop", resourcesPath: "/electron/resources" }), path.join("/project/apps/desktop", "resources/office-engine"));
    assert.throws(() => resolveOfficeEngineResourceDirectory({ isPackaged: true, desktopRoot: "/unrelated" }), /Resources/);
  });
  it("starts through embedded Server without locating or spawning orchestrator", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "jugglework-electron-runtime-"));
    const desktopRoot = path.join(root, "desktop");
    const workspacePath = path.join(root, "workspace");
    const userDataPath = path.join(root, "user-data");
    const homePath = path.join(root, "home");
    const sidecarDir = path.join(desktopRoot, "resources", "sidecars");
    const opencodePath = path.join(sidecarDir, process.platform === "win32" ? "opencode.exe" : "opencode");
    const orchestratorMarker = path.join(root, "orchestrator-spawned");
    const legacyDataDir = path.join(root, "legacy-orchestrator-data");
    const previousDataDir = process.env.JUGGLEWORK_DATA_DIR;
    const previousServerConfig = process.env.JUGGLEWORK_SERVER_CONFIG;
    const servers = [];
    let manager = null;
    /** @type {any} */
    let embeddedStartOptions = null;
    let legacyStateRequests = 0;
    let stopFailure = null;
    let stopChecks = 0;
    let activeSessionRuns = false;
    let videoWorkshopInstalled = false;

    try {
      await mkdir(sidecarDir, { recursive: true });
      await mkdir(workspacePath, { recursive: true });
      await mkdir(homePath, { recursive: true });
      await mkdir(legacyDataDir, { recursive: true });
      await writeFile(opencodePath, "#!/bin/sh\nexit 99\n");
      await chmod(opencodePath, 0o755);
      await writeFile(
        path.join(sidecarDir, "jugglework-orchestrator"),
        `#!/bin/sh\nprintf spawned > ${JSON.stringify(orchestratorMarker)}\nexit 98\n`,
      );
      await chmod(path.join(sidecarDir, "jugglework-orchestrator"), 0o755);

      const legacyStateServer = http.createServer((_request, response) => {
        legacyStateRequests += 1;
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end("{}");
      });
      servers.push(legacyStateServer);
      const legacyPort = await listen(legacyStateServer);
      await writeFile(
        path.join(legacyDataDir, "jugglework-orchestrator-state.json"),
        JSON.stringify({ daemon: { baseUrl: `http://127.0.0.1:${legacyPort}` } }),
      );

      process.env.JUGGLEWORK_DATA_DIR = legacyDataDir;
      process.env.JUGGLEWORK_SERVER_CONFIG = path.join(root, "server.json");
      const app = {
        isPackaged: false,
        getPath(name) {
          if (name === "userData") return userDataPath;
          if (name === "home") return homePath;
          if (name === "exe") return path.join(desktopRoot, "JuggleWork");
          throw new Error(`Unexpected app path: ${name}`);
        },
      };

      manager = createRuntimeManager({
        app,
        desktopRoot,
        listLocalWorkspacePaths: async () => [workspacePath],
        readDenBaseUrl: () => null,
        videoWorkshopAvailable: async () => videoWorkshopInstalled,
        beforeStop: async () => {
          stopChecks++;
          if (stopFailure) throw stopFailure;
        },
        startEmbeddedServer: async (options) => {
          embeddedStartOptions = options;
          const server = http.createServer((request, response) => {
            response.setHeader("Content-Type", "application/json");
            if (request.url === "/tokens" && request.method === "POST") {
              response.end(JSON.stringify({ token: "owner-token" }));
              return;
            }
            if (request.url === "/workspaces") {
              response.end(JSON.stringify({
                items: [{
                  opencode: {
                    baseUrl: "http://127.0.0.1:43123",
                    directory: workspacePath,
                  },
                }],
              }));
              return;
            }
            response.statusCode = 404;
            response.end("{}");
          });
          servers.push(server);
          const port = await listen(server, options.port);
          return {
            port,
            url: `http://127.0.0.1:${port}`,
            managedOpencodeExecution: null,
            managedOpencode: { pid: 43210, isAlive: () => true },
            hasActiveSessionRuns: () => activeSessionRuns,
            listActiveSessionRuns: () => activeSessionRuns
              ? [{ workspaceId: "ws_runtime", sessionId: "ses_runtime", runId: "run_runtime", title: "Runtime task" }]
              : [],
            reconcileActiveSessionRuns: async () => activeSessionRuns
              ? [{ workspaceId: "ws_runtime", sessionId: "ses_runtime", runId: "run_runtime", title: "Runtime task" }]
              : [],
            stop: () => closeServer(server),
          };
        },
      });

      assert.equal(manager.managedServerAccess(), null);
      // 系统文件先启动，再进入聊天时仍复用相同 Server，避免丢失本机文档模型。
      const fileRuntime = await manager.ensureFileRuntime();
      assert.equal(fileRuntime.running, true);
      const firstServer = embeddedStartOptions;
      assert.equal(await firstServer.videoWorkshopAvailable(), false);
      videoWorkshopInstalled = true;
      assert.equal(await firstServer.videoWorkshopAvailable(), true);
      videoWorkshopInstalled = false;
      assert.equal(await firstServer.videoWorkshopAvailable(), false);
      const engine = await manager.engineStart(workspacePath, { workspacePaths: [workspacePath] });
      assert.equal(embeddedStartOptions, firstServer);
      assert.equal(engine.runtime, "direct");
      assert.equal(engine.running, true);
      assert.equal(engine.managedByServer, true);
      assert.equal(embeddedStartOptions.manageOpencode, true);
      assert.equal(embeddedStartOptions.officeResourceDirectory, path.join(desktopRoot, "resources/office-engine"));
      assert.equal(embeddedStartOptions.opencodeBin, opencodePath);
      assert.equal(embeddedStartOptions.workspaces[0], workspacePath);
      assert.deepEqual(manager.managedServerAccess(), {
        baseUrl: `http://127.0.0.1:${embeddedStartOptions.port}`,
        clientToken: embeddedStartOptions.token,
      });
      assert.equal(Object.hasOwn(manager.managedServerAccess(), "ownerToken"), false);
      assert.equal(Object.hasOwn(manager.managedServerAccess(), "hostToken"), false);

      const status = await manager.runtimeStatus();
      assert.equal(status.lifecycleState, "healthy");
      assert.equal(status.juggleworkServer.running, true);
      const activation = await manager.workspaceActivate({ workspacePath, name: "Workspace" });
      assert.equal(activation.path, workspacePath);
      assert.equal(activation.name, "Workspace");
      assert.ok(activation.id);
      assert.equal(await manager.engineDispose(workspacePath), true);
      assert.equal(legacyStateRequests, 0);
      await assert.rejects(readFile(orchestratorMarker, "utf8"), { code: "ENOENT" });

      // TIPS: 所有实际替换/停止入口都必须先保护文档；取消后原服务、凭据和健康状态保持有效。
      const accessBefore = manager.managedServerAccess();
      const operations = [
        () => manager.juggleworkServerRestart({}),
        () => manager.engineRestart({}),
        () => manager.engineStop(),
        () => manager.prepareFreshRuntime(),
      ];
      for (const failure of [new Error("用户取消"), new Error("磁盘写入失败")]) {
        stopFailure = failure;
        for (const operation of operations) {
          await assert.rejects(operation, (error) => error === failure);
          assert.deepEqual(manager.managedServerAccess(), accessBefore);
          assert.equal((await manager.runtimeStatus()).lifecycleState, "healthy");
          assert.equal(embeddedStartOptions, firstServer);
        }
      }
      assert.equal(stopChecks, 8);
      stopFailure = null;
      activeSessionRuns = true;
      assert.equal(manager.hasActiveSessionRuns(), true);
      assert.equal(manager.listActiveSessionRuns().length, 1);
      assert.equal((await manager.reconcileActiveSessionRuns()).length, 1);
      for (const operation of operations) {
        await assert.rejects(operation, { code: "runtime_stop_blocked_active_runs" });
        assert.deepEqual(manager.managedServerAccess(), accessBefore);
        assert.equal((await manager.runtimeStatus()).lifecycleState, "healthy");
      }
      assert.equal(stopChecks, 8);
      activeSessionRuns = false;
      await manager.juggleworkServerRestart({});
      assert.equal(stopChecks, 9);
      assert.notEqual(embeddedStartOptions, firstServer);
      assert.equal((await manager.juggleworkServerInfo()).running, true);
    } finally {
      if (manager) await manager.dispose().catch(() => undefined);
      for (const server of servers) {
        if (server.listening) await closeServer(server).catch(() => undefined);
      }
      if (previousDataDir === undefined) delete process.env.JUGGLEWORK_DATA_DIR;
      else process.env.JUGGLEWORK_DATA_DIR = previousDataDir;
      if (previousServerConfig === undefined) delete process.env.JUGGLEWORK_SERVER_CONFIG;
      else process.env.JUGGLEWORK_SERVER_CONFIG = previousServerConfig;
      await rm(root, { recursive: true, force: true });
    }
  });

  it("delegates sandbox start to the Desktop sandbox runtime", async () => {
    const calls = [];
    const expected = {
      juggleworkUrl: "http://127.0.0.1:43123",
      token: "token",
      hostToken: "host-token",
      port: 43123,
      sandboxBackend: "docker",
      sandboxRunId: "run-1",
      sandboxContainerName: "jugglework-sandbox-run-1",
    };
    const manager = createRuntimeManager({
      app: {
        getPath(name) {
          if (name === "userData") return "/tmp/jugglework-runtime-user-data";
          if (name === "home") return "/tmp";
          if (name === "exe") return "/tmp/JuggleWork";
          throw new Error(`Unexpected app path: ${name}`);
        },
      },
      desktopRoot: "/tmp/jugglework-desktop",
      listLocalWorkspacePaths: async () => [],
      readDenBaseUrl: () => null,
      sandboxRuntime: {
        start: async (options) => { calls.push(options); return expected; },
        doctor: async () => ({ ready: true }),
        stop: async () => ({ ok: true }),
        cleanup: async () => ({ candidates: [], removed: [], errors: [] }),
        debugProbe: async () => ({ ready: true }),
      },
    });

    assert.equal(await manager.sandboxStart({ workspacePath: "/workspace", sandboxBackend: "docker" }), expected);
    assert.deepEqual(calls, [
      { workspacePath: "/workspace", sandboxBackend: "docker" },
    ]);
  });

  it("waits for managed shutdown and rejects lifecycle starts after disposal begins", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "jugglework-runtime-dispose-"));
    const workspacePath = path.join(root, "workspace");
    const servers = [];
    let stopStarted = () => {};
    const started = new Promise((resolve) => { stopStarted = () => resolve(undefined); });
    let finishStop = () => {};
    const stopBarrier = new Promise((resolve) => { finishStop = () => resolve(undefined); });
    let managedAlive = true;
    const manager = createRuntimeManager({
      app: {
        isPackaged: false,
        getPath(name) {
          if (name === "userData") return path.join(root, "user-data");
          if (name === "home") return root;
          if (name === "exe") return path.join(root, "JuggleWork");
          throw new Error(`Unexpected app path: ${name}`);
        },
      },
      desktopRoot: path.join(root, "desktop"),
      listLocalWorkspacePaths: async () => [workspacePath],
      readDenBaseUrl: () => null,
      startEmbeddedServer: async () => {
        const server = http.createServer((request, response) => {
          response.setHeader("Content-Type", "application/json");
          if (request.url === "/tokens" && request.method === "POST") {
            response.end(JSON.stringify({ token: "owner-token" }));
            return;
          }
          if (request.url === "/workspaces") {
            response.end(JSON.stringify({ items: [] }));
            return;
          }
          response.statusCode = 404;
          response.end("{}");
        });
        servers.push(server);
        const port = await listen(server);
        return {
          port,
          url: `http://127.0.0.1:${port}`,
          managedOpencodeExecution: null,
          managedOpencode: { pid: 12345, isAlive: () => managedAlive },
          stop: async () => {
            stopStarted();
            await stopBarrier;
            managedAlive = false;
            await closeServer(server);
          },
        };
      },
    });

    try {
      await mkdir(workspacePath, { recursive: true });
      await manager.engineStart(workspacePath, { workspacePaths: [workspacePath] });
      const disposal = manager.dispose();
      await started;
      await assert.rejects(
        manager.engineStart(workspacePath, { workspacePaths: [workspacePath] }),
        /Runtime is shutting down/,
      );
      let disposalSettled = false;
      void disposal.finally(() => { disposalSettled = true; });
      await Promise.resolve();
      assert.equal(disposalSettled, false);
      finishStop();
      await disposal;
      assert.equal(managedAlive, false);
      assert.equal((await manager.runtimeStatus()).juggleworkServer.running, false);
    } finally {
      finishStop();
      await manager.dispose().catch(() => undefined);
      for (const server of servers) {
        if (server.listening) await closeServer(server).catch(() => undefined);
      }
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects disposal when managed OpenCode remains alive", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "jugglework-runtime-stuck-"));
    const workspacePath = path.join(root, "workspace");
    const servers = [];
    let stops = 0;
    const manager = createRuntimeManager({
      app: {
        isPackaged: false,
        getPath(name) {
          if (name === "userData") return path.join(root, "user-data");
          if (name === "home") return root;
          if (name === "exe") return path.join(root, "JuggleWork");
          throw new Error(`Unexpected app path: ${name}`);
        },
      },
      desktopRoot: path.join(root, "desktop"),
      listLocalWorkspacePaths: async () => [workspacePath],
      readDenBaseUrl: () => null,
      startEmbeddedServer: async () => {
        const server = http.createServer((request, response) => {
          response.setHeader("Content-Type", "application/json");
          if (request.url === "/tokens" && request.method === "POST") {
            response.end(JSON.stringify({ token: "owner-token" }));
            return;
          }
          if (request.url === "/workspaces") {
            response.end(JSON.stringify({ items: [] }));
            return;
          }
          response.statusCode = 404;
          response.end("{}");
        });
        servers.push(server);
        const port = await listen(server);
        return {
          port,
          url: `http://127.0.0.1:${port}`,
          managedOpencodeExecution: null,
          managedOpencode: { pid: 12346, isAlive: () => true },
          stop: async () => {
            stops += 1;
            if (server.listening) await closeServer(server);
          },
        };
      },
    });

    try {
      await mkdir(workspacePath, { recursive: true });
      await manager.engineStart(workspacePath, { workspacePaths: [workspacePath] });
      await assert.rejects(manager.dispose(), /Managed OpenCode did not exit/);
      await assert.rejects(manager.dispose(), /Managed OpenCode did not exit/);
      assert.equal(stops, 2);
    } finally {
      for (const server of servers) {
        if (server.listening) await closeServer(server).catch(() => undefined);
      }
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("embeddedServerImportUrl", () => {
  it("returns the same file URL for unchanged metadata", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "jugglework-runtime-"));
    try {
      const embeddedPath = path.join(dir, "embedded.js");
      await writeFile(embeddedPath, "export const value = 1;\n");

      const first = embeddedServerImportUrl(embeddedPath);
      const second = embeddedServerImportUrl(embeddedPath);
      const url = new URL(first);

      assert.equal(first, second);
      assert.equal(url.protocol, "file:");
      assert.equal(fileURLToPath(url), embeddedPath);
      assert.ok(url.searchParams.get("mtimeMs"));
      assert.equal(url.searchParams.get("size"), String("export const value = 1;\n".length));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("changes when the file metadata changes", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "jugglework-runtime-"));
    try {
      const embeddedPath = path.join(dir, "embedded.js");
      await writeFile(embeddedPath, "export const value = 1;\n");
      const first = embeddedServerImportUrl(embeddedPath);

      await writeFile(embeddedPath, "export const value = 12;\n");

      assert.notEqual(embeddedServerImportUrl(embeddedPath), first);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("falls back to the plain file URL if stat fails", () => {
    const missingPath = path.join(os.tmpdir(), "jugglework-missing-embedded.js");

    assert.equal(embeddedServerImportUrl(missingPath), pathToFileURL(missingPath).href);
  });
});

describe("resolveJuggleWorkServerConfigPath", () => {
  it("respects explicit server config path", () => {
    const configuredPath = path.join(os.tmpdir(), "jugglework", "server.json");
    assert.equal(
      resolveJuggleWorkServerConfigPath({ JUGGLEWORK_SERVER_CONFIG: configuredPath }),
      path.resolve(configuredPath),
    );
  });

  it("uses XDG config home on Unix", () => {
    if (process.platform === "win32") return;
    assert.equal(
      resolveJuggleWorkServerConfigPath({ XDG_CONFIG_HOME: "/tmp/xdg" }),
      "/tmp/xdg/jugglework/server.json",
    );
  });

  it("starts the Windows dev server with isolated app data and loads only the dev env file", {
    skip: process.platform !== "win32",
  }, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "jugglework-dev-isolation-"));
    const devUserData = path.join(root, "desktop-dev");
    const installedAppData = path.join(root, "installed");
    const devAppData = path.join(devUserData, "jugglework-dev-data", "home", "AppData", "Roaming");
    const workspacePath = path.join(root, "workspace");
    const previousEnv = { ...process.env };
    const stopBeforeListening = new Error("Stop before opening the embedded server");
    const app = {
      isPackaged: false,
      getPath(name) {
        if (name === "userData") return devUserData;
        if (name === "home") return root;
        if (name === "exe") return path.join(root, "JuggleWork.exe");
        throw new Error(`Unexpected app path: ${name}`);
      },
    };
    const manager = createRuntimeManager({
      app,
      desktopRoot: path.join(root, "desktop"),
      listLocalWorkspacePaths: async () => [workspacePath],
      readDenBaseUrl: () => null,
      startEmbeddedServer: async (options) => {
        assert.equal(options.configPath, path.join(devAppData, "jugglework", "server.json"));
        assert.equal(process.env.APPDATA, devAppData);
        assert.equal(process.env.JW_TEST_DEV_ENV_VALUE, "dev");
        assert.equal(process.env.JW_TEST_INSTALLED_ENV_VALUE, undefined);
        throw stopBeforeListening;
      },
    });

    try {
      process.env.JUGGLEWORK_DEV_MODE = "1";
      process.env.APPDATA = installedAppData;
      delete process.env.JUGGLEWORK_SERVER_CONFIG;
      delete process.env.JUGGLEWORK_ENV_STORE;
      delete process.env.JW_TEST_DEV_ENV_VALUE;
      delete process.env.JW_TEST_INSTALLED_ENV_VALUE;
      await mkdir(workspacePath, { recursive: true });
      for (const [appData, key, value] of [
        [installedAppData, "JW_TEST_INSTALLED_ENV_VALUE", "installed"],
        [devAppData, "JW_TEST_DEV_ENV_VALUE", "dev"],
      ]) {
        const configDir = path.join(appData, "jugglework");
        await mkdir(configDir, { recursive: true });
        await writeFile(path.join(configDir, "env.json"), JSON.stringify({ variables: [{ key, value }] }));
      }
      await writeFile(path.join(installedAppData, "jugglework", "server.json"), JSON.stringify({
        workspaces: [{ id: "installed-workspace", path: workspacePath }],
      }));
      const store = createWorkspaceStore({
        app,
        defaultDenBaseUrl: "https://example.test",
        defaultRequireSignin: false,
        forceRequireSignin: false,
      });
      assert.deepEqual((await store.readWorkspaceState()).workspaces, []);
      await assert.rejects(manager.engineStart(workspacePath, { workspacePaths: [workspacePath] }), (error) => error === stopBeforeListening);
    } finally {
      await manager.dispose();
      for (const key of Object.keys(process.env)) {
        if (!Object.hasOwn(previousEnv, key)) delete process.env[key];
      }
      Object.assign(process.env, previousEnv);
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("snapshotEngineState", () => {
  it("reports server-managed OpenCode liveness and pid without a child handle", () => {
    const snapshot = snapshotEngineState({
      child: null,
      childExited: false,
      runtime: "direct",
      projectDir: "/workspace/current",
      hostname: "127.0.0.1",
      port: 4097,
      baseUrl: "http://127.0.0.1:4097",
      opencodeUsername: null,
      opencodePassword: null,
      opencodeBinPath: null,
      opencodeBinSource: null,
      managedByServer: true,
      managedPid: 12345,
      managedIsAlive: () => true,
      lastStdout: null,
      lastStderr: null,
      execution: null,
    });
    assert.equal(snapshot.running, true);
    assert.equal(snapshot.managedByServer, true);
    assert.equal(snapshot.pid, 12345);
  });
});

describe("denModelsCatalogUrl", () => {
  it("points the engine at the connected deployment's catalog", () => {
    for (const baseUrl of [
      "https://juggle.example.test",
      "https://juggle.example.test/",
      "https://juggle.example.test/jwork",
      "https://juggle.example.test/jwork/api",
    ]) {
      assert.equal(denModelsCatalogUrl(baseUrl), "https://juggle.example.test/jwork/models");
    }
  });

  it("keeps a deployment mounted under a sub-path", () => {
    assert.equal(
      denModelsCatalogUrl("https://host.example/base/api/den"),
      "https://host.example/base/jwork/models",
    );
  });

  it("points the hosted engine at the hosted deployment catalog", () => {
    assert.equal(denModelsCatalogUrl("https://work.juggle.im"), "https://work.juggle.im/jwork/models");
    assert.equal(denModelsCatalogUrl("https://work.juggle.im/api/den"), "https://work.juggle.im/jwork/models");
  });

  it("returns null rather than a broken URL for unusable input", () => {
    for (const value of ["", "   ", "not a url", "ftp://host/path", null, undefined]) {
      assert.equal(denModelsCatalogUrl(value), null);
    }
  });
});

describe("Go toolchain on the task PATH", () => {
  // The Unix system install is outside the temporary home. Assert its position
  // when present without depending on whether the test runner has installed Go.
  const systemGo = "/usr/local/go/bin";
  const systemGoPaths = statSync(systemGo, { throwIfNoEntry: false })?.isDirectory() ? [systemGo] : [];
  const withHome = async (layout, run) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "jugglework-go-path-"));
    try {
      for (const dir of layout) await mkdir(path.join(home, dir), { recursive: true });
      return await run(home);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  };

  it("finds a user-local toolchain and go install output, toolchain first", async () => {
    await withHome([".local/go/bin", "go/bin"], (home) => {
      assert.deepEqual(goBinPaths(home, {}, "darwin"), [
        path.join(home, ".local", "go", "bin"),
        ...systemGoPaths,
        path.join(home, "go", "bin"),
      ]);
    });
  });

  it("only returns directories that exist", async () => {
    await withHome(["go/bin"], (home) => {
      assert.deepEqual(goBinPaths(home, {}, "darwin"), [...systemGoPaths, path.join(home, "go", "bin")]);
    });
    await withHome([], (home) => {
      assert.deepEqual(goBinPaths(home, {}, "linux"), systemGoPaths);
    });
  });

  it("honours GOROOT, GOBIN and every GOPATH entry before the defaults", async () => {
    await withHome(["custom/goroot/bin", "custom/gobin", "gp1/bin", "gp2/bin", ".local/go/bin", "go/bin"], (home) => {
      const env = {
        GOROOT: path.join(home, "custom", "goroot"),
        GOBIN: path.join(home, "custom", "gobin"),
        GOPATH: [path.join(home, "gp1"), path.join(home, "gp2")].join(path.delimiter),
      };
      assert.deepEqual(goBinPaths(home, env, "darwin"), [
        path.join(home, "custom", "goroot", "bin"),
        path.join(home, ".local", "go", "bin"),
        ...systemGoPaths,
        path.join(home, "custom", "gobin"),
        path.join(home, "gp1", "bin"),
        path.join(home, "gp2", "bin"),
        path.join(home, "go", "bin"),
      ]);
    });
  });

  it("ignores blank GOROOT, GOBIN and GOPATH values", async () => {
    await withHome([".local/go/bin"], (home) => {
      assert.deepEqual(goBinPaths(home, { GOROOT: "  ", GOBIN: "", GOPATH: " " }, "darwin"), [
        path.join(home, ".local", "go", "bin"),
        ...systemGoPaths,
      ]);
    });
  });

  it("adds the Go directories to the enriched PATH without duplicating them", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "jugglework-go-path-"));
    const previousHome = process.env.HOME;
    const previousGopath = process.env.GOPATH;
    try {
      await mkdir(path.join(home, ".local", "go", "bin"), { recursive: true });
      await mkdir(path.join(home, "go", "bin"), { recursive: true });
      process.env.HOME = home;
      delete process.env.GOPATH;
      const goBin = path.join(home, ".local", "go", "bin");
      const entries = enrichedPath([], [goBin, "/usr/bin"].join(path.delimiter)).split(path.delimiter);
      assert.equal(entries.filter((entry) => entry === goBin).length, 1);
      assert.ok(entries.includes(path.join(home, "go", "bin")));
      assert.ok(entries.includes("/usr/bin"));
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      if (previousGopath !== undefined) process.env.GOPATH = previousGopath;
      await rm(home, { recursive: true, force: true });
    }
  });

  it("keeps the existing entries when no Go install is present", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "jugglework-go-path-"));
    const previousHome = process.env.HOME;
    try {
      process.env.HOME = home;
      assert.ok(extraPathEntries().every((entry) => !/[/\\]go[/\\]bin$/.test(entry) || !entry.startsWith(home)));
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      await rm(home, { recursive: true, force: true });
    }
  });
});
