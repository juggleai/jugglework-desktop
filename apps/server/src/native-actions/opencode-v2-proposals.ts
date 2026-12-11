import { z } from "zod";
import { ApiError } from "../errors.js";
import type { NativeActionsService } from "./service.js";
import { calendarPrepareArgs, imPrepareArgs, meetingPrepareArgs } from "./write-schema.js";

const tools = {
  jugglework_prepare_calendar: { action: "calendar.create", schema: calendarPrepareArgs },
  jugglework_prepare_meeting: { action: "meeting.create", schema: meetingPrepareArgs },
  jugglework_prepare_im: { action: "im.send", schema: imPrepareArgs },
} as const;

type Owner = { workspaceId: string; sessionId: string; userMessageId: string };
type Invocation = { sessionID: string; messageID: string; id: string };
type PrepareResult = Awaited<ReturnType<NativeActionsService["prepare"]>>;

/** Host-side proposal boundary. Bind the caller to one managed workspace and
 * supply authorization from engine-owned, live turn evidence, not model args. */
export function createOpencodeV2ProposalTools(options: {
  workspaceId: string;
  service: Pick<NativeActionsService, "prepare">;
  resolveOwner: (call: Invocation & { tool: string; input: unknown }) => Promise<Owner | null>;
}) {
  const attempts = new Map<string, { fingerprint: string; result: Promise<PrepareResult> }>();

  return Object.entries(tools).map(([name, { action, schema }]) => ({
    name,
    description: `Prepare ${action} for user confirmation. Does not execute the action. Ask the user to review the confirmation card.`,
    input: z.toJSONSchema(schema, { io: "input" }),
    options: { codemode: false as const },
    async execute(input: unknown, context: Invocation) {
      const { sessionID, messageID, id } = context;
      if (![sessionID, messageID, id].every((value) => typeof value === "string" && value.length > 0 && value.length <= 256)) {
        throw new ApiError(409, "native_action_turn_unavailable", "Cannot establish tool invocation identity.");
      }
      const args = schema.parse(input);
      const owner = await options.resolveOwner({ sessionID, messageID, id, tool: name, input });
      if (owner?.workspaceId !== options.workspaceId || owner.sessionId !== sessionID || !owner.userMessageId) {
        throw new ApiError(409, "native_action_turn_unavailable", "Cannot establish the active user turn for this tool invocation.");
      }
      const key = JSON.stringify([sessionID, messageID, id]);
      const fingerprint = JSON.stringify([owner.userMessageId, name, args]);
      let entry = attempts.get(key);
      if (entry && entry.fingerprint !== fingerprint) {
        throw new ApiError(409, "native_action_invocation_conflict", "Tool invocation cannot be reused for a different proposal.");
      }
      if (!entry) {
        // Scope this registry to the managed candidate. Never evict a prior
        // attempt and then accidentally prepare the same call a second time.
        if (attempts.size >= 1024) throw new ApiError(429, "native_action_invocation_limit", "Proposal adapter capacity reached.");
        const result = Promise.resolve().then(() => options.service.prepare({
          workspaceId: owner.workspaceId, sessionId: owner.sessionId, messageId: owner.userMessageId,
        }, action, args));
        entry = { fingerprint, result };
        attempts.set(key, entry);
      }
      return { content: JSON.stringify(await entry.result) };
    },
  }));
}
