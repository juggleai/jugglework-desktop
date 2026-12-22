import assert from "node:assert/strict";
import { link, mkdtemp, mkdir, readFile, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createWorkspaceStore } from "./workspace-store.mjs";

function restoreEnv(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

async function writeBootstrapConfig(targetPath, config) {
  await mkdir(path.dirname(targetPath), { recursive: true });
  await writeFile(targetPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

async function withIsolatedBootstrapStore(callback) {
  const root = await mkdtemp(path.join(tmpdir(), "jugglework-bootstrap-store-"));
  const home = path.join(root, "home");
  const xdg = path.join(root, "xdg");
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  const previousXdg = process.env.XDG_CONFIG_HOME;
  const previousOverride = process.env.JUGGLEWORK_DESKTOP_BOOTSTRAP_PATH;
  const previousBundleDir = process.env.JUGGLEWORK_BOOTSTRAP_BUNDLE_DIR;
  const previousDevMode = process.env.JUGGLEWORK_DEV_MODE;

  process.env.HOME = home;
  if (process.platform === "win32") process.env.USERPROFILE = home;
  process.env.XDG_CONFIG_HOME = xdg;
  delete process.env.JUGGLEWORK_DESKTOP_BOOTSTRAP_PATH;
  delete process.env.JUGGLEWORK_BOOTSTRAP_BUNDLE_DIR;
  delete process.env.JUGGLEWORK_DEV_MODE;

  try {
    const module = await import(`./workspace-store.mjs?bootstrap-test=${Date.now()}-${Math.random()}`);
    const createStore = () => module.createWorkspaceStore({
      app: { getPath: (name) => name === "userData" ? path.join(root, "userData") : root },
      defaultDenBaseUrl: "https://default.example.com",
      defaultRequireSignin: false,
      forceRequireSignin: false,
    });
    const store = createStore();
    return await callback({
      store,
      createStore,
      canonicalPath: path.join(xdg, "jugglework", "desktop-bootstrap.json"),
      legacyPath: path.join(home, ".config", "jugglework", "desktop-bootstrap.json"),
      root,
      userDataPath: path.join(root, "userData"),
    });
  } finally {
    restoreEnv("HOME", previousHome);
    restoreEnv("USERPROFILE", previousUserProfile);
    restoreEnv("XDG_CONFIG_HOME", previousXdg);
    restoreEnv("JUGGLEWORK_DESKTOP_BOOTSTRAP_PATH", previousOverride);
    restoreEnv("JUGGLEWORK_BOOTSTRAP_BUNDLE_DIR", previousBundleDir);
    restoreEnv("JUGGLEWORK_DEV_MODE", previousDevMode);
  }
}

test("recovers missing desktop workspace state from token store paths", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "jugglework-workspace-store-"));
  const userData = path.join(root, "userData");
  const oldWorkspace = path.join(root, "old-workspace");
  await mkdir(oldWorkspace, { recursive: true });
  const oldWorkspaceReal = await realpath(oldWorkspace);
  await mkdir(userData, { recursive: true });

  await writeFile(
    path.join(userData, "jugglework-server-tokens.json"),
    JSON.stringify({
      version: 1,
      workspaces: {
        "": { updatedAt: 3 },
        [oldWorkspace]: { updatedAt: 2 },
        [path.join(root, "missing")]: { updatedAt: 4 },
      },
    }),
    "utf8",
  );

  const previous = process.env.JUGGLEWORK_SERVER_CONFIG;
  process.env.JUGGLEWORK_SERVER_CONFIG = path.join(root, "missing-server.json");
  try {
    const store = createWorkspaceStore({
      app: { getPath: (name) => name === "userData" ? userData : root },
      defaultDenBaseUrl: "https://example.test",
      defaultRequireSignin: false,
      forceRequireSignin: false,
    });

    const state = await store.readWorkspaceState();
    assert.equal(state.workspaces.length, 1);
    assert.equal(state.workspaces[0].path, oldWorkspaceReal);
    assert.equal(state.selectedId, state.workspaces[0].id);
    assert.equal(state.watchedId, state.workspaces[0].id);

    const persisted = JSON.parse(await readFile(path.join(userData, "jugglework-workspaces.json"), "utf8"));
    assert.equal(persisted.workspaces.length, 1);
    assert.equal(persisted.selectedWorkspaceId, state.workspaces[0].id);
  } finally {
    if (previous === undefined) delete process.env.JUGGLEWORK_SERVER_CONFIG;
    else process.env.JUGGLEWORK_SERVER_CONFIG = previous;
  }
});

test("keeps persisted empty desktop workspace state authoritative", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "jugglework-workspace-store-"));
  const userData = path.join(root, "userData");
  const oldWorkspace = path.join(root, "old-workspace");
  await mkdir(oldWorkspace, { recursive: true });
  await mkdir(userData, { recursive: true });

  await writeFile(
    path.join(userData, "jugglework-workspaces.json"),
    JSON.stringify({ selectedId: "", activeId: null, watchedId: null, workspaces: [] }),
    "utf8",
  );
  await writeFile(
    path.join(userData, "jugglework-server-tokens.json"),
    JSON.stringify({ version: 1, workspaces: { [oldWorkspace]: { updatedAt: 2 } } }),
    "utf8",
  );

  const previous = process.env.JUGGLEWORK_SERVER_CONFIG;
  process.env.JUGGLEWORK_SERVER_CONFIG = path.join(root, "missing-server.json");
  try {
    const store = createWorkspaceStore({
      app: { getPath: (name) => name === "userData" ? userData : root },
      defaultDenBaseUrl: "https://example.test",
      defaultRequireSignin: false,
      forceRequireSignin: false,
    });

    const state = await store.readWorkspaceState();
    assert.deepEqual(state.workspaces, []);
    assert.equal(state.selectedId, "");
  } finally {
    restoreEnv("JUGGLEWORK_SERVER_CONFIG", previous);
  }
});

