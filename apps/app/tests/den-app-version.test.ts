import { afterEach, expect, test } from "bun:test";
import { createDenClient } from "../src/app/lib/den";
import { isUpdateSupportedByDen, resolveAutomaticStableDesktopUpdate, selectStableDesktopUpdate } from "../src/app/lib/version-gate";

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

afterEach(() => {
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

function readMetadata(host: string | null, payload: unknown) {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      __JUGGLEWORK_ELECTRON__: {
        meta: host ? { platform: host } : {},
        invokeDesktop: async () => ({ status: 200, body: JSON.stringify(payload) }),
      },
    },
  });
  return createDenClient({ baseUrl: "https://den.test" }).getAppVersionMetadata();
}

const legacy = { minAppVersion: "1.0.0", latestAppVersion: "9.0.0", publishedDesktopVersions: ["9.0.0"] };
const mac = { minAppVersion: "2.0.0", latestAppVersion: "2.1.0", publishedDesktopVersions: ["2.0.0", "2.1.0"] };
const windows = { minAppVersion: "3.0.0", latestAppVersion: "3.1.0", publishedDesktopVersions: ["3.1.0"] };
const grouped = { ...legacy, platforms: { mac, windows } };
const invalid = { code: "invalid_app_version_payload" };

test("旧响应保留顶层版本列表且不添加 platform", async () => {
  const metadata = await readMetadata("windows", legacy);
  expect(metadata).toEqual(legacy);
  expect(metadata).not.toHaveProperty("platform");
});

test("按 Electron 宿主选择完整版本组，不需要 CPU 信息", async () => {
  await expect(readMetadata("darwin", grouped)).resolves.toEqual({ ...mac, platform: "mac" });
  await expect(readMetadata("windows", grouped)).resolves.toEqual({ ...windows, platform: "windows" });
});

test("当前组缺失或无效时不使用顶层或另一端版本", async () => {
  for (const platforms of [null, {}, { mac }, { mac, windows: null }, { mac, windows: { latestAppVersion: " " } },
    { windows: { ...windows, publishedDesktopVersions: [] } }, { windows: { ...windows, publishedDesktopVersions: ["3.0.1"] } },
    { windows: { ...windows, minAppVersion: null } }]) {
    await expect(readMetadata("windows", { ...legacy, platforms })).rejects.toMatchObject(invalid);
  }
});

test("错峰发版：手动、自动和受限回退均只能使用本平台发布的版本", async () => {
  const shared = { minAppVersion: "1.0.0", latestAppVersion: "1.4.0", publishedDesktopVersions: ["1.4.0"] };
  const group = (latestAppVersion: string) => ({ ...shared, latestAppVersion, publishedDesktopVersions: ["1.4.0", latestAppVersion] });
  const payload = { ...shared, platforms: { mac: group("1.4.2"), windows: group("1.4.1") } };
  for (const [host, own, other] of [["darwin", "1.4.2", "1.4.1"], ["windows", "1.4.1", "1.4.2"]] as const) {
    const metadata = await readMetadata(host, payload);
    const read = async () => metadata;
    expect(selectStableDesktopUpdate({ metadata, currentVersion: "1.4.0", desktopConfig: {} })).toMatchObject({ kind: "update", targetVersion: own });
    expect(await isUpdateSupportedByDen(own, read)).toBe(true);
    expect(await isUpdateSupportedByDen(other, read)).toBe(false);
    expect(await resolveAutomaticStableDesktopUpdate({
      currentVersion: "1.3.9", latestVersion: own, readMetadata: read,
      desktopConfig: { allowedDesktopVersions: ["1.4.0", other] },
    })).toBe("1.4.0");
  }
  expect(await isUpdateSupportedByDen("1.3.9", async () => shared)).toBe(true);
});

test("宿主平台缺失或不受支持时不猜测版本组", async () => {
  for (const host of [null, "linux"]) {
    await expect(readMetadata(host, grouped)).rejects.toMatchObject(invalid);
  }
});
