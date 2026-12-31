/** @jsxImportSource react */
import * as React from "react";
import { createPortal } from "react-dom";
import { SessionReadiness } from "../domains/session/chat/session-heading";
import { useDenAuth } from "../domains/cloud/den-auth-provider";
import { useSessionMcpMaintenance } from "../domains/connections/use-session-mcp-maintenance";
import { resolveJuggleWorkConnectStatus } from "../domains/connections/jugglework-connect-status";

import { createClient, unwrap } from "@/app/lib/opencode";
import type { JuggleWorkServerClient, JuggleWorkSessionSnapshot } from "@/app/lib/jugglework-server";
import { listCommands } from "@/app/lib/opencode-session";
import { useNavigate } from "react-router-dom";
import { setSessionModelChoice, setSessionVariantChoice, useSessionModelChoices } from "../kernel/session-model-store";
import { getReactQueryClient } from "../infra/query-client";
import { generationDraftAvailableInCache, mediaModelQueryScope } from "../domains/connections/media-model-queries";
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
import { useCloudMcpSubmitReadiness } from "../domains/connections/use-cloud-mcp-submit-readiness";
import { ReactSessionRuntime } from "../domains/session/sync/runtime-sync";
import { createSessionDraftSender } from "../domains/session/sync/session-draft-sender";
import { snapshotKey } from "../domains/session/sync/session-sync";
import { SessionSurface } from "../domains/session/surface/session-surface";
import { useModelBehavior } from "../domains/session/surface/use-model-behavior";
import { WorkspaceProvider } from "./workspace-provider";
import { juggleGameChatContext, type JuggleGameChatProject } from "./juggleGameHandoff";

export type { JuggleGameChatProject } from "./juggleGameHandoff";

const noDraftChange = () => {};
const noNewSession = async () => null;
const button = "inline-flex items-center justify-center gap-2 rounded-lg border border-dls-border px-3 py-2 text-sm hover:bg-dls-active disabled:opacity-50";

