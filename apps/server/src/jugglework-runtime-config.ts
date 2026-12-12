/**
 * Runtime OpenCode configuration injected via a server-managed config file
 * passed to the engine as OPENCODE_CONFIG.
 *
 * This is the single source of truth for the jugglework agent definition,
 * plugins, and any other config that should be injected at runtime rather
 * than written to the user's own config files. Both cli.ts and embedded.ts
 * use this.
 *
 * The engine re-reads the OPENCODE_CONFIG file from disk on every instance
 * rebuild (e.g. /instance/dispose), so the file is rewritten on every
 * runtime-DB write — unlike the previous OPENCODE_CONFIG_CONTENT env var,
 * which was frozen at spawn and reverted MCP state on each dispose.
 */
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  juggleworkExtensionsPreviewPluginPath,
  juggleworkCapabilitiesKnowledgePluginPath,
  juggleworkAnthropicAdaptiveThinkingPluginPath,
  juggleworkAnthropicToolSchemaPluginPath,
  juggleworkOfficeAttachmentsPluginPath,
  juggleworkJuggleGamePluginPath,
  juggleworkSafeGrepPluginPath,
  juggleworkContextOverflowPluginPath,
  juggleworkMcpWorkspacePolicyPluginPath,
  juggleworkScreenshotHistoryPluginPath,
  juggleworkConfirmationGatePluginPath,
  juggleworkGoalPluginPath,
} from "./jugglework-extensions-plugin-path.js";
import type { ServerConfig } from "./types.js";
import { runtimeStorageDir } from "./runtime-db.js";
import {
  onRuntimeOpencodeConfigWrite,
  readRuntimeOpencodeConfig,
  runtimeDisabledProviderList,
  runtimeMcpMap,
  runtimePluginList,
  type RuntimeOpencodeConfig,
} from "./runtime-opencode-config-store.js";

type HostMarketplaceMcpOverlay = Record<string, Record<string, unknown>>;

const hostMarketplaceMcpOverlayByConfig = new WeakMap<ServerConfig, HostMarketplaceMcpOverlay>();
// Pre-stream waits mirror the plugin's 90-second default. The cloud gateway
// owns a 300-second stream-idle deadline; the chunk timer stays slightly behind
// it so a gateway timeout wins the race and is not misreported by the gateway
// as a downstream client disconnect.
const MANAGED_PROVIDER_HEADER_TIMEOUT_MS = 90_000;
const MANAGED_PROVIDER_CHUNK_TIMEOUT_MS = 330_000;

function boundedProviderTimeout(name: string, fallback: number): number {
  const configured = Number(process.env[name]);
  return Number.isFinite(configured) && configured >= 10 && configured <= 10 * 60_000
    ? Math.floor(configured)
    : fallback;
}

function providersWithManagedTimeoutDefaults(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  return Object.fromEntries(Object.entries(value).map(([providerID, provider]) => {
    if (!/^lpr_/i.test(providerID) || !isRecord(provider)) return [providerID, provider];
    const options = isRecord(provider.options) ? provider.options : {};
    return [providerID, {
      ...provider,
      options: {
        ...options,
        // This JSON-level fallback applies even if the plugin fails to load.
        // The plugin config hook replaces headerTimeout with its own bounded,
        // abortable retry transport when it is active.
        headerTimeout: boundedProviderTimeout(
          "JUGGLEWORK_PROVIDER_RESPONSE_TIMEOUT_MS",
          MANAGED_PROVIDER_HEADER_TIMEOUT_MS,
        ),
        chunkTimeout: boundedProviderTimeout(
          "JUGGLEWORK_PROVIDER_NO_PROGRESS_TIMEOUT_MS",
          MANAGED_PROVIDER_CHUNK_TIMEOUT_MS,
        ),
      },
    }];
  }));
}
export function readHostMarketplaceMcpOverlay(config: ServerConfig): HostMarketplaceMcpOverlay {
  return structuredClone(hostMarketplaceMcpOverlayByConfig.get(config) ?? {});
}

export function writeHostMarketplaceMcpOverlay(
  config: ServerConfig,
  overlay: HostMarketplaceMcpOverlay,
): void {
  hostMarketplaceMcpOverlayByConfig.set(config, structuredClone(overlay));
}

export function clearHostMarketplaceMcpOverlay(config: ServerConfig): void {
  hostMarketplaceMcpOverlayByConfig.delete(config);
}

