import { getMcpServerName, type McpDirectoryInfo } from "../../../app/constants";
import { LEGACY_IDENTIFIERS } from "../../../app/legacy-names";
import { desktopEnabled, isWindowsComputerUse } from "./windows-computer-use-state";

const EXTENSION_DISABLED_KEY_PREFIX = "jugglework.extension.disabled.";
const EXTENSION_ENABLED_KEY_PREFIX = "jugglework.extension.enabled.";
const EXTENSION_HIDDEN_KEY_PREFIX = "jugglework.extension.hidden.";
export const JUGGLEWORK_EXTENSION_STATE_CHANGED = "jugglework:extension-state-changed";

export function getExtensionId(entry: McpDirectoryInfo): string {
  return entry.id ?? entry.serverName ?? getMcpServerName(entry);
}

/** Built-in extension ids that predate the current naming. */
const LEGACY_EXTENSION_IDS: Record<string, string> = { jugglegame: LEGACY_IDENTIFIERS.extensionId };

/** Reads a stored flag, migrating a legacy key to the current id on first access. */
function readExtensionFlag(prefix: string, id: string): string | null {
  if (typeof window === "undefined") return null;
  const key = `${prefix}${id}`;
  const current = window.localStorage.getItem(key);
  if (current !== null) return current;
  const legacy = LEGACY_EXTENSION_IDS[id];
  if (!legacy) return null;
  const legacyKey = `${prefix}${legacy}`;
  const previous = window.localStorage.getItem(legacyKey);
  if (previous === null) return null;
  window.localStorage.setItem(key, previous);
  window.localStorage.removeItem(legacyKey);
  return previous;
}

export function isJuggleWorkExtensionEnabled(entry: McpDirectoryInfo): boolean {
  if (isWindowsComputerUse(entry)) return desktopEnabled();
  if (typeof window === "undefined") return Boolean(entry.defaultEnabled);
  const id = getExtensionId(entry);
  if (!entry.defaultEnabled) return readExtensionFlag(EXTENSION_ENABLED_KEY_PREFIX, id) === "1";
  return readExtensionFlag(EXTENSION_DISABLED_KEY_PREFIX, id) !== "1";
}

export function setJuggleWorkExtensionEnabled(entry: McpDirectoryInfo, enabled: boolean) {
  if (isWindowsComputerUse(entry)) return;
  if (typeof window === "undefined") return;
  const id = getExtensionId(entry);
  if (entry.defaultEnabled) {
    const disabledKey = `${EXTENSION_DISABLED_KEY_PREFIX}${id}`;
    if (enabled) {
      window.localStorage.removeItem(disabledKey);
    } else {
      window.localStorage.setItem(disabledKey, "1");
    }
  } else {
    const enabledKey = `${EXTENSION_ENABLED_KEY_PREFIX}${id}`;
    if (enabled) {
      window.localStorage.setItem(enabledKey, "1");
    } else {
      window.localStorage.removeItem(enabledKey);
    }
  }
  window.dispatchEvent(new CustomEvent(JUGGLEWORK_EXTENSION_STATE_CHANGED, {
    detail: { id, enabled },
  }));
}

/** Whether the catalog can directly enable or disable this built-in plugin. */
export function canSetJuggleWorkExtensionEnabled(entry: McpDirectoryInfo): boolean {
  if (isWindowsComputerUse(entry)) return false;
  const manifest = entry.extensionManifest;
  return Boolean(manifest && manifest.source.origin === "builtin" && manifest.source.trusted);
}

/**
 * Apply the catalog enablement action using the plugin's real lifecycle.
 * Toggle-backed plugins persist a local preference; MCP-backed plugins must
 * add or remove their configured server instead of writing an unused toggle.
 */
export async function setJuggleWorkExtensionEnabledWithLifecycle(
  entry: McpDirectoryInfo,
  enabled: boolean,
  actions: {
    connectMcp: (entry: McpDirectoryInfo) => void | Promise<unknown>;
    removeMcp: (name: string) => void | Promise<unknown>;
  },
) {
  if (isWindowsComputerUse(entry)) return;
  const mcpResource = entry.extensionManifest?.resources.find((resource) => resource.type === "mcp");
  const toggleControlled = entry.extensionManifest?.enablement?.some((condition) => condition.type === "toggle-enabled") === true;
  if (toggleControlled || !mcpResource) {
    setJuggleWorkExtensionEnabled(entry, enabled);
    return;
  }

  if (enabled) {
    await actions.connectMcp(entry);
  } else {
    await actions.removeMcp(mcpResource.mcpServerName ?? getMcpServerName(entry));
  }
}

export function isJuggleWorkExtensionHidden(entryOrId: McpDirectoryInfo | string): boolean {
  const id = typeof entryOrId === "string" ? entryOrId : getExtensionId(entryOrId);
  if (typeof window === "undefined") return false;
  const stored = readExtensionFlag(EXTENSION_HIDDEN_KEY_PREFIX, id);
  if (stored === "1") return true;
  if (stored === "0") return false;
  return typeof entryOrId !== "string" && entryOrId.defaultHidden === true;
}

export function setJuggleWorkExtensionHidden(entryOrId: McpDirectoryInfo | string, hidden: boolean) {
  const id = typeof entryOrId === "string" ? entryOrId : getExtensionId(entryOrId);
  if (typeof window === "undefined") return;
  const key = `${EXTENSION_HIDDEN_KEY_PREFIX}${id}`;
  window.localStorage.setItem(key, hidden ? "1" : "0");
  window.dispatchEvent(new CustomEvent(JUGGLEWORK_EXTENSION_STATE_CHANGED, {
    detail: { id, hidden },
  }));
}
