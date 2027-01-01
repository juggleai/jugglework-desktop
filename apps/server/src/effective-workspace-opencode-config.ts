import { readJsoncFile } from "./jsonc.js";
import { resolveGlobalOpenCodeConfigPath } from "./mcp.js";
import { inspectRuntimeOpencodeConfigState, mergeOpencodeConfigs, readRuntimeOpencodeConfig } from "./runtime-opencode-config-store.js";
import type { ServerConfig, WorkspaceInfo } from "./types.js";
import { opencodeConfigPath } from "./workspace-files.js";

export async function readEffectiveWorkspaceOpencodeConfig(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  options?: { readOnly?: boolean; signal?: AbortSignal; trustedProvidersOnly?: boolean },
): Promise<Record<string, unknown>> {
  const [{ data: globalConfig }, { data: projectConfig }, runtime] = await Promise.all([
    readJsoncFile(resolveGlobalOpenCodeConfigPath(), {} as Record<string, unknown>, {
      allowInvalid: true,
      maxBytes: 1024 * 1024,
      regularFileOnly: true,
    }),
    readJsoncFile(opencodeConfigPath(workspace.path), {} as Record<string, unknown>, {
      allowInvalid: true,
      maxBytes: 1024 * 1024,
      regularFileOnly: true,
    }),
    options?.readOnly ? inspectRuntimeOpencodeConfigState(config, workspace.id, { signal: options.signal }).then(result => {
      if (["unreadable", "invalid-row"].includes(result.status)) throw new Error("runtime_config_unavailable");
      return result.config;
    }) : readRuntimeOpencodeConfig(config, workspace.id),
  ]);
  // Allow project-level restrictions, but never let a checkout choose the environment
  // variable whose content is sent to a fixed third-party endpoint.
  const project = options?.trustedProvidersOnly ? { ...projectConfig, provider: undefined } : projectConfig;
  return mergeOpencodeConfigs(mergeOpencodeConfigs(globalConfig, project), runtime);
}