test("repairs dangling workspace selection to an available workspace", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "jugglework-workspace-store-"));
  const userData = path.join(root, "userData");
  const availableWorkspace = path.join(root, "available-workspace");
  await mkdir(availableWorkspace, { recursive: true });
  await mkdir(userData, { recursive: true });

  await writeFile(
    path.join(userData, "jugglework-workspaces.json"),
    JSON.stringify({
      selectedId: "ws_removed",
      activeId: "ws_removed",
      watchedId: "ws_removed",
      workspaces: [
        { id: "ws_available", path: availableWorkspace, workspaceType: "local" },
      ],
    }),
    "utf8",
  );

  const store = createWorkspaceStore({
    app: { getPath: (name) => name === "userData" ? userData : root },
    defaultDenBaseUrl: "https://example.test",
    defaultRequireSignin: false,
    forceRequireSignin: false,
  });

  const state = await store.readWorkspaceState();
  assert.equal(state.selectedId, "ws_available");
  assert.equal(state.activeId, "ws_available");
  assert.equal(state.watchedId, "ws_available");

  const persisted = JSON.parse(await readFile(path.join(userData, "jugglework-workspaces.json"), "utf8"));
  assert.equal(persisted.selectedWorkspaceId, "ws_available");
  assert.equal(persisted.activeId, "ws_available");
  assert.equal(persisted.watchedWorkspaceId, "ws_available");
});

test("prefers server config workspaces when desktop state is missing", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "jugglework-workspace-store-"));
  const userData = path.join(root, "userData");
  const oldWorkspace = path.join(root, "server-workspace");
  const serverConfig = path.join(root, "server.json");
  await mkdir(oldWorkspace, { recursive: true });
  await mkdir(userData, { recursive: true });
  const oldWorkspaceReal = await realpath(oldWorkspace);

  await writeFile(
    serverConfig,
    JSON.stringify({ workspaces: [{ path: oldWorkspace, name: "From Server" }] }),
    "utf8",
  );
  await writeFile(
    path.join(userData, "jugglework-server-tokens.json"),
    JSON.stringify({ version: 1, workspaces: { [path.join(root, "other")]: { updatedAt: 9 } } }),
    "utf8",
  );

  const previous = process.env.JUGGLEWORK_SERVER_CONFIG;
  process.env.JUGGLEWORK_SERVER_CONFIG = serverConfig;
  try {
    const store = createWorkspaceStore({
      app: { getPath: (name) => name === "userData" ? userData : root },
      defaultDenBaseUrl: "https://example.test",
      defaultRequireSignin: false,
      forceRequireSignin: false,
    });

    const state = await store.readWorkspaceState();
    assert.equal(state.workspaces.length, 1);
    assert.equal(state.workspaces[0].path, oldWorkspaceReal);
    assert.equal(state.workspaces[0].name, "From Server");
  } finally {
    if (previous === undefined) delete process.env.JUGGLEWORK_SERVER_CONFIG;
    else process.env.JUGGLEWORK_SERVER_CONFIG = previous;
  }
});

test("file assistant markers survive server recovery, persistence, updates and local re-registration", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "jugglework-managed-workspaces-"));
  const userData = path.join(root, "userData"), serverConfig = path.join(root, "server.json");
  const previous = process.env.JUGGLEWORK_SERVER_CONFIG;
  process.env.JUGGLEWORK_SERVER_CONFIG = serverConfig;
  const createStore = () => createWorkspaceStore({ app: { getPath: (name) => name === "userData" ? userData : root },
    defaultDenBaseUrl: "https://example.test", defaultRequireSignin: false, forceRequireSignin: false });
  try {
    const entries = [];
    for (const id of ["assistant-root", "file-a", "file-b", "normal"]) {
      const folder = path.join(root, id);
      await mkdir(folder);
      entries.push({ id, path: folder, name: id, workspaceType: "local", ...(id !== "normal" ? { fileAssistantManaged: true } : {}) });
    }
    await writeFile(serverConfig, JSON.stringify({ workspaces: entries }));
    const store = createStore();
    const recovered = await store.readWorkspaceState();
    assert.deepEqual(recovered.workspaces.map((workspace) => workspace.fileAssistantManaged), [true, true, true, undefined]);
    assert.equal(recovered.selectedId, "normal");
    assert.equal(recovered.watchedId, "normal");
    const persisted = JSON.parse(await readFile(path.join(userData, "jugglework-workspaces.json"), "utf8"));
    assert.equal(persisted.workspaces[1].fileAssistantManaged, true);
    await store.updateWorkspaceDisplayName({ workspaceId: "file-a", displayName: "Updated file" });
    await store.createWorkspace({ workspaceId: "file-a", folderPath: entries[1].path, name: "Re-registered" });
    const restored = await createStore().readWorkspaceState();
    assert.equal(restored.workspaces.find((workspace) => workspace.id === "file-a").fileAssistantManaged, true);
    assert.equal(restored.selectedId, "normal");
    assert.equal(restored.activeId, "normal");
    await store.writeWorkspaceState({ ...restored, selectedId: "file-a", watchedId: "file-b", workspaces: restored.workspaces.filter((workspace) => workspace.id !== "normal") });
    const internalOnly = await createStore().readWorkspaceState();
    assert.equal(internalOnly.workspaces.length, 3);
    assert.equal(internalOnly.selectedId, "");
    assert.equal(internalOnly.activeId, null);
    assert.equal(internalOnly.watchedId, null);
  } finally {
    restoreEnv("JUGGLEWORK_SERVER_CONFIG", previous);
    await rm(root, { recursive: true, force: true });
  }
});