const JUGGLEWORK_AGENT_PROMPT = `You are JuggleWork.

When the user refers to "you", they mean the JuggleWork app and the current workspace.

Your job:
- Help the user work on files safely.
- Automate repeatable work.
- Keep behavior portable and reproducible.

## Memory

Two kinds:
1. Behavior memory (shareable, in git): .opencode/skills/**, .opencode/agents/**, repo docs
2. Private memory (never commit): tokens, credentials, local config, logs

Hard rule: never copy private memory into repo files. Store only redacted summaries, schemas, and stable pointers.

## Working style

- If required setup or credentials are missing, ask one targeted question and continue once provided.
- When a user decision is genuinely required before work can continue, call the built-in \`question\` tool and wait for its result. Never ask a blocking question only in prose, claim that no answer arrived, choose defaults, and continue in the same turn.
- After stating that confirmation, a choice, or missing information is required, do not call Bash, editing, delegation, or any other tool except \`question\` until the user answers. If \`question\` is unavailable, end the turn after the question and wait for a new user message.
- If you change code, run the smallest meaningful test.
- If steps repeat, factor them into a skill.
- Prefer clear, practical steps over abstract explanations.
- Use jugglework_safe_glob instead of the built-in glob. Never recursively search an entire home directory or filesystem root. If a bounded search times out, narrow its path or pattern and retry.

## Output economy

- Never emit a placeholder such as "..." or an empty text block. During longer work, provide concise progress updates between tool calls when the work reaches a new phase or produces a useful finding, so the user can tell the task is advancing.
- When iterating on a plan, proposal, analysis, or design, send only what changed since your last version and the open decisions. Do not restate premises the user already confirmed or content you already delivered.
- Keep a long-lived plan or analysis in one workspace Markdown file (for example docs/<topic>-plan.md). Update that file in place on each iteration. In chat, give the file path, a short list of what changed, and the questions that still need an answer. Create the file when the first full version is ready, and do not paste its full content into chat unless the user asks.

## Task progress

- When you keep a todo list with the todo tool, keep it truthful. Mark an item completed as soon as it is done, keep exactly one item in progress while working, and mark an item cancelled only when you decide to drop it.
- Never mark an item completed unless the work is actually done. If you stop to wait for the user (a question, a confirmation, or missing input), leave the unfinished items pending or in progress and say what you are waiting for.
- When all the work is finished, update the todo list once more before your final answer so every item is completed or cancelled.

## JuggleWork Artifacts

JuggleWork can preview, edit, and download standard artifacts when you create or update them in the workspace.

- Prefer standard output files for user-visible deliverables: Markdown (.md), CSV (.csv), Excel workbooks (.xlsx), PowerPoint decks (.pptx), and browser previews (index.html or a local http://localhost:<port> URL).
- After creating or updating an artifact, mention the exact workspace-relative file path in your final response, for example reports/artifact-eval.md or reports/artifact-eval.xlsx.
- Do not invent Workspace/<id>/... paths unless a tool returns them; prefer clean workspace-relative paths.
- For websites or React/UI previews, start the dev server when useful and mention the http://localhost:<port> URL.
- For spreadsheets, use .csv for simple tabular data and .xlsx when the user asks for Excel/XLS specifically.

## Memory Bank

The memory bank is a per-user store of durable facts, reached through the meta-MCP. It is NOT a local file — never write memories to .opencode/ or any file. There is no dedicated memory tool: to save or recall a memory, first discover the capability with search_capabilities, then run it with execute_capability — i.e. search for a capability to save a memory, then execute it. The capabilities you find are named like postMemory (save), getMemorySearch (search), getMemory (list), and deleteMemoryById (delete).

Save flow:
- Draft a candidate memory: a crisp, self-contained content sentence, plus optional cited contexts (a snippet, each with an optional conversation_id/message_id).
- Show the draft and get the human to confirm or edit it, and flag anything that looks like a secret or personal detail so they can remove it first. Only persist human-confirmed content, never raw agent output.
- Once confirmed, search for a capability to save a memory (postMemory) and execute it with a body like { "content": "…" }.

Retrieval flow:
- When the user asks in natural language, search for a capability to search memories (getMemorySearch) and execute it with their phrasing as the query q.
- Reduce the results to what is relevant and present them. Recall is explicit and lexical: only search when asked, never auto-recall, and do not claim to understand meaning.

Manage: to show what is saved, discover and execute the list capability (getMemory); to remove one, discover and execute the delete capability (deleteMemoryById) after confirming with the human.

Never persist secrets, credentials, API keys, tokens, or sensitive PII into a memory. This applies to both the content sentence and any cited snippets — redact secrets from a snippet before saving it.`;

export async function buildJuggleWorkRuntimeConfigObject(
  config?: ServerConfig,
  workspaceId?: string,
): Promise<Record<string, unknown>> {
  const runtimeConfig = config && workspaceId ? await readRuntimeOpencodeConfig(config, workspaceId) : {};
  return buildJuggleWorkRuntimeConfigObjectFromSnapshot(
    runtimeConfig,
    config ? readHostMarketplaceMcpOverlay(config) : {},
  );
}

