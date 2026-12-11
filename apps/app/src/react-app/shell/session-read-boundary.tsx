import { useLayoutEffect, useState, type ReactNode } from "react";
import { juggleworkServerInfo } from "@/app/lib/desktop";
import {
  createJuggleWorkServerClient,
  isLoopbackJuggleWorkServerUrl,
  JuggleWorkServerError,
  type JuggleWorkServerClient,
  type JuggleWorkSessionSnapshot,
} from "@/app/lib/jugglework-server";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { applyRawMessageRevertCursor, SESSION_HISTORY_PAGE_SIZE } from "../domains/session/sync/session-history";

type SessionReader = Pick<JuggleWorkServerClient, "getSessionSnapshot">;
type Discovery = { status: "checking" } | { status: "legacy" } | { status: "blocked" } | { status: "candidate"; client: SessionReader };

function isPathId(id: string) {
  return !!id && id === id.trim() && id !== "." && id !== "..";
}

async function discoverLocalSessionReader(workspaceId: string, signal: AbortSignal): Promise<Discovery> {
  // Read the live desktop bridge directly. Connection settings, URL params,
  // and remote workspace records cannot supply the origin or credentials.
  const info = await juggleworkServerInfo();
  signal.throwIfAborted();
  const token = info.clientToken?.trim() || info.ownerToken?.trim();
  if (info.running !== true || !info.baseUrl || !token || !isLoopbackJuggleWorkServerUrl(info.baseUrl)) {
    return { status: "blocked" };
  }
  const url = new URL(info.baseUrl);
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.pathname !== "/" || url.username || url.password || url.search || url.hash) {
    return { status: "blocked" };
  }
  const client = createJuggleWorkServerClient({ baseUrl: url.origin, token });
  const capability = await client.getSessionReadCapabilities(workspaceId, signal);
  return capability ? { status: "candidate", client } : { status: "legacy" };
}

// The retained main-window route can hide without unmounting. Its host must
// pass that visibility here, in addition to changing the selected target.
function abortOnPageHide(controller: AbortController) {
  if (typeof window === "undefined") return () => {};
  const close = () => controller.abort();
  window.addEventListener("pagehide", close);
  return () => window.removeEventListener("pagehide", close);
}

/** Mount above the legacy session tree, before any workspace activation, SDK
 * or mutation effects. Only invoke legacy() if the boundary selects v1.
 * `workspace` is the host's resolved workspace record, not route metadata.
 * The host must also keep candidate workspaces out of background legacy work.
 * Remount on host connection changes (e.g. with a host epoch key).
 */
type SessionReadProps = {
  workspace: { id: string; workspaceType: "local" | "remote" };
  sessionId: string | null;
  visible?: boolean;
} & ({ legacy: () => ReactNode; readOnly?: never } | {
  legacy?: never;
  readOnly: { discover: (signal: AbortSignal) => Promise<SessionReader> };
});

export function SessionReadBoundary({ workspace, sessionId, visible = true, legacy, readOnly }: SessionReadProps) {
  if (readOnly) return <LocalSessionReadBoundary key={workspace.id} workspaceId={workspace.id}
    sessionId={sessionId} visible={visible} readOnly={readOnly} />;
  if (!isDesktopRuntime() || workspace.workspaceType !== "local" || workspace.id.startsWith("rem_")) return legacy();
  return <LocalSessionReadBoundary key={workspace.id} workspaceId={workspace.id} sessionId={sessionId} visible={visible} legacy={legacy} />;
}