test("three legacy hidden-only workspaces recover with empty default selection and retain hidden on updates", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "jugglework-hidden-workspaces-"));
  const userData = path.join(root, "userData"), serverConfig = path.join(root, "server.json");
  const previous = process.env.JUGGLEWORK_SERVER_CONFIG;
  process.env.JUGGLEWORK_SERVER_CONFIG = serverConfig;
  const createStore = () => createWorkspaceStore({ app: { getPath: (name) => name === "userData" ? userData : root },
    defaultDenBaseUrl: "https://example.test", defaultRequireSignin: false, forceRequireSignin: false });
  try {
    const entries = [];
    for (const id of ["legacy-root", "legacy-a", "legacy-b"]) {
      const folder = path.join(root, id);
      await mkdir(folder);
      entries.push({ id, path: folder, name: id, workspaceType: "local", hidden: true });
    }
    await writeFile(serverConfig, JSON.stringify({ workspaces: entries }));
    const store = createStore();
    const assertHiddenOnly = (state) => {
      assert.equal(state.workspaces.length, 3);
      assert.ok(state.workspaces.every((workspace) => workspace.hidden === true && workspace.fileAssistantManaged === undefined));
      assert.equal(state.selectedId, "");
      assert.equal(state.activeId, null);
      assert.equal(state.watchedId, null);
    };
    assertHiddenOnly(await store.readWorkspaceState());
    const persisted = JSON.parse(await readFile(path.join(userData, "jugglework-workspaces.json"), "utf8"));
    assertHiddenOnly(persisted);
    assert.equal(persisted.selectedWorkspaceId, "");
    assert.equal(persisted.watchedWorkspaceId, "");
    await store.updateWorkspaceDisplayName({ workspaceId: "legacy-a", displayName: "Renamed" });
    await store.createWorkspace({ workspaceId: "legacy-a", folderPath: entries[1].path, name: "Re-registered" });
    assertHiddenOnly(await createStore().readWorkspaceState());
    await store.setSelectedWorkspace("legacy-b");
    assertHiddenOnly(await createStore().readWorkspaceState());
  } finally {
    restoreEnv("JUGGLEWORK_SERVER_CONFIG", previous);
    await rm(root, { recursive: true, force: true });
  }
});

test("remote workspace normalization preserves an existing file assistant marker on update", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "jugglework-managed-remote-"));
  try {
    const store = createWorkspaceStore({ app: { getPath: () => root },
      defaultDenBaseUrl: "https://example.test", defaultRequireSignin: false, forceRequireSignin: false });
    await store.writeWorkspaceState({ selectedId: "", workspaces: [{ id: "rem_file", name: "File", path: "/remote", workspaceType: "remote", remoteType: "jugglework",
      baseUrl: "https://example.test", juggleworkWorkspaceId: "file", fileAssistantManaged: true }] });
    const state = await store.updateRemoteWorkspace({ workspaceId: "rem_file", displayName: "Renamed" });
    assert.equal(state.workspaces[0].fileAssistantManaged, true);
    assert.equal(state.selectedId, "");
    assert.equal((await store.readWorkspaceState()).workspaces[0].fileAssistantManaged, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("does not create a default workspace when desktop state is absent", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "jugglework-workspace-store-"));
  const userData = path.join(root, "userData");
  const previousDevMode = process.env.JUGGLEWORK_DEV_MODE;
  const previousServerConfig = process.env.JUGGLEWORK_SERVER_CONFIG;
  process.env.JUGGLEWORK_DEV_MODE = "1";
  process.env.JUGGLEWORK_SERVER_CONFIG = path.join(root, "missing-server.json");
  try {
    const store = createWorkspaceStore({
      app: { getPath: (name) => name === "userData" ? userData : root },
      defaultDenBaseUrl: "https://example.test",
      defaultRequireSignin: false,
      forceRequireSignin: false,
    });

    const state = await store.readWorkspaceState();
    assert.equal(state.workspaces.length, 0);
    await assert.rejects(readFile(path.join(userData, "jugglework-dev-data", "home", "JuggleWork", ".opencode", "jugglework.json"), "utf8"));
  } finally {
    restoreEnv("JUGGLEWORK_DEV_MODE", previousDevMode);
    restoreEnv("JUGGLEWORK_SERVER_CONFIG", previousServerConfig);
  }
});

test("normalizes recovered remote JuggleWork entries before persisting", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "jugglework-workspace-store-"));
  const userData = path.join(root, "userData");
  const serverConfig = path.join(root, "server.json");
  await mkdir(userData, { recursive: true });

  await writeFile(
    serverConfig,
    JSON.stringify({
      workspaces: [
        {
          id: "legacy_one",
          path: "/workspace",
          workspaceType: "remote",
          remoteType: "jugglework",
          baseUrl: "https://worker.example.com/workspace/ws_remote",
        },
        {
          id: "legacy_two",
          path: "/workspace",
          workspaceType: "remote",
          remoteType: "jugglework",
          baseUrl: "https://worker.example.com/w/ws_remote",
        },
      ],
    }),
    "utf8",
  );

  const previous = process.env.JUGGLEWORK_SERVER_CONFIG;
  process.env.JUGGLEWORK_SERVER_CONFIG = serverConfig;
  try {
    const store = createWorkspaceStore({
      app: { getPath: (name) => name === "userData" ? userData : root },
      defaultDenBaseUrl: "https://example.test",
      defaultRequireSignin: false,
      forceRequireSignin: false,
    });

    const state = await store.readWorkspaceState();
    assert.equal(state.workspaces.length, 1);
    assert.equal(state.workspaces[0].id, "rem_ws_remote");
    assert.equal(state.workspaces[0].baseUrl, "https://worker.example.com");
    assert.equal(state.workspaces[0].juggleworkWorkspaceId, "ws_remote");
    assert.equal(state.selectedId, "rem_ws_remote");
  } finally {
    if (previous === undefined) delete process.env.JUGGLEWORK_SERVER_CONFIG;
    else process.env.JUGGLEWORK_SERVER_CONFIG = previous;
  }
});

