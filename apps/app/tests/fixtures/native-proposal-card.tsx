import * as React from "react";
import { createRoot } from "react-dom/client";
import { createJuggleWorkServerClient, type NativeActionProposalView } from "@/app/lib/jugglework-server";
import { NativeActionCard } from "@/react-app/domains/native-actions/native-action-card";
import { NativeActionProposalsProvider, useNativeActionProposals } from "@/react-app/domains/native-actions/native-action-proposals-provider";
import type { ExecuteDeps } from "@/react-app/domains/native-actions/native-execute";
import type { NativeActionScope } from "@/react-app/domains/native-actions/types";
import { setLocale } from "@/i18n";

// No shell/preload or logged-in identity. Only the real card's I/O is injected.
async function mount({ workspaceId, sessionId, proposalId, liveScope }: {
  workspaceId: string; sessionId: string; proposalId: string; liveScope: NativeActionScope;
}) {
  setLocale("en");
  const client = createJuggleWorkServerClient({ baseUrl: new URL(".", location.href).href });
  const { items } = await client.nativeActionProposals(workspaceId, sessionId);
  const pending = items.find(item => item.id === proposalId);
  if (!pending || pending.state !== "pending" || pending.action !== "im.send") throw new Error("Expected pending IM");
  const scope = Object.freeze(liveScope);
  const writes: Array<Parameters<ExecuteDeps["sendMessage"]>> = [];
  const unsupported = async (): Promise<never> => { throw new Error("Unexpected non-IM effect"); };
  const executeDeps: ExecuteDeps = {
    liveScope: () => scope, chatReachable: async () => true,
    sendMessage: async (target, message) => {
      writes.push(structuredClone([target, message]));
      return { messageId: "fixture-receipt" };
    },
    createCalendarEvent: unsupported, createSchedulingEvent: unsupported, createMeeting: unsupported, notifyMeeting: unsupported,
  };
  function Selected({ initial }: { initial: NativeActionProposalView }) {
    const updated = useNativeActionProposals().items.find(item => item.id === proposalId);
    return <NativeActionCard {...{ client, workspaceId, sessionId, executeDeps }} proposal={updated ?? initial} />;
  }
  createRoot(document.getElementById("root")!).render(
    <NativeActionProposalsProvider {...{ client, workspaceId, sessionId }} busy={false}>
      <Selected initial={pending} />
    </NativeActionProposalsProvider>,
  );
  Object.assign(window, { readSink: () => structuredClone(writes) });
}
Object.assign(window, { mount });
