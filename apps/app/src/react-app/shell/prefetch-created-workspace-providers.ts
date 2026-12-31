import type { WorkspaceInfo } from "../../app/lib/desktop";
import { createClient } from "../../app/lib/opencode";
import { resolveWorkspaceEndpoint, type LocalServerHandle } from "../../app/lib/workspace-endpoint";
import { ensureProviderListQuery } from "../infra/provider-list-query";
import { getReactQueryClient } from "../infra/query-client";

export async function prefetchCreatedWorkspaceProviders(workspace: WorkspaceInfo, server: LocalServerHandle) {
  const directory = workspace.path?.trim();
  if (workspace.workspaceType !== "local" || !workspace.id.trim() || !directory) return;
  try {
    const endpoint = resolveWorkspaceEndpoint(workspace, server);
    // An already-mounted server URL retains its original workspace mount.
    if (!endpoint?.token || !endpoint.mountedBaseUrl.endsWith(`/workspace/${encodeURIComponent(workspace.id.trim())}`)) return;
    const baseUrl = endpoint.opencodeBaseUrl;
    await ensureProviderListQuery(getReactQueryClient(), {
      baseUrl,
      directory,
      client: createClient(baseUrl, directory, { token: endpoint.token, mode: "jugglework" }),
    });
  } catch {
    // Best effort. The session query can retry if the engine is still starting.
  }
}
