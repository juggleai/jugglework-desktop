import { useEffect, useRef, useState } from "react";
import { createDenClient, readDenSettings, type DenOrgLlmProvider } from "@/app/lib/den";
import { managedProviderConfirmationCurrent, useManagedProviderEpoch } from "@/app/lib/managed-provider-scope";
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
    return <Notice message="当前窗口无法激活 V2 工作区。" />;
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
  return connection ? <ModelActivation {...props} connection={connection} /> : <Notice message="V2 连接不可用。" />;
}

type Choice = { providerRowId: string; modelId: string; label: string };

export function modelChoices(providers: DenOrgLlmProvider[]): Choice[] {
  return providers.flatMap(row => row.enabled === false || !row.id.trim() ? [] :
    row.models.filter(model => model.id.trim()).map(model => ({
      providerRowId: row.id, modelId: model.id, label: `${row.name} / ${model.name} (${model.id})`,
    })));
}

function ModelActivation({ bridge, target, epoch, organizationId, connection }: Props & {
  connection: NonNullable<ReturnType<typeof useMainWindowSessionConnection>>;
}) {
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [index, setIndex] = useState("");
  const [phase, setPhase] = useState<"idle" | "busy" | "failed" | "ready">("idle");
  const pending = useRef(false);
  const signal = connection.binding.hostSignal;
  useEffect(() => {
    let current = true;
    const { baseUrl, authToken, activeOrgId } = readDenSettings();
    if (!authToken || activeOrgId !== organizationId || !managedProviderConfirmationCurrent(epoch)) return;
    const den = createDenClient({ baseUrl, token: authToken });
    void den.listOrgLlmProviders(organizationId).then(modelChoices).then(items => {
      if (current && !signal.aborted && managedProviderConfirmationCurrent(epoch)) setChoices(items);
    }).catch(() => { if (current) setPhase("failed"); });
    return () => { current = false; };
  }, [organizationId, epoch, signal]);

  async function activate() {
    const choice = index && choices?.[Number(index)];
    if (!choice || !bridge.activate || pending.current || signal.aborted || !managedProviderConfirmationCurrent(epoch)) return;
    pending.current = true;
    setPhase("busy");
    try {
      await bridge.activate({ organizationId, providerRowId: choice.providerRowId, modelId: choice.modelId });
      if (!signal.aborted && managedProviderConfirmationCurrent(epoch)) setPhase("ready");
    } catch {
      if (!signal.aborted) setPhase("failed");
    } finally {
      pending.current = false;
    }
  }

  if (phase === "ready") return <ProductSessionWorkspace connection={connection} target={target} />;
  return <div className="flex flex-col items-start gap-4 p-10">
    <h1>V2 · {organizationId}</h1>
    <p className="text-sm text-dls-secondary">会话保存在本机，按账号、组织、服务商和模型隔离。重新登录后选择相同模型即可查看。</p>
    {phase === "failed" && <p role="alert">无法加载模型或激活工作区，请确认组织和模型权限。</p>}
    {choices ? choices.length ? <>
      <select aria-label="选择组织模型" value={index} disabled={phase === "busy"} onChange={event => setIndex(event.target.value)}>
        <option value="">请选择模型</option>
        {choices.map(({ label }, i) => <option key={i} value={i}>{label}</option>)}
      </select>
      <Button disabled={!index || phase === "busy"} onClick={() => void activate()}>激活 V2 工作区</Button>
    </> : <p>当前组织没有可用模型。</p> : phase !== "failed" && <p>正在加载组织模型…</p>}
  </div>;
}
