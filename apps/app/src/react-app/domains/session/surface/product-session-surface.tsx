import { useCallback, useMemo, useRef, useState } from "react";
import type { UIMessage } from "ai";
import type { JuggleWorkSessionSnapshot, JuggleWorkVerifiedRunRead } from "@/app/lib/jugglework-server";
import { MessageList } from "@/components/chat/message-list";
import { MessageListProvider } from "@/components/chat/message-list-provider";
import { t } from "@/i18n";
import { useQueryCacheState } from "../../../infra/query-cache-state";
import type { ProductSessionRouteScope } from "../../../shell/session-route-runtime-boundary";
import { SessionDesktopConfigProvider } from "../../cloud/desktop-config-provider";
import { snapshotKey, transcriptKey, verifiedRunKey } from "../sync/session-sync";
import { ReactSessionComposer } from "./composer/composer";
import { getComposerDraft, getComposerHistory, useComposerStateStore } from "./composer-state-store";

const empty: [] = [];
const emptyObject = {};
const noModel = { providerID: "", modelID: "" };
const noop = () => {};
const noChoices = async () => empty;

/** Use the existing transcript and composer, without mounting SessionSurface's
 * SDK, permission, provider, attachment, or history-paging effects. */
export function ProductSessionSurface({ workspaceId, sessionId, onSendDraft }: ProductSessionRouteScope) {
  const draftKey = `${workspaceId}:${sessionId}`;
  const draft = useComposerStateStore(state => getComposerDraft(state, draftKey));
  const inputHistory = useComposerStateStore(state => getComposerHistory(state, draftKey));
  const changeDraft = useCallback((value: string) => useComposerStateStore.getState().setDraft(draftKey, value), [draftKey]);
  const transcript = useQueryCacheState<UIMessage[]>(transcriptKey(workspaceId, sessionId), empty);
  const snapshot = useQueryCacheState<JuggleWorkSessionSnapshot | null>(snapshotKey(workspaceId, sessionId), null);
  const run = useQueryCacheState<JuggleWorkVerifiedRunRead | null>(verifiedRunKey(workspaceId, sessionId), null);
  // Only text belongs to this surface. In particular, cached file URLs, tool
  // results, native proposals, and Markdown resources must not start I/O.
  const messages = useMemo(() => transcript.flatMap(message => {
    const parts = message.parts.flatMap(part => part.type === "text" ? [{ type: "text" as const, text: part.text }] : []);
    return parts.length ? [{ id: message.id, role: message.role, metadata: message.metadata, parts }] : [];
  }), [transcript]);
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = snapshot?.status.type === "busy" || snapshot?.status.type === "retry" ||
    run?.state === "admitted" || run?.state === "delivered" || run?.state === "unconfirmed";

  async function send() {
    const text = getComposerDraft(useComposerStateStore.getState(), draftKey);
    if (!snapshot || busy || sending.current || !text.trim()) return;
    sending.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await onSendDraft({ mode: "prompt", text, parts: [{ type: "text", text }], attachments: [] }, sessionId);
      if (result.outcome === "sent") {
        useComposerStateStore.getState().appendHistory(draftKey, text);
        if (getComposerDraft(useComposerStateStore.getState(), draftKey) === text) changeDraft("");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("app.unknown_error"));
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return <SessionDesktopConfigProvider config={emptyObject}>
    <div className="min-h-0 flex-1 overflow-y-auto py-4">
      {!snapshot && <p className="px-6 text-sm text-dls-secondary" role="status">{t("session.loading_detail")}</p>}
      {snapshot?.messagePage?.hasOlder && <p className="px-6 text-sm text-dls-secondary">Showing recent messages. Older history is unavailable in this workspace.</p>}
      <MessageListProvider textOnly historyActionsEnabled={false} workspaceId={workspaceId} sessionId={sessionId}
        showThinking={false} developerMode={false} displaySuggestions={false} providerConnectedCount={0}
        onRevertToUserMessage={noop} onForkAtMessage={noop} onEditUserMessage={noop} dispatchAction={noop} setPrompt={changeDraft}
        onMcpReconnect={async () => { throw new Error("Unavailable"); }} onMcpReopenAuthorization={async () => {}} onMcpRetry={noop}>
        <MessageList messages={messages} status={snapshot?.status.type === "retry" ? "retrying" : busy ? "streaming" : "ready"} />
      </MessageListProvider>
    </div>
    <div className="shrink-0">
      {error && <p className="px-6 pb-2 text-sm text-destructive" role="alert">{error}</p>}
      <ReactSessionComposer textOnly restrictedHost sessionId={sessionId} focusEligible
        createVoiceRealtimeSession={null} getVoiceRealtimeStatus={null} draft={draft} inputHistory={inputHistory}
        onDraftChange={changeDraft} onSend={send} onSteer={noop} onQueue={noop} onStop={noop}
        busy={busy} steering={false} submissionPreparing={pending} submissionPreparingLabel={null}
        submissionDisabled={!snapshot || busy} queuedCount={0} disabled={false} statusLabel=""
        modelPickerOpen={false} selectedModel={noModel} contextUsageMessages={empty} contextUsageTranscript={empty}
        contextWindowTokens={0} onModelPickerOpenChange={noop} onModelChange={noop}
        attachments={empty} onAttachFiles={noop} onRemoveAttachment={noop} attachmentsEnabled={false} attachmentsDisabledReason={null}
        imageGenerationModels={empty} imageGenerationLoading={false} imageGeneration={null} onEnableImageGeneration={noop}
        onImageGenerationChange={noop} onDisableImageGeneration={noop} onRefreshImageGenerationModels={noop}
        videoGenerationModels={empty} videoGenerationLoading={false} videoGeneration={null} onEnableVideoGeneration={noop}
        onVideoGenerationChange={noop} onDisableVideoGeneration={noop} onRefreshVideoGenerationModels={noop}
        modelVariantLabel="" modelVariant={null} onModelVariantChange={noop} agentLabel="" selectedAgent={null}
        listAgents={noChoices} onSelectAgent={noop} listCommands={noChoices} recentFiles={empty} searchFiles={noChoices}
        mentions={emptyObject} onInsertMention={noop} pastedText={empty} isRemoteWorkspace={false} isSandboxWorkspace={false} />
    </div>
  </SessionDesktopConfigProvider>;
}
