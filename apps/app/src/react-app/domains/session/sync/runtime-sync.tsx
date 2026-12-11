/** @jsxImportSource react */
import { useEffect, useMemo, useRef } from "react";
import type { Session, SessionStatus } from "@opencode-ai/sdk/v2/client";

import type { JuggleWorkServerClient } from "@/app/lib/jugglework-server";
import { ensureWorkspaceSessionSync, trackWorkspaceSessionsSync, trackWorkspaceSessionSync } from "./session-sync";
import { seedWorkspaceSessionAncestry } from "./workspace-interactions";
import type { ProductSnapshotSelection } from "./product-snapshot-sync";

type RuntimeScope = {
  workspaceId: string;
  sessionId: string | null;
  activeSessionIds?: string[];
  onSessionUpdated?: (update: { sessionId: string; info: Record<string, unknown> }) => void;
  onSessionStatus?: (update: { sessionId: string; status: SessionStatus }) => void;
};

type LegacyRuntimeProps = RuntimeScope & {
  productSync?: never;
  opencodeBaseUrl: string;
  juggleworkToken: string;
  interactionClient: JuggleWorkServerClient;
  sessions?: Array<Pick<Session, "id" | "parentID">>;
  onSessionCreated?: (session: Session) => void;
  onSessionDeleted?: (sessionId: string) => void;
};

type ProductRuntimeProps = RuntimeScope & {
  productSync: ProductSnapshotSelection;
  opencodeBaseUrl?: never;
  juggleworkToken?: never;
  interactionClient?: never;
  onReconnect?: () => void;
};

export function ReactSessionRuntime(props: LegacyRuntimeProps | ProductRuntimeProps) {
  return props.productSync ? <ProductSessionRuntime {...props} /> : <LegacySessionRuntime {...props} />;
}

function LegacySessionRuntime(props: LegacyRuntimeProps) {
  useEffect(() => {
    seedWorkspaceSessionAncestry(props.workspaceId, props.sessions ?? []);
  }, [props.sessions, props.workspaceId]);

  useEffect(() => {
    const input = {
      workspaceId: props.workspaceId,
      baseUrl: props.opencodeBaseUrl,
      juggleworkToken: props.juggleworkToken,
      interactionClient: props.interactionClient,
      onSessionCreated: props.onSessionCreated,
      onSessionUpdated: props.onSessionUpdated,
      onSessionDeleted: props.onSessionDeleted,
      onSessionStatus: props.onSessionStatus,
    };
    const releaseWorkspace = ensureWorkspaceSessionSync(input);
    const releaseSessions = trackWorkspaceSessionsSync(input, [props.sessionId, ...(props.activeSessionIds ?? [])]);
    return () => {
      releaseSessions();
      releaseWorkspace();
    };
  }, [props.workspaceId, props.sessionId, props.activeSessionIds, props.opencodeBaseUrl, props.juggleworkToken, props.interactionClient, props.onSessionCreated, props.onSessionUpdated, props.onSessionDeleted, props.onSessionStatus]);

  return null;
}

function ProductSessionRuntime(props: ProductRuntimeProps) {
  const callbacks = useRef(props);
  useEffect(() => { callbacks.current = props; }, [props]);
  const { productClient, hostSignal, snapshotPolling } = props.productSync;
  const input = useMemo(() => ({
    transport: "product-snapshot" as const,
    productClient, hostSignal, snapshotPolling,
    workspaceId: props.workspaceId,
    onSessionUpdated: (update: Parameters<NonNullable<RuntimeScope["onSessionUpdated"]>>[0]) => callbacks.current.onSessionUpdated?.(update),
    onSessionStatus: (update: Parameters<NonNullable<RuntimeScope["onSessionStatus"]>>[0]) => callbacks.current.onSessionStatus?.(update),
    onReconnect: () => callbacks.current.onReconnect?.(),
  }), [productClient, hostSignal, snapshotPolling, props.workspaceId]);

  // Changing the visible session must not recreate the workspace poller or
  // overlap its capability check with an in-flight snapshot.
  const trackedRefs = useRef(new Map<string, () => void>());
  useEffect(() => {
    const tracked = trackedRefs.current;
    const releaseWorkspace = ensureWorkspaceSessionSync(input);
    return () => {
      for (const release of tracked.values()) release();
      tracked.clear();
      releaseWorkspace();
    };
  }, [input]);
  useEffect(() => {
    const tracked = trackedRefs.current;
    const ids = new Set([props.sessionId, ...(props.activeSessionIds ?? [])].flatMap((id) => id?.trim() || []));
    for (const [id, release] of tracked) {
      if (!ids.has(id)) {
        release();
        tracked.delete(id);
      }
    }
    for (const id of ids) if (!tracked.has(id)) tracked.set(id, trackWorkspaceSessionSync(input, id));
  }, [input, props.sessionId, props.activeSessionIds]);

  return null;
}
