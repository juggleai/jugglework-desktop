import assert from "node:assert/strict";
import test from "node:test";

import {
  applyWindowsTaskbarIcon,
  encodeWindowsIcon,
  WINDOWS_APP_USER_MODEL_ID_MAX_LENGTH,
  WINDOWS_ICON_SIZES,
  windowsBrandAppUserModelId,
  windowsBrandShortcutDetails,
  shouldRegisterWindowsShortcut,
  windowsBrandShortcutFileName,
  windowsInstalledShortcutFileName,
  windowsInstalledExecutablePath,
  windowsStockIcon,
  matchesWindowsStockShortcut,
  writeWindowsBrandShortcut,
  windowsIconFromNativeImage,
} from "./brand-icon-windows.mjs";

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");

function fakePng(size) {
  const png = Buffer.alloc(24);
  PNG_SIGNATURE.copy(png);
  png.writeUInt32BE(size, 16);
  png.writeUInt32BE(size, 20);
  return png;
}

test("encodes PNG entries into a Windows ICO directory", () => {
  const entries = [16, 256].map((size) => ({ size, png: fakePng(size) }));
  const icon = encodeWindowsIcon(entries);

  assert.equal(icon.readUInt16LE(0), 0);
  assert.equal(icon.readUInt16LE(2), 1);
  assert.equal(icon.readUInt16LE(4), 2);
  assert.equal(icon.readUInt8(6), 16);
  assert.equal(icon.readUInt8(7), 16);
  assert.equal(icon.readUInt8(22), 0);
  assert.equal(icon.readUInt8(23), 0);
  assert.equal(icon.readUInt16LE(10), 1);
  assert.equal(icon.readUInt16LE(12), 32);
  assert.equal(icon.readUInt32LE(18), 38);
  assert.deepEqual(icon.subarray(38, 46), PNG_SIGNATURE);
});

test("renders the standard Windows icon sizes from a native image", () => {
  const rendered = [];
  const image = {
    resize(options) {
      rendered.push(options);
      return { toPNG: () => fakePng(options.width) };
    },
  };

  const icon = windowsIconFromNativeImage(image);

  assert.deepEqual(rendered.map((entry) => entry.width), WINDOWS_ICON_SIZES);
  assert.ok(rendered.every((entry) => entry.width === entry.height && entry.quality === "best"));
  assert.equal(icon.readUInt16LE(4), WINDOWS_ICON_SIZES.length);
});

test("rejects malformed icon entries", () => {
  assert.throws(() => encodeWindowsIcon([]), /at least one image/);
  assert.throws(() => encodeWindowsIcon([{ size: 32, png: Buffer.from("not png") }]), /did not encode as PNG/);
  assert.throws(() => encodeWindowsIcon([{ size: 512, png: fakePng(512) }]), /Invalid Windows brand icon size/);
});

test("updates both the live window icon and Windows taskbar identity", async () => {
  const calls = [];
  const window = {
    isVisible() {
      return true;
    },
    setIcon(image) {
      calls.push(["setIcon", image]);
    },
    setAppDetails(details) {
      calls.push(["setAppDetails", details]);
    },
    setSkipTaskbar(value) {
      calls.push(["setSkipTaskbar", value]);
    },
  };
  const image = { id: "company-icon" };

  await applyWindowsTaskbarIcon(window, {
    image,
    appId: "com.juggleai.jugglework",
    appIconPath: "C:\\Users\\Admin\\brand-icon.ico",
    relaunchCommand: "C:\\Program Files\\JuggleWork\\JuggleWork.exe",
    relaunchDisplayName: "JuggleWork",
  }, async () => calls.push(["waitForRefresh"]));

  assert.deepEqual(calls, [
    ["setSkipTaskbar", true],
    ["waitForRefresh"],
    ["setAppDetails", {
      appIconPath: "C:\\Users\\Admin\\brand-icon.ico",
      appIconIndex: 0,
      relaunchCommand: "C:\\Program Files\\JuggleWork\\JuggleWork.exe",
      relaunchDisplayName: "JuggleWork",
    }],
    ["setAppDetails", { appId: "com.juggleai.jugglework" }],
    ["setIcon", image],
    ["waitForRefresh"],
    ["setSkipTaskbar", false],
  ]);
});

