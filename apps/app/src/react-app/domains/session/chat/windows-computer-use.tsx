import { useEffect, useState } from "react";
import type { WorkspaceInfo } from "@/app/lib/desktop-types";
import { useDesktopRestriction } from "../../cloud/desktop-config-provider";
import { useSessionSurfaceVisible } from "../session-surface-visibility";
import { ComputerUseCard, type Scope } from "./computer-use-card";

export function computerUseChatKind(workspace: WorkspaceInfo | null, embedded?: boolean) {
  if (embedded || !workspace || workspace.workspaceType !== "local" || workspace.fileAssistantManaged ||
      workspace.automationManaged || workspace.sandboxRunId?.trim() || workspace.sandboxContainerName?.trim() ||
      (workspace.sandboxBackend && workspace.sandboxBackend !== "none")) return null;
  return workspace.hidden || !workspace.path?.trim() ? "desktop" : "project";
}

type ChatProps = Scope & {
  kind: ReturnType<typeof computerUseChatKind>;
  focused: boolean;
  visible?: boolean;
  isRemoteWorkspace: boolean;
  isSandboxWorkspace: boolean;
};

export function SessionComputerUse(props: ChatProps) {
  if (!props.kind || !props.focused || props.visible === false || props.isRemoteWorkspace || props.isSandboxWorkspace) return null;
  const { workspaceId, sessionId } = props;
  return props.kind === "desktop"
    ? <DesktopChatComputerUse key={JSON.stringify([workspaceId, sessionId])} />
    : <WindowsComputerUse workspaceId={workspaceId} sessionId={sessionId} />;
}

export function DesktopChatComputerUse() {
  const [mountId] = useState(() => globalThis.crypto?.randomUUID?.());
  return mountId ? <WindowsComputerUse workspaceId="@desktop" sessionId={`local:${mountId}`} /> : null;
}

export function WindowsComputerUse({ workspaceId, sessionId }: Scope) {
  const visible = useSessionSurfaceVisible();
  const blocked = useDesktopRestriction("allowBuiltInExtensions");
  const desktop = typeof window !== "undefined" ? window.__JUGGLEWORK_ELECTRON__ : undefined;
  const [disabled,setDisabled]=useState(false);
  const [version,refresh]=useState(0);
  useEffect(()=>{
    if(desktop?.meta?.platform!=='windows')return;
    const change=(event:Event)=>{setDisabled((event as CustomEvent).detail===false);refresh(i=>i+1);};
    window.addEventListener?.('jugglework:computer-use-changed',change);
    return ()=>window.removeEventListener?.('jugglework:computer-use-changed',change);
  },[desktop]);
  if (disabled || !visible || blocked || !workspaceId?.trim() || !sessionId?.trim() ||
      desktop?.meta?.platform !== "windows" || !desktop.invokeDesktop) return null;
  return <ComputerUseCard key={JSON.stringify([workspaceId, sessionId,version])} workspaceId={workspaceId} sessionId={sessionId} />;
}
