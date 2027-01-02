/** @jsxImportSource react */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import TestRenderer, { act } from "react-test-renderer";
import { currentLocale, setLocale, t } from "../src/i18n";
import { writeDenSettings } from "../src/app/lib/den";
import { JUGGLEWORK_EXTENSION_CATALOG } from "../src/app/constants";
import { CloudSessionProvider, useCloudSession } from "../src/react-app/domains/settings/cloud/cloud-session-provider";
import type { CloudMarketplacesViewProps } from "../src/react-app/domains/settings/pages/cloud-marketplaces-view";
import type { HostMarketplacePluginsSnapshot } from "../src/react-app/domains/settings/state/host-marketplace-plugins";
import { HostMarketplaceMigrationRequiredError } from "../src/react-app/domains/settings/state/host-marketplace-plugins";
import { JuggleWorkServerError, hostMarketplacePackageFromDenResolved, type JuggleWorkHostMarketplaceMigrationPlan } from "../src/app/lib/jugglework-server";
import type { ReactNode } from "react";

const info = mock(() => {});
const success = mock(() => {});
const warning = mock(() => {});
const confirmExecutable = mock(() => true);
let cloud: ReturnType<typeof useCloudSession>;
function SessionProbe() {
  cloud = useCloudSession();
  return null;
}
mock.module("../src/components/ui/sonner", () => ({ toast: { info, success, warning, error: mock(() => {}) } }));
mock.module("../src/react-app/design-system/extension-card", () => ({
  ExtensionCard: (props: { name: string; icon?: ReactNode; onClick: () => void; disabled?: boolean }) => <button disabled={props.disabled} onClick={props.onClick}>{props.icon}{props.name}</button>,
}));
mock.module("@/react-app/domains/settings/pages/catalog-detail-page", () => ({
  CatalogDetailPage: ({ name, description, onBack, actions, icon, children }: { name: string; description?: string; onBack: () => void; actions?: ReactNode; icon?: ReactNode; children: ReactNode }) => (
    <section data-testid="detail-page"><button onClick={onBack}>Back</button>{icon}<h1>{name}</h1>{description ? <p>{description}</p> : null}{actions}{children}</section>
  ),
}));
const box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
mock.module("../src/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? <div role="dialog">{children}</div> : null,
  DialogContent: box, DialogHeader: box, DialogDescription: box, DialogFooter: box,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));
mock.module("../src/components/ui/scroll-area", () => ({ ScrollArea: box, ScrollAreaViewport: box, ScrollAreaContent: box }));
mock.module("../src/react-app/domains/session/surface/markdown", () => ({ MarkdownBlock: () => null }));
const notifications = await import("../src/react-app/shell/notifications");
mock.module("../src/react-app/shell/notifications", () => ({
  ...notifications,
  drainPendingMarketplacePlugin: () => null,
  openMarketplacePluginEvent: "test-open-marketplace",
}));
const { CloudMarketplacesView, requestBuiltInEnabled } = await import("../src/react-app/domains/settings/pages/cloud-marketplaces-view");
const { CatalogHeader } = await import("../src/react-app/domains/settings/pages/catalog-source");
const { ExtensionDetailModal } = await import("../src/react-app/design-system/extension-detail-modal");
const { ExtensionCard } = await import("../src/react-app/design-system/extension-card");
const { MarketplacePackageDetailModal } = await import("../src/react-app/domains/settings/pages/marketplace-package-detail-modal");

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
let renderer: TestRenderer.ReactTestRenderer | undefined;
let props: CloudMarketplacesViewProps;
let load: () => Promise<unknown>;
const refresh = mock(() => load());
const sync = mock(() => {});
const connectors = mock(async () => {});
const sourceChange = mock(() => {});
const plugins = [{
  id: "org-builtin",
  name: "Organization built-in",
  description: "Organization-only plugin",
  componentCounts: {},
  extension: { sourceFormat: "jugglework-builtin" },
}] as unknown as ReturnType<CloudMarketplacesViewProps["extensions"]["cloudOrgPlugins"]>;

beforeEach(async () => {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      confirm: confirmExecutable,
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
    }),
  });
  writeDenSettings({ baseUrl: "https://cloud.example.test", authToken: "test-token", activeOrgId: "org-a", activeOrgName: "Team A", activeOrgSlug: "team-a" });
  // Use real context state so this suite cannot replace another suite's provider.
  await act(async () => {
    renderer = TestRenderer.create(<CloudSessionProvider><SessionProbe /></CloudSessionProvider>);
  });
  await act(async () => {
    cloud.setIsSignedIn(true);
    cloud.setUser({ id: "user", email: "test@example.test", name: "Test" });
  });
  load = async () => {};
  for (const fn of [info, success, warning, confirmExecutable, refresh, sync, connectors, sourceChange]) fn.mockClear();
  props = {
    source: "public",
    onSourceChange: sourceChange,
    organizationName: "Supplied team",
    applicationCatalog: true,
    workspaceKey: "workspace",
    onOpenAccount: () => {},
    session: { syncCurrentDenSettings: sync },
    refreshOrgMcpConnections: connectors,
    builtInEntries: [{ id: "public", name: "Public built-in", description: "Public description", oauth: false }],
    personalPlugins: [
      { id: "enabled", name: "User-enabled built-in" },
      { id: "local", name: "Global local spec", description: "Environment plugin" },
    ],
    extensions: {
      cloudOrgPlugins: () => plugins,
      cloudOrgMarketplacesStatus: () => "Organization readiness failed",
      importedCloudPlugins: () => ({}),
      pendingCloudPluginChanges: () => ({}),
      marketplacePluginOperations: () => ({}),
      marketplacePluginAccess: () => ({ allowed: false, reason: "read_only" }),
      refreshCloudOrgMarketplaces: refresh,
      importCloudOrgPlugin: mock(async () => { throw new Error("Must not install"); }),
      removeCloudOrgPlugin: mock(async () => { throw new Error("Must not remove"); }),
    },
  };
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});
async function render(next: Partial<CloudMarketplacesViewProps> = {}) {
  props = { ...props, ...next };
  await act(async () => {
    renderer!.update(<CloudSessionProvider><SessionProbe /><CloudMarketplacesView {...props} /></CloudSessionProvider>);
  });
}

test("bundled Office cards are installed without a package catalog and respect policy", async () => {
  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { value: {} });
  await render({ source: "public", searchValue: "office" });
  const cards = () => renderer!.root.findAllByType(ExtensionCard);
  for (const kind of ["docx", "xlsx", "pptx"] as const) {
    expect(cards().some(card => card.props.name === t(`composer.office_${kind}`) && card.props.connected)).toBe(true);
  }
  await render({ searchValue: "xlsx" });
  expect(cards()).toHaveLength(1);
  await render({ builtInExtensionsDisabled: true });
  expect(cards()).toHaveLength(0);
});

test("legacy animation and combined workshop share a card and keep legacy management", async () => {
  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { value: {
    desktopPluginCatalog: async () => ({ configured: true, entries: ["hyperframes", "jugglemotion"].map(id => ({
      id, name: id, installedVersion: "1.0.0", version: "1.0.0", verifiedInstalled: true, includesHyperFrames: id === "jugglemotion",
    })) }),
    desktopPluginInstall: mock(async () => {}), desktopPluginUninstall: mock(async () => {}),
  } });
  await render({ searchValue: "hyperframes", desktopPluginManagementDisabled: false });
  const cards = renderer!.root.findAllByType(ExtensionCard).filter(card => card.props.name === t("navigation.jugglemotion"));
  expect(cards).toHaveLength(1);
  await render({ detailRequest: { id: "desktop-package:hyperframes", nonce: 1 } });
  expect(text()).toContain(t("jugglemotion.legacy"));
});

test.each([true, false])("JuggleDesign uses standard install and uninstall actions (development=%s)", async (development) => {
  const entry = { id: "juggledesign", name: "JuggleDesign", version: "1.0.0", installedVersion: null as string | null, verifiedInstalled: false };
  const install = mock(async () => { entry.installedVersion = entry.version; entry.verifiedInstalled = true; });
  const uninstall = mock(async () => { entry.installedVersion = null; entry.verifiedInstalled = false; });
  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { value: {
    desktopPluginDevelopment: development,
    desktopPluginCatalog: async () => ({ configured: true, entries: [{ ...entry }] }),
    desktopPluginInstall: install, desktopPluginUninstall: uninstall,
  } });
  const action = (label: string) => renderer!.root.findAllByType("button").find(b => b.props["aria-label"] === label || b.children.includes(label));
  await render({ searchValue: entry.id, desktopPluginManagementDisabled: false });
  expect(renderer!.root.findByType(ExtensionCard).props).toMatchObject({ connected: false, preview: false });
  expect(install).not.toHaveBeenCalled();
  await act(async () => action(t("marketplace.install_plugin"))!.props.onClick());
  expect(install).toHaveBeenCalledWith(entry.id, entry.version);
  await render({ detailRequest: { id: "desktop-package:juggledesign", nonce: 1 }, desktopPluginManagementDisabled: false });
  expect(renderer!.root.findByType(ExtensionDetailModal).props).toMatchObject({ connected: true, preview: false });
  expect(text()).not.toContain(t("desktop_plugins.description"));
  expect(action(t("project_extensions.enable"))).toBeUndefined();
  expect(action(t("project_extensions.disable"))).toBeUndefined();
  await act(async () => action(t("marketplace.uninstall_plugin"))!.props.onClick());
  expect(uninstall).toHaveBeenCalledWith(entry.id);
  expect(renderer!.root.findByType(ExtensionDetailModal).props.connected).toBe(false);
});