test("uses a stable per-brand AppUserModelID to avoid the installed shortcut icon", () => {
  const base = "com.juggleai.jugglework";
  const first = windowsBrandAppUserModelId(base, "https://den.internal/assets/acme.png");
  const repeated = windowsBrandAppUserModelId(base, "https://den.internal/assets/acme.png");
  const second = windowsBrandAppUserModelId(base, "https://den.internal/assets/other.png");

  assert.match(first, /^com\.juggleai\.jugglework\.brand\.[a-f0-9]{16}$/);
  assert.equal(first, repeated);
  assert.notEqual(first, second);
  assert.equal(windowsBrandAppUserModelId(base, null), base);
  assert.ok(windowsBrandAppUserModelId("a".repeat(200), "https://den.internal/icon.png").length <= WINDOWS_APP_USER_MODEL_ID_MAX_LENGTH);
});

test("does not refresh the taskbar button before the boot window is shown", async () => {
  const calls = [];
  await applyWindowsTaskbarIcon({
    isVisible: () => false,
    setAppDetails: () => calls.push("details"),
    setIcon: () => calls.push("icon"),
    setSkipTaskbar: () => calls.push("skip"),
  }, {
    image: { id: "company-icon" },
    appId: "com.juggleai.jugglework.brand.1234",
    appIconPath: "C:\\brand.ico",
    relaunchCommand: "C:\\JuggleWork.exe",
    relaunchDisplayName: "JuggleWork",
  }, async () => calls.push("wait"));

  assert.deepEqual(calls, ["details", "details", "icon"]);
});

test("restores a visible taskbar button when refresh staging fails", async () => {
  const calls = [];
  await assert.rejects(() => applyWindowsTaskbarIcon({
    isVisible: () => true,
    setAppDetails: () => calls.push("details"),
    setIcon: () => calls.push("icon"),
    setSkipTaskbar: (value) => calls.push(["skip", value]),
  }, {
    image: { id: "company-icon" },
    appId: "com.juggleai.jugglework.brand.1234",
    appIconPath: "C:\\brand.ico",
    relaunchCommand: "C:\\JuggleWork.exe",
    relaunchDisplayName: "JuggleWork",
  }, async () => {
    calls.push("wait");
    throw new Error("refresh failed");
  }), /refresh failed/);

  assert.deepEqual(calls, [["skip", true], "wait", ["skip", false]]);
});

test("only the installed Windows app owns Start Menu shortcuts even with identical brand names", () => {
  assert.equal(shouldRegisterWindowsShortcut("win32", true, false), true);
  assert.equal(shouldRegisterWindowsShortcut("win32", false, true), false);
  assert.equal(shouldRegisterWindowsShortcut("win32", false, false), false);
  assert.equal(shouldRegisterWindowsShortcut("win32", true, true), false);
  assert.equal(shouldRegisterWindowsShortcut("darwin", true, false), false);
});

test("builds a per-user Start Menu shortcut with the branded Windows identity", () => {
  assert.equal(windowsBrandShortcutFileName('Agent: Blue/West'), "Agent- Blue-West.lnk");
  assert.equal(windowsInstalledShortcutFileName("JuggleWork"), "JuggleWork.lnk");
  assert.deepEqual(windowsBrandShortcutDetails({
    target: "C:\\Program Files\\JuggleWork\\JuggleWork.exe",
    appId: "com.juggleai.jugglework.brand.1234",
    appIconPath: "C:\\Users\\Admin\\brand-icon.ico",
    appName: "JuggleWork",
  }), {
    target: "C:\\Program Files\\JuggleWork\\JuggleWork.exe",
    cwd: "C:\\Program Files\\JuggleWork",
    description: "JuggleWork organization desktop",
    icon: "C:\\Users\\Admin\\brand-icon.ico",
    iconIndex: 0,
    appUserModelId: "com.juggleai.jugglework.brand.1234",
  });
});

