import { useEffect, useRef, useState } from "react";
import { createDenClient, readDenSettings, type DenOrgLlmProvider } from "@/app/lib/den";
import { managedProviderConfirmationCurrent, useManagedProviderEpoch } from "@/app/lib/managed-provider-scope";
import { isChatSelectableProviderModel } from "@jugglework/types/media-generation";
import type { ModelRef } from "@/app/types";
import { readStoredDefaultModel } from "../kernel/model-config";
import { ModelSelectMenu } from "@/components/model-select-menu";
import { Button } from "@/components/ui/button";
import { useDenAuth } from "../domains/cloud/den-auth-provider";
import { readMainWindowSessionIpc, type MainWindowSessionIpc } from "../domains/session/sync/main-window-session-ipc";
import { useBootState } from "./boot-state";
import { ProductSessionWorkspace } from "./product-workspace-shell";
import { useMainWindowSessionConnection } from "./session-route-runtime-boundary";

type Target = { sessionId: string | null };

function Notice({ message }: { message: string }) {
  return <p className="p-8" role="alert">{message}</p>;
}

export function SignedInSessionWorkspace({ target }: { target: Target }) {
  const { markRouteReady } = useBootState();
  useEffect(markRouteReady, [markRouteReady]);
  const auth = useDenAuth();
  const epoch = useManagedProviderEpoch();
  const [selection] = useState(readMainWindowSessionIpc);
  const settings = readDenSettings();
  const organizationId = settings.activeOrgId?.trim();
  if (selection.kind !== "dual" || typeof selection.bridge.activate !== "function") {
    return <Notice message="当前窗口无法打开会话。" />;
  }
  if (auth.accountBusy || auth.signOutBusy || !managedProviderConfirmationCurrent(epoch)) {
    return <p className="p-8" role="status">正在确认组织…</p>;
  }
  if (auth.status !== "signed_in" || !settings.authToken?.trim() || !organizationId ||
      auth.activeOrganization?.id !== organizationId) {
    return <Notice message="请先登录并在左侧账户菜单中选择当前组织。" />;
  }
  return <ConnectedWorkspace key={epoch} bridge={selection.bridge} target={target} epoch={epoch} organizationId={organizationId} />;
}

type Props = { bridge: MainWindowSessionIpc; target: Target; epoch: number; organizationId: string };

function ConnectedWorkspace(props: Props) {
  const connection = useMainWindowSessionConnection(props.bridge);
  return connection ? <ModelActivation {...props} connection={connection} /> : <Notice message="会话连接已断开，请重新登录。" />;
}

type Choice = ModelRef & { title: string; description: string };
export type SessionModels = {
  options: Choice[];
  selected: ModelRef;
  switching: boolean;
  error: string | null;
  select(model: ModelRef): void;
};

export function modelChoices(providers: DenOrgLlmProvider[]): Choice[] {
  return providers.flatMap(row => row.enabled === false || !row.id.trim() ? [] :
    row.models.filter(model => model.id.trim() && isChatSelectableProviderModel(model.config)).map(model => ({
      providerID: row.id, modelID: model.id, title: model.name || model.id, description: row.name || row.providerId,
    })));
}

const matches = (a: ModelRef, b?: ModelRef | null) => a.providerID === b?.providerID && a.modelID === b.modelID;

function ModelActivation({ bridge, target, epoch, organizationId, connection }: Props & {
  connection: NonNullable<ReturnType<typeof useMainWindowSessionConnection>>;
}) {
  const [options, setOptions] = useState<Choice[]>([]);
  const [selected, setSelected] = useState<ModelRef | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [retry, setRetry] = useState(0);
  const [open, setOpen] = useState(false);
  const pending = useRef(false);
  const signal = connection.binding.hostSignal;
  const valid = () => !signal.aborted && managedProviderConfirmationCurrent(epoch);
  async function select(model: ModelRef) {
    if (pending.current || !valid() || !bridge.activate) return;
    if (selected && matches(selected, model)) {
      setError(null);
      return;
    }
    pending.current = true;
    setSwitching(true);
    setError(null);
    try {
      await bridge.activate({ organizationId, providerRowId: model.providerID, modelId: model.modelID });
      if (valid()) setSelected(model);
    } catch {
      if (valid()) setError(selected ? "未能切换模型，请等待当前任务完成或检查模型权限。" : "无法连接模型，请重试或选择其他模型。");
    } finally {
      pending.current = false;
      if (valid()) setSwitching(false);
    }
  }

  useEffect(() => {
    let current = true;
    async function start() {
      if (!current || !valid()) return;
      const { baseUrl, authToken, activeOrgId } = readDenSettings();
      if (!authToken || activeOrgId !== organizationId) return;
      setError(null);
      try {
        const den = createDenClient({ baseUrl, token: authToken });
        const [providers, last] = await Promise.all([
          den.listOrgLlmProviders(organizationId),
          bridge.preferredModel?.(organizationId).catch(() => null),
        ]);
        if (!current || !valid()) return;
        const choices = modelChoices(providers);
        setOptions(choices);
        const stored = readStoredDefaultModel();
        const initial = choices.find(c => matches(c, last)) ?? choices.find(c => matches(c, stored)) ?? choices[0];
        if (!initial) { setError("当前组织没有可用的对话模型。"); return; }
        await select(initial);
      } catch {
        if (current && valid()) setError("无法获取组织模型，请检查网络后重试。");
      }
    }
    queueMicrotask(() => void start());
    return () => { current = false; };
  }, [organizationId, epoch, signal, retry, bridge]);

  const startup = selected ? null : !error ? <p role="status" className="p-6 text-sm text-dls-secondary">正在加载会话…</p> :
    <div className="flex h-full flex-col items-center justify-center gap-3 text-sm">
      <p role="alert">{error}</p>
      <div className="flex items-center gap-2">
        {!!options.length && <ModelSelectMenu open={open} onOpenChange={setOpen} modelOptions={options}
          value={{ providerID: "", modelID: "" }} onChange={select} disabled={switching} />}
        <Button variant="outline" disabled={switching} onClick={() => setRetry(value => value + 1)}>重试</Button>
      </div>
    </div>;
  return <ProductSessionWorkspace connection={connection} target={target} startup={startup}
    models={selected ? { selected, options, switching, error, select } : undefined} />;
}
