import { useEffect, useRef, useState } from "react";
import { readDesktopPluginBridge } from "@/react-app/shell/desktop-plugin-catalog";

const installationChanged = "jugglework:ollama-installation-changed";

export function useOllamaInstallation(enabled: boolean, disabled: boolean) {
  const bridge = enabled ? readDesktopPluginBridge() : undefined;
  const [status, setStatus] = useState<{ installed: boolean; automatic: boolean; managedLinux?: boolean }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const pending = useRef(false);
  const revision = useRef(0);

  useEffect(() => {
    if (!bridge?.ollamaStatus) return;
    const refresh = () => {
      if (pending.current) return;
      const request = ++revision.current;
      void bridge.ollamaStatus?.().then(result => {
        if (revision.current === request) setStatus(result);
      }, () => {});
    };
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener(installationChanged, refresh);
    return () => {
      revision.current++;
      window.removeEventListener("focus", refresh);
      window.removeEventListener(installationChanged, refresh);
    };
  }, [bridge]);

  async function install() {
    if (disabled || !bridge?.ollamaInstall || pending.current || status?.installed) return;
    pending.current = true;
    revision.current++;
    setBusy(true);
    setError(false);
    try {
      const result = await bridge.ollamaInstall();
      if (result === "installed") {
        setStatus({ installed: true, automatic: true });
      }
    } catch {
      setError(true);
    } finally {
      pending.current = false;
      setBusy(false);
      window.dispatchEvent(new Event(installationChanged));
    }
  }

  return { installed: status?.installed === true, automatic: status?.automatic, managedLinux: status?.managedLinux,
    busy, error, disabled, install: bridge?.ollamaInstall ? install : undefined };
}
