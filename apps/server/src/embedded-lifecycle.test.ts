import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, spyOn, test } from "bun:test";

import { startEmbeddedServer, type EmbeddedServerHandle, type EmbeddedServerOptions } from "./embedded.js";
import * as managedOpencodeModule from "./managed-opencode.js";
import { juggleworkRuntimeConfigFilePath } from "./jugglework-runtime-config.js";
import { writeRuntimeOpencodeConfig } from "./runtime-opencode-config-store.js";
import * as serverModule from "./server.js";
import * as runtimeDb from "./runtime-db.js";
import type { ServerConfig } from "./types.js";

const ENV_NAMES = [
  "HOME",
  "JUGGLEWORK_DEV_MODE",
  "JUGGLEWORK_RUNTIME_DB",
  "JUGGLEWORK_OPENCODE_BASE_URL",
  "JUGGLEWORK_LIFECYCLE_LOG",
] as const;

type Fixture = {
  root: string;
  opencodeBin: string;
  logPath: string;
  handles: EmbeddedServerHandle[];
  restore: () => Promise<void>;
};

function restoreProcessEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

async function writeFakeOpencode(root: string): Promise<string> {
  const binPath = join(root, "fake-opencode.mjs");
  await writeFile(binPath, [
    "#!/usr/bin/env bun",
    "import { appendFileSync } from 'node:fs';",
    "const portIndex = process.argv.indexOf('--port');",
    "const requestedPort = Number(process.argv[portIndex + 1] ?? 0);",
    "const logPath = process.env.JUGGLEWORK_LIFECYCLE_LOG;",
    "const append = (line) => { if (logPath) appendFileSync(logPath, `${line}\\n`); };",
    "append(`SERVER_URL=${process.env.JUGGLEWORK_SERVER_URL ?? ''}`);",
    "const server = Bun.serve({",
    "  hostname: '127.0.0.1',",
    "  port: requestedPort,",
    "  fetch(request) { append(new URL(request.url).pathname); return Response.json({}); },",
    "});",
    "console.log(`opencode server listening on http://127.0.0.1:${server.port}`);",
    "process.on('SIGTERM', () => { append('SIGTERM'); server.stop(true); process.exit(0); });",
  ].join("\n"));
  await chmod(binPath, 0o755);
  return binPath;
}

async function createFixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "jugglework-embedded-lifecycle-"));
  const previousEnv = new Map(ENV_NAMES.map((name) => [name, process.env[name]]));
  const logPath = join(root, "managed-opencode.log");
  const handles: EmbeddedServerHandle[] = [];

  process.env.HOME = join(root, "home");
  process.env.JUGGLEWORK_DEV_MODE = "1";
  process.env.JUGGLEWORK_RUNTIME_DB = join(root, "runtime.sqlite");
  process.env.JUGGLEWORK_LIFECYCLE_LOG = logPath;
  delete process.env.JUGGLEWORK_OPENCODE_BASE_URL;

  return {
    root,
    opencodeBin: await writeFakeOpencode(root),
    logPath,
    handles,
    async restore() {
      const errors: unknown[] = [];
      for (const handle of handles.reverse()) {
        try {
          await handle.stop();
        } catch (error) {
          errors.push(error);
        }
      }
      for (const name of ENV_NAMES) restoreProcessEnv(name, previousEnv.get(name));
      try {
        await rm(root, { recursive: true, force: true });
      } catch (error) {
        errors.push(error);
      }
      if (errors.length) throw new AggregateError(errors, "Failed to clean up embedded lifecycle test");
    },
  };
}

function managedOptions(fixture: Fixture, name: string): EmbeddedServerOptions {
  const workspace = join(fixture.root, `${name}-workspace`);
  return {
    configPath: join(fixture.root, `${name}-server.json`),
    host: "127.0.0.1",
    port: 0,
    token: "server-token",
    hostToken: "host-token",
    workspaces: [workspace],
    manageOpencode: true,
    opencodeBin: fixture.opencodeBin,
    opencodeCwd: workspace,
  };
}

async function startManaged(fixture: Fixture, name: string): Promise<EmbeddedServerHandle> {
  const options = managedOptions(fixture, name);
  await mkdir(options.opencodeCwd ?? "", { recursive: true });
  const handle = await startEmbeddedServer(options);
  fixture.handles.push(handle);
  return handle;
}

function workspaceId(config: ServerConfig): string {
  const id = config.workspaces[0]?.id;
  if (!id) throw new Error("Expected an embedded workspace");
  return id;
}