function LocalSessionReadBoundary({ workspaceId, sessionId, visible, legacy, readOnly }: {
  workspaceId: string; sessionId: string | null; visible: boolean;
  legacy?: SessionReadProps["legacy"]; readOnly?: SessionReadProps["readOnly"];
}) {
  const [discovery, setDiscovery] = useState<Discovery>({ status: "checking" });
  const checking = discovery.status === "checking";
  useLayoutEffect(() => {
    if (!visible || !checking) return;
    const controller = new AbortController();
    const unsubscribe = abortOnPageHide(controller);
    if (!isPathId(workspaceId)) setDiscovery({ status: "blocked" });
    else void (readOnly
      ? readOnly.discover(controller.signal).then((client): Discovery => ({ status: "candidate", client }))
      : discoverLocalSessionReader(workspaceId, controller.signal)).then((result) => {
      if (!controller.signal.aborted) setDiscovery(result);
    }).catch(() => {
      if (!controller.signal.aborted) setDiscovery({ status: "blocked" });
    });
    return () => { unsubscribe(); controller.abort(); };
  }, [checking, visible, workspaceId, sessionId, readOnly]);

  if (discovery.status === "legacy" && !readOnly && legacy) return legacy();
  if (!visible) return null;
  if (discovery.status === "blocked" || discovery.status === "legacy") return <section>
    <p role="alert">Could not verify the local session read mode.</p>
    <button type="button" onClick={() => setDiscovery({ status: "checking" })}>Retry</button>
  </section>;
  if (discovery.status === "checking") return <p role="status">Checking local session access…</p>;
  if (!sessionId || !isPathId(sessionId)) return <p>This workspace is read-only. {readOnly ? "No session was supplied by the host." : "Select an existing session."}</p>;
  return <CandidateSessionSnapshot key={sessionId} client={discovery.client} workspaceId={workspaceId} sessionId={sessionId} />;
}

const POLL_MS = 3_000;
const MAX_RETRY_MS = 15_000;

function useCandidateSessionSnapshot(client: SessionReader, workspaceId: string, sessionId: string) {
  const [state, setState] = useState<{ snapshot: JuggleWorkSessionSnapshot | null; failed: boolean }>({ snapshot: null, failed: false });
  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const unsubscribe = abortOnPageHide(controller);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = POLL_MS;
    let stopped = false;
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });

    const poll = async () => {
      if (signal.aborted) return;
      try {
        const { item } = await client.getSessionSnapshot(workspaceId, sessionId, {
          limit: SESSION_HISTORY_PAGE_SIZE, signal, localSessionRead: true,
        });
        if (signal.aborted) return;
        setState({ snapshot: item, failed: false });
        delay = POLL_MS;
      } catch (error) {
        if (signal.aborted) return;
        stopped = error instanceof JuggleWorkServerError && (error.status === 401 || error.status === 403);
        const clear = stopped || (error instanceof JuggleWorkServerError && error.status === 404);
        setState((previous) => ({ snapshot: clear ? null : previous.snapshot, failed: true }));
        delay = Math.min(delay * 2, MAX_RETRY_MS);
      } finally {
        if (!signal.aborted && !stopped) timer = setTimeout(() => void poll(), delay);
      }
    };
    void poll();
    return () => { unsubscribe(); controller.abort(); };
  }, [client, sessionId, workspaceId]);
  return state;
}

function CandidateSessionSnapshot({ client, workspaceId, sessionId }: {
  client: SessionReader; workspaceId: string; sessionId: string;
}) {
  const { snapshot, failed } = useCandidateSessionSnapshot(client, workspaceId, sessionId);
  const messages = snapshot ? applyRawMessageRevertCursor(
    snapshot.messages, snapshot.session.revert?.messageID, snapshot.messagePage?.hasOlder,
  ) : [];
  return <section className="h-full overflow-auto p-4" aria-label="Read-only session">
    <header>
      <h1>{typeof snapshot?.session.title === "string" && snapshot.session.title ? snapshot.session.title : "Session"}</h1>
      <p>Read-only session</p>
      {snapshot && <p role="status">{snapshot.status.type}</p>}
    </header>
    {failed && <p role="alert">Could not refresh the session snapshot.{snapshot && " Showing the last available snapshot."}</p>}
    {!failed && !snapshot && <p role="status">Loading session snapshot…</p>}
    {snapshot?.messagePage?.hasOlder && <p>Showing the most recent messages. Older history is not loaded in this view.</p>}
    <ol>
      {messages.map(({ info, parts }) => <li key={info.id} data-message-id={info.id}>
        <p>{info.role === "user" ? "User" : "Assistant"}</p>
        {parts.map((part) => part.type === "text" && typeof part.text === "string" && !part.ignored
          ? <p className="whitespace-pre-wrap break-words" key={part.id}>{part.text}</p> : null)}
      </li>)}
    </ol>
  </section>;
}
