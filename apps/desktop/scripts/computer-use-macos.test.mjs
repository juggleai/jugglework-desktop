import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const launcher = resolve(desktop, "../../packages/handsfree/bin/jugglework-handsfree-computer-use.mjs");

test("Windows Computer Use modules stay out of startup imports", () => {
  for (const entry of [
    "electron/main.mjs",
    "../app/src/react-app/domains/settings/computer-use-config.tsx",
    "../../packages/handsfree/bin/jugglework-handsfree-computer-use.mjs",
  ]) {
    const source = readFileSync(resolve(desktop, entry), "utf8");
    const windowsImports = source.split("\n").filter(line => /["'][^"']*\/windows-(computer-use|mcp)/.test(line));
    assert.ok(windowsImports.length, entry);
    for (const line of windowsImports) assert.match(line, /\bimport\s*\(/, entry);
  }
});

test("macOS packaging keeps the native helper and skips Windows runtime preparation", async () => {
  const config = parse(readFileSync(join(desktop, "electron-builder.yml"), "utf8"));
  const helpers = config.mac.extraResources.find(entry => entry.to === "helpers");
  assert.ok(helpers.filter.includes("JuggleWork Computer Use.app/**"));
  assert.ok(!config.mac.extraResources.some(entry => entry.to === "handsfree"));
  const { default: beforePack } = await import(new URL("../" + config.beforePack, import.meta.url));
  await beforePack({ electronPlatformName: "darwin" });
});

const expectedTools = [
  "snapshot", "click", "type_text", "press_key", "scroll", "set_value", "perform_action",
  "wait", "set_strict_mode", "check_permissions", "get_app_state", "launch_app", "activate_app",
  "list_apps", "open_url", "clipboard_read", "clipboard_write", "display_info", "cua_screenshot",
  "cua_click", "cua_double_click", "cua_move", "cua_type", "cua_keypress", "cua_scroll",
  "cua_drag", "cua_wait",
].sort();

// Only negotiate capabilities. No tool calls, screenshots, input or permission requests.
function inspectTools(command, args, env) {
  const requests = [
    { id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/list" },
  ];
  const input = requests.map(request => JSON.stringify({ jsonrpc: "2.0", ...request })).join("\n") + "\n";
  const output = execFileSync(command, args, { input, env, encoding: "utf8", timeout: 15000 });
  const replies = output.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.equal(replies.find(msg => msg.id === 1)?.result?.serverInfo?.name, "jugglework-computer-use");
  const tools = replies.find(msg => msg.id === 2)?.result?.tools;
  assert.ok(Array.isArray(tools));
  assert.deepEqual(tools.map(tool => tool.name).sort(), expectedTools);
  return tools;
}

test("macOS helper and shared MCP launcher expose the same native tools", {
  skip: process.platform !== "darwin",
}, t => {
  const dir = mkdtempSync(join(tmpdir(), "jw-mac-computer-use-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Build the current sources separately from the user's signed development bundle.
  execFileSync(process.execPath, [join(desktop, "scripts/prepare-computer-use-helper.mjs"), "--outdir", dir], {
    env: { ...process.env, JUGGLEWORK_COMPUTER_USE_SIGN_IDENTITY: "-", TARGET: "" },
    timeout: 240000,
  });
  const binary = join(dir, "JuggleWork Computer Use.app", "Contents", "MacOS", "ComputerUse");
  const native = inspectTools(binary, ["mcp"], process.env);
  const viaLauncher = inspectTools(process.execPath, [launcher, "mcp"], {
    ...process.env, HANDSFREE_COMPUTER_USE_BINARY: binary,
  });
  assert.deepEqual(viaLauncher, native);
});
