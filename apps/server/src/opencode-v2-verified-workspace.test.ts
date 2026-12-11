import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, realpath, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startVerifiedOpencodeV2Candidate, verifiedOpencodeV2WorkspacePath } from "./opencode-v2-managed-candidate.js";
import { openVerifiedOpencodeV2Workspace as open, provisionVerifiedOpencodeV2Workspace as provision,
  type VerifiedWorkspaceOptions } from "./opencode-v2-verified-workspace.js";
import type { ServerConfig } from "./types.js";

const bin = process.env.JUGGLEWORK_TEST_V2_MANAGED_BIN;
const denial = "Verified candidate workspace binding denied";

async function fixture(run: (input: {
  options: Pick<VerifiedWorkspaceOptions, "workspaceId" | "hostStateDir" | "bin"> & { action: "provision" };
  registry: Parameters<typeof provision>[1]; directory: string;
}) => Promise<void>) {
  const hostStateDir = await mkdtemp(join(await realpath(tmpdir()), "jw-v2-verified-workspace-"));
  const directory = verifiedOpencodeV2WorkspacePath(hostStateDir);
  const options = { action: "provision" as const, workspaceId: "fixture", hostStateDir, bin: bin ?? "/unused" };
  const registry: Pick<ServerConfig, "host" | "workspaces" | "authorizedRoots" | "readOnly"> = {
    host: "127.0.0.1", authorizedRoots: [directory], readOnly: false,
    workspaces: [{ id: "fixture", workspaceType: "local", path: directory, name: "Synthetic", preset: "starter" }],
  };
  try { await run({ options, registry, directory }); }
  finally { await rm(hostStateDir, { recursive: true, force: true }); }
}

test("unmatched registration, non-loopback, and engine overrides are rejected before provisioning", () => fixture(async ({ options, registry, directory }) => {
  const initial = registry.workspaces[0];
  const other = join(options.hostStateDir, "existing");
  await mkdir(other);
  for (const workspace of [{ ...initial, path: other }, { ...initial, path: `${directory}/.` },
    { ...initial, workspaceType: "remote" as const }, { ...initial, id: "rem_fixture" }]) {
    await expect(provision(options, { ...registry, workspaces: [workspace] })).rejects.toThrow(denial);
  }
  await expect(provision(options, { ...registry, workspaces: [initial, initial] })).rejects.toThrow(denial);
  await expect(provision(options, { ...registry, host: "0.0.0.0" })).rejects.toThrow(denial);
  await expect(provision(options, { ...registry, readOnly: true })).rejects.toThrow(denial);
  await expect(provision(options, { ...registry, authorizedRoots: [other] })).rejects.toThrow(denial);
  const withOverrides = { ...options, config: { plugin: ["synthetic"] } };
  await expect(provision(withOverrides, registry)).rejects.toThrow(denial);
  for (const port of [0, -1, 65536, 1.5, NaN, "1234", "http://127.0.0.1"]) {
    await expect(provision({ ...options, localModelPort: port as number }, registry)).rejects.toThrow(denial);
  }
  await expect(provision({ ...options, localModelPort: 1234 }, { ...registry, authorizedRoots: [options.hostStateDir] })).rejects.toThrow(denial);
  await expect(provision({ ...options, localModelPort: 1234 }, { ...registry, workspaces: [{ ...initial, opencode: { baseUrl: "http://localhost" } }] })).rejects.toThrow(denial);
  await expect(provision({ ...options, mainWindowRuns: {} }, registry)).rejects.toThrow(denial);
  await expect(provision({ ...options, localModelPort: 1234, mainWindowRuns: { localModelPort: 1234 } }, registry)).rejects.toThrow(denial);
  const withRunOverride = { ...options, mainWindowRuns: { localModelPort: 1234, model: "override" } };
  await expect(provision(withRunOverride, registry)).rejects.toThrow(denial);
  expect(await readdir(options.hostStateDir)).toEqual(["existing"]);
}));

test("writable reopen requires the explicit host fixture option and exact private registration", () => fixture(async ({ options, registry }) => {
  const reopenMainWindowRuns = { loopbackFixturePort: 1234 };
  const reopen = { ...options, action: "reopen" as const, reopenMainWindowRuns };
  await expect(provision({ ...options, reopenMainWindowRuns }, registry)).rejects.toThrow(denial);
  await expect(open(reopen, { ...registry, readOnly: true })).rejects.toThrow(denial);
  await expect(open(reopen, { ...registry, authorizedRoots: [options.hostStateDir] })).rejects.toThrow(denial);
  for (const flags of [{ localModelPort: 1234 }, { mainWindowRuns: {} }, { mainWindowRuns: { localModelPort: 1234 } },
    { reopenMainWindowRuns: { loopbackFixturePort: 0 } }, { reopenMainWindowRuns: { loopbackFixturePort: 1234, model: "override" } }]) {
    await expect(open({ ...reopen, ...flags }, registry)).rejects.toThrow(denial);
  }
  expect(await readdir(options.hostStateDir)).toEqual([]);
}));

