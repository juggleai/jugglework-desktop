const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

test("3D host allowed, editor, fixtures and stale renamed chunks rejected", t => {
  const { verifyNoBundledDesktopPlugins } = require("./verify-no-bundled-desktop-plugins.cjs");
  for (const file of ["\\node_modules\\three\\build\\three.cjs", "/node_modules/.pnpm/three@0.184.0", "/electron/test-support/three-d-preload.cjs", "/juggle3d/studio.mjs"]) {
    assert.throws(() => verifyCompiledRuntimeContractEntries([file]), /bundled workshop path/);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "workshop-check-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const assets = path.join(dir, "app-dist", "assets");
  fs.mkdirSync(assets, { recursive: true });
  const file = path.join(assets, "lazy-123.js");
  fs.writeFileSync(file, "jw-workshop://juggle3d/; three_d.plugin_needed");
  verifyNoBundledDesktopPlugins(dir);
  for (const code of ["THREE.WebGLRenderer", "data-three-d-studio", "three_d.part_hint", "threeDWorkshopJobs",
    "jugglework:three-d:game", "/three-d/workshop/generate", "/three-d/preview?path=", "/three-d/assets"]) {
    fs.writeFileSync(file, code);
    assert.throws(() => verifyNoBundledDesktopPlugins(dir), /bundled workshop implementation/);
  }
});

const {
  normalizeArch,
  normalizeAsarEntries,
  runAfterPack,
  targetTriple,
  verifyCompiledRuntimeContractEntries,
  verifyPackagedMacTrayResources,
  windowsPublisherNames,
  writePackagedUpdateConfiguration,
  packageBundledOfficeResources,
  verifyRendererResources,
} = require("./electron-after-pack.cjs");

test("Windows ARM64 保留桌面打包，不要求不存在的 Office SDK 或复制 x64 内核", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "office-unsupported-package-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const arch of ["arm64", 3]) {
    assert.equal(packageBundledOfficeResources({ electronPlatformName: "win32", arch, appOutDir: root }), undefined);
    assert.equal(fs.existsSync(path.join(root, "resources", "office-engine")), false);
  }
});

function copyMacTrayResources(resourcesDir) {
  const sourceDir = path.join(__dirname, "..", "resources", "tray");
  const trayDir = path.join(resourcesDir, "tray");
  fs.mkdirSync(trayDir, { recursive: true });
  for (const name of ["juggleworkTemplate.png", "juggleworkTemplate@2x.png"]) {
    fs.copyFileSync(path.join(sourceDir, name), path.join(trayDir, name));
  }
}

test("桌面安装包声明内置 Server 的全部生产依赖，避免源码依赖掩盖漏包", () => {
  const desktop = JSON.parse(fs.readFileSync(path.join(__dirname, "../package.json"), "utf8"));
  const server = JSON.parse(fs.readFileSync(path.join(__dirname, "../../server/package.json"), "utf8"));
  for (const [name, version] of Object.entries(server.dependencies)) {
    assert.equal(desktop.dependencies[name], version, `桌面缺少内置 Server 的配套生产依赖：${name}`);
  }
});

test("normalizes electron-builder numeric and string architectures", () => {
  assert.equal(normalizeArch(1), "x64");
  assert.equal(normalizeArch(3), "arm64");
  assert.equal(normalizeArch("x86_64"), "x64");
  assert.equal(normalizeArch("aarch64"), "arm64");
  assert.equal(normalizeArch(0), null);
  assert.equal(normalizeArch("universal"), null);

  assert.equal(targetTriple("darwin", 1), "x86_64-apple-darwin");
  assert.equal(targetTriple("darwin", 3), "aarch64-apple-darwin");
  assert.equal(targetTriple("linux", "arm64"), "aarch64-unknown-linux-gnu");
  assert.equal(targetTriple("win32", "x64"), "x86_64-pc-windows-msvc");
});

test("normalizes Windows ASAR listing separators before contract checks", () => {
  assert.deepEqual(
    normalizeAsarEntries([
      "\\dist\\runtime\\desktop-remote-control.js",
      "\\node_modules\\@jugglework\\types\\dist\\automation.js",
      "\\node_modules\\@jugglework\\types\\dist\\media-generation.js",
      "\\node_modules\\@jugglework\\types\\dist\\den\\mcp-connection-action.js",
    ]),
    [
      "/dist/runtime/desktop-remote-control.js",
      "/node_modules/@jugglework/types/dist/automation.js",
      "/node_modules/@jugglework/types/dist/media-generation.js",
      "/node_modules/@jugglework/types/dist/den/mcp-connection-action.js",
    ],
  );
});

