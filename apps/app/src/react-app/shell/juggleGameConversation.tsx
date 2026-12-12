/** @jsxImportSource react */
import * as React from "react";

import { createClient, unwrap } from "@/app/lib/opencode";
import type { JuggleWorkServerClient, JuggleWorkSessionSnapshot } from "@/app/lib/jugglework-server";
import type { DenDesktopConfig } from "@/app/lib/den";
import type { ModelRef } from "@/app/types";
import { t } from "@/i18n";
import { useQueryCacheState } from "@/react-app/infra/query-cache-state";
import {
  getConnectedProviderItems,
  isModelAvailableInConnectedProviders,
  resolveConnectedProviderModel,
  useProviderListQuery,
} from "@/react-app/infra/provider-list-query";
import { useWorkspaceServerClient } from "@/react-app/infra/workspace-server-client";
import { useJuggleWorkServer } from "../domains/connections/jugglework-server-provider";
import { IDLE_CLOUD_MCP_SUBMISSION_GATE_STATE } from "../domains/connections/cloud-mcp-submit-readiness";
import { submitWithoutCloudMcpGate } from "../domains/connections/use-cloud-mcp-submit-readiness";
import { SessionDesktopConfigProvider } from "../domains/cloud/desktop-config-provider";
import { ReactSessionRuntime } from "../domains/session/sync/runtime-sync";
import { createSessionDraftSender } from "../domains/session/sync/session-draft-sender";
import { snapshotKey } from "../domains/session/sync/session-sync";
import { SessionSurface } from "../domains/session/surface/session-surface";
import { useModelBehavior } from "../domains/session/surface/use-model-behavior";
import { LocalProvider } from "../kernel/local-provider";
import { SessionShellConfigProvider } from "./shell-config";
import { WorkspaceProvider } from "./workspace-provider";
import { juggleGameChatContext, type JuggleGameChatProject } from "./juggleGameHandoff";

export type { JuggleGameChatProject } from "./juggleGameHandoff";

const emptyCommands = async () => [];
const noFiles = async () => [];
const noop = () => {};
const noDraftChange = () => {};
const noNewSession = async () => null;
const DEFAULT_POLICY: DenDesktopConfig = {};
const button = "inline-flex items-center justify-center gap-2 rounded-lg border border-dls-border px-3 py-2 text-sm hover:bg-dls-active disabled:opacity-50";