test.each([true, false])("Juggle3D hides toggle actions without desktopPluginSetEnabled (enabled=%s)", async (enabled) => {
  const entry = { id: "juggle3d", name: "3D", version: "2.0.0", installedVersion: "2.0.0", verifiedInstalled: true, enabled };
  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { value: {
    desktopPluginCatalog: async () => ({ configured: true, entries: [entry] }),
    desktopPluginInstall: mock(async () => {}), desktopPluginUninstall: mock(async () => {}),
  } });
  await render({ searchValue: entry.id, desktopPluginManagementDisabled: false });
  const card = renderer!.root.findByType(ExtensionCard);
  expect(card.props.connected).toBe(enabled);
  await act(async () => card.props.onClick());
  const labels = renderer!.root.findAllByType("button").flatMap(button => button.children);
  expect(labels).toContain(t("marketplace.uninstall_plugin"));
  expect(labels).not.toContain(t("marketplace.enable_plugin"));
  expect(labels).not.toContain(t("marketplace.disable_plugin"));
});

const workshopFixtures = [
  { id: "juggle3d", name: "3D" },
  { id: "workshop-audio-2", name: "Sound Studio", workshop: true },
  { id: "workshop-sound", name: "声音工作台 · JuggleSound（本地开发版）", workshop: true },
  { id: "workshop-music", name: "音乐工坊 · JuggleMusic（本地开发版）", workshop: true },
] as const;

test.each([
  [workshopFixtures[0], true], [workshopFixtures[0], false],
  [workshopFixtures[1], true], [workshopFixtures[1], false],
  [workshopFixtures[2], true], [workshopFixtures[3], true],
] as const)("%j starts uninstalled and follows verified catalog changes (development=%s)", async (workshop, development) => {
  const entry = { ...workshop, version: "2.0.0", installedVersion: null as string | null, verifiedInstalled: false, enabled: false };
  const install = mock(async () => { entry.installedVersion = entry.version; entry.verifiedInstalled = entry.enabled = true; });
  const setEnabled = mock(async (_id: string, enabled: boolean) => {
    entry.enabled = enabled;
    if (!enabled) throw new Error("IPC interrupted after disable");
  });
  const uninstall = mock(async () => { entry.installedVersion = null; entry.verifiedInstalled = entry.enabled = false; });
  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { value: {
    desktopPluginCatalog: async () => ({ configured: true, entries: [{ ...entry }] }),
    desktopPluginDevelopment: development,
    desktopPluginInstall: install, desktopPluginSetEnabled: setEnabled, desktopPluginUninstall: uninstall,
  } });
  const action = (label: string) => renderer!.root.findAllByType("button").find(b => b.props["aria-label"] === label || b.children.includes(label));
  const click = (label: string) => act(async () => action(label)!.props.onClick(new Event("click", { cancelable: true })));
  await render({ searchValue: entry.id, desktopPluginManagementDisabled: false });
  const card = () => renderer!.root.findByType(ExtensionCard);
  expect(card().props).toMatchObject({ connected: false, preview: false });
  expect(card().findByProps({ "data-desktop-plugin-logo": entry.id }).findByType("svg")).toBeDefined();
  if (entry.id === "juggle3d") {
    expect(card().props).toMatchObject({ name: t("navigation.juggle3d"), description: t("desktop_plugins.juggle3d_description") });
  } else if (entry.id === "workshop-music") {
    await render({ searchValue: "音乐工坊" });
    expect(card().props).toMatchObject({ name: t("navigation.jugglemusic"), description: t("desktop_plugins.jugglemusic_description") });
  } else if (entry.id === "workshop-sound") {
    await render({ searchValue: "声音工作台" });
    expect(card().props).toMatchObject({ name: t("navigation.jugglesound"), description: t("desktop_plugins.jugglesound_description") });
  } else {
    expect(card().props).toMatchObject({ name: entry.name, description: t("marketplace.no_description") });
    await render({ searchValue: "sound studio", builtInExtensionsDisabled: true });
    expect(renderer!.root.findAllByType(ExtensionCard)).toHaveLength(0);
    await render({ builtInExtensionsDisabled: false });
    expect(card().props.name).toBe(entry.name);
  }
  expect(install).not.toHaveBeenCalled();
  expect(setEnabled).not.toHaveBeenCalled();
  await click(t("marketplace.install_plugin"));
  expect(install).toHaveBeenCalledWith(entry.id, entry.version);
  expect(card().props.connected).toBe(true);
  entry.enabled = false;
  await act(async () => header().props.onRefresh());
  expect(card().props.actionLabel).toBe(t("marketplace.installed_disabled"));
  await act(async () => card().props.onClick());
  await click(t("marketplace.enable_plugin"));
  expect(setEnabled).toHaveBeenCalledWith(entry.id, true);
  await render({ desktopPluginManagementDisabled: true });
  expect(action(t("marketplace.disable_plugin"))!.props.disabled).toBe(true);
  expect(action(t("marketplace.uninstall_plugin"))!.props.disabled).toBe(true);
  await click(t("marketplace.disable_plugin"));
  await click(t("marketplace.uninstall_plugin"));
  expect(setEnabled).toHaveBeenCalledTimes(1);
  expect(uninstall).not.toHaveBeenCalled();
  await render({ desktopPluginManagementDisabled: false });
  await click(t("marketplace.disable_plugin"));
  expect(setEnabled).toHaveBeenCalledWith(entry.id, false);
  expect(text()).toContain(t("marketplace.installed_disabled"));
  expect(action(t("marketplace.install_plugin"))).toBeUndefined();
  await click(t("marketplace.uninstall_plugin"));
  expect(uninstall).toHaveBeenCalledWith(entry.id);
  expect(action(t("marketplace.install_plugin"))).toBeDefined();
});

test.each(workshopFixtures)("%o updates only on request and keeps the verified installation manageable after download failure", async workshop => {
  const entry = { ...workshop, version: "2.10.0", installedVersion: "2.9.1", verifiedInstalled: true, enabled: true };
  const catalog = mock(async () => ({ configured: true, entries: [{ ...entry }] }));
  const install = mock(async (_id: string, version: string) => { entry.installedVersion = version; });
  install.mockImplementationOnce(async () => { throw new Error("Official desktop package download failed"); });
  const setEnabled = mock(async (_id: string, enabled: boolean) => { entry.enabled = enabled; });
  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { value: {
    desktopPluginCatalog: catalog, desktopPluginInstall: install, desktopPluginSetEnabled: setEnabled, desktopPluginUninstall: mock(async () => {}),
  } });
  const card = () => renderer!.root.findByType(ExtensionCard);
  const action = (label: string) => renderer!.root.findAllByType("button").find(button => button.children.includes(label));
  const update = () => action(t("marketplace.action_update"));
  await render({ searchValue: entry.id, desktopPluginManagementDisabled: true });
  expect(update()!.props.disabled).toBe(true);
  await render({ desktopPluginManagementDisabled: false });
  expect(card().props).toMatchObject({ connected: true, preview: false });
  expect(update()!.props["data-slot"]).toBe("button");
  expect(install).not.toHaveBeenCalled();
  await act(async () => update()!.props.onClick());
  expect(install).toHaveBeenCalledWith(entry.id, "2.10.0");
  expect(catalog).toHaveBeenCalledTimes(2);
  expect(text()).toContain(t("desktop_plugins.download_failed"));
  expect(card().props.connected).toBe(true);
  await act(async () => card().props.onClick());
  const detail = () => renderer!.root.findByType(ExtensionDetailModal).props;
  expect(detail().connectedLabel).toBe(t("marketplace.lifecycle_update_available"));
  expect(text()).toContain(t("desktop_plugins.available_version", { version: "2.10.0" }));
  expect(text()).toContain(t("desktop_plugins.dev_installed_version", { version: "2.9.1" }));
  expect(action(t("marketplace.uninstall_plugin"))).toBeDefined();
  await act(async () => action(t("marketplace.disable_plugin"))!.props.onClick());
  expect(setEnabled).toHaveBeenCalledWith(entry.id, false);
  expect(detail()).toMatchObject({ connected: false, disconnectedLabel: t("marketplace.installed_disabled") });
  expect(install).toHaveBeenCalledTimes(1);
  await act(async () => update()!.props.onClick());
  expect(install).toHaveBeenCalledTimes(2);
  expect(update()).toBeUndefined();
  expect(detail().connected).toBe(false);
  expect(text()).toContain(t("desktop_plugins.dev_installed_version", { version: "2.10.0" }));
  expect(action(t("marketplace.enable_plugin"))).toBeDefined();
});

test.each(workshopFixtures)("%o excludes declaration releases and never offers a downgrade", async workshop => {
  const entry = { ...workshop, version: "1.0.0", installedVersion: "1.0.0", verifiedInstalled: true, enabled: true };
  const install = mock(async () => {});
  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { value: {
    desktopPluginCatalog: async () => ({ configured: true, entries: [{ ...entry }] }),
    desktopPluginInstall: install, desktopPluginUninstall: mock(async () => {}),
  } });
  await render({ searchValue: entry.id, desktopPluginManagementDisabled: false });
  expect(renderer!.root.findAllByType(ExtensionCard)).toHaveLength(0);
  entry.version = "2.0.0";
  await act(async () => header().props.onRefresh());
  expect(renderer!.root.findByType(ExtensionCard).props.connected).toBe(false);
  expect(renderer!.root.findByProps({ "aria-label": t("marketplace.install_plugin") })).toBeDefined();
  entry.installedVersion = "2.0.1";
  await act(async () => header().props.onRefresh());
  const card = renderer!.root.findByType(ExtensionCard);
  expect(card.props.connected).toBe(true);
  await act(async () => card.props.onClick());
  expect(renderer!.root.findAllByType("button").some(button => button.children.includes(t("marketplace.action_update")))).toBe(false);
  expect(install).not.toHaveBeenCalled();
});

