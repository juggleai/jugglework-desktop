/** @jsxImportSource react */
import { afterEach, expect, mock, test } from "bun:test";
import TestRenderer, { act } from "react-test-renderer";

import { setLocale } from "../src/i18n";
import { SessionDesktopConfigProvider } from "../src/react-app/domains/cloud/desktop-config-provider";
import { DesktopPluginPackageNotice, useDesktopPluginPackages } from "../src/react-app/domains/settings/pages/desktop-plugin-packages-section";
import { useDesktopPluginAvailability } from "../src/react-app/shell/desktop-plugin-catalog";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
let view: TestRenderer.ReactTestRenderer | undefined;

afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

function AvailabilityProbe() {
  const plugins = useDesktopPluginAvailability();
  return <output data-reviews={plugins.allows("reviews")} data-toon={plugins.allows("toon-factory")} data-game={plugins.allows("jugglegame")} />;
}

test("design availability requires local verification, enablement and built-in permission", async () => {
  const entry = { id: "juggledesign", name: "JuggleDesign", version: "1", installedVersion: "1", verifiedInstalled: true, enabled: true };
  function Probe() {
    return <output data-design={useDesktopPluginAvailability().allows("juggledesign")} />;
  }
  async function check(change: Partial<typeof entry>, allowed = true, development = true) {
    const bridge = { desktopPluginDevelopment: development, desktopPluginCatalog: async () => ({ configured: false, entries: [{ ...entry, ...change }] }) };
    Object.defineProperty(globalThis, "window", { configurable: true, value: { __JUGGLEWORK_ELECTRON__: bridge } });
    await act(async () => {
      view?.unmount();
      view = TestRenderer.create(<SessionDesktopConfigProvider config={{ allowBuiltInExtensions: allowed }}><Probe /></SessionDesktopConfigProvider>);
    });
    return view!.root.findByType("output").props["data-design"];
  }
  expect(await check({})).toBe(true);
  expect(await check({}, false)).toBe(false);
  expect(await check({ enabled: undefined }, true, false)).toBe(true);
  expect(await check({ enabled: false }, true, false)).toBe(false);
  expect(await check({ verifiedInstalled: false }, true, false)).toBe(false);
  expect(await check({ installedVersion: "0" }, true, false)).toBe(false);
  expect(await check({}, false, false)).toBe(false);
  expect(await check({ enabled: undefined })).toBe(true);
  expect(await check({ verifiedInstalled: false })).toBe(false);
  expect(await check({ enabled: false })).toBe(false);
  expect(await check({ installedVersion: "0" })).toBe(false);
});

function VideoWorkshopProbe() {
  const plugins = useDesktopPluginAvailability();
  return <output data-video-workshop={plugins.allows("jugglemotion")} />;
}

async function renderSection(bridge: unknown, managementDisabled = false, probe: boolean | "video" = false) {
  setLocale("en");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { __JUGGLEWORK_ELECTRON__: bridge } });
  await act(async () => {
    view = TestRenderer.create(<SessionDesktopConfigProvider config={{}}>
      <PackageActionsProbe managementDisabled={managementDisabled} />
      {probe === "video" ? <VideoWorkshopProbe /> : probe ? <AvailabilityProbe /> : null}
    </SessionDesktopConfigProvider>);
  });
  return view!;
}

function PackageActionsProbe({ managementDisabled }: { managementDisabled: boolean }) {
  const packages = useDesktopPluginPackages(managementDisabled);
  if (!packages.visible) return null;
  return <>
    <DesktopPluginPackageNotice packages={packages} managementDisabled={managementDisabled} />
    {packages.entries.map(entry => <button key={entry.id} disabled={packages.disabled}
      onClick={() => packages.run(entry.installedVersion ? "uninstall" : "install", entry)}>
      {entry.installedVersion ? "Remove" : "Add"}
    </button>)}
  </>;
}

function button(label: string) {
  return view!.root.findAllByType("button").find((node) => node.props.children === label);
}

function fixture(configured = true, id = "example") {
  let installedVersion: string | null = null;
  return {
    desktopPluginCatalog: mock(async () => ({
      configured,
      entries: [{ id, name: "Example", version: "2.0.0", installedVersion }],
    })),
    desktopPluginInstall: mock(async (_id: string, version: string) => { installedVersion = version; }),
    desktopPluginUninstall: mock(async (_id: string) => { installedVersion = null; }),
  };
}