test("Cloud test is an exact host-only provision mode and cannot take fixture or connection overrides", () => fixture(async ({ options, registry }) => {
  const token = randomBytes(32).toString("hex");
  const testCloudRelay = { port: 1234, token };
  const cloud = { ...options, testCloudRelay } satisfies VerifiedWorkspaceOptions;
  // @ts-expect-error The relay cannot be combined with either fixture mode.
  await expect(open({ ...cloud, mainWindowRuns: { localModelPort: 1234 } }, registry)).rejects.toThrow(denial);
  // @ts-expect-error A relay-backed reopen cannot be expressed by the host contract.
  await expect(open({ ...cloud, action: "reopen" }, registry)).rejects.toThrow(denial);
  // @ts-expect-error The fixture writable reopen option cannot take a Cloud relay.
  await expect(open({ ...cloud, action: "reopen", reopenMainWindowRuns: { loopbackFixturePort: 1234 } }, registry)).rejects.toThrow(denial);
  const plainReopen = { ...options, action: "reopen", observeTestCloudRuns: true } as const;
  await expect(open(plainReopen, registry)).rejects.toThrow(denial);
  for (const flags of [{ localModelPort: 1234 }, { localModelPort: undefined }, { observeTestCloudRuns: true },
    { upstreamUrl: "http://127.0.0.1:9" }, { cloudApiKey: "synthetic-do-not-forward" }]) {
    await expect(open({ ...cloud, ...flags } as VerifiedWorkspaceOptions, registry)).rejects.toThrow(denial);
  }
  const invalid = [null, undefined, [], Object.create(testCloudRelay), { port: 1234 },
    ...[0, 65536, 1.5, "1234"].map(port => ({ ...testCloudRelay, port })),
    ...["fixture", token.slice(1), token.slice(1) + "\n", "z".repeat(64)].map(token => ({ ...testCloudRelay, token })),
    { ...testCloudRelay, url: "http://127.0.0.1:9" }, { ...testCloudRelay, [Symbol()]: "unknown" },
    { port: 1234, get token() { throw new Error("must not invoke token getter"); } }];
  for (const relay of invalid) {
    await expect(open({ ...cloud, testCloudRelay: relay }, registry)).rejects.toThrow(denial);
    if (process.platform === "darwin" && process.arch === "arm64")
      await expect(startVerifiedOpencodeV2Candidate({ action: "provision", hostStateDir: options.hostStateDir,
        bin: options.bin, testCloudRelay: relay })).rejects.toThrow(denial);
  }
  for (const override of [{ host: "0.0.0.0" }, { readOnly: true }, { authorizedRoots: [options.hostStateDir] },
    { workspaces: [{ ...registry.workspaces[0], baseUrl: "http://127.0.0.1:9" }] }]) {
    await expect(open(cloud, { ...registry, ...override })).rejects.toThrow(denial);
  }
  expect(await readdir(options.hostStateDir)).toEqual([]);
}));

test.skipIf(process.platform !== "darwin" || process.arch !== "arm64" || !bin)(
  "pinned candidate grants only freshly created exact-root sessions and rejects closed access",
  () => fixture(async ({ options, registry, directory }) => {
    const workspace = await provision(options, registry);
    let id: string;
    try {
      expect(Object.keys(workspace).sort()).toEqual(["close", "createRoot", "directory", "readRoot", "workspaceId"]);
      const row = await workspace.createRoot("fixture", "Synthetic exact-root session");
      id = row.id;
      expect(row.directory).toBe(await realpath(directory));
      expect(await workspace.readRoot("fixture", id)).toEqual(row);
      await expect(workspace.readRoot("other", id)).rejects.toThrow(denial);
      await expect(workspace.readRoot("fixture", "ses_unowned")).rejects.toThrow(denial);
      registry.authorizedRoots = [];
      await expect(workspace.readRoot("fixture", id)).rejects.toThrow(denial);
      registry.authorizedRoots = [directory];

      // Even an alias to the same real directory is not the registered root.
      const alias = join(options.hostStateDir, "alias");
      await symlink(directory, alias);
      registry.workspaces[0].path = alias;
      await expect(workspace.readRoot("fixture", id)).rejects.toThrow(denial);
      registry.workspaces[0].path = directory;

      // Replacing the directory at the same canonical pathname is also denied.
      const moved = `${directory}-moved`;
      await rename(directory, moved);
      try {
        await mkdir(directory, { mode: 0o700 });
        try { await expect(workspace.readRoot("fixture", id)).rejects.toThrow(denial); }
        finally { await rm(directory, { recursive: true }); }
      } finally { await rename(moved, directory); }

      const closing = workspace.close();
      expect(workspace.close()).toBe(closing);
      await expect(workspace.readRoot("fixture", id)).rejects.toThrow(denial);
      await expect(workspace.createRoot("fixture", "Must not be created")).rejects.toThrow(denial);
      await closing;
    } finally { await workspace.close(); }
    await expect(workspace.readRoot("fixture", id!)).rejects.toThrow(denial);
    await expect(provision(options, registry)).rejects.toThrow("slot already exists");
    // @ts-expect-error The host contract is provision-only, including at runtime for untyped callers.
    await expect(provision({ ...options, action: "reopen" }, registry)).rejects.toThrow(denial);
  }), 30_000,
);
