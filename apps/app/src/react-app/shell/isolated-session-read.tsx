import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { JuggleWorkServerError, validateSessionSnapshot, type JuggleWorkSessionSnapshot } from "@/app/lib/jugglework-server";
import { SessionReadBoundary } from "./session-read-boundary";
import "./isolated-session-read.css";

type Target = { workspaceId: string; sessionId: string | null };
type Reply = { status: number; data: unknown };
type Bridge = {
  target(): Promise<Target>;
  capability(): Promise<Reply>;
  snapshot(): Promise<Reply>;
  ready(): Promise<void>;
  failed(): Promise<void>;
};

const bridge = (window as Window & { __JUGGLEWORK_ISOLATED_SESSION_READ__?: Bridge }).__JUGGLEWORK_ISOLATED_SESSION_READ__;
const root = document.getElementById("root")!;
type Input = { send(text: string): Promise<void> };
const input = (window as Window & { __JUGGLEWORK_ISOLATED_SESSION_INPUT__?: Input }).__JUGGLEWORK_ISOLATED_SESSION_INPUT__;

function SingleInput({ ui }: { ui: Input }) {
  const [text, setText] = useState("");
  const [status, setStatus] = useState("");
  const claimed = useRef(false);
  return <form onSubmit={event => {
    event.preventDefault();
    if (claimed.current || !text.trim()) return;
    claimed.current = true;
    setStatus("Sending…");
    void ui.send(text).then(() => setStatus("Submitted. Check the session below."), () => setStatus("Delivery unconfirmed. The input will not be resent."));
  }}>
    <label>Single session input<textarea maxLength={4096} value={text} disabled={!!status} onChange={e => setText(e.target.value)} /></label>
    <button disabled={!!status || !text.trim()}>Send once</button><p role="status">{status}</p>
  </form>;
}

function fail() {
  root.textContent = "The isolated session view is unavailable.";
  void bridge?.failed().catch(() => {});
}

function Committed({ ui }: { ui: Bridge }) {
  useLayoutEffect(() => { void ui.ready().catch(fail); }, [ui]);
  return null;
}

async function start(ui: Bridge) {
  const target = await ui.target();
  const valid = (id: unknown) => typeof id === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(id);
  if (!valid(target?.workspaceId) || target.workspaceId.startsWith("rem_") || !(target.sessionId === null || valid(target.sessionId))) throw new Error();
  const readOnly = {
    async discover(signal: AbortSignal) {
      signal.throwIfAborted();
      const { status, data } = await ui.capability();
      signal.throwIfAborted();
      if (status !== 200 || (data as { mode?: unknown } | null)?.mode !== "product-snapshot") throw new Error();
      return {
        async getSessionSnapshot(workspaceId: string, sessionId: string, options?: { signal?: AbortSignal }) {
          if (workspaceId !== target.workspaceId || sessionId !== target.sessionId) throw new Error();
          options?.signal?.throwIfAborted();
          const { status, data } = await ui.snapshot();
          options?.signal?.throwIfAborted();
          if (status !== 200) throw new JuggleWorkServerError(status, "snapshot_unavailable", "Snapshot unavailable");
          return validateSessionSnapshot(data as { item: JuggleWorkSessionSnapshot }, sessionId);
        },
      };
    },
  };
  function View() {
    const [available, setAvailable] = useState(false);
    const reader = useMemo(() => ({ async discover(signal: AbortSignal) {
      const client = await readOnly.discover(signal);
      return { async getSessionSnapshot(...args: Parameters<typeof client.getSessionSnapshot>) {
        const result = await client.getSessionSnapshot(...args);
        if (input && result.item.messages.length === 0 && result.item.status.type === "idle") setAvailable(true);
        return result;
      } };
    } }), []);
    return <main>
    <Committed ui={ui} />
    {input && available && <SingleInput ui={input} />}
    <SessionReadBoundary workspace={{ id: target.workspaceId, workspaceType: "local" }} sessionId={target.sessionId} readOnly={reader} />
    </main>;
  }
  createRoot(root, { onUncaughtError: fail }).render(<View />);
}

if (bridge) void start(bridge).catch(fail);
else fail();