test("editing a remote workspace preserves an omitted host token", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "jugglework-workspace-store-"));
  const userData = path.join(root, "userData");
  await mkdir(userData, { recursive: true });
  await writeFile(
    path.join(userData, "jugglework-workspaces.json"),
    JSON.stringify({
      selectedId: "rem_ws_remote",
      activeId: "rem_ws_remote",
      workspaces: [{
        id: "rem_ws_remote",
        name: "Remote",
        path: "/workspace",
        workspaceType: "remote",
        remoteType: "jugglework",
        baseUrl: "https://worker.example.com",
        juggleworkHostUrl: "https://worker.example.com",
        juggleworkWorkspaceId: "ws_remote",
        juggleworkToken: "old-client-token",
        juggleworkHostToken: "preserved-host-token",
      }],
    }),
    "utf8",
  );

  const store = createWorkspaceStore({
    app: { getPath: (name) => name === "userData" ? userData : root },
    defaultDenBaseUrl: "https://example.test",
    defaultRequireSignin: false,
    forceRequireSignin: false,
  });
  const state = await store.updateRemoteWorkspace({
    workspaceId: "rem_ws_remote",
    baseUrl: "https://worker.example.com",
    juggleworkHostUrl: "https://worker.example.com",
    juggleworkWorkspaceId: "ws_remote",
    juggleworkToken: "new-client-token",
    remoteType: "jugglework",
  });

  assert.equal(state.workspaces[0].juggleworkToken, "new-client-token");
  assert.equal(state.workspaces[0].juggleworkHostToken, "preserved-host-token");

  const clearedState = await store.updateRemoteWorkspace({
    workspaceId: "rem_ws_remote",
    baseUrl: "https://worker.example.com",
    juggleworkHostUrl: "https://worker.example.com",
    juggleworkWorkspaceId: "ws_remote",
    juggleworkHostToken: "",
    remoteType: "jugglework",
  });
  assert.equal(clearedState.workspaces[0].juggleworkHostToken, "");
});

test("forgetting a local workspace removes its recovery token", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "jugglework-workspace-store-"));
  const userData = path.join(root, "userData");
  const forgottenWorkspace = path.join(root, "forgotten-workspace");
  const retainedWorkspace = path.join(root, "retained-workspace");
  await mkdir(forgottenWorkspace, { recursive: true });
  await mkdir(retainedWorkspace, { recursive: true });
  await mkdir(userData, { recursive: true });

  await writeFile(
    path.join(userData, "jugglework-workspaces.json"),
    JSON.stringify({
      selectedId: "ws_forgotten",
      activeId: "ws_forgotten",
      watchedId: "ws_forgotten",
      workspaces: [
        { id: "ws_forgotten", path: forgottenWorkspace, workspaceType: "local" },
        { id: "ws_retained", path: retainedWorkspace, workspaceType: "local" },
      ],
    }),
    "utf8",
  );
  await writeFile(
    path.join(userData, "jugglework-server-tokens.json"),
    JSON.stringify({
      version: 1,
      workspaces: {
        [forgottenWorkspace]: { token: "forgotten", updatedAt: 2 },
        [retainedWorkspace]: { token: "retained", updatedAt: 1 },
      },
    }),
    "utf8",
  );

  const store = createWorkspaceStore({
    app: { getPath: (name) => name === "userData" ? userData : root },
    defaultDenBaseUrl: "https://example.test",
    defaultRequireSignin: false,
    forceRequireSignin: false,
  });

  const state = await store.forgetWorkspace("ws_forgotten");
  assert.deepEqual(state.workspaces.map((workspace) => workspace.id), ["ws_retained"]);
  assert.equal(state.selectedId, "");
  assert.equal(state.activeId, null);
  assert.equal(state.watchedId, null);

  const tokens = JSON.parse(await readFile(path.join(userData, "jugglework-server-tokens.json"), "utf8"));
  assert.deepEqual(Object.keys(tokens.workspaces), [retainedWorkspace]);
  assert.equal(tokens.workspaces[retainedWorkspace].token, "retained");
});

test("desktop bootstrap prefers a newer canonical writtenAt over stale legacy", async () => {
  await withIsolatedBootstrapStore(async ({ store, canonicalPath, legacyPath }) => {
    await writeBootstrapConfig(canonicalPath, {
      baseUrl: "https://canonical.example.com",
      requireSignin: false,
      writtenAt: "2026-01-02T00:00:00.000Z",
    });
    await writeBootstrapConfig(legacyPath, {
      baseUrl: "https://legacy.example.com",
      requireSignin: true,
      writtenAt: "2026-01-01T00:00:00.000Z",
    });

    const config = await store.getDesktopBootstrapConfig();
    assert.equal(config.baseUrl, "https://canonical.example.com");
    assert.equal(config.fromFile, true);

    const persisted = JSON.parse(await readFile(canonicalPath, "utf8"));
    assert.equal(persisted.baseUrl, "https://canonical.example.com");
  });
});