async function mutateWorkspace(config: ServerConfig, label: string): Promise<void> {
  await writeRuntimeOpencodeConfig(config, workspaceId(config), (current) => ({
    ...current,
    mcp: { [label]: { type: "remote", url: `https://${label}.example.test/mcp` } },
  }));
}

async function runtimeConfigMcp(config: ServerConfig): Promise<Record<string, unknown>> {
  await new Promise((resolve) => setTimeout(resolve, 100));
  const content = await readFile(juggleworkRuntimeConfigFilePath(config), "utf8");
  const parsed = JSON.parse(content) as { mcp?: Record<string, unknown> };
  return parsed.mcp ?? {};
}

async function logLines(path: string): Promise<string[]> {
  const content = await readFile(path, "utf8").catch(() => "");
  return content.split("\n").filter(Boolean);
}

describe("embedded server lifecycle", () => {
  test.serial("游戏索引只迁移匹配的旧登记，新工程发布后立即可见且重启保留", async () => {
    const fixture = await createFixture();
    // The workspace config store caches connections for the process lifetime.
    // Windows requires releasing those handles before removing this fixture.
    const open = runtimeDb.openRuntimeSqliteDatabase;
    const connections = new Set<runtimeDb.RuntimeSqliteDatabase>();
    const spy = spyOn(runtimeDb, "openRuntimeSqliteDatabase").mockImplementation(async path => {
      const db = await open(path);
      const close = db.close;
      connections.add(db);
      db.close = () => { connections.delete(db); close(); };
      return db;
    });
    try {
      const root = join(fixture.root, "legacy");
      const binding = { workspaceId: "original-id", root, gameProjectId: "project-1" };
      const options = { ...managedOptions(fixture, "games"), workspaces: [], manageOpencode: false,
        indexedGames: [binding, { ...binding, workspaceId: "review" }] };
      await writeFile(options.configPath!, JSON.stringify({ workspaces: [
        { id: "ordinary", path: join(fixture.root, "ordinary") },
        { id: binding.workspaceId, path: root, name: "重命名的旧工程", hidden: true },
        { id: "review", path: join(fixture.root, "review"), hidden: true },
        { id: "home", name: "JuggleGame", path: join(fixture.root, "home-game"), hidden: true },
      ] }));
      const server = await startEmbeddedServer(options);
      fixture.handles.push(server);
      const headers = { Authorization: "Bearer server-token", "X-JuggleWork-Host-Token": "host-token", "Content-Type": "application/json" };
      const list = async () => (await (await fetch(`${server.url}/workspaces`, { headers })).json() as { items: ServerConfig["workspaces"] }).items;
      const before = await list();
      expect(before.map(w => w.id)).toEqual(["ordinary", "original-id"]);
      expect(before[0]).not.toHaveProperty("projectType");
      expect(before[1]).toMatchObject({ path: root, projectType: "game", gameProjectId: "project-1", workspaceType: "local" });
      const folderPath = join(fixture.root, "new-game");
      const register = (purpose: string) => fetch(`${server.url}/workspaces/local`, { method: "POST", headers, body: JSON.stringify({ purpose, folderPath }) });
      const created = await register("jugglegame-project");
      expect(created.status).toBe(201);
      const { workspaceId } = await created.json() as { workspaceId: string };
      expect(await list()).toHaveLength(2);
      await server.publishGameWorkspace({ workspaceId, root: folderPath, gameProjectId: "project-2" });
      expect((await list())[2]).toMatchObject({ id: workspaceId, gameProjectId: "project-2" });
      expect((await register("local")).ok).toBe(true);
      const conversion = { workspaceId: "ordinary", root: before[0].path, gameProjectId: "converted" };
      await server.publishGameWorkspace(conversion);
      await server.publishGameWorkspace({ ...conversion, gameProjectId: "conflict" });
      expect((await list())[0]).toMatchObject({ id: "ordinary", path: conversion.root, projectType: "game", gameProjectId: "converted" });
      await server.stop();
      const restored = await startEmbeddedServer(options);
      fixture.handles.push(restored);
      expect(restored.config.workspaces.filter(w => w.hidden).map(w => w.id)).toEqual(["review", "home"]);
      expect(restored.config.workspaces.filter(w => w.projectType === "game").map(w => w.gameProjectId)).toEqual(["converted", "project-1", "project-2"]);
    } finally {
      spy.mockRestore();
      for (const handle of fixture.handles) await handle.stop();
      for (const db of connections) db.close();
      await fixture.restore();
    }
  });
  test.serial("普通目录登记 Motion，重开和重启复用登记，禁止替换工程身份", async () => {
    const fixture = await createFixture();
    try {
      const options = { ...managedOptions(fixture, "motion"), workspaces: [], manageOpencode: false };
      const folderPath = join(fixture.root, "clip");
      const manifest = join(folderPath, "motion.json");
      const save = (id: string) => writeFile(manifest, JSON.stringify({ id, revision: 1, fps: 30,
        scenes: [{ id: "intro", title: "开场", frames: 90 }] }));
      await mkdir(folderPath);
      await save("one");
      const server = await startEmbeddedServer(options);
      fixture.handles.push(server);
      const headers = { Authorization: "Bearer server-token", "X-JuggleWork-Host-Token": "host-token", "Content-Type": "application/json" };
      const register = (extra = {}) => fetch(`${server.url}/workspaces/local`, {
        method: "POST", headers, body: JSON.stringify({ folderPath, ...extra }),
      });
      const created = await register();
      expect(created.status).toBe(201);
      const { activeId, workspaces } = await created.json() as { activeId: string; workspaces: ServerConfig["workspaces"] };
      const binding = { id: activeId, projectType: "motion", motionProjectId: "one" };
      expect(workspaces[0]).toMatchObject(binding);
      const endpoint = `${server.url}/workspace/${activeId}/motion`;
      const auth = { Authorization: headers.Authorization, 'Content-Type': 'application/json' };
      const post = (path: string, body: object) => fetch(endpoint + path, {method: 'POST', headers: auth, body: JSON.stringify(body)});
      expect((await fetch(endpoint, {headers:auth})).status).toBe(200);
      const edit = {projectId:'one', revision:1, sceneId:'intro', title:'调整开场'};
      expect(await (await post('/edit', edit)).json()).toMatchObject({revision:2, scenes:[{title:edit.title}]});
      expect((await post('/edit', edit)).status).toBe(409);
      expect(await (await post('/edit', {projectId:'one', revision:2, undo:true})).json()).toMatchObject({revision:3, scenes:[{title:'开场'}]});
      expect((await post('/export', {projectId:'one', revision:2, action:'start'})).status).toBe(409);
      expect(await (await fetch(endpoint+'/export', {headers:auth})).json()).toEqual({job:null, outputs:[]});
      expect((await register()).status).toBe(200);
      expect((await register({ purpose: "jugglegame-project" })).status).toBe(409);
      expect((await register({ motionProjectId: "other" })).status).toBe(409);
      await save("other");
      expect((await register()).status).toBe(409);
      await server.stop();
      const restored = await startEmbeddedServer(options);
      fixture.handles.push(restored);
      const response = await fetch(`${restored.url}/workspaces`, { headers });
      const { items } = await response.json() as { items: ServerConfig["workspaces"] };
      expect(items.filter(item => item.path === folderPath)).toHaveLength(1);
      expect(items.find(item => item.id === activeId)).toMatchObject(binding);
    } finally {
      await fixture.restore();
    }
  });
  test.serial("零用户工作区使用文件助手默认目录启动受管引擎", async () => {
    const fixture = await createFixture();
    try {
      const root = join(fixture.root, "FileAssistant");
      const options = { ...managedOptions(fixture, "file-only"), workspaces: [], opencodeCwd: undefined, fileAssistantRoot: root };
      const handle = await startEmbeddedServer(options);
      fixture.handles.push(handle);
      expect(handle.config.workspaces).toHaveLength(1);
      expect(handle.config.workspaces[0]).toMatchObject({ name: "文件助手", path: root, workspaceType: "local", fileAssistantManaged: true });
      expect(handle.config.authorizedRoots).toContain(root);
      expect(handle.managedOpencode?.isAlive()).toBe(true);
      await handle.stop();
      const restored = await startEmbeddedServer(options);
      fixture.handles.push(restored);
      expect(restored.config.workspaces).toHaveLength(1);
      expect(restored.config.workspaces[0]).toMatchObject({ path: root, fileAssistantManaged: true });
      expect(restored.managedOpencode?.isAlive()).toBe(true);
    } finally { await fixture.restore(); }
  }, 30_000);

  test.serial("旧 hidden 文件助手 root 保留历史且仍能作为文件模式引擎启动目录", async () => {
    const fixture = await createFixture();
    try {
      const root = join(fixture.root, "FileAssistant");
      const options = { ...managedOptions(fixture, "legacy-file-only"), workspaces: [], opencodeCwd: undefined, fileAssistantRoot: root };
      await writeFile(options.configPath!, JSON.stringify({ workspaces: [{ path: root, name: "历史文件助手", hidden: true }] }));
      const handle = await startEmbeddedServer(options);
      fixture.handles.push(handle);
      expect(handle.config.workspaces).toHaveLength(1);
      expect(handle.config.workspaces[0]).toMatchObject({ name: "历史文件助手", path: root, hidden: true, fileAssistantManaged: true });
      expect(handle.managedOpencode?.isAlive()).toBe(true);
      const persisted = JSON.parse(await readFile(options.configPath!, "utf8"));
      expect(persisted.workspaces[0]).toMatchObject({ hidden: true, fileAssistantManaged: true });
    } finally { await fixture.restore(); }
  }, 30_000);

  test.serial("passes an embedded logger without changing process-global logging", async () => {
    const fixture = await createFixture();
    const previousSilent = process.env.JUGGLEWORK_LOG_SILENT;
    const lines: string[] = [];
    try {
      const options = managedOptions(fixture, "embedded-logger");
      options.logger = { log: (_level, message) => lines.push(message) };
      await mkdir(options.opencodeCwd ?? "", { recursive: true });
      const handle = await startEmbeddedServer(options);
      fixture.handles.push(handle);
      await fetch(`${handle.url}/health`).then((response) => response.text());
      expect(process.env.JUGGLEWORK_LOG_SILENT).toBe(previousSilent);
      expect(lines.some((line) => line.includes("GET /health 200"))).toBe(true);
    } finally {
      await fixture.restore();
    }
  });

  test.serial("injects the authoritative bound Server URL into managed OpenCode", async () => {
    const fixture = await createFixture();
    try {
      const handle = await startManaged(fixture, "authoritative-port");
      expect(handle.port).toBeGreaterThan(0);
      expect(handle.config.port).toBe(handle.port);
      expect(await logLines(fixture.logPath)).toContain(`SERVER_URL=${handle.url}`);
    } finally {
      await fixture.restore();
    }
  });

  test.serial("starting the managed engine warms its boot directory once, in the background", async () => {
    const fixture = await createFixture();
    try {
      const handle = await startManaged(fixture, "startup-warmup");
      const bootDirectory = handle.config.workspaces[0]!.path;
      // 预热在后台发起：等假引擎记录到 /config，而不是要求启动流程等它。
      const deadline = Date.now() + 5_000;
      let lines = await logLines(fixture.logPath);
      while (!lines.includes("/config") && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        lines = await logLines(fixture.logPath);
      }
      expect(lines.filter((line) => line === "/config")).toHaveLength(1);
      expect(bootDirectory).toContain("startup-warmup-workspace");
    } finally {
      await fixture.restore();
    }
  }, 30_000);

  test.serial("an external engine is never warmed", async () => {
    const fixture = await createFixture();
    try {
      // 假引擎当作"用户自己配置的外部 OpenCode"：不由 JuggleWork 托管，也没有受信任身份。
      const external = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          void writeFile(fixture.logPath, `${new URL(request.url).pathname}\n`, { flag: "a" });
          return Response.json({});
        },
      });
      try {
        process.env.JUGGLEWORK_OPENCODE_BASE_URL = `http://127.0.0.1:${external.port}`;
        const workspace = join(fixture.root, "external-workspace");
        await mkdir(workspace, { recursive: true });
        const handle = await startEmbeddedServer({
          configPath: join(fixture.root, "external-server.json"),
          host: "127.0.0.1",
          port: 0,
          token: "server-token",
          hostToken: "host-token",
          workspaces: [workspace],
          manageOpencode: true,
          opencodeBin: fixture.opencodeBin,
          opencodeCwd: workspace,
        });
        fixture.handles.push(handle);
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect((await logLines(fixture.logPath)).filter((line) => line === "/config")).toHaveLength(0);
      } finally {
        external.stop(true);
      }
    } finally {
      await fixture.restore();
    }
  }, 30_000);

  test.serial("stop is shared, releases each resource once, and unregisters a non-secret identity", async () => {
    const fixture = await createFixture();
    const originalStartServer = serverModule.startServer;
    let httpStopCalls = 0;
    const startSpy = spyOn(serverModule, "startServer").mockImplementation(async (config) => {
      const server = await originalStartServer(config);
      return {
        ...server,
        async stop() {
          httpStopCalls += 1;
          await server.stop();
        },
      };
    });
    const registerSpy = spyOn(serverModule, "registerTrustedOpencodeProcess");
    const clearSpy = spyOn(serverModule, "clearTrustedOpencodeProcess");

    try {
      const handle = await startManaged(fixture, "idempotent");
      const registration = registerSpy.mock.calls[0]?.[1];
      if (!registration) throw new Error("Expected trusted process registration");
      expect(registration.identity).toMatch(/^\d+:[0-9a-f-]{36}$/i);
      expect(registration.identity).not.toContain(handle.config.opencodeUsername ?? "missing-username");
      expect(registration.identity).not.toContain(handle.config.opencodePassword ?? "missing-password");

      const firstStop = handle.stop();
      const secondStop = handle.stop();
      expect(secondStop).toBe(firstStop);
      await Promise.all([firstStop, secondStop]);

      expect(httpStopCalls).toBe(1);
      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(clearSpy.mock.calls[0]?.[1]).toBe(registration.identity);
      expect((await logLines(fixture.logPath)).filter((line) => line === "SIGTERM")).toHaveLength(1);
      expect(handle.managedOpencode?.isAlive()).toBe(false);
      await expect(fetch(handle.url)).rejects.toThrow();
      await expect(handle.stop()).resolves.toBeUndefined();

      await mutateWorkspace(handle.config, "after-stop");
      expect(await runtimeConfigMcp(handle.config)).not.toHaveProperty("after-stop");
    } finally {
      clearSpy.mockRestore();
      registerSpy.mockRestore();
      startSpy.mockRestore();
      await fixture.restore();
    }
  });

  test.serial("managed OpenCode startup failure rolls back the HTTP server and config listener", async () => {
    const fixture = await createFixture();
    const startupError = new Error("forced managed OpenCode startup failure");
    const originalStartServer = serverModule.startServer;
    let failedConfig: ServerConfig | null = null;
    let boundUrl = "";
    let httpStopCalls = 0;
    const startSpy = spyOn(serverModule, "startServer").mockImplementation(async (config) => {
      failedConfig = config;
      const server = await originalStartServer(config);
      boundUrl = `http://127.0.0.1:${server.port}`;
      return {
        ...server,
        async stop() {
          httpStopCalls += 1;
          await server.stop();
        },
      };
    });
    const managedSpy = spyOn(managedOpencodeModule, "createManagedOpencodeServer")
      .mockRejectedValue(startupError);

    try {
      const options = managedOptions(fixture, "startup-failure");
      await mkdir(options.opencodeCwd ?? "", { recursive: true });
      await expect(startEmbeddedServer(options)).rejects.toBe(startupError);
      if (!failedConfig || !boundUrl) throw new Error("Expected startup to bind the HTTP server");

      const config: ServerConfig = failedConfig;
      await mutateWorkspace(config, "after-startup-failure");
      expect(await runtimeConfigMcp(config)).not.toHaveProperty("after-startup-failure");
      expect(httpStopCalls).toBe(1);
      await expect(fetch(boundUrl)).rejects.toThrow();
    } finally {
      managedSpy.mockRestore();
      startSpy.mockRestore();
      await fixture.restore();
    }
  });

  test.serial("shutdown aggregates failures while continuing to release later resources", async () => {
    const fixture = await createFixture();
    const managedError = new Error("forced managed OpenCode shutdown failure");
    const httpError = new Error("forced HTTP shutdown failure");
    const originalCreateManaged = managedOpencodeModule.createManagedOpencodeServer;
    const originalStartServer = serverModule.startServer;
    let managedCloseCalls = 0;
    let httpStopCalls = 0;
    const managedSpy = spyOn(managedOpencodeModule, "createManagedOpencodeServer").mockImplementation(async (options) => {
      const managed = await originalCreateManaged(options);
      return {
        ...managed,
        async close() {
          managedCloseCalls += 1;
          await managed.close();
          throw managedError;
        },
      };
    });
    const startSpy = spyOn(serverModule, "startServer").mockImplementation(async (config) => {
      const server = await originalStartServer(config);
      return {
        ...server,
        async stop() {
          httpStopCalls += 1;
          await server.stop();
          throw httpError;
        },
      };
    });

    try {
      const handle = await startManaged(fixture, "shutdown-failure");
      const firstStop = handle.stop();
      expect(handle.stop()).toBe(firstStop);

      let observed: unknown;
      try {
        await firstStop;
      } catch (error) {
        observed = error;
      }
      expect(observed).toBeInstanceOf(AggregateError);
      if (!(observed instanceof AggregateError)) throw new Error("Expected aggregate shutdown failure");
      expect(observed.errors).toEqual([managedError, httpError]);
      expect(managedCloseCalls).toBe(1);
      expect(httpStopCalls).toBe(1);
      await mutateWorkspace(handle.config, "after-failed-stop");
      expect(await runtimeConfigMcp(handle.config)).not.toHaveProperty("after-failed-stop");
      await expect(fetch(handle.url)).rejects.toThrow();
      fixture.handles.splice(fixture.handles.indexOf(handle), 1);
    } finally {
      managedSpy.mockRestore();
      startSpy.mockRestore();
      await fixture.restore();
    }
  });
});
