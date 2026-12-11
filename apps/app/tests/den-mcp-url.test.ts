import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import {
  buildDenDashboardUrl,
  buildDenMembershipUpgradeUrl,
  DEFAULT_DEN_BASE_URL,
  getDenMcpUrl,
  isLegacyWebAppMcpUrl,
  resolveCloudMcpResourceUrl,
  resolveDenBaseUrls,
} from "../src/app/lib/den";

describe("buildDenDashboardUrl", () => {
  test("opens the JuggleWork console dashboard", () => {
    expect(buildDenDashboardUrl("https://work.juggle.im")).toBe(
      "https://work.juggle.im/jwork/console",
    );
  });

  test("keeps developer-mode control plane origins", () => {
    expect(buildDenDashboardUrl("http://localhost:3000")).toBe(
      "http://localhost:3000/jwork/console",
    );
  });
});

describe("buildDenMembershipUpgradeUrl", () => {
  test("targets the server-owned personal tier selector", () => {
    expect(buildDenMembershipUpgradeUrl("https://work.juggle.im", "personal")).toBe(
      "https://work.juggle.im/jwork/console/dashboard/?membership=personal",
    );
  });

  test("targets the server-owned team tier selector on development origins", () => {
    expect(buildDenMembershipUpgradeUrl("http://localhost:3000", "team")).toBe(
      "http://localhost:3000/jwork/console/dashboard/?membership=team",
    );
  });
});

describe("resolveDenBaseUrls", () => {
  test("defaults renderer and Electron bootstrap to the requested server", () => {
    expect(DEFAULT_DEN_BASE_URL).toBe("https://work.jugglework.cn");
    expect(resolveDenBaseUrls(undefined)).toEqual({
      baseUrl: "https://work.jugglework.cn",
      apiBaseUrl: "https://work.jugglework.cn/jwork/api",
    });
    const mainSource = readFileSync(new URL("../../desktop/electron/main-legacy.mjs", import.meta.url), "utf8");
    expect(mainSource).toContain(`const DEFAULT_DEN_BASE_URL = "${DEFAULT_DEN_BASE_URL}";`);
  });

  test("always derives the API proxy from the base URL", () => {
    const resolved = resolveDenBaseUrls({
      baseUrl: "https://work.juggle.im",
      apiBaseUrl: "https://work.juggle.im",
    });
    expect(resolved.apiBaseUrl).toBe("https://work.juggle.im/jwork/api");
  });

  test("ignores an explicit API origin when a base URL is present", () => {
    const resolved = resolveDenBaseUrls({
      baseUrl: "https://work.juggle.im",
      apiBaseUrl: "https://api.example.com",
    });
    expect(resolved.apiBaseUrl).toBe("https://work.juggle.im/jwork/api");
  });

  test("ignores an explicit loopback API URL when a base URL is present", () => {
    const resolved = resolveDenBaseUrls({
      baseUrl: "http://localhost:3000",
      apiBaseUrl: "http://127.0.0.1:8787",
    });
    expect(resolved.apiBaseUrl).toBe("http://localhost:3000/jwork/api");
  });

  test("derives the /jwork/api root from a bare baseUrl when no apiBaseUrl is set", () => {
    const resolved = resolveDenBaseUrls({ baseUrl: "https://work.juggle.im" });
    expect(resolved.apiBaseUrl).toBe("https://work.juggle.im/jwork/api");
  });
});

describe("getDenMcpUrl", () => {
  test("never targets the bare web-app origin", () => {
    const url = getDenMcpUrl();
    expect(isLegacyWebAppMcpUrl(url)).toBe(false);
    expect(url.endsWith("/mcp")).toBe(true);
  });
});

describe("isLegacyWebAppMcpUrl", () => {
  test("flags the legacy bare web-app MCP URL", () => {
    expect(isLegacyWebAppMcpUrl("https://work.juggle.im/mcp")).toBe(true);
    expect(isLegacyWebAppMcpUrl("https://work.juggle.im/mcp/")).toBe(true);
  });

  test("accepts valid MCP URLs", () => {
    expect(isLegacyWebAppMcpUrl("https://work.juggle.im/jwork/api/mcp")).toBe(false);
    expect(isLegacyWebAppMcpUrl("http://127.0.0.1:8787/mcp")).toBe(false);
  });

  test("ignores empty or malformed input", () => {
    expect(isLegacyWebAppMcpUrl(null)).toBe(false);
    expect(isLegacyWebAppMcpUrl("not a url")).toBe(false);
  });
});

describe("resolveCloudMcpResourceUrl", () => {
  test("heals a minted legacy web-app resource onto the control plane MCP route", () => {
    expect(resolveCloudMcpResourceUrl("https://work.juggle.im/mcp")).toBe(
      "https://work.juggle.im/jwork/api/mcp",
    );
    expect(resolveCloudMcpResourceUrl("https://work.juggle.im/mcp/")).toBe(
      "https://work.juggle.im/jwork/api/mcp",
    );
  });

  test("keeps healthy resources verbatim", () => {
    expect(resolveCloudMcpResourceUrl("https://work.juggle.im/jwork/api/mcp")).toBe(
      "https://work.juggle.im/jwork/api/mcp",
    );
    expect(resolveCloudMcpResourceUrl("http://127.0.0.1:8787/mcp")).toBe(
      "http://127.0.0.1:8787/mcp",
    );
  });

  test("returns null for unusable resources so callers keep their fallback", () => {
    expect(resolveCloudMcpResourceUrl(null)).toBeNull();
    expect(resolveCloudMcpResourceUrl("")).toBeNull();
    expect(resolveCloudMcpResourceUrl("   ")).toBeNull();
    expect(resolveCloudMcpResourceUrl("not a url")).toBeNull();
    expect(resolveCloudMcpResourceUrl("ftp://work.juggle.im/mcp")).toBeNull();
  });
});
