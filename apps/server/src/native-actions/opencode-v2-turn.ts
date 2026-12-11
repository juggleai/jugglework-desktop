import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import type { createOpencodeV2HistoryTransport } from "../opencode-v2-history.js";
import type { createOpencodeV2SessionTransport } from "../opencode-v2-session.js";

/** Only for a new root session with a private, single-input writer. The caller
 * owns the engine connection and must revoke before cancellation, reuse or
 * admitting any other input. Never construct this from an existing chat. */
export async function createExclusiveV2ProposalTurn({ workspaceId, sessions, lookupMessage }: {
  workspaceId: string;
  sessions: Pick<ReturnType<typeof createOpencodeV2SessionTransport>, "create" | "prompt">;
  lookupMessage: ReturnType<typeof createOpencodeV2HistoryTransport>["lookupMessage"];
}) {
  const { id: sessionId } = await sessions.create("Native action review");
  const userMessageId = `msg_${randomUUID().replaceAll("-", "")}`;
  let live = true;
  let submitted = false;
  return {
    sessionId, userMessageId,
    async submit(text: string) {
      if (!live || submitted) throw new Error("Exclusive proposal turn cannot admit another input");
      submitted = true;
      try {
        return await sessions.prompt(sessionId, { id: userMessageId, text, delivery: "steer" });
      } catch (error) {
        live = false;
        throw error;
      }
    },
    close() { live = false; },
    async resolveOwner(call: { sessionID: string; messageID: string; id: string; tool: string; input: unknown }) {
      if (!live || !submitted || call.sessionID !== sessionId || call.messageID === userMessageId) return null;
      const [user, assistant] = await Promise.all([
        lookupMessage(sessionId, userMessageId), lookupMessage(sessionId, call.messageID),
      ]);
      if (!live || user?.type !== "user" || user.id !== userMessageId || assistant?.type !== "assistant" ||
        assistant.id !== call.messageID || !Array.isArray(assistant.content)) return null;
      const calls = assistant.content.filter((part) => part?.type === "tool" && part.id === call.id);
      if (calls.length !== 1) return null;
      const part = calls[0];
      if (part.name !== call.tool || part.state?.status !== "running" || !isDeepStrictEqual(part.state.input, call.input)) return null;
      return { workspaceId, sessionId, userMessageId };
    },
  };
}