test("the catalog only offers marked workshops with official ids and compatible releases", async () => {
  const ids = ["workshop-a", `workshop-${"a".repeat(48)}`];
  const base = { name: "Workshop fixture", workshop: true, version: "2.1.0", installedVersion: null };
  const entries = [
    ...[...ids, "workshop-", "workshop-7", "workshop-A", "workshop-x_y", `workshop-${"a".repeat(49)}`, "unrelated"].map(id => ({ ...base, id })),
    { ...base, id: "workshop-unmarked", workshop: undefined },
    { ...base, id: "workshop-disabled", workshop: false },
    { ...base, id: "workshop-beta", version: "2.0.0-beta" },
  ];
  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { value: {
    desktopPluginCatalog: async () => ({ configured: true, entries }),
    desktopPluginInstall: mock(async () => {}), desktopPluginUninstall: mock(async () => {}),
  } });
  await render({ searchValue: base.name, desktopPluginManagementDisabled: false });
  expect(renderer!.root.findAllByType(ExtensionCard).map(card => card.props.icon.props["data-desktop-plugin-logo"])).toEqual(ids);
});

test.each([
  ["juggledesign", true], ["juggledesign", false], ["juggle3d", true], ["juggle3d", false],
  ["workshop-audio-2", false],
] as const)("offline %s only allows verified removal (development=%s)", async (id, development) => {
  const version = id === "juggledesign" ? "1.0.0" : "2.0.0";
  const entry = { id, name: id, workshop: id.startsWith("workshop-") || undefined, version, installedVersion: version as string | null, verifiedInstalled: true, enabled: false };
  const install = mock(async () => {});
  const uninstall = mock(async () => { entry.installedVersion = null; entry.verifiedInstalled = false; });
  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { value: {
    desktopPluginDevelopment: development,
    desktopPluginCatalog: async () => ({ configured: false, entries: [{ ...entry }] }),
    desktopPluginInstall: install, desktopPluginUninstall: uninstall,
  } });
  const click = (label: string) => act(async () => renderer!.root.findAllByType("button").find(b => b.props["aria-label"] === label || b.children.includes(label))!.props.onClick());
  await render({ searchValue: entry.id, desktopPluginManagementDisabled: false });
  expect(renderer!.root.findByProps({ "data-desktop-plugin-logo": entry.id })).toBeTruthy();
  await act(async () => renderer!.root.findByType(ExtensionCard).props.onClick());
  await click(t("marketplace.uninstall_plugin"));
  expect(uninstall).toHaveBeenCalledWith(entry.id);
  expect(renderer!.root.findAllByType(ExtensionCard)).toHaveLength(0);
  expect(install).not.toHaveBeenCalled();
});

test("HyperFrames uses verified package installation and removal, not the chat flag", async () => {
  const entry = { id: "hyperframes", name: "HyperFrames", version: "1.0.0", installedVersion: "1.0.0" as string | null, verifiedInstalled: false };
  const install = mock(async () => { entry.verifiedInstalled = true; });
  const uninstall = mock(async () => { entry.verifiedInstalled = false; entry.installedVersion = null; });
  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { value: {
    hyperframesChatEnabled: true, desktopPluginDevelopment: true,
    desktopPluginCatalog: async () => ({ configured: true, entries: [{ ...entry }] }),
    desktopPluginInstall: install, desktopPluginUninstall: uninstall,
  } });
  const action = (label: string) => renderer!.root.findAllByType("button").find(button => button.props["aria-label"] === label || button.children.includes(label))!;
  const cards = () => renderer!.root.findAllByType(ExtensionCard).filter(card => card.props.name === t("hyperframes.title"));
  await render({ searchValue: t("hyperframes.title"), desktopPluginManagementDisabled: false });
  expect(cards()).toHaveLength(1);
  expect(cards()[0].props.connected).toBe(false);
  expect(install).not.toHaveBeenCalled();
  expect(cards()[0].findByType("img").props.src).toContain("hyperframes.png");
  await act(async () => action(t("marketplace.install_plugin")).props.onClick());
  expect(install).toHaveBeenCalledWith("hyperframes", "1.0.0");
  await render({ searchValue: "hyperframes" });
  expect(cards()[0].props.connected).toBe(true);
  await render({ detailRequest: { id: "desktop-package:hyperframes", nonce: 1 } });
  const page = renderer!.root.findByProps({ "data-testid": "detail-page" });
  expect(page.findByType("h1").children).toContain(t("hyperframes.title"));
  expect(text()).toContain(t("hyperframes.usage"));
  await act(async () => action(t("marketplace.uninstall_plugin")).props.onClick());
  expect(uninstall).toHaveBeenCalledWith("hyperframes");
  expect(renderer!.root.findByType(ExtensionDetailModal).props.connected).toBe(false);
});

test("lists Ollama as not installed in the public catalog and keeps its configuration accessible", async () => {
  await render({
    builtInEntries: [...props.builtInEntries!, { id: "ollama", name: "Ollama", oauth: false }],
    isBuiltInConnected: () => true,
  });
  const card = renderer!.root.findAllByType(ExtensionCard).find((node) => node.props.name === "Ollama")!;
  expect(card.props.actionLabel).toBeUndefined();
  expect(card.props.connected).toBe(false);
  await act(async () => card.props.onClick());
  const detail = renderer!.root.findByType(ExtensionDetailModal);
  expect(detail.props.name).toBe("Ollama");
  expect(detail.props.disconnectedLabel).toBe(t("marketplace.lifecycle_not_installed"));
});

test("installs Ollama from the public card without opening its setup", async () => {
  let installed = false;
  const install = mock(async () => { installed = true; return "installed" as const; });
  window.__JUGGLEWORK_ELECTRON__ = {
    ollamaStatus: async () => ({ installed, automatic: true, managedLinux: installed }),
    ollamaInstall: install,
  } as typeof window.__JUGGLEWORK_ELECTRON__;
  await render({ desktopPluginManagementDisabled: false,
    builtInEntries: [{ id: "ollama", name: "Ollama", oauth: false }],
  });
  const button = renderer!.root.findByProps({ "aria-label": t("marketplace.install_plugin") });
  await act(async () => button.props.onClick());
  expect(install).toHaveBeenCalledTimes(1);
  const ollama = renderer!.root.findAllByType(ExtensionCard).find(card => card.props.name === "Ollama")!;
  expect(ollama.props.actionLabel).toBeUndefined();
  expect(renderer!.root.findAllByProps({ "aria-label": t("marketplace.install_plugin") })).toHaveLength(0);
  expect(renderer!.root.findAllByType(ExtensionDetailModal)).toHaveLength(0);
  await act(async () => ollama.props.onClick());
  expect(text()).toContain(".local/share/JuggleWork/ollama/bin/ollama");
});
const text = () => JSON.stringify(renderer!.toJSON());

test("only the development catalog manages Game Workshop in desktop development mode", async () => {
  const builtInEntries = [...props.builtInEntries!, { id: "jugglegame", name: "JuggleGame", oauth: false }];
  await render({ builtInEntries, desktopPluginManagementDisabled: false });
  expect(text()).toContain('"JuggleGame"');
  expect(renderer!.root.findByProps({ "data-desktop-plugin-logo": "jugglegame" }).findByType("svg")).toBeDefined();

  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { value: {
    desktopPluginDevelopment: true,
    desktopPluginInstall: async () => {},
    desktopPluginUninstall: async () => {},
    desktopPluginCatalog: async () => ({ configured: true, entries: [
      { id: "jugglegame", name: "游戏工坊 / Game Workshop", version: "0.0.0-dev", installedVersion: null },
    ] }),
  } });
  await render();
  expect(text()).toContain(t("navigation.jugglegame"));
  expect(text()).not.toContain('"JuggleGame"');
  expect(text()).toContain("Public built-in");
});