test("accepts compiled runtime contracts with Windows ASAR separators", () => {
  assert.doesNotThrow(() => verifyCompiledRuntimeContractEntries([
    "\\dist\\runtime\\desktop-remote-control.js",
    "\\node_modules\\@jugglework\\types\\dist\\automation.js",
    "\\node_modules\\@jugglework\\types\\dist\\media-generation.js",
    "\\node_modules\\@jugglework\\types\\dist\\den\\mcp-connection-action.js",
  ]));
});

test("rejects a package missing the compiled media-generation runtime", () => {
  assert.throws(
    () => verifyCompiledRuntimeContractEntries([
      "/dist/runtime/desktop-remote-control.js",
      "/node_modules/@jugglework/types/dist/automation.js",
      "/node_modules/@jugglework/types/dist/den/mcp-connection-action.js",
    ]),
    /Missing packaged media-generation runtime contract/,
  );
});

test("rejects a package missing the compiled MCP connection-action runtime", () => {
  assert.throws(
    () => verifyCompiledRuntimeContractEntries([
      "/dist/runtime/desktop-remote-control.js",
      "/node_modules/@jugglework/types/dist/automation.js",
      "/node_modules/@jugglework/types/dist/media-generation.js",
    ]),
    /Missing packaged MCP connection-action runtime contract/,
  );
});

test("selects only the requested sidecar and processes the macOS helper", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jugglework-after-pack-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const appOutDir = path.join(root, "output");
  const sidecarsDir = path.join(appOutDir, "JuggleWork.app", "Contents", "Resources", "sidecars");
  const uiControlMcpDir = path.join(appOutDir, "JuggleWork.app", "Contents", "Resources", "jugglework-ui-mcp");
  const sqlitePrebuildsDir = path.join(
    appOutDir,
    "JuggleWork.app",
    "Contents",
    "Resources",
    "app.asar.unpacked",
    "node_modules",
    "better-sqlite3",
    "prebuilds",
  );
  const ptyPackagesDir = path.join(
    appOutDir,
    "JuggleWork.app",
    "Contents",
    "Resources",
    "app.asar.unpacked",
    "node_modules",
    "@lydell",
  );
  fs.mkdirSync(sidecarsDir, { recursive: true });
  fs.mkdirSync(uiControlMcpDir, { recursive: true });
  fs.mkdirSync(sqlitePrebuildsDir, { recursive: true });
  fs.mkdirSync(path.join(ptyPackagesDir, "node-pty-darwin-arm64", "prebuilds", "darwin-arm64"), { recursive: true });
  fs.mkdirSync(path.join(ptyPackagesDir, "node-pty-darwin-x64", "prebuilds", "darwin-x64"), { recursive: true });
  copyMacTrayResources(path.join(appOutDir, "JuggleWork.app", "Contents", "Resources"));
  fs.writeFileSync(path.join(sidecarsDir, "opencode-aarch64-apple-darwin"), "arm64");
  fs.writeFileSync(path.join(sidecarsDir, "opencode-x86_64-apple-darwin"), "x64");
  fs.writeFileSync(path.join(sidecarsDir, "versions-aarch64-apple-darwin.json"), "arm64 metadata");
  fs.writeFileSync(path.join(sidecarsDir, "versions-x86_64-apple-darwin.json"), "x64 metadata");
  fs.writeFileSync(path.join(sqlitePrebuildsDir, "darwin-arm64.node"), "arm64 native module");
  fs.writeFileSync(path.join(sqlitePrebuildsDir, "darwin-x64.node"), "x64 native module");
  fs.writeFileSync(path.join(sqlitePrebuildsDir, "linux-arm64.node"), "linux native module");
  fs.writeFileSync(path.join(uiControlMcpDir, "index.mjs"), 'const name = "jugglework-ui";');

  const context = {
    appOutDir,
    arch: 3,
    electronPlatformName: "darwin",
    packager: { appInfo: { productFilename: "JuggleWork" } },
  };
  let helperContext = null;

  await runAfterPack(context, {
    packageOfficeResources() {},
    verifyContracts() {},
    verifyUiControlMcpRuntime() {}, verifyRenderer() {},
    signHelper(receivedContext) {
      helperContext = receivedContext;
    },
  });

  assert.equal(fs.readFileSync(path.join(sidecarsDir, "opencode"), "utf8"), "arm64");
  assert.equal(fs.readFileSync(path.join(sidecarsDir, "versions.json"), "utf8"), "arm64 metadata");
  assert.deepEqual(fs.readdirSync(sidecarsDir).sort(), [
    "opencode",
    "opencode-aarch64-apple-darwin",
    "versions-aarch64-apple-darwin.json",
    "versions.json",
  ]);
  assert.deepEqual(fs.readdirSync(sqlitePrebuildsDir), ["darwin-arm64.node"]);
  assert.deepEqual(fs.readdirSync(ptyPackagesDir), ["node-pty-darwin-arm64"]);
  assert.equal(helperContext, context);
});