test("desktop bootstrap migrates a newer legacy writtenAt to canonical", async () => {
  await withIsolatedBootstrapStore(async ({ store, canonicalPath, legacyPath }) => {
    await writeBootstrapConfig(canonicalPath, {
      baseUrl: "https://canonical.example.com",
      requireSignin: false,
      writtenAt: "2026-01-01T00:00:00.000Z",
    });
    await writeBootstrapConfig(legacyPath, {
      baseUrl: "https://legacy.example.com",
      requireSignin: true,
      writtenAt: "2026-01-02T00:00:00.000Z",
    });

    const config = await store.getDesktopBootstrapConfig();
    assert.equal(config.baseUrl, "https://legacy.example.com");
    assert.equal(config.requireSignin, true);
    assert.equal(config.fromFile, true);

    const migrated = JSON.parse(await readFile(canonicalPath, "utf8"));
    assert.equal(migrated.baseUrl, "https://legacy.example.com");
  });
});

test("desktop bootstrap prefers an older legacy organization config over a newer canonical hosted default", async () => {
  await withIsolatedBootstrapStore(async ({ store, canonicalPath, legacyPath }) => {
    await writeBootstrapConfig(canonicalPath, {
      baseUrl: "https://work.juggle.im/api/den/",
      apiBaseUrl: "https://api.unrelated.example",
      requireSignin: false,
      writtenAt: "2026-07-10T13:00:00.000Z",
    });
    await writeBootstrapConfig(legacyPath, {
      baseUrl: "https://jugglework.organization.internal.example",
      apiBaseUrl: "https://api.organization.internal.example",
      requireSignin: true,
      writtenAt: "2026-07-09T12:00:00.000Z",
    });

    const config = await store.getDesktopBootstrapConfig();
    assert.equal(config.baseUrl, "https://jugglework.organization.internal.example");
    assert.equal(config.fromFile, true);
    const migrated = JSON.parse(await readFile(canonicalPath, "utf8"));
    assert.equal(migrated.baseUrl, "https://jugglework.organization.internal.example");
  });
});

test("desktop bootstrap keeps an older canonical organization config over a newer legacy hosted default", async () => {
  await withIsolatedBootstrapStore(async ({ store, canonicalPath, legacyPath }) => {
    await writeBootstrapConfig(canonicalPath, {
      baseUrl: "https://jugglework.organization.internal.example",
      apiBaseUrl: "https://api.organization.internal.example",
      requireSignin: true,
      writtenAt: "2026-07-09T12:00:00.000Z",
    });
    await writeBootstrapConfig(legacyPath, {
      baseUrl: "https://work.juggle.im/v1/",
      apiBaseUrl: "https://api.unrelated.example",
      requireSignin: false,
      writtenAt: "2026-07-10T13:00:00.000Z",
    });

    const config = await store.getDesktopBootstrapConfig();
    assert.equal(config.baseUrl, "https://jugglework.organization.internal.example");
    assert.equal(config.fromFile, true);
    const persisted = JSON.parse(await readFile(canonicalPath, "utf8"));
    assert.equal(persisted.baseUrl, "https://jugglework.organization.internal.example");
  });
});

test("desktop bootstrap ignores a newer malformed canonical config when legacy is valid", async () => {
  await withIsolatedBootstrapStore(async ({ store, canonicalPath, legacyPath }) => {
    await writeBootstrapConfig(legacyPath, {
      baseUrl: "https://legacy.organization.internal.example",
      requireSignin: true,
    });
    await mkdir(path.dirname(canonicalPath), { recursive: true });
    await writeFile(canonicalPath, "{ malformed", "utf8");
    const older = new Date("2026-07-09T12:00:00.000Z");
    const newer = new Date("2026-07-10T12:00:00.000Z");
    await utimes(legacyPath, older, older);
    await utimes(canonicalPath, newer, newer);

    const config = await store.getDesktopBootstrapConfig();
    assert.equal(config.baseUrl, "https://legacy.organization.internal.example");
    assert.equal(config.fromFile, true);
    const migrated = JSON.parse(await readFile(canonicalPath, "utf8"));
    assert.equal(migrated.baseUrl, "https://legacy.organization.internal.example");
  });
});

test("desktop bootstrap falls back to mtime when writtenAt is missing", async () => {
  await withIsolatedBootstrapStore(async ({ store, canonicalPath, legacyPath }) => {
    await writeBootstrapConfig(canonicalPath, {
      baseUrl: "https://canonical.example.com",
      requireSignin: false,
    });
    await writeBootstrapConfig(legacyPath, {
      baseUrl: "https://legacy.example.com",
      requireSignin: true,
    });
    const older = new Date("2026-01-01T00:00:00.000Z");
    const newer = new Date("2026-01-02T00:00:00.000Z");
    await utimes(canonicalPath, older, older);
    await utimes(legacyPath, newer, newer);

    const config = await store.getDesktopBootstrapConfig();
    assert.equal(config.baseUrl, "https://legacy.example.com");
    assert.equal(config.fromFile, true);
  });
});

test("sync desktop bootstrap reader matches async reader for canonical, legacy, and missing configs", async () => {
  await withIsolatedBootstrapStore(async ({ store, canonicalPath }) => {
    await writeBootstrapConfig(canonicalPath, {
      baseUrl: "https://canonical.example.com",
      requireSignin: false,
      writtenAt: "2026-01-02T00:00:00.000Z",
    });
    assert.deepEqual(store.readDesktopBootstrapConfigSync(), await store.getDesktopBootstrapConfig());
  });

  await withIsolatedBootstrapStore(async ({ store, legacyPath }) => {
    await writeBootstrapConfig(legacyPath, {
      baseUrl: "https://legacy.example.com",
      requireSignin: true,
      writtenAt: "2026-01-02T00:00:00.000Z",
    });
    const syncConfig = store.readDesktopBootstrapConfigSync();
    const asyncConfig = await store.getDesktopBootstrapConfig();
    assert.deepEqual(syncConfig, asyncConfig);
    assert.equal(syncConfig.fromFile, true);
  });

  await withIsolatedBootstrapStore(async ({ store }) => {
    const syncConfig = store.readDesktopBootstrapConfigSync();
    const asyncConfig = await store.getDesktopBootstrapConfig();
    assert.deepEqual(syncConfig, asyncConfig);
    assert.equal(syncConfig.fromFile, false);
  });
});