test("downloadable desktop plugins share the Computer Use cards and detail workflow", async () => {
  const entries = ["code-review", "toon-factory", "jugglegame"].map(id => ({
    id, name: id, version: "1.0.0", installedVersion: null as string | null,
  }));
  const install = mock(async (id: string, version: string) => { entries.find(entry => entry.id === id)!.installedVersion = version; });
  const uninstall = mock(async (id: string) => { entries.find(entry => entry.id === id)!.installedVersion = null; });
  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { value: {
    desktopPluginDevelopment: true,
    desktopPluginCatalog: async () => ({ configured: true, entries: entries.map(entry => ({ ...entry })) }),
    desktopPluginInstall: install, desktopPluginUninstall: uninstall,
  } });
  await render({ desktopPluginManagementDisabled: false, plainCards: true, uniformCardHeight: true,
    builtInEntries: [{ id: "computer-use", name: "Computer Use", description: "Computer Use", oauth: false }] });
  const officeNames = [t("composer.office_docx"), t("composer.office_xlsx"), t("composer.office_pptx")];
  const cards = () => renderer!.root.findAllByType(ExtensionCard).filter(card => !officeNames.includes(card.props.name));
  const actions = (label: string) => renderer!.root.findAllByType("button").filter(button => button.props["aria-label"] === label || button.children.includes(label));
  expect(cards().map(card => card.props.name)).toEqual(["Computer Use", t("desktop_plugins.code_review"), t("desktop_plugins.toon_factory"), t("navigation.jugglegame")]);
  entries.forEach(({ id }, index) => {
    const logo = cards()[index + 1].findByProps({ "data-desktop-plugin-logo": id });
    if (id === "toon-factory") expect(logo.findByType("img").props.src).toContain("toon.png");
    else expect(logo.findByType("svg")).toBeDefined();
  });
  expect(cards().every(card => card.props.plain && card.props.statusBadge === "icon-only")).toBe(true);
  expect(actions(t("marketplace.install_plugin"))).toHaveLength(3);
  await act(async () => actions(t("marketplace.install_plugin"))[0].props.onClick());
  expect(install).toHaveBeenCalledWith("code-review", "1.0.0");
  expect(cards()[1].props.connected).toBe(true);
  await act(async () => cards()[1].props.onClick());
  expect(renderer!.root.findByType(ExtensionDetailModal).props.presentation).toBe("page");
  expect(renderer!.root.findByProps({ "data-testid": "detail-page" }).findByProps({ "data-desktop-plugin-logo": "code-review" })).toBeDefined();
  expect(text()).toContain(t("desktop_plugins.dev_description"));
  await act(async () => actions(t("marketplace.uninstall_plugin"))[0].props.onClick());
  expect(uninstall).toHaveBeenCalledWith("code-review");
  expect(renderer!.root.findByType(ExtensionDetailModal).props.connected).toBe(false);
  expect(actions(t("marketplace.install_plugin"))).toHaveLength(1);
});

test("Video Workshop uses the packaged catalog to install and remove under its Chinese name", async () => {
  const entry = { id: "jugglemotion", name: "JuggleMotion", version: "1.0.0", installedVersion: "1.0.0" as string | null, verifiedInstalled: false };
  const install = mock(async () => { entry.verifiedInstalled = true; });
  const uninstall = mock(async () => { entry.verifiedInstalled = false; entry.installedVersion = null; });
  Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { value: {
    desktopPluginCatalog: async () => ({ configured: true, entries: [{ ...entry }] }),
    desktopPluginInstall: install, desktopPluginUninstall: uninstall,
  } });
  const originalLocale = currentLocale();
  try {
    setLocale("zh");
    await render({ desktopPluginManagementDisabled: false, builtInEntries: [] });
    const card = () => renderer!.root.findAllByType(ExtensionCard).find(item => item.props.name === t("navigation.jugglemotion"))!;
    const action = (label: string) => renderer!.root.findAllByType("button").find(button => button.props["aria-label"] === label || button.children.includes(label))!;
    expect(card().props.name).toBe("视频动效工坊");
    expect(card().props.connected).toBe(false);
    await act(async () => action(t("marketplace.install_plugin")).props.onClick());
    expect(install).toHaveBeenCalledWith("jugglemotion", "1.0.0");
    expect(card().props.connected).toBe(true);
    await act(async () => card().props.onClick());
    await act(async () => action(t("marketplace.uninstall_plugin")).props.onClick());
    expect(uninstall).toHaveBeenCalledWith("jugglemotion");
    expect(renderer!.root.findByType(ExtensionDetailModal).props.connected).toBe(false);
  } finally {
    await act(async () => setLocale(originalLocale));
  }
});

const header = () => renderer!.root.findByType(CatalogHeader);
test.each([
  ["jugglework-browser", "lucide-app-window"],
  ["computer-use", "lucide-monitor-cog"],
  ["jugglework-voice", "lucide-mic"],
])("%s has the same functional icon on the public card and details", async (id, icon) => {
  await render({ builtInEntries: [{ id, name: id, oauth: false, iconSrc: "/jugglework-logo.png" }] });
  const card = renderer!.root.findByType(ExtensionCard);
  expect(card.findByProps({ "data-desktop-plugin-logo": id }).findByType("svg").props.className).toContain(icon);
  await act(async () => card.props.onClick());
  expect(renderer!.root.findByProps({ "data-testid": "detail-page" }).findByProps({ "data-desktop-plugin-logo": id }).findByType("svg").props.className).toContain(icon);
});

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function hostSnapshot(input: {
  write?: boolean;
  installations?: NonNullable<HostMarketplacePluginsSnapshot["registry"]>["installations"];
} = {}): HostMarketplacePluginsSnapshot {
  const write = input.write ?? true;
  const scope = { controlPlaneOrigin: "https://cloud.example.test", userId: "user", organizationId: "org-a" };
  return {
    key: "host-key",
    scope,
    environment: {
      schemaVersion: 1,
      environmentId: "host-1",
      managed: true,
      readOnly: !write,
      capability: { read: true, write },
    },
    registry: {
      schemaVersion: 1,
      registryRevision: 1,
      scope: { ...scope, environmentId: "host-1" },
      active: true,
      installations: input.installations ?? [],
    },
    writable: write,
    status: "ready",
    operation: null,
    error: null,
  };
}

function hostCatalog(input: Parameters<typeof hostSnapshot>[0] = {}) {
  return {
    snapshot: hostSnapshot(input),
    put: mock(async () => null),
    migrate: mock(async () => null),
    delete: mock(async () => {}),
    refresh: mock(async () => hostSnapshot(input)),
  };
}

function migrationPlan(input: { migratable?: boolean; blocker?: boolean } = {}): JuggleWorkHostMarketplaceMigrationPlan {
  const blocker = { workspaceId: "workspace-b", code: "modified_file", resource: ".opencode/hooks/b.json", message: "modified" };
  return {
    pluginId: "desktop-plugin",
    packageDigest: "package-digest",
    registryRevision: 1,
    workspaces: [
      { workspaceId: "workspace-a", label: "Alpha workspace", path: "/alpha", recordDigest: "digest-a", resources: [{ kind: "file", target: "a", digest: "a" }], blockers: [], migratable: true },
      { workspaceId: "workspace-b", label: "Beta workspace", path: "/beta", recordDigest: "digest-b", resources: [{ kind: "file", target: "b", digest: "b" }, { kind: "mcp", target: "service", digest: "c" }], blockers: input.blocker ? [{ code: blocker.code, resource: blocker.resource, message: blocker.message }] : [], migratable: !input.blocker },
    ],
    blockers: input.blocker ? [blocker] : [],
    migratable: input.migratable ?? !input.blocker,
    fingerprint: "fingerprint",
    migrationToken: "token",
  };
}

function resolvedDesktopPlugin(plugin: ReturnType<CloudMarketplacesViewProps["extensions"]["cloudOrgPlugins"]>[number]) {
  return {
    plugin,
    memberships: [{
      id: "membership-hook",
      pluginId: plugin.id,
      configObjectId: "hook-1",
      configObject: {
        id: "hook-1",
        objectType: "hook" as const,
        title: "Desktop hook",
        description: null,
        currentFileName: "hook.json",
        currentFileExtension: "json",
        currentRelativePath: ".opencode/hooks/hook.json",
        status: "active",
        updatedAt: null,
        latestVersion: {
          id: "hook-version-1",
          rawSourceText: "{}",
          normalizedPayloadJson: null,
          sourceRevisionRef: null,
          createdAt: null,
        },
      },
    }],
  };
}

