/** @jsxImportSource react */
import { useRef, useState } from "react";

import type { DesktopPluginCatalog } from "@/app/lib/desktop";
import { compareVersions } from "@/app/lib/version-gate";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { desktopPluginLogo } from "@/react-app/design-system/desktop-plugin-logo";
import { PluginOrbitIcon } from "@/react-app/design-system/plugin-orbit-icon";
import {
  isInstalledDesktopPlugin, isVerifiedVideoWorkshop, isVersionedWorkshop, isWorkshopId, isWorkshopVersion,
  readDesktopPluginBridge, useDesktopPluginCatalog, VIDEO_WORKSHOP_PLUGIN_ID,
} from "@/react-app/shell/desktop-plugin-catalog";

export type CatalogEntry = DesktopPluginCatalog["entries"][number];

type PluginAction = "refresh" | "install" | "toggle" | "uninstall";

export function catalogPluginLogo(id: string, className: string) {
  return desktopPluginLogo(id, className) ?? (isWorkshopId(id)
    ? <PluginOrbitIcon data-desktop-plugin-logo={id} className={className} /> : undefined);
}

function canUninstallOffline(entry: CatalogEntry) {
  return isVerifiedVideoWorkshop(entry) || (isVersionedWorkshop(entry.id) && isInstalledDesktopPlugin(entry));
}

export function desktopPluginActionError(action: PluginAction, error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (/\bDESKTOP_PLUGIN_POLICY_DENIED\b/.test(message)) return "management_disabled";
  if (/\bDESKTOP_PLUGIN_SKILL_CONFLICT\b/.test(message)) return "skill_conflict";
  if (/\bDESKTOP_PLUGIN_BUSY\b/.test(message)) return "operation_busy";
  if (message.includes("Official desktop plugin release changed")) return "release_changed";
  if (message.includes("Official desktop package download failed")) return "download_failed";
  if (action === "toggle") return "toggle_failed";
  return action === "refresh" ? "catalog_failed" : action === "install" ? "install_failed" : "uninstall_failed";
}

export function useDesktopPluginPackages(managementDisabled: boolean | undefined) {
  const bridge = readDesktopPluginBridge();
  const development = bridge?.desktopPluginDevelopment === true;
  const canManage = managementDisabled !== undefined && typeof bridge?.desktopPluginInstall === "function" && typeof bridge?.desktopPluginUninstall === "function";
  const { catalog, status, refresh } = useDesktopPluginCatalog(canManage ? bridge : undefined);
  const [actionError, setError] = useState<ReturnType<typeof desktopPluginActionError> | null>(null);
  const [operation, setOperation] = useState<{ action: PluginAction; id?: string } | null>(null);
  const inFlight = useRef(false);
  const error = actionError ?? (status === "failed" || catalog?.remoteFailed ? "catalog_failed" : null);
  const hasCatalogRelease = (entry: CatalogEntry) => {
    if (!catalog?.configured) return false;
    if (!isWorkshopId(entry.id)) return true;
    // A stale or incompatible release must not replace a working local runtime.
    return isWorkshopVersion(entry.version) && (!isInstalledDesktopPlugin(entry) ||
      entry.version === entry.installedVersion || compareVersions(entry.version, entry.installedVersion!) === 1);
  };
  const canToggle = (entry: CatalogEntry) => isWorkshopId(entry.id) && isInstalledDesktopPlugin(entry) &&
    catalog?.configured === true && typeof bridge?.desktopPluginSetEnabled === "function";

  const run = async (action: PluginAction, entry?: CatalogEntry) => {
    if (!bridge?.desktopPluginInstall || !bridge.desktopPluginUninstall || !refresh || inFlight.current) return;
    if (action !== "refresh" && (!entry || managementDisabled || status !== "ready" || !catalog?.entries.includes(entry) ||
      (action === "install" && !hasCatalogRelease(entry)) ||
      (action === "toggle" && !canToggle(entry)) ||
      (action === "uninstall" && isWorkshopId(entry.id) && !isInstalledDesktopPlugin(entry)) ||
      (!catalog?.configured && !(action === "uninstall" && canUninstallOffline(entry))))) return;
    inFlight.current = true;
    setOperation({ action, id: entry?.id });
    setError(null);
    try {
      if (entry && action === "install") await bridge.desktopPluginInstall(entry.id, entry.version);
      if (entry && action === "toggle") await bridge.desktopPluginSetEnabled?.(entry.id, entry.enabled !== true);
      if (entry && action === "uninstall") await bridge.desktopPluginUninstall(entry.id);
      if (entry?.id === "web-clone" && action !== "refresh") window.dispatchEvent(new CustomEvent("jugglework-reload-required", { detail: { reason: "skills" } }));
      await refresh();
    } catch (error) {
      setError(desktopPluginActionError(action, error));
      // A failed IPC can still have changed installation state before returning.
      if (development || (entry && isVersionedWorkshop(entry.id)) || entry?.id === "web-clone" || entry?.id === VIDEO_WORKSHOP_PLUGIN_ID) await refresh();
    } finally {
      inFlight.current = false;
      setOperation(null);
    }
  };

  const catalogEntries = catalog?.entries.filter(entry => hasCatalogRelease(entry) || canUninstallOffline(entry)) ?? [];
  const entries = status === "failed" ? catalogEntries.filter(entry => entry.id !== VIDEO_WORKSHOP_PLUGIN_ID && !isVersionedWorkshop(entry.id)) : catalogEntries;
  return {
    development, entries, configured: catalog?.configured === true, hasCatalogRelease,
    visible: Boolean(refresh && (development || catalog?.configured || catalogEntries.length)),
    error: error === "toggle_failed" ? t("app.error_request_failed") : error ? t(`desktop_plugins.${error}`) : null,
    operation, disabled: Boolean(managementDisabled || operation || status === "failed"), canToggle, run,
  };
}

export function DesktopPluginPackageNotice({ packages, managementDisabled }: {
  packages: ReturnType<typeof useDesktopPluginPackages>;
  managementDisabled?: boolean;
}) {
  if (!packages.visible || (!packages.error && !managementDisabled)) return null;
  return (
    <div className="space-y-2 text-xs text-dls-secondary">
      {managementDisabled ? <p>{t("desktop_plugins.management_disabled")}</p> : null}
      {packages.error ? <div className="flex items-center gap-2">
        <p role="alert" className="text-destructive">{packages.error}</p>
        <Button size="sm" variant="outline" disabled={Boolean(packages.operation)} onClick={() => void packages.run("refresh")}>
          {t("common.refresh")}
        </Button>
      </div> : null}
    </div>
  );
}
