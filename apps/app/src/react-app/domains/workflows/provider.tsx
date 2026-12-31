import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { notifyDesktopEvent } from "../../shell/desktop-notifications";
import { useWorkflowConnection } from "./client";
import { WorkflowAttention } from "./attention";
const Client = createContext<ReturnType<typeof useWorkflowConnection> | undefined>(undefined);
/** 登录门禁外维护本机主体，登出时也能关闭计划并销毁预览。 */
export function WorkflowProvider({ children }: { children: ReactNode }) {
  const connection = useWorkflowConnection();
  const api = connection.client;
  const [count, badge] = useState(0);
  const previous = useRef<{ scope: string; keys: Map<string, string> } | undefined>(undefined);
  useEffect(() => {
    if (!api || previous.current?.scope !== api.scope) {
      previous.current = undefined;
      badge(0);
    }
    if (!api) return;
    let live = true;
    const refresh = async () => {
      const rows =
        await api.call<{ flow: string; id: string; state: string; revision: number; request?: string | null }[]>(
          "/workflows/activity",
        );
      if (!live) return;
      badge(rows.filter((r) => r.state === "waiting_permission").length);
      const last = previous.current?.keys;
      const current = new Map<string, string>();
      for (const r of rows) {
        const key = r.state + ":" + (r.request ?? r.revision);
        current.set(r.id, key);
        if (
          (last || r.state === "waiting_permission") &&
          last?.get(r.id) !== key &&
          [
            "succeeded",
            "needs_retry",
            "waiting_permission",
            "waiting_review",
            "verifying_delivery",
            "skipped",
          ].includes(r.state)
        ) {
          notifyDesktopEvent({
            type: "workflow.result",
            permission: r.state === "waiting_permission",
            attention: r.state !== "succeeded",
            href: "/workflows/" + r.flow + "/runs/" + r.id,
          });
        }
      }
      previous.current = { scope: api.scope, keys: current };
    };
    const scan = () => void refresh().catch(() => {});
    scan();
    const interval = setInterval(scan, 5000);
    return () => {
      live = false;
      clearInterval(interval);
    };
  }, [api]);
  return (
    <Client.Provider value={connection}>
      <WorkflowAttention.Provider value={count}>{children}</WorkflowAttention.Provider>
    </Client.Provider>
  );
}
/** 当前主体可用的本机接口。 */
export function useWorkflowClient() {
  return useContext(Client);
}