describe("Marketplace source surfaces", () => {
  test("public is available signed out, without org status, sync, or legacy filters", async () => {
    await act(async () => {
      cloud.setIsSignedIn(false);
      cloud.setActiveOrganization(null);
    });
    await render({ builtInExtensionsDisabled: true });
    expect(text()).toContain("Public built-in");
    expect(text()).not.toContain("Organization built-in");
    expect(text()).not.toContain("Global local spec");
    expect(text()).not.toContain("Organization readiness failed");
    expect(text()).not.toContain(t("marketplace.signin_hint"));
    expect(text()).not.toContain(t("marketplace.filter_all"));
    expect(header().props.description).toBe(t("customization.public_description"));
    expect(header().props.organizationName).toBe("Supplied team");
    expect(renderer!.root.findAllByType("button").find((button) => button.children.includes("Public built-in"))!.props.disabled).toBe(true);
    await act(async () => header().props.onRefresh());
    expect(refresh).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
    await act(async () => header().props.onSourceChange("personal"));
    expect(sourceChange).toHaveBeenCalledWith("personal");
    await act(async () => renderer!.root.findByType("input").props.onChange({ currentTarget: { value: "missing" } }));
    expect(text()).toContain(t("marketplace.no_match"));
  });

  test("personal is read-only parent inventory and has a signed-out empty state", async () => {
    await act(async () => cloud.setIsSignedIn(false));
    await render({ source: "personal" });
    expect(text()).toContain("User-enabled built-in");
    expect(text()).toContain("Global local spec");
    expect(text()).not.toContain("Organization built-in");
    expect(text()).not.toContain("Public built-in");
    expect(text()).not.toContain("Organization readiness failed");
    expect(text()).not.toContain(t("marketplace.signin_hint"));
    // Refresh, source tabs, two detail cards, and one installed-actions trigger per card.
    expect(renderer!.root.findAllByType("button")).toHaveLength(8);
    expect(props.extensions.importCloudOrgPlugin).not.toHaveBeenCalled();
    await render({ personalPlugins: [] });
    expect(text()).toContain(t("customization.empty_source"));
  });

  test("shows Add for an uninstalled host package, resolves the latest Den details, and confirms executable content", async () => {
    const marketplacePlugin = [{
      id: "desktop-plugin",
      name: "Desktop plugin",
      description: "Needs workspace installation",
      memberCount: 1,
      updatedAt: "2026-10-14T00:00:00Z",
      status: "active",
      componentCounts: { hook: 1 },
      extension: { sourceFormat: "opencode-plugin" },
      cloudReadiness: { state: "desktop_only", hasInstructional: false, connections: [], components: [] },
    }] as unknown as ReturnType<CloudMarketplacesViewProps["extensions"]["cloudOrgPlugins"]>;
    const resolved = resolvedDesktopPlugin(marketplacePlugin[0]!);
    const resolvePlugin = mock(async () => resolved);
    cloud.client.getOrgPluginResolved = resolvePlugin as typeof cloud.client.getOrgPluginResolved;
    const host = hostCatalog();
    await render({
      source: "organization",
      applicationCatalog: host,
      extensions: {
        ...props.extensions,
        cloudOrgPlugins: () => marketplacePlugin,
      },
    });
    const add = renderer!.root.findByProps({ "aria-label": t("marketplace.install_plugin") });
    await act(async () => add.props.onClick({ stopPropagation: () => {} }));
    expect(resolvePlugin).toHaveBeenCalledTimes(1);
    expect(confirmExecutable).toHaveBeenCalledWith(t("marketplace.host_executable_confirm", { name: "Desktop plugin" }));
    expect(host.put).toHaveBeenCalledWith("organization-plugins", resolved, { confirmExecutable: true });
    expect(props.extensions.importCloudOrgPlugin).not.toHaveBeenCalled();
    expect(text()).not.toContain("detail-page");
  });

  test("cancels workspace-copy migration without commit or optimistic mutation", async () => {
    const marketplacePlugin = [{
      id: "desktop-plugin", name: "Desktop plugin", description: "Local copies", memberCount: 1,
      updatedAt: "revision-1", status: "active", componentCounts: { hook: 1 },
      extension: { sourceFormat: "opencode-plugin" },
      cloudReadiness: { state: "desktop_only", hasInstructional: false, connections: [], components: [] },
    }] as unknown as ReturnType<CloudMarketplacesViewProps["extensions"]["cloudOrgPlugins"]>;
    const resolved = resolvedDesktopPlugin(marketplacePlugin[0]!);
    cloud.client.getOrgPluginResolved = mock(async () => resolved) as typeof cloud.client.getOrgPluginResolved;
    const host = hostCatalog();
    const plan = migrationPlan();
    const packageInput = { ...hostMarketplacePackageFromDenResolved("organization-plugins", resolved), confirmedExecutableRevision: "revision-1" };
    host.put.mockImplementation(async () => { throw new HostMarketplaceMigrationRequiredError({ scope: host.snapshot.scope!, package: packageInput, plan }); });
    confirmExecutable.mockReturnValueOnce(true).mockReturnValueOnce(false);
    await render({ source: "organization", applicationCatalog: host, extensions: { ...props.extensions, cloudOrgPlugins: () => marketplacePlugin } });
    const refreshCallsBeforeCancel = host.refresh.mock.calls.length;

    await act(async () => renderer!.root.findByProps({ "aria-label": t("marketplace.install_plugin") }).props.onClick({ stopPropagation: () => {} }));

    expect(confirmExecutable).toHaveBeenCalledTimes(2);
    expect(confirmExecutable.mock.calls[1]?.[0]).toContain("Alpha workspace: 1 local resource");
    expect(confirmExecutable.mock.calls[1]?.[0]).toContain("Beta workspace: 2 local resources");
    expect(confirmExecutable.mock.calls[1]?.[0]).toContain("All local copies listed above will be removed");
    expect(host.migrate).not.toHaveBeenCalled();
    expect(host.refresh).toHaveBeenCalledTimes(refreshCallsBeforeCancel);
    expect(success).not.toHaveBeenCalled();
    expect(text()).not.toContain(t("marketplace.host_migration_failed"));
  });

  test("confirms and commits all workspace copies before reporting a global migration", async () => {
    const marketplacePlugin = [{
      id: "desktop-plugin", name: "Desktop plugin", description: "Local copies", memberCount: 1,
      updatedAt: "revision-1", status: "active", componentCounts: { hook: 1 },
      extension: { sourceFormat: "opencode-plugin" },
      cloudReadiness: { state: "desktop_only", hasInstructional: false, connections: [], components: [] },
    }] as unknown as ReturnType<CloudMarketplacesViewProps["extensions"]["cloudOrgPlugins"]>;
    const resolved = resolvedDesktopPlugin(marketplacePlugin[0]!);
    cloud.client.getOrgPluginResolved = mock(async () => resolved) as typeof cloud.client.getOrgPluginResolved;
    const host = hostCatalog();
    const plan = migrationPlan();
    const request = {
      scope: host.snapshot.scope!,
      package: { ...hostMarketplacePackageFromDenResolved("organization-plugins", resolved), confirmedExecutableRevision: "revision-1" },
      plan,
    };
    host.put.mockImplementation(async () => { throw new HostMarketplaceMigrationRequiredError(request); });
    await render({ source: "organization", applicationCatalog: host, extensions: { ...props.extensions, cloudOrgPlugins: () => marketplacePlugin } });

    await act(async () => renderer!.root.findByProps({ "aria-label": t("marketplace.install_plugin") }).props.onClick({ stopPropagation: () => {} }));

    expect(host.migrate).toHaveBeenCalledWith(request);
    expect(success).toHaveBeenCalledWith(t("marketplace.host_migration_success", { name: "Desktop plugin" }));
    expect(success).not.toHaveBeenCalledWith(t("marketplace.host_install_success", { name: "Desktop plugin" }));
  });

  test("shows localized migration blockers and never asks to commit", async () => {
    const marketplacePlugin = [{
      id: "desktop-plugin", name: "Desktop plugin", description: "Blocked copy", memberCount: 1,
      updatedAt: "revision-1", status: "active", componentCounts: { hook: 1 },
      extension: { sourceFormat: "opencode-plugin" },
      cloudReadiness: { state: "desktop_only", hasInstructional: false, connections: [], components: [] },
    }] as unknown as ReturnType<CloudMarketplacesViewProps["extensions"]["cloudOrgPlugins"]>;
    const resolved = resolvedDesktopPlugin(marketplacePlugin[0]!);
    cloud.client.getOrgPluginResolved = mock(async () => resolved) as typeof cloud.client.getOrgPluginResolved;
    const host = hostCatalog();
    const plan = migrationPlan({ blocker: true });
    const packageInput = { ...hostMarketplacePackageFromDenResolved("organization-plugins", resolved), confirmedExecutableRevision: "revision-1" };
    host.put.mockImplementation(async () => { throw new HostMarketplaceMigrationRequiredError({ scope: host.snapshot.scope!, package: packageInput, plan }); });
    await render({ source: "organization", applicationCatalog: host, extensions: { ...props.extensions, cloudOrgPlugins: () => marketplacePlugin } });

    await act(async () => renderer!.root.findByProps({ "aria-label": t("marketplace.install_plugin") }).props.onClick({ stopPropagation: () => {} }));

    expect(confirmExecutable).toHaveBeenCalledTimes(1);
    expect(host.migrate).not.toHaveBeenCalled();
    expect(text()).toContain(t("marketplace.host_migration_blocked"));
    expect(text()).toContain("Beta workspace");
    expect(text()).toContain(t("marketplace.host_migration_blocker_file", { resource: ".opencode/hooks/b.json" }));
  });

  test("reports a stale migration safely and does not claim success", async () => {
    const marketplacePlugin = [{
      id: "desktop-plugin", name: "Desktop plugin", description: "Stale copy", memberCount: 1,
      updatedAt: "revision-1", status: "active", componentCounts: { hook: 1 },
      extension: { sourceFormat: "opencode-plugin" },
      cloudReadiness: { state: "desktop_only", hasInstructional: false, connections: [], components: [] },
    }] as unknown as ReturnType<CloudMarketplacesViewProps["extensions"]["cloudOrgPlugins"]>;
    const resolved = resolvedDesktopPlugin(marketplacePlugin[0]!);
    cloud.client.getOrgPluginResolved = mock(async () => resolved) as typeof cloud.client.getOrgPluginResolved;
    const host = hostCatalog();
    const request = {
      scope: host.snapshot.scope!,
      package: { ...hostMarketplacePackageFromDenResolved("organization-plugins", resolved), confirmedExecutableRevision: "revision-1" },
      plan: migrationPlan(),
    };
    host.put.mockImplementation(async () => { throw new HostMarketplaceMigrationRequiredError(request); });
    host.migrate.mockImplementation(async () => { throw new JuggleWorkServerError(409, "host_marketplace_migration_plan_stale", "stale"); });
    await render({ source: "organization", applicationCatalog: host, extensions: { ...props.extensions, cloudOrgPlugins: () => marketplacePlugin } });

    await act(async () => renderer!.root.findByProps({ "aria-label": t("marketplace.install_plugin") }).props.onClick({ stopPropagation: () => {} }));

    expect(host.migrate).toHaveBeenCalledWith(request);
    expect(text()).toContain(t("marketplace.host_migration_stale"));
    expect(success).not.toHaveBeenCalled();
  });

  test("does not expose Add for pure Cloud packages or read-only host discovery", async () => {
    const pureCloud = [{
      id: "cloud-only",
      name: "Cloud only",
      description: "Runs in Connect",
      memberCount: 1,
      updatedAt: "2026-10-14T00:00:00Z",
      status: "active",
      componentCounts: { mcp: 1 },
      cloudReadiness: {
        state: "ready",
        hasInstructional: false,
        connections: [],
        components: [{ configObjectId: "mcp-1", serverName: "cloud", delivery: "cloud", url: "https://example.test/mcp" }],
      },
    }] as unknown as ReturnType<CloudMarketplacesViewProps["extensions"]["cloudOrgPlugins"]>;
    await render({ source: "organization", applicationCatalog: hostCatalog(), extensions: { ...props.extensions, cloudOrgPlugins: () => pureCloud } });
    expect(renderer!.root.findAllByProps({ "aria-label": t("marketplace.install_plugin") })).toHaveLength(0);

    const desktop = [{ ...pureCloud[0]!, id: "desktop-only", name: "Desktop only", componentCounts: { hook: 1 }, cloudReadiness: { state: "desktop_only", hasInstructional: false, connections: [], components: [] } }] as unknown as typeof pureCloud;
    await render({ applicationCatalog: hostCatalog({ write: false }), extensions: { ...props.extensions, cloudOrgPlugins: () => desktop } });
    expect(renderer!.root.findAllByProps({ "aria-label": t("marketplace.install_plugin") })).toHaveLength(0);
  });

  test("keeps organization discovery visible without Add when host integration is unavailable", async () => {
    const desktop = [{
      ...plugins[0],
      id: "unsupported-host-plugin",
      name: "Unsupported host plugin",
      extension: { ...plugins[0].extension, sourceFormat: "opencode-plugin" },
      componentCounts: { hook: 1 },
      cloudReadiness: { state: "desktop_only", hasInstructional: false, connections: [], components: [] },
    }] as unknown as ReturnType<CloudMarketplacesViewProps["extensions"]["cloudOrgPlugins"]>;
    const errorHint = t("marketplace.managed_host_unsupported");

    await render({
      source: "organization",
      applicationCatalog: true,
      errorHint,
      extensions: { ...props.extensions, cloudOrgPlugins: () => desktop },
    });

    expect(text()).toContain("Unsupported host plugin");
    expect(text()).toContain(errorHint);
    expect(renderer!.root.findAllByProps({ "aria-label": t("marketplace.install_plugin") })).toHaveLength(0);
  });

  test("uses host installation records for overflow and removes through the host", async () => {
    const marketplacePlugin = [{
      id: "desktop-plugin",
      name: "Desktop plugin",
      description: "Installed globally",
      memberCount: 1,
      updatedAt: "revision-1",
      status: "active",
      componentCounts: { skill: 1 },
      cloudReadiness: { state: "desktop_only", hasInstructional: true, connections: [], components: [] },
    }] as unknown as ReturnType<CloudMarketplacesViewProps["extensions"]["cloudOrgPlugins"]>;
    const host = hostCatalog({ installations: [{
      pluginId: "desktop-plugin",
      marketplaceId: "organization-plugins",
      name: "Desktop plugin",
      description: "Installed globally",
      packageRevision: "revision-1",
      packageDigest: "digest",
      status: "installed",
      resources: [],
      installedAt: 1,
      updatedAt: 1,
    }] });
    await render({ source: "organization", applicationCatalog: host, extensions: { ...props.extensions, cloudOrgPlugins: () => marketplacePlugin } });
    expect(renderer!.root.findAllByProps({ "aria-label": t("marketplace.plugin_actions") }).length).toBeGreaterThan(0);
    expect(renderer!.root.findAllByProps({ "aria-label": t("marketplace.install_plugin") })).toHaveLength(0);
    await act(async () => renderer!.root.findByType(ExtensionCard).props.onClick());
    await act(async () => renderer!.root.findByType(MarketplacePackageDetailModal).props.onRemovePlugin("desktop-plugin", "Desktop plugin"));
    expect(confirmExecutable).toHaveBeenCalledWith(t("marketplace.host_uninstall_confirm", { name: "Desktop plugin", count: 0 }));
    expect(host.delete).toHaveBeenCalledWith("desktop-plugin");
    expect(props.extensions.removeCloudOrgPlugin).not.toHaveBeenCalled();
  });

  test("cancels host uninstall before deleting or entering a busy state", async () => {
    const marketplacePlugin = [{
      id: "desktop-plugin",
      name: "Desktop plugin",
      description: "Installed globally",
      memberCount: 1,
      updatedAt: "revision-1",
      status: "active",
      componentCounts: { hook: 1 },
      cloudReadiness: { state: "desktop_only", hasInstructional: false, connections: [], components: [] },
    }] as unknown as ReturnType<CloudMarketplacesViewProps["extensions"]["cloudOrgPlugins"]>;
    const host = hostCatalog({ installations: [{
      pluginId: "desktop-plugin",
      marketplaceId: "organization-plugins",
      name: "Desktop plugin",
      description: "Installed globally",
      packageRevision: "revision-1",
      packageDigest: "digest",
      status: "installed",
      resources: [{ kind: "file", componentId: "hook-1", target: ".opencode/hooks/hook.json", digest: "resource-digest" }],
      installedAt: 1,
      updatedAt: 1,
    }] });
    confirmExecutable.mockReturnValueOnce(false);
    await render({ source: "organization", applicationCatalog: host, extensions: { ...props.extensions, cloudOrgPlugins: () => marketplacePlugin } });
    await act(async () => renderer!.root.findByType(ExtensionCard).props.onClick());
    await act(async () => renderer!.root.findByType(MarketplacePackageDetailModal).props.onRemovePlugin("desktop-plugin", "Desktop plugin"));
    expect(confirmExecutable).toHaveBeenCalledWith(t("marketplace.host_uninstall_confirm", { name: "Desktop plugin", count: 1 }));
    expect(host.delete).not.toHaveBeenCalled();
    expect(renderer!.root.findByType(MarketplacePackageDetailModal).props.lifecycle.state).toBe("current");
  });

  test("renders a removed-catalog installation from the host registry and uninstalls without Den resolution", async () => {
    const resolvePlugin = mock(async () => { throw new Error("Removed plugins cannot resolve"); });
    cloud.client.getOrgPluginResolved = resolvePlugin as typeof cloud.client.getOrgPluginResolved;
    const host = hostCatalog({ installations: [{
      pluginId: "removed-plugin",
      marketplaceId: "retired-marketplace",
      name: "Recorded plugin name",
      description: "Recorded registry description",
      packageRevision: "recorded-revision-7",
      packageDigest: "digest",
      status: "repair_required",
      resources: [
        { kind: "file", componentId: "hook-1", target: ".opencode/hooks/removed.json", digest: "file-digest" },
        { kind: "mcp", componentId: "mcp-1", target: "removed-server", digest: "mcp-digest" },
      ],
      installedAt: 1,
      updatedAt: 2,
      repair: { operation: "install", cause: "Recorded repair cause", resources: ["removed-server"], recordedAt: 2 },
    }] });
    await render({
      source: "organization",
      applicationCatalog: host,
      extensions: { ...props.extensions, cloudOrgPlugins: () => [] },
      detailRequest: { id: "cloud-plugin:removed-plugin", nonce: 1 },
    });

    expect(text()).toContain("Recorded plugin name");
    expect(text()).toContain("Recorded registry description");
    expect(text()).toContain("recorded-revision-7");
    expect(text()).toContain("Recorded repair cause");
    expect(text()).toContain(".opencode/hooks/removed.json");
    expect(text()).toContain("removed-server");
    expect(resolvePlugin).not.toHaveBeenCalled();

    const uninstall = renderer!.root.findAllByType("button").find((button) => button.children.includes(t("marketplace.uninstall_plugin")))!;
    await act(async () => uninstall.props.onClick());
    expect(confirmExecutable).toHaveBeenCalledWith(t("marketplace.host_uninstall_confirm", { name: "Recorded plugin name", count: 2 }));
    expect(host.delete).toHaveBeenCalledWith("removed-plugin");
    expect(resolvePlugin).not.toHaveBeenCalled();
  });

  test("does not duplicate a host installation when the Den catalog still contains the plugin", async () => {
    const marketplacePlugin = [{
      ...plugins[0],
      id: "same-plugin",
      name: "Catalog plugin",
      description: "Catalog description",
      componentCounts: { hook: 1 },
      extension: { sourceFormat: "opencode-plugin" },
      cloudReadiness: { state: "desktop_only", hasInstructional: false, connections: [], components: [] },
    }] as unknown as ReturnType<CloudMarketplacesViewProps["extensions"]["cloudOrgPlugins"]>;
    const host = hostCatalog({ installations: [{
      pluginId: "same-plugin",
      marketplaceId: "organization-plugins",
      name: "Stale recorded name",
      description: "Stale recorded description",
      packageRevision: "revision-1",
      packageDigest: "digest",
      status: "installed",
      resources: [],
      installedAt: 1,
      updatedAt: 1,
    }] });
    await render({ source: "organization", applicationCatalog: host, extensions: { ...props.extensions, cloudOrgPlugins: () => marketplacePlugin } });

    expect(renderer!.root.findAllByType(ExtensionCard)).toHaveLength(1);
    expect(renderer!.root.findByType(ExtensionCard).props.name).toBe("Catalog plugin");
    expect(text()).not.toContain("Stale recorded name");
  });

  test("public built-ins are installed actions, never Add actions", async () => {
    await render({ setBuiltInEnabled: mock(() => {}) });
    const buttons = renderer!.root.findAllByType("button");
    expect(buttons.filter((button) => button.props["aria-label"] === t("marketplace.plugin_actions"))).toHaveLength(1);
    expect(buttons.filter((button) => button.props["aria-label"] === t("marketplace.install_plugin"))).toHaveLength(0);
    expect(renderer!.root.findByType(ExtensionCard).props.connected).toBe(false);
    expect(renderer!.root.findByType(ExtensionCard).props.statusBadge).toBe("icon-only");
  });

  test("Add and overflow plugin actions use the same top-right geometry", async () => {
    const desktopPlugin = [{
      ...plugins[0], id: "available-plugin", name: "Available plugin",
      extension: { ...plugins[0].extension, sourceFormat: "opencode-plugin" },
      componentCounts: { hook: 1 },
      cloudReadiness: { state: "desktop_only", hasInstructional: false, connections: [], components: [] },
    }] as unknown as ReturnType<CloudMarketplacesViewProps["extensions"]["cloudOrgPlugins"]>;
    await render({ source: "organization", applicationCatalog: hostCatalog(), extensions: { ...props.extensions, cloudOrgPlugins: () => desktopPlugin } });
    const add = renderer!.root.findByProps({ "aria-label": t("marketplace.install_plugin") });
    const addClassName = add.props.className;
    expect(add.parent?.props.className).toContain("absolute right-2.5 top-2.5");
    expect(add.parent?.props.className).toContain("size-8");

    await render({ source: "public" });
    const overflow = renderer!.root.findByProps({ "aria-label": t("marketplace.plugin_actions") });
    const overflowContainer = renderer!.root.findAll((node) => typeof node.props.className === "string" && node.props.className.includes("absolute right-2.5 top-2.5") && node.findAllByProps({ "aria-label": t("marketplace.plugin_actions") }).length > 0)[0];
    expect(overflowContainer?.props.className).toContain("absolute right-2.5 top-2.5");
    expect(overflowContainer?.props.className).toContain("size-8");
    expect(overflow.props.className).toBe(addClassName);
  });

  test("application catalog omits redundant delivery copy for desktop organization plugins", async () => {
    const desktopPlugin = [{
      ...plugins[0],
      id: "desktop-plugin",
      name: "Desktop plugin",
      extension: { ...plugins[0].extension, sourceFormat: "opencode-plugin" },
      cloudReadiness: { state: "desktop_only", hasInstructional: false, connections: [], components: [] },
    }] as unknown as typeof plugins;
    await render({ source: "organization", extensions: { ...props.extensions, cloudOrgPlugins: () => desktopPlugin } });
    const card = renderer!.root.findByType(ExtensionCard);
    expect(card.props.actionLabel).not.toBe(t("marketplace.delivery_desktop_only"));
    expect(card.props.actionLabel).toBeUndefined();
  });

  test("an unready built-in Enable menu action opens its detail page and explains the missing setup", async () => {
    const voice = JUGGLEWORK_EXTENSION_CATALOG.find((entry) => entry.id === "jugglework-voice")!;
    const setEnabled = mock(() => {});
    const openDetail = mock(() => {});
    requestBuiltInEnabled({
      source: "built-in",
      marketplaceId: "jugglework-builtins",
      marketplaceName: "JuggleWork Built-ins",
      entry: voice,
      status: "installed",
      active: false,
      setupReady: false,
      unmetRequirements: ["OpenAI API key"],
      searchableText: "voice mode",
    }, true, setEnabled, openDetail);

    expect(openDetail).toHaveBeenCalledTimes(1);
    expect(setEnabled).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledTimes(1);
  });

  test("organization gates cloud rows and does not mix in public or personal inventory", async () => {
    await act(async () => cloud.setIsSignedIn(false));
    await render({ source: "organization" });
    expect(text()).toContain(t("marketplace.signin_hint"));
    expect(text()).not.toContain("Organization built-in");
    await act(async () => cloud.setIsSignedIn(true));
    expect(text()).toContain("Organization built-in");
    expect(text()).not.toContain("Public built-in");
    expect(text()).not.toContain("Global local spec");
    expect(sync).not.toHaveBeenCalled();
  });

  test("discarded refresh success cannot toast or refresh connectors after switching source", async () => {
    await render({ source: "organization" });
    const pending = deferred();
    load = () => pending.promise;
    await act(async () => header().props.onRefresh());
    expect(header().props.busy).toBe(true);
    const connectorCalls = connectors.mock.calls.length;
    await render({ source: "public" });
    expect(header().props.busy).toBe(false);
    await act(async () => pending.resolve());
    expect(info).not.toHaveBeenCalled();
    expect(connectors).toHaveBeenCalledTimes(connectorCalls);
    expect(text()).not.toContain("Organization readiness failed");
  });

  test("old-org failure cannot clear new-org loading or leak an error", async () => {
    await render({ source: "organization" });
    const old = deferred();
    load = () => old.promise;
    await act(async () => header().props.onRefresh());
    const current = deferred();
    load = () => current.promise;
    await act(async () => cloud.setActiveOrganization({ id: "org-b", name: "Team B", slug: "team-b", role: "member" }));
    await act(async () => old.reject(new Error("Stale org error")));
    expect(header().props.busy).toBe(true);
    expect(text()).not.toContain("Stale org error");
    await act(async () => current.resolve());
    expect(header().props.busy).toBe(false);
    expect(info).not.toHaveBeenCalled();
  });

  test("a current manual refresh still reports success", async () => {
    await render({ source: "organization" });
    await act(async () => header().props.onRefresh());
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]).toEqual(["Loaded 1 marketplace extension for Team A."]);
    expect(header().props.busy).toBe(false);
  });

  test("unmount invalidates an in-flight manual refresh", async () => {
    await render({ source: "organization" });
    const pending = deferred();
    load = () => pending.promise;
    await act(async () => header().props.onRefresh());
    const connectorCalls = connectors.mock.calls.length;
    await act(async () => renderer!.unmount());
    renderer = undefined;
    await act(async () => pending.resolve());
    expect(info).not.toHaveBeenCalled();
    expect(connectors).toHaveBeenCalledTimes(connectorCalls);
  });
});

