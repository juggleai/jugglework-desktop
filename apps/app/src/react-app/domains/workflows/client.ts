import { useEffect, useState } from "react";
import { readDenSettings, denControlPlaneBaseUrl } from "@/app/lib/den";
import { denSessionUpdatedEvent } from "@/app/lib/den-session-events";
import { createJuggleWorkServerClient, isLoopbackJuggleWorkServerUrl } from "@/app/lib/jugglework-server";
import { resolveJuggleWorkConnection } from "../../shell/jugglework-connection";
import { useLocal } from "../../kernel/local-provider";
import { useDenAuth } from "../cloud/den-auth-provider";
import type { Model, Run, RunDetail } from "@jugglework/types/workflows";

export type WorkflowPlan = {
  id: string;
  name: string;
  version?: number;
  revision: number;
  paused?: boolean;
  planRevision: number;
  schedule?: import("@jugglework/types/automation").AutomationSchedule | null;
  nextAt?: number | null;
  fullAccess?: boolean;
  planBlocked?: string;
};
export type Summary = WorkflowPlan & {
  hasDraftChanges: boolean;
  trigger?: "once" | "interval" | "calendar";
  pending: boolean;
  conflict: boolean;
  syncError?: string;
  project?: string;
  deleted?: boolean;
  remoteDeleted?: boolean;
  count: number;
  latest?: Run;
  alerts: Run[];
};
export type Catalog = {
  canAuthorize?: boolean;
  projects: { id: string; name: string; path: string }[];
  models: Model[];
  inputs?: import("@jugglework/types/workflows").ModelInput[];
  defaultModel?: Model;
  agents: string[];
};
export type Detail = RunDetail & { fileStatus: string };
export type API = {
  scope: string;
  /** 获取当前运行已登记的文件内容。 */
  file: (run: string, key: string) => Promise<ArrayBuffer>;
  call: <T>(path: string, method?: string, body?: unknown, signal?: AbortSignal) => Promise<T>;
};

/** 跟随 Desktop 主体和默认模型，退出工作流页面不停止本机计划。 */
export function useWorkflowConnection() {
  const auth = useDenAuth(),
    model = useLocal().prefs.defaultModel;
  const [client, setClient] = useState<API>();
  const [failed, fail] = useState(false);
  const [version, update] = useState(0);
  useEffect(() => {
    const changed = () => update((v) => v + 1);
    window.addEventListener(denSessionUpdatedEvent, changed);
    return () => window.removeEventListener(denSessionUpdatedEvent, changed);
  }, []);
  const settings = readDenSettings(),
    user = auth.user?.id,
    org = settings.activeOrgId,
    base = settings.baseUrl;
  const logged = auth.status === "signed_in" && user && org && base;
  const scope = JSON.stringify(logged ? [denControlPlaneBaseUrl(base), org, user] : ["", "", ""]);
  useEffect(() => {
    if (auth.status === "checking") return;
    let disposed = false;
    let connected: Awaited<ReturnType<typeof resolveJuggleWorkConnection>> | undefined;
    fail(false);
    const connect = async () => {
      const c = await resolveJuggleWorkConnection();
      if (disposed) return;
      if (!c.resolvedHostToken || !isLoopbackJuggleWorkServerUrl(c.normalizedBaseUrl)) {
        fail(true);
        return;
      }
      const api = createJuggleWorkServerClient({
        baseUrl: c.normalizedBaseUrl,
        token: c.resolvedToken,
        hostToken: c.resolvedHostToken,
      });
      const [baseUrl, organizationId, userId] = JSON.parse(scope);
      await api.workflow(
        "/workflows/scope",
        "PUT",
        {
          baseUrl,
          organizationId,
          userId,
          token: baseUrl ? readDenSettings().authToken : "",
          model: model ?? undefined,
        },
        AbortSignal.timeout(10000),
      );
      if (disposed) return;
      fail(false);
      if (!userId) {
        setClient(undefined);
        return;
      }
      // 保活仍需更新本机主体，但同一连接不应触发成果视频重新加载。
      if (
        connected &&
        connected.normalizedBaseUrl === c.normalizedBaseUrl &&
        connected.resolvedHostToken === c.resolvedHostToken &&
        connected.resolvedToken === c.resolvedToken
      )
        return;
      connected = c;
      setClient({
        scope,
        file: async (run, key) => (await api.workflowFile(scope, run, key)).data,
        call: <T>(path: string, method?: string, body?: unknown, signal?: AbortSignal) =>
          api.workflow<T>(
            path + (path.includes("?") ? "&" : "?") + "scope=" + encodeURIComponent(scope),
            method,
            body,
            signal,
          ),
      });
    };
    const reconnect = () =>
      void connect().catch(() => {
        if (!disposed) fail(true);
      });
    reconnect();
    const timer = setInterval(reconnect, 60000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [scope, auth.status, version, model?.modelID, model?.providerID]);
  const issue =
    auth.status === "checking"
      ? ""
      : !logged
        ? "请先登录并选择组织，再打开工作流。"
        : failed
          ? "无法连接本机工作流服务，请检查 Desktop 是否已启动。"
          : "";
  return { client: logged && client?.scope === scope ? client : undefined, issue, retry: () => update((v) => v + 1) };
}
