import { ProductCloudActions } from "./product-cloud-actions";
import { attachProductFile, displayProductInput, readProductFile, type ProductAttachment } from "./product-attachment";
import { useCallback, useMemo, useRef, useState } from "react";
import { snapshotToUIMessages } from "../sync/usechat-adapter";
import { mergeHistoricalSessionMessages } from "../sync/session-history";
import type { JuggleWorkSessionMessagesResponse } from "@/app/lib/jugglework-server";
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
export function ProductSessionSurface({ workspaceId, sessionId, onSendDraft, stopSessionRun, olderMessages, cloudAction }: ProductSessionRouteScope) {
  const draftKey = `${workspaceId}:${sessionId}`;
  const draft = useComposerStateStore(state => getComposerDraft(state, draftKey));
  const inputHistory = useComposerStateStore(state => getComposerHistory(state, draftKey));
  const changeDraft = useCallback((value: string) => useComposerStateStore.getState().setDraft(draftKey, value), [draftKey]);
  const transcript = useQueryCacheState<UIMessage[]>(transcriptKey(workspaceId, sessionId), empty);
  const snapshot = useQueryCacheState<JuggleWorkSessionSnapshot | null>(snapshotKey(workspaceId, sessionId), null);
  const run = useQueryCacheState<JuggleWorkVerifiedRunRead | null>(verifiedRunKey(workspaceId, sessionId), null);
  const [history, setHistory] = useState<{ root: string; pages: JuggleWorkSessionMessagesResponse[] }>();
  const [loadingOlder, setLoadingOlder] = useState(false);
  const root = snapshot?.messagePage?.olderCursor;
  const pages = history && history.root === root ? history.pages : empty;
  const before = pages.length ? pages.at(-1)?.page.olderCursor : root;
  async function loadOlder() {
    if (!root || !before || !olderMessages || loadingOlder) return;
    setLoadingOlder(true);
    setError(null);
    try {
      const next = await olderMessages(sessionId, before);
      if (next.page.hasOlder && (next.page.olderCursor === root || pages.some(p => p.page.olderCursor === next.page.olderCursor)))
        throw new Error("History cursor loop");
      setHistory({root, pages: [...pages, next]});
    } catch { setError("读取历史消息失败，请重试。"); }
    finally { setLoadingOlder(false); }
  }
  // Only text belongs to this surface. In particular, cached file URLs, tool
  // results, native proposals, and Markdown resources must not start I/O.
  const messages = useMemo(() => {
    const all = snapshot && pages.length
      ? snapshotToUIMessages({ ...snapshot, messages: mergeHistoricalSessionMessages(pages, snapshot.messages) }) : transcript;
    return all.flatMap(message => {
      const parts = message.parts.flatMap(part => part.type === "text" ? [{
        type: "text" as const, text: message.role === "user" ? displayProductInput(part.text) : part.text,
      }] : []);
      return parts.length ? [{ id: message.id, role: message.role, metadata: message.metadata, parts }] : [];
    });
  }, [transcript, snapshot, pages]);
  const [file, setFile] = useState<ProductAttachment>();
  const [readingFile, setReadingFile] = useState(false);
  async function attach(selected: File) {
    setReadingFile(true);
    setError(null);
    try { setFile(await readProductFile(selected)); }
    catch (error) { setError(error instanceof Error ? error.message : "无法读取附件"); }
    finally { setReadingFile(false); }
  }
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = snapshot?.status.type === "busy" || snapshot?.status.type === "retry" ||
    run?.state === "admitted" || run?.state === "delivered" || run?.state === "unconfirmed";

  const [stopping, setStopping] = useState<string | null>(null);
  async function stop() {
    if (!stopSessionRun || !run || run.state !== "delivered" || stopping === run.runId) return;
    setStopping(run.runId);
    setError(null);
    try { await stopSessionRun(sessionId, run.runId); }
    catch {
      setError("无法确认当前轮次已停止，请等待状态刷新。");
      setStopping(null);
    }
  }

  async function send() {
    const original = getComposerDraft(useComposerStateStore.getState(), draftKey);
    if (!snapshot || busy || readingFile || sending.current || !original.trim()) return;
    sending.current = true;
    setPending(true);
    setError(null);
    try {
      const text = attachProductFile(original, file);
      const result = await onSendDraft({ mode: "prompt", text, parts: [{ type: "text", text }], attachments: [] }, sessionId);
      if (result.outcome === "sent") {
        useComposerStateStore.getState().appendHistory(draftKey, original);
        setFile(undefined);
        if (getComposerDraft(useComposerStateStore.getState(), draftKey) === original) changeDraft("");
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
      {before && olderMessages && <button type="button" disabled={loadingOlder} onClick={() => void loadOlder()}
        className="mx-auto block px-6 text-sm text-dls-secondary">{loadingOlder ? "正在加载…" : "加载更早的消息"}</button>}
      <MessageListProvider textOnly historyActionsEnabled={false} workspaceId={workspaceId} sessionId={sessionId}
        showThinking={false} developerMode={false} displaySuggestions={false} providerConnectedCount={0}
        onRevertToUserMessage={noop} onForkAtMessage={noop} onEditUserMessage={noop} dispatchAction={noop} setPrompt={changeDraft}
        onMcpReconnect={async () => { throw new Error("Unavailable"); }} onMcpReopenAuthorization={async () => {}} onMcpRetry={noop}>
        <MessageList messages={messages} status={snapshot?.status.type === "retry" ? "retrying" : busy ? "streaming" : "ready"} />
      </MessageListProvider>
    </div>
    <div className="shrink-0">
      {error && <p className="px-6 pb-2 text-sm text-destructive" role="alert">{error}</p>}
      {stopSessionRun && run?.state === "delivered" && <button type="button" className="mx-6 mb-2 rounded-lg bg-gray-3 px-3 py-1.5 text-sm"
        disabled={stopping === run.runId} onClick={() => void stop()}>{stopping === run.runId ? "正在停止…" : "停止生成"}</button>}
      {cloudAction && <>
        <ProductCloudActions sessionId={sessionId} action={cloudAction} draft={draft}
          insert={result => changeDraft(getComposerDraft(useComposerStateStore.getState(), draftKey) + "\n\nMCP 工具结果：\n" + result)} />
        <div className="mx-5 mb-2 flex items-center gap-2 text-xs">
          <label className="cursor-pointer">添加附件
            <input type="file" className="sr-only" disabled={readingFile || pending || busy}
              accept=".txt,.md,.csv,.json,.ts,.tsx,.js,.py,.log,.yaml,.yml,.xml,.html,.css,image/png,image/jpeg,image/webp"
              onChange={event => {
                const selected = event.target.files?.[0];
                event.target.value = "";
                if (selected) void attach(selected);
              }} />
          </label>
          {readingFile && <span>正在读取…</span>}
          {file && <button type="button" disabled={pending} onClick={() => setFile(undefined)}>
            {file.name}{file.image ? "（压缩图片）" : "（文本）"} ×</button>}
        </div>
      </>}
      <ReactSessionComposer textOnly restrictedHost sessionId={sessionId} focusEligible
        createVoiceRealtimeSession={null} getVoiceRealtimeStatus={null} draft={draft} inputHistory={inputHistory}
        onDraftChange={changeDraft} onSend={send} onSteer={noop} onQueue={noop} onStop={noop}
        busy={busy} steering={false} submissionPreparing={pending} submissionPreparingLabel={null}
        submissionDisabled={!snapshot || busy || readingFile} queuedCount={0} disabled={false} statusLabel=""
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