describe("Standalone plugin inline details", () => {
  const back = async () => {
    await act(async () => renderer!.root.findAllByType("button").find((button) => button.children.includes("Back"))!.props.onClick());
  };

  test("built-in cards replace the list, preserve config slots, and report Back", async () => {
    const changed = mock(() => {});
    const setEnabled = mock(() => {});
    const browser = JUGGLEWORK_EXTENSION_CATALOG.find((entry) => entry.id === "jugglework-browser")!;
    await render({
      onDetailOpenChange: changed,
      configSlotForBuiltIn: () => <div>Built-in configuration</div>,
      isBuiltInConnected: () => true,
      setBuiltInEnabled: setEnabled,
      builtInEntries: [{ ...browser, id: "public", name: "Public built-in", description: "Public description" }],
    });
    await act(async () => renderer!.root.findAllByType("button").find((button) => button.children.includes("Public built-in"))!.props.onClick());
    expect(renderer!.root.findAllByType(CatalogHeader)).toHaveLength(0);
    const detail = renderer!.root.findByType(ExtensionDetailModal);
    expect(detail.props.presentation).toBe("page");
    expect(detail.props.onUninstall).toBeUndefined();
    expect(renderer!.root.findAllByProps({ role: "dialog" })).toHaveLength(0);
    expect(text()).toContain("Built-in configuration");
    const disable = renderer!.root.findAllByType("button").find((button) => button.children.includes(t("marketplace.disable_plugin")))!;
    await act(async () => disable.props.onClick());
    expect(setEnabled).toHaveBeenCalledWith(expect.objectContaining({ name: "Public built-in" }), false);
    expect(changed).toHaveBeenLastCalledWith(true);
    await back();
    expect(renderer!.root.findAllByType(CatalogHeader)).toHaveLength(1);
    expect(changed).toHaveBeenLastCalledWith(false);
  });

  test("sidebar builtin IDs ignore search and nonce can reopen after Back", async () => {
    await render({ searchValue: "no match", detailRequest: { id: "builtin:public", nonce: 1 } });
    expect(text()).toContain("detail-page");
    await back();
    expect(text()).not.toContain("detail-page");
    await render();
    expect(text()).not.toContain("detail-page");
    await render({ detailRequest: { id: "builtin:public", nonce: 2 } });
    expect(text()).toContain("detail-page");
  });

  test("Windows Computer Use detail uses the native desktop toggle in the header", async () => {
    const invokeDesktop = mock(async (_name: string, request: {enabled?: boolean}) => ({enabled:request.enabled ?? false,available:true,blocked:false}));
    Object.defineProperty(window, "__JUGGLEWORK_ELECTRON__", { value: { meta: { platform: "windows" }, invokeDesktop } });
    const entry = JUGGLEWORK_EXTENSION_CATALOG.find(candidate => candidate.id === "computer-use")!;
    await render({
      builtInEntries: [entry],
      configSlotForBuiltIn: () => <div>native-settings</div>,
      setBuiltInEnabled: mock(() => {}),
      detailRequest: { id: "builtin:computer-use", nonce: 1 },
    });
    const detail = renderer!.root.findByType(ExtensionDetailModal);
    expect(detail.props.onConnect).toBeUndefined();
    expect(detail.props.onUninstall).toBeUndefined();
    expect(detail.props.configSlot.props.children.props.children).toBe("native-settings");
    expect(detail.props.setupInstructions).not.toMatch(/MCP|pair|配对/);
    expect(detail.props.resourceLabels).toEqual([]);
    expect(detail.props.contributionLabels).toEqual([]);
    const header = () => renderer!.root.findAllByType("button").filter(button => button.props["data-cua-action"]);
    expect(header()).toHaveLength(1);
    expect(header()[0].children).toContain(t("marketplace.enable_plugin"));
    await act(async()=>header()[0].props.onClick({isTrusted:true}));
    expect(header()[0].children).toContain(t("marketplace.disable_plugin"));
  });

  test("Computer Use detail blocks Enable until MCP and permissions are ready", async () => {
    const setEnabled = mock(() => {});
    const computerUse = JUGGLEWORK_EXTENSION_CATALOG.find((entry) => entry.id === "computer-use")!;
    await render({
      builtInEntries: [computerUse],
      setBuiltInEnabled: setEnabled,
      detailRequest: { id: "builtin:computer-use", nonce: 1 },
    });

    const detail = renderer!.root.findByType(ExtensionDetailModal);
    expect(detail.props.onConnect).toBeUndefined();
    const enable = renderer!.root.findAllByType("button").find((button) => button.children.includes(t("marketplace.enable_plugin")))!;
    await act(async () => enable.props.onClick());
    expect(setEnabled).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledTimes(1);
  });

  test.each(["jugglework-voice", "google-workspace", "ollama"])("%s detail keeps an unconfigured plugin disabled and explains why", async (id) => {
    const entry = JUGGLEWORK_EXTENSION_CATALOG.find((candidate) => candidate.id === id)!;
    const setEnabled = mock(() => {});
    await render({
      builtInEntries: [entry],
      setBuiltInEnabled: setEnabled,
      detailRequest: { id: `builtin:${id}`, nonce: 1 },
    });

    expect(renderer!.root.findByType(ExtensionDetailModal).props.onConnect).toBeUndefined();
    const enable = renderer!.root.findAllByType("button").find((button) => button.children.includes(t("marketplace.enable_plugin")))!;
    await act(async () => enable.props.onClick());
    expect(setEnabled).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["jugglework-voice", "marketplace.configuration_enabled"],
    ["google-workspace", "marketplace.configuration_connected"],
  ] as const)("%s uses an icon-only status and opens details without enabling", async (id, readyLabel) => {
    const entry = JUGGLEWORK_EXTENSION_CATALOG.find((candidate) => candidate.id === id)!;
    const setEnabled = mock(() => {});
    const configSlotForBuiltIn = () => <div>Setup panel</div>;
    await render({ builtInEntries: [entry], setBuiltInEnabled: setEnabled, configSlotForBuiltIn });
    const findCard = () => renderer!.root.findByType(ExtensionCard);
    expect(findCard().props.actionLabel).toBeUndefined();
    expect(findCard().props.statusBadge).toBe("icon-only");
    expect(findCard().props.connected).toBe(false);
    expect(renderer!.root.findAllByProps({ "aria-label": t("marketplace.plugin_actions") })).toHaveLength(0);

    await render({ isBuiltInConnected: () => true,
      enablementContext: { configuredEnvKeys: new Set(["OPENAI_API_KEY"]), isToggleEnabled: () => true } });
    expect(findCard().props.actionLabel).toBeUndefined();
    expect(findCard().props.connected).toBe(true);
    await act(async () => findCard().props.onClick());
    expect(renderer!.root.findByType(ExtensionDetailModal).props.connectedLabel).toBe(t(readyLabel));
    expect(text()).toContain("Setup panel");
    expect(setEnabled).not.toHaveBeenCalled();
  });

  test("Voice Mode enables from the page header only after its API key is configured", async () => {
    const entry = JUGGLEWORK_EXTENSION_CATALOG.find((candidate) => candidate.id === "jugglework-voice")!;
    const setEnabled = mock(() => {});
    await render({
      builtInEntries: [entry],
      enablementContext: { configuredEnvKeys: new Set(["OPENAI_API_KEY"]), isToggleEnabled: () => false },
      setBuiltInEnabled: setEnabled,
      detailRequest: { id: "builtin:jugglework-voice", nonce: 1 },
    });

    const enable = renderer!.root.findAllByType("button").find((button) => button.children.includes(t("marketplace.enable_plugin")))!;
    await act(async () => enable.props.onClick());
    expect(setEnabled).toHaveBeenCalledWith(entry, true);
    expect(warning).not.toHaveBeenCalled();
  });

  test("Google Workspace enables only after its account connection is ready", async () => {
    const entry = JUGGLEWORK_EXTENSION_CATALOG.find((candidate) => candidate.id === "google-workspace")!;
    const setEnabled = mock(() => {});
    await render({
      builtInEntries: [entry],
      isBuiltInConnected: () => true,
      setBuiltInEnabled: setEnabled,
      detailRequest: { id: "builtin:google-workspace", nonce: 1 },
    });

    const enable = renderer!.root.findAllByType("button").find((button) => button.children.includes(t("marketplace.enable_plugin")))!;
    await act(async () => enable.props.onClick());
    expect(setEnabled).toHaveBeenCalledWith(entry, true);
    expect(warning).not.toHaveBeenCalled();
  });

  test("Ollama enables only after its provider configuration is ready", async () => {
    const entry = JUGGLEWORK_EXTENSION_CATALOG.find((candidate) => candidate.id === "ollama")!;
    const setEnabled = mock(() => {});
    await render({
      builtInEntries: [entry],
      enablementContext: { connectedProviders: new Set(["ollama"]), isToggleEnabled: () => false },
      setBuiltInEnabled: setEnabled,
      detailRequest: { id: "builtin:ollama", nonce: 1 },
    });

    const enable = renderer!.root.findAllByType("button").find((button) => button.children.includes(t("marketplace.enable_plugin")))!;
    await act(async () => enable.props.onClick());
    expect(setEnabled).toHaveBeenCalledWith(entry, true);
    expect(warning).not.toHaveBeenCalled();
  });

  test("page requests retain built-in policy gates and close on scope change or unmount", async () => {
    const changed = mock(() => {});
    const enable = mock(() => {});
    await render({ builtInExtensionsDisabled: true, setBuiltInEnabled: enable, onDetailOpenChange: changed, detailRequest: { id: "builtin:public", nonce: 1 } });
    const detail = renderer!.root.findByType(ExtensionDetailModal);
    expect(detail.props.disabledReason).toBe("Disabled by organization");
    expect(detail.props.onConnect).toBeUndefined();
    expect(detail.props.onUninstall).toBeUndefined();
    await render({ workspaceKey: "other-workspace" });
    expect(text()).not.toContain("detail-page");
    expect(changed).toHaveBeenLastCalledWith(false);
    await render({ detailRequest: { id: "builtin:public", nonce: 2 } });
    expect(changed).toHaveBeenLastCalledWith(true);
    await act(async () => renderer!.unmount());
    renderer = undefined;
    expect(changed).toHaveBeenLastCalledWith(false);
    expect(enable).not.toHaveBeenCalled();
  });

  test("pending requests wait for inventory and personal IDs use the supplied value", async () => {
    const personalPlugins = props.personalPlugins;
    await render({ source: "personal", personalPlugins: [], searchValue: "no match", detailRequest: { id: "local", nonce: 1 } });
    expect(text()).not.toContain("detail-page");
    await render({ personalPlugins });
    expect(text()).toContain("Global local spec");
    expect(text()).toContain("local");
    expect(renderer!.root.findByType(ExtensionDetailModal).props.presentation).toBe("page");
    expect(props.extensions.importCloudOrgPlugin).not.toHaveBeenCalled();
    expect(props.extensions.removeCloudOrgPlugin).not.toHaveBeenCalled();
    await back();
    await render({ searchValue: "" });
    await act(async () => renderer!.root.findAllByType(ExtensionCard).find((card) => card.props.name === "Global local spec")!.props.onClick());
    expect(text()).toContain("detail-page");
  });

  test("cloud requests wait for loading and use cloud-plugin IDs without mutation access", async () => {
    const pending = deferred();
    load = () => pending.promise;
    const resolvePlugin = mock(async () => ({ memberships: [] }));
    cloud.client.getOrgPluginResolved = resolvePlugin as typeof cloud.client.getOrgPluginResolved;
    await render({ source: "organization", extensions: { ...props.extensions, cloudOrgPlugins: () => [] }, searchValue: "no match", detailRequest: { id: "cloud-plugin:org-builtin", nonce: 1 } });
    await render({ extensions: { ...props.extensions, cloudOrgPlugins: () => plugins } });
    expect(text()).not.toContain("detail-page");
    await act(async () => pending.resolve());
    expect(text()).toContain("Organization built-in");
    expect(renderer!.root.findByType(MarketplacePackageDetailModal).props.presentation).toBe("page");
    expect(renderer!.root.findAllByProps({ role: "dialog" })).toHaveLength(0);
    expect(props.extensions.importCloudOrgPlugin).not.toHaveBeenCalled();
    expect(props.extensions.removeCloudOrgPlugin).not.toHaveBeenCalled();
    await render({ source: "public" });
    expect(text()).not.toContain("detail-page");
  });

  test.each([{ applicationCatalog: false }, { embedded: true }])("legacy hosts keep modal presentation: %j", async (mode) => {
    await render(mode);
    await act(async () => renderer!.root.findAllByType("button").find((button) => button.children.includes("Public built-in"))!.props.onClick());
    expect(renderer!.root.findAllByType(CatalogHeader)).toHaveLength(1);
    expect(renderer!.root.findByType(ExtensionDetailModal).props.presentation).toBe("modal");
    expect(text()).not.toContain("detail-page");
  });
});