test("stock window uses the shipped ICO but Explorer uses resource zero of the actual EXE", async () => {
  const executable = "D:\\Custom Apps\\JuggleWork\\JuggleWork.exe";
  const iconPath = "D:\\Custom Apps\\JuggleWork\\resources\\icons\\icon.ico";
  assert.equal(windowsInstalledExecutablePath({ packaged: true, execPath: executable }), executable);
  const ico = { isEmpty: () => false };
  const stock = windowsStockIcon({ packaged: true, executable, iconPath, loadIcon: (file) => {
    assert.equal(file, iconPath);
    return ico;
  } });
  assert.equal(stock.image, ico);
  const shortcut = windowsBrandShortcutDetails({ target: executable, appIconPath: stock.appIconPath, appId: "app", appName: "JuggleWork" });
  assert.equal(shortcut.icon, executable);
  assert.equal(shortcut.iconIndex, 0);
  assert.equal(matchesWindowsStockShortcut(shortcut, shortcut), true);
  assert.equal(matchesWindowsStockShortcut({ ...shortcut, icon: "jugglework-stock.ico" }, shortcut), false);
  assert.equal(matchesWindowsStockShortcut({ ...shortcut, appUserModelId: "app.brand.test" }, shortcut), false);
  const calls = [];
  await applyWindowsTaskbarIcon({
    isVisible: () => false,
    setAppDetails: (details) => calls.push(details),
    setIcon: (image) => calls.push(image),
  }, { ...stock, appId: "app", relaunchCommand: `"${executable}"`, relaunchDisplayName: "JuggleWork" });
  assert.equal(calls[0].appIconPath, executable);
  assert.equal(calls[0].appIconIndex, 0);
  assert.deepEqual(calls[1], { appId: "app" });
  assert.equal(calls[2], ico);
});

test("stock window falls back to PNG when the ICO cannot be loaded", () => {
  const fallback = { isEmpty: () => false };
  for (const loadIcon of [() => ({ isEmpty: () => true }), () => { throw new Error("invalid ICO"); }]) {
    const stock = windowsStockIcon({ executable: "app.exe", packaged: true, iconPath: "icon.ico", loadIcon, fallback });
    assert.equal(stock.appIconPath, "app.exe");
    assert.equal(stock.image, fallback);
  }
});

test("anchors a packaged shortcut target to the active Windows user profile", () => {
  assert.equal(windowsInstalledExecutablePath({
    packaged: true,
    execPath: "C:\\Windows\\System32\\config\\systemprofile\\AppData\\Local\\Programs\\@juggleworkdesktop\\JuggleWork.exe",
    resourcesPath: "C:\\Windows\\System32\\config\\systemprofile\\AppData\\Local\\Programs\\@juggleworkdesktop\\resources",
    shortcutPath: "C:\\Users\\Administrator\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Northwind.lnk",
  }), "C:\\Users\\Administrator\\AppData\\Local\\Programs\\@juggleworkdesktop\\JuggleWork.exe");
});

test("creates a branded shortcut after callers remove stale Windows metadata", () => {
  const calls = [];
  const details = { appUserModelId: "com.juggleai.jugglework.brand.1234" };
  const shellApi = {
    writeShortcutLink: (...args) => {
      calls.push(args);
      return true;
    },
  };
  const shortcutPath = "C:\\Users\\Admin\\JuggleWork Organization.lnk";

  const created = writeWindowsBrandShortcut(shellApi, shortcutPath, details, false);
  assert.equal(created, true);
  assert.deepEqual(calls, [[shortcutPath, "create", details]]);
});
