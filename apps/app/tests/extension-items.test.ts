import { describe, expect, test } from "bun:test";

import { JUGGLEWORK_EXTENSION_CATALOG, type McpDirectoryInfo } from "../src/app/constants";
import { t } from "../src/i18n";
import type { DenExternalMcpConnection } from "../src/app/lib/den";
import type { McpServerEntry } from "../src/app/types";
import {
  builtInExtensionMcpServerNames,
  buildExtensionItems,
  isBuiltInExtensionMcpEntry,
  isJuggleWorkProvidedSkill,
} from "../src/react-app/domains/settings/extension-items";

const connectedBuiltIn: McpDirectoryInfo = {
  id: "jugglework-browser",
  name: "JuggleWork Browser",
  serverName: "jugglework-browser",
  description: "Connected by default.",
  oauth: false,
  kind: "extension",
  extensionManifest: {
    schemaVersion: 1,
    id: "jugglework-browser",
    name: "JuggleWork Browser",
    description: "Connected by default.",
    source: { format: "jugglework-builtin", origin: "builtin", trusted: true },
    resources: [],
  },
};

const availableBuiltIn: McpDirectoryInfo = {
  id: "computer-use",
  name: "Computer Use",
  serverName: "computer-use",
  description: "Marketplace-only until installed.",
  oauth: false,
  kind: "extension",
  extensionManifest: {
    schemaVersion: 1,
    id: "computer-use",
    name: "Computer Use",
    description: "Marketplace-only until installed.",
    source: { format: "jugglework-builtin", origin: "builtin", trusted: true },
    resources: [],
  },
};

const notionQuickConnect: McpDirectoryInfo = {
  name: "Notion",
  serverName: "notion",
  description: "Pages and databases.",
  url: "https://mcp.notion.com/mcp",
  type: "remote",
  oauth: true,
  kind: "mcp",
};

const directNotionServer: McpServerEntry = {
  name: "notion",
  config: {
    type: "remote",
    url: "https://mcp.notion.com/mcp",
  },
};

function orgMcpConnection(input: Partial<DenExternalMcpConnection> = {}): DenExternalMcpConnection {
  return {
    id: input.id ?? "externalMcpConnection_notion",
    name: input.name ?? "Notion",
    url: input.url ?? "https://mcp.notion.com/mcp",
    authType: input.authType ?? "oauth",
    credentialMode: input.credentialMode ?? "per_member",
    connected: input.connected ?? true,
    connectedAt: input.connectedAt ?? null,
    connectedForMe: input.connectedForMe ?? false,
    ...(input.needsReconnect !== undefined ? { needsReconnect: input.needsReconnect } : {}),
    ...(input.missingFeatures !== undefined ? { missingFeatures: input.missingFeatures } : {}),
  };
}

