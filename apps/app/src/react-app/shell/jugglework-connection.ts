import {
  isLoopbackJuggleWorkServerUrl,
  normalizeJuggleWorkServerUrl,
  readJuggleWorkServerSettings,
} from "../../app/lib/jugglework-server";
import { juggleworkServerInfo, type JuggleWorkServerInfo } from "../../app/lib/desktop";
import { isDesktopRuntime } from "../../app/utils";

export type JuggleWorkConnectionSource = "desktop-runtime" | "stored-settings" | "empty";

export type ResolvedJuggleWorkConnection = {
  normalizedBaseUrl: string;
  resolvedToken: string;
  resolvedHostToken: string;
  hostInfo: JuggleWorkServerInfo | null;
  source: JuggleWorkConnectionSource;
};

function hasUsableConnection(url: string, token: string) {
  return url.trim().length > 0 && token.trim().length > 0;
}

/**
 * Resolve the JuggleWork server connection for routes that consume the server API.
 *
 * Local desktop-hosted servers expose ephemeral loopback ports and freshly
 * minted tokens on every boot, so live runtime info is the source of truth
 * there. Stored settings remain the fallback for remote/manual server
 * connections and for desktop cases where the runtime bridge is unavailable.
 */
export async function resolveJuggleWorkConnection(): Promise<ResolvedJuggleWorkConnection> {
  let staleDesktopRuntimeBaseUrl = "";

  if (isDesktopRuntime()) {
    try {
      const info = await juggleworkServerInfo() as JuggleWorkServerInfo;
      const normalizedBaseUrl =
        normalizeJuggleWorkServerUrl(info.baseUrl ?? info.connectUrl ?? info.lanUrl ?? info.mdnsUrl ?? "") ??
        "";
      const resolvedToken = info.ownerToken?.trim() || info.clientToken?.trim() || "";
      if (info.running === true && hasUsableConnection(normalizedBaseUrl, resolvedToken)) {
        return {
          normalizedBaseUrl,
          resolvedToken,
          resolvedHostToken: info.hostToken?.trim() || "",
          hostInfo: info,
          source: "desktop-runtime",
        };
      }
      staleDesktopRuntimeBaseUrl = normalizedBaseUrl;
    } catch {
      // Fall through to stored settings for remote/manual connections.
    }
  }

  const settings = readJuggleWorkServerSettings();
  const normalizedBaseUrl = normalizeJuggleWorkServerUrl(settings.urlOverride ?? "") ?? "";
  const resolvedToken = settings.token?.trim() ?? "";
  const resolvedHostToken =
    normalizedBaseUrl && isLoopbackJuggleWorkServerUrl(normalizedBaseUrl)
      ? settings.hostToken?.trim() ?? ""
      : "";
  // TIPS: 桌面端本机服务每次启动都会换新令牌，上次会话留在 localStorage 的回环地址在服务
  // 就绪前一定是失效的。此时退回它只会向已退出的进程发请求（ECONNREFUSED），表现为启动时
  // 弹出“无法刷新工作区状态”。服务就绪后会发出 jugglework-server-settings-changed 再刷新。
  // 手动填写的远程服务不是回环地址，不受影响。
  const storedConnectionIsStaleDesktopRuntime = Boolean(
    isDesktopRuntime() &&
      ((staleDesktopRuntimeBaseUrl && normalizedBaseUrl === staleDesktopRuntimeBaseUrl) ||
        (normalizedBaseUrl && isLoopbackJuggleWorkServerUrl(normalizedBaseUrl))),
  );
  const source =
    !storedConnectionIsStaleDesktopRuntime && hasUsableConnection(normalizedBaseUrl, resolvedToken)
      ? "stored-settings"
      : "empty";

  return {
    normalizedBaseUrl: source === "empty" ? "" : normalizedBaseUrl,
    resolvedToken: source === "empty" ? "" : resolvedToken,
    resolvedHostToken: source === "empty" ? "" : resolvedHostToken,
    hostInfo: null,
    source,
  };
}