test("Windows sidecar metadata remains JSON without an executable suffix during signed packaging", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jugglework-after-pack-win-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const resources = path.join(root, "resources");
  const sidecarsDir = path.join(resources, "sidecars");
  const sqliteDir = path.join(resources, "app.asar.unpacked", "node_modules", "better-sqlite3", "prebuilds");
  const ptyDir = path.join(resources, "app.asar.unpacked", "node_modules", "@lydell", "node-pty-win32-x64");
  fs.mkdirSync(sidecarsDir, { recursive: true });
  fs.mkdirSync(sqliteDir, { recursive: true });
  fs.mkdirSync(ptyDir, { recursive: true });
  fs.writeFileSync(path.join(sidecarsDir, "opencode-x86_64-pc-windows-msvc.exe"), "sidecar");
  fs.writeFileSync(path.join(sidecarsDir, "versions-x86_64-pc-windows-msvc.json"), '{"version":"test"}');
  fs.writeFileSync(path.join(sqliteDir, "win32-x64.node"), "native module");

  await runAfterPack({ appOutDir: root, arch: "x64", electronPlatformName: "win32" }, {
    verifyContracts() {},
    verifyUiControlMcp() {},
    verifyUiControlMcpRuntime() {}, verifyRenderer() {},
    writeUpdateConfiguration() {},
    packageOfficeResources() {},
    signHelper() {},
  });

  assert.equal(fs.readFileSync(path.join(sidecarsDir, "versions.json"), "utf8"), '{"version":"test"}');
  assert.deepEqual(fs.readdirSync(sidecarsDir).sort(), [
    "opencode-x86_64-pc-windows-msvc.exe",
    "opencode.exe",
    "versions-x86_64-pc-windows-msvc.json",
    "versions.json",
  ]);
});

test("skips architecture processing for unsupported targets", async () => {
  let signed = false;
  await runAfterPack(
    { appOutDir: "/unused", arch: 0, electronPlatformName: "darwin" },
    {
      verifyContracts() {},
      verifyUiControlMcp() {},
      verifyUiControlMcpRuntime() {}, verifyRenderer() {},
      verifyMacTrayResources() {},
      writeUpdateConfiguration() {},
      signHelper() {
        signed = true;
      },
    },
  );
  assert.equal(signed, false);
});

test("rejects packages missing the bundled UI control MCP", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jugglework-after-pack-ui-mcp-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const appOutDir = path.join(root, "output");
  fs.mkdirSync(path.join(appOutDir, "JuggleWork.app", "Contents", "Resources"), { recursive: true });

  await assert.rejects(
    runAfterPack(
      {
        appOutDir,
        arch: 0,
        electronPlatformName: "darwin",
        packager: { appInfo: { productFilename: "JuggleWork" } },
      },
      { verifyContracts() {}, verifyUiControlMcpRuntime() {}, verifyRenderer() {}, signHelper() {} },
    ),
    /Missing packaged JuggleWork UI control MCP/,
  );
});

test("verifies packaged macOS tray template images", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jugglework-after-pack-tray-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const appOutDir = path.join(root, "output");
  const resourcesDir = path.join(appOutDir, "JuggleWork.app", "Contents", "Resources");
  copyMacTrayResources(resourcesDir);
  const context = {
    appOutDir,
    electronPlatformName: "darwin",
    packager: { appInfo: { productFilename: "JuggleWork" } },
  };
  assert.doesNotThrow(() => verifyPackagedMacTrayResources(context));
  fs.rmSync(path.join(resourcesDir, "tray", "juggleworkTemplate@2x.png"));
  assert.throws(
    () => verifyPackagedMacTrayResources(context),
    /Missing packaged macOS tray template image/,
  );
});