describe("extension item projection", () => {
  test("Website Clone's composer descriptor is off by default and retains its skill and icon", () => {
    const entry = JUGGLEWORK_EXTENSION_CATALOG.find(({ id }) => id === "web-clone")!;
    const result = buildExtensionItems({
      quickConnect: [entry], mcpServers: [], installedSkills: [], importedCloudPlugins: {}, cloudMarketplaces: [],
      enablementContext: {}, isBuiltInConnected: () => false, isBuiltInEnabled: () => false,
    });
    expect(result.builtInItems[0]).toMatchObject({
      id: "builtin:web-clone", name: t("web_clone.title"), source: "builtin", installState: "available", active: false,
      builtInEntry: { iconSrc: "/ext-web-clone.svg" },
      resources: [{ id: "web-clone", type: "skill" }],
    });
  });

  test("classifies an MCP-backed built-in as a plugin-owned connector resource", () => {
    const computerUse: McpDirectoryInfo = {
      ...availableBuiltIn,
      type: "local",
      command: ["computer-use", "mcp"],
      extensionManifest: {
        ...availableBuiltIn.extensionManifest!,
        resources: [{
          id: "computer-use-mcp",
          type: "mcp",
          mcpServerName: "computer-use",
          required: true,
        }],
      },
    };

    expect(isBuiltInExtensionMcpEntry(computerUse)).toBe(true);
    expect(isBuiltInExtensionMcpEntry(notionQuickConnect)).toBe(false);
    expect([...builtInExtensionMcpServerNames([computerUse, notionQuickConnect])]).toEqual(["computer-use"]);
  });

  test("attributes only current JuggleWork-provided local skills", () => {
    expect(isJuggleWorkProvidedSkill({
      name: "skill-creator",
      path: "/workspace/.opencode/skills/skill-creator/SKILL.md",
    })).toBe(true);
    expect(isJuggleWorkProvidedSkill({
      name: "workspace-guide",
      path: String.raw`C:\workspace\.opencode\skills\workspace-guide\SKILL.md`,
    })).toBe(true);

    for (const name of [
      "get-started",
      "command-creator",
      "agent-creator",
      "plugin-creator",
      "customer-creator",
    ]) {
      expect(isJuggleWorkProvidedSkill({
        name,
        path: `/workspace/.opencode/skills/${name}/SKILL.md`,
      })).toBe(false);
    }
  });

  test("keeps unconnected built-ins out of My Extensions but exposes them for setup", () => {
    const result = buildExtensionItems({
      quickConnect: [connectedBuiltIn, availableBuiltIn],
      mcpServers: [],
      installedSkills: [],
      importedCloudPlugins: {},
      cloudMarketplaces: [],
      enablementContext: {},
      isBuiltInConnected: (entry) => entry.id === connectedBuiltIn.id,
    });

    expect(result.installedMcpEntries.map((entry) => entry.name)).toEqual(["JuggleWork Browser"]);
    expect(result.builtInItems.map((item) => item.name)).toEqual(["JuggleWork Browser", "Computer Use"]);
    expect(result.quickConnectEntries.map((entry) => entry.name)).toEqual(["JuggleWork Browser", "Computer Use"]);
  });

  test("projects per-member org MCP grants as Marketplace items until connected", () => {
    const result = buildExtensionItems({
      quickConnect: [notionQuickConnect],
      mcpServers: [],
      installedSkills: [],
      importedCloudPlugins: {},
      cloudMarketplaces: [],
      orgMcpConnections: [orgMcpConnection()],
      enablementContext: {},
      isBuiltInConnected: () => false,
    });

    expect(result.orgMcpConnectionItems.map((item) => ({ name: item.name, state: item.installState, active: item.active }))).toEqual([
      { name: "Notion", state: "available", active: false },
    ]);
    expect(result.quickConnectEntries.map((entry) => entry.name)).toEqual([]);
  });

  test("moves connected per-member org MCP grants into My Extensions", () => {
    const result = buildExtensionItems({
      quickConnect: [notionQuickConnect],
      mcpServers: [],
      installedSkills: [],
      importedCloudPlugins: {},
      cloudMarketplaces: [],
      orgMcpConnections: [orgMcpConnection({ connectedForMe: true })],
      enablementContext: {},
      isBuiltInConnected: () => false,
    });

    expect(result.orgMcpConnectionItems.map((item) => ({ name: item.name, state: item.installState, active: item.active }))).toEqual([
      { name: "Notion", state: "installed", active: true },
    ]);
    expect(result.items.some((item) => item.source === "org-connection" && item.installState === "installed")).toBe(true);
  });

  test("keeps a connected grant with missing features out of ready state", () => {
    const result = buildExtensionItems({
      quickConnect: [notionQuickConnect],
      mcpServers: [],
      installedSkills: [],
      importedCloudPlugins: {},
      cloudMarketplaces: [],
      orgMcpConnections: [orgMcpConnection({
        connectedForMe: true,
        needsReconnect: false,
        missingFeatures: ["databaseWrite"],
      })],
      enablementContext: {},
      isBuiltInConnected: () => false,
    });

    expect(result.orgMcpConnectionItems.map((item) => ({
      state: item.installState,
      setup: item.setupState,
      active: item.active,
    }))).toEqual([{ state: "available", setup: "needs_setup", active: false }]);
  });

  test("keeps configured direct MCPs even when an org equivalent exists", () => {
    const result = buildExtensionItems({
      quickConnect: [notionQuickConnect],
      mcpServers: [directNotionServer],
      installedSkills: [],
      importedCloudPlugins: {},
      cloudMarketplaces: [],
      orgMcpConnections: [orgMcpConnection()],
      enablementContext: {},
      isBuiltInConnected: () => false,
    });

    expect(result.quickConnectEntries.map((entry) => entry.name)).toEqual(["Notion"]);
    expect(result.installedMcpEntries.map((entry) => entry.name)).toEqual(["Notion"]);
  });

  test("does not dedupe static Quick Connect for unfinished shared org MCPs", () => {
    const result = buildExtensionItems({
      quickConnect: [notionQuickConnect],
      mcpServers: [],
      installedSkills: [],
      importedCloudPlugins: {},
      cloudMarketplaces: [],
      orgMcpConnections: [orgMcpConnection({ credentialMode: "shared", connected: false, connectedForMe: false })],
      enablementContext: {},
      isBuiltInConnected: () => false,
    });

    expect(result.orgMcpConnectionItems).toEqual([]);
    expect(result.quickConnectEntries.map((entry) => entry.name)).toEqual(["Notion"]);
  });
});