test("older preload and unconfigured catalog both leave the section hidden", async () => {
  expect((await renderSection({})).toJSON()).toBeNull();
  await act(async () => view!.unmount());
  expect((await renderSection(fixture(false))).toJSON()).toBeNull();
});

test("read-only policy shows the catalog but blocks a preview install", async () => {
  const bridge = fixture();
  await renderSection(bridge, true);
  expect(button("Add")!.props.disabled).toBe(true);
  await act(async () => button("Add")!.props.onClick());
  expect(bridge.desktopPluginInstall).not.toHaveBeenCalled();
});

test("installs and uninstalls the preview by catalog identity and refreshes after each change", async () => {
  const bridge = fixture();
  await renderSection(bridge);
  await act(async () => button("Add")!.props.onClick());
  expect(bridge.desktopPluginInstall).toHaveBeenCalledWith("example", "2.0.0");
  expect(button("Add")).toBeUndefined();
  await act(async () => button("Remove")!.props.onClick());
  expect(bridge.desktopPluginUninstall).toHaveBeenCalledWith("example");
  expect(button("Remove")).toBeUndefined();
  expect(button("Add")).toBeDefined();
  expect(bridge.desktopPluginCatalog).toHaveBeenCalledTimes(3);
});

test("development management shares its catalog with entrypoints", async () => {
  const bridge = { ...fixture(true, "code-review"), desktopPluginDevelopment: true };
  await renderSection(bridge, false, true);
  const availability = () => view!.root.findByType("output").props;
  expect(availability()).toEqual({ "data-reviews": false, "data-toon": false, "data-game": false });
  expect(bridge.desktopPluginCatalog).toHaveBeenCalledTimes(1);
  await act(async () => button("Add")!.props.onClick());
  expect(availability()).toEqual({ "data-reviews": true, "data-toon": false, "data-game": false });
  await act(async () => button("Remove")!.props.onClick());
  expect(availability()["data-reviews"]).toBe(false);
  expect(bridge.desktopPluginCatalog).toHaveBeenCalledTimes(3);
});

test("packaged entrypoints also require an installed package without the dev preload flag", async () => {
  await renderSection(fixture(true, "code-review"), false, true);
  expect(view!.root.findByType("output").props).toEqual({ "data-reviews": false, "data-toon": false, "data-game": false });
  expect(button("Add")).toBeDefined();
  await act(async () => button("Add")!.props.onClick());
  expect(view!.root.findByType("output").props).toEqual({ "data-reviews": true, "data-toon": false, "data-game": false });
});

test("Video Workshop accepts offline main-process verification and can be removed offline", async () => {
  let verifiedInstalled = true;
  const bridge = {
    desktopPluginCatalog: mock(async () => {
      if (!verifiedInstalled) throw new Error("Offline");
      return { configured: false, entries: [
        { id: "jugglemotion", name: "JuggleMotion", version: "1.0.0", installedVersion: "1.0.0", verifiedInstalled },
      ] };
    }),
    desktopPluginInstall: mock(async () => {}),
    desktopPluginUninstall: mock(async () => { verifiedInstalled = false; }),
  };
  await renderSection(bridge, false, "video");
  expect(view!.root.findByType("output").props["data-video-workshop"]).toBe(true);
  await act(async () => button("Remove")!.props.onClick());
  expect(bridge.desktopPluginUninstall).toHaveBeenCalledWith("jugglemotion");
  expect(view!.root.findByType("output").props["data-video-workshop"]).toBe(false);
  expect(button("Remove")).toBeUndefined();
});

test("a failed development catalog read keeps entrypoints hidden and can be retried from the catalog", async () => {
  const bridge = { ...fixture(), desktopPluginDevelopment: true };
  bridge.desktopPluginCatalog.mockImplementationOnce(async () => { throw new Error("Unavailable"); });
  bridge.desktopPluginCatalog.mockImplementationOnce(async () => ({
    configured: true,
    entries: [{ id: "toon-factory", name: "Toon Factory", version: "2.0.0", installedVersion: "1.0.0" }],
  }));
  await renderSection(bridge, false, true);
  expect(view!.root.findByType("output").props["data-toon"]).toBe(false);
  expect(view!.root.findByProps({ role: "alert" }).props.children).toContain("Could not refresh");
  await act(async () => button("Refresh")!.props.onClick());
  expect(view!.root.findByType("output").props["data-toon"]).toBe(true);
  expect(view!.root.findAllByProps({ role: "alert" })).toHaveLength(0);
});
