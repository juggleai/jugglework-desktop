import { afterEach, expect, spyOn, test } from "bun:test";
import type { WorkspaceInfo } from "../src/app/lib/desktop";
import { providerListQueryKey } from "../src/react-app/infra/provider-list-query";
import { getReactQueryClient } from "../src/react-app/infra/query-client";
import { prefetchCreatedWorkspaceProviders } from "../src/react-app/shell/prefetch-created-workspace-providers";

const workspace: WorkspaceInfo = { id: "new", name: "New", workspaceType: "local", path: " D:/projects/new ", preset: "starter" };
const server = { baseUrl: "https://prefetch.test", token: "test-token" };
const cache = getReactQueryClient();
afterEach(() => cache.removeQueries({ queryKey: ["opencode-provider-list"] }));

test("warms the session query for the registered directory and coalesces concurrent reads", async () => {
  const value = { all: [], connected: [], default: {} };
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(Response.json(value));
  try {
    const warm = () => prefetchCreatedWorkspaceProviders(workspace, server);
    await Promise.all([warm(), warm()]);
    await warm();
    expect(fetch).toHaveBeenCalledTimes(1);
    const request = new Request(...fetch.mock.calls[0]!);
    const url = new URL(request.url);
    const baseUrl = `${server.baseUrl}/workspace/new/opencode`;
    const directory = workspace.path.trim();
    expect(url.origin + url.pathname).toBe(`${baseUrl}/provider`);
    expect(url.searchParams.get("directory")).toBe(directory);
    expect(request.headers.get("Authorization")).toBe(`Bearer ${server.token}`);
    expect(cache.getQueryData(providerListQueryKey({ baseUrl, directory }))).toEqual(value);
  } finally {
    fetch.mockRestore();
  }
});

test("never substitutes a default directory, another workspace mount, or host-only auth", async () => {
  const fetch = spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected request"));
  try {
    await prefetchCreatedWorkspaceProviders({ ...workspace, path: " " }, server);
    await prefetchCreatedWorkspaceProviders(workspace, { ...server, baseUrl: `${server.baseUrl}/workspace/old` });
    await prefetchCreatedWorkspaceProviders(workspace, { ...server, token: "", hostToken: "host-only" });
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});