test("desktop bootstrap fallback marks fromFile false only when no parseable file is available", async () => {
  await withIsolatedBootstrapStore(async ({ store, canonicalPath }) => {
    await mkdir(path.dirname(canonicalPath), { recursive: true });
    await writeFile(canonicalPath, "{ malformed", "utf8");

    const syncConfig = store.readDesktopBootstrapConfigSync();
    const asyncConfig = await store.getDesktopBootstrapConfig();
    assert.deepEqual(syncConfig, asyncConfig);
    assert.equal(syncConfig.baseUrl, "https://default.example.com");
    assert.equal(syncConfig.fromFile, false);
  });
});

test("desktop bootstrap writes include a fresh writtenAt stamp", async () => {
  await withIsolatedBootstrapStore(async ({ store, canonicalPath }) => {
    const config = await store.setDesktopBootstrapConfig({
      baseUrl: "https://canonical.example.com",
      requireSignin: true,
    });
    assert.equal(Number.isFinite(Date.parse(config.writtenAt)), true);

    const persisted = JSON.parse(await readFile(canonicalPath, "utf8"));
    assert.equal(persisted.baseUrl, "https://canonical.example.com");
    assert.equal(Number.isFinite(Date.parse(persisted.writtenAt)), true);
  });
});

test("imports the newest organization bootstrap beside a Windows installer when config is absent", async () => {
  await withIsolatedBootstrapStore(async ({ store, canonicalPath, root }) => {
    const bundleDir = path.join(root, "downloads", "JuggleWork-example-org");
    const olderBundleDir = path.join(bundleDir, "older");
    const newerBundleDir = path.join(bundleDir, "latest");
    process.env.JUGGLEWORK_BOOTSTRAP_BUNDLE_DIR = bundleDir;
    await mkdir(olderBundleDir, { recursive: true });
    await mkdir(newerBundleDir, { recursive: true });
    await writeFile(path.join(bundleDir, "jugglework-win-x64-10.0.0.exe"), "signed installer", "utf8");
    await writeBootstrapConfig(path.join(bundleDir, "desktop-bootstrap.json"), {
      baseUrl: "https://work.juggle.im/",
      apiBaseUrl: "https://work.juggle.im/",
      requireSignin: false,
      writtenAt: "2026-07-10T13:00:00.000Z",
    });
    await writeFile(path.join(olderBundleDir, "jugglework-win-x64-9.9.8.exe"), "signed installer", "utf8");
    await writeBootstrapConfig(path.join(olderBundleDir, "desktop-bootstrap.json"), {
      baseUrl: "https://older.internal.example",
      requireSignin: true,
      writtenAt: "2026-07-10T11:00:00.000Z",
    });
    await writeFile(path.join(newerBundleDir, "jugglework-win-x64-9.9.9.exe"), "signed installer", "utf8");
    await writeBootstrapConfig(path.join(newerBundleDir, "desktop-bootstrap.json"), {
      baseUrl: "https://jugglework.internal.example",
      apiBaseUrl: "https://api.jugglework.internal.example",
      requireSignin: true,
      brandAppName: "Example Org Work",
      brandLogoUrl: "https://jugglework.internal.example/logo.png",
      brandIconUrl: "https://jugglework.internal.example/icon.png",
      writtenAt: "2026-07-10T12:00:00.000Z",
    });

    assert.equal(await store.importBundledDesktopBootstrapConfigIfPreferred(), true);
    const config = await store.getDesktopBootstrapConfig();
    assert.deepEqual(config, {
      baseUrl: "https://jugglework.internal.example",
      apiBaseUrl: "https://api.jugglework.internal.example",
      requireSignin: true,
      brandAppName: "Example Org Work",
      brandLogoUrl: "https://jugglework.internal.example/logo.png",
      brandIconUrl: "https://jugglework.internal.example/icon.png",
      writtenAt: "2026-07-10T12:00:00.000Z",
      fromFile: true,
    });
    const persisted = JSON.parse(await readFile(canonicalPath, "utf8"));
    assert.equal(persisted.baseUrl, "https://jugglework.internal.example");
  });
});

test("ignores a downloaded bootstrap that is not beside a standard installer", async () => {
  await withIsolatedBootstrapStore(async ({ store, canonicalPath, root }) => {
    const bundleDir = path.join(root, "downloads");
    process.env.JUGGLEWORK_BOOTSTRAP_BUNDLE_DIR = bundleDir;
    await writeBootstrapConfig(path.join(bundleDir, "desktop-bootstrap.json"), {
      baseUrl: "https://untrusted.example.com",
      requireSignin: true,
      writtenAt: "2026-07-10T12:00:00.000Z",
    });

    assert.equal(await store.importBundledDesktopBootstrapConfigIfPreferred(), false);
    await assert.rejects(readFile(canonicalPath, "utf8"));
  });
});

