import { ImagePlus, Paperclip, Plug, Plus } from "lucide-react";
import { ModelSelectMenu } from "@/components/model-select-menu";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { SessionModels } from "../../../shell/signed-in-session-workspace";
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
export function ProductSessionSurface({ workspaceId, sessionId, onSendDraft, stopSessionRun, olderMessages, cloudAction, models }: ProductSessionRouteScope & { models?: SessionModels }) {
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
  const [picker, setPicker] = useState(false);
  const [panel, setPanel] = useState<"images" | "connections" | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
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
    if (!snapshot || busy || models?.switching || readingFile || sending.current || !original.trim()) return;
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
      {models?.error && <p className="px-6 pb-2 text-sm text-destructive" role="alert">{models.error}</p>}
      {cloudAction && panel && <ProductCloudActions key={panel} panel={panel} close={() => setPanel(null)}
        sessionId={sessionId} action={cloudAction} draft={draft}
        insert={result => changeDraft(getComposerDraft(useComposerStateStore.getState(), draftKey) + "\n\nMCP 工具结果：\n" + result)} />}
      <input type="file" ref={fileInput} hidden disabled={readingFile || pending || busy}
        accept=".txt,.md,.csv,.json,.ts,.tsx,.js,.py,.log,.yaml,.yml,.xml,.html,.css,image/png,image/jpeg,image/webp"
        onChange={event => {
          const selected = event.target.files?.[0];
          event.target.value = "";
          if (selected) void attach(selected);
        }} />
      <ReactSessionComposer textOnly restrictedHost sessionId={sessionId} focusEligible
        topAccessory={readingFile || file ? <div className="px-4 pt-3 text-xs">
          {readingFile ? "正在读取…" : file && <button type="button" disabled={pending || busy} onClick={() => setFile(undefined)}>
            {file.name} ×</button>}
        </div> : undefined}
        hostActions={models && <>
          <DropdownMenu>
            <DropdownMenuTrigger aria-label={t("composer.plus_label")} disabled={readingFile || pending || busy}
              className="inline-flex size-9 items-center justify-center rounded-md text-gray-11 hover:bg-gray-3"><Plus size={16} /></DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start">
              <DropdownMenuItem onClick={() => fileInput.current?.click()}><Paperclip />{t("composer.plus_menu_file")}</DropdownMenuItem>
              {cloudAction && <DropdownMenuItem onClick={() => setPanel("images")}><ImagePlus />生成图片</DropdownMenuItem>}
              {cloudAction && <DropdownMenuItem onClick={() => setPanel("connections")}><Plug />MCP 工具</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
          <div className="ml-auto min-w-0">
            <ModelSelectMenu open={picker} onOpenChange={setPicker} value={models.selected} modelOptions={models.options}
              disabled={busy || pending || models.switching} onChange={models.select} />
          </div>
        </>}
        hostCanStop={!!stopSessionRun && run?.state === "delivered"} stopPending={!!stopping && stopping === run?.runId}
        createVoiceRealtimeSession={null} getVoiceRealtimeStatus={null} draft={draft} inputHistory={inputHistory}
        onDraftChange={changeDraft} onSend={send} onSteer={noop} onQueue={noop} onStop={stop}
        busy={busy} steering={false} submissionPreparing={pending} submissionPreparingLabel={null}
        submissionDisabled={!snapshot || busy || readingFile || !!models?.switching} queuedCount={0} disabled={false} statusLabel=""
        modelPickerOpen={picker} selectedModel={models?.selected ?? noModel} contextUsageMessages={empty} contextUsageTranscript={empty}
        contextWindowTokens={0} onModelPickerOpenChange={setPicker} onModelChange={models?.select ?? noop}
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
