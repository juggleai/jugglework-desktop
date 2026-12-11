import { randomBytes, timingSafeEqual } from "node:crypto";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { ApiError } from "../errors.js";

const toolName = z.enum(["jugglework_prepare_im", "jugglework_prepare_meeting", "jugglework_prepare_calendar"]);
const toolNames = z.array(toolName).min(1).max(3).refine(tools => new Set(tools).size === tools.length);
const pluginId = z.string().min(1).max(256).refine(value => value === value.trim());
const requirements = z.object({ pluginId, tools: toolNames, timeoutMs: z.number().int().positive().default(15_000) }).strict();
export type ExclusiveV2PreparePlugin = {
  pluginId: string;
  tools: readonly z.infer<typeof toolName>[];
  timeoutMs?: number;
};
const report = z.object({
  pid: z.number().int().positive(),
  directory: z.string(),
  pluginId,
  tools: toolNames,
}).strict();
export const pluginNotReady = () => new ApiError(409, "native_action_plugin_not_ready", "Required proposal plugin registration is unverified");

/** Evidence for one required plugin on one private launch. Only the
 * trusted launcher may inject the credential into its pinned plugin/engine. A
 * peer with access to that credential could speak for setup; this is not remote
 * attestation or a check for arbitrary, co-loaded plugins. Never route model
 * input, config from a workspace, or general candidate traffic here. */
export function createExclusiveV2PluginReadiness(directory: string, required: ExclusiveV2PreparePlugin) {
  if (!isAbsolute(directory)) throw new Error("Plugin evidence requires an absolute private engine directory");
  const { pluginId, tools, timeoutMs } = requirements.parse(required);
  const expectedTools = new Set<string>(tools);
  const credential = randomBytes(32).toString("hex");
  const deadline = performance.now() + timeoutMs;
  let evidencePid: number | undefined;
  let attempted = false, closed = false;
  const isFresh = () => !closed && performance.now() < deadline;

  return {
    // In-process host setup only, distinct from the prepare capability. Never
    // mount a product route for registration or bind from this callback.
    registration: {
      credential,
      accept(token: string | null, body: unknown) {
        if (!isFresh() || attempted || evidencePid !== undefined || !token ||
            !/^[a-f0-9]{64}$/.test(token) || !timingSafeEqual(Buffer.from(token), Buffer.from(credential))) return false;
        // An authenticated but invalid report burns the proof for this launch.
        const parsed = report.safeParse(body);
        if (!parsed.success || parsed.data.directory !== directory || parsed.data.pluginId !== pluginId ||
            parsed.data.tools.length !== expectedTools.size || parsed.data.tools.some(tool => !expectedTools.has(tool))) {
          closed = true;
          return false;
        }
        evidencePid = parsed.data.pid;
        return true;
      },
    },
    consume(pid: number | null | undefined) {
      if (attempted || !isFresh()) throw pluginNotReady();
      attempted = true;
      if (evidencePid === undefined || evidencePid !== pid) throw pluginNotReady();
    },
    isFresh,
    allowsTool: (tool: string) => expectedTools.has(tool),
    close() { closed = true; },
  };
}
