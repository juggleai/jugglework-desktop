import { useEffect, useState } from "react";

type SessionScope = { workspaceId: string; sessionId: string };
export type HyperFramesProof = { projectId: string; revision: number; proofId: string; sha256: string; previewUrl: string };
type HyperFramesSaveResult = { saved: boolean; sha256?: string };

export interface HyperFramesSessionBridge {
  hyperframesCanaryReadiness(): Promise<{ ready: false } | (SessionScope & { ready: true; mode: "local-packaged-canary" | "local-dev-canary"; projectType?: "hyperframes" | null })>;
  hyperframesSession(args: SessionScope & { action: "create" }): Promise<{ projectType: "hyperframes" }>;
  hyperframesSession(args: SessionScope & { action: "restore" }): Promise<HyperFramesProof>;
  hyperframesSession(args: SessionScope & { action: "save"; proofId: string; sha256: string }): Promise<HyperFramesSaveResult>;
}

export function getHyperFramesSessionBridge(): HyperFramesSessionBridge | null {
  if (typeof window === "undefined") return null;
  // The main preload explicitly enables this local test capability. A method alone is not opt-in.
  const bridge = window.__JUGGLEWORK_ELECTRON__ as (typeof window.__JUGGLEWORK_ELECTRON__ & Partial<HyperFramesSessionBridge>);
  return typeof bridge?.hyperframesCanaryReadiness === "function" && typeof bridge.hyperframesSession === "function"
    ? bridge as HyperFramesSessionBridge
    : null;
}

export function useHyperFramesCanaryReady(bridge: HyperFramesSessionBridge | null, scope: SessionScope | null) {
  const workspaceId = scope?.workspaceId;
  const sessionId = scope?.sessionId;
  const [ready, setReady] = useState<(SessionScope & { bridge: HyperFramesSessionBridge; canCreate: boolean; hasProject: boolean }) | null>(null);
  const [refreshCount, setRefreshCount] = useState(0);
  useEffect(() => {
    setReady(null);
    if (!bridge || !workspaceId || !sessionId) return;
    let current = true;
    void Promise.resolve().then(async () => {
      if (!current) return;
      try {
        const result = await bridge.hyperframesCanaryReadiness();
        if (current && result?.ready === true && (result.mode === "local-packaged-canary" || result.mode === "local-dev-canary") &&
          result.workspaceId === workspaceId && result.sessionId === sessionId) setReady({ bridge, workspaceId, sessionId,
            canCreate: result.mode === "local-dev-canary" && result.projectType !== undefined,
            hasProject: result.projectType === undefined || result.projectType === "hyperframes" });
      } catch { /* The test entry stays hidden. */ }
    });
    return () => { current = false; };
  }, [bridge, workspaceId, sessionId, refreshCount]);
  return { readiness: ready?.bridge === bridge && ready?.workspaceId === workspaceId && ready?.sessionId === sessionId ? ready : null,
    refresh: () => setRefreshCount(count => count + 1) };
}

export function resolveHyperFramesSessionScope(input: {
  workspace?: { id: string; workspaceType?: string };
  runtimeWorkspaceId: string | null;
  sessionId: string | null;
  workspaceSessions?: ReadonlyArray<{ id: string }>;
  embedded?: boolean;
  isRemoteWorkspace?: boolean;
}): SessionScope | null {
  const { workspace, runtimeWorkspaceId, sessionId, workspaceSessions, embedded, isRemoteWorkspace } = input;
  if (embedded || isRemoteWorkspace || !runtimeWorkspaceId || workspace?.workspaceType !== "local" ||
    workspace.id !== runtimeWorkspaceId || !sessionId || !workspaceSessions?.some(session => session.id === sessionId)) return null;
  return { workspaceId: runtimeWorkspaceId, sessionId };
}

export function isHyperFramesProof(value: HyperFramesProof | null | undefined): value is HyperFramesProof {
  if (!value || typeof value.projectId !== "string" || !value.projectId.trim() ||
    !Number.isSafeInteger(value.revision) || value.revision < 1 ||
    typeof value.proofId !== "string" || !value.proofId.trim() ||
    typeof value.sha256 !== "string" || !/^[\da-f]{64}$/i.test(value.sha256) ||
    typeof value.previewUrl !== "string") return false;
  return /^[a-z\d-]+$/i.test(value.proofId) && value.previewUrl === `jugglework-hyperframes-canary://preview/${value.proofId}.mp4`;
}
