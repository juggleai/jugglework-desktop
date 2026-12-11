import { createRoot } from "react-dom/client";
import { SessionReadBoundary } from "@/react-app/shell/session-read-boundary";

// No shell/router, credentials, client mocks, or timers. Main provides only the
// test host's resolved local workspace and already-created session selection.
Object.assign(window, { mountSessionReadBoundary({ workspaceId, sessionId }: { workspaceId: string; sessionId: string }) {
  createRoot(document.getElementById("root")!).render(
    <SessionReadBoundary workspace={{ id: workspaceId, workspaceType: "local" }} sessionId={sessionId}
      legacy={() => { throw new Error("The fixture must never enter the legacy tree"); }} />,
  );
} });