/** 使用主会话输入框和发送流程，工作区和项目上下文始终来自当前游戏。 */
export function JuggleGameConversation(props: {
  workspaceId: string;
  workspaceRoot: string;
  sessionId?: string;
  project: JuggleGameChatProject | undefined;
  visible: boolean;
  autoStart?: boolean;
  statusTarget?: HTMLElement | null;
  onBindSession?: (sessionId: string) => Promise<void> | void;
  onSessionUpdated?: (sessionId: string, time: number, title?: string) => void;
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
    () => (opencodeBaseUrl && props.workspaceRoot ? createClient(opencodeBaseUrl, props.workspaceRoot, { mode: "jugglework", token: endpoint?.token }) : null),
    [opencodeBaseUrl, props.workspaceRoot, endpoint?.token],
  );
  const providers = useProviderListQuery({ client: sdk ?? null, baseUrl: opencodeBaseUrl, directory: props.workspaceRoot });
  const authState = useDenAuth();
  const maintenance = useSessionMcpMaintenance({ cloudSignedIn: authState.isSignedIn, client: hostClient,
    workspaceId: props.workspaceId, opencodeClient: sdk, directory: props.workspaceRoot, engineReloadBusy: false });
  const connect = resolveJuggleWorkConnectStatus(authState.isSignedIn, maintenance);
  const [created, setCreated] = React.useState<string>();
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState("");
  const [bindError, setBindError] = React.useState("");
  const [missing, setMissing] = React.useState(false);
  const [verifiedId, setVerifiedId] = React.useState<string>();
  const sessionId = created ?? (verifiedId === props.sessionId ? verifiedId : undefined);
  const snapshot = useQueryCacheState<JuggleWorkSessionSnapshot | null>(snapshotKey(props.workspaceId, sessionId ?? ""), null);
  const updated = snapshot?.session.time.updated;
  React.useEffect(() => {
    if (sessionId && updated) props.onSessionUpdated?.(sessionId, updated, snapshot?.session.title);
  }, [sessionId, updated, snapshot?.session.title, props.onSessionUpdated]);
  const navigate = useNavigate();
  const choices = useSessionModelChoices(props.workspaceId);
  const choice = sessionId ? choices[sessionId] : undefined;
  const [agent, setAgent] = React.useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const lastUser = snapshot?.messages.findLast(message => message.info.role === "user")?.info;
  const historyModel = lastUser?.role === "user" ? lastUser.model : null;
  const preferred = choice?.model ?? (historyModel ? { providerID: historyModel.providerID, modelID: historyModel.modelID } : null);
  const model = resolveConnectedProviderModel(providers.data, preferred);
  const providerModel = React.useMemo(() => model ? { provider: model.providerID, model: model.modelID } : undefined, [model?.providerID, model?.modelID]);
  const cloud = useCloudMcpSubmitReadiness({ cloudAuthStatus: authState.status, client: hostClient, workspaceId: props.workspaceId, providerModel });
  const { modelVariantValue, modelVariantLabel, modelBehaviorOptions } = useModelBehavior({
    providerList: providers.data, defaultModel: model,
    modelVariant: choice ? choice.variant ?? null : historyModel?.variant ?? null,
  });
  const selectModel = React.useCallback((next: ModelRef) => {
    if (sessionId) setSessionModelChoice(props.workspaceId, sessionId, next);
  }, [props.workspaceId, sessionId]);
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

  const attempted = React.useRef(false);
  React.useEffect(() => {
    if (!props.autoStart || attempted.current || !sdk || !hostClient || props.sessionId || created) return;
    attempted.current = true;
    void startSession();
  }, [props.autoStart, sdk, hostClient, props.sessionId, created, startSession]);

  // A bound conversation may be gone (deleted, another machine, cleared history).
  React.useEffect(() => {
    if (!sdk || !props.sessionId) { setMissing(false); return; }
    let live = true;
    void Promise.resolve(sdk.session.get({ sessionID: props.sessionId }))
      .then(result => unwrap(result))
      .then(session => {
        const normalize = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");
        if (session.id !== props.sessionId || normalize(session.directory) !== normalize(props.workspaceRoot)) {
          throw new Error(t("jugglegame.chat_missing"));
        }
        if (live) { setVerifiedId(session.id); setMissing(false); setBindError(""); }
      })
      .catch(() => { if (live) setMissing(true); });
    return () => { live = false; };
  }, [sdk, props.sessionId, props.workspaceRoot]);

  const onSendDraft = React.useMemo(() => !sdk || !hostClient || !sessionId
    ? () => Promise.reject(new Error(t("jugglegame.chat_unavailable")))
    : createSessionDraftSender({
      sessionId, workspaceId: props.workspaceId, workspaceRoot: props.workspaceRoot,
      client: sdk, host: hostClient, endpoint, hostKind: "main", workspaceType: "local",
      agent, systemContext: context,
      canSubmit: () => mounted.current && Boolean(current.current.model) && !current.current.unavailable,
      prepare: async () => ({ model: current.current.model, variant: modelVariantValue }),
      cloudSubmit: cloud.submit,
      captureContext: target => ({
        isCurrent: () => mounted.current && target === sessionId && current.current.model?.modelID === model?.modelID && current.current.model?.providerID === model?.providerID,
        validateGeneration: draft => (!draft.imageGeneration && !draft.videoGeneration) || generationDraftAvailableInCache(getReactQueryClient(), mediaModelQueryScope({
          endpoint: hostClient.baseUrl, workspaceId: props.workspaceId, workspaceRoot: props.workspaceRoot,
        }), draft),
      }),
    }), [sdk, hostClient, endpoint, cloud.submit, sessionId, props.workspaceId, props.workspaceRoot, agent, context, modelVariantValue, model]);

  const commands = React.useCallback(async () => sdk ? listCommands(sdk, props.workspaceRoot) : [], [sdk, props.workspaceRoot]);
  const searchFiles = React.useCallback(async (query: string) => {
    if (!sdk || !query.trim()) return [];
    return unwrap(await sdk.find.files({ query: query.trim(), directory: props.workspaceRoot, dirs: "true", limit: 50 }));
  }, [sdk, props.workspaceRoot]);

  const listAgents = React.useCallback(async () => sdk
    ? unwrap(await sdk.app.agents()).filter(item => !item.hidden && item.mode !== "subagent")
    : [], [sdk]);
  const selectedInfo = model ? providers.data?.all.find(provider => provider.id === model.providerID)?.models[model.modelID] : undefined;

  if (!sdk || !hostClient || (props.sessionId && !sessionId && !missing)) {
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
    <>
      {props.statusTarget && createPortal(<SessionReadiness
        task={providers.isError ? "unavailable" : providers.isPending ? "pending" : "ready"}
        connect={connect?.state === "ready" ? "ready" : connect?.state === "checking" || authState.status === "checking" ? "pending" : "unavailable"}
        connectLabel={connect?.label ?? (authState.status === "checking" ? "Checking" : "Not ready")} />, props.statusTarget)}
          {bindError && (
            <p role="alert" className="border-b border-dls-border px-4 py-2 text-xs text-destructive">{t("jugglegame.chat_bind_failed")}</p>
          )}
          <WorkspaceProvider client={sdk} opencodeBaseUrl={opencodeBaseUrl} selectedWorkspaceRoot={props.workspaceRoot}>
            <ReactSessionRuntime
              workspaceId={props.workspaceId} sessionId={sessionId}
              opencodeBaseUrl={opencodeBaseUrl} juggleworkToken={endpoint?.token ?? ""}
              interactionClient={hostClient}
            />
            <SessionSurface
              hostKind="main" visible={props.visible} client={hostClient}
              workspaceId={props.workspaceId} workspaceRoot={props.workspaceRoot} sessionId={sessionId}
              isControlTarget={props.visible} opencodeBaseUrl={opencodeBaseUrl} juggleworkToken={endpoint?.token ?? ""} developerMode={false}
              modelLabel={selectedInfo?.name ?? model?.modelID ?? t("session.default_model")}
              onModelClick={() => setPickerOpen(true)}
              modelPickerOpen={pickerOpen} onModelPickerOpenChange={setPickerOpen}
              selectedModel={model ?? { providerID: "", modelID: "" }} modelUnavailable={unavailable}
              taskSubmissionDisabled={!snapshot || providers.isPending || providers.isError || unavailable}
              contextWindowTokens={selectedInfo?.limit.context ?? 0}
              onModelChange={selectModel} onChangeModel={selectModel}
              modelVariant={modelVariantValue} modelVariantLabel={modelVariantLabel}
              modelBehaviorOptions={modelBehaviorOptions} onModelVariantChange={value => setSessionVariantChoice(props.workspaceId, sessionId, value)}
              agentLabel={agent ?? t("session.default_agent")} selectedAgent={agent} onSelectAgent={setAgent}
              listAgents={listAgents} onSendDraft={onSendDraft} onCreateNewSession={noNewSession} onDraftChange={noDraftChange}
              cloudMcpSubmissionState={cloud.state} onOpenConnect={() => navigate("/settings/connect")}
              attachmentsEnabled={true} attachmentsDisabledReason={null}
              listCommands={commands} recentFiles={[]} searchFiles={searchFiles}
              isRemoteWorkspace={false} isSandboxWorkspace={false}
              computerUseKind="project"
              providerConnectedCount={getConnectedProviderItems(providers.data).length}
              onOpenSettingsSection={section => navigate(section === "providers" ? "/settings/ai" : section === "mcps" ? "/settings/extensions/mcp" : section === "skills" ? "/settings/extensions/skills" : section === "plugins" ? "/settings/extensions/plugins" : "/settings/preferences")}
            />
          </WorkspaceProvider>
    </>
  );
}
