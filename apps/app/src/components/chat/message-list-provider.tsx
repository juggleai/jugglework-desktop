import { useCloudDocsTenantId } from "@/app/lib/cloud-doc-turn";
import { CloudDocChangesProvider } from "@/react-app/domains/cloud-docs/cloud-doc-changes-provider";
import { NativeActionProposalsProvider } from "@/react-app/domains/native-actions/native-action-proposals-provider";
"use memo";

import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store"
import type { JuggleWorkServerClient } from "@/app/lib/jugglework-server"
import type {
  ChatToolReconnectAction,
  ChatToolReconnectProgress,
  ChatToolReconnectResult,
} from "@/components/tools/error-attribution"
import * as React from "react"

interface HistoryEditProps {
  editDisabled?: boolean;
  historyEditor?: {
    messageId: string;
    initialText: string;
    onConfirm: (text: string) => Promise<boolean>;
    onClose: () => void;
  } | null;
}

interface MessageListContextValue extends HistoryEditProps {
  textOnly: boolean
  historyActionsEnabled: boolean
  cloudDocsBusy: boolean
  client: JuggleWorkServerClient | null
  workspaceId: string
  sessionId: string
  showThinking: boolean
  highlightQuery?: string
  developerMode: boolean
  displaySuggestions: boolean
  providerConnectedCount: number
  dispatchAction: (action: DispatchAction) => void
  setPrompt: (prompt: string) => void
  onRevertToUserMessage: (messageId: string) => void
  onForkAtMessage: (messageId: string) => void
  onEditUserMessage: (messageId: string, text: string) => void
  onMcpReconnect: (
    action: ChatToolReconnectAction,
    onProgress: (progress: ChatToolReconnectProgress) => void,
  ) => Promise<ChatToolReconnectResult>
  onMcpReopenAuthorization: (action: ChatToolReconnectAction, authorizeUrl: string) => Promise<void>
  onMcpRetry: (action: ChatToolReconnectAction) => void | Promise<void>
}

const MessageListContext = React.createContext<MessageListContextValue | null>(null)

interface MessageListProviderProps extends HistoryEditProps {
  /** Snapshot text can be shown without mounting external resource or host actions. */
  textOnly?: boolean
  historyActionsEnabled?: boolean
  /** 会话在提交、执行或重试期间禁止撤销云文档。 */
  cloudDocsBusy?: boolean
  children: React.ReactNode
  client?: JuggleWorkServerClient | null
  workspaceId: string
  sessionId: string
  showThinking: boolean
  highlightQuery?: string
  developerMode: boolean
  onRevertToUserMessage: (messageId: string) => void
  onForkAtMessage: (messageId: string) => void
  onEditUserMessage: (messageId: string, text: string) => void
  onMcpReconnect: (
    action: ChatToolReconnectAction,
    onProgress: (progress: ChatToolReconnectProgress) => void,
  ) => Promise<ChatToolReconnectResult>
  onMcpReopenAuthorization: (action: ChatToolReconnectAction, authorizeUrl: string) => Promise<void>
  onMcpRetry: (action: ChatToolReconnectAction) => void | Promise<void>
  displaySuggestions: boolean
  providerConnectedCount: number
  dispatchAction: (action: DispatchAction) => void
  setPrompt: (prompt: string) => void
}

export interface DispatchAction {
  target: "settings"
  action: "open"
  section: "commands" | "skills" | "mcps" | "plugins" | "providers"
}

export function MessageListProvider({
  historyActionsEnabled = true,
  textOnly = false,
  editDisabled, historyEditor,
  cloudDocsBusy = false,
  children,
  client = null,
  workspaceId,
  sessionId,
  showThinking,
  highlightQuery,
  developerMode,
  displaySuggestions,
  providerConnectedCount,
  dispatchAction,
  setPrompt,
  onRevertToUserMessage,
  onForkAtMessage,
  onEditUserMessage,
  onMcpReconnect,
  onMcpReopenAuthorization,
  onMcpRetry,
}: MessageListProviderProps) {
  const cloudDocsTenantId = useCloudDocsTenantId(!textOnly)
  const value = React.useMemo(
    () => ({
      historyActionsEnabled,
      textOnly,
      editDisabled, historyEditor,
      cloudDocsBusy,
      client,
      workspaceId,
      sessionId,
      showThinking,
      highlightQuery,
      developerMode,
      displaySuggestions,
      providerConnectedCount,
      dispatchAction,
      setPrompt,
      onRevertToUserMessage,
      onForkAtMessage,
      onEditUserMessage,
      onMcpReconnect,
      onMcpReopenAuthorization,
      onMcpRetry,
    }),
    [
      historyActionsEnabled,
      textOnly,
      editDisabled, historyEditor,
      cloudDocsBusy,
      client,
      workspaceId,
      sessionId,
      showThinking,
      highlightQuery,
      developerMode,
      displaySuggestions,
      providerConnectedCount,
      dispatchAction,
      setPrompt,
      onRevertToUserMessage,
      onForkAtMessage,
      onEditUserMessage,
      onMcpReconnect,
      onMcpReopenAuthorization,
      onMcpRetry,
    ],
  )

  return (
    <MessageListContext.Provider value={value}>
      {textOnly ? children : <CloudDocChangesProvider client={cloudDocsTenantId ? client : null} workspaceId={workspaceId} sessionId={sessionId} busy={cloudDocsBusy}>
        <NativeActionProposalsProvider client={client} workspaceId={workspaceId} sessionId={sessionId} busy={cloudDocsBusy}>{children}</NativeActionProposalsProvider>
      </CloudDocChangesProvider>}
    </MessageListContext.Provider>
  )
}

export function useMessageList() {
  const context = React.useContext(MessageListContext)

  if (!context) {
    throw new Error("useMessageList must be used within a MessageListProvider")
  }

  return context
}

export function useSessionErrorMessage() {
  const { workspaceId, sessionId } = useMessageList();

  return useSessionActivityStore(state => state.getSessionError(workspaceId, sessionId));
}