test("keeps an installed organization bootstrap across a newer Windows installer bundle and restart", async () => {
  await withIsolatedBootstrapStore(async ({ store, createStore, canonicalPath, root }) => {
    const bundleDir = path.join(root, "downloads");
    process.env.JUGGLEWORK_BOOTSTRAP_BUNDLE_DIR = bundleDir;
    await writeBootstrapConfig(canonicalPath, {
      baseUrl: "https://jugglework.organization.internal.example",
      requireSignin: true,
      writtenAt: "2026-07-09T12:00:00.000Z",
    });
    await mkdir(bundleDir, { recursive: true });
    await writeFile(path.join(bundleDir, "jugglework-win-x64-9.9.9.exe"), "signed installer", "utf8");
    await writeBootstrapConfig(path.join(bundleDir, "desktop-bootstrap.json"), {
      baseUrl: "https://work.juggle.im/",
      apiBaseUrl: "https://work.juggle.im/",
      requireSignin: false,
      writtenAt: "2026-07-10T12:00:00.000Z",
    });

    assert.equal(await store.importBundledDesktopBootstrapConfigIfPreferred(), false);
    const config = await store.getDesktopBootstrapConfig();
    assert.equal(config.baseUrl, "https://jugglework.organization.internal.example");

    const restartedStore = createStore();
    assert.equal(await restartedStore.importBundledDesktopBootstrapConfigIfPreferred(), false);
    const restartedConfig = await restartedStore.getDesktopBootstrapConfig();
    assert.equal(restartedConfig.baseUrl, "https://jugglework.organization.internal.example");
    const persisted = JSON.parse(await readFile(canonicalPath, "utf8"));
    assert.equal(persisted.baseUrl, "https://jugglework.organization.internal.example");
  });
});

test("keeps and migrates an installed legacy bootstrap beside a newer Windows installer bundle", async () => {
  await withIsolatedBootstrapStore(async ({ store, canonicalPath, legacyPath, root }) => {
    const bundleDir = path.join(root, "downloads");
    process.env.JUGGLEWORK_BOOTSTRAP_BUNDLE_DIR = bundleDir;
    await writeBootstrapConfig(legacyPath, {
      baseUrl: "https://legacy.organization.internal.example",
      requireSignin: true,
      writtenAt: "2026-07-09T12:00:00.000Z",
    });
    await mkdir(bundleDir, { recursive: true });
    await writeFile(path.join(bundleDir, "jugglework-win-x64-9.9.9.exe"), "signed installer", "utf8");
    await writeBootstrapConfig(path.join(bundleDir, "desktop-bootstrap.json"), {
      baseUrl: "https://work.juggle.im/",
      apiBaseUrl: "https://work.juggle.im/",
      requireSignin: false,
      writtenAt: "2026-07-10T12:00:00.000Z",
    });

    assert.equal(await store.importBundledDesktopBootstrapConfigIfPreferred(), false);
    const config = await store.getDesktopBootstrapConfig();
    assert.equal(config.baseUrl, "https://legacy.organization.internal.example");
    const migrated = JSON.parse(await readFile(canonicalPath, "utf8"));
    assert.equal(migrated.baseUrl, "https://legacy.organization.internal.example");
  });
});

test("replaces an installed hosted default with a custom organization Windows bundle", async () => {
  await withIsolatedBootstrapStore(async ({ store, canonicalPath, root }) => {
    const bundleDir = path.join(root, "downloads");
    process.env.JUGGLEWORK_BOOTSTRAP_BUNDLE_DIR = bundleDir;
    await writeBootstrapConfig(canonicalPath, {
      baseUrl: "https://work.juggle.im/",
      apiBaseUrl: "https://work.juggle.im/",
      requireSignin: false,
      writtenAt: "2026-07-10T13:00:00.000Z",
    });
    await mkdir(bundleDir, { recursive: true });
    await writeFile(path.join(bundleDir, "jugglework-win-x64-9.9.9.exe"), "signed installer", "utf8");
    await writeBootstrapConfig(path.join(bundleDir, "desktop-bootstrap.json"), {
      baseUrl: "https://custom.organization.internal.example",
      apiBaseUrl: "https://api.custom.organization.internal.example",
      requireSignin: true,
      writtenAt: "2026-07-09T12:00:00.000Z",
    });

    assert.equal(await store.importBundledDesktopBootstrapConfigIfPreferred(), true);
    const config = await store.getDesktopBootstrapConfig();
    assert.equal(config.baseUrl, "https://custom.organization.internal.example");
    const persisted = JSON.parse(await readFile(canonicalPath, "utf8"));
    assert.equal(persisted.baseUrl, "https://custom.organization.internal.example");
  });
});

test("clearDesktopBootstrapConfig removes bootstrap files without deleting workspace state", async () => {
  await withIsolatedBootstrapStore(async ({ store, canonicalPath, legacyPath, userDataPath }) => {
    const workspaceStatePath = path.join(userDataPath, "jugglework-workspaces.json");
    await writeBootstrapConfig(canonicalPath, {
      baseUrl: "https://canonical.example.com",
      requireSignin: false,
      writtenAt: "2026-01-02T00:00:00.000Z",
    });
    await writeBootstrapConfig(legacyPath, {
      baseUrl: "https://legacy.example.com",
      requireSignin: true,
      writtenAt: "2026-01-01T00:00:00.000Z",
    });
    await mkdir(userDataPath, { recursive: true });
    await writeFile(workspaceStatePath, JSON.stringify({ selectedId: "ws_keep", workspaces: [] }), "utf8");

    await store.clearDesktopBootstrapConfig();

    await assert.rejects(readFile(canonicalPath, "utf8"));
    await assert.rejects(readFile(legacyPath, "utf8"));
    const workspaceState = JSON.parse(await readFile(workspaceStatePath, "utf8"));
    assert.equal(workspaceState.selectedId, "ws_keep");

    const config = await store.getDesktopBootstrapConfig();
    assert.equal(config.baseUrl, "https://default.example.com");
    assert.equal(config.requireSignin, false);
    assert.equal(config.fromFile, false);
  });
});

const scene = { id: "one", title: "开场", frames: 86400 };
const motion = { id: "disk", revision: 1, fps: 24, scenes: [scene] };

