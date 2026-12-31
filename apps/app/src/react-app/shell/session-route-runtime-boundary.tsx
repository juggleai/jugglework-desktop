import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { connectMainWindowSessionIpc, readMainWindowSessionIpc, type MainWindowSessionIpc } from "../domains/session/sync/main-window-session-ipc";
import { isProductSessionId, MAIN_WINDOW_SESSION_WORKSPACE_ID } from "../domains/session/sync/product-session-ipc";
import { ReactSessionRuntime } from "../domains/session/sync/runtime-sync";
import { createSessionDraftSender } from "../domains/session/sync/session-draft-sender";

type Connection = ReturnType<typeof connectMainWindowSessionIpc>;
export type ProductSessionRouteScope = {
  workspaceId: string;
  sessionId: string;
  cloudAction?: Connection["cloudAction"];
  olderMessages?: Connection["olderMessages"];
  stopSessionRun?: Connection["stopSessionRun"];
  onSendDraft: ReturnType<typeof createSessionDraftSender>;
};

/** Supplied by a host that has resolved the active workspace and owns an
 * IPC-safe session surface. Ancestors must already exclude legacy coordinators. */
export type ProductSessionRouteHost = {
  activeWorkspace: { id: string; workspaceType: "local" | "remote" } | null;
  renderSession: (scope: ProductSessionRouteScope) => ReactNode;
};

export function SessionRouteRuntimeBoundary({ routeWorkspaceId, routeSessionId, productSession, renderLegacy }: {
  routeWorkspaceId?: string;
  routeSessionId?: string | null;
  productSession?: ProductSessionRouteHost;
  renderLegacy: () => ReactNode;
}) {
  // Preload capabilities are fixed for this document. Never reselect transport
  // after a failed call, a revocation, or a route change.
  const [selection] = useState(readMainWindowSessionIpc);
  if (!productSession && (selection.kind === "legacy" ||
    ((selection.kind === "dual" || selection.kind === "dual-blocked") && routeWorkspaceId !== MAIN_WINDOW_SESSION_WORKSPACE_ID))) return renderLegacy();
  if (selection.kind !== "product" || !productSession) return null;

  const { activeWorkspace, renderSession } = productSession;
  const workspaceId = MAIN_WINDOW_SESSION_WORKSPACE_ID;
  const sessionId = activeWorkspace?.workspaceType === "local" && activeWorkspace.id === workspaceId &&
    routeWorkspaceId === workspaceId && isProductSessionId(routeSessionId)
    ? routeSessionId : null;
  return <ProductSessionRoute bridge={selection.bridge} sessionId={sessionId} renderSession={renderSession} />;
}

function ProductSessionRoute({ bridge, sessionId, renderSession }: {
  bridge: MainWindowSessionIpc;
  sessionId: string | null;
  renderSession: ProductSessionRouteHost["renderSession"];
}) {
  const connection = useMainWindowSessionConnection(bridge);
  return connection && <BoundProductSessionRoute connection={connection} sessionId={sessionId} renderSession={renderSession} />;
}

/** Own one preload subscription for the whole candidate workspace shell. */
export function useMainWindowSessionConnection(bridge: MainWindowSessionIpc) {
  const [connection, setConnection] = useState<Connection | null>(null);
  useLayoutEffect(() => {
    const next = connectMainWindowSessionIpc(bridge);
    const { hostSignal } = next.binding;
    const revoked = () => {
      setConnection(null);
      next.dispose();
    };
    if (!hostSignal.aborted) hostSignal.addEventListener("abort", revoked, { once: true });
    if (hostSignal.aborted) {
      next.dispose();
      setConnection(null);
    } else setConnection(next);
    return () => {
      hostSignal.removeEventListener("abort", revoked);
      next.dispose();
    };
  }, [bridge]);
  return connection;
}

export function BoundProductSessionRoute({ connection, sessionId, renderSession }: {
  connection: Connection;
  sessionId: string | null;
  renderSession: ProductSessionRouteHost["renderSession"];
}) {
  const { binding, productSubmission } = connection;
  const committed = useRef<object | null>(null);
  const scope = useMemo(() => {
    if (!sessionId) return null;
    const identity = {};
    const isCurrent = () => committed.current === identity && !binding.hostSignal.aborted;
    return {
      identity, sessionId, workspaceId: binding.workspaceId,
      onSendDraft: createSessionDraftSender({
        sessionId, productSubmission, canSubmit: isCurrent,
        captureContext: (target) => ({ isCurrent: () => target === sessionId && isCurrent() }),
      }),
    };
  }, [binding, productSubmission, sessionId]);
  useLayoutEffect(() => {
    committed.current = scope?.identity ?? null;
    return () => { committed.current = null; };
  }, [scope]);

  return <>
    <ReactSessionRuntime workspaceId={binding.workspaceId} sessionId={sessionId} productSync={binding} />
    {scope && renderSession({ sessionId: scope.sessionId, workspaceId: scope.workspaceId, onSendDraft: scope.onSendDraft, stopSessionRun: connection.stopSessionRun, olderMessages: connection.olderMessages, cloudAction: connection.cloudAction })}
  </>;
}