test("writes platform-specific generic packaged update configuration", async (t) => {
  const cases = [
    ["darwin", "mac", 1, "1.2.41"],
    ["darwin", "mac", 3, "1.2.40"],
    ["darwin", "mac", 3, "1.2.41-alpha.1"],
    ["darwin", "mac", 3, "1.2.41", "jugglework"],
    ["linux", "linux"],
    ["win32", "windows"],
    ...[1, 3, "x64", "arm64"].flatMap((arch) => [
      ["win32", "windows", arch, "1.2.41"],
      ["win32", "windows", arch, "1.2.42-alpha.1"],
      ["win32", "windows", arch, "1.2.42", "jugglework"],
      ["win32", "windows", arch, "1.3.0", "jugglework"],
      ["win32", "windows", arch, "2.0.0", "jugglework"],
    ]),
  ];
  for (const [platform, segment, arch, version, domain = "jugglechat"] of cases) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `jugglework-update-config-${platform}-`));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const context = platform === "darwin"
      ? {
          appOutDir: root,
          electronPlatformName: platform,
          arch,
          packager: { appInfo: { productFilename: "JuggleWork", version } },
        }
      : {
          appOutDir: root,
          electronPlatformName: platform,
          arch,
          packager: { appInfo: { productFilename: "JuggleWork", version } },
        };
    if (platform === "darwin") {
      fs.mkdirSync(path.join(root, "JuggleWork.app", "Contents", "Resources"), { recursive: true });
    }
    await writePackagedUpdateConfiguration(context);
    const resources = platform === "darwin"
      ? path.join(root, "JuggleWork.app", "Contents", "Resources")
      : path.join(root, "resources");
    const content = fs.readFileSync(path.join(resources, "app-update.yml"), "utf8");
    assert.match(content, /^provider: generic$/m);
    assert.ok(content.includes(`url: https://downloads.${domain}.cn/jugglework/releases/stable/${segment}\n`));
    assert.doesNotMatch(content, /github\.com/);
  }
});

test("injects the explicit Windows publisher allowlist without guessing a value", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jugglework-update-publishers-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const context = {
    appOutDir: root,
    electronPlatformName: "win32",
    packager: { appInfo: { productFilename: "JuggleWork" } },
  };
  const publishers = ["CN=Example Publisher, O=Example Corp", "CN=Rotated Publisher"];

  const result = await writePackagedUpdateConfiguration(context, {
    JUGGLEWORK_WINDOWS_PUBLISHER_NAMES: JSON.stringify(publishers),
  });
  const content = fs.readFileSync(path.join(root, "resources", "app-update.yml"), "utf8");

  assert.deepEqual(result.publisherName, publishers);
  assert.match(content, /publisherName:\n  - "CN=Example Publisher, O=Example Corp"\n  - "CN=Rotated Publisher"/);
  assert.deepEqual(windowsPublisherNames({ JUGGLEWORK_WINDOWS_PUBLISHER_NAMES: publishers[0] }), [publishers[0]]);
});

test("omits Windows publisherName for ordinary packaging and rejects an invalid configured allowlist", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jugglework-update-no-publisher-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const context = {
    appOutDir: root,
    electronPlatformName: "win32",
    packager: { appInfo: { productFilename: "JuggleWork" } },
  };

  await writePackagedUpdateConfiguration(context, {});
  assert.doesNotMatch(fs.readFileSync(path.join(root, "resources", "app-update.yml"), "utf8"), /publisherName/);
  await assert.rejects(
    () => writePackagedUpdateConfiguration(context, { JUGGLEWORK_WINDOWS_PUBLISHER_NAMES: '["Publisher", ""]' }),
    /must contain one or more non-empty publisher names/,
  );
  await assert.rejects(
    () => writePackagedUpdateConfiguration(context, { JUGGLEWORK_WINDOWS_PUBLISHER_NAMES: "[]" }),
    /must contain one or more non-empty publisher names/,
  );
});


test("安装包拒绝网页绝对资源路径与缺失文件，四个桌面入口均要求有效相对资源", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "renderer-package-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const context = { electronPlatformName: "win32", appOutDir: root };
  const renderer = path.join(root, "resources", "app-dist");
  fs.mkdirSync(path.join(renderer, "assets"), { recursive: true });
  fs.writeFileSync(path.join(renderer, "assets", "main.js"), "export {};");
  fs.writeFileSync(path.join(renderer, "assets", "main.css"), "body{}");
  const html = '<script type="module" src="./assets/main.js"></script><link href="./assets/main.css" rel="stylesheet">';
  for (const name of ["index.html", "file-window.html", "overlay.html", "pet.html"]) fs.writeFileSync(path.join(renderer, name), html);
  assert.doesNotThrow(() => verifyRendererResources(context));
  fs.writeFileSync(path.join(renderer, "index.html"), html.replace('./assets/main.js', '/assets/main.js'));
  assert.throws(() => verifyRendererResources(context), /桌面完整构建/);
  fs.writeFileSync(path.join(renderer, "index.html"), html);
  fs.writeFileSync(path.join(renderer, "file-window.html"), html.replace('main.js', 'missing.js'));
  assert.throws(() => verifyRendererResources(context), /file-window.html 缺少包内资源/);
  fs.writeFileSync(path.join(renderer, "file-window.html"), html);
  fs.unlinkSync(path.join(renderer, "pet.html"));
  assert.throws(() => verifyRendererResources(context), /缺少桌面页面入口：pet.html/);
});