test("server motion registration survives restart and reopening the folder", async () => {
  await withIsolatedBootstrapStore(async ({ store, createStore, root }) => {
    const folderPath = path.join(root, "project");
    await writeBootstrapConfig(path.join(folderPath, "motion.json"), motion);
    await store.createWorkspace({ folderPath, workspaceId: "ws", projectType: "motion", motionProjectId: "server" });
    const reopened = createStore();
    for (const state of [await reopened.readWorkspaceState(), await reopened.createWorkspace({ folderPath })]) {
      assert.equal(state.selectedId, "ws");
      assert.equal(state.workspaces.length, 1);
      assert.equal(state.workspaces[0].projectType, "motion");
      assert.equal(state.workspaces[0].motionProjectId, "server");
    }
  });
});

test("background Motion registration preserves the current desktop workspace", async () => {
  await withIsolatedBootstrapStore(async ({ store, createStore, root }) => {
    const before = await store.createWorkspace({ folderPath: path.join(root, "current") });
    const folderPath = path.join(root, "parent", "motion-generated");
    await writeBootstrapConfig(path.join(folderPath, "motion.json"), motion);
    const registered = await store.createWorkspace({ folderPath, workspaceId: "ws_motion", projectType: "motion", motionProjectId: "disk", registerOnly: true });
    for (const state of [registered, await createStore().readWorkspaceState()]) {
      assert.equal(state.selectedId, before.selectedId);
      assert.equal(state.activeId, before.activeId);
      assert.equal(state.watchedId, before.watchedId);
      assert.equal(state.workspaces.find(w => w.id === "ws_motion")?.motionProjectId, "disk");
    }
  });
});

test("only the selected folder is classified; game and remote registrations stay isolated", async () => {
  await withIsolatedBootstrapStore(async ({ store, createStore, root }) => {
    const other = path.join(root, "other");
    await store.createWorkspace({ folderPath: other });
    await writeBootstrapConfig(path.join(other, "motion.json"), motion);
    const folderPath = path.join(root, "selected");
    await mkdir(folderPath);
    await writeFile(path.join(folderPath, "motion.json"), JSON.stringify(motion).padEnd(1024 * 1024 - 4));
    await store.createWorkspace({ folderPath, workspaceId: "ws" });
    const { workspaces } = await createStore().readWorkspaceState();
    assert.equal(workspaces[0].projectType, undefined);
    assert.equal(workspaces[1].motionProjectId, "disk");
    await store.syncGameWorkspaces([{ ...workspaces[1], projectType: "game", gameProjectId: "card" }]);
    const fields = { projectType: "motion", motionProjectId: "wrong" };
    const game = (await store.createWorkspace({ folderPath, ...fields })).workspaces.find(w => w.id === "ws");
    assert.equal(game.gameProjectId, "card");
    assert.equal(game.motionProjectId, undefined);
    const remote = await store.createRemoteWorkspace({ remoteType: "opencode", baseUrl: "https://example.org", directory: folderPath, ...fields });
    const entry = remote.workspaces.find(w => w.workspaceType === "remote");
    assert.equal(entry.projectType, undefined);
    await assert.rejects(store.createWorkspace({ folderPath, workspaceId: entry.id, ...fields }), /remote workspace/);
  });
});

test("invalid, oversized and linked motion manifests leave the folder ordinary", async () => {
  await withIsolatedBootstrapStore(async ({ store, root }) => {
    const folderPath = path.join(root, "bad");
    await mkdir(folderPath);
    const file = path.join(folderPath, "motion.json");
    const check = async () => assert.equal((await store.createWorkspace({ folderPath })).workspaces[0].projectType, undefined);
    for (const patch of [{ id: " " }, { revision: 0 }, { revision: 1.5 }, { fps: 121 }, { fps: 24.5 },
      { scenes: [] }, { scenes: [scene, scene] }, { scenes: Array.from({ length: 1001 }, (_, i) => ({ ...scene, id: String(i) })) },
      ...[{ id: "" }, { title: " " }, { frames: 0 }, { frames: 86401 }, { frames: 1.5 }].map(s => ({ scenes: [{ ...scene, ...s }] }))]) {
      await writeFile(file, JSON.stringify({ ...motion, ...patch }));
      await check();
    }
    await writeFile(file, "{");
    await check();
    await writeFile(file, JSON.stringify(motion).padEnd(1024 * 1024));
    await check();
    const outside = path.join(root, "outside");
    await writeFile(outside, JSON.stringify(motion));
    for (const makeLink of [link, symlink]) {
      await rm(file);
      await makeLink(outside, file);
      await check();
    }
  });
});

test("createWorkspace preserves the explicit server workspace id and is idempotent", async () => {
  await withIsolatedBootstrapStore(async ({ store, userDataPath, root }) => {
    const folderPath = path.join(root, "project");
    const workspaceId = "ws_server_owned";

    const first = await store.createWorkspace({
      folderPath,
      name: "Project",
      preset: "starter",
      workspaceId,
    });
    const configPath = path.join(folderPath, ".opencode", "jugglework.json");
    const customConfig = { version: 1, workspace: { name: "Customized" }, authorizedRoots: [folderPath] };
    await writeFile(configPath, `${JSON.stringify(customConfig, null, 2)}\n`, "utf8");

    const second = await store.createWorkspace({
      folderPath,
      name: "Project",
      preset: "starter",
      workspaceId,
    });

    assert.equal(first.selectedId, workspaceId);
    assert.equal(second.selectedId, workspaceId);
    assert.equal(second.activeId, workspaceId);
    assert.equal(second.watchedId, workspaceId);
    assert.equal(second.workspaces.length, 1);
    assert.equal(second.workspaces[0].id, workspaceId);
    assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")), customConfig);

    const persisted = JSON.parse(await readFile(path.join(userDataPath, "jugglework-workspaces.json"), "utf8"));
    assert.equal(persisted.workspaces[0].id, workspaceId);
  });
});
