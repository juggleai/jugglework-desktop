import {
  MEETING_COLLAB_NOTICE_NAME,
  parseMeetingCollabNotice,
  type MeetingCollabNotice,
} from "@jugglework/types/meeting-annotation";
import { juggleChatRuntime } from "../../jugglechat/runtime";
import type { ChatMessage } from "../../jugglechat/types";

/**
 * Listens for collaboration change notices in a meeting chatroom the caller has
 * already joined (see joinMeetingChatroom). A notice only says "something
 * changed"; the session fetches the actual data over HTTP, so anything
 * malformed or from another room or meeting is dropped.
 */
export function subscribeMeetingCollabNotices(
  chatroomId: string,
  meetingId: string,
  receive: (notice: MeetingCollabNotice) => void,
): () => void {
  return juggleChatRuntime.subscribe("message", (message: ChatMessage) => {
    if (message.conversationType !== 3 || message.conversationId !== chatroomId) return;
    if (message.name !== MEETING_COLLAB_NOTICE_NAME) return;
    const parsed = parseMeetingCollabNotice(message.content);
    if (!parsed.ok || parsed.value.meetingId !== meetingId) return;
    try {
      receive(parsed.value);
    } catch (error) {
      // The 2s poll still converges; one bad listener must not break IM delivery.
      console.warn("[meeting-collab] notice listener failed", error);
    }
  });
}