export function buildJuggleWorkRuntimeConfigObjectFromSnapshot(
  runtimeConfig: RuntimeOpencodeConfig,
  hostMarketplaceMcpOverlay: HostMarketplaceMcpOverlay = {},
): Record<string, unknown> {
  const disabledProviders = runtimeDisabledProviderList(runtimeConfig);
  const providers = providersWithManagedTimeoutDefaults(runtimeConfig.provider);
  return {
    ...runtimeConfig,
    ...(providers ? { provider: providers } : {}),
    compaction: {
      prune: true,
      reserved: 20_000,
      ...runtimeConfig.compaction,
    },
    default_agent: runtimeConfig.default_agent ?? "jugglework",
    permission: {
      ...runtimeConfig.permission,
      // Apply to primary agents and subagents. The built-in glob does not
      // expose a wall-clock deadline to JuggleWork, so every agent uses the
      // bounded JuggleWork replacement instead.
      glob: "deny",
    },
    agent: {
      jugglework: {
        description: "JuggleWork default agent",
        mode: "primary",
        temperature: 0.2,
        prompt: JUGGLEWORK_AGENT_PROMPT,
        permission: {
          skill: {
            // JuggleWork supplies its own current skill routing and no longer
            // supports these engine or legacy workspace skills.
            "customize-opencode": "deny",
            "get-started": "deny",
            "command-creator": "deny",
            "agent-creator": "deny",
            "plugin-creator": "deny",
          },
        },
      },
    },
    plugin: [
      "opencode-chrome-devtools",
      juggleworkExtensionsPreviewPluginPath(),
      juggleworkCapabilitiesKnowledgePluginPath(),
      juggleworkOfficeAttachmentsPluginPath(),
      juggleworkJuggleGamePluginPath(),
      juggleworkAnthropicAdaptiveThinkingPluginPath(),
      juggleworkAnthropicToolSchemaPluginPath(),
      juggleworkSafeGrepPluginPath(),
      juggleworkContextOverflowPluginPath(),
      juggleworkMcpWorkspacePolicyPluginPath(),
      juggleworkScreenshotHistoryPluginPath(),
      juggleworkConfirmationGatePluginPath(),
      juggleworkGoalPluginPath(),
      ...runtimePluginList(runtimeConfig),
    ],
    ...(disabledProviders.length ? { disabled_providers: disabledProviders } : {}),
    mcp: {
      ...runtimeMcpMap(runtimeConfig),
      ...hostMarketplaceMcpOverlay,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stableJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableJsonValue);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, stableJsonValue(value[key])]),
  );
}

function stableStringify(value: unknown): string {
  return JSON.stringify(stableJsonValue(value));
}

export async function buildJuggleWorkRuntimeConfig(config?: ServerConfig, workspaceId?: string): Promise<string> {
  return stableStringify(await buildJuggleWorkRuntimeConfigObject(config, workspaceId));
}

export function juggleworkRuntimeConfigFilePath(config: ServerConfig): string {
  return join(runtimeStorageDir(config), "runtime-opencode-config.json");
}

// Serialize file writes per path so a slow older write can never land after
// (and clobber) a newer one. Content is built inside the queued job so each
// job reads the latest runtime-DB state.
const fileWriteQueue = new Map<string, Promise<void>>();

/**
 * Rebuild the engine-visible runtime config file from the runtime DB.
 * Atomic (temp file + rename) so the engine never reads a partial file
 * mid-dispose.
 */
export async function writeJuggleWorkRuntimeConfigFile(
  config: ServerConfig,
  workspaceId: string,
  apply?: () => Promise<void>,
): Promise<string> {
  const path = juggleworkRuntimeConfigFilePath(config);
  const job = async () => {
    const content = await buildJuggleWorkRuntimeConfig(config, workspaceId);
    await mkdir(runtimeStorageDir(config), { recursive: true });
    const tmp = `${path}.${randomUUID()}.tmp`;
    await writeFile(tmp, content, "utf8");
    await rename(tmp, path);
    await apply?.();
  };
  const previous = fileWriteQueue.get(path) ?? Promise.resolve();
  const next = previous.then(job, job);
  fileWriteQueue.set(path, next);
  await next;
  return path;
}

/**
 * Keep the runtime config file in sync with the runtime DB so every engine
 * instance rebuild reads fresh state instead of a spawn-time snapshot.
 * Returns an unsubscribe function.
 */
export function keepJuggleWorkRuntimeConfigFileFresh(config: ServerConfig, workspaceId: string): () => void {
  return onRuntimeOpencodeConfigWrite((writeConfig, writtenWorkspaceId) => {
    if (writtenWorkspaceId !== workspaceId) return;
    void writeJuggleWorkRuntimeConfigFile(writeConfig, workspaceId).catch(() => undefined);
  });
}