/** 游戏工坊右栏的最小会话装配：绑定会话与工程上下文，不装载 SessionRoute。 */
export function JuggleGameConversation(props: {
  workspaceId: string;
  workspaceRoot: string;
  sessionId?: string;
  project: JuggleGameChatProject | undefined;
  visible: boolean;
  onBindSession?: (sessionId: string) => Promise<void> | void;
  onOpenSession?: () => void;
}) {
  const workspace = React.useMemo(
    () => ({ id: props.workspaceId, workspaceType: "local" as const, path: props.workspaceRoot }),
    [props.workspaceId, props.workspaceRoot],
  );
  const server = useJuggleWorkServer();
  const { juggleworkServerBaseUrl: baseUrl, juggleworkServerAuth: auth } = server.getSnapshot();
  const endpoint = useWorkspaceServerClient(workspace as never, {
    baseUrl,
    token: auth.token,
    hostToken: auth.hostToken,
  });
  const hostClient: JuggleWorkServerClient | null = endpoint?.client ?? null;
  const opencodeBaseUrl = endpoint?.opencodeBaseUrl ?? "";
  const sdk = React.useMemo(
    () => (opencodeBaseUrl && props.workspaceRoot ? createClient(opencodeBaseUrl, props.workspaceRoot, { mode: "jugglework" }) : null),
    [opencodeBaseUrl, props.workspaceRoot],
  );
  const providers = useProviderListQuery({ client: sdk ?? null, baseUrl: opencodeBaseUrl, directory: props.workspaceRoot });
  const [created, setCreated] = React.useState<string>();
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState("");
  const [bindError, setBindError] = React.useState("");
  const [missing, setMissing] = React.useState(false);
  const sessionId = props.sessionId ?? created;
  const snapshot = useQueryCacheState<JuggleWorkSessionSnapshot | null>(snapshotKey(props.workspaceId, sessionId ?? ""), null);
  const [choice, setChoice] = React.useState<ModelRef>();
  const [variant, setVariant] = React.useState<string | null>(null);
  const [agent, setAgent] = React.useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const lastUser = snapshot?.messages.findLast(message => message.info.role === "user")?.info;
  const historyModel = lastUser?.role === "user" ? lastUser.model : null;
  const preferred = choice ?? (historyModel ? { providerID: historyModel.providerID, modelID: historyModel.modelID } : null);
  const model = resolveConnectedProviderModel(providers.data, preferred);
  const { modelVariantValue, modelVariantLabel, modelBehaviorOptions } = useModelBehavior({
    providerList: providers.data, defaultModel: model,
    modelVariant: variant === undefined ? historyModel?.variant ?? null : variant,
  });
  const selectModel = React.useCallback((next: ModelRef) => {
    const changed = next.providerID !== model?.providerID || next.modelID !== model?.modelID;
    setChoice(next);
    if (changed) setVariant(null);
  }, [model?.providerID, model?.modelID]);
  const unavailable = !model || !isModelAvailableInConnectedProviders(providers.data, model);
  const current = React.useRef({ model, unavailable });
  current.current = { model, unavailable };
  const mounted = React.useRef(true);
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const context = juggleGameChatContext(props.project);

  const startSession = React.useCallback(async () => {
    if (!sdk || creating) return;
    setCreating(true); setCreateError("");
    try {
      const session = unwrap(await sdk.session.create({ directory: props.workspaceRoot || undefined }));
      if (!mounted.current) return;
      setCreated(session.id);
      setMissing(false);
      try {
        await props.onBindSession?.(session.id);
      } catch (error) {
        // The conversation stays usable; only the project link failed to persist.
        if (mounted.current) setBindError(error instanceof Error ? error.message : String(error));
      }
    } catch (error) {
      if (mounted.current) setCreateError(error instanceof Error ? error.message : String(error));
    } finally { if (mounted.current) setCreating(false); }
  }, [sdk, creating, props.workspaceRoot, props.onBindSession]);

  // A bound conversation may be gone (deleted, another machine, cleared history).
  React.useEffect(() => {
    if (!sdk || !props.sessionId) { setMissing(false); return; }
    let live = true;
    void Promise.resolve(sdk.session.get({ sessionID: props.sessionId }))
      .then(result => unwrap(result))
      .then(() => { if (live) { setMissing(false); setBindError(""); } })
      .catch(() => { if (live) setMissing(true); });
    return () => { live = false; };
  }, [sdk, props.sessionId]);

  const onSendDraft = React.useMemo(() => !sdk || !hostClient || !sessionId
    ? () => Promise.reject(new Error(t("jugglegame.chat_unavailable")))
    : createSessionDraftSender({
      sessionId, workspaceId: props.workspaceId, workspaceRoot: props.workspaceRoot,
      client: sdk, host: hostClient, endpoint: null, hostKind: "file", workspaceType: "local",
      agent, systemContext: context,
      canSubmit: () => mounted.current && Boolean(current.current.model) && !current.current.unavailable,
      prepare: async () => ({ model: current.current.model, variant: modelVariantValue }),
      cloudSubmit: async input => {
        if (!input.skipGate) throw new Error(t("jugglegame.chat_unavailable"));
        if (input.validateBeforeSend && !await input.validateBeforeSend()) return { outcome: "cancelled", reason: "context_changed" };
        return submitWithoutCloudMcpGate(input.send);
      },
      captureContext: () => ({
        isCurrent: () => mounted.current && current.current.model === model,
        validateGeneration: draft => !draft.imageGeneration && !draft.videoGeneration,
      }),
    }), [sdk, hostClient, sessionId, props.sessionId, props.workspaceId, props.workspaceRoot, agent, context, modelVariantValue, model]);

  const listAgents = React.useCallback(async () => sdk
    ? unwrap(await sdk.app.agents()).filter(item => !item.hidden && item.mode !== "subagent")
    : [], [sdk]);
  const selectedInfo = model ? providers.data?.all.find(provider => provider.id === model.providerID)?.models[model.modelID] : undefined;

  if (!sdk || !hostClient) {
    return <p role="status" className="p-4 text-sm text-muted-foreground">{t("jugglegame.chat_connecting")}</p>;
  }
  if (missing && !created) {
    return (
      <div className="space-y-3 p-4">
        <p role="alert" className="text-sm text-muted-foreground">{t("jugglegame.chat_missing")}</p>
        {createError && <p role="alert" className="text-sm text-destructive">{createError}</p>}
        <button className={button} disabled={creating} onClick={() => void startSession()}>
          {t(creating ? "jugglegame.chat_creating" : "jugglegame.chat_rebind")}
        </button>
        {props.onOpenSession && (
          <button className={button} onClick={props.onOpenSession}>{t("jugglegame.open_session")}</button>
        )}
      </div>
    );
  }
  if (!sessionId) {
    return (
      <div className="space-y-3 p-4">
        <p className="text-sm text-muted-foreground">{t("jugglegame.chat_empty")}</p>
        {createError && <p role="alert" className="text-sm text-destructive">{createError}</p>}
        <button className={button} disabled={creating} onClick={() => void startSession()}>
          {t(creating ? "jugglegame.chat_creating" : "jugglegame.chat_start")}
        </button>
      </div>
    );
  }

  return (
    <LocalProvider persist={false}>
      <SessionShellConfigProvider>
        <SessionDesktopConfigProvider config={DEFAULT_POLICY}>
          {bindError && (
            <p role="alert" className="border-b border-dls-border px-4 py-2 text-xs text-destructive">{t("jugglegame.chat_bind_failed")}</p>
          )}
          <WorkspaceProvider client={sdk} opencodeBaseUrl={opencodeBaseUrl} selectedWorkspaceRoot={props.workspaceRoot}>
            <ReactSessionRuntime
              workspaceId={props.workspaceId} sessionId={sessionId}
              opencodeBaseUrl={opencodeBaseUrl} juggleworkToken=""
              interactionClient={hostClient}
            />
            <SessionSurface
              hostKind="file" visible={props.visible} client={hostClient}
              workspaceId={props.workspaceId} workspaceRoot={props.workspaceRoot} sessionId={sessionId}
              isControlTarget={false} opencodeBaseUrl={opencodeBaseUrl} juggleworkToken="" developerMode={false}
              modelLabel={selectedInfo?.name ?? model?.modelID ?? t("session.default_model")}
              onModelClick={() => setPickerOpen(true)}
              modelPickerOpen={pickerOpen} onModelPickerOpenChange={setPickerOpen}
              selectedModel={model ?? { providerID: "", modelID: "" }} modelUnavailable={unavailable}
              taskSubmissionDisabled={!snapshot || providers.isPending || providers.isError || unavailable}
              contextWindowTokens={selectedInfo?.limit.context ?? 0}
              onModelChange={selectModel} onChangeModel={selectModel}
              modelVariant={modelVariantValue} modelVariantLabel={modelVariantLabel}
              modelBehaviorOptions={modelBehaviorOptions} onModelVariantChange={setVariant}
              agentLabel={agent ?? t("session.default_agent")} selectedAgent={agent} onSelectAgent={setAgent}
              listAgents={listAgents} onSendDraft={onSendDraft} onCreateNewSession={noNewSession} onDraftChange={noDraftChange}
              cloudMcpSubmissionState={IDLE_CLOUD_MCP_SUBMISSION_GATE_STATE} onOpenConnect={props.onOpenSession ?? noop}
              attachmentsEnabled={false} attachmentsDisabledReason={t("jugglegame.chat_unavailable")}
              listCommands={emptyCommands} recentFiles={[]} searchFiles={noFiles}
              isRemoteWorkspace={false} isSandboxWorkspace={false}
              providerConnectedCount={getConnectedProviderItems(providers.data).length}
              onOpenSettingsSection={props.onOpenSession ?? noop}
            />
          </WorkspaceProvider>
        </SessionDesktopConfigProvider>
      </SessionShellConfigProvider>
    </LocalProvider>
  );
}
